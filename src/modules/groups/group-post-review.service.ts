import type { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { visiblePosts } from '../posts/post-visibility.js';
import { groupStaffWhere, lockGroupRow } from './group-visibility.js';

const pendingPost = { status: 'PENDING_APPROVAL', deletedAt: null } as const;

function recipeLines(value: unknown) {
  if (!Array.isArray(value)) return typeof value === 'string' ? [value] : [];
  return value.map((item) => typeof item === 'string' ? item : JSON.stringify(item));
}

export async function listPendingGroupPosts(userId: string, groupId: string, after?: string | null) {
  const groupAccess: Prisma.GroupWhereInput = { status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId) };
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...groupAccess },
    select: { id: true },
  });
  if (!group) throw new Error('Pending posts are available to group admins and moderators.');

  const where = { groupId, ...pendingPost, group: groupAccess };
  const cursor = after ? await prisma.post.findFirst({
    where: { id: after, groupId },
    select: { id: true, createdAt: true, submittedForApprovalAt: true },
  }) : null;
  const cursorTime = cursor?.submittedForApprovalAt ?? cursor?.createdAt;
  const limit = 20;
  const rows = await prisma.post.findMany({
    where: {
      ...where,
      ...(cursor && cursorTime ? { OR: [
        { createdAt: { gt: cursorTime } },
        { createdAt: cursorTime, id: { gt: cursor.id } },
      ] } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    select: {
      id: true, postType: true, title: true, caption: true, image: true, images: true, createdAt: true, originalPostId: true,
      ingredients: true, instructions: true,
      author: { select: { id: true, name: true, image: true } },
      poll: { select: { question: true, options: { select: { text: true }, orderBy: { createdAt: 'asc' } } } },
    },
  });
  const originalIds = rows.flatMap(({ originalPostId }) => originalPostId ? [originalPostId] : []);
  const visibleSources = originalIds.length ? await prisma.post.findMany({
    where: { ...visiblePosts(userId), id: { in: originalIds } },
    select: { id: true },
  }) : [];
  const allowedSources = new Set(visibleSources.map(({ id }) => id));

  return {
    nodes: rows.slice(0, limit).map((post) => ({
      ...post,
      originalPostId: post.originalPostId && allowedSources.has(post.originalPostId) ? post.originalPostId : null,
      createdAt: post.createdAt.toISOString(),
      ingredients: recipeLines(post.ingredients),
      instructions: recipeLines(post.instructions),
    })),
    endCursor: rows.length > limit ? rows[limit - 1].id : null,
  };
}

export async function reviewGroupPost(userId: string, groupId: string, postId: string, decision: 'APPROVE' | 'REJECT') {
  const result = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findFirst({
      where: { id: groupId, status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId) },
      select: { id: true, name: true, slug: true, status: true },
    });
    if (!group) throw new Error('Pending posts are available to group admins and moderators.');
    if (decision === 'APPROVE' && group.status !== 'ACTIVE') {
      throw new Error('Resume this group before publishing posts.');
    }

    const post = await tx.post.findFirst({ where: { id: postId, groupId, ...pendingPost } });
    if (!post) throw new Error('This post is no longer waiting for review.');
    if (decision === 'APPROVE') {
      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: post.authorId } },
        select: { isApproved: true },
      });
      if (!membership?.isApproved) throw new Error('Only posts from active group members can be approved.');
    }

    const update = await tx.post.updateMany({
      where: { id: post.id, groupId, ...pendingPost },
      data: decision === 'APPROVE'
        ? { status: 'PUBLISHED', createdAt: new Date(), submittedForApprovalAt: post.submittedForApprovalAt ?? post.createdAt }
        : { status: 'REJECTED' },
    });
    if (!update.count) throw new Error('This post is no longer waiting for review.');
    return { post, group };
  });

  await Promise.all([
    NotificationService.resolveGroupPostReview(result.post, result.group, decision).catch(console.error),
    decision === 'APPROVE' ? NotificationService.notifyPostMentions(result.post).catch(console.error) : undefined,
  ]);
  return true;
}

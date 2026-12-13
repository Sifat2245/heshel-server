import type { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { applyPostEdit, type PostEditContent } from '../posts/post.service.js';
import { visiblePosts } from '../posts/post-visibility.js';
import { groupStaffWhere, groupViewerNotBanned, lockGroupRow } from './group-visibility.js';
import { pendingGroupPost, reviewableGroupPosts } from './group-post-review-policy.js';

function recipeLines(value: unknown) {
  if (!Array.isArray(value)) return typeof value === 'string' ? [value] : [];
  return value.map((item) => typeof item === 'string' ? item : JSON.stringify(item));
}

export async function listPendingGroupPosts(userId: string, groupId: string, after?: string | null, own = false) {
  const groupAccess: Prisma.GroupWhereInput = {
    status: { in: ['ACTIVE', 'PAUSED'] },
    ...groupViewerNotBanned(userId),
    ...(own ? { members: { some: { userId, isApproved: true } } } : groupStaffWhere(userId)),
  };
  const group = await prisma.group.findFirst({ where: { id: groupId, ...groupAccess }, select: { id: true } });
  if (!group) throw new Error(own ? 'An active group membership is required to view pending posts.' : 'Pending posts are available to group admins and moderators.');

  const where = { ...reviewableGroupPosts(groupId), group: groupAccess, ...(own ? { authorId: userId } : {}) };
  const [afterTime, afterId] = after?.split('|') ?? [];
  const afterDate = afterTime ? new Date(afterTime) : null;
  if (after && (!afterId || !afterDate || !Number.isFinite(afterDate.getTime()))) throw new Error('Invalid pending posts cursor.');
  const limit = 20;
  const rows = await prisma.post.findMany({
    where: {
      ...where,
      ...(afterDate && afterId ? { AND: [{ OR: [
        { createdAt: { gt: afterDate } },
        { createdAt: afterDate, id: { gt: afterId } },
      ] }] } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    select: {
      id: true, postType: true, title: true, caption: true, image: true, images: true, createdAt: true, originalPostId: true,
      ingredients: true, instructions: true, preparationTime: true, servings: true, cuisine: true,
      mentionedUserIds: true, taggedUserIds: true, submittedForApprovalAt: true, updatedAt: true,
      groupPostRevision: { select: { content: true, reviewToken: true, submittedAt: true } },
      author: { select: { id: true, name: true, image: true } },
      poll: { select: { question: true, multiple: true, expiresAt: true, options: { select: { text: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } },
    },
  });
  const originalIds = rows.flatMap(({ originalPostId }) => originalPostId ? [originalPostId] : []);
  const visibleSources = originalIds.length ? await prisma.post.findMany({
    where: { ...visiblePosts(userId), id: { in: originalIds } },
    select: { id: true },
  }) : [];
  const allowedSources = new Set(visibleSources.map(({ id }) => id));
  const pending = rows.slice(0, limit).map(({ groupPostRevision, ...post }) => {
    const draft = (groupPostRevision?.content ?? {}) as PostEditContent;
    const { poll: pollEdit, ...fields } = draft;
    const data = { ...post, ...fields };
    const poll = post.poll && {
      question: pollEdit?.question ?? post.poll.question,
      multiple: pollEdit?.multiple ?? post.poll.multiple,
      expiresAt: pollEdit?.expiresAt === undefined ? post.poll.expiresAt?.toISOString() : pollEdit.expiresAt,
      options: pollEdit?.options?.map((text) => ({ text })) ?? post.poll.options,
    };
    return {
      ...data,
      poll,
      originalPostId: data.originalPostId && allowedSources.has(data.originalPostId) ? data.originalPostId : null,
      createdAt: (groupPostRevision?.submittedAt ?? post.submittedForApprovalAt ?? post.createdAt).toISOString(),
      ingredients: recipeLines(data.ingredients),
      instructions: recipeLines(data.instructions),
      isEdit: Boolean(groupPostRevision),
      reviewToken: groupPostRevision?.reviewToken ?? post.updatedAt.toISOString(),
    };
  });
  const peopleIds = own ? [...new Set(pending.flatMap(({ mentionedUserIds, taggedUserIds }) => [...mentionedUserIds, ...taggedUserIds]))] : [];
  const people = peopleIds.length ? await prisma.user.findMany({
    where: { id: { in: peopleIds } }, select: { id: true, name: true, image: true },
  }) : [];
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const byIds = (ids: string[]) => ids.flatMap((id) => peopleById.get(id) ?? []);
  const last = rows[limit - 1];
  return {
    nodes: pending.map(({ mentionedUserIds, taggedUserIds, ...post }) => ({
      ...post, mentionedUsers: byIds(mentionedUserIds), taggedUsers: byIds(taggedUserIds),
    })),
    endCursor: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}

async function lockPendingPost(tx: Prisma.TransactionClient, groupId: string, postId: string, authorId?: string) {
  await tx.$queryRaw`SELECT id FROM "Post" WHERE id = ${postId} AND "groupId" = ${groupId} FOR UPDATE`;
  const post = await tx.post.findFirst({
    where: { id: postId, groupId, authorId, ...pendingGroupPost },
    include: { groupPostRevision: true },
  });
  if (!post) throw new Error('This post is no longer waiting for review.');
  return post;
}

export async function withdrawPendingGroupPost(userId: string, groupId: string, postId: string, reviewToken: string) {
  const revisionId = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const post = await lockPendingPost(tx, groupId, postId, userId);
    const revision = post.groupPostRevision;
    if ((revision?.reviewToken ?? post.updatedAt.toISOString()) !== reviewToken) {
      throw new Error('This submission changed. Refresh your pending posts and try again.');
    }
    if (revision) {
      await tx.groupPostRevision.delete({ where: { id: revision.id } });
    } else {
      await tx.post.update({ where: { id: post.id }, data: { deletedAt: new Date() } });
    }
    return revision?.id;
  });

  await NotificationService.dismissGroupPostReview(postId, groupId, revisionId).catch(console.error);
  return true;
}

// The membership mutation holds the group lock, shared with post submission and review.
export async function closeDepartingMemberSubmissions(tx: Prisma.TransactionClient, groupId: string, authorId: string) {
  const posts = await tx.post.findMany({
    where: { ...pendingGroupPost, groupId, authorId },
    select: { id: true, status: true, groupPostRevision: { select: { id: true } } },
  });
  const pendingIds = posts.filter((post) => post.status === 'PENDING_APPROVAL').map((post) => post.id);
  const revisionIds = posts.flatMap((post) => post.groupPostRevision ? [post.groupPostRevision.id] : []);
  if (pendingIds.length) {
    await tx.post.updateMany({
      where: { id: { in: pendingIds }, status: 'PENDING_APPROVAL' },
      data: { status: 'REJECTED' },
    });
  }
  if (revisionIds.length) {
    await tx.groupPostRevision.deleteMany({ where: { id: { in: revisionIds } } });
  }
  return posts;
}

export async function dismissDepartingMemberReviews(groupId: string, posts: Awaited<ReturnType<typeof closeDepartingMemberSubmissions>>) {
  await Promise.all(posts.map((post) =>
    NotificationService.dismissGroupPostReview(post.id, groupId, post.groupPostRevision?.id).catch(console.error)));
}

export async function reviewGroupPost(userId: string, groupId: string, postId: string, decision: 'APPROVE' | 'REJECT', reviewToken?: string | null) {
  const result = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findFirst({
      where: { id: groupId, status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId), ...groupViewerNotBanned(userId) },
      select: { id: true, name: true, slug: true, status: true },
    });
    if (!group) throw new Error('Pending posts are available to group admins and moderators.');
    if (decision === 'APPROVE' && group.status !== 'ACTIVE') throw new Error('Resume this group before publishing posts.');

    const post = await lockPendingPost(tx, groupId, postId);
    const revision = post.groupPostRevision;
    const token = revision?.reviewToken ?? post.updatedAt.toISOString();
    if ((revision || reviewToken) && token !== reviewToken) {
      throw new Error('The author updated this submission. Review the latest version.');
    }
    if (decision === 'APPROVE') {
      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: post.authorId } },
        select: { isApproved: true },
      });
      if (!membership?.isApproved) throw new Error('Only posts from active group members can be approved.');
    }

    let published = null;
    if (revision) {
      if (decision === 'APPROVE') published = await applyPostEdit(tx, post.id, revision.content as PostEditContent);
      await tx.groupPostRevision.delete({ where: { id: revision.id } });
    } else {
      const updated = await tx.post.update({
        where: { id: post.id },
        data: decision === 'APPROVE'
          ? { status: 'PUBLISHED', createdAt: new Date(), submittedForApprovalAt: post.submittedForApprovalAt ?? post.createdAt }
          : { status: 'REJECTED' },
      });
      if (decision === 'APPROVE') published = updated;
    }
    return { post, published, group, revisionId: revision?.id };
  });

  await Promise.all([
    NotificationService.resolveGroupPostReview(result.post, result.group, decision, result.revisionId).catch(console.error),
    result.published ? NotificationService.notifyPostMentions(
      result.published,
      result.revisionId ? [...result.post.mentionedUserIds, ...result.post.taggedUserIds] : [],
    ).catch(console.error) : undefined,
  ]);
  return true;
}

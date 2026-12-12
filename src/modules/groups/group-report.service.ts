import type { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { visiblePosts } from '../posts/post-visibility.js';
import { canRestrictMember } from './group-ban.service.js';
import { groupAdminWhere, groupStaffWhere, groupViewerNotBanned, lockGroupRow } from './group-visibility.js';

export type GroupReportAction = 'RESOLVE' | 'DISMISS' | 'REMOVE_POST';

function reportAccess(userId: string, archived = false): Prisma.GroupWhereInput {
  return {
    ...groupViewerNotBanned(userId),
    OR: [
      { status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId) },
      ...(archived ? [{ status: 'ARCHIVED' as const, ...groupAdminWhere(userId) }] : []),
    ],
  };
}

export async function submitGroupPostReport(reporterId: string, postId: string, reason: string) {
  const cleanReason = reason.trim();
  if (!cleanReason || cleanReason.length > 1000) throw new Error('Enter a reason of up to 1,000 characters.');
  const destination = await prisma.post.findFirst({
    where: { id: postId, groupId: { not: null }, ...visiblePosts(reporterId) },
    select: { groupId: true },
  });
  if (!destination?.groupId) throw new Error('This group post is no longer available.');
  const groupId = destination.groupId;

  const { group, report, created } = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const post = await tx.post.findFirst({
      where: { id: postId, groupId, ...visiblePosts(reporterId) },
      select: {
        authorId: true,
        group: { select: { id: true, name: true, slug: true, status: true, ownerId: true, createdById: true } },
      },
    });
    if (!post?.group || !['ACTIVE', 'PAUSED'].includes(post.group.status)) {
      throw new Error('This group is unavailable for reporting.');
    }
    if (post.authorId === reporterId) throw new Error('You can report another member’s post.');
    const existing = await tx.groupPostReport.findFirst({ where: { groupId, postId, reporterId, status: 'PENDING' } });
    if (existing) return { group: post.group, report: existing, created: false };
    const report = await tx.groupPostReport.create({ data: { groupId, postId, reporterId, reason: cleanReason } });
    return { group: post.group, report, created: true };
  });
  if (created) await NotificationService.notifyGroupPostReport(group, report.id).catch(console.error);
  return true;
}

export async function listGroupPostReports(userId: string, groupId: string, after?: string) {
  const access = reportAccess(userId, true);
  const group = await prisma.group.findFirst({
    where: { id: groupId, ...access },
    select: {
      status: true, ownerId: true, createdById: true,
      members: { where: { userId, isApproved: true }, select: { role: true } },
    },
  });
  if (!group) throw new Error('Only group admins and moderators can review these reports.');
  const ownerId = group.ownerId ?? group.createdById;
  const actorRole = ownerId === userId ? 'OWNER' : group.members[0]?.role ?? 'MEMBER';
  const limit = 20;
  const pending = { groupId, status: 'PENDING' } as const;

  // Page by the first pending report on each post. Reports with a deleted
  // target retain their own rows because they no longer share a post ID.
  const [grouped, unavailable] = await Promise.all([
    prisma.groupPostReport.groupBy({
      by: ['postId'],
      where: { ...pending, postId: { not: null }, group: access },
      _min: { id: true },
      ...(after ? { having: { id: { _min: { gt: after } } } } : {}),
      orderBy: { _min: { id: 'asc' } },
      take: limit + 1,
    }),
    prisma.groupPostReport.findMany({
      where: { ...pending, postId: null, group: access, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' },
      take: limit + 1,
      select: { id: true },
    }),
  ]);
  const ids = [...grouped.flatMap(({ _min }) => _min.id ?? []), ...unavailable.map(({ id }) => id)].sort();
  const page = ids.slice(0, limit);
  const rows = await prisma.groupPostReport.findMany({
    where: { ...pending, group: access, id: { in: page } },
    orderBy: { id: 'asc' },
    select: {
      id: true, reason: true, createdAt: true,
      post: { select: {
        id: true, authorId: true, title: true, caption: true, deletedAt: true, status: true,
        poll: { select: { question: true } },
        author: { select: { name: true } },
        groupReports: { where: pending, orderBy: { id: 'asc' }, select: { reason: true } },
      } },
    },
  });
  const authorIds = group.status === 'ARCHIVED' ? [] : rows.flatMap(({ post }) =>
    post && post.authorId !== ownerId && post.authorId !== userId ? [post.authorId] : [],
  );
  const memberships = authorIds.length ? await prisma.groupMember.findMany({
    where: { groupId, userId: { in: authorIds }, isApproved: true },
    select: { id: true, userId: true, role: true },
  }) : [];
  const membersById = new Map(memberships.map((member) => [member.userId, member]));
  const nodes = rows.map(({ post, ...report }) => {
    const member = post && membersById.get(post.authorId);
    const reasons = new Map<string, number>();
    for (const { reason } of post?.groupReports ?? [report]) {
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }

    return {
      ...report,
      createdAt: report.createdAt.toISOString(),
      reportCount: post?.groupReports.length ?? 1,
      reasons: Array.from(reasons, ([text, count]) => ({ text, count })),
      author: post ? {
        id: post.authorId,
        name: post.author.name,
        memberId: member && canRestrictMember(actorRole, member.role) ? member.id : null,
      } : null,
      post: post?.status === 'PUBLISHED' && !post.deletedAt
        ? { id: post.id, authorName: post.author.name, title: post.title ?? post.poll?.question, caption: post.caption }
        : null,
    };
  });
  return { nodes, endCursor: ids.length > limit ? page.at(-1) : null };
}

export async function resolveGroupPostReport(userId: string, groupId: string, reportId: string, action: GroupReportAction) {
  const { group, reports } = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findFirst({ where: { id: groupId, ...reportAccess(userId) }, select: { id: true, name: true, slug: true } });
    if (!group) throw new Error('Only group admins and moderators can resolve these reports in an active group.');
    const report = await tx.groupPostReport.findFirst({ where: { id: reportId, groupId }, select: { id: true, status: true, postId: true } });
    if (!report) throw new Error('Report not found in this group.');
    if (report.status !== 'PENDING') return { group, reports: [] };
    const now = new Date();
    const removePost = action === 'REMOVE_POST' && report.postId != null;
    if (removePost) {
      await tx.post.updateMany({
        where: { id: report.postId!, groupId, deletedAt: null },
        data: { deletedAt: now, groupFeaturedAt: null, status: 'REJECTED' },
      });
    }
    const reports = await tx.groupPostReport.updateManyAndReturn({
      where: { groupId, status: 'PENDING', ...(report.postId ? { postId: report.postId } : { id: report.id }) },
      data: { status: action === 'DISMISS' ? 'DISMISSED' : 'RESOLVED', reviewedById: userId, reviewedAt: now },
      select: { id: true, reporterId: true },
    });
    return { group, reports };
  });
  await NotificationService.notifyGroupPostReportOutcome(group, reports, action).catch(console.error);
  return true;
}

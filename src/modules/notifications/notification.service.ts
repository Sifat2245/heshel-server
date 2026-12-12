import type { Prisma } from '../../generated/prisma/client.js';
import { visiblePosts } from '../posts/post-visibility.js';
import { groupStaffWhere } from '../groups/group-visibility.js';
import { pendingGroupPost } from '../groups/group-post-review-policy.js';
import prisma from '../../lib/prisma.js';
import { emitToUser } from '../../realtime/socket.js';

export type NotificationKind =
  | 'FRIEND_REQUEST'
  | 'FRIEND_ACCEPT'
  | 'GROUP_INVITE'
  | 'GROUP_LEADERSHIP_INVITE'
  | 'GROUP_MEMBER_JOINED'
  | 'GROUP_JOIN_REQUEST'
  | 'GROUP_JOIN_APPROVED'
  | 'GROUP_POST_REVIEW'
  | 'GROUP_POST_REPORT'
  | 'GROUP_POST_REPORT_RESOLVED'
  | 'POST_LIKE'
  | 'COMMENT_LIKE'
  | 'POST_COMMENT'
  | 'COMMENT_REPLY'
  | 'MENTION'
  | 'SYSTEM';

const db = prisma as any;

const snippet = (text?: string | null, max = 72) => {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1)}…`;
};

const isBlockedBetween = async (userA: string, userB: string) => {
  if (userA === userB) return false;
  const block = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: userA, blockedId: userB },
        { blockerId: userB, blockedId: userA },
      ],
    },
    select: { id: true },
  });
  return Boolean(block);
};

const isEligibleUser = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, isBanned: true, deletedAt: true, status: true },
  });
  return Boolean(user && !user.isBanned && !user.deletedAt && user.status === 'ACTIVE');
};

const buildAggregatedLikeMessage = (
  target: 'post' | 'comment',
  actorCount: number
) => {
  const action = target === 'post' ? 'reacted to' : 'liked';
  if (actorCount <= 1) return `${action} your ${target}.`;
  if (actorCount === 2) return `and 1 other ${action} your ${target}.`;
  return `and ${actorCount - 1} others ${action} your ${target}.`;
};

export const serializeNotification = (item: any) => {
  const actor = item.actor
    ? {
        id: item.actor.id,
        name: item.actor.name,
        image: item.actor.image,
      }
    : undefined;

  return {
    id: item.id,
    userId: item.recipientId,
    senderId: item.actorId || undefined,
    sender: actor,
    actor,
    type: item.type,
    title: item.title || undefined,
    message: item.message,
    link: item.type === 'GROUP_INVITE' && item.actionable && item.group?.slug
      ? `/group/${item.group.slug}?join=1`
      : item.commentId && item.postId
      ? `/post/${item.postId}?comment=${item.commentId}`
      : item.link || undefined,
    iconType: item.iconType || 'SYSTEM',
    actionable: Boolean(item.actionable),
    actionStatus: item.actionStatus || undefined,
    postId: item.postId || undefined,
    commentId: item.commentId || undefined,
    groupId: item.groupId || undefined,
    invitationId: item.invitationId || undefined,
    friendshipRequestId: item.friendshipRequestId || undefined,
    actorCount: item.actorCount || 1,
    metadata: item.metadata || undefined,
    isUnread: !item.readAt,
    createdAt: item.createdAt instanceof Date ? item.createdAt.toISOString() : item.createdAt,
  };
};

const notificationInclude = {
  actor: {
    select: {
      id: true,
      name: true,
      image: true,
      isBanned: true,
      deletedAt: true,
    },
  },
  group: {
    select: {
      id: true,
      name: true,
      slug: true,
    },
  },
};

const pendingReviewVisibility = (userId: string): Prisma.PostWhereInput => ({
  ...pendingGroupPost,
  group: { status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId) },
});

const createAndEmit = async (params: {
  recipientId: string;
  actorId?: string | null;
  type: NotificationKind;
  message: string;
  title?: string;
  aggregateKey?: string;
  link?: string;
  iconType: string;
  actionable?: boolean;
  actionStatus?: string;
  postId?: string;
  commentId?: string;
  groupId?: string;
  invitationId?: string;
  leadershipInvitationId?: string;
  friendshipRequestId?: string;
  metadata?: Record<string, any>;
}) => {
  const { recipientId, actorId } = params;
  if (!recipientId || (actorId && actorId === recipientId)) return null;
  if (!(await isEligibleUser(recipientId))) return null;
  if (actorId && (await isBlockedBetween(recipientId, actorId))) return null;

  if (params.postId && !await prisma.post.findFirst({
    where: {
      id: params.postId,
      ...(params.type === 'GROUP_POST_REVIEW' ? pendingReviewVisibility(recipientId) : visiblePosts(recipientId)),
    },
    select: { id: true },
  })) return null;

  const [created] = await prisma.notification.createManyAndReturn({
    skipDuplicates: Boolean(params.aggregateKey),
    data: {
      recipientId,
      actorId: actorId || null,
      type: params.type,
      aggregateKey: params.aggregateKey,
      title: params.title || null,
      message: params.message,
      link: params.link || null,
      iconType: params.iconType,
      actionable: Boolean(params.actionable),
      actionStatus: params.actionStatus || null,
      postId: params.postId || null,
      commentId: params.commentId || null,
      groupId: params.groupId || null,
      invitationId: params.invitationId || null,
      leadershipInvitationId: params.leadershipInvitationId || null,
      friendshipRequestId: params.friendshipRequestId || null,
      metadata: params.metadata as Prisma.InputJsonObject | undefined,
    },
    include: notificationInclude,
  });
  if (!created) return null;

  const serialized = serializeNotification(created);
  emitToUser(recipientId, 'notification:new', serialized);
  return serialized;
};

const listForUser = async (userId: string, limit = 40) => {
  const rows = await prisma.notification.findMany({
    where: {
      recipientId: userId,
      dismissedAt: null,
      AND: [
        { OR: [
          { type: 'GROUP_POST_REVIEW', post: pendingReviewVisibility(userId) },
          { type: { not: 'GROUP_POST_REVIEW' }, OR: [{ postId: null }, { post: visiblePosts(userId) }] },
        ] },
        { OR: [{ actorId: null }, { actor: {
          isBanned: false,
          deletedAt: null,
          status: 'ACTIVE',
          blocksIssued: { none: { blockedId: userId } },
          blocksReceived: { none: { blockerId: userId } },
        } }] },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(100, Math.max(1, limit)),
  });

  const actorIds = [...new Set(rows.flatMap((row) => row.actorId ? [row.actorId] : []))];
  const inviteGroupIds = [...new Set(rows.flatMap((row) =>
    row.type === 'GROUP_INVITE' && row.actionable && row.groupId ? [row.groupId] : []
  ))];
  const [actors, groups] = await Promise.all([
    actorIds.length ? prisma.user.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, name: true, image: true },
    }) : [],
    inviteGroupIds.length ? prisma.group.findMany({
      where: { id: { in: inviteGroupIds } },
      select: { id: true, slug: true },
    }) : [],
  ]);
  const actorsById = new Map(actors.map((actor) => [actor.id, actor] as const));
  const groupsById = new Map(groups.map((group) => [group.id, group] as const));

  return rows.map((row) => serializeNotification({
    ...row,
    actor: row.actorId ? actorsById.get(row.actorId) : undefined,
    group: row.groupId ? groupsById.get(row.groupId) : undefined,
  }));
};

const markRead = async (userId: string, ids?: string[], all = false) => {
  const now = new Date();
  if (all) {
    await db.notification.updateMany({
      where: { recipientId: userId, readAt: null, dismissedAt: null },
      data: { readAt: now },
    });
    emitToUser(userId, 'notification:read-all', { readAt: now.toISOString() });
    return { success: true };
  }

  const cleanIds = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (cleanIds.length === 0) return { success: true };

  await db.notification.updateMany({
    where: { recipientId: userId, id: { in: cleanIds }, readAt: null },
    data: { readAt: now },
  });
  emitToUser(userId, 'notification:read', { ids: cleanIds, readAt: now.toISOString() });
  return { success: true };
};

const dismissNotification = async (userId: string, notificationId: string) => {
  const existing = await db.notification.findFirst({
    where: { id: notificationId, recipientId: userId },
  });
  if (!existing) return { success: true };

  await db.notification.update({
    where: { id: existing.id },
    data: { dismissedAt: new Date(), readAt: existing.readAt || new Date() },
  });
  emitToUser(userId, 'notification:dismissed', { id: existing.id });
  return { success: true };
};

const notifyFriendRequest = async (
  senderId: string,
  receiverId: string,
  friendshipRequestId?: string
) => {
  if (!senderId || !receiverId || senderId === receiverId) return null;
  if (!(await isEligibleUser(receiverId))) return null;
  if (await isBlockedBetween(senderId, receiverId)) return null;

  // Replace any stale pending friend request notification from same sender
  const existing = await db.notification.findFirst({
    where: {
      recipientId: receiverId,
      actorId: senderId,
      type: 'FRIEND_REQUEST',
      actionable: true,
      dismissedAt: null,
    },
    include: notificationInclude,
  });

  if (existing) {
    const updated = await db.notification.update({
      where: { id: existing.id },
      data: {
        friendshipRequestId: friendshipRequestId || existing.friendshipRequestId,
        readAt: null,
        createdAt: new Date(),
      },
      include: notificationInclude,
    });
    const serialized = serializeNotification(updated);
    emitToUser(receiverId, 'notification:new', serialized);
    return serialized;
  }

  return createAndEmit({
    recipientId: receiverId,
    actorId: senderId,
    type: 'FRIEND_REQUEST',
    message: 'sent you a friend request.',
    link: `/profile/${senderId}`,
    iconType: 'FRIEND_REQUEST',
    actionable: true,
    actionStatus: 'PENDING',
    friendshipRequestId,
  });
};

const resolveFriendRequestNotification = async (
  receiverId: string,
  senderId: string,
  status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED'
) => {
  const pending = await db.notification.findMany({
    where: {
      recipientId: receiverId,
      actorId: senderId,
      type: 'FRIEND_REQUEST',
      actionable: true,
    },
    select: { id: true },
  });

  if (pending.length === 0) return;

  const now = new Date();
  await db.notification.updateMany({
    where: { id: { in: pending.map((p: any) => p.id) } },
    data: {
      actionable: false,
      actionStatus: status,
      readAt: now,
      dismissedAt: status === 'CANCELLED' || status === 'DECLINED' ? now : null,
    },
  });

  for (const item of pending) {
    if (status === 'CANCELLED' || status === 'DECLINED') {
      emitToUser(receiverId, 'notification:dismissed', { id: item.id });
    } else {
      emitToUser(receiverId, 'notification:updated', {
        id: item.id,
        actionable: false,
        actionStatus: status,
        isUnread: false,
      });
    }
  }
};

const notifyFriendAccepted = async (accepterId: string, requesterId: string) => {
  return createAndEmit({
    recipientId: requesterId,
    actorId: accepterId,
    type: 'FRIEND_ACCEPT',
    message: 'accepted your friend request.',
    link: `/profile/${accepterId}`,
    iconType: 'FRIEND_ACCEPT',
    actionable: false,
  });
};

const notifyGroupInvite = async (
  inviterId: string,
  inviteeId: string,
  group: { id: string; name: string; slug: string },
  invitationId: string
) => {
  if (!inviterId || !inviteeId || inviterId === inviteeId) return null;
  if (!(await isEligibleUser(inviteeId))) return null;
  if (await isBlockedBetween(inviterId, inviteeId)) return null;

  const existing = await db.notification.findFirst({
    where: {
      recipientId: inviteeId,
      invitationId,
      type: 'GROUP_INVITE',
    },
  });

  if (existing) {
    const updated = await db.notification.update({
      where: { id: existing.id },
      data: {
        actorId: inviterId,
        message: `invited you to join ${group.name}.`,
        link: `/group/${group.slug}`,
        actionable: true,
        actionStatus: 'PENDING',
        readAt: null,
        dismissedAt: null,
        createdAt: new Date(),
      },
      include: notificationInclude,
    });
    const serialized = serializeNotification(updated);
    emitToUser(inviteeId, 'notification:new', serialized);
    return serialized;
  }

  return createAndEmit({
    recipientId: inviteeId,
    actorId: inviterId,
    type: 'GROUP_INVITE',
    message: `invited you to join ${group.name}.`,
    link: `/group/${group.slug}`,
    iconType: 'INVITE',
    actionable: true,
    actionStatus: 'PENDING',
    groupId: group.id,
    invitationId,
    metadata: { groupName: group.name, groupSlug: group.slug },
  });
};

const resolveGroupInviteNotification = async (
  inviteeId: string,
  invitationId: string,
  status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED'
) => {
  const existing = await db.notification.findMany({
    where: { recipientId: inviteeId, invitationId, type: 'GROUP_INVITE' },
    select: { id: true },
  });
  if (existing.length === 0) return;

  const now = new Date();
  await db.notification.updateMany({
    where: { id: { in: existing.map((n: any) => n.id) } },
    data: {
      actionable: false,
      actionStatus: status,
      readAt: now,
      dismissedAt: status === 'DECLINED' || status === 'CANCELLED' ? now : null,
    },
  });

  for (const item of existing) {
    if (status === 'DECLINED' || status === 'CANCELLED') {
      emitToUser(inviteeId, 'notification:dismissed', { id: item.id });
    } else {
      emitToUser(inviteeId, 'notification:updated', {
        id: item.id,
        actionable: false,
        actionStatus: status,
        isUnread: false,
      });
    }
  }
};

const notifyGroupMembership = async (
  requesterId: string,
  group: { id: string; name: string; slug: string; ownerId?: string | null; createdById?: string | null },
  membership: { id: string; isApproved: boolean },
) => {
  const staffMembers = await prisma.groupMember.findMany({
    where: {
      groupId: group.id,
      isApproved: true,
      role: { in: ['ADMIN', 'MODERATOR'] },
    },
    select: { userId: true },
  });

  const recipientSet = new Set<string>(staffMembers.map((m) => m.userId));
  const ownerId = group.ownerId ?? group.createdById;
  if (ownerId) recipientSet.add(ownerId);
  recipientSet.delete(requesterId);
  const type = membership.isApproved ? 'GROUP_MEMBER_JOINED' : 'GROUP_JOIN_REQUEST';

  await Promise.all(
    Array.from(recipientSet).map((adminId) =>
      createAndEmit({
        recipientId: adminId,
        actorId: requesterId,
        type,
        aggregateKey: `${type}:${membership.id}`,
        message: membership.isApproved ? `joined ${group.name}.` : `requested to join ${group.name}.`,
        link: membership.isApproved ? `/group/${group.slug}` : `/group/${group.slug}/manage/member-requests`,
        iconType: 'INVITE',
        actionable: false,
        groupId: group.id,
        metadata: { groupName: group.name, groupSlug: group.slug },
      }).catch(() => null)
    )
  );
};

const notifyGroupLeadershipInvitation = async (
  invite: { id: string; inviterId: string; role: 'ADMIN' | 'MODERATOR' | 'OWNER' },
  userId: string,
  group: { id: string; name: string; slug: string },
) => createAndEmit({
  recipientId: userId,
  actorId: invite.inviterId,
  type: 'GROUP_LEADERSHIP_INVITE',
  aggregateKey: `GROUP_LEADERSHIP_INVITE:${invite.id}`,
  message: invite.role === 'OWNER'
    ? `invited you to take ownership of ${group.name}.`
    : `invited you to become ${invite.role === 'ADMIN' ? 'an admin' : 'a moderator'} of ${group.name}.`,
  link: `/group/${group.slug}`,
  iconType: 'INVITE',
  actionable: true,
  actionStatus: 'PENDING',
  groupId: group.id,
  leadershipInvitationId: invite.id,
});

const resolveGroupLeadershipNotification = async (invitationId: string, status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED') => {
  const now = new Date();
  const rows = await prisma.notification.updateManyAndReturn({
    where: { leadershipInvitationId: invitationId, actionable: true },
    data: { actionable: false, actionStatus: status, readAt: now, ...(status !== 'ACCEPTED' ? { dismissedAt: now } : {}) },
    select: { id: true, recipientId: true },
  });
  for (const row of rows) {
    if (status === 'ACCEPTED') {
      emitToUser(row.recipientId, 'notification:updated', { id: row.id, actionable: false, actionStatus: status, isUnread: false });
    } else {
      emitToUser(row.recipientId, 'notification:dismissed', { id: row.id });
    }
  }
};

const notifyGroupJoinApproved = async (
  approverId: string,
  targetUserId: string,
  group: { id: string; name: string; slug: string }
) => {
  return createAndEmit({
    recipientId: targetUserId,
    actorId: approverId,
    type: 'GROUP_JOIN_APPROVED',
    message: `approved your request to join ${group.name}.`,
    link: `/group/${group.slug}`,
    iconType: 'INVITE',
    actionable: false,
    groupId: group.id,
    metadata: { groupName: group.name, groupSlug: group.slug },
  });
};

type ReviewGroup = { id: string; name: string; slug: string };
type ReviewPost = { id: string; authorId: string };

const groupPostReportKey = (reportId: string) => `GROUP_POST_REPORT:${reportId}`;

const dismissGroupPostReportAlerts = async (groupId: string, reportIds: string[]) => {
  const now = new Date();
  const alerts = await prisma.notification.updateManyAndReturn({
    where: {
      groupId, type: 'GROUP_POST_REPORT', dismissedAt: null,
      aggregateKey: { in: reportIds.map(groupPostReportKey) },
    },
    data: { dismissedAt: now, readAt: now },
    select: { id: true, recipientId: true },
  });
  for (const alert of alerts) emitToUser(alert.recipientId, 'notification:dismissed', {
    id: alert.id, groupId, type: 'GROUP_POST_REPORT',
  });
};

const notifyGroupPostReport = async (
  group: ReviewGroup & { ownerId: string | null; createdById: string | null },
  reportId: string,
) => {
  const pending = { id: reportId, groupId: group.id, status: 'PENDING' } as const;
  if (!await prisma.groupPostReport.findUnique({ where: pending, select: { id: true } })) return;
  const staff = await prisma.groupMember.findMany({
    where: { groupId: group.id, isApproved: true, role: { in: ['ADMIN', 'MODERATOR'] } },
    select: { userId: true },
  });
  const recipients = new Set(staff.map(({ userId }) => userId));
  const owner = group.ownerId ?? group.createdById;
  if (owner) recipients.add(owner);
  await Promise.all(Array.from(recipients, (recipientId) => createAndEmit({
    recipientId,
    type: 'GROUP_POST_REPORT',
    aggregateKey: groupPostReportKey(reportId),
    message: `A post in ${group.name} was reported.`,
    link: `/group/${group.slug}/manage/reported`,
    iconType: 'INVITE',
    groupId: group.id,
    metadata: { groupSlug: group.slug },
  })));
  if (!await prisma.groupPostReport.findUnique({ where: pending, select: { id: true } })) {
    await dismissGroupPostReportAlerts(group.id, [reportId]);
  }
};

const notifyGroupPostReportOutcome = async (
  group: ReviewGroup,
  reports: { id: string; reporterId: string }[],
  action: 'RESOLVE' | 'DISMISS' | 'REMOVE_POST',
) => {
  if (!reports.length) return;
  const message = action === 'REMOVE_POST' ? 'Group staff reviewed your report and removed the post.'
    : action === 'DISMISS' ? 'Group staff reviewed your report and dismissed it.'
    : 'Group staff resolved your post report.';
  await Promise.all([
    dismissGroupPostReportAlerts(group.id, reports.map(({ id }) => id)),
    ...reports.map(({ id, reporterId }) => createAndEmit({
      recipientId: reporterId,
      type: 'GROUP_POST_REPORT_RESOLVED',
      aggregateKey: `GROUP_POST_REPORT_RESOLVED:${id}`,
      message,
      iconType: 'INVITE',
      groupId: group.id,
    })),
  ]);
};

const postReviewKey = (postId: string, revisionId?: string) =>
  `${postId}${revisionId ? `:${revisionId}` : ''}`;

const notifyGroupPostPending = async (post: ReviewPost, group: ReviewGroup, revisionId?: string) => {
  const row = await prisma.group.findUnique({
    where: { id: group.id },
    select: {
      ownerId: true,
      createdById: true,
      members: { where: { isApproved: true, role: { in: ['ADMIN', 'MODERATOR'] } }, select: { userId: true } },
    },
  });
  if (!row) return;
  const recipients = new Set(row.members.map((member) => member.userId));
  const ownerId = row.ownerId ?? row.createdById;
  if (ownerId) recipients.add(ownerId);
  await Promise.all(Array.from(recipients, (recipientId) => createAndEmit({
    recipientId,
    actorId: post.authorId,
    type: 'GROUP_POST_REVIEW',
    aggregateKey: `GROUP_POST_REVIEW:${postReviewKey(post.id, revisionId)}`,
    message: `submitted ${revisionId ? 'an edited post' : 'a post'} for review in ${group.name}.`,
    link: `/group/${group.slug}/manage/pending-posts`,
    iconType: 'INVITE',
    groupId: group.id,
    postId: post.id,
  })));
};

const dismissGroupPostReview = async (postId: string, groupId: string, revisionId?: string) => {
  const now = new Date();
  const rows = await prisma.notification.updateManyAndReturn({
    where: { postId, type: 'GROUP_POST_REVIEW', aggregateKey: `GROUP_POST_REVIEW:${postReviewKey(postId, revisionId)}`, dismissedAt: null },
    data: { dismissedAt: now, readAt: now },
    select: { id: true, recipientId: true },
  });
  for (const row of rows) {
    emitToUser(row.recipientId, 'notification:dismissed', { id: row.id, groupId });
  }
};

const resolveGroupPostReview = async (post: ReviewPost, group: ReviewGroup, decision: 'APPROVE' | 'REJECT', revisionId?: string) => {
  await dismissGroupPostReview(post.id, group.id, revisionId);
  await createAndEmit({
    recipientId: post.authorId,
    type: 'SYSTEM',
    aggregateKey: `GROUP_POST_DECISION:${postReviewKey(post.id, revisionId)}`,
    message: `Your ${revisionId ? 'post edit' : 'post'} in ${group.name} was ${decision === 'APPROVE' ? 'approved' : 'declined'}.`,
    link: decision === 'APPROVE' ? `/post/${post.id}` : undefined,
    iconType: 'INVITE',
    groupId: group.id,
    postId: decision === 'APPROVE' ? post.id : undefined,
  });
};

const notifyPostLike = async (actorId: string, postId: string) => {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { id: true, authorId: true, title: true, caption: true, deletedAt: true },
  });
  if (!post || post.deletedAt || post.authorId === actorId) return null;
  if (!(await isEligibleUser(post.authorId))) return null;
  if (await isBlockedBetween(post.authorId, actorId)) return null;

  const aggregateKey = `POST_LIKE:${post.id}`;
  const existing = await db.notification.findUnique({
    where: {
      recipientId_aggregateKey: {
        recipientId: post.authorId,
        aggregateKey,
      },
    },
  });

  let notificationId: string;
  if (existing) {
    await db.notificationActor.upsert({
      where: {
        notificationId_actorId: {
          notificationId: existing.id,
          actorId,
        },
      },
      update: { actedAt: new Date() },
      create: { notificationId: existing.id, actorId },
    });

    const count = await db.notificationActor.count({
      where: { notificationId: existing.id },
    });

    const updated = await db.notification.update({
      where: { id: existing.id },
      data: {
        actorId,
        actorCount: count,
        message: buildAggregatedLikeMessage('post', count),
        readAt: null,
        dismissedAt: null,
        createdAt: new Date(),
      },
      include: notificationInclude,
    });
    notificationId = updated.id;
    const serialized = serializeNotification(updated);
    emitToUser(post.authorId, 'notification:new', serialized);
    return serialized;
  }

  const created = await db.notification.create({
    data: {
      recipientId: post.authorId,
      actorId,
      type: 'POST_LIKE',
      aggregateKey,
      actorCount: 1,
      message: buildAggregatedLikeMessage('post', 1),
      link: `/post/${post.id}`,
      iconType: 'HEART',
      postId: post.id,
      actors: {
        create: { actorId },
      },
    },
    include: notificationInclude,
  });
  notificationId = created.id;
  void notificationId;
  const serialized = serializeNotification(created);
  emitToUser(post.authorId, 'notification:new', serialized);
  return serialized;
};

const removeLikeActor = async (
  kind: 'post' | 'comment',
  targetId: string,
  recipientId: string,
  actorId: string,
) => {
  const aggregateKey = `${kind.toUpperCase()}_LIKE:${targetId}`;
  const existing = await prisma.notification.findUnique({
    where: { recipientId_aggregateKey: { recipientId, aggregateKey } },
  });
  if (!existing) return;

  await prisma.notificationActor.deleteMany({ where: { notificationId: existing.id, actorId } });
  const remaining = await prisma.notificationActor.findMany({
    where: { notificationId: existing.id },
    orderBy: { actedAt: 'desc' },
  });
  if (!remaining.length) {
    await prisma.notification.delete({ where: { id: existing.id } });
    emitToUser(recipientId, 'notification:dismissed', { id: existing.id });
    return;
  }

  const updated = await prisma.notification.update({
    where: { id: existing.id },
    data: {
      actorId: remaining[0].actorId,
      actorCount: remaining.length,
      message: buildAggregatedLikeMessage(kind, remaining.length),
    },
    include: notificationInclude,
  });
  emitToUser(recipientId, 'notification:updated', serializeNotification(updated));
};

const handlePostUnlike = async (actorId: string, postId: string) => {
  const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
  if (post) await removeLikeActor('post', postId, post.authorId, actorId);
};

const notifyCommentLike = async (actorId: string, commentId: string) => {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: { id: true, userId: true, postId: true, content: true },
  });
  if (!comment || comment.userId === actorId) return null;
  if (!(await isEligibleUser(comment.userId))) return null;
  if (await isBlockedBetween(comment.userId, actorId)) return null;
  if (!await prisma.post.findFirst({
    where: { id: comment.postId, ...visiblePosts(comment.userId) },
    select: { id: true },
  })) return null;

  const aggregateKey = `COMMENT_LIKE:${comment.id}`;
  const existing = await db.notification.findUnique({
    where: {
      recipientId_aggregateKey: {
        recipientId: comment.userId,
        aggregateKey,
      },
    },
  });

  if (existing) {
    await db.notificationActor.upsert({
      where: {
        notificationId_actorId: { notificationId: existing.id, actorId },
      },
      update: { actedAt: new Date() },
      create: { notificationId: existing.id, actorId },
    });
    const count = await db.notificationActor.count({
      where: { notificationId: existing.id },
    });
    const updated = await db.notification.update({
      where: { id: existing.id },
      data: {
        actorId,
        actorCount: count,
        message: buildAggregatedLikeMessage('comment', count),
        readAt: null,
        dismissedAt: null,
        createdAt: new Date(),
      },
      include: notificationInclude,
    });
    const serialized = serializeNotification(updated);
    emitToUser(comment.userId, 'notification:new', serialized);
    return serialized;
  }

  const created = await db.notification.create({
    data: {
      recipientId: comment.userId,
      actorId,
      type: 'COMMENT_LIKE',
      aggregateKey,
      actorCount: 1,
      message: buildAggregatedLikeMessage('comment', 1),
      link: `/post/${comment.postId}`,
      iconType: 'HEART',
      postId: comment.postId,
      commentId: comment.id,
      actors: {
        create: { actorId },
      },
    },
    include: notificationInclude,
  });
  const serialized = serializeNotification(created);
  emitToUser(comment.userId, 'notification:new', serialized);
  return serialized;
};

const findMentionableUsers = (ids: string[], authorId: string) => prisma.user.findMany({
  where: {
    id: { in: [...new Set(ids.filter((id) => typeof id === 'string' && id !== authorId))].slice(0, 25) },
    status: 'ACTIVE',
    isBanned: false,
    deletedAt: null,
    blocksIssued: { none: { blockedId: authorId } },
    blocksReceived: { none: { blockerId: authorId } },
  },
  select: { id: true, name: true },
});

const resolveMentionedUserIdsFromContent = async (
  content: string,
  explicitIds: string[] = [],
  authorId: string,
): Promise<string[]> => {
  const result = new Set<string>();
  const text = content.toLowerCase();
  for (const user of await findMentionableUsers(explicitIds, authorId)) {
    const marker = `@${user.name.toLowerCase()}`;
    let index = text.indexOf(marker);
    while (index !== -1) {
      const left = text[index - 1] || ' ';
      const right = text[index + marker.length] || ' ';
      if (!/[\p{L}\p{N}_@]/u.test(left) && !/[\p{L}\p{N}_@]/u.test(right)) {
        result.add(user.id);
        break;
      }
      index = text.indexOf(marker, index + marker.length);
    }
  }

  const handles = [...text.matchAll(/(?:^|[^\p{L}\p{N}_@])@([a-z0-9._-]{2,40})(?![a-z0-9_-])/gu)]
    .map((match) => match[1].replace(/[.]+$/, ''));
  if (handles.length) {
    const profiles = await prisma.userProfile.findMany({
      where: { username: { in: handles.slice(0, 25), mode: 'insensitive' } },
      select: { userId: true },
    });
    for (const user of await findMentionableUsers(profiles.map((profile) => profile.userId), authorId)) {
      result.add(user.id);
    }
  }

  return [...result].slice(0, 25);
};

const resolveTaggedUserIds = async (ids: string[], authorId: string) =>
  (await findMentionableUsers(ids, authorId)).map((user) => user.id);

const notifyPostMentions = async (
  post: { id: string; authorId: string; groupId: string | null; mentionedUserIds: string[]; taggedUserIds: string[] },
  previousIds: string[] = [],
  actorId = post.authorId,
) => {
  const previous = new Set(previousIds);
  const tagged = new Set(post.taggedUserIds);
  const recipients = [...new Set([...post.mentionedUserIds, ...tagged])]
    .filter((recipientId) => !previous.has(recipientId));
  if (!recipients.length) return;

  const group = post.groupId
    ? await prisma.group.findUnique({ where: { id: post.groupId }, select: { name: true } })
    : null;
  const source = group ? `a post in ${group.name}` : 'a post';

  for (const recipientId of recipients) {
    await createAndEmit({
      recipientId,
      actorId,
      type: 'MENTION',
      aggregateKey: `POST_MENTION:${post.id}`,
      message: `${tagged.has(recipientId) ? 'tagged' : 'mentioned'} you in ${source}.`,
      link: `/post/${post.id}`,
      iconType: 'MENTION',
      postId: post.id,
    });
  }
};

const notifyNewCommentMentions = async (
  comment: { id: string; postId: string; userId: string; content: string; mentionedUserIds: string[] },
  previousIds: string[],
) => {
  const previous = new Set(previousIds);
  for (const recipientId of comment.mentionedUserIds) {
    if (previous.has(recipientId)) continue;
    const preview = snippet(comment.content);
    await createAndEmit({
      recipientId,
      actorId: comment.userId,
      type: 'MENTION',
      aggregateKey: `COMMENT_MENTION:${comment.id}`,
      message: preview ? `mentioned you in a comment: "${preview}"` : 'mentioned you in a comment.',
      link: `/post/${comment.postId}`,
      iconType: 'MENTION',
      postId: comment.postId,
      commentId: comment.id,
    });
  }
};

const notifyCommentAndMentions = async (params: {
  actorId: string;
  postId: string;
  commentId: string;
  parentId?: string | null;
  content: string;
  mentionedUserIds?: string[];
}) => {
  const { actorId, postId, commentId, parentId, content, mentionedUserIds = [] } = params;
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { id: true, authorId: true, deletedAt: true },
  });
  if (!post || post.deletedAt) return;

  const textPreview = snippet(content, 72);
  const link = `/post/${post.id}`;
  const notifiedUsers = new Set<string>([actorId]);

  // 1. Reply notification to parent comment author
  if (parentId) {
    const parentComment = await prisma.comment.findUnique({
      where: { id: parentId },
      select: { id: true, userId: true },
    });
    if (parentComment && !notifiedUsers.has(parentComment.userId)) {
      notifiedUsers.add(parentComment.userId);
      await createAndEmit({
        recipientId: parentComment.userId,
        actorId,
        type: 'COMMENT_REPLY',
        message: textPreview
          ? `replied to your comment: "${textPreview}"`
          : 'replied to your comment.',
        link,
        iconType: 'COMMENT',
        postId: post.id,
        commentId,
      });
    }
  }

  // 2. Mention notifications (deduplicated against reply recipient)
  const resolvedMentionIds = await resolveMentionedUserIdsFromContent(
    content,
    mentionedUserIds,
    actorId
  );

  for (const mentionedId of resolvedMentionIds) {
    if (notifiedUsers.has(mentionedId)) continue;
    notifiedUsers.add(mentionedId);
    await createAndEmit({
      recipientId: mentionedId,
      actorId,
      type: 'MENTION',
      aggregateKey: `COMMENT_MENTION:${commentId}`,
      message: textPreview
        ? `mentioned you in a comment: "${textPreview}"`
        : 'mentioned you in a comment.',
      link,
      iconType: 'MENTION',
      postId: post.id,
      commentId,
    });
  }

  // 3. Post comment notification to post author (if not already notified via reply or mention)
  if (!notifiedUsers.has(post.authorId)) {
    notifiedUsers.add(post.authorId);
    await createAndEmit({
      recipientId: post.authorId,
      actorId,
      type: 'POST_COMMENT',
      message: textPreview
        ? `commented on your post: "${textPreview}"`
        : 'commented on your post.',
      link,
      iconType: 'COMMENT',
      postId: post.id,
      commentId,
    });
  }
};

export const NotificationService = {
  listForUser,
  markRead,
  dismissNotification,
  notifyFriendRequest,
  resolveFriendRequestNotification,
  notifyFriendAccepted,
  notifyGroupInvite,
  resolveGroupInviteNotification,
  notifyGroupMembership,
  notifyGroupLeadershipInvitation,
  resolveGroupLeadershipNotification,
  notifyGroupJoinApproved,
  notifyGroupPostPending,
  notifyGroupPostReport,
  notifyGroupPostReportOutcome,
  resolveGroupPostReview,
  dismissGroupPostReview,
  notifyPostLike,
  handlePostUnlike,
  removeLikeActor,
  notifyCommentLike,
  notifyCommentAndMentions,
  resolveMentionedUserIdsFromContent,
  resolveTaggedUserIds,
  notifyPostMentions,
  notifyNewCommentMentions,
  serializeNotification,
};

export default NotificationService;


import { lockActiveAccount } from '../../lib/auth-security.js';
import { visibleAccount, visiblePostAuthor } from '../../shared/privacy/account-visibility.js';
import type { Prisma } from '../../generated/prisma/client.js';
import crypto from 'node:crypto';
import prisma from '../../lib/prisma.js';
import slugify from 'slugify';
import { discoverableGroups, groupAdminWhere, groupOwnerWhere, lockGroupRow } from './group-visibility.js';
import { NotificationService } from '../notifications/notification.service.js';
import { getGroupRules, validateGroupRulesAcceptance, type GroupRulesAcceptance } from './group-rules.service.js';
import { inviteGroupLeadership } from './group-leadership.service.js';
import { assertNotGroupBanned, canRestrictMember, isGroupBanned } from './group-ban.service.js';
import { withdrawFromGroupChallenges } from './group-challenge.service.js';
import { reviewableGroupPosts } from './group-post-review-policy.js';
import { closeDepartingMemberSubmissions, dismissDepartingMemberReviews } from './group-post-review.service.js';

import { GROUP_PAGE_SIZE, groupPage, groupPagePosition } from './group-pagination.js';

const db = prisma as any;
type GroupQueuePageArgs = { after?: string | null; search?: string | null };

interface CreateGroupInput {
  name: string;
  description?: string;
  coverImage?: string;
  avatar?: string;
  privacy?: 'PUBLIC' | 'PRIVATE';
  discoverability?: 'VISIBLE' | 'HIDDEN';
  joinMode?: 'DIRECT' | 'ADMIN_APPROVAL';
  requiresPostApproval?: boolean;
  invitedUserIds?: string[];
}

interface UpdateGroupSettingsInput {
  name?: string;
  description?: string | null;
  coverImage?: string | null;
  avatar?: string | null;
  privacy?: 'PUBLIC' | 'PRIVATE';
  discoverability?: 'VISIBLE' | 'HIDDEN';
  joinMode?: 'DIRECT' | 'ADMIN_APPROVAL';
  requiresPostApproval?: boolean;
  challengeCreatorPolicy?: 'STAFF' | 'MEMBERS';
}

const getEffectiveOwnerId = (group: { ownerId?: string | null; createdById?: string | null }) =>
  group.ownerId || group.createdById || null;

function ensureMembershipOpen<T extends { status: string }>(group: T | null | undefined): asserts group is T {
  if (!group || group.status === 'DELETED') throw new Error('Group not found.');
  if (group.status === 'ARCHIVED') throw new Error('Unarchive this group before changing membership.');
}

const isUserGroupStaff = async (
  group: { id: string; ownerId?: string | null; createdById?: string | null },
  userId?: string | null,
  client: Prisma.TransactionClient = prisma,
) => {
  if (!userId) return false;
  if (getEffectiveOwnerId(group) === userId) return true;
  const membership = await client.groupMember.findUnique({
    where: { groupId_userId: { groupId: group.id, userId } },
    select: { role: true, isApproved: true },
  });
  return Boolean(
    membership?.isApproved && ['ADMIN', 'MODERATOR'].includes(membership.role)
  );
};

async function lockOpenGroup(tx: Prisma.TransactionClient, groupId: string) {
  await lockGroupRow(tx, groupId);
  const group = await tx.group.findUnique({ where: { id: groupId } });
  ensureMembershipOpen(group);
  return group;
}

const createGroup = async (userId: string, data: CreateGroupInput) => {
  const {
    name,
    description,
    coverImage,
    avatar,
    privacy = 'PUBLIC',
    discoverability = 'VISIBLE',
    joinMode = 'DIRECT',
    requiresPostApproval = false,
    invitedUserIds = [],
  } = data;

  if (!name || !name.trim()) throw new Error('Group name is required.');

  const baseSlug = (slugify as any).default ? (slugify as any).default(name, { lower: true, strict: true }) : (slugify as any)(name, { lower: true, strict: true }) || 'group';
  let slug = baseSlug;
  let counter = 1;

  while (await prisma.group.findUnique({ where: { slug } })) {
    slug = `${baseSlug}-${counter}`;
    counter++;
  }

  const candidateIds = Array.from(new Set(invitedUserIds.filter((id) => id && id !== userId)));
  let validInvitedIds: string[] = [];
  if (candidateIds.length > 0) {
    const existingUsers = await prisma.user.findMany({
      where: { id: { in: candidateIds }, ...visibleAccount, isBanned: false },
      select: { id: true },
    });
    validInvitedIds = existingUsers.map((u) => u.id);
  }

  const createdGroup = await prisma.$transaction(async (tx) => {
    await lockActiveAccount(tx, userId);
    return tx.group.create({
      data: {
        name: name.trim(),
        slug,
        description,
        coverImage,
        avatar,
        privacy,
        discoverability,
        joinMode: joinMode === 'ADMIN_APPROVAL' ? 'ADMIN_APPROVAL' : 'DIRECT',
        requiresPostApproval: Boolean(requiresPostApproval),
        ownerId: userId,
        createdById: userId,
        members: {
          create: [
            {
              userId,
              role: 'ADMIN',
              isApproved: true,
            },
          ],
        },
      },
      include: {
        owner: {
          select: { id: true, name: true, image: true },
        },
        createdBy: {
          select: { id: true, name: true, image: true },
        },
        members: {
          include: {
            user: { select: { id: true, name: true, image: true } },
          },
        },
        _count: {
          select: {
            members: { where: { isApproved: true, user: visibleAccount } },
            posts: { where: { status: 'PUBLISHED', ...visiblePostAuthor } },
          },
        },
      },
    });
  });

  if (validInvitedIds.length > 0) {
    await Promise.all(
      validInvitedIds.map(async (inviteeId) => {
        try {
          const invitation = await db.groupInvitation.upsert({
            where: { groupId_inviteeId: { groupId: createdGroup.id, inviteeId } },
            update: {
              inviterId: userId,
              role: 'MEMBER',
              status: 'PENDING',
              respondedAt: null,
            },
            create: {
              groupId: createdGroup.id,
              inviterId: userId,
              inviteeId,
              role: 'MEMBER',
              status: 'PENDING',
            },
          });
          await NotificationService.notifyGroupInvite(
            userId,
            inviteeId,
            { id: createdGroup.id, name: createdGroup.name, slug: createdGroup.slug },
            invitation.id
          );
        } catch {
          /* ignore individual invite failure */
        }
      })
    );
  }

  return createdGroup;
};

const findGroups = async (
  search?: string, myGroups?: boolean, currentUserId?: string,
  page?: { after?: string | null; category?: string | null },
) => {
  if (myGroups && !currentUserId) return [];

  const activeOrPaused: Prisma.GroupWhereInput = { status: { in: ['ACTIVE', 'PAUSED'] } };
  const membership: Prisma.GroupWhereInput[] = currentUserId ? [
    groupOwnerWhere(currentUserId),
    { members: { some: { userId: currentUserId, isApproved: true } } },
  ] : [];
  const andConditions: Prisma.GroupWhereInput[] = [];
  if (myGroups && currentUserId) {
    andConditions.push({
      OR: [
        { ...activeOrPaused, OR: membership },
        { status: 'ARCHIVED', ...groupAdminWhere(currentUserId) },
      ],
    });
  } else {
    andConditions.push(discoverableGroups(currentUserId));
  }

  for (const term of [search, page?.category]) {
    const text = term?.trim();
    if (text) andConditions.push({
      OR: [
        { name: { contains: text, mode: 'insensitive' } },
        { description: { contains: text, mode: 'insensitive' } },
      ],
    });
  }
  if (page?.after) andConditions.push(groupPagePosition(page.after));

  const groups = await prisma.group.findMany({
    where: { AND: andConditions },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: page ? GROUP_PAGE_SIZE + 1 : undefined,
    include: {
      _count: {
        select: {
          members: { where: { isApproved: true, user: visibleAccount } },
          posts: { where: { status: 'PUBLISHED', ...visiblePostAuthor } },
        },
      },
      owner: {
        select: { id: true, name: true, image: true },
      },
      createdBy: {
        select: { id: true, name: true, image: true },
      },
      members: currentUserId
        ? {
            where: { userId: currentUserId },
            select: { role: true, isApproved: true },
          }
        : false,
    },
  });

  return groups.map((g: any) => ({
    ...g,
    ownerId: getEffectiveOwnerId(g),
    memberCount: g._count.members,
    postCount: g._count.posts,
    myMembership: currentUserId && g.members && g.members[0] ? g.members[0] : null,
    members: undefined,
  }));
};

const getGroups = (search?: string, myGroups?: boolean, currentUserId?: string) =>
  findGroups(search, myGroups, currentUserId);

const getGroupDirectoryPage = async (currentUserId: string | undefined, args: GroupQueuePageArgs & { category?: string | null }) =>
  groupPage(await findGroups(args.search ?? undefined, false, currentUserId, args));

const getGroupBySlug = async (
  slug: string,
  currentUserId?: string,
  _currentUserRole?: string,
  memberLimit = 100,
) => {
  const group = await prisma.group.findUnique({
    where: { slug },
    include: {
      owner: {
        select: { id: true, name: true, image: true },
      },
      createdBy: {
        select: { id: true, name: true, image: true },
      },
      members: {
        where: { isApproved: true, user: visibleAccount },
        take: Math.max(1, Math.min(100, memberLimit)),
        orderBy: { id: 'asc' },
        include: {
          user: { select: { id: true, name: true, image: true, role: true } },
        },
      },
      _count: {
        select: {
          members: { where: { isApproved: true, user: visibleAccount } },
          posts: { where: { status: 'PUBLISHED', ...visiblePostAuthor } },
        },
      },
    },
  });

  if (!group || group.status === 'DELETED') throw new Error('Group not found.');

  let myMembership = null;
  let myPendingInvite = null;
  let isBannedFromGroup = false;
  if (currentUserId) {
    [myMembership, myPendingInvite, isBannedFromGroup] = await Promise.all([
      prisma.groupMember.findUnique({
        where: {
          groupId_userId: {
            groupId: group.id,
            userId: currentUserId,
          },
        },
      }),
      db.groupInvitation.findFirst({
        where: {
          groupId: group.id,
          inviteeId: currentUserId,
          status: 'PENDING',
        },
        include: {
          inviter: { select: { id: true, name: true, image: true } },
        },
      }),
      isGroupBanned(group.id, currentUserId),
    ]);
  }

  const effectiveOwnerId = getEffectiveOwnerId(group);
  const isOwner = Boolean(currentUserId && effectiveOwnerId === currentUserId);
  const isGroupStaff = Boolean(
    isOwner ||
      (myMembership &&
        ['ADMIN', 'MODERATOR'].includes(myMembership.role) &&
        myMembership.isApproved)
  );

  if (group.status === 'ARCHIVED' && !isOwner && !(myMembership?.role === 'ADMIN' && myMembership.isApproved)) {
    throw new Error('This group has been archived.');
  }
  if (group.discoverability === 'HIDDEN' && !isOwner && !myMembership && !myPendingInvite) {
    return null;
  }

  const canSeeStaffCounts = isGroupStaff && !isBannedFromGroup;
  const canSeeOwnPendingPosts = Boolean(currentUserId && !isBannedFromGroup && (isOwner || myMembership?.isApproved));
  const pendingPostsWhere = reviewableGroupPosts(group.id);
  const [pendingRequestsCount, pendingPostsCount, bannedMembersCount, pendingGroupReportsCount, myPendingPostsCount] =
    await Promise.all([
      canSeeStaffCounts ? prisma.groupMember.count({
        where: { groupId: group.id, isApproved: false },
      }) : 0,
      canSeeStaffCounts ? prisma.post.count({ where: pendingPostsWhere }) : 0,
      canSeeStaffCounts ? prisma.groupBan.count({ where: { groupId: group.id } }) : 0,
      canSeeStaffCounts ? prisma.groupPostReport.count({ where: { groupId: group.id, status: 'PENDING' } }) : 0,
      canSeeOwnPendingPosts ? prisma.post.count({ where: { ...pendingPostsWhere, authorId: currentUserId } }) : 0,
    ]);

  const canViewMembers = !isBannedFromGroup && ((group.privacy === 'PUBLIC' && group.discoverability === 'VISIBLE') ||
    Boolean(myMembership?.isApproved) || isOwner);
  const myMembershipStatus = myMembership
    ? myMembership.isApproved
      ? 'APPROVED'
      : 'PENDING'
    : isOwner
    ? 'APPROVED'
    : 'NONE';

  return {
    ...group,
    ownerId: effectiveOwnerId,
    owner: group.owner || group.createdBy || null,
    members: canViewMembers ? group.members : [],
    memberCount: group._count.members,
    postCount: group._count.posts,
    myMembership,
    myMembershipStatus,
    myPendingInvite: !isBannedFromGroup && myPendingInvite
      ? {
          id: myPendingInvite.id,
          role: myPendingInvite.role,
          inviter: myPendingInvite.inviter,
          requiresAdminApproval: group.joinMode === 'ADMIN_APPROVAL' &&
            (group.privacy === 'PRIVATE' || !await isUserGroupStaff(group, myPendingInvite.inviterId)),
          createdAt:
            myPendingInvite.createdAt instanceof Date
              ? myPendingInvite.createdAt.toISOString()
              : String(myPendingInvite.createdAt || ''),
        }
      : null,
    canModerate: isGroupStaff,
    pendingRequestsCount,
    pendingPostsCount,
    myPendingPostsCount,
    bannedMembersCount,
    pendingGroupReportsCount,
    isBannedFromGroup,
  };
};

export interface GroupMembersPageArgs {
  groupId: string;
  first?: number;
  after?: string;
  search?: string;
  role?: 'ADMIN' | 'MODERATOR';
}

const getMembersPage = async (args: GroupMembersPageArgs, viewerId?: string) => {
  const group = await prisma.group.findUnique({
    where: { id: args.groupId, ...(viewerId ? { bans: { none: { userId: viewerId } } } : {}) },
    select: {
      createdById: true, ownerId: true, privacy: true, discoverability: true, status: true,
      members: viewerId ? { where: { userId: viewerId, isApproved: true }, select: { role: true } } : false,
    },
  });
  const empty = { nodes: [], endCursor: null, totalCount: 0, adminsCount: 0, moderatorsCount: 0 };
  if (!group || group.status === 'DELETED') return empty;
  const isOwner = Boolean(viewerId && (group.ownerId || group.createdById) === viewerId);
  const membership = group.members?.[0];
  if (group.status === 'ARCHIVED' && !isOwner && membership?.role !== 'ADMIN') return empty;
  if ((group.privacy !== 'PUBLIC' || group.discoverability === 'HIDDEN') && !isOwner && !membership) return empty;

  const all: Prisma.GroupMemberWhereInput = { groupId: args.groupId, isApproved: true, user: visibleAccount };
  const ownerId = getEffectiveOwnerId(group);
  const admin: Prisma.GroupMemberWhereInput = ownerId
    ? { OR: [{ role: 'ADMIN' }, { userId: ownerId }] }
    : { role: 'ADMIN' };
  const moderator: Prisma.GroupMemberWhereInput = {
    role: 'MODERATOR',
    ...(ownerId ? { userId: { not: ownerId } } : {}),
  };
  const search = args.search?.trim();
  const limit = Math.max(1, Math.min(50, args.first ?? 25));
  const rows = await prisma.groupMember.findMany({
    where: {
      AND: [
        all,
        ...(args.role ? [args.role === 'ADMIN' ? admin : moderator] : []),
        ...(args.after ? [{ id: { gt: args.after } }] : []),
        ...(search ? [{
          user: { OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { profile: { username: { contains: search, mode: 'insensitive' as const } } },
          ] },
        }] : []),
      ],
    },
    orderBy: { id: 'asc' },
    take: limit + 1,
    include: { user: { select: { id: true, name: true, image: true, profile: { select: { username: true } } } } },
  });
  const nodes = rows.slice(0, limit);
  let counts = {};
  if (!args.after) {
    const [totalCount, adminsCount, moderatorsCount] = await Promise.all([
      prisma.groupMember.count({ where: all }),
      prisma.groupMember.count({ where: { AND: [all, admin] } }),
      prisma.groupMember.count({ where: { AND: [all, moderator] } }),
    ]);
    counts = { totalCount, adminsCount, moderatorsCount };
  }
  return {
    ...counts,
    nodes: nodes.map(({ user, ...member }) => ({
      ...member,
      user: { id: user.id, name: user.name, image: user.image, username: user.profile?.username },
    })),
    endCursor: rows.length > limit ? nodes.at(-1)?.id : null,
  };
};

const joinGroup = async (userId: string, groupIdOrSlug: string, acceptance?: GroupRulesAcceptance | null) => {
  const group = await prisma.group.findFirst({
    where: {
      OR: [{ id: groupIdOrSlug }, { slug: groupIdOrSlug }],
    },
  });
  ensureMembershipOpen(group);

  const existingMember = await prisma.groupMember.findUnique({
    where: {
      groupId_userId: { groupId: group.id, userId },
    },
  });

  if (existingMember) {
    if (existingMember.isApproved) {
      throw new Error('You are already an active member of this group.');
    } else {
      throw new Error('Your membership request is currently pending approval.');
    }
  }

  const pendingInvite = await db.groupInvitation.findUnique({
    where: { groupId_inviteeId: { groupId: group.id, inviteeId: userId } },
  });

  if (pendingInvite && pendingInvite.status === 'PENDING') {
    const res = await respondToInvitation(userId, pendingInvite.id, 'ACCEPT', acceptance);
    const membership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId } },
    });
    return { isApproved: Boolean(res.isApproved), membership };
  }

  const membership = await prisma.$transaction(async (tx) => {
    const current = await lockOpenGroup(tx, group.id);
    await assertNotGroupBanned(group.id, userId, tx);
    if (current.discoverability === 'HIDDEN') throw new Error('You need an invitation to join this group.');
    const rules = await validateGroupRulesAcceptance(tx, current, acceptance);
    return tx.groupMember.create({
      data: { groupId: group.id, userId, role: 'MEMBER', isApproved: current.joinMode !== 'ADMIN_APPROVAL', ...rules },
    });
  });

  await NotificationService.notifyGroupMembership(userId, group, membership).catch(console.error);

  return { isApproved: membership.isApproved, membership };
};

const leaveGroup = async (userId: string, groupIdOrSlug: string) => {
  const group = await prisma.group.findFirst({
    where: {
      OR: [{ id: groupIdOrSlug }, { slug: groupIdOrSlug }],
    },
  });
  ensureMembershipOpen(group);

  const closedPosts = await prisma.$transaction(async (tx) => {
    const current = await lockOpenGroup(tx, group.id);
    if (getEffectiveOwnerId(current) === userId) {
      throw new Error('Transfer ownership before leaving the group.');
    }
    const removed = await tx.groupMember.deleteMany({ where: { groupId: group.id, userId } });
    if (!removed.count) return [];
    await withdrawFromGroupChallenges(tx, group.id, userId);
    return closeDepartingMemberSubmissions(tx, group.id, userId);
  });

  await dismissDepartingMemberReviews(group.id, closedPosts);
  return { groupId: group.id };
};

const handleJoinRequest = async (
  callerUserId: string,
  _callerRole: string,
  groupId: string,
  memberId: string,
  action: 'APPROVE' | 'REJECT'
) => {
  const { group, member } = await prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupId);
    if (!await isUserGroupStaff(group, callerUserId, tx)) {
      throw new Error('Only group admins and moderators can process join requests.');
    }
    const where = { id: memberId, groupId, isApproved: false };
    const targetMember = await tx.groupMember.findFirst({ where });
    if (!targetMember) throw new Error('Membership request not found in this group.');

    if (action === 'APPROVE') await assertNotGroupBanned(groupId, targetMember.userId, tx);
    const member = action === 'APPROVE'
      ? await tx.groupMember.update({ where, data: { isApproved: true, role: 'MEMBER' } })
      : await tx.groupMember.delete({ where });
    return { group, member };
  });
  if (action === 'APPROVE') {
    await Promise.all([
      NotificationService.notifyGroupJoinApproved(callerUserId, member.userId, group).catch(console.error),
      NotificationService.notifyGroupMembership(member.userId, group, member).catch(console.error),
    ]);
  }
  return member;
};

const updateMemberRole = async (
  callerUserId: string,
  _callerRole: string,
  groupId: string,
  memberId: string,
  newRole: 'ADMIN' | 'MODERATOR' | 'MEMBER'
) => {
  if (newRole !== 'MEMBER') throw new Error('Send a leadership invitation to change a member’s role.');

  return await prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupId);

    const effectiveOwnerId = getEffectiveOwnerId(group);
    const isOwner = effectiveOwnerId === callerUserId;

    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: callerUserId } },
    });

    const isGroupAdmin =
      isOwner || Boolean(callerMembership?.isApproved && callerMembership.role === 'ADMIN');

    if (!isGroupAdmin) {
      throw new Error('Only a Group Admin can change member roles.');
    }

    const targetMember = await tx.groupMember.findUnique({ where: { id: memberId } });
    if (!targetMember || targetMember.groupId !== groupId || !targetMember.isApproved) {
      throw new Error('Member not found in this group.');
    }

    if (targetMember.userId === callerUserId) {
      throw new Error('You cannot change your own role here.');
    }

    if (targetMember.userId === effectiveOwnerId) {
      throw new Error('Cannot demote the group owner.');
    }

    if (targetMember.role === 'ADMIN' && !isOwner) {
      throw new Error('Only the group owner can change another admin’s role.');
    }

    if (targetMember.role === 'ADMIN') {
      const adminCount = await tx.groupMember.count({
        where: { groupId, role: 'ADMIN', isApproved: true },
      });
      if (adminCount <= 1) {
        throw new Error('Cannot demote the last active admin of the group.');
      }
    }

    return await tx.groupMember.update({
      where: { id: memberId },
      data: { role: newRole },
      include: { user: { select: { id: true, name: true, image: true } } },
    });
  });
};

const removeOrBanMember = async (
  callerUserId: string,
  groupId: string,
  memberId: string,
  ban: boolean,
) => {
  const { invitations, closedPosts } = await prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupId);

    const effectiveOwnerId = getEffectiveOwnerId(group);
    const isOwner = effectiveOwnerId === callerUserId;

    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: callerUserId } },
    });

    const actorRole = isOwner ? 'OWNER' : callerMembership?.isApproved ? callerMembership.role : 'MEMBER';
    if (actorRole === 'MEMBER') throw new Error('Only group admins and moderators can remove or ban members.');

    const targetMember = await tx.groupMember.findUnique({ where: { id: memberId } });
    if (!targetMember || targetMember.groupId !== groupId || (ban && !targetMember.isApproved)) {
      throw new Error('Member not found in this group.');
    }

    if (targetMember.userId === effectiveOwnerId) {
      throw new Error('The group owner cannot be removed or banned.');
    }

    if (targetMember.userId === callerUserId) {
      throw new Error('Use Leave Group to leave the group.');
    }

    if (!canRestrictMember(actorRole, targetMember.role)) {
      throw new Error('Your group role does not allow you to remove or ban this member.');
    }

    await withdrawFromGroupChallenges(tx, groupId, targetMember.userId, callerUserId);
    const closedPosts = await closeDepartingMemberSubmissions(tx, groupId, targetMember.userId);
    await tx.groupMember.delete({ where: { id: memberId } });
    if (!ban) return { invitations: [], closedPosts };

    await tx.groupBan.create({
      data: { groupId, userId: targetMember.userId, bannedById: callerUserId, formerRole: targetMember.role },
    });
    const now = new Date();
    await tx.groupInviteLink.updateMany({
      where: { groupId, createdById: targetMember.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    const invitations = await tx.groupInvitation.updateManyAndReturn({
      where: {
        groupId,
        status: 'PENDING',
        OR: [{ inviteeId: targetMember.userId }, { inviterId: targetMember.userId }],
      },
      data: { status: 'CANCELLED', respondedAt: now },
      select: { id: true, inviteeId: true },
    });
    return { invitations, closedPosts };
  });
  await Promise.all([
    dismissDepartingMemberReviews(groupId, closedPosts),
    ...invitations.map(({ id, inviteeId }) =>
      NotificationService.resolveGroupInviteNotification(inviteeId, id, 'CANCELLED').catch(console.error)),
  ]);
  return true;
};

const removeMember = (callerUserId: string, _callerRole: string, groupId: string, memberId: string) =>
  removeOrBanMember(callerUserId, groupId, memberId, false);

const banMember = (callerUserId: string, groupId: string, memberId: string) =>
  removeOrBanMember(callerUserId, groupId, memberId, true);

const addMember = async (
  callerUserId: string,
  _callerRole: string,
  groupId: string,
  userId: string,
  role: 'ADMIN' | 'MODERATOR' | 'MEMBER' = 'MEMBER'
) => {
  if (role !== 'MEMBER') throw new Error('Send a leadership invitation to change a member’s role.');
  return prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupId);
    await assertNotGroupBanned(groupId, userId, tx);
    if (group.discoverability === 'HIDDEN' || group.joinMode === 'ADMIN_APPROVAL' || (await getGroupRules(group, tx)).length) {
      throw new Error('Send a group invitation so this person can complete the joining process.');
    }
    const where = { groupId_userId: { groupId, userId } };
    const caller = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: callerUserId } },
    });
    const admin = getEffectiveOwnerId(group) === callerUserId || (caller?.isApproved && caller.role === 'ADMIN');
    if (!admin && !(caller?.isApproved && caller.role === 'MODERATOR' && role === 'MEMBER')) {
      throw new Error('Only authorized group staff can add members directly.');
    }
    const targetUser = await tx.user.findFirst({ where: { id: userId, deletedAt: null, isBanned: false, status: 'ACTIVE' } });
    if (!targetUser) throw new Error('User not found.');
    const existing = await tx.groupMember.findUnique({ where });
    if (existing?.isApproved) throw new Error('This user is already a member of the group.');
    return tx.groupMember.upsert({
      where,
      create: { groupId, userId, role, isApproved: true },
      update: { isApproved: true, role: 'MEMBER' },
      include: { user: { select: { id: true, name: true, image: true } } },
    });
  });
};

const inviteMember = async (
  callerUserId: string,
  callerRole: string,
  groupId: string,
  inviteeId: string,
  role: 'ADMIN' | 'MODERATOR' | 'MEMBER' = 'MEMBER'
) => {
  const group = await prisma.group.findUnique({ where: { id: groupId } });
  ensureMembershipOpen(group);
  if (role !== 'MEMBER') throw new Error('Invitations grant a member role. Use the Members page to change roles.');

  if (callerUserId === inviteeId) {
    throw new Error('You cannot invite yourself to a group.');
  }

  const callerMembership = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: callerUserId } },
  });

  const isMember = getEffectiveOwnerId(group) === callerUserId || Boolean(callerMembership?.isApproved);
  const isPlatformAdmin = callerRole === 'ADMIN';

  if (!isMember && !isPlatformAdmin) {
    throw new Error('You must be a member to invite people to this group.');
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: inviteeId },
    select: { id: true, name: true, image: true, isBanned: true, deletedAt: true },
  });
  if (!targetUser || targetUser.isBanned || targetUser.deletedAt) {
    throw new Error('User not found.');
  }

  const blocked = await prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: callerUserId, blockedId: inviteeId },
        { blockerId: inviteeId, blockedId: callerUserId },
      ],
    },
    select: { id: true },
  });
  if (blocked) {
    throw new Error('Unable to invite this user.');
  }

  const existingMember = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: inviteeId } },
  });
  if (existingMember?.isApproved) {
    throw new Error('This user is already a member of the group.');
  }

  const invitation = await prisma.$transaction(async (tx) => {
    await lockOpenGroup(tx, groupId);
    await assertNotGroupBanned(groupId, callerUserId, tx);
    await assertNotGroupBanned(groupId, inviteeId, tx);
    return tx.groupInvitation.upsert({
      where: { groupId_inviteeId: { groupId, inviteeId } },
      update: {
        inviterId: callerUserId,
        role: 'MEMBER',
        status: 'PENDING',
        respondedAt: null,
      },
      create: {
        groupId,
        inviterId: callerUserId,
        inviteeId,
        role: 'MEMBER',
        status: 'PENDING',
      },
      include: { invitee: { select: { id: true, name: true, image: true } } },
    });
  });

  await NotificationService.notifyGroupInvite(
    callerUserId,
    inviteeId,
    { id: group.id, name: group.name, slug: group.slug },
    invitation.id
  ).catch(() => {});

  return invitation;
};

const respondToInvitation = async (
  userId: string,
  invitationId: string,
  action: 'ACCEPT' | 'DECLINE',
  acceptance?: GroupRulesAcceptance | null,
) => {
  const invitation = await db.groupInvitation.findUnique({
    where: { id: invitationId },
    include: { group: true },
  });

  if (!invitation || invitation.inviteeId !== userId) {
    throw new Error('Group invitation not found.');
  }

  if (invitation.status !== 'PENDING') {
    await NotificationService.resolveGroupInviteNotification(
      userId,
      invitation.id,
      invitation.status === 'ACCEPTED' ? 'ACCEPTED' : 'DECLINED'
    ).catch(() => {});
    const existing = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: invitation.groupId, userId } },
      select: { isApproved: true },
    });
    const isApproved = Boolean(existing?.isApproved);
    return { success: true, status: invitation.status === 'ACCEPTED' && existing && !isApproved ? 'PENDING_APPROVAL' : invitation.status, isApproved, groupSlug: invitation.group?.slug };
  }

  if (!invitation.group || invitation.group.status === 'DELETED') {
    throw new Error('This group no longer exists.');
  }

  const now = new Date();
  if (action === 'ACCEPT') {
    const result = await prisma.$transaction(async (tx) => {
      const group = await lockOpenGroup(tx, invitation.groupId);
      await assertNotGroupBanned(group.id, userId, tx);
      const inviterIsStaff = await isUserGroupStaff(group, invitation.inviterId, tx);
      const where = { groupId_userId: { groupId: group.id, userId } };
      const existing = await tx.groupMember.findUnique({ where });
      const isApproved = existing ? existing.isApproved : !requiresJoinApproval(group, inviterIsStaff);
      const rules = existing ? {} : await validateGroupRulesAcceptance(tx, group, acceptance);
      await tx.groupInvitation.update({
        where: { id: invitation.id, status: 'PENDING' },
        data: { status: 'ACCEPTED', respondedAt: now },
      });
      const membership = existing ?? await tx.groupMember.create({
        data: { groupId: group.id, userId, role: 'MEMBER', isApproved, ...rules },
      });
      return { group, membership, isNew: !existing };
    });

    await NotificationService.resolveGroupInviteNotification(
      userId,
      invitation.id,
      'ACCEPTED'
    ).catch(() => {});

    if (result.isNew) {
      await NotificationService.notifyGroupMembership(userId, result.group, result.membership).catch(console.error);
    }

    return {
      success: true,
      status: result.membership.isApproved ? 'ACCEPTED' : 'PENDING_APPROVAL',
      isApproved: result.membership.isApproved,
      groupSlug: invitation.group.slug,
    };
  }

  await prisma.groupInvitation.update({
    where: { id: invitation.id, status: 'PENDING' },
    data: { status: 'DECLINED', respondedAt: now },
  });

  await NotificationService.resolveGroupInviteNotification(
    userId,
    invitation.id,
    'DECLINED'
  ).catch(() => {});
  return {
    success: true,
    status: 'DECLINED',
    isApproved: false,
    groupSlug: invitation.group.slug,
  };
};

const getOrCreateInviteLink = async (
  callerUserId: string,
  callerRole: string,
  groupId: string
) => {
  const groupRef = await prisma.group.findFirst({
    where: { OR: [{ id: groupId }, { slug: groupId }] },
  });
  ensureMembershipOpen(groupRef);

  return prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupRef.id);
    await assertNotGroupBanned(group.id, callerUserId, tx);
    const isStaff = await isUserGroupStaff(group, callerUserId, tx);
    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: callerUserId } },
    });
    const isMember = isStaff || Boolean(callerMembership?.isApproved) || callerRole === 'ADMIN';
    if (!isMember) {
      throw new Error('You must be a group member to create an invite link.');
    }

    const now = new Date();
    const existing = await tx.groupInviteLink.findFirst({
      where: {
        groupId: group.id,
        createdById: callerUserId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      // Keep isStaffLink aligned with caller's current staff permission
      if (existing.isStaffLink !== isStaff) {
        return await tx.groupInviteLink.update({
          where: { id: existing.id },
          data: { isStaffLink: isStaff },
        });
      }
      return existing;
    }

    return await tx.groupInviteLink.create({
      data: {
        groupId: group.id,
        createdById: callerUserId,
        token: crypto.randomBytes(18).toString('base64url'),
        isStaffLink: isStaff,
      },
    });
  });
};

const regenerateInviteLink = async (
  callerUserId: string,
  callerRole: string,
  groupId: string
) => {
  const groupRef = await prisma.group.findFirst({
    where: { OR: [{ id: groupId }, { slug: groupId }] },
  });
  ensureMembershipOpen(groupRef);

  return prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, groupRef.id);
    await assertNotGroupBanned(group.id, callerUserId, tx);
    const isStaff = await isUserGroupStaff(group, callerUserId, tx);
    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: callerUserId } },
    });
    const isMember = isStaff || Boolean(callerMembership?.isApproved) || callerRole === 'ADMIN';
    if (!isMember) {
      throw new Error('You must be a group member to regenerate an invite link.');
    }

    const now = new Date();
    await tx.groupInviteLink.updateMany({
      where: { groupId: group.id, createdById: callerUserId, revokedAt: null },
      data: { revokedAt: now },
    });

    return await tx.groupInviteLink.create({
      data: {
        groupId: group.id,
        createdById: callerUserId,
        token: crypto.randomBytes(18).toString('base64url'),
        isStaffLink: isStaff,
      },
    });
  });
};

const revokeInviteLink = async (
  callerUserId: string,
  callerRole: string,
  groupId: string,
  linkId?: string
) => {
  const group = await prisma.group.findFirst({
    where: { OR: [{ id: groupId }, { slug: groupId }] },
  });
  if (!group || group.status === 'DELETED') throw new Error('Group not found.');

  const isStaff = (await isUserGroupStaff(group, callerUserId)) || callerRole === 'ADMIN';
  const now = new Date();

  if (linkId) {
    const link = await db.groupInviteLink.findFirst({
      where: { id: linkId, groupId: group.id },
    });
    if (!link) throw new Error('Invite link not found.');
    if (!isStaff && link.createdById !== callerUserId) {
      throw new Error('Not authorized to revoke this invite link.');
    }
    await db.groupInviteLink.update({
      where: { id: link.id },
      data: { revokedAt: now },
    });
    return true;
  }

  await db.groupInviteLink.updateMany({
    where: isStaff
      ? { groupId: group.id, revokedAt: null }
      : { groupId: group.id, createdById: callerUserId, revokedAt: null },
    data: { revokedAt: now },
  });
  return true;
};

const requiresJoinApproval = (group: { joinMode: string; privacy: string }, inviterIsStaff: boolean) =>
  group.joinMode === 'ADMIN_APPROVAL' && (group.privacy === 'PRIVATE' || !inviterIsStaff);

const getGroupInvitePreview = async (
  groupIdOrSlug: string,
  inviteToken: string,
  currentUserId?: string
) => {
  if (!inviteToken?.trim()) {
    return { valid: false, reason: 'Invitation token is missing.' };
  }

  const link = await db.groupInviteLink.findUnique({
    where: { token: inviteToken.trim() },
    include: {
      createdBy: { select: { id: true, name: true, image: true } },
      group: {
        include: {
          _count: {
            select: { members: { where: { isApproved: true, user: visibleAccount } } },
          },
        },
      },
    },
  });

  if (!link || !link.group || ['DELETED', 'ARCHIVED'].includes(link.group.status)) {
    return { valid: false, reason: 'This invitation link is invalid or expired.' };
  }

  if (link.group.id !== groupIdOrSlug && link.group.slug !== groupIdOrSlug) {
    return { valid: false, reason: 'This invitation link is for a different group.' };
  }

  if (link.revokedAt) {
    return { valid: false, reason: 'This invitation link has been revoked.' };
  }

  if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
    return { valid: false, reason: 'This invitation link has expired.' };
  }

  const inviterIsStaff = await isUserGroupStaff(link.group, link.createdById);
  const requiresAdminApproval = requiresJoinApproval(link.group, inviterIsStaff);

  let membershipStatus: 'APPROVED' | 'PENDING' | 'NONE' = 'NONE';
  if (currentUserId) {
    if (await isGroupBanned(link.group.id, currentUserId)) {
      return { valid: false, reason: 'This account is banned from the group.' };
    }
    const member = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: link.group.id, userId: currentUserId } },
    });
    if (member) {
      membershipStatus = member.isApproved ? 'APPROVED' : 'PENDING';
    } else if (getEffectiveOwnerId(link.group) === currentUserId) {
      membershipStatus = 'APPROVED';
    }
  }

  return {
    valid: true,
    isStaffInvite: inviterIsStaff,
    requiresAdminApproval,
    membershipStatus,
    joinMode: (link.group as any).joinMode || 'DIRECT',
    inviter: link.createdBy,
    group: {
      id: link.group.id,
      name: link.group.name,
      slug: link.group.slug,
      privacy: link.group.privacy,
      avatar: link.group.avatar,
      coverImage: link.group.coverImage,
      membersCount: link.group._count?.members || 0,
      rulesVersion: link.group.rulesVersion,
      rules: await getGroupRules(link.group),
    },
  };
};

const acceptGroupInviteLink = async (userId: string, inviteToken: string, acceptance?: GroupRulesAcceptance | null) => {
  const link = await db.groupInviteLink.findUnique({
    where: { token: inviteToken.trim() },
    include: { group: true },
  });

  if (!link || !link.group || link.group.status === 'DELETED') {
    throw new Error('This invitation link is invalid.');
  }
  ensureMembershipOpen(link.group);
  if (link.revokedAt) {
    throw new Error('This invitation link has been revoked.');
  }
  if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
    throw new Error('This invitation link has expired.');
  }

  const existing = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId: link.group.id, userId } },
  });
  if (existing) {
    if (existing.isApproved) {
      return { status: 'ALREADY_MEMBER', isApproved: true, groupSlug: link.group.slug };
    }
    return { status: 'PENDING_APPROVAL', isApproved: false, groupSlug: link.group.slug };
  }

  const { group, membership } = await prisma.$transaction(async (tx) => {
    const group = await lockOpenGroup(tx, link.groupId);
    await assertNotGroupBanned(group.id, userId, tx);
    const currentLink = await tx.groupInviteLink.findUnique({
      where: { id: link.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (!currentLink) throw new Error('This invitation link is no longer active.');
    const inviterIsStaff = await isUserGroupStaff(group, currentLink.createdById, tx);
    const isApproved = !requiresJoinApproval(group, inviterIsStaff);
    const rules = await validateGroupRulesAcceptance(tx, group, acceptance);
    const membership = await tx.groupMember.create({
      data: {
        groupId: group.id,
        userId,
        role: 'MEMBER',
        isApproved,
        ...rules,
      },
    });
    await tx.groupInviteLink.update({
      where: { id: link.id, revokedAt: null },
      data: { useCount: { increment: 1 } },
    });
    return { group, membership };
  });

  const pendingInvite = await db.groupInvitation.findUnique({
    where: { groupId_inviteeId: { groupId: link.group.id, inviteeId: userId } },
  });
  if (pendingInvite && pendingInvite.status === 'PENDING') {
    const updated = await prisma.groupInvitation.updateMany({
      where: { id: pendingInvite.id, status: 'PENDING' },
      data: { status: 'ACCEPTED', respondedAt: new Date() },
    });
    if (updated.count) {
      await NotificationService.resolveGroupInviteNotification(userId, pendingInvite.id, 'ACCEPTED').catch(() => {});
    }
  }

  await NotificationService.notifyGroupMembership(userId, group, membership).catch(console.error);

  return {
    status: membership.isApproved ? 'JOINED' : 'PENDING_APPROVAL',
    isApproved: membership.isApproved,
    groupSlug: link.group.slug,
  };
};

async function getGroupForJoinQueue(callerUserId: string, callerRole: string, groupId: string) {
  const group = await prisma.group.findFirst({
    where: { OR: [{ id: groupId }, { slug: groupId }] },
    select: { id: true, status: true, ownerId: true, createdById: true },
  });
  if (!group || group.status === 'DELETED') throw new Error('Group not found.');
  if (callerRole !== 'ADMIN' && !await isUserGroupStaff(group, callerUserId)) {
    throw new Error('Only group admins and moderators can view join requests and pending invitations.');
  }
  return group;
}

async function findGroupJoinRequests(callerUserId: string, callerRole: string, groupId: string, page?: GroupQueuePageArgs) {
  const group = await getGroupForJoinQueue(callerUserId, callerRole, groupId);
  const search = page?.search?.trim();
  const where: Prisma.GroupMemberWhereInput = {
    groupId: group.id,
    isApproved: false,
    ...(search ? { user: { OR: [
      { name: { contains: search, mode: 'insensitive' } },
      { profile: { username: { contains: search, mode: 'insensitive' } } },
    ] } } : {}),
  };
  const [rows, totalCount] = await Promise.all([
    prisma.groupMember.findMany({
      where: { ...where, ...groupPagePosition(page?.after, 'asc') },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: page ? GROUP_PAGE_SIZE + 1 : undefined,
      include: { user: { select: { id: true, name: true, image: true, bio: true } } },
    }),
    page && !page.after ? prisma.groupMember.count({ where }) : null,
  ]);
  return { rows, totalCount };
}

const serializeJoinRequest = <T extends { createdAt: Date; acceptedRulesAt: Date | null }>(row: T) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  acceptedRulesAt: row.acceptedRulesAt?.toISOString(),
});

const getGroupJoinRequests = async (userId: string, userRole: string, groupId: string) =>
  (await findGroupJoinRequests(userId, userRole, groupId)).rows.map(serializeJoinRequest);

const getGroupJoinRequestsPage = async (userId: string, userRole: string, groupId: string, args: GroupQueuePageArgs) => {
  const { rows, totalCount } = await findGroupJoinRequests(userId, userRole, groupId, args);
  const page = groupPage(rows);
  return { ...page, nodes: page.nodes.map(serializeJoinRequest), totalCount };
};

async function findPendingGroupInvitations(callerUserId: string, callerRole: string, groupId: string, page?: GroupQueuePageArgs) {
  const group = await getGroupForJoinQueue(callerUserId, callerRole, groupId);
  const search = page?.search?.trim();
  const userFilter: Prisma.UserWhereInput = search ? { OR: [
    { name: { contains: search, mode: 'insensitive' } },
    { profile: { username: { contains: search, mode: 'insensitive' } } },
  ] } : {};
  const where: Prisma.GroupInvitationWhereInput = {
    groupId: group.id,
    status: 'PENDING',
    ...(search ? { OR: [{ invitee: userFilter }, { inviter: userFilter }] } : {}),
  };
  const [rows, totalCount] = await Promise.all([
    prisma.groupInvitation.findMany({
      where: { AND: [where, groupPagePosition(page?.after)] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: page ? GROUP_PAGE_SIZE + 1 : undefined,
      include: {
        inviter: { select: { id: true, name: true, image: true } },
        invitee: { select: { id: true, name: true, image: true } },
      },
    }),
    page && !page.after ? prisma.groupInvitation.count({ where }) : null,
  ]);
  return { rows, totalCount };
}

const serializePendingInvitation = <T extends { createdAt: Date }>(row: T) => ({
  ...row, createdAt: row.createdAt.toISOString(),
});

const getGroupPendingInvitations = async (userId: string, userRole: string, groupId: string) =>
  (await findPendingGroupInvitations(userId, userRole, groupId)).rows.map(serializePendingInvitation);

const getGroupPendingInvitationsPage = async (userId: string, userRole: string, groupId: string, args: GroupQueuePageArgs) => {
  const { rows, totalCount } = await findPendingGroupInvitations(userId, userRole, groupId, args);
  const page = groupPage(rows);
  return { ...page, nodes: page.nodes.map(serializePendingInvitation), totalCount };
};

const cancelGroupInvitation = async (
  callerUserId: string,
  callerRole: string,
  groupId: string,
  invitationId: string
) => {
  const group = await prisma.group.findFirst({
    where: { OR: [{ id: groupId }, { slug: groupId }] },
  });
  if (!group || group.status === 'DELETED') throw new Error('Group not found.');

  const invitation = await db.groupInvitation.findFirst({
    where: { id: invitationId, groupId: group.id },
  });
  if (!invitation) throw new Error('Invitation not found.');

  const isStaff = (await isUserGroupStaff(group, callerUserId)) || callerRole === 'ADMIN';
  if (!isStaff && invitation.inviterId !== callerUserId) {
    throw new Error('Not authorized to cancel this invitation.');
  }

  await db.groupInvitation.update({
    where: { id: invitation.id },
    data: { status: 'CANCELLED', respondedAt: new Date() },
  });

  await NotificationService.resolveGroupInviteNotification(
    invitation.inviteeId,
    invitation.id,
    'CANCELLED'
  ).catch(() => {});

  return true;
};

const updateGroupCover = async (
  callerUserId: string,
  callerRole: string,
  groupId: string,
  coverImage: string
) => {
  const group = await prisma.group.findUnique({ where: { id: groupId } });
  if (!group) throw new Error('Group not found.');

  const callerMembership = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: callerUserId } },
  });

  const isStaff =
    getEffectiveOwnerId(group) === callerUserId ||
    Boolean(callerMembership?.isApproved && ['ADMIN', 'MODERATOR'].includes(callerMembership.role));
  const isPlatformStaff = ['ADMIN', 'MODERATOR'].includes(callerRole);

  if (!isStaff && !isPlatformStaff) {
    throw new Error('Only group admins and moderators can update the group cover photo.');
  }

  return await prisma.group.update({
    where: { id: groupId },
    data: { coverImage },
  });
};

const updateGroupSettings = async (
  callerUserId: string,
  _callerRole: string,
  groupIdOrSlug: string,
  settings: UpdateGroupSettingsInput
) => {
  const slug = await prisma.$transaction(async (tx) => {
    const group = await tx.group.findFirst({
      where: { OR: [{ id: groupIdOrSlug }, { slug: groupIdOrSlug }] },
      select: { id: true },
    });
    if (!group) throw new Error('Group not found.');
    await lockGroupRow(tx, group.id);
    const current = await tx.group.findUnique({ where: { id: group.id } });
    if (!current || current.status === 'DELETED') throw new Error('Group not found.');

    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: callerUserId } },
    });

    const isOwner = getEffectiveOwnerId(current) === callerUserId;
    const isGroupAdmin =
      isOwner || Boolean(callerMembership?.isApproved && callerMembership.role === 'ADMIN');

    if (!isGroupAdmin) {
      throw new Error('Only group admins can modify group settings.');
    }

    if (settings.name !== undefined) {
      const trimmed = settings.name.trim();
      if (trimmed.length < 2 || trimmed.length > 120) {
        throw new Error('Group name must be between 2 and 120 characters.');
      }
    }

    if (settings.privacy !== undefined && !['PUBLIC', 'PRIVATE'].includes(settings.privacy)) {
      throw new Error('Invalid group privacy setting.');
    }

    if (
      settings.discoverability !== undefined &&
      !['VISIBLE', 'HIDDEN'].includes(settings.discoverability)
    ) {
      throw new Error('Invalid discoverability setting.');
    }

    if (
      settings.joinMode !== undefined &&
      !['DIRECT', 'ADMIN_APPROVAL'].includes(settings.joinMode)
    ) {
      throw new Error('Invalid join mode setting.');
    }

    if (
      settings.challengeCreatorPolicy !== undefined &&
      !['STAFF', 'MEMBERS'].includes(settings.challengeCreatorPolicy)
    ) {
      throw new Error('Invalid challenge creator policy.');
    }

    await tx.group.update({
      where: { id: group.id },
      data: {
        name: settings.name !== undefined ? settings.name.trim() : undefined,
        description: settings.description !== undefined ? settings.description : undefined,
        coverImage: settings.coverImage !== undefined ? settings.coverImage : undefined,
        avatar: settings.avatar !== undefined ? settings.avatar : undefined,
        privacy: settings.privacy !== undefined ? settings.privacy : undefined,
        discoverability:
          settings.discoverability !== undefined ? settings.discoverability : undefined,
        joinMode: settings.joinMode !== undefined ? settings.joinMode : undefined,
        requiresPostApproval:
          settings.requiresPostApproval !== undefined
            ? Boolean(settings.requiresPostApproval)
            : undefined,
        challengeCreatorPolicy:
          settings.challengeCreatorPolicy !== undefined
            ? settings.challengeCreatorPolicy
            : undefined,
        version: { increment: 1 },
      } as any,
    });
    return current.slug;
  });

  return await getGroupBySlug(slug, callerUserId);
};

const transferGroupOwnership = async (
  callerUserId: string,
  groupId: string,
  newOwnerUserId: string
) => {
  await inviteGroupLeadership(callerUserId, groupId, newOwnerUserId, 'OWNER');
  const group = await prisma.group.findUniqueOrThrow({ where: { id: groupId }, select: { slug: true } });
  return getGroupBySlug(group.slug, callerUserId);
};

const updateGroupLifecycle = async (
  callerUserId: string,
  groupId: string,
  action: 'PAUSE' | 'RESUME' | 'ARCHIVE' | 'DELETE'
) => {
  if (!['PAUSE', 'RESUME', 'ARCHIVE', 'DELETE'].includes(action)) {
    throw new Error('Invalid lifecycle action.');
  }

  return prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findUnique({ where: { id: groupId } });
    if (!group || group.status === 'DELETED') throw new Error('Group not found.');

    const effectiveOwnerId = getEffectiveOwnerId(group);
    const isOwner = effectiveOwnerId === callerUserId;

    const callerMembership = await tx.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: callerUserId } },
    });
    const isGroupAdmin =
      isOwner || Boolean(callerMembership?.isApproved && callerMembership.role === 'ADMIN');

    if (action === 'ARCHIVE' || action === 'DELETE') {
      if (!isOwner) {
        throw new Error('Only the group owner can archive or delete the group.');
      }
    } else if (!isGroupAdmin) {
      throw new Error('Only group admins can pause or resume the group.');
    }

    if (group.status === 'ARCHIVED' && action === 'PAUSE') {
      throw new Error('Unarchive this group before pausing it.');
    }

    const nextStatus =
      action === 'PAUSE'
        ? 'PAUSED'
        : action === 'RESUME'
        ? 'ACTIVE'
        : action === 'ARCHIVE'
        ? 'ARCHIVED'
        : 'DELETED';

    const updated = await tx.group.update({
      where: { id: groupId },
      data: {
        status: nextStatus,
        archivedAt: action === 'ARCHIVE' || action === 'DELETE' ? new Date() : null,
        version: { increment: 1 },
      },
      include: {
        owner: { select: { id: true, name: true, image: true } },
        createdBy: { select: { id: true, name: true, image: true } },
        _count: {
          select: {
            members: { where: { isApproved: true, user: visibleAccount } },
            posts: { where: { status: 'PUBLISHED', ...visiblePostAuthor } },
          },
        },
      },
    });

    return {
      ...updated,
      ownerId: getEffectiveOwnerId(updated),
      memberCount: updated._count.members,
      postCount: updated._count.posts,
      myMembership: callerMembership,
      canModerate: isGroupAdmin,
    };
  });
};

export const GroupService = {
  createGroup,
  getGroups,
  getGroupDirectoryPage,
  getGroupBySlug,
  getMembersPage,
  joinGroup,
  leaveGroup,
  handleJoinRequest,
  updateMemberRole,
  removeMember,
  banMember,
  addMember,
  inviteMember,
  respondToInvitation,
  getOrCreateInviteLink,
  regenerateInviteLink,
  revokeInviteLink,
  getGroupInvitePreview,
  acceptGroupInviteLink,
  getGroupJoinRequests,
  getGroupJoinRequestsPage,
  getGroupPendingInvitations,
  getGroupPendingInvitationsPage,
  cancelGroupInvitation,
  updateGroupCover,
  updateGroupSettings,
  transferGroupOwnership,
  updateGroupLifecycle,
};

export default GroupService;


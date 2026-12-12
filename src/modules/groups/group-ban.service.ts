import type { GroupRole, Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { groupStaffWhere, lockGroupRow } from './group-visibility.js';

export async function isGroupBanned(groupId: string, userId: string, db: Prisma.TransactionClient = prisma) {
  return Boolean(await db.groupBan.findUnique({
    where: { groupId_userId: { groupId, userId } },
    select: { id: true },
  }));
}

export async function assertNotGroupBanned(groupId: string, userId: string, db: Prisma.TransactionClient = prisma) {
  if (await isGroupBanned(groupId, userId, db)) throw new Error('This account is banned from the group.');
}

export function canRestrictMember(actorRole: 'OWNER' | GroupRole, targetRole: GroupRole) {
  return actorRole === 'OWNER' || (actorRole === 'ADMIN' && targetRole !== 'ADMIN') ||
    (actorRole === 'MODERATOR' && targetRole === 'MEMBER');
}

async function getModerationAccess(db: Prisma.TransactionClient, groupId: string, userId: string) {
  const group = await db.group.findFirst({
    where: { id: groupId, status: { not: 'DELETED' }, ...groupStaffWhere(userId) },
    select: {
      ownerId: true, createdById: true, status: true,
      members: { where: { userId, isApproved: true }, select: { role: true }, take: 1 },
    },
  });
  if (!group || (group.status === 'ARCHIVED' && group.members[0]?.role === 'MODERATOR')) {
    throw new Error('Only authorized group staff can manage bans.');
  }
  const actorRole = (group.ownerId ?? group.createdById) === userId ? 'OWNER' : group.members[0]?.role ?? 'MEMBER';
  return { status: group.status, actorRole } as const;
}

export async function listGroupBans(groupId: string, viewerId: string, after?: string, search?: string) {
  const access = await getModerationAccess(prisma, groupId, viewerId);
  const query = search?.trim().replace(/^@/, '').trim();
  const where: Prisma.GroupBanWhereInput = {
    groupId,
    group: { status: { not: 'DELETED' }, ...groupStaffWhere(viewerId) },
    ...(after ? { id: { lt: after } } : {}),
    ...(query ? {
      user: { OR: [
        { name: { contains: query, mode: 'insensitive' } },
        { profile: { username: { contains: query, mode: 'insensitive' } } },
      ] },
    } : {}),
  };
  const limit = 25;
  const rows = await prisma.groupBan.findMany({
    where,
    orderBy: { id: 'desc' },
    take: limit + 1,
    select: {
      id: true, createdAt: true, formerRole: true,
      user: { select: { id: true, name: true, image: true, profile: { select: { username: true } } } },
    },
  });
  const nodes = rows.slice(0, limit).map(({ id, createdAt, formerRole, user }) => ({
    id,
    createdAt: createdAt.toISOString(),
    canUnban: access.status !== 'ARCHIVED' && canRestrictMember(access.actorRole, formerRole),
    user: { id: user.id, name: user.name, image: user.image, username: user.profile?.username },
  }));
  return { nodes, endCursor: rows.length > limit ? nodes.at(-1)?.id : null };
}

export async function unbanGroupMember(groupId: string, callerId: string, banId: string) {
  return prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const access = await getModerationAccess(tx, groupId, callerId);
    if (access.status === 'ARCHIVED') throw new Error('Unarchive the group before lifting bans.');
    const ban = await tx.groupBan.findFirst({ where: { id: banId, groupId }, select: { formerRole: true } });
    if (!ban) throw new Error('This account is no longer banned from the group.');
    if (!canRestrictMember(access.actorRole, ban.formerRole)) throw new Error('Your group role does not allow you to lift this ban.');
    await tx.groupBan.delete({ where: { id: banId } });
    return true;
  });
}

import type { Prisma } from '../../generated/prisma/client.js';

export async function lockGroupRow(tx: Prisma.TransactionClient, groupId: string) {
  await tx.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId} FOR UPDATE`;
}

export function groupOwnerWhere(userId: string): Prisma.GroupWhereInput {
  return { OR: [{ ownerId: userId }, { ownerId: null, createdById: userId }] };
}

export function groupAdminWhere(userId: string): Prisma.GroupWhereInput {
  return {
    OR: [
      groupOwnerWhere(userId),
      { members: { some: { userId, isApproved: true, role: 'ADMIN' } } },
    ],
  };
}

export function groupStaffWhere(userId: string): Prisma.GroupWhereInput {
  return {
    OR: [
      groupOwnerWhere(userId),
      { members: { some: { userId, isApproved: true, role: { in: ['ADMIN', 'MODERATOR'] } } } },
    ],
  };
}

export function groupViewerNotBanned(userId?: string): Prisma.GroupWhereInput {
  return userId ? { bans: { none: { userId } } } : {};
}

export function discoverableGroups(userId?: string): Prisma.GroupWhereInput {
  return {
    status: { in: ['ACTIVE', 'PAUSED'] },
    ...groupViewerNotBanned(userId),
    OR: [
      { discoverability: 'VISIBLE' },
      ...(userId ? [groupOwnerWhere(userId), { members: { some: { userId, isApproved: true } } }] : []),
    ],
  };
}

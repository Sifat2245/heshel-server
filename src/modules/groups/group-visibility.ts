import type { Prisma } from '@prisma/client';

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

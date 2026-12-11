import type { Prisma } from '@prisma/client';

export const pendingGroupPost: Prisma.PostWhereInput = {
  deletedAt: null,
  OR: [
    { status: 'PENDING_APPROVAL' },
    { status: 'PUBLISHED', groupPostRevision: { isNot: null } },
  ],
};

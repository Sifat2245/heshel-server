import type { Prisma } from '../../generated/prisma/client.js';

export const pendingGroupPost: Prisma.PostWhereInput = {
  deletedAt: null,
  OR: [
    { status: 'PENDING_APPROVAL' },
    { status: 'PUBLISHED', groupPostRevision: { isNot: null } },
  ],
};

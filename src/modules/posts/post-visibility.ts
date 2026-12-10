import type { Prisma } from '@prisma/client';

export function groupPostAccess(viewerId?: string): Prisma.PostWhereInput {
  return {
    OR: [
      { groupId: null },
      { group: { status: { not: 'DELETED' }, privacy: 'PUBLIC' } },
      ...(viewerId ? [{
        group: {
          status: { not: 'DELETED' as const },
          members: { some: { userId: viewerId, isApproved: true } },
        },
      }] : []),
    ],
  };
}

export function visiblePosts(viewerId?: string, includeUnpublished = false): Prisma.PostWhereInput {
  const audience: Prisma.PostWhereInput[] = [
    { groupId: { not: null } },
    { audience: 'PUBLIC' },
  ];
  const status: Prisma.PostWhereInput[] = [{ status: 'PUBLISHED' }];

  if (viewerId) {
    audience.push(
      { authorId: viewerId },
      { audience: 'FRIENDS', author: { friendshipsAsLow: { some: { userHighId: viewerId } } } },
      { audience: 'FRIENDS', author: { friendshipsAsHigh: { some: { userLowId: viewerId } } } },
    );
    if (includeUnpublished) {
      status.push(
        { authorId: viewerId },
        {
          group: {
            members: { some: { userId: viewerId, isApproved: true, role: { in: ['ADMIN', 'MODERATOR'] } } },
          },
        },
      );
    }
  }

  return {
    deletedAt: null,
    ...(viewerId ? {
      author: {
        blocksIssued: { none: { blockedId: viewerId } },
        blocksReceived: { none: { blockerId: viewerId } },
      },
    } : {}),
    AND: [groupPostAccess(viewerId), { OR: audience }, { OR: status }],
  };
}

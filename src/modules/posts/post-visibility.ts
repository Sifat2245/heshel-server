import { unblockedUser } from '../../shared/privacy/user-block.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { groupAdminWhere, groupViewerNotBanned } from '../groups/group-visibility.js';

export function groupPostAccess(viewerId?: string, includeArchived = false): Prisma.PostWhereInput {
  const notBanned = groupViewerNotBanned(viewerId);
  const activeOrPaused: Prisma.GroupWhereInput = { status: { in: ['ACTIVE', 'PAUSED'] }, ...notBanned };
  const allowed: Prisma.PostWhereInput[] = [
    { groupId: null },
    { group: { ...activeOrPaused, privacy: 'PUBLIC' } },
  ];
  if (viewerId) {
    allowed.push({ group: {
      ...activeOrPaused,
      members: { some: { userId: viewerId, isApproved: true } },
    } });
    if (includeArchived) {
      allowed.push({ group: { status: 'ARCHIVED', ...groupAdminWhere(viewerId), ...notBanned } });
    }
  }
  return { OR: allowed };
}

export function profilePostAccess(viewerId?: string): Prisma.PostWhereInput {
  if (!viewerId) return { profileRecipientId: null };
  return {
    OR: [
      { profileRecipientId: null },
      {
        OR: [{ authorId: viewerId }, { profileRecipientId: viewerId }],
        profileRecipient: { is: { ...visibleAccount, ...unblockedUser(viewerId) } },
      },
    ],
  };
}

export function visiblePosts(viewerId?: string, includeUnpublished = false): Prisma.PostWhereInput {
  const audience: Prisma.PostWhereInput[] = [
    { audience: 'PUBLIC' },
  ];
  const status: Prisma.PostWhereInput[] = [{ status: 'PUBLISHED' }];

  if (viewerId) {
    audience.push(
      { groupId: { not: null } },
      { authorId: viewerId },
      { profileRecipientId: viewerId },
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
    author: {
      ...visibleAccount,
      ...unblockedUser(viewerId),
    },
    AND: [profilePostAccess(viewerId), groupPostAccess(viewerId, true), { OR: audience }, { OR: status }],
  };
}

export function visibleCommentThread(viewerId: string): Prisma.CommentWhereInput {
  const user = unblockedUser(viewerId);
  return { user, OR: [{ parentId: null }, { parent: { user } }] };
}

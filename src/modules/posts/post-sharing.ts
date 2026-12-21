import type { Prisma } from '../../generated/prisma/client.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { unblockedUser } from '../../shared/privacy/user-block.js';
import { visiblePosts } from './post-visibility.js';

export function shareFriendWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...visibleAccount,
    ...unblockedUser(viewerId),
    OR: [
      { friendshipsAsLow: { some: { userHighId: viewerId } } },
      { friendshipsAsHigh: { some: { userLowId: viewerId } } },
    ],
  };
}

export async function requireShareablePost(db: Prisma.TransactionClient, viewerId: string, postId: string) {
  const seen = new Set<string>();
  let id = postId;
  while (id && !seen.has(id) && seen.size < 16) {
    seen.add(id);
    const post = await db.post.findFirst({
      where: {
        ...visiblePosts(viewerId),
        id,
        audience: 'PUBLIC',
        profileRecipientId: null,
        OR: [{ groupId: null }, { group: { privacy: 'PUBLIC' } }],
      },
      select: { id: true, postType: true, originalPostId: true },
    });
    if (!post) break;
    if (post.postType !== 'REPOST') return post.id;
    id = post.originalPostId ?? '';
  }
  throw new Error('This post is unavailable for sharing.');
}

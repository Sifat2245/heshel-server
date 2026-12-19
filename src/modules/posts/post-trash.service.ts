import prisma from '../../lib/prisma.js';
import type { Post, PrismaClient } from '../../generated/prisma/client.js';
import { NotFoundError } from '../../shared/errors/app-error.js';

const dayMs = 24 * 60 * 60 * 1000;
const retentionMs = 30 * dayMs;

function cutoff(now: Date) {
  return new Date(now.getTime() - retentionMs);
}

const include = {
  author: { select: { id: true, name: true, image: true } },
  _count: { select: { likes: true, comments: true, reposts: true } },
} as const;
const orderBy = [{ deletedAt: 'desc' as const }, { id: 'desc' as const }];

function trashItem(post: Post & { _count: { likes: number; comments: number; reposts: number } }, now: Date) {
  return {
    ...post,
    daysRemaining: Math.max(0, Math.ceil((post.deletedAt!.getTime() + retentionMs - now.getTime()) / dayMs)),
    likeCount: post._count.likes,
    commentCount: post._count.comments,
    repostCount: post._count.reposts,
    hasLiked: false,
  };
}

export async function getTrash(userId: string) {
  const now = new Date();
  const posts = await prisma.post.findMany({
    where: { authorId: userId, deletedAt: { gt: cutoff(now) } },
    include, orderBy,
  });
  return posts.map((post) => trashItem(post, now));
}

export async function getTrashPage(db: PrismaClient, userId: string, { first = 20, after }: { first?: number; after?: string }) {
  const now = new Date();
  const limit = Math.min(Math.max(1, first || 20), 50);
  const where = { authorId: userId, deletedAt: { gt: cutoff(now) } };

  let cursor: { id: string; deletedAt: Date } | null = null;
  if (after) {
    const value = Buffer.from(after, 'base64').toString('utf8');
    // Old cursors contained only a post ID.
    if (/^[\w-]{1,128}$/.test(value)) {
      const legacy = await db.post.findFirst({
        where: { id: value, ...where },
        select: { id: true, deletedAt: true },
      });
      if (legacy?.deletedAt) cursor = { id: legacy.id, deletedAt: legacy.deletedAt };
    } else {
      try {
        const [timestamp, id] = JSON.parse(value);
        const deletedAt = new Date(timestamp);
        if (typeof id === 'string' && typeof timestamp === 'string' && Number.isFinite(deletedAt.getTime())) {
          cursor = { id, deletedAt };
        }
      } catch {
        // Reject an unreadable cursor instead of returning a duplicate page.
      }
    }
    if (!cursor) throw new Error('This trash page has expired. Refresh to see the current list.');
  }

  const [posts, totalCount] = await Promise.all([
    db.post.findMany({
      where: { ...where, ...(cursor ? { OR: [
        { deletedAt: { lt: cursor.deletedAt } },
        { deletedAt: cursor.deletedAt, id: { lt: cursor.id } },
      ] } : {}) },
      take: limit + 1, orderBy, include,
    }),
    db.post.count({ where }),
  ]);
  const edges = posts.slice(0, limit).map((post) => ({
    cursor: Buffer.from(JSON.stringify([post.deletedAt, post.id])).toString('base64'),
    node: trashItem(post, now),
  }));
  return {
    edges,
    totalCount,
    pageInfo: {
      hasNextPage: posts.length > limit,
      hasPreviousPage: Boolean(after),
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges.at(-1)?.cursor ?? null,
    },
  };
}

export async function restorePost(userId: string, postId: string) {
  const [restored] = await prisma.post.updateManyAndReturn({
    where: { id: postId, authorId: userId, deletedAt: { gt: cutoff(new Date()) }, status: { not: 'REJECTED' } },
    data: { deletedAt: null },
  });
  if (!restored) throw new NotFoundError('This post is no longer available to restore.');
  return restored;
}

export async function permanentDeletePost(userId: string, userRole: string, postId: string) {
  const isStaff = ['ADMIN', 'MODERATOR'].includes(userRole);
  const { count } = await prisma.post.deleteMany({
    where: { id: postId, deletedAt: { not: null }, ...(isStaff ? {} : { authorId: userId }) },
  });
  if (!count) throw new NotFoundError('Post not found in trash.');
  return { id: postId, permanentlyDeleted: true };
}

export async function emptyTrash(userId: string) {
  return prisma.post.deleteMany({ where: { authorId: userId, deletedAt: { not: null } } });
}

export async function purgeExpiredTrash(db: PrismaClient, now = new Date()) {
  const where = { deletedAt: { lte: cutoff(now) } };
  let count = 0;
  // Bound the work per invocation so a large backlog cannot keep the function running indefinitely.
  for (let batch = 0; batch < 10; batch++) {
    const posts = await db.post.findMany({
      where, orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }], take: 250, select: { id: true },
    });
    if (!posts.length) break;
    const result = await db.post.deleteMany({ where: { ...where, id: { in: posts.map(({ id }) => id) } } });
    count += result.count;
    if (posts.length < 250) break;
  }
  return { count };
}

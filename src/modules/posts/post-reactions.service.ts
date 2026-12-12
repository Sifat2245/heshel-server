import { randomUUID } from 'node:crypto';
import { Prisma, type PostReaction } from '../../generated/prisma/client.js';
import { GraphQLError } from 'graphql';
import type { GraphQLContext } from '../../graphql/graphql.types.js';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { visiblePosts } from './post-visibility.js';

interface ReactionSummary {
  myReaction: PostReaction | null;
  total: number;
  counts: { type: PostReaction; count: number }[];
}

const emptySummary = (): ReactionSummary => ({ myReaction: null, total: 0, counts: [] });

function isMissingReactionColumn(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2022') return /\bLike\.reaction\b/i.test(String(error.meta?.column ?? ''));
  return error.code === 'P2010'
    && error.meta?.code === '42703'
    && /column .*reaction.* does not exist/i.test(String(error.meta.message ?? ''));
}

async function readSummaries(db: Prisma.TransactionClient, postIds: string[], userId?: string) {
  const groups = await db.$queryRaw<{ postId: string; type: PostReaction; count: number; mine: boolean | null }[]>`
    SELECT "postId", reaction AS type, COUNT(*)::integer AS count, BOOL_OR("userId" = ${userId ?? null}) AS mine
    FROM "Like"
    WHERE "postId" IN (${Prisma.join(postIds)})
    GROUP BY "postId", reaction
  `;
  const summaries = new Map(postIds.map((id) => [id, emptySummary()]));
  for (const row of groups) {
    const summary = summaries.get(row.postId)!;
    summary.counts.push({ type: row.type, count: row.count });
    summary.total += row.count;
    if (row.mine) summary.myReaction = row.type;
  }
  return summaries;
}

// Batch the visible posts selected by the same GraphQL execution.
type PendingSummary = {
  resolve: (summary: ReactionSummary | null) => void;
  reject: (error: unknown) => void;
};
const summaryQueues = new WeakMap<GraphQLContext, Map<string, PendingSummary[]>>();

export function loadPostReactionSummary(postId: string, context: GraphQLContext) {
  let pending = summaryQueues.get(context);
  if (!pending) {
    const batch = new Map<string, PendingSummary[]>();
    pending = batch;
    summaryQueues.set(context, batch);
    queueMicrotask(async () => {
      summaryQueues.delete(context);
      try {
        const summaries = await readSummaries(context.prisma, [...batch.keys()], context.currentUser?.id);
        for (const [id, requests] of batch) {
          for (const request of requests) request.resolve(summaries.get(id)!);
        }
      } catch (error) {
        // A database awaiting the reaction migration can still serve the legacy like fields.
        const missingReactionColumn = isMissingReactionColumn(error);
        for (const requests of batch.values()) {
          for (const request of requests) {
            if (missingReactionColumn) request.resolve(null);
            else request.reject(error);
          }
        }
      }
    });
  }
  const batch = pending;
  return new Promise<ReactionSummary | null>((resolve, reject) => {
    const requests = batch.get(postId) ?? [];
    requests.push({ resolve, reject });
    batch.set(postId, requests);
  });
}

type ReactionChange = PostReaction | null | 'toggle';

function writeReaction(userId: string, postId: string, reaction: ReactionChange, legacy: boolean) {
  return prisma.$transaction(async (tx) => {
    // Serialize changes by the same user on the same post, including legacy toggles.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`post-reaction:${userId}`}), hashtext(${postId}))`;
    const post = await tx.post.findFirst({
      where: { id: postId, ...visiblePosts(userId) },
      select: { id: true },
    });
    if (!post) throw new Error('Post not found.');

    const where = { userId_postId: { userId, postId } };
    const previous = legacy
      ? (await tx.like.findUnique({ where, select: { id: true } }) ? 'LIKE' : null)
      : (await tx.like.findUnique({ where, select: { reaction: true } }))?.reaction ?? null;
    const next = reaction === 'toggle' ? (previous ? null : 'LIKE') : reaction;
    if (previous !== next) {
      if (next === null) await tx.like.deleteMany({ where: { userId, postId } });
      else if (legacy) {
        await tx.$executeRaw`INSERT INTO "Like" ("id", "userId", "postId")
          VALUES (${randomUUID()}, ${userId}, ${postId})
          ON CONFLICT ("userId", "postId") DO NOTHING`;
      } else {
        await tx.like.upsert({
          where,
          create: { userId, postId, reaction: next },
          update: { reaction: next },
        });
      }
    }
    if (legacy) {
      const total = await tx.like.count({ where: { postId } });
      const summary: ReactionSummary = {
        myReaction: next,
        total,
        counts: total ? [{ type: 'LIKE', count: total }] : [],
      };
      return { previous, next, summary };
    }
    const summaries = await readSummaries(tx, [postId], userId);
    return { previous, next, summary: summaries.get(postId)! };
  });
}

export async function setPostReaction(userId: string, postId: string, reaction: ReactionChange) {
  const { previous, next, summary } = await writeReaction(userId, postId, reaction, false).catch((error) => {
    if (!isMissingReactionColumn(error)) throw error;
    if (reaction !== null && reaction !== 'LIKE' && reaction !== 'toggle') {
      throw new GraphQLError('Like is available while this database is awaiting the reaction migration.', {
        extensions: { code: 'POST_REACTION_SCHEMA_UNAVAILABLE' },
      });
    }
    // PostgreSQL aborts the first transaction on a missing column. Retry with the legacy fields.
    return writeReaction(userId, postId, reaction, true);
  });
  if (!previous && next) await NotificationService.notifyPostLike(userId, postId).catch(() => {});
  if (previous && !next) await NotificationService.handlePostUnlike(userId, postId).catch(() => {});
  return summary;
}

import type { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { groupAdminWhere, groupOwnerWhere, groupViewerNotBanned, lockGroupRow } from './group-visibility.js';
import { visiblePosts } from '../posts/post-visibility.js';

export interface ChallengeInput {
  title: string;
  description: string;
  rules?: string | null;
  endsAt?: string | null;
}

export type ChallengeAction = 'CLOSE' | 'REOPEN' | 'DELETE' | 'JOIN' | 'LEAVE' | 'SUBMIT_RECIPE';

const activeOrPaused: Prisma.GroupWhereInput = { status: { in: ['ACTIVE', 'PAUSED'] } };
const challengeGroupAccess = (viewerId?: string): Prisma.GroupWhereInput => ({
  ...groupViewerNotBanned(viewerId),
  OR: [
    { ...activeOrPaused, privacy: 'PUBLIC', discoverability: 'VISIBLE' },
    ...(viewerId ? [
      { ...activeOrPaused, OR: [
        groupOwnerWhere(viewerId),
        { members: { some: { userId: viewerId, isApproved: true } } },
      ] },
      { status: 'ARCHIVED' as const, ...groupAdminWhere(viewerId) },
    ] : []),
  ],
});

export type ChallengeFilter = 'ALL' | 'OPEN' | 'CLOSED';

async function findGroupChallenges(groupId: string, viewerId?: string, page?: { filter?: ChallengeFilter; after?: string | null }) {
  const now = new Date();
  const filter: Prisma.GroupChallengeWhereInput = page?.filter === 'OPEN'
    ? { closed: false, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }
    : page?.filter === 'CLOSED' ? { OR: [{ closed: true }, { endsAt: { lte: now } }] } : {};
  const [afterDate, afterId] = page?.after?.split('|') ?? [];
  const afterCreatedAt = afterDate ? new Date(afterDate) : null;
  if (page?.after && (!afterId || !afterCreatedAt || !Number.isFinite(afterCreatedAt.getTime()))) {
    throw new Error('Invalid challenge page cursor.');
  }
  const position: Prisma.GroupChallengeWhereInput = afterCreatedAt && afterId ? {
    OR: [{ createdAt: { lt: afterCreatedAt } }, { createdAt: afterCreatedAt, id: { lt: afterId } }],
  } : {};
  const limit = 10;
  const challenges = await prisma.groupChallenge.findMany({
    where: {
      groupId, deletedAt: null, group: challengeGroupAccess(viewerId), AND: [filter, position],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(page ? { take: limit + 1 } : {}),
    include: {
      participants: {
        where: { withdrawnAt: null, user: { groupMembers: { some: { groupId, isApproved: true } } } },
        select: {
          user: { select: { id: true, name: true, image: true } },
          userId: true,
          entries: { where: { endedAt: null }, take: 1, select: { id: true, recipeId: true } },
        },
      },
    },
  });
  const items = page ? challenges.slice(0, limit) : challenges;
  const recipeIds = [...new Set(items.flatMap((item) => item.participants.flatMap(({ entries }) =>
    entries[0]?.recipeId ? [entries[0].recipeId] : [],
  )))];
  const visible = recipeIds.length ? await prisma.post.findMany({
    where: { ...visiblePosts(viewerId), groupId, postType: 'RECIPE', id: { in: recipeIds } },
    select: { id: true, title: true, image: true },
  }) : [];
  const recipes = new Map(visible.map((recipe) => [recipe.id, recipe]));
  const nodes = items.map(({ participants, ...challenge }) => ({
    ...challenge,
    createdAt: challenge.createdAt.toISOString(),
    endsAt: challenge.endsAt?.toISOString(),
    participants: participants.map(({ userId }) => userId),
    people: participants.map(({ user }) => user),
    entries: participants.flatMap(({ userId, entries }) => {
      const entry = entries[0];
      const recipe = entry?.recipeId ? recipes.get(entry.recipeId) : undefined;
      return recipe ? [{ id: entry.id, userId, recipeId: recipe.id, recipe }] : [];
    }),
  }));
  const last = nodes.at(-1);
  const endCursor = page && challenges.length > limit && last ? `${last.createdAt}|${last.id}` : null;
  return { nodes, endCursor };
}

export async function listGroupChallenges(groupId: string, viewerId?: string) {
  return (await findGroupChallenges(groupId, viewerId)).nodes;
}

export function pageGroupChallenges(groupId: string, viewerId?: string, filter?: ChallengeFilter, after?: string | null) {
  return findGroupChallenges(groupId, viewerId, { filter, after });
}

async function challengeActor(tx: Prisma.TransactionClient, groupId: string, userId: string) {
  await lockGroupRow(tx, groupId);
  const group = await tx.group.findFirst({
    where: { id: groupId, ...groupViewerNotBanned(userId) },
    select: {
      status: true, challengeCreatorPolicy: true, ownerId: true, createdById: true,
      members: { where: { userId, isApproved: true }, select: { role: true } },
    },
  });
  const membership = group?.members[0];
  if (!group || group.status === 'ARCHIVED' || group.status === 'DELETED' || !membership) {
    throw new Error('An active group membership is required to change challenges.');
  }
  return {
    canManage: membership.role !== 'MEMBER' || (group.ownerId ?? group.createdById) === userId,
    memberCreation: group.challengeCreatorPolicy === 'MEMBERS',
  };
}

async function findChallenge(tx: Prisma.TransactionClient, groupId: string, challengeId: string) {
  const challenge = await tx.groupChallenge.findFirst({ where: { id: challengeId, groupId, deletedAt: null } });
  if (!challenge) throw new Error('Challenge not found in this group.');
  return challenge;
}

export async function withdrawFromGroupChallenges(
  tx: Prisma.TransactionClient, groupId: string, userId: string, actorId: string = userId, challengeId?: string,
) {
  const participant = { userId, challengeId, challenge: { groupId }, withdrawnAt: null };
  const now = new Date();
  await tx.groupChallengeEntry.updateMany({
    where: { participant, endedAt: null },
    data: { endedAt: now, endReason: 'WITHDRAWN', endedById: actorId },
  });
  await tx.groupChallengeParticipant.updateMany({
    where: participant,
    data: { withdrawnAt: now, recipeId: null },
  });
}

export async function removeGroupChallengeEntry(userId: string, groupId: string, challengeId: string, entryId: string) {
  return prisma.$transaction(async (tx) => {
    const actor = await challengeActor(tx, groupId, userId);
    if (!actor.canManage) throw new Error('Only group admins and moderators can remove challenge entries.');
    await findChallenge(tx, groupId, challengeId);
    const entry = await tx.groupChallengeEntry.findFirst({ where: { id: entryId, challengeId, endedAt: null }, select: { userId: true } });
    if (!entry) throw new Error('This recipe is no longer the current entry.');
    await tx.groupChallengeEntry.update({
      where: { id: entryId },
      data: { endedAt: new Date(), endReason: 'REMOVED', endedById: userId },
    });
    await tx.groupChallengeParticipant.update({
      where: { challengeId_userId: { challengeId, userId: entry.userId } },
      data: { recipeId: null },
    });
    return true;
  });
}

export async function saveGroupChallenge(userId: string, groupId: string, input: ChallengeInput, challengeId?: string | null) {
  const title = input.title.trim();
  const description = input.description.trim();
  const rules = input.rules?.trim() ?? '';
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (title.length < 5 || title.length > 100) throw new Error('Give the challenge a title between 5 and 100 characters.');
  if (description.length < 20 || description.length > 1500) throw new Error('Describe the challenge in 20–1500 characters.');
  if (rules.length > 3000) throw new Error('Keep challenge guidelines within 3,000 characters.');
  if (endsAt && !Number.isFinite(endsAt.getTime())) throw new Error('Choose a valid closing date.');

  return prisma.$transaction(async (tx) => {
    const actor = await challengeActor(tx, groupId, userId);
    const existing = challengeId ? await findChallenge(tx, groupId, challengeId) : null;
    if (existing ? !actor.canManage && existing.authorId !== userId : !actor.canManage && !actor.memberCreation) {
      throw new Error('Your group role does not allow this action.');
    }
    if (endsAt && endsAt.getTime() <= Date.now() && endsAt.getTime() !== existing?.endsAt?.getTime()) {
      throw new Error('Choose a closing date in the future.');
    }
    const fields = { title, description, rules, endsAt };
    if (existing) {
      await tx.groupChallenge.update({ where: { id: existing.id }, data: fields });
    } else {
      await tx.groupChallenge.create({ data: { groupId, authorId: userId, ...fields } });
    }
    return true;
  });
}

export async function actOnGroupChallenge(userId: string, groupId: string, challengeId: string, action: ChallengeAction, recipeId?: string | null) {
  return prisma.$transaction(async (tx) => {
    const actor = await challengeActor(tx, groupId, userId);
    const challenge = await findChallenge(tx, groupId, challengeId);
    const now = new Date();
    const ended = Boolean(challenge.endsAt && challenge.endsAt <= now);
    const where = { challengeId_userId: { challengeId, userId } };

    switch (action) {
      case 'CLOSE':
      case 'REOPEN':
      case 'DELETE':
        if (!actor.canManage && challenge.authorId !== userId) throw new Error('Your group role does not allow this action.');
        await tx.groupChallenge.update({
          where: { id: challengeId },
          data: action === 'DELETE'
            ? { deletedAt: now }
            : { closed: action === 'CLOSE', ...(action === 'REOPEN' && ended ? { endsAt: null } : {}) },
        });
        break;
      case 'LEAVE':
        await withdrawFromGroupChallenges(tx, groupId, userId, userId, challengeId);
        break;
      case 'JOIN':
      case 'SUBMIT_RECIPE': {
        if (challenge.closed || ended) throw new Error('This challenge is closed.');
        if (action === 'JOIN') {
          const member = await tx.groupChallengeParticipant.findUnique({ where });
          if (member?.withdrawnAt) {
            await tx.groupChallengeParticipant.update({ where, data: { withdrawnAt: null, recipeId: null } });
          } else if (!member) {
            await tx.groupChallengeParticipant.create({ data: { challengeId, userId } });
          }
          break;
        }
        const participant = await tx.groupChallengeParticipant.findUnique({ where });
        if (!participant || participant.withdrawnAt) throw new Error('Join the challenge before adding an entry.');
        const recipe = recipeId && await tx.post.findFirst({
          where: { id: recipeId, groupId, authorId: userId, status: 'PUBLISHED', postType: 'RECIPE', deletedAt: null },
          select: { id: true },
        });
        if (!recipe) throw new Error('Choose one of your published recipes in this group.');
        const removed = await tx.groupChallengeEntry.findFirst({
          where: { challengeId, userId, recipeId: recipe.id, endReason: 'REMOVED' },
          select: { id: true },
        });
        if (removed) throw new Error('Group staff removed this recipe from the challenge. Choose another recipe.');
        const entry = await tx.groupChallengeEntry.findFirst({ where: { challengeId, userId, endedAt: null } });
        if (entry?.recipeId === recipe.id) break;
        if (entry) {
          await tx.groupChallengeEntry.update({
            where: { id: entry.id },
            data: { endedAt: now, endReason: 'REPLACED', endedById: userId },
          });
        }
        await tx.groupChallengeEntry.create({ data: { challengeId, userId, recipeId: recipe.id } });
        await tx.groupChallengeParticipant.update({ where, data: { recipeId: recipe.id } });
        break;
      }
    }
    return true;
  });
}

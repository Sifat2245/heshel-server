import type { Prisma } from '@prisma/client';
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

export async function listGroupChallenges(groupId: string, viewerId?: string) {
  const challenges = await prisma.groupChallenge.findMany({
    where: { groupId, deletedAt: null, group: challengeGroupAccess(viewerId) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: {
      participants: {
        where: { withdrawnAt: null, user: { groupMembers: { some: { groupId, isApproved: true } } } },
        select: {
          user: { select: { id: true, name: true, image: true } },
          userId: true, recipeId: true,
        },
      },
    },
  });
  const recipeIds = challenges.flatMap((item) => item.participants.flatMap(({ recipeId }) => recipeId ? [recipeId] : []));
  const visible = recipeIds.length ? await prisma.post.findMany({
    where: { ...visiblePosts(viewerId), groupId, postType: 'RECIPE', id: { in: recipeIds } },
    select: { id: true, title: true, image: true },
  }) : [];
  const recipes = new Map(visible.map((recipe) => [recipe.id, recipe]));
  return challenges.map(({ participants, ...challenge }) => ({
    ...challenge,
    createdAt: challenge.createdAt.toISOString(),
    endsAt: challenge.endsAt?.toISOString(),
    participants: participants.map(({ userId }) => userId),
    people: participants.map(({ user }) => user),
    entries: participants.flatMap(({ userId, recipeId }) => {
      const recipe = recipeId ? recipes.get(recipeId) : undefined;
      return recipe ? [{ userId, recipeId: recipe.id, recipe }] : [];
    }),
  }));
}

async function challengeActor(tx: Prisma.TransactionClient, groupId: string, userId: string) {
  await lockGroupRow(tx, groupId);
  const group = await tx.group.findUnique({
    where: { id: groupId },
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
        await tx.groupChallengeParticipant.updateMany({ where: { challengeId, userId, withdrawnAt: null }, data: { withdrawnAt: now } });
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
        await tx.groupChallengeParticipant.update({ where, data: { recipeId: recipe.id } });
        break;
      }
    }
    return true;
  });
}

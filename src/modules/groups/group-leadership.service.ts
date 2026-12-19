import { lockActiveAccount } from '../../lib/auth-security.js';
import type { GroupLeadershipRole, GroupRole, Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { GROUP_PAGE_SIZE, groupPage, groupPagePosition } from './group-pagination.js';
import { groupAdminWhere, lockGroupRow } from './group-visibility.js';

type LeadershipGroup = { id: string; ownerId: string | null; createdById: string | null; status: string };

async function canOfferRole(
  tx: Prisma.TransactionClient,
  group: LeadershipGroup,
  inviterId: string,
  target: { userId: string; role: GroupRole; isApproved: boolean },
  role: GroupLeadershipRole,
) {
  const ownerId = group.ownerId ?? group.createdById;
  if (!target.isApproved || target.userId === ownerId || target.userId === inviterId || target.role === role) return false;
  if (inviterId === ownerId) return true;
  if (role === 'OWNER' || target.role === 'ADMIN') return false;
  return Boolean(await tx.groupMember.findFirst({
    where: { groupId: group.id, userId: inviterId, role: 'ADMIN', isApproved: true },
    select: { id: true },
  }));
}

export async function inviteGroupLeadership(inviterId: string, groupId: string, userId: string, role: GroupLeadershipRole) {
  const { invitation, group, replaced } = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findUnique({ where: { id: groupId } });
    if (!group || !['ACTIVE', 'PAUSED'].includes(group.status)) throw new Error('Leadership invitations require an active group.');
    const member = await tx.groupMember.findFirst({
      where: { groupId, userId, isApproved: true, user: { status: 'ACTIVE', isBanned: false, deletedAt: null } },
    });
    if (!member || !(await canOfferRole(tx, group, inviterId, member, role))) {
      throw new Error('You cannot offer this role to this group member.');
    }
    const pending = { groupId, status: 'PENDING' as const };
    const existing = await tx.groupLeadershipInvitation.findFirst({
      where: { ...pending, memberId: member.id, inviterId, role, previousRole: member.role },
    });
    if (existing) return { invitation: existing, group, replaced: [] };

    const replaced = await tx.groupLeadershipInvitation.updateManyAndReturn({
      where: { ...pending, ...(role === 'OWNER' ? { role } : { memberId: member.id, role: { not: 'OWNER' } }) },
      data: { status: 'CANCELLED', respondedAt: new Date() },
      select: { id: true },
    });
    const invitation = await tx.groupLeadershipInvitation.create({
      data: { groupId, memberId: member.id, inviterId, role, previousRole: member.role },
    });
    return { invitation, group, replaced };
  });
  await Promise.all([
    ...replaced.map(({ id }) => NotificationService.resolveGroupLeadershipNotification(id, 'CANCELLED').catch(console.error)),
    NotificationService.notifyGroupLeadershipInvitation(invitation, userId, group).catch(console.error),
  ]);
  const current = await prisma.groupLeadershipInvitation.findUnique({ where: { id: invitation.id }, select: { status: true } });
  if (current?.status !== 'PENDING') {
    await NotificationService.resolveGroupLeadershipNotification(invitation.id, current?.status ?? 'CANCELLED').catch(console.error);
  }
  return invitation;
}

export async function respondGroupLeadershipInvitation(userId: string, invitationId: string, action: 'ACCEPT' | 'DECLINE') {
  const source = await prisma.groupLeadershipInvitation.findFirst({
    where: { id: invitationId, member: { userId } },
    select: { groupId: true, role: true },
  });
  if (!source) throw new Error('Leadership invitation not found.');

  const status = await prisma.$transaction(async (tx) => {
    if (action === 'ACCEPT' && source.role === 'OWNER') await lockActiveAccount(tx, userId);
    await lockGroupRow(tx, source.groupId);
    const invitation = await tx.groupLeadershipInvitation.findFirst({
      where: { id: invitationId, groupId: source.groupId, member: { userId } },
      include: { group: true, member: true },
    });
    if (!invitation) throw new Error('Leadership invitation not found.');
    if (invitation.status !== 'PENDING') return invitation.status;

    const { group, member, role } = invitation;
    if (action === 'ACCEPT' && group.status === 'ARCHIVED') throw new Error('This group must be unarchived before you can accept.');
    const valid = action === 'ACCEPT' && ['ACTIVE', 'PAUSED'].includes(group.status)
      && (role === 'OWNER' || member.role === invitation.previousRole)
      && await canOfferRole(tx, group, invitation.inviterId, member, role);
    const status = action === 'DECLINE' ? 'DECLINED' : valid ? 'ACCEPTED' : 'CANCELLED';
    if (status === 'ACCEPTED') {
      await tx.groupMember.update({ where: { id: member.id }, data: { role: role === 'OWNER' ? 'ADMIN' : role } });
      if (role === 'OWNER') {
        await tx.groupMember.upsert({
          where: { groupId_userId: { groupId: group.id, userId: invitation.inviterId } },
          update: { role: 'ADMIN', isApproved: true },
          create: { groupId: group.id, userId: invitation.inviterId, role: 'ADMIN', isApproved: true },
        });
        await tx.group.update({ where: { id: group.id }, data: { ownerId: userId, version: { increment: 1 } } });
      }
    }
    await tx.groupLeadershipInvitation.update({
      where: { id: invitation.id },
      data: { status, respondedAt: new Date() },
    });
    return status;
  });
  await NotificationService.resolveGroupLeadershipNotification(invitationId, status).catch(console.error);
  return status;
}

async function sentInvitationScope(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const group = await tx.group.findFirst({
    where: { id: groupId, status: { not: 'DELETED' }, ...groupAdminWhere(userId) },
    select: { ownerId: true, createdById: true },
  });
  if (!group) throw new Error('Only group admins can manage leadership invitations.');
  return {
    groupId,
    status: 'PENDING' as const,
    ...(userId === (group.ownerId ?? group.createdById) ? {} : { inviterId: userId }),
  };
}

export async function listPendingLeadershipInvitations(userId: string, groupId: string, after?: string | null) {
  const scope = await sentInvitationScope(prisma, userId, groupId);
  const rows = await prisma.groupLeadershipInvitation.findMany({
    where: { ...scope, ...groupPagePosition(after) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: GROUP_PAGE_SIZE + 1,
    select: {
      id: true, role: true, createdAt: true,
      inviter: { select: { id: true, name: true, image: true } },
      member: { select: { user: { select: { id: true, name: true, image: true } } } },
    },
  });
  const page = groupPage(rows);
  return {
    ...page,
    nodes: page.nodes.map(({ member, createdAt, ...invite }) => ({
      ...invite, invitee: member.user, createdAt: createdAt.toISOString(),
    })),
  };
}

export async function cancelLeadershipInvitation(userId: string, groupId: string, invitationId: string) {
  const cancelled = await prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const scope = await sentInvitationScope(tx, userId, groupId);
    const delta = await tx.groupLeadershipInvitation.updateMany({
      where: { ...scope, id: invitationId },
      data: { status: 'CANCELLED', respondedAt: new Date() },
    });
    return Boolean(delta.count);
  });
  if (cancelled) await NotificationService.resolveGroupLeadershipNotification(invitationId, 'CANCELLED').catch(console.error);
  return cancelled;
}

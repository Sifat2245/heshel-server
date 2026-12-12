import type { GroupLeadershipRole, GroupRole, Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { NotificationService } from '../notifications/notification.service.js';
import { lockGroupRow } from './group-visibility.js';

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
  return invitation;
}

export async function respondGroupLeadershipInvitation(userId: string, invitationId: string, action: 'ACCEPT' | 'DECLINE') {
  const source = await prisma.groupLeadershipInvitation.findFirst({
    where: { id: invitationId, member: { userId } },
    select: { groupId: true },
  });
  if (!source) throw new Error('Leadership invitation not found.');

  const status = await prisma.$transaction(async (tx) => {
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

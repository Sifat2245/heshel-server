import type { AudioCallOutcome, Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { emitToUser } from '../../realtime/socket.js';
import { lockRelationshipUsers } from '../../shared/privacy/user-block.js';
import { serializeNotification } from '../notifications/notification.service.js';
import { closeCallSignaling, wakeCallMaintenance } from './audio-call.socket.js';
import { messengerConversationWhere, unblockedMessengerWhere, withUnrestrictedPresence } from './messenger-contact.js';

const person = { id: true, name: true, image: true } as const;
const people = { caller: { select: person }, recipient: { select: person } } as const;
const ringMs = 30_000;
const connectMs = 30_000;
const activeLeaseMs = 70_000;
const minBetweenCallsMs = 5_000;

export type CallRow = Prisma.AudioCallGetPayload<{ include: typeof people }>;
type Db = Prisma.TransactionClient;
export class CallError extends Error {}

const live = {
  status: { not: 'ENDED' },
} satisfies Prisma.AudioCallWhereInput;

const involving = (userId: string): Prisma.AudioCallWhereInput => ({
  OR: [{ callerId: userId }, { recipientId: userId }],
});

const between = (userId: string, peerId: string): Prisma.AudioCallWhereInput => ({
  OR: [{ callerId: userId, recipientId: peerId }, { callerId: peerId, recipientId: userId }],
});

const eligiblePeer = (userId: string, peerId: string) => ({
  id: peerId, isBanned: false, ...withUnrestrictedPresence(userId, messengerConversationWhere(userId)),
});

export function deviceOwnsCall(call: CallRow, userId: string, deviceId: string) {
  return call.callerId === userId ? call.callerDevice === deviceId
    : call.recipientId === userId && call.recipientDevice === deviceId;
}

export function serializeCall(call: CallRow, userId: string) {
  return {
    id: call.id,
    callerId: call.callerId,
    peer: call.callerId === userId ? call.recipient : call.caller,
    status: call.status,
    outcome: call.outcome,
    silent: call.recipientId === userId && call.silenced,
    createdAt: call.createdAt.toISOString(),
    connectedAt: call.connectedAt?.toISOString() ?? null,
    endedAt: call.endedAt?.toISOString() ?? null,
    expiresAt: call.status === 'RINGING' ? call.expiresAt.toISOString() : null,
  };
}

function publishCall(call: CallRow) {
  if (call.status === 'ENDED') closeCallSignaling(call.id);
  // Use strings and a monotonic state machine so other devices can dismiss their ringing UI.
  for (const userId of [call.callerId, call.recipientId]) {
    emitToUser(userId, 'call:state', serializeCall(call, userId));
  }
  wakeCallMaintenance();
}

export async function findCall(userId: string, callId?: string): Promise<CallRow | null> {
  return prisma.audioCall.findFirst({
    where: { ...live, ...involving(userId), id: callId, expiresAt: { gt: new Date() } },
    include: people,
  });
}

export async function startCall(userId: string, deviceId: string, peerId: string, requestId: string) {
  const result = await prisma.$transaction(async (db) => {
    if (userId === peerId) throw new CallError('You can’t call your own account.');
    await lockRelationshipUsers(db, userId, peerId);
    const now = new Date();
    const peer = await db.user.findFirst({
      where: eligiblePeer(userId, peerId),
      select: {
        messengerPreference: { select: { doNotDisturbUntil: true } },
        chatPreferences: { where: { peerId: userId }, select: { muted: true } },
      },
    });
    if (!peer) throw new CallError('Calling is unavailable in this conversation.');
    const duplicate = await db.audioCall.findUnique({
      where: { callerId_requestId: { callerId: userId, requestId } },
      include: people,
    });
    if (duplicate) {
      if (duplicate.recipientId !== peerId || duplicate.callerDevice !== deviceId) {
        throw new CallError('That call request has already been used.');
      }
      return { call: duplicate, created: false };
    }

    const busy = await db.audioCall.findFirst({
      where: { ...live, expiresAt: { gt: now }, OR: [involving(userId), involving(peerId)] },
      select: { id: true, callerId: true, recipientId: true },
    });
    if (busy) {
      if (busy.callerId === userId || busy.recipientId === userId) throw new CallError('You already have a call.');
      throw new CallError('This person is on another call.');
    }
    const recentCalls = await db.audioCall.findMany({
      where: { callerId: userId, createdAt: { gte: new Date(now.getTime() - 60_000) } },
      orderBy: { createdAt: 'desc' }, take: 5, select: { createdAt: true },
    });
    if (recentCalls.length === 5 || recentCalls[0]?.createdAt.getTime() > now.getTime() - minBetweenCallsMs) {
      throw new CallError('Wait a moment before calling again.');
    }
    const paused = peer.messengerPreference?.doNotDisturbUntil;
    const call = await db.audioCall.create({
      data: {
        callerId: userId, callerDevice: deviceId, recipientId: peerId, requestId,
        silenced: Boolean((paused && paused > now) || peer.chatPreferences[0]?.muted),
        expiresAt: new Date(now.getTime() + ringMs),
      },
      include: people,
    });
    return { call, created: true };
  });
  if (result.created) publishCall(result.call);
  return result.call;
}

export async function acceptCall(userId: string, deviceId: string, callId: string) {
  const active = await findCall(userId, callId);
  if (!active || active.recipientId !== userId) throw new CallError('This call is no longer ringing.');
  if (active.status !== 'RINGING' && active.recipientDevice === deviceId) return active;
  const result = await prisma.$transaction(async (db) => {
    await lockRelationshipUsers(db, userId, active.callerId);
    if (!await db.user.count({ where: eligiblePeer(userId, active.callerId) })) {
      throw new CallError('Calling is unavailable in this conversation.');
    }
    const now = new Date();
    const [claimed] = await db.audioCall.updateManyAndReturn({
      where: { id: callId, status: 'RINGING', expiresAt: { gt: now } },
      data: { status: 'CONNECTING', recipientDevice: deviceId, expiresAt: new Date(now.getTime() + connectMs) },
    });
    return claimed;
  });
  if (!result) {
    const current = await findCall(userId, callId);
    if (current?.recipientDevice === deviceId) return current;
    throw new CallError('This call was answered elsewhere or has ended.');
  }
  const call = { ...active, ...result };
  publishCall(call);
  return call;
}

async function endCall(call: CallRow, outcome: AudioCallOutcome, expired = false) {
  const now = new Date();
  const result = await prisma.$transaction(async (db) => {
    const [ended] = await db.audioCall.updateManyAndReturn({
      where: { id: call.id, status: call.status, ...(expired ? { expiresAt: { lte: now } } : {}) },
      data: { status: 'ENDED', outcome, endedAt: now },
    });
    if (!ended) return null;
    const notification = outcome === 'MISSED' && await db.user.count({
      where: { id: ended.recipientId, ...unblockedMessengerWhere(ended.callerId) },
    }) ? await db.notification.create({
      data: {
        recipientId: ended.recipientId, actorId: ended.callerId, type: 'SYSTEM',
        aggregateKey: `missed-call:${ended.id}`, iconType: 'CALL', message: 'called you. You missed their audio call.',
        link: `/messages?chat=direct-${encodeURIComponent(ended.callerId)}`,
      },
    }) : null;
    return { ended: { ...call, ...ended }, notification };
  });
  if (!result) return null;
  publishCall(result.ended);
  if (result.notification && !call.silenced) {
    emitToUser(call.recipientId, 'notification:new', serializeNotification({
      ...result.notification, actor: call.caller,
    }));
  }
  return result.ended;
}

export async function finishCall(userId: string, deviceId: string, callId: string, action: 'decline' | 'hangup' | 'failed') {
  const call = await findCall(userId, callId);
  if (!call) return null;
  const declining = call.status === 'RINGING' && call.recipientId === userId && action === 'decline';
  if (action === 'decline' && !declining) return null;
  if (!declining && !deviceOwnsCall(call, userId, deviceId)) throw new CallError('This call is open on another device.');
  const outcome = declining ? 'DECLINED'
    : action === 'failed' ? 'FAILED'
    : call.status === 'RINGING' ? 'CANCELED'
    : call.status === 'ACTIVE' ? 'COMPLETED' : 'CANCELED';
  const ended = await endCall(call, outcome);
  if (ended || action === 'decline') return ended;
  const advanced = await findCall(userId, callId);
  if (!advanced || !deviceOwnsCall(advanced, userId, deviceId)) return null;
  return endCall(advanced, action === 'failed' ? 'FAILED' : advanced.status === 'ACTIVE' ? 'COMPLETED' : 'CANCELED');
}

export async function markCallConnected(call: CallRow) {
  const now = new Date();
  const [updated] = await prisma.audioCall.updateManyAndReturn({
    where: { id: call.id, status: 'CONNECTING', expiresAt: { gt: now } },
    data: { status: 'ACTIVE', connectedAt: now, expiresAt: new Date(now.getTime() + activeLeaseMs) },
  });
  if (!updated) return call;
  const connected = { ...call, ...updated };
  publishCall(connected);
  return connected;
}

export function extendActiveCalls(ids: string[]) {
  const now = new Date();
  return prisma.audioCall.updateMany({
    where: { id: { in: ids }, status: 'ACTIVE', expiresAt: { gt: now } },
    data: { expiresAt: new Date(now.getTime() + activeLeaseMs) },
  });
}

export async function expireCalls() {
  const calls = await prisma.audioCall.findMany({
    where: { ...live, expiresAt: { lte: new Date() } }, orderBy: { expiresAt: 'asc' }, take: 30, include: people,
  });
  return Promise.all(calls.map((call) => endCall(call, call.status === 'RINGING' ? 'MISSED' : 'FAILED', true)));
}

export function nextCallExpiry() {
  return prisma.audioCall.findFirst({ where: live, orderBy: { expiresAt: 'asc' }, select: { expiresAt: true } });
}

export async function endCallsBetween(userId: string, peerId: string) {
  // An in-flight acceptance or connection can advance the row while the block is saved.
  for (let attempt = 0; attempt < 3; attempt++) {
    const calls = await prisma.audioCall.findMany({ where: { ...live, ...between(userId, peerId) }, include: people });
    if (!calls.length) return;
    const ended = await Promise.all(calls.map((call) => endCall(call, 'FAILED')));
    if (ended.every(Boolean)) return;
  }
}

export async function callHistory(db: Db, userId: string, peerId: string, before?: string) {
  if (!await db.user.count({ where: { id: peerId, ...unblockedMessengerWhere(userId) } })) {
    return { nodes: [], before: null };
  }
  const where = {
    status: 'ENDED',
    OR: [
      { callerId: userId, recipientId: peerId, hiddenFromCaller: false },
      { callerId: peerId, recipientId: userId, hiddenFromRecipient: false },
    ],
  } satisfies Prisma.AudioCallWhereInput;
  const anchor = before && await db.audioCall.findFirst({
    where: { ...where, id: before }, select: { id: true, createdAt: true },
  });
  if (before && !anchor) return { nodes: [], before: null };
  const rows = await db.audioCall.findMany({
    where: anchor ? { AND: [where, { OR: [
      { createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } },
    ] }] } : where,
    include: people, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 21,
  });
  const nodes = rows.slice(0, 20).map((call) => serializeCall(call, userId));
  return { nodes, before: rows.length > 20 ? nodes.at(-1)?.id : null };
}

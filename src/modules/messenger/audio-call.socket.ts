import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import prisma from '../../lib/prisma.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { audioCallsEnabled, callIceServers } from './audio-call-config.js';
import {
  acceptCall, CallError, deviceOwnsCall, expireCalls, extendActiveCalls, findCall, finishCall,
  markCallConnected, nextCallExpiry, serializeCall, startCall, type CallRow,
} from './audio-call.service.js';

type CallLink = {
  call: CallRow;
  sockets: Map<string, string>;
  generation?: string;
  lastRestart?: number;
};
const links = new Map<string, CallLink>();
let wakeMaintenance: (() => void) | undefined;

export function wakeCallMaintenance() {
  wakeMaintenance?.();
}

export function closeCallSignaling(id: string) {
  links.delete(id);
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new CallError('Invalid call request.');
  return value;
}

function readSignal(value: unknown, isCaller: boolean) {
  if (!value || typeof value !== 'object') return;
  const { description, candidate } = value as { description?: Record<string, unknown>; candidate?: Record<string, unknown> };
  if (description && description.type === (isCaller ? 'offer' : 'answer') &&
      typeof description.sdp === 'string' && description.sdp.length <= 24_000) {
    return { description: { type: description.type, sdp: description.sdp } };
  }
  if (candidate && typeof candidate.candidate === 'string' && candidate.candidate.length <= 2_000) {
    const { sdpMid, sdpMLineIndex, usernameFragment } = candidate;
    return { candidate: {
      candidate: candidate.candidate,
      sdpMid: typeof sdpMid === 'string' ? sdpMid.slice(0, 64) : null,
      sdpMLineIndex: Number.isInteger(sdpMLineIndex) && Number(sdpMLineIndex) >= 0 && Number(sdpMLineIndex) < 32
        ? sdpMLineIndex : null,
      usernameFragment: typeof usernameFragment === 'string' ? usernameFragment.slice(0, 128) : null,
    } };
  }
}

export function registerAudioCallSocket(io: Server, socket: Socket, userId: string, sessionId?: string) {
  let joinedId: string | undefined;
  let signals = 0;
  let signalWindow = 0;
  let running = 0;
  let commands = 0;
  let commandWindow = 0;

  const handle = <T>(event: string, action: (payload: Record<string, unknown>) => Promise<T>) => {
    socket.on(event, async (payload, ack) => {
      if (typeof ack !== 'function' || !payload || typeof payload !== 'object') return;
      const now = Date.now();
      if (now - commandWindow >= 10_000) { commands = 0; commandWindow = now; }
      if (++commands > 30 || running >= 4) { ack({ ok: false, message: 'Try again in a moment.' }); return; }
      running++;
      try {
        ack({ ok: true, data: await action(payload) });
      } catch (error) {
        if (!(error instanceof CallError)) console.error('[Audio call]', event, error instanceof Error ? error.name : 'Error');
        ack({ ok: false, message: error instanceof CallError ? error.message : 'Couldn’t update this call. Try again.' });
      } finally {
        running--;
      }
    });
  };

  const requireEnabled = async () => {
    if (!audioCallsEnabled || !sessionId || !await prisma.session.count({
      where: { id: sessionId, userId, expiresAt: { gt: new Date() }, user: { ...visibleAccount, isBanned: false } },
    })) throw new CallError('Audio calling is unavailable right now.');
  };

  function detach() {
    if (!joinedId) return;
    const link = links.get(joinedId);
    if (link?.sockets.get(userId) === socket.id) {
      link.sockets.delete(userId);
      link.generation = undefined;
      for (const target of link.sockets.values()) io.to(target).emit('call:reconnecting', { callId: joinedId });
      wakeCallMaintenance();
    }
    joinedId = undefined;
  }

  function announceReady(link: CallLink) {
    if (link.sockets.size !== 2) return;
    link.generation = randomUUID();
    const ready = { callId: link.call.id, generation: link.generation };
    // Give a joining client its ICE servers before starting negotiation.
    setImmediate(() => {
      if (links.get(ready.callId)?.generation !== ready.generation) return;
      for (const target of link.sockets.values()) io.to(target).emit('call:ready', ready);
    });
  }

  handle('call:sync', async ({ deviceId }) => {
    if (!audioCallsEnabled) return { enabled: false, call: null };
    await requireEnabled();
    const device = id(deviceId);
    const call = await findCall(userId);
    const show = call && (deviceOwnsCall(call, userId, device) ||
      (call.status === 'RINGING' && call.recipientId === userId));
    return { enabled: true, call: show ? serializeCall(call, userId) : null };
  });

  handle('call:start', async ({ deviceId, peerId, requestId }) => {
    await requireEnabled();
    const call = await startCall(userId, id(deviceId), id(peerId), id(requestId));
    return serializeCall(call, userId);
  });

  handle('call:accept', async ({ deviceId, callId }) => {
    await requireEnabled();
    return serializeCall(await acceptCall(userId, id(deviceId), id(callId)), userId);
  });

  handle('call:finish', async ({ deviceId, callId, action }) => {
    await requireEnabled();
    if (action !== 'decline' && action !== 'hangup' && action !== 'failed') throw new CallError('Invalid call action.');
    const call = await finishCall(userId, id(deviceId), id(callId), action);
    return call && serializeCall(call, userId);
  });

  handle('call:join', async ({ deviceId, callId }) => {
    await requireEnabled();
    const call = await findCall(userId, id(callId));
    if (!socket.connected || !call || call.status === 'RINGING' || !deviceOwnsCall(call, userId, id(deviceId))) {
      throw new CallError('This call is unavailable on this device.');
    }
    if (joinedId !== call.id) detach();
    let link = links.get(call.id);
    if (!link) {
      link = { call, sockets: new Map() };
      links.set(call.id, link);
    }
    joinedId = call.id;
    const previous = link.sockets.get(userId);
    link.sockets.set(userId, socket.id);
    if (previous !== socket.id || !link.generation) {
      link.generation = undefined;
      announceReady(link);
      wakeCallMaintenance();
    }
    return { iceServers: callIceServers(userId), generation: link.generation ?? null };
  });

  handle('call:restart', async ({ callId, generation }) => {
    const link = joinedId === callId && links.get(joinedId);
    if (link && link.generation && link.generation === generation && link.sockets.get(userId) === socket.id &&
        Date.now() - (link.lastRestart ?? 0) >= 4_000 && link.sockets.size === 2) {
      link.lastRestart = Date.now();
      announceReady(link);
    }
    return null;
  });

  handle('call:connected', async ({ callId, generation }) => {
    const link = joinedId === callId && links.get(joinedId);
    if (link && link.generation && link.generation === generation && link.sockets.get(userId) === socket.id &&
        link.call.status === 'CONNECTING') {
      const connected = await markCallConnected(link.call);
      if (connected.status === 'ACTIVE') link.call = connected;
    }
    return null;
  });

  socket.on('call:signal', (payload) => {
    const now = Date.now();
    if (now - signalWindow >= 10_000) { signals = 0; signalWindow = now; }
    if (++signals > 160 || !payload || payload.callId !== joinedId || !joinedId) return;
    const link = links.get(joinedId);
    if (!link?.generation || link.generation !== payload.generation || link.sockets.get(userId) !== socket.id) return;
    const isCaller = link.call.callerId === userId;
    const target = link.sockets.get(isCaller ? link.call.recipientId : link.call.callerId);
    const signal = readSignal(payload.signal, isCaller);
    if (target && signal) io.to(target).emit('call:signal', { callId: joinedId, generation: link.generation, signal });
  });

  socket.on('disconnect', detach);
}

export function maintainAudioCalls() {
  if (!audioCallsEnabled) return () => {};
  let running = false;
  let recheck = false;
  let stopped = false;
  let lastLease = 0;
  let timer: NodeJS.Timeout | undefined;

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!stopped && Number.isFinite(delay)) timer = setTimeout(run, Math.max(20, delay)).unref();
  }

  async function run() {
    running = true;
    let delay = Infinity;
    try {
      const now = Date.now();
      const active = [...links.values()].filter(({ call, sockets }) => call.status === 'ACTIVE' && sockets.size === 2);
      if (active.length && now - lastLease >= 20_000) {
        await extendActiveCalls(active.map(({ call }) => call.id));
        lastLease = now;
      }
      await expireCalls();
      const next = await nextCallExpiry();
      if (next) delay = next.expiresAt.getTime() - Date.now();
      if (active.length) delay = Math.min(delay, lastLease + 20_000 - Date.now());
    } catch (error) {
      console.error('[Audio call] maintenance failed', error instanceof Error ? error.name : 'Error');
      delay = 5000;
    } finally {
      running = false;
      schedule(recheck ? 0 : delay);
      recheck = false;
    }
  }

  wakeMaintenance = () => {
    if (running) recheck = true;
    else schedule(0);
  };
  schedule(0);
  return () => {
    stopped = true;
    wakeMaintenance = undefined;
    clearTimeout(timer);
  };
}

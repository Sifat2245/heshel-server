import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { env } from '../config/env.js';
import { allowedOrigins, isOriginAllowed } from '../config/cors.js';
import prisma from '../lib/prisma.js';
import { messengerConversationWhere, withUnrestrictedPresence } from '../modules/messenger/messenger-contact.js';
import { recordMessengerTiming } from './messenger-metrics.js';
import { registerAudioCallSocket } from '../modules/messenger/audio-call.socket.js';
import {
  resolveUserFromHeaders,
  type AuthenticatedUser,
} from '../middleware/auth.middleware.js';

export interface AuthenticatedSocket extends Socket {
  user?: AuthenticatedUser;
}

let ioInstance: SocketIOServer | null = null;
const onlineSocketsByUser = new Map<string, Set<string>>();
const typingInvalidators = new Map<string, (peerId: string) => void>();
const typingPermissionTtlMs = 8_000;

export function invalidateMessengerTyping(userId: string, peerId: string) {
  for (const socketId of onlineSocketsByUser.get(userId) ?? []) typingInvalidators.get(socketId)?.(peerId);
  for (const socketId of onlineSocketsByUser.get(peerId) ?? []) typingInvalidators.get(socketId)?.(userId);
}

function getSocketCorsOrigins(): string[] {
  const configured = env.SOCKET_CORS_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([...allowedOrigins, ...configured]));
}

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  if (ioInstance) return ioInstance;

  const origins = getSocketCorsOrigins();

  const io = new SocketIOServer(httpServer, {
    path: env.SOCKET_PATH,
    pingInterval: env.SOCKET_PING_INTERVAL,
    pingTimeout: env.SOCKET_PING_TIMEOUT,
    allowRequest: (request, accept) => {
      const allowed = isOriginAllowed(request.headers.origin, origins);
      accept(allowed ? null : 'Socket origin is not allowed.', allowed);
    },
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin, origins)) {
          return callback(null, true);
        }
        return callback(new Error(`Socket CORS blocked for origin: ${origin}`));
      },
      credentials: true,
    },
  });

  // Authenticate every handshake using Better Auth session and account status check
  io.use(async (socket: AuthenticatedSocket, next) => {
    try {
      const handshakeToken =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token
          : null;

      const user = await resolveUserFromHeaders(socket.request, handshakeToken);
      if (!user) {
        return next(new Error('Authentication required.'));
      }
      if (user.isBanned) {
        return next(new Error('Account suspended.'));
      }

      socket.user = user;
      socket.data.authSessionId = (socket.request as typeof socket.request & { session?: { id: string } }).session?.id;
      return next();
    } catch {
      return next(new Error('Failed to authenticate socket connection.'));
    }
  });

  io.on('connection', (socket: AuthenticatedSocket) => {
    const user = socket.user;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    if (socket.data.authSessionId) socket.join(`session:${socket.data.authSessionId}`);

    // Join personal user channel for real-time notifications & direct updates
    socket.join(`user:${user.id}`);
    registerAudioCallSocket(io, socket, user.id, socket.data.authSessionId);

    // Track online presence per user
    let userSockets = onlineSocketsByUser.get(user.id);
    const wasOffline = !userSockets || userSockets.size === 0;
    if (!userSockets) {
      userSockets = new Set();
      onlineSocketsByUser.set(user.id, userSockets);
    }
    userSockets.add(socket.id);

    if (wasOffline) void publishMessengerPresence(user.id).catch(() => {});

    // Group room subscription (validates current membership for private groups)
    socket.on('group:join', async (groupId: string) => {
      if (!groupId || typeof groupId !== 'string') return;
      try {
        const group = await prisma.group.findUnique({
          where: { id: groupId },
          select: { id: true, privacy: true, status: true, ownerId: true, createdById: true },
        });
        if (!group || group.status === 'DELETED') return;

        if (group.privacy === 'PRIVATE') {
          const isOwner = (group.ownerId || group.createdById) === user.id;
          if (!isOwner) {
            const member = await prisma.groupMember.findUnique({
              where: { groupId_userId: { groupId: group.id, userId: user.id } },
              select: { isApproved: true },
            });
            if (!member?.isApproved) return;
          }
        }

        socket.join(`group:${group.id}`);
      } catch {
        // Ignore unauthorized/malformed room joins
      }
    });

    socket.on('group:leave', (groupId: string) => {
      if (groupId && typeof groupId === 'string') {
        socket.leave(`group:${groupId}`);
      }
    });

    let lastTyping = 0;
    let typingVersion = 0;
    let requestedTypingPeer: string | undefined;
    let activeTypingPeer: string | undefined;
    let typingPermission: { peerId: string; expiresAt: number; allowed: Promise<boolean> } | undefined;

    const stopTyping = () => {
      if (activeTypingPeer) emitToUser(activeTypingPeer, 'messenger:typing', { peerId: user.id, typing: false });
      activeTypingPeer = undefined;
    };

    typingInvalidators.set(socket.id, (peerId) => {
      if (typingPermission?.peerId === peerId) typingPermission = undefined;
      if (requestedTypingPeer === peerId) {
        requestedTypingPeer = undefined;
        typingVersion++;
      }
      if (activeTypingPeer === peerId) stopTyping();
    });

    socket.on('messenger:typing', async (payload: { peerId?: string; typing?: boolean }) => {
      const peerId = payload?.peerId;
      if (typeof peerId !== 'string' || peerId.length > 128 ||
          typeof payload.typing !== 'boolean' || peerId === user.id) return;

      if (!payload.typing) {
        if (requestedTypingPeer !== peerId) return;
        requestedTypingPeer = undefined;
        typingVersion++;
        stopTyping();
        return;
      }

      const now = Date.now();
      if (now - lastTyping < 900) return;
      lastTyping = now;
      const version = ++typingVersion;
      requestedTypingPeer = peerId;
      if (activeTypingPeer && activeTypingPeer !== peerId) stopTyping();

      try {
        if (typingPermission?.peerId !== peerId || now >= typingPermission.expiresAt) {
          const startedAt = performance.now();
          typingPermission = {
            peerId,
            expiresAt: now + typingPermissionTtlMs,
            allowed: prisma.user.findFirst({
              where: { ...withUnrestrictedPresence(user.id, messengerConversationWhere(user.id)), id: peerId },
              select: { id: true },
            }).then(Boolean).finally(() => recordMessengerTiming('typingPermissionCheck', performance.now() - startedAt)),
          };
        }
        const permission = typingPermission;
        const allowed = await permission.allowed.catch(() => {
          if (typingPermission === permission) typingPermission = undefined;
          return false;
        });
        if (version !== typingVersion || !socket.connected) return;
        if (!allowed) {
          stopTyping();
          return;
        }
        activeTypingPeer = peerId;
        io.to(`user:${peerId}`).volatile.emit('messenger:typing', { peerId: user.id, typing: true });
      } catch {
        // Typing is ephemeral. Durable delivery does not depend on it.
      }
    });

    socket.on('disconnect', () => {
      typingInvalidators.delete(socket.id);
      stopTyping();
      const sockets = onlineSocketsByUser.get(user.id);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          onlineSocketsByUser.delete(user.id);
          void prisma.messengerPreference.upsert({
            where: { userId: user.id },
            create: { userId: user.id, lastActiveAt: new Date() },
            update: { lastActiveAt: new Date() },
          }).then(() => publishMessengerPresence(user.id)).catch(() => {});
        }
      }
    });
  });

  ioInstance = io;
  console.log(`[Socket.IO] initialized on path ${env.SOCKET_PATH}`);
  return io;
}

export function getIO(): SocketIOServer | null {
  return ioInstance;
}

export function emitToUser(userId: string, event: string, payload: unknown): void {
  ioInstance?.to(`user:${userId}`).emit(event, payload);
}

export function emitToGroup(groupId: string, event: string, payload: unknown): void {
  ioInstance?.to(`group:${groupId}`).emit(event, payload);
}

export function isUserOnline(userId: string): boolean {
  const sockets = onlineSocketsByUser.get(userId);
  return Boolean(sockets && sockets.size > 0);
}

export async function publishMessengerPresence(userId: string) {
  if (!ioInstance) return;
  const [setting, friends] = await Promise.all([
    prisma.messengerPreference.findUnique({ where: { userId }, select: { activeStatus: true, lastActiveAt: true } }),
    prisma.user.findMany({ where: withUnrestrictedPresence(userId, messengerConversationWhere(userId)), select: { id: true } }),
  ]);
  const enabled = setting?.activeStatus !== false;
  const online = enabled && isUserOnline(userId);
  const event = { peerId: userId, online, lastActiveAt: enabled && !online ? setting?.lastActiveAt?.toISOString() ?? null : null };
  for (const friend of friends) emitToUser(friend.id, 'messenger:presence', event);
}

export function disconnectAuthSessions(ids: string[]) {
  for (const id of ids) ioInstance?.in(`session:${id}`).disconnectSockets(true);
}

export function disconnectUserSessions(userId: string) {
  ioInstance?.in(`user:${userId}`).disconnectSockets(true);
}

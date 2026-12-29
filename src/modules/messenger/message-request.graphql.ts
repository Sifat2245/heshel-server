import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireViewerAccount } from '../../graphql/viewer-account.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { lockRelationshipUsers, unblockedUser } from '../../shared/privacy/user-block.js';
import { emitToUser } from '../../realtime/socket.js';
import { canReceiveRequestWhere, messengerConversationWhere, messengerSendWhere, restoreArchivedChats, unblockedMessengerWhere } from './messenger-contact.js';

export const messageRequestTypeDefs = /* GraphQL */ `
  type DirectMessageRequestPreview { peer: MessengerPerson!, note: String!, createdAt: String! }
  type DirectMessageRequestPage { nodes: [DirectMessageRequestPreview!]!, nextOffset: Int }
  type PendingDirectMessage { id: Int!, requestId: ID, note: String!, createdAt: String! }
  type PendingDirectMessagePage { nodes: [PendingDirectMessage!]!, before: Int }
  extend type Query {
    directMessageRequests(offset: Int, search: String): DirectMessageRequestPage!
    directMessageRequestCount: Int!
    pendingDirectMessages(peerId: ID!, before: Int, search: String): PendingDirectMessagePage!
    restrictedMessengerAccounts(offset: Int): MessengerAccountPage!
  }
  type MessengerAccountPage { nodes: [MessengerPerson!]!, nextOffset: Int }
  extend type Mutation {
    sendDirectMessageRequest(peerId: ID!, note: String!, requestId: ID): Boolean!
    respondToDirectMessageRequest(peerId: ID!, accept: Boolean!): Boolean!
  }
`;

const personFields = { id: true, name: true, image: true } as const;
const pageSize = 30;
const incomingRequests = (recipientId: string) => ({
  recipientId, status: 'PENDING' as const, sender: unblockedMessengerWhere(recipientId),
});

export const messageRequestResolvers = {
  Query: {
    directMessageRequests: async (_: unknown, { offset, search }: { offset?: number; search?: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const start = Math.min(10_000, Math.max(0, offset ?? 0));
      const keyword = search?.trim().slice(0, 100);
      const where = incomingRequests(id);
      const rows = await context.prisma.directMessageRequest.findMany({
        where: keyword ? { ...where, sender: { ...where.sender, name: { contains: keyword, mode: 'insensitive' } } } : where,
        orderBy: [{ createdAt: 'desc' }, { senderId: 'asc' }], skip: start, take: pageSize + 1,
        select: { note: true, createdAt: true, sender: { select: personFields },
          messages: { orderBy: { id: 'desc' }, take: 1, select: { note: true, createdAt: true } } },
      });
      return {
        nodes: rows.slice(0, pageSize).map(({ sender, note, createdAt, messages }) => ({
          peer: sender, note: messages[0]?.note ?? note, createdAt: (messages[0]?.createdAt ?? createdAt).toISOString(),
        })),
        nextOffset: rows.length > pageSize && start + pageSize <= 10_000 ? start + pageSize : null,
      };
    },
    directMessageRequestCount: (_: unknown, __: unknown, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      return context.prisma.directMessageRequest.count({ where: incomingRequests(id) });
    },
    pendingDirectMessages: async (_: unknown, { peerId, before, search }: { peerId: string; before?: number; search?: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const db = context.prisma;
      const other = unblockedMessengerWhere(id);
      const request = await db.directMessageRequest.findFirst({
        where: { status: 'PENDING', OR: [
          { senderId: id, recipientId: peerId, recipient: other },
          { senderId: peerId, recipientId: id, sender: other },
        ] },
        select: { senderId: true, recipientId: true, note: true, createdAt: true },
      });
      if (!request) return { nodes: [], before: null };
      const keyword = search?.trim().slice(0, 100);
      const rows = await db.directMessageRequestMessage.findMany({
        where: { senderId: request.senderId, recipientId: request.recipientId, ...(before != null ? { id: { lt: before } } : {}),
          ...(keyword ? { note: { contains: keyword, mode: 'insensitive' } } : {}),
          request: { status: 'PENDING' } },
        orderBy: { id: 'desc' }, take: pageSize + 1, select: { id: true, requestKey: true, note: true, createdAt: true },
      });
      if (!rows.length && before == null && (!keyword || request.note.toLowerCase().includes(keyword.toLowerCase()))) {
        // Requests created by the original composer kept their first message on the request.
        return { nodes: [{ id: 0, note: request.note, createdAt: request.createdAt.toISOString() }], before: null };
      }
      return {
        nodes: rows.slice(0, pageSize).map(({ id, requestKey, note, createdAt }) => ({
          id, requestId: requestKey, note, createdAt: createdAt.toISOString(),
        })),
        before: rows.length > pageSize ? rows[pageSize - 1].id : null,
      };
    },
    restrictedMessengerAccounts: async (_: unknown, { offset }: { offset?: number }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const start = Math.min(10_000, Math.max(0, offset ?? 0));
      const rows = await context.prisma.directChatPreference.findMany({
        where: { userId: id, restricted: true, peer: { ...visibleAccount, ...unblockedUser(id) } },
        orderBy: { peerId: 'asc' }, skip: start, take: pageSize + 1,
        select: { peer: { select: personFields } },
      });
      return { nodes: rows.slice(0, pageSize).map(({ peer }) => peer), nextOffset: rows.length > pageSize ? start + pageSize : null };
    },
  },
  Mutation: {
    sendDirectMessageRequest: async (_: unknown, { peerId, note, requestId }: { peerId: string; note: string; requestId?: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const text = note.trim();
      if (id === peerId || !text || text.length > 500) throw new Error('Enter a message of up to 500 characters.');
      if (requestId != null && !/^[\w-]{1,80}$/.test(requestId)) throw new Error('Invalid message request.');
      const created = await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, peerId);
        const key = { senderId: id, recipientId: peerId };
        if (requestId && await db.directMessageRequestMessage.findUnique({
          where: { senderId_recipientId_requestKey: { ...key, requestKey: requestId } }, select: { id: true },
        })) return false;
        if (!await db.user.count({ where: { id: peerId, ...messengerSendWhere(id, canReceiveRequestWhere(id)) } })) {
          throw new Error('Message requests are unavailable for this account.');
        }
        const existing = await db.directMessageRequest.findUnique({
          where: { senderId_recipientId: key },
          select: { status: true, note: true, createdAt: true, messages: { take: 1, select: { id: true } } },
        });
        if (existing?.status === 'PENDING' && !requestId) return false;
        if (existing?.status === 'DECLINED') throw new Error('Message requests are unavailable for this account.');
        if (await db.user.count({ where: { id: peerId, ...messengerConversationWhere(id) } })) {
          throw new Error('You can send a regular message in this chat.');
        }
        const incoming = await db.directMessageRequest.findUnique({
          where: { senderId_recipientId: { senderId: peerId, recipientId: id } }, select: { status: true },
        });
        if (incoming?.status === 'PENDING') throw new Error('Respond to the existing message request first.');
        if (!existing) await db.directMessageRequest.create({ data: { ...key, note: text } });
        if (existing && !existing.messages.length) await db.directMessageRequestMessage.create({
          data: { ...key, requestKey: 'legacy:first', note: existing.note, createdAt: existing.createdAt },
        });
        await db.directMessageRequestMessage.create({
          data: { ...key, requestKey: requestId ?? 'legacy:first', note: text, createdAt: new Date() },
        });
        await db.directChatPreference.updateMany({
          where: { userId: id, peerId, archived: true }, data: { archived: false },
        });
        return true;
      });
      if (created) for (const [user, other] of [[id, peerId], [peerId, id]]) {
        emitToUser(user, 'messenger:requests', { peerId: other, outgoing: user === id });
      }
      return true;
    },
    respondToDirectMessageRequest: async (_: unknown, { peerId, accept }: { peerId: string; accept: boolean }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, peerId);
        const where = { senderId_recipientId: { senderId: peerId, recipientId: id } };
        const request = await db.directMessageRequest.findUnique({ where, select: { note: true, status: true } });
        if (!request) throw new Error('This message request is unavailable.');
        if (request.status === (accept ? 'ACCEPTED' : 'DECLINED')) return;
        if (request.status !== 'PENDING' || (accept && !await db.user.count({ where: { id: peerId, ...unblockedMessengerWhere(id) } }))) {
          throw new Error('This message request is unavailable.');
        }
        await db.directMessageRequest.update({ where, data: { status: accept ? 'ACCEPTED' : 'DECLINED' } });
        if (accept) {
          const promoted = await db.$executeRaw`
            INSERT INTO "PostShareMessage" ("id", "senderId", "recipientId", "requestId", "note", "createdAt", "isPostShare")
            SELECT 'request-message:' || lpad("id"::text, 10, '0'), "senderId", "recipientId",
              'message-request:' || "requestKey", "note", "createdAt", false
            FROM "DirectMessageRequestMessage" WHERE "senderId" = ${peerId} AND "recipientId" = ${id}
          `;
          if (!promoted) await db.postShareMessage.create({
            data: { senderId: peerId, recipientId: id, requestId: 'message-request:' + id, note: request.note, isPostShare: false },
          });
          await restoreArchivedChats(db, peerId, [id]);
        }
      });
      for (const [userId, other] of [[id, peerId], [peerId, id]]) {
        emitToUser(userId, 'messenger:requests', { peerId: other });
        emitToUser(userId, 'messenger:changed', { peerId: other, kind: 'update' });
      }
      return true;
    },
  },
};

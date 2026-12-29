import { Prisma } from '../../generated/prisma/client.js';
import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireViewerAccount } from '../../graphql/viewer-account.js';
import { emitToUser, invalidateMessengerTyping, isUserOnline, publishMessengerPresence } from '../../realtime/socket.js';
import { recordMessengerTiming } from '../../realtime/messenger-metrics.js';
import { endCallsBetween } from './audio-call.service.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { lockRelationshipUsers, unblockedUser } from '../../shared/privacy/user-block.js';
import { shareFriendWhere } from '../posts/post-sharing.js';
import { canReceiveRequestWhere, messengerConversationWhere, messengerSendWhere, restoreArchivedChats, unblockedMessengerWhere, visibleMessages, withUnrestrictedPresence } from './messenger-contact.js';

export const messengerTypeDefs = /* GraphQL */ `
  type MessengerPreferences {
    activeStatus: Boolean!, typingSound: Boolean!, messageSound: Boolean!, doNotDisturbUntil: String, allowRequests: Boolean!
  }
  type MessengerPerson { id: ID!, name: String!, image: String }
  type MessengerPresence { online: Boolean!, lastActiveAt: String }
  type DirectMessageReply { id: ID!, senderId: ID!, text: String!, removed: Boolean! }
  type DirectReaction { userId: ID!, emoji: String! }
  type DirectMedia { provider: String!, id: ID!, url: String, title: String }
  type DirectMessage {
    id: ID!, requestId: ID!, senderId: ID!, recipientId: ID!, text: String!
    createdAt: String!, deliveredAt: String, readAt: String, editedAt: String
    removed: Boolean!, isPostShare: Boolean!, postId: ID, hasPhoto: Boolean!
    media: DirectMedia, replyTo: DirectMessageReply, reactions: [DirectReaction!]!
  }
  type DirectConversation {
    peer: MessengerPerson!, latest: DirectMessage!, unreadCount: Int!
    muted: Boolean!, blockedByViewer: Boolean!, presence: MessengerPresence!
    outgoingRequest: Boolean!, readThroughId: ID
  }
  type DirectInbox { nodes: [DirectConversation!]!, nextOffset: Int, unreadTotal: Int! }
  type DirectHistory {
    peer: MessengerPerson!, nodes: [DirectMessage!]!, before: ID
    presence: MessengerPresence!, muted: Boolean!, canSend: Boolean!, blockedByViewer: Boolean!
    archived: Boolean!, restricted: Boolean!, canRequest: Boolean!, pendingRequest: Boolean!, incomingRequest: Boolean!
  }
  enum DirectInboxFolder { INBOX ARCHIVED }
  input DirectMediaInput { provider: String!, id: ID!, url: String, title: String }
  input DirectMessageInput {
    peerId: ID!, requestId: ID!, text: String, replyToId: ID, photo: String, media: DirectMediaInput
  }
  input MessengerPreferencesInput {
    activeStatus: Boolean, typingSound: Boolean, messageSound: Boolean, allowRequests: Boolean, pauseMinutes: Int
  }
  extend type Query {
    messengerPreferences: MessengerPreferences!
    directInbox(offset: Int, search: String, folder: DirectInboxFolder): DirectInbox!
    directHistory(peerId: ID!, before: ID, search: String): DirectHistory!
    directPhoto(messageId: ID!): String
  }
  extend type Mutation {
    sendDirectMessage(input: DirectMessageInput!): DirectMessage!
    acknowledgeDirectMessages(peerId: ID!, through: ID!, read: Boolean!): Boolean!
    editDirectMessage(id: ID!, text: String!): DirectMessage!
    unsendDirectMessage(id: ID!): DirectMessage!
    reactToDirectMessage(id: ID!, emoji: String): DirectMessage!
    updateMessengerPreferences(input: MessengerPreferencesInput!): MessengerPreferences!
    updateDirectChatPreference(peerId: ID!, muted: Boolean, unread: Boolean, archived: Boolean, restricted: Boolean): Boolean!
    setDirectMessageBlock(peerId: ID!, blocked: Boolean!): Boolean!
    deleteDirectChat(peerId: ID!): Boolean!
  }
`;

const personFields = { id: true, name: true, image: true } as const;
const messageColumns = {
  id: true, requestId: true, senderId: true, recipientId: true, note: true,
  postId: true, isPostShare: true, createdAt: true, deliveredAt: true,
  readAt: true, editedAt: true, removedAt: true, photoType: true, media: true,
  hiddenFromSender: true, hiddenFromRecipient: true,
} as const;
const replyFields = { id: true, senderId: true, note: true, removedAt: true, hiddenFromSender: true, hiddenFromRecipient: true } as const;
const messageFields = {
  ...messageColumns,
  reactions: { select: { userId: true, emoji: true } },
  replyTo: { select: replyFields },
} satisfies Prisma.PostShareMessageSelect;

type DirectMediaInput = { provider: string; id: string; url?: string | null; title?: string | null };

function directMediaAttachment(media: DirectMediaInput) {
  const { provider, id } = media;
  if (!['GIPHY', 'KLIPY'].includes(provider) || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new Error('Choose a GIF or sticker from the picker.');
  }
  if (provider !== 'KLIPY' || !media.url) return { provider, id };
  const url = media.url.length <= 2000 && URL.canParse(media.url) ? new URL(media.url) : null;
  if (!url || url.origin !== 'https://static.klipy.com' || url.username || url.password ||
      !url.pathname.startsWith('/ii/') || !/\.(?:webp|gif|png)$/i.test(url.pathname)) {
    throw new Error('Choose a sticker from the picker.');
  }
  return { provider, id, url: url.origin + url.pathname, title: media.title?.trim().slice(0, 160) || 'Sticker' };
}

type Row = Prisma.PostShareMessageGetPayload<{ select: typeof messageFields }>;
type Db = Prisma.TransactionClient;

const preferencesDefaults = { activeStatus: true, typingSound: false, messageSound: true, allowRequests: true };
const prefsSelect = { activeStatus: true, typingSound: true, messageSound: true, allowRequests: true, doNotDisturbUntil: true } as const;
function serializePreferences(prefs: typeof preferencesDefaults & { doNotDisturbUntil?: Date | null }) {
  return { ...prefs, doNotDisturbUntil: prefs.doNotDisturbUntil?.toISOString() ?? null };
}
const order = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.PostShareMessageOrderByWithRelationInput[];

function position(row: { id: string; createdAt: Date }, direction: 'older' | 'through'): Prisma.PostShareMessageWhereInput {
  return { OR: [
    { createdAt: { lt: row.createdAt } },
    { createdAt: row.createdAt, id: direction === 'older' ? { lt: row.id } : { lte: row.id } },
  ] };
}

function hiddenFor(row: Pick<Row, 'senderId' | 'hiddenFromSender' | 'hiddenFromRecipient'>, viewer: string) {
  return row.senderId === viewer ? row.hiddenFromSender : row.hiddenFromRecipient;
}

function serialize(row: Row, viewer: string) {
  const { id, requestId, senderId, recipientId, isPostShare, postId, media, reactions, replyTo } = row;
  const unavailableQuote = replyTo && (replyTo.removedAt || hiddenFor(replyTo, viewer));
  return {
    id, requestId, senderId, recipientId, isPostShare, postId, media, reactions,
    text: row.removedAt ? '' : row.note,
    createdAt: row.createdAt.toISOString(),
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    readAt: row.readAt?.toISOString() ?? null,
    editedAt: row.editedAt?.toISOString() ?? null,
    removed: Boolean(row.removedAt),
    hasPhoto: Boolean(row.photoType && !row.removedAt),
    replyTo: replyTo && {
      id: replyTo.id, senderId: replyTo.senderId, text: unavailableQuote ? '' : replyTo.note.slice(0, 140),
      removed: Boolean(unavailableQuote),
    },
  };
}

type MessageContact = { id: string; name: string; image?: string | null };

export function notifyDirectChange(
  senderId: string, recipientId: string, kind: 'new' | 'update', muted = false,
  delivery?: { row?: Row; sender: MessageContact; recipient?: MessageContact },
) {
  const row = delivery?.row;
  emitToUser(senderId, 'messenger:changed', {
    peerId: recipientId, kind: row ? 'sent' : 'update', peer: delivery?.recipient, message: row && serialize(row, senderId),
  });
  emitToUser(recipientId, 'messenger:changed', {
    peerId: senderId, kind, muted, peer: delivery?.sender, message: row && serialize(row, recipientId),
  });
}

async function requirePeer(db: Db, viewer: string, peer: string, friendsOnly = false) {
  if (!peer || peer === viewer) throw new Error('Choose another person.');
  const person = await db.user.findFirst({
    where: { id: peer, ...(friendsOnly ? shareFriendWhere(viewer) : { ...visibleAccount, ...unblockedUser(viewer) }) },
    select: { ...personFields, messengerPreference: { select: { activeStatus: true, lastActiveAt: true } } },
  });
  if (!person) throw new Error('This conversation is unavailable.');
  return person;
}

function presence(peer: Awaited<ReturnType<typeof requirePeer>>, canSee: boolean) {
  const visible = canSee && peer.messengerPreference?.activeStatus !== false;
  const online = visible && isUserOnline(peer.id);
  return { online, lastActiveAt: visible && !online ? peer.messengerPreference?.lastActiveAt?.toISOString() : null };
}

function photoAttachment(input?: string) {
  if (!input) return {};
  if (input.length > 2_800_000) throw new Error('Choose a photo under 2 MB.');
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input);
  if (!match) throw new Error('Choose a JPEG, PNG, or WebP photo.');
  const photo = Buffer.from(match[2], 'base64');
  const valid = {
    jpeg: photo[0] === 255 && photo[1] === 216 && photo[2] === 255,
    png: photo.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    webp: photo.toString('ascii', 0, 4) === 'RIFF' && photo.toString('ascii', 8, 12) === 'WEBP',
  };
  if (!valid[match[1]] || photo.length > 2_097_152) throw new Error('Choose a valid photo under 2 MB.');
  return { photo, photoType: `image/${match[1]}` };
}

const peerFor = (row: { senderId: string; recipientId: string }, viewer: string) => row.senderId === viewer ? row.recipientId : row.senderId;

async function changeMessage(
  context: GraphQLContext, id: string,
  change: (db: Db, row: Row, viewer: string) => Promise<unknown>,
) {
  const { id: viewer } = requireViewerAccount(context);
  const result = await context.prisma.$transaction(async (db) => {
    const participant = await db.postShareMessage.findFirst({
      where: { id, ...visibleMessages(viewer) },
      select: { senderId: true, recipientId: true },
    });
    if (!participant) throw new Error('Message unavailable.');
    const peer = peerFor(participant, viewer);
    await lockRelationshipUsers(db, viewer, peer);
    await requirePeer(db, viewer, peer);
    const row = await db.postShareMessage.findFirst({ where: { id, ...visibleMessages(viewer, peer) }, select: messageFields });
    if (!row) throw new Error('Message unavailable.');
    await change(db, row, viewer);
    return db.postShareMessage.findUniqueOrThrow({ where: { id }, select: messageFields });
  });
  notifyDirectChange(result.senderId, result.recipientId, 'update');
  return serialize(result, viewer);
}

export const messengerResolvers = {
  Query: {
    messengerPreferences: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      return serializePreferences(await context.prisma.messengerPreference.findUnique({ where: { userId: id }, select: prefsSelect }) ?? preferencesDefaults);
    },
    directInbox: async (_: unknown, { offset, search, folder }: { offset?: number; search?: string; folder?: 'INBOX' | 'ARCHIVED' }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const start = Math.min(10_000, Math.max(0, offset ?? 0));
      const term = search?.trim().slice(0, 100) ?? '';
      const rows = await context.prisma.$queryRaw<{
        peer: string; readThroughId: string | null; requestNote: string | null; requestCreatedAt: Date | null;
        unread: number; unreadTotal: number;
      }[]>`
        WITH participants AS (
          SELECT "recipientId" AS peer, id, "createdAt", false AS unread
          FROM "PostShareMessage" WHERE "senderId" = ${id} AND NOT "hiddenFromSender"
          UNION ALL
          SELECT "senderId" AS peer, id, "createdAt", ("readAt" IS NULL AND "removedAt" IS NULL) AS unread
          FROM "PostShareMessage" WHERE "recipientId" = ${id} AND NOT "hiddenFromRecipient"
        ), latest_messages AS (
          SELECT DISTINCT ON (p.peer) p.peer, p.id, p."createdAt",
            (COUNT(*) FILTER (WHERE p.unread) OVER (PARTITION BY p.peer))::int AS unread
          FROM participants p JOIN "User" u ON u.id = p.peer
          WHERE u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND NOT u."isBanned"
          AND NOT EXISTS (SELECT 1 FROM "user_blocks" b WHERE (b."blockerId" = ${id} AND b."blockedId" = p.peer)
            OR (b."blockerId" = p.peer AND b."blockedId" = ${id}))
          ORDER BY p.peer, p."createdAt" DESC, p.id DESC
        ), outgoing_requests AS (
          SELECT r."recipientId" AS peer, COALESCE(m.note, r.note) AS note,
            COALESCE(m."createdAt", r."createdAt") AS "createdAt"
          FROM "DirectMessageRequest" r
          JOIN "User" u ON u.id = r."recipientId"
          LEFT JOIN LATERAL (
            SELECT note, "createdAt" FROM "DirectMessageRequestMessage"
            WHERE "senderId" = r."senderId" AND "recipientId" = r."recipientId"
            ORDER BY id DESC LIMIT 1
          ) m ON true
          WHERE r."senderId" = ${id} AND r.status = 'PENDING'
            AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL AND NOT u."isBanned"
            AND NOT EXISTS (SELECT 1 FROM "user_blocks" b WHERE (b."blockerId" = ${id} AND b."blockedId" = r."recipientId")
              OR (b."blockerId" = r."recipientId" AND b."blockedId" = ${id}))
            AND NOT EXISTS (SELECT 1 FROM "DirectChatPreference" b WHERE b."blocksMessages"
              AND ((b."userId" = ${id} AND b."peerId" = r."recipientId")
                OR (b."userId" = r."recipientId" AND b."peerId" = ${id})))
        ), latest AS (
          SELECT COALESCE(m.peer, r.peer) AS peer, m.id AS "readThroughId",
            r.note AS "requestNote", r."createdAt" AS "requestCreatedAt",
            GREATEST(m."createdAt", r."createdAt") AS "createdAt", COALESCE(m.unread, 0) AS unread
          FROM latest_messages m FULL JOIN outgoing_requests r ON r.peer = m.peer
        )
        SELECT l.peer, l."readThroughId", l."requestNote", l."requestCreatedAt",
          GREATEST(l.unread, COALESCE(preference.unread::int, 0)) AS unread,
          (SUM(GREATEST(l.unread, COALESCE(preference.unread::int, 0))) OVER ())::int AS "unreadTotal"
        FROM latest l
        LEFT JOIN "DirectChatPreference" preference ON preference."userId" = ${id} AND preference."peerId" = l.peer
        ${term ? Prisma.sql`JOIN "User" contact ON contact.id = l.peer
          LEFT JOIN "PostShareMessage" message ON message.id = l."readThroughId"` : Prisma.empty}
        WHERE COALESCE(preference.restricted, false) = false AND COALESCE(preference.archived, false) = ${folder === 'ARCHIVED'}
        ${term ? Prisma.sql`AND (strpos(lower(contact.name), lower(${term})) > 0
            OR strpos(lower(COALESCE(l."requestNote", message.note)), lower(${term})) > 0)` : Prisma.empty}
        ORDER BY l."createdAt" DESC, l."readThroughId" DESC NULLS LAST, l.peer DESC LIMIT 41 OFFSET ${start}
      `;
      const page = rows.slice(0, 40);
      if (!page.length) return { nodes: [], nextOffset: null, unreadTotal: 0 };
      const peers = page.map(({ peer }) => peer);
      const messageIds = page.flatMap(({ readThroughId, requestCreatedAt }) => readThroughId && !requestCreatedAt ? [readThroughId] : []);
      const [messages, people, settings, viewerPrefs, friends] = await Promise.all([
        messageIds.length ? context.prisma.postShareMessage.findMany({ where: { id: { in: messageIds }, ...visibleMessages(id) }, select: messageFields }) : [],
        context.prisma.user.findMany({
          where: { id: { in: peers }, ...visibleAccount, ...unblockedUser(id) },
          select: { ...personFields, messengerPreference: { select: { activeStatus: true, lastActiveAt: true } } },
        }),
        context.prisma.directChatPreference.findMany({ where: { userId: id, peerId: { in: peers } }, select: { peerId: true, muted: true, blocksMessages: true } }),
        context.prisma.messengerPreference.findUnique({ where: { userId: id }, select: { activeStatus: true } }),
        context.prisma.user.findMany({ where: { id: { in: peers }, ...withUnrestrictedPresence(id, messengerConversationWhere(id)) }, select: { id: true } }),
      ]);
      const nodes = page.flatMap((row) => {
        const person = people.find(({ id }) => id === row.peer);
        const preference = settings.find(({ peerId }) => peerId === row.peer);
        const message = messages.find(({ id }) => id === row.readThroughId);
        const outgoingRequest = Boolean(row.requestCreatedAt);
        const latest = row.requestCreatedAt ? {
          id: 'pending-request:' + row.peer, requestId: 'pending-request:' + row.peer,
          senderId: id, recipientId: row.peer, text: row.requestNote ?? '', createdAt: row.requestCreatedAt.toISOString(),
          removed: false, isPostShare: false, hasPhoto: false, reactions: [],
        } : message && serialize(message, id);
        return person && latest ? [{
          peer: person, latest, outgoingRequest, readThroughId: row.readThroughId,
          muted: preference?.muted ?? false, blockedByViewer: preference?.blocksMessages ?? false,
          unreadCount: row.unread,
          presence: presence(person, viewerPrefs?.activeStatus !== false && friends.some(({ id }) => id === row.peer)),
        }] : [];
      });
      return { nodes, nextOffset: rows.length > page.length ? start + page.length : null, unreadTotal: rows[0].unreadTotal };
    },
    directHistory: async (_: unknown, args: { peerId: string; before?: string; search?: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const db = context.prisma;
      const peer = await requirePeer(db, id, args.peerId);
      const pair = visibleMessages(id, peer.id);
      const cursor = args.before ? await db.postShareMessage.findFirst({ where: { id: args.before, ...pair }, select: { id: true, createdAt: true } }) : null;
      if (args.before && !cursor) throw new Error('Message history changed. Reopen this chat.');
      const search = args.search?.trim().slice(0, 100);
      const other = unblockedMessengerWhere(id);
      const [rows, prefs, own, contacts, requests] = await Promise.all([
        db.postShareMessage.findMany({
          where: { AND: [pair, ...(cursor ? [position(cursor, 'older')] : []), ...(search ? [{ note: { contains: search, mode: 'insensitive' as const }, removedAt: null }] : [])] },
          select: messageFields, orderBy: order, take: 41,
        }),
        db.directChatPreference.findUnique({
          where: { userId_peerId: { userId: id, peerId: peer.id } },
          select: { muted: true, blocksMessages: true, archived: true, restricted: true },
        }),
        db.messengerPreference.findUnique({ where: { userId: id }, select: { activeStatus: true } }),
        db.user.findFirst({
          where: { id: peer.id, ...messengerConversationWhere(id) },
          select: { chatPreferences: { where: { peerId: id, restricted: true }, select: { restricted: true } } },
        }),
        cursor ? [] : db.directMessageRequest.findMany({
          where: { OR: [
            { senderId: id, recipientId: peer.id, recipient: other },
            { senderId: peer.id, recipientId: id, sender: other },
          ] },
          select: { senderId: true, status: true },
        }),
      ]);
      const canSend = Boolean(contacts && !prefs?.restricted);
      const outgoing = requests.find(({ senderId }) => senderId === id);
      const incomingRequest = requests.some(({ senderId, status }) => senderId === peer.id && status === 'PENDING');
      const pendingRequest = !contacts && !prefs?.restricted && outgoing?.status === 'PENDING';
      const canRequest = !cursor && !contacts && !prefs?.restricted && !prefs?.blocksMessages && !incomingRequest &&
        outgoing?.status !== 'DECLINED' && Boolean(await db.user.count({ where: { id: peer.id, ...canReceiveRequestWhere(id) } }));
      return {
        peer, nodes: rows.slice(0, 40).map((row) => serialize(row, id)), before: rows.length > 40 ? rows[39].id : null,
        muted: prefs?.muted ?? false, canSend, blockedByViewer: prefs?.blocksMessages ?? false,
        archived: prefs?.archived ?? false, restricted: prefs?.restricted ?? false, canRequest, pendingRequest, incomingRequest,
        presence: presence(peer, own?.activeStatus !== false && canSend && !contacts?.chatPreferences.length),
      };
    },
    directPhoto: async (_: unknown, { messageId }: { messageId: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const person = { ...visibleAccount, ...unblockedUser(id) };
      const row = await context.prisma.postShareMessage.findFirst({
        where: { id: messageId, removedAt: null, OR: [
          { senderId: id, recipient: person, hiddenFromSender: false },
          { recipientId: id, sender: person, hiddenFromRecipient: false },
        ] },
        select: { photo: true, photoType: true },
      });
      return row?.photo && row.photoType ? `data:${row.photoType};base64,${Buffer.from(row.photo).toString('base64')}` : null;
    },
  },
  Mutation: {
    sendDirectMessage: async (_: unknown, { input }: { input: {
      peerId: string; requestId: string; text?: string; replyToId?: string; photo?: string; media?: DirectMediaInput;
    } }, context: GraphQLContext) => {
      const { id, name, image } = requireViewerAccount(context);
      const text = input.text?.trim() ?? '';
      if ((!text && !input.photo && !input.media) || text.length > 4000 || !/^[\w-]{1,80}$/.test(input.requestId)) throw new Error('Enter a valid message.');
      if (input.media && input.photo) throw new Error('Choose one attachment for your message.');
      const media = input.media ? directMediaAttachment(input.media) : undefined;
      const attachment = photoAttachment(input.photo);
      const saveStartedAt = performance.now();
      const result = await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, input.peerId);
        const peer = input.peerId !== id && await db.user.findFirst({
          where: { id: input.peerId, ...messengerSendWhere(id, messengerConversationWhere(id)) },
          select: { ...personFields, chatPreferences: { where: { peerId: id }, select: { muted: true, restricted: true } } },
        });
        if (!peer) throw new Error('This conversation is unavailable.');
        const key = { senderId: id, recipientId: peer.id, requestId: input.requestId };
        const byRequest = { senderId_recipientId_requestId: key };
        const replyTo = input.replyToId ? await db.postShareMessage.findFirst({
          where: { ...visibleMessages(id, peer.id), id: input.replyToId, removedAt: null },
          select: replyFields,
        }) : null;
        if (input.replyToId && !replyTo) {
          // A retry may target a reply that has since been unsent.
          const existing = await db.postShareMessage.findUnique({ where: byRequest, select: messageFields });
          if (existing && !hiddenFor(existing, id)) return { row: existing, peer, created: false };
          throw new Error('The message you are replying to is unavailable.');
        }
        const [created] = await db.postShareMessage.createManyAndReturn({
          data: { ...key, note: text, isPostShare: false, replyToId: replyTo?.id, ...attachment, ...(media ? { media } : {}) },
          select: messageColumns,
          skipDuplicates: true,
        });
        if (created) {
          await restoreArchivedChats(db, id, [peer.id]);
          return { row: { ...created, reactions: [], replyTo }, peer, created: true };
        }
        const existing = await db.postShareMessage.findUniqueOrThrow({ where: byRequest, select: messageFields });
        if (hiddenFor(existing, id)) throw new Error('This message is no longer in your chat.');
        return { row: existing, peer, created: false };
      }).finally(() => recordMessengerTiming('messageSave', performance.now() - saveStartedAt));
      const message = serialize(result.row, id);
      if (result.created) {
        const dispatchStartedAt = performance.now();
        const { id: peerId, name: peerName, image: peerImage, chatPreferences } = result.peer;
        notifyDirectChange(id, peerId, 'new', Boolean(chatPreferences[0]?.muted || chatPreferences[0]?.restricted), {
          row: result.row, sender: { id, name, image }, recipient: { id: peerId, name: peerName, image: peerImage },
        });
        recordMessengerTiming('socketDispatch', performance.now() - dispatchStartedAt);
      }
      return message;
    },
    acknowledgeDirectMessages: async (_: unknown, args: { peerId: string; through: string; read: boolean }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const result = await context.prisma.$transaction(async (db) => {
        await requirePeer(db, id, args.peerId);
        if (await db.directChatPreference.count({ where: { userId: id, peerId: args.peerId, restricted: true } })) return null;
        const pair = visibleMessages(id, args.peerId);
        const boundary = await db.postShareMessage.findFirst({
          where: { id: args.through, ...pair },
          select: { id: true, createdAt: true, senderId: true, deliveredAt: true },
        });
        if (!boundary) return null;
        const where = { senderId: args.peerId, recipientId: id, hiddenFromRecipient: false, ...position(boundary, 'through') };
        const now = new Date();
        const delivered = await db.postShareMessage.updateMany({ where: { ...where, deliveredAt: null }, data: { deliveredAt: now } });
        const read = args.read
          ? await db.postShareMessage.updateMany({ where: { ...where, readAt: null }, data: { readAt: now } })
          : { count: 0 };
        const cleared = args.read
          ? await db.directChatPreference.updateMany({ where: { userId: id, peerId: args.peerId, unread: true }, data: { unread: false } })
          : { count: 0 };

        const receipt = delivered.count || read.count ? {
          throughId: boundary.id, throughAt: boundary.createdAt.toISOString(),
          acknowledgedAt: now.toISOString(), read: read.count > 0,
        } : null;
        // Sample the newest message covered by this acknowledgement.
        const deliveryMs = delivered.count && boundary.senderId === args.peerId && !boundary.deliveredAt
          ? Math.max(0, now.getTime() - boundary.createdAt.getTime()) : undefined;
        return { receipt, deliveryMs, refreshInbox: read.count + cleared.count > 0 };
      });
      if (result?.deliveryMs !== undefined) recordMessengerTiming('deliveryReceipt', result.deliveryMs);
      if (result?.receipt) {
        emitToUser(args.peerId, 'messenger:changed', { peerId: id, kind: 'receipt', receipt: result.receipt });
      }
      if (result?.refreshInbox) emitToUser(id, 'messenger:changed', { peerId: args.peerId, kind: 'inbox' });
      return true;
    },
    editDirectMessage: (_: unknown, { id, text }: { id: string; text: string }, context: GraphQLContext) =>
      changeMessage(context, id, async (db, row, viewer) => {
        const note = text.trim();
        if (row.senderId !== viewer || row.removedAt || !note || note.length > 4000) throw new Error('This message cannot be edited.');
        await db.postShareMessage.update({ where: { id }, data: { note, editedAt: new Date() }, select: { id: true } });
      }),
    unsendDirectMessage: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      changeMessage(context, id, async (db, row, viewer) => {
        if (row.senderId !== viewer) throw new Error('Only the sender can unsend this message.');
        await db.postShareMessage.update({ where: { id }, data: {
          note: '', postId: null, photo: null, photoType: null, media: Prisma.DbNull, replyToId: null,
          removedAt: row.removedAt ?? new Date(), reactions: { deleteMany: {} },
        }, select: { id: true } });
      }),
    reactToDirectMessage: (_: unknown, { id, emoji }: { id: string; emoji?: string }, context: GraphQLContext) =>
      changeMessage(context, id, async (db, row, viewer) => {
        if (row.removedAt || (emoji && !['👍', '❤️', '😂', '😮', '😢', '😡'].includes(emoji))) throw new Error('Choose an available reaction.');
        if (emoji) {
          await db.directMessageReaction.upsert({
            where: { messageId_userId: { messageId: id, userId: viewer } },
            create: { messageId: id, userId: viewer, emoji }, update: { emoji },
          });
        } else await db.directMessageReaction.deleteMany({ where: { messageId: id, userId: viewer } });
      }),
    updateMessengerPreferences: async (_: unknown, args: { input: Partial<typeof preferencesDefaults> & { pauseMinutes?: number | null } }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const { pauseMinutes, ...input } = args.input;
      if (pauseMinutes != null && ![0, 15, 60, 480].includes(pauseMinutes)) throw new Error('Choose an available mute duration.');
      const update = {
        ...Object.fromEntries(Object.entries(input).filter(([, value]) => typeof value === 'boolean')),
        ...(pauseMinutes != null && { doNotDisturbUntil: pauseMinutes ? new Date(Date.now() + pauseMinutes * 60_000) : null }),
      };
      const prefs = await context.prisma.messengerPreference.upsert({
        where: { userId: id }, create: { userId: id, ...update }, update, select: prefsSelect,
      });
      const serialized = serializePreferences(prefs);
      emitToUser(id, 'messenger:preferences', serialized);
      if (typeof input.activeStatus === 'boolean') await publishMessengerPresence(id).catch(() => {});
      return serialized;
    },
    deleteDirectChat: async (_: unknown, { peerId }: { peerId: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, peerId);
        await requirePeer(db, id, peerId);
        await db.postShareMessage.updateMany({
          where: { senderId: id, recipientId: peerId, hiddenFromSender: false }, data: { hiddenFromSender: true },
        });
        await db.postShareMessage.updateMany({
          where: { senderId: peerId, recipientId: id, hiddenFromRecipient: false }, data: { hiddenFromRecipient: true },
        });
        await db.audioCall.updateMany({
          where: { callerId: id, recipientId: peerId, status: 'ENDED', hiddenFromCaller: false },
          data: { hiddenFromCaller: true },
        });
        await db.audioCall.updateMany({
          where: { callerId: peerId, recipientId: id, status: 'ENDED', hiddenFromRecipient: false },
          data: { hiddenFromRecipient: true },
        });
        await db.directChatPreference.updateMany({
          where: { userId: id, peerId, OR: [{ unread: true }, { archived: true }] }, data: { unread: false, archived: false },
        });
      });
      emitToUser(id, 'messenger:changed', { peerId, kind: 'deleted-chat' });
      return true;
    },
    setDirectMessageBlock: async (_: unknown, { peerId, blocked }: { peerId: string; blocked: boolean }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, peerId);
        await requirePeer(db, id, peerId);
        const where = { userId_peerId: { userId: id, peerId } };
        if (blocked) {
          await db.directChatPreference.upsert({
            where, create: { userId: id, peerId, blocksMessages: true }, update: { blocksMessages: true },
          });
        } else {
          await db.directChatPreference.updateMany({ where: { userId: id, peerId, blocksMessages: true }, data: { blocksMessages: false } });
        }
      });
      if (blocked) await endCallsBetween(id, peerId).catch(() => {});
      invalidateMessengerTyping(id, peerId);
      for (const [userId, otherId] of [[id, peerId], [peerId, id]]) {
        emitToUser(userId, 'messenger:changed', { peerId: otherId, kind: 'update' });
        emitToUser(userId, 'messenger:requests', { peerId: otherId });
      }
      return true;
    },
    updateDirectChatPreference: async (_: unknown, { peerId, ...patch }: { peerId: string; muted?: boolean; unread?: boolean; archived?: boolean; restricted?: boolean }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const update = Object.fromEntries(Object.entries(patch).filter(([, value]) => typeof value === 'boolean'));
      await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, id, peerId);
        await requirePeer(db, id, peerId);
        await db.directChatPreference.upsert({
          where: { userId_peerId: { userId: id, peerId } }, create: { userId: id, peerId, ...update }, update,
        });
      });
      emitToUser(id, 'messenger:changed', { peerId, kind: 'chat-preference' });
      if (typeof patch.restricted === 'boolean') {
        invalidateMessengerTyping(id, peerId);
        if (patch.restricted) await endCallsBetween(id, peerId).catch(() => {});
        if (patch.restricted) for (const [viewer, peer] of [[id, peerId], [peerId, id]]) {
          emitToUser(viewer, 'messenger:presence', { peerId: peer, online: false, lastActiveAt: null });
        }
        else await Promise.allSettled([publishMessengerPresence(id), publishMessengerPresence(peerId)]);
      }
      return true;
    },
  },
};

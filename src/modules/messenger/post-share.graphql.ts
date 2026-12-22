import { notifyDirectChange } from './direct-message.graphql.js';
import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireViewerAccount } from '../../graphql/viewer-account.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { lockRelationshipUsers, unblockedUser } from '../../shared/privacy/user-block.js';
import { requireShareablePost, shareFriendWhere } from '../posts/post-sharing.js';
import { messengerContactWhere, messengerSendWhere, restoreArchivedChats } from './messenger-contact.js';

export const postShareTypeDefs = /* GraphQL */ `
  type PostShareFriend {
    id: ID!
    name: String!
    image: String
    username: String
  }

  type PostShareFriendPage {
    nodes: [PostShareFriend!]!
    endCursor: ID
  }

  type PostShareMessage {
    id: ID!
    sender: PostShareFriend!
    recipient: PostShareFriend!
    postId: ID
    note: String!
    createdAt: String!
    readAt: String
  }

  extend type Query {
    postShareFriends(first: Int, after: ID, search: String, messengerOnly: Boolean): PostShareFriendPage!
    myPostShareMessages: [PostShareMessage!]!
  }

  extend type Mutation {
    sendPostShareMessages(postId: ID!, recipientIds: [ID!]!, note: String, requestId: ID!): Boolean!
    markPostShareMessagesRead(senderId: ID!): Boolean!
  }
`;

const personFields = { id: true, name: true, image: true } as const;

export const postShareResolvers = {
  Query: {
    postShareFriends: async (
      _: unknown,
      { first, after, search, messengerOnly }: { first?: number; after?: string; search?: string; messengerOnly?: boolean },
      context: GraphQLContext,
    ) => {
      const { id } = requireViewerAccount(context);
      const limit = Math.min(40, Math.max(1, first ?? 30));
      const keyword = search?.trim().slice(0, 100);
      const friends = await context.prisma.user.findMany({
        where: {
          ...(messengerOnly ? messengerSendWhere(id, messengerContactWhere(id)) : shareFriendWhere(id)),
          ...(after ? { id: { gt: after } } : {}),
          ...(keyword ? {
            AND: [{ OR: [
              { name: { contains: keyword, mode: 'insensitive' } },
              { profile: { username: { contains: keyword, mode: 'insensitive' } } },
            ] }],
          } : {}),
        },
        select: { ...personFields, profile: { select: { username: true } } },
        orderBy: { id: 'asc' },
        take: limit + 1,
      });
      const nodes = friends.slice(0, limit).map(({ profile, ...friend }) => ({ ...friend, username: profile?.username }));
      return { nodes, endCursor: friends.length > limit ? nodes[limit - 1].id : null };
    },

    myPostShareMessages: async (_: unknown, _args: unknown, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      const otherPerson = { ...visibleAccount, ...unblockedUser(id) };
      const messages = await context.prisma.postShareMessage.findMany({
        where: { isPostShare: true, removedAt: null, OR: [
          { senderId: id, recipient: otherPerson, hiddenFromSender: false },
          { recipientId: id, sender: otherPerson, hiddenFromRecipient: false },
        ] },
        select: {
          id: true, note: true, postId: true, createdAt: true, readAt: true,
          sender: { select: personFields }, recipient: { select: personFields },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 150,
      });
      return messages.map(({ createdAt, readAt, ...message }) => ({
        ...message, createdAt: createdAt.toISOString(), readAt: readAt?.toISOString(),
      }));
    },
  },
  Mutation: {
    sendPostShareMessages: async (
      _: unknown,
      args: { postId: string; recipientIds: string[]; note?: string | null; requestId: string },
      context: GraphQLContext,
    ) => {
      const { id: senderId, name, image } = requireViewerAccount(context);
      const { postId, requestId } = args;
      const recipientIds = [...new Set(args.recipientIds)];
      const note = args.note?.trim() ?? '';
      if (!recipientIds.length || recipientIds.length > 25 || recipientIds.includes(senderId)) {
        throw new Error('Choose between 1 and 25 friends.');
      }
      if (note.length > 1000 || !/^[\w-]{1,80}$/.test(requestId)) {
        throw new Error('Could not send this share request.');
      }

      const created = await context.prisma.$transaction(async (db) => {
        await lockRelationshipUsers(db, senderId, ...recipientIds);
        await requireShareablePost(db, senderId, postId);
        const count = await db.user.count({
          where: { id: { in: recipientIds }, ...messengerSendWhere(senderId, messengerContactWhere(senderId)) },
        });
        if (count !== recipientIds.length) throw new Error('One or more selected friends are no longer available.');
        const messages = await db.postShareMessage.createManyAndReturn({
          select: { recipientId: true },
          data: recipientIds.map((recipientId) => ({ senderId, recipientId, postId, requestId, note })),
          skipDuplicates: true,
        });
        if (messages.length === 0) return [];
        await restoreArchivedChats(db, senderId, messages.map(({ recipientId }) => recipientId));
        const preferences = await db.directChatPreference.findMany({
          where: { peerId: senderId, userId: { in: messages.map(({ recipientId }) => recipientId) }, OR: [{ muted: true }, { restricted: true }] },
          select: { userId: true },
        });
        const muted = new Set(preferences.map(({ userId }) => userId));
        return messages.map(({ recipientId }) => ({ recipientId, muted: muted.has(recipientId) }));
      });
      for (const message of created) notifyDirectChange(senderId, message.recipientId, 'new', message.muted, { sender: { id: senderId, name, image } });
      return true;
    },

    markPostShareMessagesRead: async (_: unknown, { senderId }: { senderId: string }, context: GraphQLContext) => {
      const { id: recipientId } = requireViewerAccount(context);
      await context.prisma.postShareMessage.updateMany({
        where: { senderId, recipientId, isPostShare: true, readAt: null, hiddenFromRecipient: false,
          recipient: { chatPreferences: { none: { peerId: senderId, restricted: true } } } },
        data: { readAt: new Date() },
      });
      return true;
    },
  },
};

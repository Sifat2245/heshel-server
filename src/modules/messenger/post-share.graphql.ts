import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireViewerAccount } from '../../graphql/viewer-account.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { unblockedUser } from '../../shared/privacy/user-block.js';
import { requireShareablePost, shareFriendWhere } from '../posts/post-sharing.js';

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
    postShareFriends(first: Int, after: ID, search: String): PostShareFriendPage!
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
      { first, after, search }: { first?: number; after?: string; search?: string },
      context: GraphQLContext,
    ) => {
      const { id } = requireViewerAccount(context);
      const limit = Math.min(40, Math.max(1, first ?? 30));
      const keyword = search?.trim().slice(0, 100);
      const friends = await context.prisma.user.findMany({
        where: {
          ...shareFriendWhere(id),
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
        where: { OR: [
          { senderId: id, recipient: otherPerson },
          { recipientId: id, sender: otherPerson },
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
      const { id: senderId } = requireViewerAccount(context);
      const { postId, requestId } = args;
      const recipientIds = [...new Set(args.recipientIds)];
      const note = args.note?.trim() ?? '';
      if (!recipientIds.length || recipientIds.length > 25 || recipientIds.includes(senderId)) {
        throw new Error('Choose between 1 and 25 friends.');
      }
      if (note.length > 1000 || !/^[\w-]{1,80}$/.test(requestId)) {
        throw new Error('Could not send this share request.');
      }

      await context.prisma.$transaction(async (db) => {
        await requireShareablePost(db, senderId, postId);
        const count = await db.user.count({
          where: { id: { in: recipientIds }, ...shareFriendWhere(senderId) },
        });
        if (count !== recipientIds.length) throw new Error('One or more selected friends are no longer available.');
        await db.postShareMessage.createMany({
          data: recipientIds.map((recipientId) => ({ senderId, recipientId, postId, requestId, note })),
          skipDuplicates: true,
        });
      });
      return true;
    },

    markPostShareMessagesRead: async (_: unknown, { senderId }: { senderId: string }, context: GraphQLContext) => {
      const { id: recipientId } = requireViewerAccount(context);
      await context.prisma.postShareMessage.updateMany({
        where: { senderId, recipientId, readAt: null },
        data: { readAt: new Date() },
      });
      return true;
    },
  },
};

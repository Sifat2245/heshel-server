import { GraphQLError } from 'graphql';
import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import { emitToUser } from '../../../realtime/socket.js';
import { NotificationService } from '../notification.service.js';

const defaults = {
  friends: true,
  groupInvites: true,
  groupJoins: true,
  reactions: true,
  comments: true,
  mentions: true,
};

type Category = keyof typeof defaults;
const categories = Object.keys(defaults) as Category[];

const fields = {
  friends: true,
  groupInvites: true,
  groupJoins: true,
  reactions: true,
  comments: true,
  mentions: true,
  version: true,
} as const;

function preferenceViewer(context: GraphQLContext, accountId: string) {
  if (!context.currentUser) {
    throw new GraphQLError('Sign in to manage notification preferences.', { extensions: { code: 'UNAUTHENTICATED' } });
  }
  if (accountId !== context.currentUser.id) {
    throw new GraphQLError('The signed-in account has changed.', { extensions: { code: 'FORBIDDEN' } });
  }
  return context.currentUser.id;
}

async function getPreferences(context: GraphQLContext, accountId: string) {
  const userId = preferenceViewer(context, accountId);
  const preferences = await context.prisma.notificationPreference.findUnique({ where: { userId }, select: fields });
  return preferences ?? { ...defaults, version: 0 };
}

export const notificationResolvers = {
  Query: {
    notifications: (_parent: unknown, _args: unknown, context: GraphQLContext) =>
      context.currentUser ? NotificationService.listForUser(context.currentUser.id) : [],
    notificationPreferences: (_parent: unknown, { accountId }: { accountId: string }, context: GraphQLContext) =>
      getPreferences(context, accountId),
  },
  Mutation: {
    updateNotificationPreferences: async (
      _parent: unknown,
      { accountId, input }: { accountId: string; input: Partial<Record<Category, boolean | null>> },
      context: GraphQLContext,
    ) => {
      const userId = preferenceViewer(context, accountId);
      const changes: Partial<Record<Category, boolean>> = {};
      for (const category of categories) {
        const value = input[category];
        if (typeof value === 'boolean') changes[category] = value;
        else if (value === null) {
          throw new GraphQLError('Choose on or off for each notification category.', { extensions: { code: 'BAD_USER_INPUT' } });
        }
      }
      if (!Object.keys(changes).length) return getPreferences(context, accountId);

      const preferences = await context.prisma.notificationPreference.upsert({
        where: { userId },
        create: { userId, ...changes },
        update: { ...changes, version: { increment: 1 } },
        select: fields,
      });
      emitToUser(userId, 'notification:preferences-updated', { userId, preferences });
      return preferences;
    },
  },
};

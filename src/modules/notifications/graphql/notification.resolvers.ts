import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import { NotificationService } from '../notification.service.js';

export const notificationResolvers = {
  Query: {
    notifications: (_parent: unknown, _args: unknown, context: GraphQLContext) =>
      context.currentUser ? NotificationService.listForUser(context.currentUser.id) : [],
  },
};

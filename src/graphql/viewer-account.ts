import { GraphQLError } from 'graphql';
import type { GraphQLContext } from './graphql.types.js';

export function requireViewerAccount(context: GraphQLContext, accountId?: string | null) {
  const user = context.currentUser;
  if (!user) throw new GraphQLError('Sign in to continue.', { extensions: { code: 'UNAUTHENTICATED' } });
  if (accountId != null && accountId !== user.id) {
    throw new GraphQLError('The signed-in account has changed.', { extensions: { code: 'FORBIDDEN' } });
  }
  return user;
}

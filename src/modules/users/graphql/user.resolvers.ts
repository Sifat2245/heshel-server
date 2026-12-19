import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import { GraphQLError } from 'graphql';
import { ValidationError } from '../../../shared/errors/app-error.js';
import { UserService, type UpdateProfileInput } from '../user.service.js';

export const userResolvers = {
  Query: {
    viewerSession: (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      if (!context.currentUser || !context.session) return null;
      const { id, userId, token, expiresAt } = context.session;
      return { id, userId, token, expiresAt: expiresAt.toISOString() };
    },

    me: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      if (!context.currentUser) return null;
      try {
        return await UserService.getUserProfile(context.currentUser.id, context.currentUser.id);
      } catch {
        return context.currentUser;
      }
    },

    userProfile: async (
      _parent: unknown,
      args: { id?: string; username?: string },
      context: GraphQLContext
    ) => {
      const target = args.username || args.id;
      if (!target) {
        if (context.currentUser) {
          return await UserService.getUserProfile(context.currentUser.id, context.currentUser.id);
        }
        return null;
      }
      return await UserService.getUserProfile(target, context.currentUser?.id);
    },

    userPreferences: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      if (!context.currentUser) return null;
      return await UserService.getPreferences(context.currentUser.id);
    },
  },

  Mutation: {
    updateProfile: async (
      _parent: unknown,
      args: { input: UpdateProfileInput },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Sign in to edit your profile.', { extensions: { code: 'UNAUTHENTICATED' } });
      }
      try {
        return await UserService.updateProfile(context.currentUser.id, args.input);
      } catch (error) {
        if (error instanceof ValidationError) {
          throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw error;
      }
    },

    updatePreferences: async (
      _parent: unknown,
      args: { input: any; accountId?: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Sign in to edit your preferences.', { extensions: { code: 'UNAUTHENTICATED' } });
      }
      if (args.accountId != null && args.accountId !== context.currentUser.id) {
        throw new GraphQLError('This account is no longer active.', { extensions: { code: 'FORBIDDEN' } });
      }
      return await UserService.updatePreferences(context.currentUser.id, args.input);
    },

    toggleFollow: async (
      _parent: unknown,
      args: { targetUserId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await UserService.toggleFollow(context.currentUser.id, args.targetUserId);
    },
  },

  UserProfile: {
    birthDate: (u: any) =>
      u.birthDate instanceof Date ? u.birthDate.toISOString() : u.birthDate ? String(u.birthDate) : null,
    createdAt: (u: any) =>
      u.createdAt instanceof Date ? u.createdAt.toISOString() : u.createdAt ? String(u.createdAt) : null,
  },
};

export default userResolvers;

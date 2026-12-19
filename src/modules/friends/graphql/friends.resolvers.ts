import { requireViewerAccount } from '../../../graphql/viewer-account.js';
import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import { FriendsService } from '../friends.service.js';

export const friendsResolvers = {
  Query: {
    friends: async (
      _parent: unknown,
      args: { userId?: string; search?: string },
      context: GraphQLContext
    ) => {
      const currentUserId = context.currentUser?.id;
      const targetUserId = args.userId || currentUserId;
      if (!targetUserId) return [];
      const resolvedId = await FriendsService.resolveUserId(targetUserId, currentUserId);
      const friends = await FriendsService.getFriends(resolvedId, currentUserId, args.search);
      return friends.map((f: any) => ({
        id: f.id,
        name: f.name,
        username: f.username || '',
        email: f.email || '',
        image: f.image || null,
        bio: f.bio || '',
        mutualCount: f.mutualCount ?? f.mutualFriends ?? 0,
      }));
    },

    friendRequests: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      if (!context.currentUser) return [];
      const requests = await FriendsService.getFriendRequests(context.currentUser.id);
      return requests.map((r: any) => ({
        id: r.id,
        senderId: r.senderId || r.userId || r.sender?.id || '',
        receiverId: r.receiverId || context.currentUser!.id,
        status: r.status || 'PENDING',
        sender: {
          id: r.sender?.id || r.userId || r.senderId || '',
          name: r.sender?.name || r.name || 'Chef',
          image: r.sender?.image ?? r.image ?? null,
          username: r.sender?.username ?? r.sender?.profile?.username ?? r.username ?? '',
          city: r.sender?.city ?? r.sender?.profile?.city ?? r.city ?? null,
          bio: r.sender?.bio ?? r.sender?.profile?.bio ?? r.bio ?? null,
        },
        mutualFriendsCount: r.mutualFriendsCount ?? r.mutualFriends ?? 0,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt || ''),
      }));
    },

    friendSuggestions: async (
      _parent: unknown,
      args: { limit?: number },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) return [];
      const suggestions = await FriendsService.getSuggestions(context.currentUser.id, args.limit || 20);
      return suggestions.map((s: any) => ({
        id: s.id,
        name: s.name,
        username: s.username || '',
        email: s.email || '',
        image: s.image || null,
        bio: s.bio || s.profile?.bio || '',
        mutualCount: s.mutualFriendsCount ?? s.mutualCount ?? s.mutualFriends ?? 0,
      }));
    },

    blockedUsers: async (_parent: unknown, args: { accountId?: string }, context: GraphQLContext) => {
      if (!context.currentUser && args.accountId == null) return [];
      const blocked = await FriendsService.getBlockedUsers(requireViewerAccount(context, args.accountId).id);
      return blocked.map((b: any) => ({
        id: b.id,
        name: b.name,
        username: b.username || '',
        image: b.image || null,
        blockedAt: b.blockedAt instanceof Date ? b.blockedAt.toISOString() : String(b.blockedAt || ''),
      }));
    },

    relationshipStatus: async (
      _parent: unknown,
      args: { targetUserId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        return {
          status: 'NONE',
          friendsCount: 0,
          mutualCount: 0,
          mutualSample: [],
        };
      }
      return await FriendsService.getRelationshipStatus(context.currentUser.id, args.targetUserId);
    },
  },

  Mutation: {
    sendFriendRequest: async (
      _parent: unknown,
      args: { receiverId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await FriendsService.sendFriendRequest(context.currentUser.id, args.receiverId);
    },

    acceptFriendRequest: async (
      _parent: unknown,
      args: { requestId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await FriendsService.acceptFriendRequest(context.currentUser.id, args.requestId);
      return true;
    },

    declineFriendRequest: async (
      _parent: unknown,
      args: { requestId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await FriendsService.declineFriendRequest(context.currentUser.id, args.requestId);
      return true;
    },

    cancelFriendRequest: async (
      _parent: unknown,
      args: { receiverId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await FriendsService.cancelFriendRequest(context.currentUser.id, args.receiverId);
      return true;
    },

    unfriend: async (
      _parent: unknown,
      args: { friendId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await FriendsService.unfriend(context.currentUser.id, args.friendId);
      return true;
    },

    blockUser: async (
      _parent: unknown,
      args: { userId: string; accountId?: string },
      context: GraphQLContext
    ) => {
      await FriendsService.blockUser(requireViewerAccount(context, args.accountId).id, args.userId);
      return true;
    },

    unblockUser: async (
      _parent: unknown,
      args: { userId: string; accountId?: string },
      context: GraphQLContext
    ) => {
      await FriendsService.unblockUser(requireViewerAccount(context, args.accountId).id, args.userId);
      return true;
    },
  },
};

export default friendsResolvers;

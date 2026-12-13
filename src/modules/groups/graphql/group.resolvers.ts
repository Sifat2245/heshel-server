import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import type { GroupLeadershipRole } from '../../../generated/prisma/client.js';
import { getGroupRules, updateGroupRules, type GroupRulesAcceptance } from '../group-rules.service.js';
import { cancelLeadershipInvitation, inviteGroupLeadership, listPendingLeadershipInvitations, respondGroupLeadershipInvitation } from '../group-leadership.service.js';
import { listGroupBans, unbanGroupMember } from '../group-ban.service.js';
import { setGroupPostFeatured } from '../group-featured.service.js';
import { listGroupPostReports, resolveGroupPostReport, submitGroupPostReport, type GroupReportAction } from '../group-report.service.js';
import { GroupService, type GroupMembersPageArgs } from '../group.service.js';
import { listPendingGroupPosts, reviewGroupPost, withdrawPendingGroupPost } from '../group-post-review.service.js';
import { actOnGroupChallenge, listGroupChallenges, pageGroupChallenges, removeGroupChallengeEntry, saveGroupChallenge, type ChallengeAction, type ChallengeFilter, type ChallengeInput } from '../group-challenge.service.js';

export const groupResolvers = {
  Query: {
    groupPostReports: (_parent: unknown, args: { groupId: string; after?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return listGroupPostReports(context.currentUser.id, args.groupId, args.after);
    },
    groupBans: (_parent: unknown, args: { groupId: string; after?: string; search?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return listGroupBans(args.groupId, context.currentUser.id, args.after, args.search);
    },
    groupChallenges: (_parent: unknown, args: { groupId: string }, context: GraphQLContext) =>
      listGroupChallenges(args.groupId, context.currentUser?.id),
    groupChallengePage: (_parent: unknown, args: { groupId: string; filter?: ChallengeFilter; after?: string }, context: GraphQLContext) =>
      pageGroupChallenges(args.groupId, context.currentUser?.id, args.filter, args.after),
    groupPendingPosts: (_parent: unknown, args: { groupId: string; after?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return listPendingGroupPosts(context.currentUser.id, args.groupId, args.after);
    },
    myPendingGroupPosts: (_parent: unknown, args: { groupId: string; after?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return listPendingGroupPosts(context.currentUser.id, args.groupId, args.after, true);
    },
    groups: async (
      _parent: unknown,
      args: { search?: string; myGroups?: boolean },
      context: GraphQLContext
    ) => {
      const currentUserId = context.currentUser?.id;
      const groups = await GroupService.getGroups(args.search, args.myGroups, currentUserId);
      return groups.map((g: any) => ({
        ...g,
        createdAt: g.createdAt instanceof Date ? g.createdAt.toISOString() : String(g.createdAt || ''),
      }));
    },

    groupDirectoryPage: async (
      _parent: unknown, args: { search?: string; category?: string; after?: string }, context: GraphQLContext,
    ) => {
      const page = await GroupService.getGroupDirectoryPage(context.currentUser?.id, args);
      return { ...page, nodes: page.nodes.map((group) => ({ ...group, createdAt: group.createdAt.toISOString() })) };
    },

    groupJoinRequestsPage: (
      _parent: unknown, args: { groupId: string; search?: string; after?: string }, context: GraphQLContext,
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return GroupService.getGroupJoinRequestsPage(context.currentUser.id, context.currentUser.role, args.groupId, args);
    },

    groupPendingInvitationsPage: (
      _parent: unknown, args: { groupId: string; search?: string; after?: string }, context: GraphQLContext,
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return GroupService.getGroupPendingInvitationsPage(context.currentUser.id, context.currentUser.role, args.groupId, args);
    },

    group: async (
      _parent: unknown,
      args: { slug: string; memberLimit?: number },
      context: GraphQLContext
    ) => {
      const currentUserId = context.currentUser?.id;
      const role = context.currentUser?.role;
      const group = await GroupService.getGroupBySlug(args.slug, currentUserId, role, args.memberLimit);
      if (!group) return null;
      return {
        ...group,
        createdAt: group.createdAt instanceof Date ? group.createdAt.toISOString() : String(group.createdAt || ''),
      };
    },

    groupMembers: (_parent: unknown, args: GroupMembersPageArgs, context: GraphQLContext) =>
      GroupService.getMembersPage(args, context.currentUser?.id),

    groupJoinRequests: async (
      _parent: unknown,
      args: { groupId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return await GroupService.getGroupJoinRequests(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId
      );
    },

    groupPendingInvitations: async (
      _parent: unknown,
      args: { groupId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return await GroupService.getGroupPendingInvitations(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId
      );
    },

    groupLeadershipInvitations: (_parent: unknown, args: { groupId: string; after?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return listPendingLeadershipInvitations(context.currentUser.id, args.groupId, args.after);
    },

    groupInvitePreview: async (
      _parent: unknown,
      args: { slug: string; token: string },
      context: GraphQLContext
    ) => {
      return await GroupService.getGroupInvitePreview(
        args.slug,
        args.token,
        context.currentUser?.id
      );
    },

    groupInviteLink: async (
      _parent: unknown,
      args: { groupId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      const link = await GroupService.getOrCreateInviteLink(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId
      );
      return {
        ...link,
        createdAt: link.createdAt instanceof Date ? link.createdAt.toISOString() : String(link.createdAt || ''),
        expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
      };
    },
  },

  Mutation: {
    submitGroupPostReport: (_parent: unknown, args: { postId: string; reason: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return submitGroupPostReport(context.currentUser.id, args.postId, args.reason);
    },
    resolveGroupPostReport: (_parent: unknown, args: { groupId: string; reportId: string; action: GroupReportAction }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return resolveGroupPostReport(context.currentUser.id, args.groupId, args.reportId, args.action);
    },
    setGroupPostFeatured: (_parent: unknown, args: { groupId: string; postId: string; featured: boolean }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return setGroupPostFeatured(context.currentUser.id, args.groupId, args.postId, args.featured);
    },
    banGroupMember: (_parent: unknown, args: { groupId: string; memberId: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return GroupService.banMember(context.currentUser.id, args.groupId, args.memberId);
    },
    unbanGroupMember: (_parent: unknown, args: { groupId: string; banId: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return unbanGroupMember(args.groupId, context.currentUser.id, args.banId);
    },
    updateGroupRules: (_parent: unknown, args: { groupId: string; version: number; rules: { title: string; body: string }[] }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return updateGroupRules(context.currentUser.id, args.groupId, args.version, args.rules);
    },
    inviteGroupLeadership: (_parent: unknown, args: { groupId: string; userId: string; role: GroupLeadershipRole }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return inviteGroupLeadership(context.currentUser.id, args.groupId, args.userId, args.role);
    },
    cancelGroupLeadershipInvitation: (_parent: unknown, args: { groupId: string; invitationId: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return cancelLeadershipInvitation(context.currentUser.id, args.groupId, args.invitationId);
    },
    respondGroupLeadershipInvitation: (_parent: unknown, args: { invitationId: string; action: 'ACCEPT' | 'DECLINE' }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return respondGroupLeadershipInvitation(context.currentUser.id, args.invitationId, args.action);
    },
    saveGroupChallenge: (_parent: unknown, args: { groupId: string; challengeId?: string; input: ChallengeInput }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return saveGroupChallenge(context.currentUser.id, args.groupId, args.input, args.challengeId);
    },
    actOnGroupChallenge: (_parent: unknown, args: { groupId: string; challengeId: string; action: ChallengeAction; recipeId?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return actOnGroupChallenge(context.currentUser.id, args.groupId, args.challengeId, args.action, args.recipeId);
    },
    removeGroupChallengeEntry: (_parent: unknown, args: { groupId: string; challengeId: string; entryId: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return removeGroupChallengeEntry(context.currentUser.id, args.groupId, args.challengeId, args.entryId);
    },
    reviewGroupPost: (_parent: unknown, args: { groupId: string; postId: string; decision: 'APPROVE' | 'REJECT'; reviewToken?: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return reviewGroupPost(context.currentUser.id, args.groupId, args.postId, args.decision, args.reviewToken);
    },
    withdrawPendingGroupPost: (_parent: unknown, args: { groupId: string; postId: string; reviewToken: string }, context: GraphQLContext) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return withdrawPendingGroupPost(context.currentUser.id, args.groupId, args.postId, args.reviewToken);
    },
    createGroup: async (
      _parent: unknown,
      args: {
        name: string;
        description?: string;
        privacy?: string;
        joinMode?: string;
        coverImage?: string;
        avatar?: string;
        invitedUserIds?: string[];
      },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.createGroup(context.currentUser.id, {
        name: args.name,
        description: args.description,
        privacy: (args.privacy as any) || 'PUBLIC',
        joinMode: (args.joinMode as any) || 'DIRECT',
        coverImage: args.coverImage,
        avatar: args.avatar,
        invitedUserIds: args.invitedUserIds,
      });
    },

    joinGroup: async (
      _parent: unknown,
      args: { groupId: string; rulesAcceptance?: GroupRulesAcceptance },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const res = await GroupService.joinGroup(context.currentUser.id, args.groupId, args.rulesAcceptance);
      return {
        success: true,
        isApproved: Boolean(res.isApproved),
        status: res.isApproved ? 'JOINED' : 'PENDING_APPROVAL',
      };
    },

    handleGroupJoinRequest: async (
      _parent: unknown,
      args: { groupId: string; memberId: string; action: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      const action = args.action.toUpperCase() === 'APPROVE' ? 'APPROVE' : 'REJECT';
      await GroupService.handleJoinRequest(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.memberId,
        action
      );
      return true;
    },

    leaveGroup: async (
      _parent: unknown,
      args: { groupId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await GroupService.leaveGroup(context.currentUser.id, args.groupId);
      return true;
    },

    updateGroupMemberRole: async (
      _parent: unknown,
      args: { groupId: string; memberId: string; role: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.updateMemberRole(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.memberId,
        args.role as any
      );
    },

    removeGroupMember: async (
      _parent: unknown,
      args: { groupId: string; memberId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.removeMember(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.memberId
      );
    },

    addGroupMember: async (
      _parent: unknown,
      args: { groupId: string; userId: string; role?: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.addMember(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.userId,
        (args.role as any) || 'MEMBER'
      );
    },

    inviteGroupMember: async (
      _parent: unknown,
      args: { groupId: string; userId: string; role?: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.inviteMember(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.userId,
        (args.role as any) || 'MEMBER'
      );
    },

    respondGroupInvitation: async (
      _parent: unknown,
      args: { invitationId: string; action: string; rulesAcceptance?: GroupRulesAcceptance },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const action = args.action.toUpperCase() === 'ACCEPT' ? 'ACCEPT' : 'DECLINE';
      const res = await GroupService.respondToInvitation(
        context.currentUser.id,
        args.invitationId,
        action,
        args.rulesAcceptance,
      );
      return {
        success: true,
        isApproved: Boolean(res.isApproved),
        status: res.status || (res.isApproved ? 'ACCEPTED' : 'DECLINED'),
        groupSlug: res.groupSlug || null,
      };
    },

    cancelGroupInvitation: async (
      _parent: unknown,
      args: { groupId: string; invitationId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return await GroupService.cancelGroupInvitation(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.invitationId
      );
    },

    regenerateGroupInviteLink: async (
      _parent: unknown,
      args: { groupId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      const link = await GroupService.regenerateInviteLink(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId
      );
      return {
        ...link,
        createdAt: link.createdAt instanceof Date ? link.createdAt.toISOString() : String(link.createdAt || ''),
        expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
      };
    },

    revokeGroupInviteLink: async (
      _parent: unknown,
      args: { groupId: string; linkId?: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      return await GroupService.revokeInviteLink(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.linkId
      );
    },

    acceptGroupInviteLink: async (
      _parent: unknown,
      args: { token: string; rulesAcceptance?: GroupRulesAcceptance },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) throw new Error('Authentication required.');
      const res = await GroupService.acceptGroupInviteLink(
        context.currentUser.id,
        args.token,
        args.rulesAcceptance,
      );
      return {
        success: true,
        isApproved: Boolean(res.isApproved),
        status: res.status,
        groupSlug: res.groupSlug,
      };
    },

    updateGroupCover: async (
      _parent: unknown,
      args: { groupId: string; coverImage: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.updateGroupCover(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.coverImage
      );
    },

    updateGroupSettings: async (
      _parent: unknown,
      args: { groupId: string; input: any },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.updateGroupSettings(
        context.currentUser.id,
        context.currentUser.role,
        args.groupId,
        args.input || {}
      );
    },

    transferGroupOwnership: async (
      _parent: unknown,
      args: { groupId: string; newOwnerUserId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.transferGroupOwnership(
        context.currentUser.id,
        args.groupId,
        args.newOwnerUserId
      );
    },

    updateGroupLifecycle: async (
      _parent: unknown,
      args: { groupId: string; action: 'PAUSE' | 'RESUME' | 'ARCHIVE' | 'DELETE' },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await GroupService.updateGroupLifecycle(
        context.currentUser.id,
        args.groupId,
        args.action
      );
    },
  },

  Group: {
    rules: (group: { id: string; rulesVersion: number }) => getGroupRules(group),
    membersCount: (g: any) => g._count?.members ?? g.memberCount ?? g.membersCount ?? (g.members?.length || 0),
    postsCount: (g: any) => g._count?.posts ?? g.postCount ?? g.postsCount ?? 0,
    ownerId: (g: any) => g.ownerId || g.createdById || null,
    owner: (g: any) => g.owner || g.createdBy || null,
    isMember: (g: any, _args: unknown, context: GraphQLContext) => {
      if (g.isMember !== undefined) return g.isMember;
      const viewerId = context.currentUser?.id;
      if (viewerId && (g.ownerId || g.createdById) === viewerId) return true;
      if (g.myMembership) return Boolean(g.myMembership.isApproved);
      if (viewerId) {
        if (g.members && Array.isArray(g.members)) {
          return g.members.some(
            (m: any) =>
              (m.userId === viewerId || m.user?.id === viewerId) &&
              m.isApproved
          );
        }
      }
      return false;
    },
    joinMode: (g: any) => g.joinMode || 'DIRECT',
    myMembershipStatus: (g: any, _args: unknown, context: GraphQLContext) => {
      if (g.myMembershipStatus !== undefined) return g.myMembershipStatus;
      const effectiveOwnerId = g.ownerId || g.createdById;
      if (context.currentUser?.id && effectiveOwnerId === context.currentUser.id) return 'APPROVED';
      if (g.myMembership) return g.myMembership.isApproved ? 'APPROVED' : 'PENDING';
      return 'NONE';
    },
    myPendingInvite: (g: any) => g.myPendingInvite || null,
    currentUserRole: (g: any, _args: unknown, context: GraphQLContext) => {
      if (g.currentUserRole !== undefined) return g.currentUserRole;
      const effectiveOwnerId = g.ownerId || g.createdById;
      if (context.currentUser?.id && effectiveOwnerId === context.currentUser.id) return 'ADMIN';
      if (g.myMembership) return g.myMembership.isApproved ? g.myMembership.role : null;
      if (context.currentUser?.id) {
        if (g.members && Array.isArray(g.members)) {
          const m = g.members.find(
            (x: any) =>
              (x.userId === context.currentUser?.id || x.user?.id === context.currentUser?.id) &&
              x.isApproved
          );
          return m?.role || null;
        }
      }
      return null;
    },
    canModerate: (g: any, _args: unknown, context: GraphQLContext) => {
      if (g.canModerate !== undefined) return g.canModerate;
      const effectiveOwnerId = g.ownerId || g.createdById;
      if (context.currentUser?.id && effectiveOwnerId === context.currentUser.id) return true;
      if (g.myMembership?.isApproved && ['ADMIN', 'MODERATOR'].includes(g.myMembership.role)) {
        return true;
      }
      return false;
    },
    createdBy: (g: any) => g.createdBy || null,
    archivedAt: (g: any) =>
      g.archivedAt instanceof Date ? g.archivedAt.toISOString() : g.archivedAt ? String(g.archivedAt) : null,
    createdAt: (g: any) =>
      g.createdAt instanceof Date ? g.createdAt.toISOString() : g.createdAt ? String(g.createdAt) : null,
  },
};

export default groupResolvers;

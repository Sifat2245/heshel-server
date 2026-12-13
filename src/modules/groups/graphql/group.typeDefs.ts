export const groupTypeDefs = /* GraphQL */ `
  type GroupMemberUser {
    id: ID!
    name: String!
    image: String
    username: String
  }

  type GroupMember {
    id: ID!
    userId: ID!
    user: GroupMemberUser
    role: String!
    isApproved: Boolean!
  }

  enum GroupMemberRoleFilter {
    ADMIN
    MODERATOR
  }

  type GroupMembersPage {
    nodes: [GroupMember!]!
    endCursor: ID
    totalCount: Int
    adminsCount: Int
    moderatorsCount: Int
  }

  type GroupBan {
    id: ID!
    user: GroupMemberUser!
    createdAt: String!
    canUnban: Boolean!
  }

  type GroupBansPage {
    nodes: [GroupBan!]!
    endCursor: ID
  }

  type GroupPendingInviteSummary {
    id: ID!
    role: String!
    requiresAdminApproval: Boolean!
    inviter: GroupMemberUser
    createdAt: String
  }

  type GroupRule { id: ID!, title: String!, body: String! }
  type GroupRuleSet { rulesVersion: Int!, rules: [GroupRule!]! }
  input GroupRuleInput { title: String!, body: String! }
  input GroupRulesAcceptanceInput { version: Int!, ruleIds: [ID!]! }
  enum GroupLeadershipRole { ADMIN MODERATOR OWNER }
  enum GroupLeadershipResponse { ACCEPT DECLINE }
  type GroupLeadershipInvitation { id: ID!, role: GroupLeadershipRole!, status: String! }
  type PendingGroupLeadershipInvitation {
    id: ID!
    role: GroupLeadershipRole!
    createdAt: String!
    invitee: GroupMemberUser!
    inviter: GroupMemberUser!
  }
  type GroupLeadershipInvitationsPage { nodes: [PendingGroupLeadershipInvitation!]!, endCursor: ID }

  type Group {
    id: ID!
    name: String!
    slug: String!
    description: String
    coverImage: String
    avatar: String
    privacy: String!
    discoverability: String
    joinMode: String
    status: String
    requiresPostApproval: Boolean
    challengeCreatorPolicy: String
    version: Int
    rulesVersion: Int!
    rules: [GroupRule!]!
    archivedAt: String
    ownerId: ID
    owner: GroupMemberUser
    createdById: ID
    createdBy: GroupMemberUser
    members: [GroupMember!]
    membersCount: Int
    postsCount: Int
    isMember: Boolean
    myMembershipStatus: String
    myPendingInvite: GroupPendingInviteSummary
    currentUserRole: String
    canModerate: Boolean
    pendingRequestsCount: Int
    pendingPostsCount: Int
    myPendingPostsCount: Int
    bannedMembersCount: Int
    pendingGroupReportsCount: Int
    isBannedFromGroup: Boolean
    createdAt: String
  }

  input UpdateGroupSettingsInput {
    name: String
    description: String
    coverImage: String
    avatar: String
    privacy: String
    discoverability: String
    joinMode: String
    requiresPostApproval: Boolean
    challengeCreatorPolicy: String
  }

  type GroupJoinRequestUser {
    id: ID!
    name: String!
    image: String
    bio: String
  }

  type GroupJoinRequestItem {
    id: ID!
    groupId: ID!
    userId: ID!
    role: String!
    isApproved: Boolean!
    createdAt: String!
    acceptedRulesVersion: Int
    acceptedRulesAt: String
    user: GroupJoinRequestUser
  }

  type GroupPendingInvitationItem {
    id: ID!
    groupId: ID!
    inviterId: ID!
    inviteeId: ID!
    role: String!
    status: String!
    createdAt: String!
    inviter: GroupMemberUser
    invitee: GroupMemberUser
  }

  type GroupInviteLinkItem {
    id: ID!
    groupId: ID!
    token: String!
    isStaffLink: Boolean!
    useCount: Int!
    createdAt: String!
    expiresAt: String
  }

  type GroupInvitePreviewGroup {
    id: ID!
    name: String!
    slug: String!
    privacy: String!
    avatar: String
    coverImage: String
    membersCount: Int
    rulesVersion: Int!
    rules: [GroupRule!]!
  }

  type GroupInvitePreview {
    valid: Boolean!
    reason: String
    isStaffInvite: Boolean
    requiresAdminApproval: Boolean
    membershipStatus: String
    joinMode: String
    inviter: GroupMemberUser
    group: GroupInvitePreviewGroup
  }

  type GroupJoinResult {
    success: Boolean!
    isApproved: Boolean!
    status: String!
    groupSlug: String
  }

  type GroupDirectoryPage { nodes: [Group!]!, endCursor: ID }
  type GroupJoinRequestsPage { nodes: [GroupJoinRequestItem!]!, endCursor: ID, totalCount: Int }
  type GroupPendingInvitationsPage { nodes: [GroupPendingInvitationItem!]!, endCursor: ID, totalCount: Int }

  type Query {
    groups(search: String, myGroups: Boolean): [Group!]!
    groupDirectoryPage(search: String, category: String, after: ID): GroupDirectoryPage!
    groupJoinRequestsPage(groupId: ID!, search: String, after: ID): GroupJoinRequestsPage!
    groupPendingInvitationsPage(groupId: ID!, search: String, after: ID): GroupPendingInvitationsPage!
    group(slug: String!, memberLimit: Int): Group
    groupMembers(groupId: ID!, first: Int, after: ID, search: String, role: GroupMemberRoleFilter): GroupMembersPage!
    groupBans(groupId: ID!, after: ID, search: String): GroupBansPage!
    groupJoinRequests(groupId: ID!): [GroupJoinRequestItem!]!
    groupPendingInvitations(groupId: ID!): [GroupPendingInvitationItem!]!
    groupLeadershipInvitations(groupId: ID!, after: ID): GroupLeadershipInvitationsPage!
    groupInvitePreview(slug: String!, token: String!): GroupInvitePreview!
    groupInviteLink(groupId: ID!): GroupInviteLinkItem
  }

  type GroupInvitationResult {
    id: ID!
    groupId: ID!
    inviteeId: ID!
    role: String!
    status: String!
  }

  type PendingGroupPostPollOption { text: String! }
  type PendingGroupPostPoll { question: String!, options: [PendingGroupPostPollOption!]!, multiple: Boolean!, expiresAt: String }
  type PendingGroupPost {
    id: ID!
    originalPostId: ID
    postType: String!
    title: String
    caption: String
    image: String
    images: [String!]!
    ingredients: [String!]!
    instructions: [String!]!
    preparationTime: Int
    servings: Int
    cuisine: String
    mentionedUsers: [GroupMemberUser!]!
    taggedUsers: [GroupMemberUser!]!
    isEdit: Boolean!
    reviewToken: String!
    createdAt: String!
    author: GroupMemberUser!
    poll: PendingGroupPostPoll
  }
  type PendingGroupPostsPage { nodes: [PendingGroupPost!]!, endCursor: ID }
  type GroupReportPost { id: ID!, title: String, caption: String, authorName: String! }
  type GroupReportReason { text: String!, count: Int! }
  type GroupReportAuthor { id: ID!, name: String!, memberId: ID }
  type GroupPostReport {
    id: ID!
    reason: String!
    createdAt: String!
    reportCount: Int!
    reasons: [GroupReportReason!]!
    author: GroupReportAuthor
    post: GroupReportPost
  }
  type GroupPostReportsPage { nodes: [GroupPostReport!]!, endCursor: ID }
  enum GroupReportAction { RESOLVE DISMISS REMOVE_POST }
  enum GroupPostReviewDecision { APPROVE REJECT }
  type GroupChallengeRecipe { id: ID!, title: String, image: String }
  type GroupChallengeEntry { id: ID!, userId: ID!, recipeId: ID!, recipe: GroupChallengeRecipe! }
  type GroupChallenge {
    id: ID!
    authorId: ID
    title: String!
    description: String!
    rules: String!
    createdAt: String!
    endsAt: String
    closed: Boolean!
    participants: [ID!]!
    people: [GroupMemberUser!]!
    entries: [GroupChallengeEntry!]!
  }
  input GroupChallengeInput { title: String!, description: String!, rules: String, endsAt: String }
  enum GroupChallengeAction { CLOSE REOPEN DELETE JOIN LEAVE SUBMIT_RECIPE }
  enum GroupChallengeFilter { ALL OPEN CLOSED }
  type GroupChallengePage { nodes: [GroupChallenge!]!, endCursor: ID }
  extend type Query {
    groupPendingPosts(groupId: ID!, after: ID): PendingGroupPostsPage!
    myPendingGroupPosts(groupId: ID!, after: ID): PendingGroupPostsPage!
    groupPostReports(groupId: ID!, after: ID): GroupPostReportsPage!
    groupChallenges(groupId: ID!): [GroupChallenge!]!
    groupChallengePage(groupId: ID!, filter: GroupChallengeFilter, after: ID): GroupChallengePage!
  }

  type Mutation {
    createGroup(
      name: String!
      description: String
      privacy: String
      joinMode: String
      coverImage: String
      avatar: String
      invitedUserIds: [ID!]
    ): Group!
    joinGroup(groupId: ID!, rulesAcceptance: GroupRulesAcceptanceInput): GroupJoinResult!
    leaveGroup(groupId: ID!): Boolean!
    handleGroupJoinRequest(groupId: ID!, memberId: ID!, action: String!): Boolean!
    updateGroupMemberRole(groupId: ID!, memberId: ID!, role: String!): GroupMember!
    removeGroupMember(groupId: ID!, memberId: ID!): Boolean!
    banGroupMember(groupId: ID!, memberId: ID!): Boolean!
    unbanGroupMember(groupId: ID!, banId: ID!): Boolean!
    addGroupMember(groupId: ID!, userId: ID!, role: String): GroupMember!
    inviteGroupMember(groupId: ID!, userId: ID!, role: String): GroupInvitationResult!
    respondGroupInvitation(invitationId: ID!, action: String!, rulesAcceptance: GroupRulesAcceptanceInput): GroupJoinResult!
    cancelGroupInvitation(groupId: ID!, invitationId: ID!): Boolean!
    regenerateGroupInviteLink(groupId: ID!): GroupInviteLinkItem!
    revokeGroupInviteLink(groupId: ID!, linkId: ID): Boolean!
    acceptGroupInviteLink(token: String!, rulesAcceptance: GroupRulesAcceptanceInput): GroupJoinResult!
    updateGroupCover(groupId: ID!, coverImage: String!): Group!
    updateGroupSettings(groupId: ID!, input: UpdateGroupSettingsInput!): Group!
    transferGroupOwnership(groupId: ID!, newOwnerUserId: ID!): Group!
    updateGroupRules(groupId: ID!, version: Int!, rules: [GroupRuleInput!]!): GroupRuleSet!
    inviteGroupLeadership(groupId: ID!, userId: ID!, role: GroupLeadershipRole!): GroupLeadershipInvitation!
    cancelGroupLeadershipInvitation(groupId: ID!, invitationId: ID!): Boolean!
    respondGroupLeadershipInvitation(invitationId: ID!, action: GroupLeadershipResponse!): String!
    updateGroupLifecycle(groupId: ID!, action: String!): Group!
    reviewGroupPost(groupId: ID!, postId: ID!, decision: GroupPostReviewDecision!, reviewToken: String): Boolean!
    withdrawPendingGroupPost(groupId: ID!, postId: ID!, reviewToken: String!): Boolean!
    setGroupPostFeatured(groupId: ID!, postId: ID!, featured: Boolean!): String
    submitGroupPostReport(postId: ID!, reason: String!): Boolean!
    resolveGroupPostReport(groupId: ID!, reportId: ID!, action: GroupReportAction!): Boolean!
    saveGroupChallenge(groupId: ID!, challengeId: ID, input: GroupChallengeInput!): Boolean!
    actOnGroupChallenge(groupId: ID!, challengeId: ID!, action: GroupChallengeAction!, recipeId: ID): Boolean!
    removeGroupChallengeEntry(groupId: ID!, challengeId: ID!, entryId: ID!): Boolean!
  }
`;

export default groupTypeDefs;

export const notificationTypeDefs = /* GraphQL */ `
  type NotificationPerson {
    id: ID!
    name: String!
    image: String
  }

  type InboxNotification {
    id: ID!
    userId: ID!
    senderId: ID
    sender: NotificationPerson
    actor: NotificationPerson
    type: String!
    title: String
    message: String!
    link: String
    iconType: String
    actionable: Boolean!
    actionStatus: String
    postId: ID
    commentId: ID
    groupId: ID
    invitationId: ID
    friendshipRequestId: ID
    actorCount: Int!
    isUnread: Boolean!
    createdAt: String!
  }

  type NotificationPreferences {
    friends: Boolean!
    groupInvites: Boolean!
    groupJoins: Boolean!
    reactions: Boolean!
    comments: Boolean!
    mentions: Boolean!
    version: Int!
  }

  input NotificationPreferencesInput {
    friends: Boolean
    groupInvites: Boolean
    groupJoins: Boolean
    reactions: Boolean
    comments: Boolean
    mentions: Boolean
  }

  extend type Mutation {
    updateNotificationPreferences(accountId: ID!, input: NotificationPreferencesInput!): NotificationPreferences!
  }

  extend type Query {
    notificationPreferences(accountId: ID!): NotificationPreferences!
    notifications: [InboxNotification!]
  }
`;

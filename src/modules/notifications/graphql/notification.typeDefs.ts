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

  extend type Query {
    notifications: [InboxNotification!]
  }
`;

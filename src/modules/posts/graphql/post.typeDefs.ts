export const postTypeDefs = /* GraphQL */ `
  enum PostType {
    CASUAL
    RECIPE
    REPOST
    POLL
  }

  enum PostAudience {
    PUBLIC
    FRIENDS
    ONLY_ME
  }

  enum PostReaction { LIKE LOVE HAHA WOW SAD ANGRY }

  type PostReactionCount {
    type: PostReaction!
    count: Int!
  }

  type PostReactionSummary {
    myReaction: PostReaction
    total: Int!
    counts: [PostReactionCount!]!
  }

  type PageInfo {
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    startCursor: String
    endCursor: String
  }

  type PostAuthor {
    id: ID!
    name: String!
    username: String
    email: String
    image: String
    role: String
    bio: String
  }

  type PostGroup {
    id: ID!
    name: String!
    slug: String!
    avatar: String
    coverImage: String
    privacy: String
    status: String
    isMember: Boolean
  }

  enum CommentMediaProvider { GIPHY KLIPY }

  type CommentMedia {
    provider: CommentMediaProvider!
    id: ID!
  }

  input CommentMediaInput {
    provider: CommentMediaProvider!
    id: ID!
  }

  type CommentMediaConfig {
    giphyKey: String
    klipyKey: String
    giphyCustomerId: String!
    klipyCustomerId: String!
  }

  type PostCommentReply {
    id: ID!
    postId: ID!
    userId: String
    user: PostAuthor
    content: String!
    imageUrl: String
    media: CommentMedia
    mentionedUserIds: [String!]
    mentionedUsers: [PostAuthor!]
    likeCount: Int
    hasLiked: Boolean
    createdAt: String!
    updatedAt: String
  }

  type PostComment {
    id: ID!
    postId: ID!
    userId: String
    user: PostAuthor
    parentId: ID
    content: String!
    imageUrl: String
    media: CommentMedia
    mentionedUserIds: [String!]
    mentionedUsers: [PostAuthor!]
    likeCount: Int
    hasLiked: Boolean
    replies: [PostCommentReply!]
    createdAt: String!
    updatedAt: String
  }

  type PollOption {
    id: ID!
    pollId: ID!
    text: String!
    voteCount: Int!
    voterIds: [String!]!
    hasVoted: Boolean
    voters: [PostAuthor!]
  }

  type Poll {
    id: ID!
    postId: ID!
    authorId: String
    question: String!
    multiple: Boolean!
    closed: Boolean!
    expiresAt: String
    totalVotes: Int!
    options: [PollOption!]!
    createdAt: String!
    updatedAt: String
  }

  type OriginalPost {
    id: ID!
    authorId: String!
    author: PostAuthor
    postType: PostType
    caption: String
    title: String
    image: String
    images: [String!]
    cuisine: String
    preparationTime: Int
    servings: Int
    ingredients: [String!]
    instructions: [String!]
    isCommentDisabled: Boolean
    poll: Poll
    createdAt: String
  }

  type Post {
    profileRecipientId: ID
    hasPendingEdit: Boolean
    id: ID!
    authorId: String!
    author: PostAuthor
    authorGroupRole: String
    groupId: String
    group: PostGroup
    groupFeaturedAt: String
    postType: PostType
    status: String
    audience: PostAudience
    caption: String
    mentionedUsers: [PostAuthor!]!
    taggedUsers: [PostAuthor!]!
    title: String
    image: String
    images: [String!]
    ingredients: [String!]
    instructions: [String!]
    preparationTime: Int
    servings: Int
    cuisine: String
    categories: [String!]
    originalPostId: String
    originalPost: OriginalPost
    poll: Poll
    likeCount: Int
    commentCount: Int
    repostCount: Int
    hasLiked: Boolean
    reactionSummary: PostReactionSummary
    isCommentDisabled: Boolean
    commentPage(first: Int, after: ID, focusCommentId: ID): PostCommentPage
    comments: [PostComment!]
    daysRemaining: Int
    deletedAt: String
    createdAt: String!
    updatedAt: String
  }

  type PostCommentPage {
    nodes: [PostComment!]!
    focusedThread: PostComment
    endCursor: ID
  }

  type PostEdge {
    cursor: String!
    node: Post!
  }

  type PostConnection {
    edges: [PostEdge!]!
    pageInfo: PageInfo!
    totalCount: Int
  }

  type LikeResult {
    liked: Boolean!
    likeCount: Int!
  }

  type DeleteResult {
    success: Boolean!
    id: ID!
  }

  input CreatePollInput {
    question: String!
    options: [String!]!
    multiple: Boolean
    expiresAt: String
  }

  input UpdatePollInput {
    question: String
    options: [String!]
    multiple: Boolean
    closed: Boolean
    expiresAt: String
  }

  input CreatePostInput {
    postType: PostType
    audience: PostAudience
    caption: String
    mentionedUserIds: [ID!]
    taggedUserIds: [ID!]
    title: String
    image: String
    images: [String!]
    ingredients: [String!]
    instructions: [String!]
    preparationTime: Int
    servings: Int
    cuisine: String
    categories: [String!]
    groupId: ID
    poll: CreatePollInput
  }

  input UpdatePostInput {
    reviewToken: String
    caption: String
    mentionedUserIds: [ID!]
    taggedUserIds: [ID!]
    title: String
    audience: PostAudience
    image: String
    images: [String!]
    ingredients: [String!]
    instructions: [String!]
    preparationTime: Int
    servings: Int
    cuisine: String
    poll: UpdatePollInput
  }

  type Query {
    commentMediaConfig: CommentMediaConfig
    feed(
      first: Int
      after: String
      type: String
      cuisine: String
      maxTime: Int
      tag: String
      search: String
    authorId: ID
      groupId: ID
      groupFeatured: Boolean
      groupSort: GroupPostSort
      filter: String
    ): PostConnection!

    post(id: ID!): Post
    pollVoters(pollId: ID!): [PostAuthor!]!
    postComments(postId: ID!, first: Int, after: ID, focusCommentId: ID): PostCommentPage!

    trash(
      accountId: ID
      first: Int
      after: String
    ): PostConnection!
  }

  enum GroupPostSort { NEWEST MOST_LIKED }

  type Mutation {
    createPost(input: CreatePostInput!): Post!
    updatePost(id: ID!, input: UpdatePostInput!): Post!
    repostPost(originalPostId: ID!, caption: String, audience: PostAudience, groupId: ID, profileRecipientId: ID): Post!
    toggleLike(postId: ID!): LikeResult!
    setPostReaction(postId: ID!, reaction: PostReaction): PostReactionSummary!
    toggleCommentLike(commentId: ID!): LikeResult!
    toggleCommentsDisabled(postId: ID!): Post!
    createComment(postId: ID!, content: String!, parentId: ID, mentionedUserIds: [ID!], imageUrl: String, media: CommentMediaInput): PostComment!
    updateComment(id: ID!, content: String!, mentionedUserIds: [ID!]): PostComment!
    deleteComment(id: ID!): Boolean!
    votePoll(pollId: ID!, optionId: ID!): Poll!
    togglePollStatus(pollId: ID!): Poll!
    updatePoll(id: ID!, input: UpdatePollInput!): Poll!
    deletePoll(id: ID!): Boolean!
    deletePost(postId: ID!): DeleteResult!
    restorePost(postId: ID!, accountId: ID): Post!
    permanentDeletePost(postId: ID!, accountId: ID): DeleteResult!
    emptyTrash(accountId: ID): Boolean!
    hidePost(postId: ID!): Boolean!
    unhidePost(postId: ID!): Boolean!
  }
`;

export default postTypeDefs;


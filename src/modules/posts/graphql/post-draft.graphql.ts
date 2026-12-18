import { GraphQLError } from 'graphql';
import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import {
  deletePostDraft, getDraftPhotoChunk, getPostDraft, listPostDrafts,
  publishPostDraft, savePostDraft, uploadDraftPhotoChunk,
} from '../post-draft.service.js';

export const postDraftTypeDefs = `
  type DraftPerson { id: ID!, name: String!, username: String }
  input DraftPersonInput { id: ID!, name: String!, username: String }
  type DraftInstruction { title: String!, details: String! }
  input DraftInstructionInput { title: String!, details: String! }
  type DraftPoll { question: String!, options: [String!]!, multiple: Boolean!, expiresAt: String }
  input DraftPollInput { question: String!, options: [String!]!, multiple: Boolean!, expiresAt: String }
  type DraftDestination { id: ID!, slug: String!, name: String!, privacy: String! }

  type DraftSummary {
    id: ID!
    version: Int!
    mode: PostType!
    title: String!
    preview: String!
    pollQuestion: String!
    updatedAt: String!
    groupId: ID
    group: DraftDestination
    hasPhotos: Boolean!
  }

  type PostDraftPage { nodes: [DraftSummary!]!, endCursor: String }

  type DraftContent {
    audience: PostAudience
    poll: DraftPoll
    ingredients: [String!]!
    ingredientInput: String
    instructions: [DraftInstruction!]!
    preparationTime: String!
    servings: String!
    cuisine: String!
    mentionedPeople: [DraftPerson!]!
    taggedPeople: [DraftPerson!]!
    legacyImages: [String!]
  }

  type PostDraft {
    id: ID!
    version: Int!
    mode: PostType!
    title: String!
    caption: String!
    groupId: ID
    group: DraftDestination
    photoIds: [ID!]!
    updatedAt: String!
    content: DraftContent!
  }

  input DraftContentInput {
    audience: PostAudience
    poll: DraftPollInput
    ingredients: [String!]!
    ingredientInput: String
    instructions: [DraftInstructionInput!]!
    preparationTime: String!
    servings: String!
    cuisine: String!
    mentionedPeople: [DraftPersonInput!]!
    taggedPeople: [DraftPersonInput!]!
    legacyImages: [String!]
  }

  input PostDraftInput {
    mode: PostType!
    title: String!
    caption: String!
    groupId: ID
    photoIds: [ID!]!
    content: DraftContentInput!
  }

  type DraftPhotoChunk { size: Int!, mimeType: String!, base64: String! }
  input DraftPhotoChunkInput { size: Int!, offset: Int!, mimeType: String!, base64: String! }
  type DraftSaveResult { version: Int!, updatedAt: String!, photoIds: [ID!]! }
  type DraftPublishResult { id: ID!, status: String!, groupId: ID }

  extend type Query {
    myPostDrafts(accountId: ID!, search: String, after: String): PostDraftPage!
    myPostDraft(accountId: ID!, id: ID!): PostDraft
    myPostDraftPhoto(accountId: ID!, draftId: ID!, id: ID!, offset: Int!): DraftPhotoChunk
  }

  extend type Mutation {
    savePostDraft(accountId: ID!, id: ID!, version: Int, input: PostDraftInput!): DraftSaveResult!
    importPostDraft(accountId: ID!, id: ID!, input: PostDraftInput!): DraftSaveResult!
    uploadPostDraftPhoto(accountId: ID!, draftId: ID!, id: ID!, input: DraftPhotoChunkInput!): Int!
    deletePostDraft(accountId: ID!, id: ID!, version: Int!): Boolean!
    publishPostDraft(accountId: ID!, id: ID!, version: Int!): DraftPublishResult!
  }
`;

function viewer(context: GraphQLContext, accountId: string) {
  if (!context.currentUser) throw new GraphQLError('Sign in to access your drafts.', { extensions: { code: 'UNAUTHENTICATED' } });
  if (context.currentUser.id !== accountId) throw new GraphQLError('The signed-in account has changed.', { extensions: { code: 'FORBIDDEN' } });
  return context.currentUser.id;
}

const updatedAt = (row: { updatedAt: Date }) => row.updatedAt.toISOString();

export const postDraftResolvers = {
  DraftSummary: { updatedAt },
  PostDraft: { updatedAt },
  DraftSaveResult: { updatedAt },
  Query: {
    myPostDrafts: (_: unknown, { accountId, search, after }: { accountId: string; search?: string; after?: string }, ctx: GraphQLContext) =>
      listPostDrafts(ctx.prisma, viewer(ctx, accountId), search, after),
    myPostDraft: (_: unknown, { accountId, id }: { accountId: string; id: string }, ctx: GraphQLContext) =>
      getPostDraft(ctx.prisma, viewer(ctx, accountId), id),
    myPostDraftPhoto: (_: unknown, args: { accountId: string; draftId: string; id: string; offset: number }, ctx: GraphQLContext) =>
      getDraftPhotoChunk(ctx.prisma, viewer(ctx, args.accountId), args.draftId, args.id, args.offset),
  },
  Mutation: {
    savePostDraft: (_: unknown, args: { accountId: string; id: string; version?: number; input: Parameters<typeof savePostDraft>[4] }, ctx: GraphQLContext) =>
      savePostDraft(ctx.prisma, viewer(ctx, args.accountId), args.id, args.version ?? null, args.input),
    importPostDraft: (_: unknown, args: { accountId: string; id: string; input: Parameters<typeof savePostDraft>[4] }, ctx: GraphQLContext) =>
      savePostDraft(ctx.prisma, viewer(ctx, args.accountId), args.id, null, args.input, true),
    uploadPostDraftPhoto: (_: unknown, args: { accountId: string; draftId: string; id: string; input: Parameters<typeof uploadDraftPhotoChunk>[4] }, ctx: GraphQLContext) =>
      uploadDraftPhotoChunk(ctx.prisma, viewer(ctx, args.accountId), args.draftId, args.id, args.input),
    deletePostDraft: (_: unknown, args: { accountId: string; id: string; version: number }, ctx: GraphQLContext) =>
      deletePostDraft(ctx.prisma, viewer(ctx, args.accountId), args.id, args.version),
    publishPostDraft: (_: unknown, args: { accountId: string; id: string; version: number }, ctx: GraphQLContext) =>
      publishPostDraft(ctx.prisma, viewer(ctx, args.accountId), args.id, args.version),
  },
};

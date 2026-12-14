import type { GraphQLContext } from '../../graphql/graphql.types.js';
import {
  getRecipeLibrary, getSavedRecipes, importRecipeBookmarks, kitchenError,
  setRecipeBookmark, writeCookbook,
} from './recipe-library.service.js';
import { getRecipeReviews, getReviewPhoto, saveRecipeReview } from './recipe-review.service.js';

export const recipeLibraryTypeDefs = `
  type Cookbook {
    id: ID!
    name: String!
  }

  type RecipeBookmark {
    recipeId: ID!
    cookbookIds: [ID!]!
  }

  type RecipeLibrary {
    cookbooks: [Cookbook!]!
    bookmarks: [RecipeBookmark!]!
  }

  type RecipeContributor {
    id: ID!
    name: String!
    image: String
  }

  type SavedRecipe {
    id: ID!
    title: String
    image: String
    cuisine: String
    preparationTime: Int
    author: RecipeContributor!
  }

  type SavedRecipeItem {
    recipeId: ID!
    recipe: SavedRecipe
  }

  type SavedRecipesPage {
    nodes: [SavedRecipeItem!]!
    endCursor: String
  }

  type RecipeReview {
    id: ID!
    recipeId: ID!
    rating: Int!
    text: String!
    hasPhoto: Boolean!
    author: RecipeContributor!
    createdAt: String!
    updatedAt: String!
  }

  type RecipeReviewsPage {
    nodes: [RecipeReview!]!
    totalCount: Int
    viewerReview: RecipeReview
    endCursor: ID
  }

  type RecipeReviewPhoto {
    mimeType: String!
    base64: String!
  }

  input RecipeReviewPhotoInput {
    mimeType: String!
    base64: String!
  }

  input RecipeReviewInput {
    rating: Int!
    text: String!
    "Leave out to keep the existing photo. Send null to remove it."
    photo: RecipeReviewPhotoInput
  }

  extend type Query {
    recipeLibrary: RecipeLibrary!
    savedRecipes(cookbookId: ID, search: String, after: String): SavedRecipesPage!
    recipeReviews(recipeId: ID!, after: ID): RecipeReviewsPage!
    recipeReviewPhoto(reviewId: ID!): RecipeReviewPhoto
  }

  extend type Mutation {
    createCookbook(name: String!): Cookbook!
    renameCookbook(id: ID!, name: String!): Cookbook!
    deleteCookbook(id: ID!): Boolean!
    saveRecipeBookmark(recipeId: ID!, cookbookIds: [ID!]!): RecipeBookmark!
    removeRecipeBookmark(recipeId: ID!): Boolean!
    importRecipeBookmarks(cookbookName: String!, recipeIds: [ID!]!): Int!
    saveRecipeReview(recipeId: ID!, input: RecipeReviewInput!): RecipeReview!
    deleteRecipeReview(recipeId: ID!): Boolean!
  }
`;

export function requireKitchenViewer(context: GraphQLContext) {
  if (!context.currentUser) throw kitchenError('Sign in to continue.', 'UNAUTHENTICATED');
  return context.currentUser.id;
}

export const recipeLibraryResolvers = {
  Query: {
    recipeLibrary: (_parent: unknown, _args: unknown, context: GraphQLContext) =>
      getRecipeLibrary(context.prisma, requireKitchenViewer(context)),
    savedRecipes: (_parent: unknown, args: Parameters<typeof getSavedRecipes>[2], context: GraphQLContext) =>
      getSavedRecipes(context.prisma, requireKitchenViewer(context), args),
    recipeReviews: (_parent: unknown, args: { recipeId: string; after?: string | null }, context: GraphQLContext) =>
      getRecipeReviews(context.prisma, args.recipeId, context.currentUser?.id, args.after),
    recipeReviewPhoto: (_parent: unknown, { reviewId }: { reviewId: string }, context: GraphQLContext) =>
      getReviewPhoto(context.prisma, reviewId, context.currentUser?.id),
  },
  Mutation: {
    createCookbook: (_parent: unknown, { name }: { name: string }, context: GraphQLContext) =>
      writeCookbook(context.prisma, requireKitchenViewer(context), name),
    renameCookbook: (_parent: unknown, { id, name }: { id: string; name: string }, context: GraphQLContext) =>
      writeCookbook(context.prisma, requireKitchenViewer(context), name, id),
    deleteCookbook: async (_parent: unknown, { id }: { id: string }, context: GraphQLContext) => {
      const { count } = await context.prisma.cookbook.deleteMany({ where: { id, userId: requireKitchenViewer(context) } });
      return Boolean(count);
    },
    saveRecipeBookmark: (_parent: unknown, { recipeId, cookbookIds }: { recipeId: string; cookbookIds: string[] }, context: GraphQLContext) =>
      setRecipeBookmark(context.prisma, requireKitchenViewer(context), recipeId, cookbookIds),
    removeRecipeBookmark: async (_parent: unknown, { recipeId }: { recipeId: string }, context: GraphQLContext) => {
      await context.prisma.recipeBookmark.deleteMany({ where: { recipeId, userId: requireKitchenViewer(context) } });
      return true;
    },
    importRecipeBookmarks: (_parent: unknown, { cookbookName, recipeIds }: { cookbookName: string; recipeIds: string[] }, context: GraphQLContext) =>
      importRecipeBookmarks(context.prisma, requireKitchenViewer(context), cookbookName, recipeIds),
    saveRecipeReview: (_parent: unknown, { recipeId, input }: { recipeId: string; input: Parameters<typeof saveRecipeReview>[3] }, context: GraphQLContext) =>
      saveRecipeReview(context.prisma, requireKitchenViewer(context), recipeId, input),
    deleteRecipeReview: async (_parent: unknown, { recipeId }: { recipeId: string }, context: GraphQLContext) => {
      await context.prisma.recipeReview.deleteMany({ where: { recipeId, userId: requireKitchenViewer(context) } });
      return true;
    },
  },
};

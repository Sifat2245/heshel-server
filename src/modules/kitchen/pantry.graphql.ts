import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireKitchenViewer } from './recipe-library.graphql.js';
import { addPantryItems, getPantry, getPantryMatches, removePantryItem, renamePantryItem } from './pantry.service.js';

export const pantryTypeDefs = `
  type PantryItem {
    id: ID!
    name: String!
  }

  enum PantryMatchMode {
    ALL
    READY
    FEW_MISSING
  }

  type PantryRecipeMatch {
    recipe: SavedRecipe!
    missing: [String!]!
    matchedCount: Int!
    totalCount: Int!
  }

  type PantryRecipeMatchesPage {
    nodes: [PantryRecipeMatch!]!
    endCursor: String
  }

  extend type Query {
    pantryItems: [PantryItem!]!
    pantryRecipeMatches(maxTime: Int, mode: PantryMatchMode, after: String): PantryRecipeMatchesPage!
  }

  extend type Mutation {
    addPantryItems(names: [String!]!): [PantryItem!]!
    renamePantryItem(id: ID!, name: String!): PantryItem!
    removePantryItem(id: ID!): Boolean!
  }
`;

export const pantryResolvers = {
  Query: {
    pantryItems: (_parent: unknown, _args: unknown, context: GraphQLContext) =>
      getPantry(context.prisma, requireKitchenViewer(context)),
    pantryRecipeMatches: (_parent: unknown, args: Parameters<typeof getPantryMatches>[2], context: GraphQLContext) =>
      getPantryMatches(context.prisma, requireKitchenViewer(context), args),
  },
  Mutation: {
    addPantryItems: (_parent: unknown, { names }: { names: string[] }, context: GraphQLContext) =>
      addPantryItems(context.prisma, requireKitchenViewer(context), names),
    renamePantryItem: (_parent: unknown, { id, name }: { id: string; name: string }, context: GraphQLContext) =>
      renamePantryItem(context.prisma, requireKitchenViewer(context), id, name),
    removePantryItem: (_parent: unknown, { id }: { id: string }, context: GraphQLContext) =>
      removePantryItem(context.prisma, requireKitchenViewer(context), id),
  },
};

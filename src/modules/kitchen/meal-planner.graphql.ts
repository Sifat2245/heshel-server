import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireKitchenViewer } from './recipe-library.graphql.js';
import {
  importDeviceMeals, plannerRecipes, readMealWeek, removeMeal, removeShoppingItem,
  saveMeal, saveShoppingItem, setShoppingCheck, setShoppingRecipe,
} from './meal-planner.service.js';

export const mealPlannerTypeDefs = `
  enum MealSlot { BREAKFAST LUNCH DINNER }
  enum MealShoppingKind { GENERATED MANUAL }

  type PlannerRecipe {
    id: ID!
    title: String
    image: String
    cuisine: String
    preparationTime: Int
    servings: Int
    author: RecipeContributor!
  }

  type MealPlannerRecipesPage {
    nodes: [PlannerRecipe!]!
    endCursor: String
  }

  type PlannedMeal {
    id: ID!
    date: String!
    slot: MealSlot!
    servings: Int!
    revision: Int!
    recipe: PlannerRecipe
  }

  type MealShoppingRow {
    id: ID
    key: String!
    text: String!
    checked: Boolean!
    kind: MealShoppingKind!
    sources: [String!]!
  }

  type MealShoppingRecipeSource {
    recipe: PlannerRecipe!
    servings: Int!
  }

  type MealPlanWeek {
    weekStart: String!
    timeZone: String
    meals: [PlannedMeal!]!
    shopping: [MealShoppingRow!]!
    addedRecipes: [MealShoppingRecipeSource!]!
  }

  input SaveMealInput {
    recipeId: ID!
    date: String!
    slot: MealSlot!
    servings: Int!
    timeZone: String!
    entryId: ID
    entryRevision: Int
    replaceId: ID
    replaceRevision: Int
  }

  input MealShoppingItemInput {
    id: ID
    createId: ID
    weekStart: String!
    timeZone: String!
    text: String!
  }

  input MealShoppingRecipeInput {
    recipeId: ID!
    weekStart: String!
    timeZone: String!
    servings: Int
  }

  input DeviceMealInput {
    localId: ID!
    recipeId: ID!
    date: String!
    slot: MealSlot!
    servings: Int!
  }

  input DeviceShoppingItemInput {
    localId: ID!
    text: String!
    checked: Boolean!
  }

  input MealPlanImportInput {
    weekStart: String!
    timeZone: String!
    meals: [DeviceMealInput!]!
    items: [DeviceShoppingItemInput!]!
  }

  type MealPlanImportResult {
    mealIds: [ID!]!
    itemIds: [ID!]!
  }

  extend type Query {
    mealPlanWeek(weekStart: String!): MealPlanWeek!
    mealPlannerRecipes(search: String, savedOnly: Boolean, after: String): MealPlannerRecipesPage!
  }

  extend type Mutation {
    savePlannedMeal(input: SaveMealInput!): Boolean!
    removePlannedMeal(id: ID!, revision: Int!): Boolean!
    saveMealShoppingItem(input: MealShoppingItemInput!): Boolean!
    removeMealShoppingItem(id: ID!): Boolean!
    setMealShoppingCheck(weekStart: String!, key: String!, checked: Boolean!): Boolean!
    setMealShoppingRecipe(input: MealShoppingRecipeInput!): Boolean!
    importDeviceMealPlan(input: MealPlanImportInput!): MealPlanImportResult!
  }
`;

export const mealPlannerResolvers = {
  Query: {
    mealPlanWeek: (_: unknown, { weekStart }: { weekStart: string }, context: GraphQLContext) =>
      readMealWeek(context.prisma, requireKitchenViewer(context), weekStart),
    mealPlannerRecipes: (_: unknown, args: Parameters<typeof plannerRecipes>[2], context: GraphQLContext) =>
      plannerRecipes(context.prisma, requireKitchenViewer(context), args),
  },
  Mutation: {
    savePlannedMeal: (_: unknown, { input }: { input: Parameters<typeof saveMeal>[2] }, context: GraphQLContext) =>
      saveMeal(context.prisma, requireKitchenViewer(context), input),
    removePlannedMeal: (_: unknown, { id, revision }: { id: string; revision: number }, context: GraphQLContext) =>
      removeMeal(context.prisma, requireKitchenViewer(context), id, revision),
    saveMealShoppingItem: (_: unknown, { input }: { input: Parameters<typeof saveShoppingItem>[2] }, context: GraphQLContext) =>
      saveShoppingItem(context.prisma, requireKitchenViewer(context), input),
    removeMealShoppingItem: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      removeShoppingItem(context.prisma, requireKitchenViewer(context), id),
    setMealShoppingCheck: (_: unknown, { weekStart, key, checked }: { weekStart: string; key: string; checked: boolean }, context: GraphQLContext) =>
      setShoppingCheck(context.prisma, requireKitchenViewer(context), weekStart, key, checked),
    setMealShoppingRecipe: (_: unknown, { input }: { input: Parameters<typeof setShoppingRecipe>[2] }, context: GraphQLContext) =>
      setShoppingRecipe(context.prisma, requireKitchenViewer(context), input),
    importDeviceMealPlan: (_: unknown, { input }: { input: Parameters<typeof importDeviceMeals>[2] }, context: GraphQLContext) =>
      importDeviceMeals(context.prisma, requireKitchenViewer(context), input),
  },
};

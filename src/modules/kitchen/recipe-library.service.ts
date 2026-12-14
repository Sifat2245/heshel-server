import { GraphQLError } from 'graphql';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { visiblePosts } from '../posts/post-visibility.js';

const pageSize = 24;
const person = { id: true, name: true, image: true } satisfies Prisma.UserSelect;
export const recipeSummary = {
  id: true, title: true, image: true, images: true, cuisine: true,
  preparationTime: true, author: { select: person },
} satisfies Prisma.PostSelect;

export function kitchenError(message: string, code = 'BAD_USER_INPUT') {
  return new GraphQLError(message, { extensions: { code } });
}

export function recipeAccess(viewerId?: string): Prisma.PostWhereInput {
  return { ...visiblePosts(viewerId), postType: 'RECIPE' };
}

export async function requireRecipe(db: Prisma.TransactionClient, recipeId: string, viewerId: string) {
  const recipe = await db.post.findFirst({
    where: { id: recipeId, ...recipeAccess(viewerId) },
    select: { id: true, isCommentDisabled: true },
  });
  if (!recipe) throw kitchenError('This recipe is unavailable.', 'NOT_FOUND');
  return recipe;
}

const cookbookFields = { id: true, name: true } as const;

export async function getRecipeLibrary(db: PrismaClient, userId: string) {
  const [cookbooks, bookmarks] = await Promise.all([
    db.cookbook.findMany({
      where: { userId },
      select: cookbookFields,
      orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
    }),
    db.recipeBookmark.findMany({
      where: { userId },
      select: { recipeId: true, entries: { select: { cookbookId: true } } },
    }),
  ]);
  return {
    cookbooks,
    bookmarks: bookmarks.map(({ recipeId, entries }) => ({
      recipeId, cookbookIds: entries.map(({ cookbookId }) => cookbookId),
    })),
  };
}

function bookmarkBoundary(after?: string | null): Prisma.RecipeBookmarkWhereInput {
  if (!after) return {};
  const [value, recipeId] = after.split('|');
  const createdAt = new Date(value);
  if (!recipeId || Number.isNaN(createdAt.getTime()) || createdAt.toISOString() + '|' + recipeId !== after) {
    throw kitchenError('Invalid recipe page cursor.');
  }
  return { OR: [{ createdAt: { lt: createdAt } }, { createdAt, recipeId: { lt: recipeId } }] };
}

export async function getSavedRecipes(
  db: PrismaClient,
  userId: string,
  args: { cookbookId?: string | null; search?: string | null; after?: string | null },
) {
  const term = args.search?.trim().slice(0, 120);
  const contains = term ? { contains: term, mode: 'insensitive' as const } : undefined;
  const visibility = recipeAccess(userId);
  const rows = await db.recipeBookmark.findMany({
    where: {
      userId,
      ...bookmarkBoundary(args.after),
      ...(args.cookbookId ? { entries: { some: { cookbookId: args.cookbookId } } } : {}),
      ...(contains ? { recipe: {
        ...visibility,
        OR: [{ title: contains }, { cuisine: contains }, { author: { name: contains } }],
      } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { recipeId: 'desc' }],
    take: pageSize + 1,
    select: { recipeId: true, createdAt: true },
  });
  const page = rows.slice(0, pageSize);
  const recipes = page.length ? await db.post.findMany({
    where: { ...visibility, id: { in: page.map(({ recipeId }) => recipeId) } },
    select: recipeSummary,
  }) : [];
  const byId = new Map(recipes.map(({ images, ...recipe }) => [
    recipe.id, { ...recipe, image: recipe.image || images[0] || null },
  ]));
  const last = page.at(-1);
  return {
    nodes: page.map(({ recipeId }) => ({ recipeId, recipe: byId.get(recipeId) ?? null })),
    endCursor: rows.length > pageSize && last ? last.createdAt.toISOString() + '|' + last.recipeId : null,
  };
}

function cookbookName(input: string) {
  const name = input.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 45) throw kitchenError('Enter a cookbook name between 1 and 45 characters.');
  return { name, nameKey: name.normalize('NFKC').toLowerCase() };
}

export async function writeCookbook(db: PrismaClient, userId: string, input: string, id?: string) {
  const data = cookbookName(input);
  try {
    return id
      ? await db.cookbook.update({ where: { id_userId: { id, userId } }, data, select: cookbookFields })
      : await db.cookbook.create({ data: { ...data, userId }, select: cookbookFields });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P2002') throw kitchenError('You already have a cookbook with this name.');
    if (code === 'P2025') throw kitchenError('Cookbook not found.', 'NOT_FOUND');
    throw error;
  }
}

export async function setRecipeBookmark(db: PrismaClient, userId: string, recipeId: string, input: string[]) {
  const cookbookIds = [...new Set(input)].sort();
  return db.$transaction(async (tx) => {
    await requireRecipe(tx, recipeId, userId);
    if (cookbookIds.length && await tx.cookbook.count({ where: { userId, id: { in: cookbookIds } } }) !== cookbookIds.length) {
      throw kitchenError('One of these cookbooks is unavailable.');
    }

    const key = { userId, recipeId };
    // The upsert locks the bookmark row while its collection memberships are replaced.
    await tx.recipeBookmark.upsert({
      where: { userId_recipeId: key },
      create: key,
      update: { updatedAt: new Date() },
      select: { recipeId: true },
    });
    await tx.cookbookEntry.deleteMany({ where: { ...key, cookbookId: { notIn: cookbookIds } } });
    if (cookbookIds.length) {
      await tx.cookbookEntry.createMany({
        data: cookbookIds.map((cookbookId) => ({ ...key, cookbookId })),
        skipDuplicates: true,
      });
    }
    return { recipeId, cookbookIds };
  });
}

export async function importRecipeBookmarks(db: PrismaClient, userId: string, name: string, ids: string[]) {
  const cookbook = cookbookName(name);
  const recipeIds = [...new Set(ids)];
  if (recipeIds.length > 100) throw kitchenError('Import up to 100 recipes at a time.');

  return db.$transaction(async (tx) => {
    const recipes = await tx.post.findMany({
      where: { id: { in: recipeIds }, ...recipeAccess(userId) },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const { id: cookbookId } = await tx.cookbook.upsert({
      where: { userId_nameKey: { userId, nameKey: cookbook.nameKey } },
      create: { ...cookbook, userId },
      update: { nameKey: cookbook.nameKey },
      select: { id: true },
    });
    if (recipes.length) {
      const bookmarks = recipes.map(({ id: recipeId }) => ({ userId, recipeId }));
      await tx.recipeBookmark.createMany({ data: bookmarks, skipDuplicates: true });
      await tx.cookbookEntry.createMany({
        data: bookmarks.map((bookmark) => ({ ...bookmark, cookbookId })),
        skipDuplicates: true,
      });
    }
    return recipes.length;
  });
}

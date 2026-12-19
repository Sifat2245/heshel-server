import { createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { kitchenError, recipeAccess, recipeSummary } from './recipe-library.service.js';

const itemFields = { id: true, name: true } as const;
const pageSize = 12;
const candidateBatchSize = 48;

export function getPantry(db: PrismaClient, userId: string) {
  return db.pantryItem.findMany({
    where: { userId },
    select: itemFields,
    orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
  });
}

async function normalizeNames(db: PrismaClient, inputs: string[]) {
  const names = [...new Set(inputs.map((name) => name.trim().replace(/\s+/g, ' ')))];
  if (!names.length || names.some((name) => !name || Array.from(name).length > 80)) {
    throw kitchenError('Enter ingredient names between 1 and 80 characters.');
  }
  const rows = await db.$queryRaw<{ name: string; nameKey: string }[]>`
    SELECT DISTINCT ON (normalized.key) normalized.name, normalized.key AS "nameKey"
    FROM (
      SELECT name, ordinal, pantry_ingredient_key(name) AS key
      FROM unnest(ARRAY[${Prisma.join(names)}]::text[]) WITH ORDINALITY AS input(name, ordinal)
    ) normalized
    ORDER BY normalized.key, normalized.ordinal
  `;
  if (rows.some(({ nameKey }) => !nameKey)) throw kitchenError('Enter an ingredient name.');
  return rows;
}

export async function addPantryItems(db: PrismaClient, userId: string, names: string[]) {
  if (names.length > 100) throw kitchenError('Add up to 100 ingredients at a time.');
  const rows = await normalizeNames(db, names);
  return db.$transaction(async (tx) => {
    await tx.pantryItem.createMany({ data: rows.map((row) => ({ userId, ...row })), skipDuplicates: true });
    return tx.pantryItem.findMany({
      where: { userId, nameKey: { in: rows.map(({ nameKey }) => nameKey) } },
      select: itemFields,
    });
  });
}

export async function renamePantryItem(db: PrismaClient, userId: string, id: string, name: string) {
  const [ingredient] = await normalizeNames(db, [name]);
  try {
    return await db.pantryItem.update({ where: { id, userId }, data: ingredient, select: itemFields });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') throw kitchenError('This ingredient is already in your pantry.');
      if (error.code === 'P2025') throw kitchenError('This ingredient is unavailable.', 'NOT_FOUND');
    }
    throw error;
  }
}

export async function removePantryItem(db: PrismaClient, userId: string, id: string) {
  await db.pantryItem.deleteMany({ where: { id, userId } });
  return true;
}

type Rank = { id: string; missingCount: number; matchedCount: number };
type Candidate = Rank & { missing: string[] };
type MatchMode = 'ALL' | 'READY' | 'FEW_MISSING';
type MatchOptions = { maxTime?: number | null; mode?: MatchMode | null; after?: string | null };

function readCursor(after: string | null | undefined, signature: string): Rank | null {
  if (!after) return null;
  try {
    if (after.length > 512) throw new Error();
    const value = JSON.parse(Buffer.from(after, 'base64url').toString()) as Rank & { signature: string };
    if (value.signature === signature && typeof value.id === 'string'
      && Number.isInteger(value.missingCount) && value.missingCount >= 0
      && Number.isInteger(value.matchedCount) && value.matchedCount > 0) return value;
  } catch {
    // Treat malformed and out-of-date cursors the same.
  }
  throw kitchenError('Your pantry changed. Refresh the recipe matches.', 'PANTRY_PAGE_EXPIRED');
}

function findCandidates(db: PrismaClient, keys: string[], maxTime: number | null, mode: MatchMode, after: Rank | null) {
  const pantry = Prisma.sql`ARRAY[${Prisma.join(keys)}]::text[]`;
  const timeFilter = maxTime
    ? Prisma.sql`AND p."preparationTime" > 0 AND p."preparationTime" <= ${maxTime}`
    : Prisma.empty;
  const matchFilter = mode === 'READY'
    ? Prisma.sql`AND "missingCount" = 0`
    : mode === 'FEW_MISSING' ? Prisma.sql`AND "missingCount" BETWEEN 1 AND 2` : Prisma.empty;
  const boundary = after
    ? Prisma.sql`AND ("missingCount", -"matchedCount", id) > (${after.missingCount}, ${-after.matchedCount}, ${after.id})`
    : Prisma.empty;
  return db.$queryRaw<Candidate[]>`
    WITH ranked AS (
      SELECT p.id, p."ingredients", p."pantryIngredientKeys", score."matchedCount",
          cardinality(p."pantryIngredientKeys") - score."matchedCount" AS "missingCount"
      FROM "Post" p
      JOIN "User" author ON author.id = p."authorId"
        AND author.status = 'ACTIVE' AND author."deletedAt" IS NULL
      CROSS JOIN LATERAL (
        SELECT count(*)::integer AS "matchedCount"
        FROM unnest(p."pantryIngredientKeys") AS ingredient(key)
        WHERE ingredient.key = ANY(${pantry})
      ) score
      WHERE p."postType" = 'RECIPE' AND p.status = 'PUBLISHED' AND p."deletedAt" IS NULL
        AND p."pantryIngredientKeys" && ${pantry}
        ${timeFilter}
    ), page AS (
      SELECT * FROM ranked
      WHERE "matchedCount" > 0 ${matchFilter} ${boundary}
      ORDER BY "missingCount", "matchedCount" DESC, id
      LIMIT ${candidateBatchSize}
    )
    SELECT id, "matchedCount", "missingCount", ARRAY(
      SELECT label
      FROM unnest(pantry_ingredient_labels(page."ingredients"), page."pantryIngredientKeys")
        WITH ORDINALITY AS ingredient(label, key, ordinal)
      WHERE ingredient.key <> ALL(${pantry})
      ORDER BY ingredient.ordinal
    ) AS missing
    FROM page
    ORDER BY "missingCount", "matchedCount" DESC, id
  `;
}

export async function getPantryMatches(db: PrismaClient, userId: string, options: MatchOptions) {
  const maxTime = options.maxTime ?? null;
  const mode = options.mode ?? 'ALL';
  if (maxTime !== null && maxTime < 1) throw kitchenError('Choose a positive cooking time.');
  const pantry = await db.pantryItem.findMany({
    where: { userId },
    select: { nameKey: true },
    orderBy: { nameKey: 'asc' },
  });
  if (!pantry.length) return { nodes: [], endCursor: null };
  const keys = pantry.map(({ nameKey }) => nameKey);
  const signature = createHash('sha256').update(JSON.stringify([userId, keys, maxTime, mode])).digest('base64url');
  let boundary = readCursor(options.after, signature);
  const nodes = [];
  for (;;) {
    const candidates = await findCandidates(db, keys, maxTime, mode, boundary);
    if (!candidates.length) break;

    // Apply the shared visibility policy to every candidate before returning a page.
    const recipes = await db.post.findMany({
      where: {
        ...recipeAccess(userId),
        id: { in: candidates.map(({ id }) => id) },
        hiddenBy: { none: { userId } },
      },
      select: recipeSummary,
    });
    const byId = new Map(recipes.map(({ images, ...recipe }) => [
      recipe.id, { ...recipe, image: recipe.image || images[0] || null },
    ]));
    for (const { id, missing, missingCount, matchedCount } of candidates) {
      const recipe = byId.get(id);
      if (recipe) nodes.push({ recipe, missing, missingCount, matchedCount, totalCount: missingCount + matchedCount });
      if (nodes.length > pageSize) break;
    }
    if (nodes.length > pageSize || candidates.length < candidateBatchSize) break;
    boundary = candidates[candidates.length - 1];
  }

  const page = nodes.slice(0, pageSize);
  const last = page.at(-1);
  return {
    nodes: page,
    endCursor: last && nodes.length > pageSize
      ? Buffer.from(JSON.stringify({ signature, id: last.recipe.id, missingCount: last.missingCount, matchedCount: last.matchedCount })).toString('base64url')
      : null,
  };
}

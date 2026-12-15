import { createHash } from 'node:crypto';
import type { MealSlot, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { kitchenError, recipeAccess, recipeSummary, requireRecipe } from './recipe-library.service.js';
import { plannerIngredientText, shoppingRows } from './meal-shopping.js';

type Database = Prisma.TransactionClient;
type MealInput = { recipeId: string; date: string; slot: MealSlot; servings: number };
type SaveMealInput = MealInput & {
  timeZone: string;
  entryId?: string | null;
  entryRevision?: number | null;
  replaceId?: string | null;
  replaceRevision?: number | null;
};
type DeviceMeal = MealInput & { localId: string };
type DeviceItem = { localId: string; text: string; checked: boolean };

const stalePlan = () => kitchenError('This meal changed. Refresh the week and try again.', 'MEAL_PLAN_CONFLICT');
const dateString = (value: Date) => value.toISOString().slice(0, 10);
const recipeFields = { ...recipeSummary, servings: true } satisfies Prisma.PostSelect;
const picks = { ...recipeFields, ingredients: true, updatedAt: true } satisfies Prisma.PostSelect;

export function calendarDate(text: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw kitchenError('Choose a valid calendar date.');
  const date = new Date(text + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || dateString(date) !== text || date.getUTCFullYear() === 0) {
    throw kitchenError('Choose a valid calendar date.');
  }
  return date;
}

export function weekFor(date: Date) {
  const start = new Date(date);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  return start;
}

function monday(text: string) {
  const date = calendarDate(text);
  if (date.getUTCDay() !== 1) throw kitchenError('Choose the Monday of a planning week.');
  return date;
}
function timezone(timeZone: string) {
  try { return new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone; }
  catch { throw kitchenError('Choose a valid time zone.'); }
}
function servingCount(servings: number) {
  if (!Number.isInteger(servings) || servings < 1 || servings > 24) throw kitchenError('Choose between 1 and 24 servings.');
  return servings;
}
function itemName(input: string) {
  const text = input.trim().replace(/\s+/gu, ' ');
  if (!text || Array.from(text).length > 120) throw kitchenError('Enter a shopping item between 1 and 120 characters.');
  return text;
}
const manualKey = (id: string) => 'manual:' + id;

function writePlan<T>(db: PrismaClient, userId: string, write: (tx: Database) => Promise<T>) {
  return db.$transaction(async (tx) => {
    // Serialize planner writes per account, including moves between two weeks.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    return write(tx);
  }, { maxWait: 10_000, timeout: 15_000 });
}

function ensurePlan(db: Database, userId: string, weekStart: Date, timeZone: string) {
  return db.mealPlan.upsert({
    where: { userId_weekStart: { userId, weekStart } },
    create: { userId, weekStart, timeZone },
    update: {},
    select: { id: true },
  });
}

function displayRecipe(recipe: Prisma.PostGetPayload<{ select: typeof recipeFields }>) {
  return {
    id: recipe.id, title: recipe.title, image: recipe.image || recipe.images[0] || null,
    cuisine: recipe.cuisine, preparationTime: recipe.preparationTime, servings: recipe.servings, author: recipe.author,
  };
}

export async function readMealWeek(db: Database, userId: string, start: string) {
  const weekStart = monday(start);
  const plan = await db.mealPlan.findUnique({
    where: { userId_weekStart: { userId, weekStart } },
    include: {
      entries: { orderBy: [{ date: 'asc' }, { slot: 'asc' }] },
      manual: { orderBy: { id: 'asc' } },
      recipes: { orderBy: { recipeId: 'asc' } },
      checks: { select: { key: true } },
    },
  });
  if (!plan) return { weekStart: start, timeZone: null, meals: [], shopping: [], addedRecipes: [] };
  const ids = [...new Set([...plan.entries, ...plan.recipes].flatMap(({ recipeId }) => recipeId ? [recipeId] : []))];
  const recipes = ids.length ? await db.post.findMany({
    where: { ...recipeAccess(userId), id: { in: ids } },
    select: picks,
  }) : [];
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const meals = plan.entries.map(({ id, date, slot, servings, revision, recipeId }) => {
    const recipe = recipeId && byId.get(recipeId);
    return { id, date: dateString(date), slot, servings, revision, recipe: recipe ? displayRecipe(recipe) : null };
  });
  const addedRecipes = plan.recipes.flatMap(({ recipeId, servings }) => {
    const recipe = byId.get(recipeId);
    return recipe ? [{ recipe: displayRecipe(recipe), servings }] : [];
  });
  const mealSources = plan.entries.map((entry) => ({ ...entry, sourceId: 'meal:' + entry.id }));
  const directSources = plan.recipes.map((entry) => ({ ...entry, sourceId: 'recipe:' + entry.id }));
  const sources = [...mealSources, ...directSources].flatMap(({ recipeId, servings, revision, sourceId }) => {
    const recipe = recipeId && byId.get(recipeId);
    return recipe ? [{
      id: sourceId,
      revision: revision + ':' + recipe.updatedAt.toISOString(),
      label: `${recipe.title || 'Recipe'} · serves ${servings}`,
      factor: servings / (recipe.servings && recipe.servings > 0 ? recipe.servings : 2),
      ingredients: plannerIngredientText(recipe.ingredients),
    }] : [];
  });
  const checks = new Set(plan.checks.map(({ key }) => key));
  const shopping = [
    ...shoppingRows(sources).map((item) => ({ ...item, id: null, checked: checks.has(item.key) })),
    ...plan.manual.map(({ id, text }) => ({ id, key: manualKey(id), text, sources: [], kind: 'MANUAL' as const, checked: checks.has(manualKey(id)) })),
  ];
  return { weekStart: start, timeZone: plan.timeZone, meals, shopping, addedRecipes };
}

export async function plannerRecipes(db: Database, userId: string, args: { search?: string | null; savedOnly?: boolean | null; after?: string | null }) {
  const search = args.search?.trim().slice(0, 100);
  const contains = search ? { contains: search, mode: 'insensitive' as const } : undefined;
  const pageSize = 18;
  const rows = await db.post.findMany({
    where: {
      ...recipeAccess(userId),
      hiddenBy: { none: { userId } },
      ...(contains ? { OR: [{ title: contains }, { cuisine: contains }, { author: { name: contains } }] } : {}),
      ...(args.savedOnly ? { recipeBookmarks: { some: { userId } } } : {}),
      ...(args.after ? { id: { lt: args.after } } : {}),
    },
    select: recipeFields,
    orderBy: { id: 'desc' },
    take: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  return { nodes: page.map(displayRecipe), endCursor: rows.length > pageSize ? page.at(-1)?.id : null };
}

export function saveMeal(db: PrismaClient, userId: string, input: SaveMealInput) {
  const date = calendarDate(input.date);
  const zone = timezone(input.timeZone);
  const servings = servingCount(input.servings);
  return writePlan(db, userId, async (tx) => {
    await requireRecipe(tx, input.recipeId, userId);
    const editing = input.entryId ? await tx.mealPlanEntry.findFirst({
      where: { id: input.entryId, plan: { userId } },
    }) : null;
    if (input.entryId && (!editing || editing.revision !== input.entryRevision)) throw stalePlan();
    const plan = await ensurePlan(tx, userId, weekFor(date), zone);
    const destination = await tx.mealPlanEntry.findUnique({
      where: { planId_date_slot: { planId: plan.id, date, slot: input.slot } },
    });
    const occupied = destination && destination.id !== editing?.id;
    if (occupied && (destination.id !== input.replaceId || destination.revision !== input.replaceRevision)) {
      throw kitchenError('That meal slot already has a recipe. Review the replacement and try again.', 'MEAL_SLOT_OCCUPIED');
    }
    if (!occupied && input.replaceId) throw stalePlan();
    const data = { planId: plan.id, date, slot: input.slot, recipeId: input.recipeId, servings };
    if (editing && !occupied && editing.planId === plan.id && dateString(editing.date) === input.date
      && editing.slot === input.slot && editing.recipeId === input.recipeId && editing.servings === servings) return true;
    if (occupied) await tx.mealPlanEntry.delete({ where: { id: destination.id } });
    if (editing) await tx.mealPlanEntry.update({ where: { id: editing.id }, data: { ...data, revision: { increment: 1 } } });
    else await tx.mealPlanEntry.create({ data });
    return true;
  });
}

export function removeMeal(db: PrismaClient, userId: string, id: string, revision: number) {
  return writePlan(db, userId, async (tx) => {
    const { count } = await tx.mealPlanEntry.deleteMany({ where: { id, revision, plan: { userId } } });
    if (!count) throw stalePlan();
    return true;
  });
}

export function saveShoppingItem(db: PrismaClient, userId: string, input: {
  id?: string | null; createId?: string | null; weekStart: string; timeZone: string; text: string;
}) {
  const week = monday(input.weekStart);
  const zone = timezone(input.timeZone);
  const text = itemName(input.text);
  const { createId } = input;
  if (createId != null && (input.id != null || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(createId))) {
    throw kitchenError('The new shopping item has an invalid ID.');
  }
  return writePlan(db, userId, async (tx) => {
    if (input.id) {
      const item = await tx.mealShoppingItem.findFirst({ where: { id: input.id, plan: { userId, weekStart: week } } });
      if (!item) throw kitchenError('That shopping item is unavailable.', 'NOT_FOUND');
      if (item.text !== text) {
        await tx.mealShoppingItem.update({ where: { id: item.id }, data: { text } });
        await tx.mealShoppingCheck.deleteMany({ where: { planId: item.planId, key: manualKey(item.id) } });
      }
    } else {
      const plan = await ensurePlan(tx, userId, week, zone);
      if (createId) {
        const existing = await tx.mealShoppingItem.findUnique({ where: { id: createId }, select: { planId: true } });
        if (existing?.planId === plan.id) return true;
        if (existing) throw kitchenError('Couldn’t add the shopping item. Try again.');
      }
      await tx.mealShoppingItem.create({ data: { id: createId ?? undefined, planId: plan.id, text } });
    }
    return true;
  });
}

export function removeShoppingItem(db: PrismaClient, userId: string, id: string) {
  return writePlan(db, userId, async (tx) => {
    const item = await tx.mealShoppingItem.findFirst({ where: { id, plan: { userId } }, select: { planId: true } });
    if (item) {
      await tx.mealShoppingItem.delete({ where: { id } });
      await tx.mealShoppingCheck.deleteMany({ where: { planId: item.planId, key: manualKey(id) } });
    }
    return true;
  });
}

export function setShoppingCheck(db: PrismaClient, userId: string, start: string, key: string, checked: boolean) {
  const week = monday(start);
  return writePlan(db, userId, async (tx) => {
    const plan = await tx.mealPlan.findUnique({ where: { userId_weekStart: { userId, weekStart: week } }, select: { id: true } });
    if (!plan) throw stalePlan();
    const staleList = () => kitchenError('This shopping list changed. Refresh it and try again.', 'MEAL_PLAN_CONFLICT');
    if (key.startsWith('manual:')) {
      const item = await tx.mealShoppingItem.findFirst({
        where: { id: key.slice('manual:'.length), planId: plan.id }, select: { id: true },
      });
      if (!item) throw staleList();
    } else {
      const { shopping } = await readMealWeek(tx, userId, start);
      if (!shopping.some((item) => item.key === key)) throw staleList();
      await tx.mealShoppingCheck.deleteMany({ where: { planId: plan.id, key: { notIn: shopping.map((item) => item.key) } } });
    }
    if (checked) {
      await tx.mealShoppingCheck.createMany({ data: [{ planId: plan.id, key }], skipDuplicates: true });
    } else {
      await tx.mealShoppingCheck.deleteMany({ where: { planId: plan.id, key } });
    }
    return true;
  });
}

export function setShoppingRecipe(db: PrismaClient, userId: string, input: { recipeId: string; weekStart: string; timeZone: string; servings?: number | null }) {
  const week = monday(input.weekStart);
  const zone = timezone(input.timeZone);
  const servings = input.servings == null ? null : servingCount(input.servings);
  return writePlan(db, userId, async (tx) => {
    if (servings === null) {
      await tx.mealShoppingRecipe.deleteMany({ where: { recipeId: input.recipeId, plan: { userId, weekStart: week } } });
      return true;
    }

    const recipe = await tx.post.findFirst({ where: { ...recipeAccess(userId), id: input.recipeId }, select: { ingredients: true } });
    if (!plannerIngredientText(recipe?.ingredients).length) throw kitchenError('This recipe has no available ingredients to add.');
    const plan = await ensurePlan(tx, userId, week, zone);
    const where = { planId_recipeId: { planId: plan.id, recipeId: input.recipeId } };
    const current = await tx.mealShoppingRecipe.findUnique({ where });
    if (current?.servings !== servings) {
      await tx.mealShoppingRecipe.upsert({
        where, create: { planId: plan.id, recipeId: input.recipeId, servings },
        update: { servings, revision: { increment: 1 } },
      });
    }
    return true;
  });
}

export function importDeviceMeals(db: PrismaClient, userId: string, input: { timeZone: string; weekStart: string; meals: DeviceMeal[]; items: DeviceItem[] }) {
  const zone = timezone(input.timeZone);
  const start = monday(input.weekStart);
  if (input.meals.length + input.items.length > 60) throw kitchenError('Import up to 60 entries at a time.');
  const meals = input.meals.map((meal) => ({ ...meal, day: calendarDate(meal.date), servings: servingCount(meal.servings) }));
  const items = input.items.map((item) => ({
    ...item,
    text: itemName(item.text),
    id: 'import-' + createHash('sha256').update(JSON.stringify([userId, item.localId])).digest('base64url'),
  }));
  return writePlan(db, userId, async (tx) => {
    const ids = [...new Set(meals.map(({ recipeId }) => recipeId))];
    const permitted = new Set((ids.length ? await tx.post.findMany({
      where: { ...recipeAccess(userId), id: { in: ids } }, select: { id: true },
    }) : []).map(({ id }) => id));
    const eligible = meals.filter(({ recipeId }) => permitted.has(recipeId));
    const starts = [...new Set([...eligible.map(({ day }) => dateString(weekFor(day))), ...(items.length ? [input.weekStart] : [])])];
    if (!starts.length) return { mealIds: [], itemIds: [] };
    const weeks = starts.map(calendarDate);
    await tx.mealPlan.createMany({ data: weeks.map((weekStart) => ({ userId, weekStart, timeZone: zone })), skipDuplicates: true });
    const plans = await tx.mealPlan.findMany({ where: { userId, weekStart: { in: weeks } }, select: { id: true, weekStart: true } });
    const byStart = new Map(plans.map((plan) => [dateString(plan.weekStart), plan.id]));
    const slotKey = (planId: string, date: Date, slot: MealSlot) => JSON.stringify([planId, dateString(date), slot]);
    const existingMeals = await tx.mealPlanEntry.findMany({ where: { planId: { in: plans.map(({ id }) => id) } } });
    const slots = new Map(existingMeals.map((meal) => [slotKey(meal.planId, meal.date, meal.slot), { recipeId: meal.recipeId, servings: meal.servings }]));
    const mealRows = [];
    const mealIds: string[] = [];
    for (const meal of eligible) {
      const planId = byStart.get(dateString(weekFor(meal.day)))!;
      const key = slotKey(planId, meal.day, meal.slot);
      const existing = slots.get(key);
      if (existing && (existing.servings !== meal.servings || existing.recipeId !== meal.recipeId)) continue;
      if (!existing) {
        const row = { planId, date: meal.day, slot: meal.slot, servings: meal.servings, recipeId: meal.recipeId };
        mealRows.push(row);
        slots.set(key, row);
      }
      mealIds.push(meal.localId);
    }
    if (mealRows.length) await tx.mealPlanEntry.createMany({ data: mealRows });

    const itemIds = items.map(({ localId }) => localId);
    if (items.length) {
      const planId = byStart.get(dateString(start))!;
      const existing = new Set((await tx.mealShoppingItem.findMany({
        where: { id: { in: items.map(({ id }) => id) }, plan: { userId } }, select: { id: true },
      })).map(({ id }) => id));
      const fresh = [...new Map(items.filter(({ id }) => !existing.has(id)).map((item) => [item.id, item])).values()];
      if (fresh.length) {
        await tx.mealShoppingItem.createMany({ data: fresh.map(({ id, text }) => ({ id, planId, text })) });
        await tx.mealShoppingCheck.createMany({
          data: fresh.filter(({ checked }) => checked).map(({ id }) => ({ planId, key: manualKey(id) })),
        });
      }
    }
    return { mealIds, itemIds };
  });
}

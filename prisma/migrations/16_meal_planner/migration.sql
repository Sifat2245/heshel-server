BEGIN;

CREATE TYPE "MealSlot" AS ENUM ('BREAKFAST', 'LUNCH', 'DINNER');

CREATE TABLE "MealPlan" (
    "id" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "weekStart" DATE NOT NULL CHECK (EXTRACT(ISODOW FROM "weekStart") = 1),
    "timeZone" TEXT NOT NULL
);
CREATE UNIQUE INDEX "MealPlan_userId_weekStart_key" ON "MealPlan"("userId", "weekStart");

CREATE TABLE "MealPlanEntry" (
    "id" TEXT PRIMARY KEY,
    "planId" TEXT NOT NULL REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "date" DATE NOT NULL,
    "slot" "MealSlot" NOT NULL,
    "recipeId" TEXT REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "servings" INTEGER NOT NULL CHECK ("servings" BETWEEN 1 AND 24),
    "revision" INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX "MealPlanEntry_planId_date_slot_key" ON "MealPlanEntry"("planId", "date", "slot");
CREATE INDEX "MealPlanEntry_recipeId_idx" ON "MealPlanEntry"("recipeId");

CREATE TABLE "MealShoppingItem" (
    "id" TEXT PRIMARY KEY,
    "planId" TEXT NOT NULL REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "text" TEXT NOT NULL
);
CREATE INDEX "MealShoppingItem_planId_idx" ON "MealShoppingItem"("planId");

CREATE TABLE "MealShoppingRecipe" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "recipeId" TEXT NOT NULL REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "servings" INTEGER NOT NULL CHECK ("servings" BETWEEN 1 AND 24),
    "revision" INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY ("planId", "recipeId")
);
CREATE UNIQUE INDEX "MealShoppingRecipe_id_key" ON "MealShoppingRecipe"("id");
CREATE INDEX "MealShoppingRecipe_recipeId_idx" ON "MealShoppingRecipe"("recipeId");

CREATE TABLE "MealShoppingCheck" (
    "planId" TEXT NOT NULL REFERENCES "MealPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "key" TEXT NOT NULL,
    PRIMARY KEY ("planId", "key")
);

COMMIT;

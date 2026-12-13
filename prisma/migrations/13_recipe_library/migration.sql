-- CreateTable
CREATE TABLE "RecipeBookmark" (
    "userId" TEXT NOT NULL,
    "recipeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecipeBookmark_pkey" PRIMARY KEY ("userId","recipeId")
);

-- CreateTable
CREATE TABLE "Cookbook" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,

    CONSTRAINT "Cookbook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CookbookEntry" (
    "cookbookId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipeId" TEXT NOT NULL,

    CONSTRAINT "CookbookEntry_pkey" PRIMARY KEY ("cookbookId","userId","recipeId")
);

-- CreateTable
CREATE TABLE "RecipeReview" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipeId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecipeReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecipeReviewPhoto" (
    "reviewId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,

    CONSTRAINT "RecipeReviewPhoto_pkey" PRIMARY KEY ("reviewId")
);

-- CreateIndex
CREATE INDEX "RecipeBookmark_recipeId_idx" ON "RecipeBookmark"("recipeId");

-- CreateIndex
CREATE INDEX "RecipeBookmark_userId_createdAt_recipeId_idx" ON "RecipeBookmark"("userId", "createdAt", "recipeId");

-- CreateIndex
CREATE UNIQUE INDEX "Cookbook_id_userId_key" ON "Cookbook"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Cookbook_userId_nameKey_key" ON "Cookbook"("userId", "nameKey");

-- CreateIndex
CREATE INDEX "CookbookEntry_userId_recipeId_idx" ON "CookbookEntry"("userId", "recipeId");

-- CreateIndex
CREATE INDEX "RecipeReview_recipeId_id_idx" ON "RecipeReview"("recipeId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RecipeReview_userId_recipeId_key" ON "RecipeReview"("userId", "recipeId");

-- AddForeignKey
ALTER TABLE "RecipeBookmark" ADD CONSTRAINT "RecipeBookmark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeBookmark" ADD CONSTRAINT "RecipeBookmark_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cookbook" ADD CONSTRAINT "Cookbook_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CookbookEntry" ADD CONSTRAINT "CookbookEntry_cookbookId_userId_fkey" FOREIGN KEY ("cookbookId", "userId") REFERENCES "Cookbook"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CookbookEntry" ADD CONSTRAINT "CookbookEntry_userId_recipeId_fkey" FOREIGN KEY ("userId", "recipeId") REFERENCES "RecipeBookmark"("userId", "recipeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeReview" ADD CONSTRAINT "RecipeReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeReview" ADD CONSTRAINT "RecipeReview_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecipeReviewPhoto" ADD CONSTRAINT "RecipeReviewPhoto_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "RecipeReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Enforce the rating range for writes outside GraphQL as well.
ALTER TABLE "RecipeReview" ADD CONSTRAINT "RecipeReview_rating_check" CHECK ("rating" BETWEEN 1 AND 5);

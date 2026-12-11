BEGIN;

-- CreateEnum
CREATE TYPE "ChallengeEntryEndReason" AS ENUM ('REPLACED', 'WITHDRAWN', 'REMOVED');

-- CreateTable
CREATE TABLE "GroupChallengeEntry" (
    "id" TEXT NOT NULL,
    "challengeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipeId" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endReason" "ChallengeEntryEndReason",
    "endedById" TEXT,

    CONSTRAINT "GroupChallengeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GroupChallengeEntry_challengeId_userId_endedAt_idx" ON "GroupChallengeEntry"("challengeId", "userId", "endedAt");

-- CreateIndex
CREATE INDEX "GroupChallengeEntry_recipeId_idx" ON "GroupChallengeEntry"("recipeId");

-- CreateIndex
CREATE INDEX "GroupChallengeEntry_endedById_idx" ON "GroupChallengeEntry"("endedById");

-- AddForeignKey
ALTER TABLE "GroupChallengeEntry" ADD CONSTRAINT "GroupChallengeEntry_challengeId_userId_fkey" FOREIGN KEY ("challengeId", "userId") REFERENCES "GroupChallengeParticipant"("challengeId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupChallengeEntry" ADD CONSTRAINT "GroupChallengeEntry_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupChallengeEntry" ADD CONSTRAINT "GroupChallengeEntry_endedById_fkey" FOREIGN KEY ("endedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- End participation for accounts that already left their groups.
UPDATE "GroupChallengeParticipant" AS participant
SET "withdrawnAt" = CURRENT_TIMESTAMP
FROM "GroupChallenge" AS challenge
WHERE challenge.id = participant."challengeId"
  AND participant."withdrawnAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "GroupMember" AS membership
    WHERE membership."groupId" = challenge."groupId"
      AND membership."userId" = participant."userId"
      AND membership."isApproved"
  );

-- Preserve active and withdrawn legacy recipe submissions.
INSERT INTO "GroupChallengeEntry"
    ("id", "challengeId", "userId", "recipeId", "submittedAt", "endedAt", "endReason")
SELECT 'legacy-' || participant."challengeId" || ':' || participant."userId",
    participant."challengeId", participant."userId", participant."recipeId",
    GREATEST(challenge."createdAt", recipe."createdAt"),
    participant."withdrawnAt",
    CASE WHEN participant."withdrawnAt" IS NOT NULL THEN 'WITHDRAWN'::"ChallengeEntryEndReason" ELSE NULL END
FROM "GroupChallengeParticipant" AS participant
JOIN "GroupChallenge" AS challenge ON challenge.id = participant."challengeId"
JOIN "Post" AS recipe ON recipe.id = participant."recipeId";

CREATE UNIQUE INDEX "GroupChallengeEntry_current_entry_key"
ON "GroupChallengeEntry" ("challengeId", "userId") WHERE "endedAt" IS NULL;

COMMIT;

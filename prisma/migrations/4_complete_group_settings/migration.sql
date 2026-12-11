ALTER TYPE "NotificationType" ADD VALUE 'GROUP_POST_REVIEW';

ALTER TABLE "Post" ADD COLUMN "submittedForApprovalAt" TIMESTAMP(3);
CREATE INDEX "Post_groupId_status_createdAt_id_idx" ON "Post"("groupId", "status", "createdAt", "id");

CREATE TABLE "GroupChallenge" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "authorId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rules" TEXT NOT NULL,
    "endsAt" TIMESTAMP(3),
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GroupChallenge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GroupChallengeParticipant" (
    "challengeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipeId" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    CONSTRAINT "GroupChallengeParticipant_pkey" PRIMARY KEY ("challengeId", "userId")
);

CREATE INDEX "GroupChallenge_groupId_deletedAt_createdAt_idx" ON "GroupChallenge"("groupId", "deletedAt", "createdAt");
CREATE INDEX "GroupChallengeParticipant_userId_idx" ON "GroupChallengeParticipant"("userId");
CREATE INDEX "GroupChallengeParticipant_recipeId_idx" ON "GroupChallengeParticipant"("recipeId");

ALTER TABLE "GroupChallenge" ADD CONSTRAINT "GroupChallenge_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupChallenge" ADD CONSTRAINT "GroupChallenge_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupChallengeParticipant" ADD CONSTRAINT "GroupChallengeParticipant_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "GroupChallenge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupChallengeParticipant" ADD CONSTRAINT "GroupChallengeParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupChallengeParticipant" ADD CONSTRAINT "GroupChallengeParticipant_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;

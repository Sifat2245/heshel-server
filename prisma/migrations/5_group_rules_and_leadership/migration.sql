-- CreateEnum
CREATE TYPE "GroupLeadershipRole" AS ENUM ('ADMIN', 'MODERATOR', 'OWNER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'GROUP_LEADERSHIP_INVITE';
ALTER TYPE "NotificationType" ADD VALUE 'GROUP_MEMBER_JOINED';

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "rulesVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "GroupMember" ADD COLUMN     "acceptedRulesAt" TIMESTAMP(3),
ADD COLUMN     "acceptedRulesVersion" INTEGER;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "leadershipInvitationId" TEXT;

-- CreateTable
CREATE TABLE "GroupRule" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,

    CONSTRAINT "GroupRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupLeadershipInvitation" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "role" "GroupLeadershipRole" NOT NULL,
    "previousRole" "GroupRole" NOT NULL,
    "status" "GroupInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "GroupLeadershipInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GroupRule_groupId_version_position_key" ON "GroupRule"("groupId", "version", "position");

-- CreateIndex
CREATE INDEX "GroupLeadershipInvitation_groupId_status_role_idx" ON "GroupLeadershipInvitation"("groupId", "status", "role");

-- CreateIndex
CREATE INDEX "GroupLeadershipInvitation_memberId_status_idx" ON "GroupLeadershipInvitation"("memberId", "status");

CREATE INDEX "notifications_leadershipInvitationId_idx" ON "notifications"("leadershipInvitationId");

-- AddForeignKey
ALTER TABLE "GroupRule" ADD CONSTRAINT "GroupRule_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupLeadershipInvitation" ADD CONSTRAINT "GroupLeadershipInvitation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupLeadershipInvitation" ADD CONSTRAINT "GroupLeadershipInvitation_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "GroupMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupLeadershipInvitation" ADD CONSTRAINT "GroupLeadershipInvitation_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_leadershipInvitationId_fkey" FOREIGN KEY ("leadershipInvitationId") REFERENCES "GroupLeadershipInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;


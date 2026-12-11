-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'GROUP_POST_REPORT';
ALTER TYPE "NotificationType" ADD VALUE 'GROUP_POST_REPORT_RESOLVED';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "groupFeaturedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "GroupPostReport" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "postId" TEXT,
    "reporterId" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reason" TEXT NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "GroupPostReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GroupPostReport_groupId_status_id_idx" ON "GroupPostReport"("groupId", "status", "id");

-- CreateIndex
CREATE INDEX "GroupPostReport_postId_status_reporterId_idx" ON "GroupPostReport"("postId", "status", "reporterId");

-- CreateIndex
CREATE INDEX "GroupPostReport_reporterId_idx" ON "GroupPostReport"("reporterId");

-- CreateIndex
CREATE INDEX "GroupPostReport_reviewedById_idx" ON "GroupPostReport"("reviewedById");

-- CreateIndex
CREATE INDEX "Post_groupId_groupFeaturedAt_id_idx" ON "Post"("groupId", "groupFeaturedAt", "id");

-- AddForeignKey
ALTER TABLE "GroupPostReport" ADD CONSTRAINT "GroupPostReport_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupPostReport" ADD CONSTRAINT "GroupPostReport_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupPostReport" ADD CONSTRAINT "GroupPostReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupPostReport" ADD CONSTRAINT "GroupPostReport_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


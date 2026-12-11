CREATE TABLE "GroupPostRevision" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "reviewToken" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupPostRevision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GroupPostRevision_postId_key" ON "GroupPostRevision"("postId");

ALTER TABLE "GroupPostRevision"
ADD CONSTRAINT "GroupPostRevision_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

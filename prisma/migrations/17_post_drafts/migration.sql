CREATE TABLE "PostDraft" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "mode" "PostType" NOT NULL,
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL,
    "preview" TEXT NOT NULL,
    "hasPhotos" BOOLEAN NOT NULL DEFAULT false,
    "pollQuestion" TEXT NOT NULL,
    "groupId" TEXT,
    "content" JSONB NOT NULL,
    "photoIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "publishedPostId" TEXT,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "PostDraft_pkey" PRIMARY KEY ("userId", "id"),
    CONSTRAINT "PostDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "PostDraftPhoto" (
    "userId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    CONSTRAINT "PostDraftPhoto_pkey" PRIMARY KEY ("userId", "draftId", "id"),
    CONSTRAINT "PostDraftPhoto_userId_draftId_fkey" FOREIGN KEY ("userId", "draftId") REFERENCES "PostDraft"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PostDraft_userId_publishedAt_deletedAt_updatedAt_id_idx"
ON "PostDraft"("userId", "publishedAt", "deletedAt", "updatedAt", "id");

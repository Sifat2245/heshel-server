ALTER TABLE "Post" ADD COLUMN "profileRecipientId" TEXT;

ALTER TABLE "Post"
  ADD CONSTRAINT "Post_profileRecipientId_fkey"
  FOREIGN KEY ("profileRecipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Post"
  ADD CONSTRAINT "Post_profile_share_destination_check"
  CHECK ("profileRecipientId" IS NULL OR (
    "groupId" IS NULL AND "audience" = 'ONLY_ME' AND "postType" = 'REPOST' AND "authorId" <> "profileRecipientId"
  ));

CREATE INDEX "Post_profileRecipientId_createdAt_id_idx"
  ON "Post" ("profileRecipientId", "createdAt", "id");

CREATE TABLE "PostShareMessage" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "postId" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),
    CONSTRAINT "PostShareMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PostShareMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PostShareMessage_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PostShareMessage_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "PostShareMessage_delivery_key" ON "PostShareMessage" ("senderId", "recipientId", "requestId");
CREATE INDEX "PostShareMessage_senderId_createdAt_id_idx" ON "PostShareMessage" ("senderId", "createdAt", "id");
CREATE INDEX "PostShareMessage_recipientId_createdAt_id_idx" ON "PostShareMessage" ("recipientId", "createdAt", "id");
CREATE INDEX "PostShareMessage_postId_idx" ON "PostShareMessage" ("postId");

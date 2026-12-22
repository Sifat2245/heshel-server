ALTER TABLE "PostShareMessage"
  ADD COLUMN "deliveredAt" TIMESTAMP(3),
  ADD COLUMN "editedAt" TIMESTAMP(3),
  ADD COLUMN "removedAt" TIMESTAMP(3),
  ADD COLUMN "isPostShare" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "replyToId" TEXT,
  ADD COLUMN "photo" BYTEA,
  ADD COLUMN "photoType" TEXT,
  ADD COLUMN "media" JSONB,
  ADD CONSTRAINT "PostShareMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "PostShareMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "DirectMessage_pair_history_idx" ON "PostShareMessage" ("senderId", "recipientId", "createdAt", "id");
CREATE INDEX "PostShareMessage_replyToId_idx" ON "PostShareMessage" ("replyToId");

CREATE TABLE "DirectMessageReaction" (
  "messageId" TEXT NOT NULL REFERENCES "PostShareMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "userId")
);
CREATE INDEX "DirectMessageReaction_userId_idx" ON "DirectMessageReaction" ("userId");

CREATE TABLE "MessengerPreference" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "activeStatus" BOOLEAN NOT NULL DEFAULT true,
  "typingSound" BOOLEAN NOT NULL DEFAULT false,
  "messageSound" BOOLEAN NOT NULL DEFAULT true,
  "lastActiveAt" TIMESTAMP(3)
);

CREATE TABLE "DirectChatPreference" (
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "peerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "muted" BOOLEAN NOT NULL DEFAULT false,
  "unread" BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY ("userId", "peerId")
);
CREATE INDEX "DirectChatPreference_peerId_idx" ON "DirectChatPreference" ("peerId");

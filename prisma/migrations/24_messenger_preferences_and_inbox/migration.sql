ALTER TABLE "MessengerPreference"
  ADD COLUMN "doNotDisturbUntil" TIMESTAMP(3),
  ADD COLUMN "allowRequests" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "DirectChatPreference"
  ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "restricted" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "DirectMessageRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

CREATE TABLE "DirectMessageRequest" (
  "senderId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "recipientId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "note" TEXT NOT NULL,
  "status" "DirectMessageRequestStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("senderId", "recipientId")
);

CREATE INDEX "DirectMessageRequest_recipientId_status_createdAt_senderId_idx"
  ON "DirectMessageRequest" ("recipientId", "status", "createdAt", "senderId");

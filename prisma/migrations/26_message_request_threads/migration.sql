CREATE TABLE "DirectMessageRequestMessage" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "senderId" TEXT NOT NULL,
  "recipientId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DirectMessageRequestMessage_senderId_recipientId_fkey"
    FOREIGN KEY ("senderId", "recipientId") REFERENCES "DirectMessageRequest"("senderId", "recipientId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "DirectMessageRequestMessage_request_key"
  ON "DirectMessageRequestMessage" ("senderId", "recipientId", "requestKey");

CREATE INDEX "DirectMessageRequestMessage_history_idx"
  ON "DirectMessageRequestMessage" ("senderId", "recipientId", "id");

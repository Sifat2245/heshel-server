CREATE TYPE "AudioCallStatus" AS ENUM ('RINGING', 'CONNECTING', 'ACTIVE', 'ENDED');
CREATE TYPE "AudioCallOutcome" AS ENUM ('COMPLETED', 'MISSED', 'DECLINED', 'CANCELED', 'FAILED');

CREATE TABLE "AudioCall" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "callerDevice" TEXT NOT NULL,
    "recipientDevice" TEXT,
    "silenced" BOOLEAN NOT NULL DEFAULT false,
    "status" "AudioCallStatus" NOT NULL DEFAULT 'RINGING',
    "outcome" "AudioCallOutcome",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "connectedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "hiddenFromCaller" BOOLEAN NOT NULL DEFAULT false,
    "hiddenFromRecipient" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "AudioCall_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AudioCall_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AudioCall_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AudioCall_callerId_requestId_key" ON "AudioCall"("callerId", "requestId");
CREATE INDEX "AudioCall_callerId_recipientId_createdAt_id_idx" ON "AudioCall"("callerId", "recipientId", "createdAt" DESC, "id" DESC);
CREATE INDEX "AudioCall_recipientId_status_idx" ON "AudioCall"("recipientId", "status");
CREATE INDEX "AudioCall_status_expiresAt_idx" ON "AudioCall"("status", "expiresAt");

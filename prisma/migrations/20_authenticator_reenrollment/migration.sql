-- An enrollment is marked safe by the server after it issues a locally rendered setup.
ALTER TABLE "TwoFactor" ADD COLUMN "needsReenrollment" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "Session_userId_expiresAt_idx" ON "Session"("userId", "expiresAt");

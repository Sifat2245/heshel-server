ALTER TABLE "PostShareMessage"
  ADD COLUMN "hiddenFromSender" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hiddenFromRecipient" BOOLEAN NOT NULL DEFAULT false;

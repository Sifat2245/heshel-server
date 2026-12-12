CREATE TYPE "PostReaction" AS ENUM ('LIKE', 'LOVE', 'HAHA', 'WOW', 'SAD', 'ANGRY');

ALTER TABLE "Like" ADD COLUMN "reaction" "PostReaction" NOT NULL DEFAULT 'LIKE';

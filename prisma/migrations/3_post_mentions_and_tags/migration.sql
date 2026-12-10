-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "mentionedUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "taggedUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[];


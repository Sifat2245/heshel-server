import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { kitchenError, recipeAccess, requireRecipe } from './recipe-library.service.js';

const pageSize = 12;
const maxPhotoBytes = 1_500_000;

const reviewSelect = {
  id: true, recipeId: true, rating: true, text: true, createdAt: true, updatedAt: true,
  author: { select: { id: true, name: true, image: true } },
  photo: { select: { reviewId: true } },
} satisfies Prisma.RecipeReviewSelect;

type ReviewRow = Prisma.RecipeReviewGetPayload<{ select: typeof reviewSelect }>;
type PhotoInput = { mimeType: string; base64: string };

function serializeReview({ photo, createdAt, updatedAt, ...review }: ReviewRow) {
  return { ...review, hasPhoto: Boolean(photo), createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function reviewAccess(viewerId?: string): Prisma.RecipeReviewWhereInput {
  return {
    recipe: recipeAccess(viewerId),
    author: {
      status: 'ACTIVE',
      isBanned: false,
      ...(viewerId ? {
        blocksIssued: { none: { blockedId: viewerId } },
        blocksReceived: { none: { blockerId: viewerId } },
      } : {}),
    },
  };
}

export async function getRecipeReviews(db: PrismaClient, recipeId: string, viewerId?: string, after?: string | null) {
  const where = { ...reviewAccess(viewerId), recipeId };
  const [rows, totalCount, own] = await Promise.all([
    db.recipeReview.findMany({
      where: { ...where, ...(after ? { id: { lt: after } } : {}) },
      orderBy: { id: 'desc' },
      take: pageSize + 1,
      select: reviewSelect,
    }),
    after ? null : db.recipeReview.count({ where }),
    !after && viewerId ? db.recipeReview.findFirst({ where: { ...where, userId: viewerId }, select: reviewSelect }) : null,
  ]);
  return {
    nodes: rows.slice(0, pageSize).map(serializeReview),
    totalCount,
    viewerReview: own ? serializeReview(own) : null,
    endCursor: rows.length > pageSize ? rows[pageSize - 1].id : null,
  };
}

export async function getReviewPhoto(db: PrismaClient, reviewId: string, viewerId?: string) {
  const photo = await db.recipeReviewPhoto.findFirst({
    where: { reviewId, review: reviewAccess(viewerId) },
    select: { bytes: true, mimeType: true },
  });
  return photo ? { mimeType: photo.mimeType, base64: Buffer.from(photo.bytes).toString('base64') } : null;
}

function verifiedPhoto({ mimeType, base64 }: PhotoInput) {
  if (base64.length > Math.ceil(maxPhotoBytes / 3) * 4) {
    throw kitchenError('Choose an image up to 1.5 MB.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.toString('base64') !== base64) throw kitchenError('Invalid review photo.');
  const header = bytes.subarray(0, 12);
  const allowed = {
    'image/jpeg': header.subarray(0, 3).toString('hex') === 'ffd8ff',
    'image/png': header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    'image/webp': header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP',
    'image/gif': ['GIF87a', 'GIF89a'].includes(header.toString('ascii', 0, 6)),
  };
  if (allowed[mimeType as keyof typeof allowed] !== true) {
    throw kitchenError('Choose a JPEG, PNG, WebP, or GIF image.');
  }
  return { bytes: new Uint8Array(bytes), mimeType };
}

export async function saveRecipeReview(
  db: PrismaClient,
  userId: string,
  recipeId: string,
  input: { rating: number; text: string; photo?: PhotoInput | null },
) {
  const text = input.text.trim();
  if (text.length < 10 || text.length > 1200) throw kitchenError('Write a review between 10 and 1,200 characters.');
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    throw kitchenError('Choose a rating from 1 to 5 stars.');
  }
  const photo = input.photo && verifiedPhoto(input.photo);
  return db.$transaction(async (tx) => {
    const recipe = await requireRecipe(tx, recipeId, userId);
    if (recipe.isCommentDisabled) throw kitchenError('Reviews are turned off for this recipe.', 'FORBIDDEN');
    const key = { userId, recipeId };
    const content = { rating: input.rating, text };
    const review = await tx.recipeReview.upsert({
      where: { userId_recipeId: key },
      create: { ...key, ...content },
      update: content,
      select: { id: true },
    });
    if (photo === null) await tx.recipeReviewPhoto.deleteMany({ where: { reviewId: review.id } });
    else if (photo) {
      await tx.recipeReviewPhoto.upsert({
        where: { reviewId: review.id },
        create: { reviewId: review.id, ...photo },
        update: photo,
      });
    }
    return serializeReview(await tx.recipeReview.findUniqueOrThrow({ where: { id: review.id }, select: reviewSelect }));
  });
}

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { GraphQLError } from 'graphql';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { uploadToCloudinary } from '../../lib/cloudinary.js';
import { notifyPostCreated, preparePostCreation } from './post.service.js';

type Person = { id: string; name: string; username?: string | null };
type DraftContent = {
  audience?: 'PUBLIC' | 'FRIENDS' | 'ONLY_ME' | null;
  poll?: { question: string; options: string[]; multiple: boolean; expiresAt?: string | null } | null;
  ingredients: string[];
  ingredientInput?: string | null;
  instructions: { title: string; details: string }[];
  preparationTime: string;
  servings: string;
  cuisine: string;
  mentionedPeople: Person[];
  taggedPeople: Person[];
  legacyImages?: string[] | null;
};
type DraftInput = {
  mode: 'CASUAL' | 'RECIPE' | 'POLL';
  title: string;
  caption: string;
  groupId?: string | null;
  photoIds: string[];
  content: DraftContent;
};

const active = { deletedAt: null, publishedAt: null };
const pageSize = 20;
const chunkSize = 1024 * 1024;
const maxPhotoBytes = 10 * chunkSize;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const draftError = (message: string, code = 'BAD_USER_INPUT') =>
  new GraphQLError(message, { extensions: { code } });

function requireEditable(draft: { deletedAt: Date | null; publishedAt: Date | null } | null) {
  if (!draft || draft.deletedAt || draft.publishedAt) {
    throw draftError('This draft is no longer available.', 'NOT_FOUND');
  }
}

function requireVersion(actual: number, expected: number | null | undefined) {
  if (actual !== expected) {
    throw draftError('This draft changed on another screen. Reopen the latest version before saving.', 'DRAFT_CONFLICT');
  }
}

const summaryFields = {
  id: true, mode: true, title: true, preview: true, hasPhotos: true, pollQuestion: true,
  groupId: true, version: true, updatedAt: true, photoIds: true,
} satisfies Prisma.PostDraftSelect;

const groupFields = { id: true, slug: true, name: true, privacy: true } satisfies Prisma.GroupSelect;

async function loadDraftGroups(db: PrismaClient, userId: string, ids: (string | null)[]) {
  const groupIds = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!groupIds.length) return new Map<string, Prisma.GroupGetPayload<{ select: typeof groupFields }>>();
  const groups = await db.group.findMany({
    where: { id: { in: groupIds }, status: { not: 'DELETED' }, members: { some: { userId, isApproved: true } } },
    select: groupFields,
  });
  return new Map(groups.map((group) => [group.id, group]));
}

export async function listPostDrafts(db: PrismaClient, userId: string, search?: string, after?: string) {
  const term = search?.trim().slice(0, 120).replace(/[\\_%]/g, '\\$&');
  let cursor: { id: string; time: Date } | undefined;
  if (after) {
    const [id, timestamp] = after.split('_');
    const time = new Date(timestamp);
    if (!uuid.test(id) || Number.isNaN(+time)) throw draftError('Invalid draft cursor.');
    cursor = { id, time };
  }
  const rows = await db.postDraft.findMany({
    where: {
      userId, ...active,
      AND: [
        ...(term ? [{ OR: [
          { title: { contains: term, mode: 'insensitive' as const } },
          { caption: { contains: term, mode: 'insensitive' as const } },
          { pollQuestion: { contains: term, mode: 'insensitive' as const } },
        ] }] : []),
        ...(cursor ? [{ OR: [
          { updatedAt: { lt: cursor.time } },
          { updatedAt: cursor.time, id: { lt: cursor.id } },
        ] }] : []),
      ],
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: pageSize + 1,
    select: summaryFields,
  });
  const page = rows.slice(0, pageSize);
  const groups = await loadDraftGroups(db, userId, page.map((draft) => draft.groupId));
  const last = page.at(-1);
  return {
    nodes: page.map((draft) => ({
      ...draft,
      group: draft.groupId ? groups.get(draft.groupId) : null,
    })),
    endCursor: rows.length > pageSize && last ? `${last.id}_${last.updatedAt.toISOString()}` : null,
  };
}

export async function getPostDraft(db: PrismaClient, userId: string, id: string) {
  const row = await db.postDraft.findFirst({ where: { id, userId, ...active } });
  if (!row) return null;
  const groups = await loadDraftGroups(db, userId, [row.groupId]);
  return { ...row, group: row.groupId ? groups.get(row.groupId) : null };
}

const legacyImage = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && url.length <= 2048;
  } catch {
    return false;
  }
};

function validateDraft(id: string, input: DraftInput) {
  const { content, title, caption, photoIds, groupId, mode } = input;
  if (!['CASUAL', 'RECIPE', 'POLL'].includes(mode) || !uuid.test(id) || (groupId && groupId.length > 128) ||
      title.length > 300 || caption.length > 20_000 ||
      photoIds.length + (content.legacyImages?.length ?? 0) > 10 ||
      photoIds.some((photoId) => !uuid.test(photoId)) || new Set(photoIds).size !== photoIds.length ||
      content.legacyImages?.some((url) => !legacyImage(url)) ||
      content.ingredients.length > 150 || content.ingredients.some((item) => item.length > 1000) ||
      (content.ingredientInput?.length ?? 0) > 1000 ||
      content.instructions.length > 100 || content.instructions.some((step) => step.title.length > 300 || step.details.length > 5000) ||
      content.mentionedPeople.length > 50 || content.taggedPeople.length > 50 ||
      content.preparationTime.length > 10 || content.servings.length > 10 || content.cuisine.length > 120 ||
      (content.poll && (content.poll.question.length > 200 || content.poll.options.length > 6 ||
        content.poll.options.some((option) => option.length > 150) || (content.poll.expiresAt?.length ?? 0) > 50)) ||
      JSON.stringify(content).length > 256_000) {
    throw draftError('This draft exceeds the limits for text or photos.');
  }
  return {
    mode, title, caption, photoIds, groupId: groupId || null,
    preview: caption.slice(0, 240), hasPhotos: photoIds.length > 0 || Boolean(content.legacyImages?.length),
    pollQuestion: mode === 'POLL' ? content.poll?.question ?? '' : '',
    content: JSON.parse(JSON.stringify(content)) as Prisma.InputJsonObject,
  };
}

async function lockDraft(tx: Prisma.TransactionClient, userId: string, id: string) {
  await tx.$queryRaw`SELECT 1 FROM "PostDraft" WHERE "userId" = ${userId} AND "id" = ${id} FOR UPDATE`;
  return tx.postDraft.findUnique({ where: { userId_id: { userId, id } } });
}

export async function savePostDraft(db: PrismaClient, userId: string, id: string, version: number | null, input: DraftInput, importOnly = false) {
  const data = validateDraft(id, input);
  const key = { userId, id };
  const where = { userId_id: key };
  return db.$transaction(async (tx) => {
    if (version == null) {
      const result = await tx.postDraft.createMany({ data: { ...key, ...data }, skipDuplicates: true });
      if (result.count) return tx.postDraft.findUniqueOrThrow({ where, select: summaryFields });
    }
    const existing = await lockDraft(tx, userId, id);
    requireEditable(existing);
    if (!existing) throw draftError('Draft not found.', 'NOT_FOUND');
    const unchanged = Object.entries(data).every(([field, value]) =>
      isDeepStrictEqual(existing[field as keyof typeof data], value),
    );
    if (unchanged || importOnly) return existing;
    requireVersion(existing.version, version);
    await tx.postDraftPhoto.deleteMany({ where: { userId, draftId: id, id: { notIn: data.photoIds } } });
    return tx.postDraft.update({ where, data: { ...data, version: { increment: 1 } }, select: summaryFields });
  });
}

export async function deletePostDraft(db: PrismaClient, userId: string, id: string, version: number) {
  return db.$transaction(async (tx) => {
    const row = await lockDraft(tx, userId, id);
    if (!row || row.deletedAt || row.publishedAt) return true;
    requireVersion(row.version, version);
    await tx.postDraftPhoto.deleteMany({ where: { userId, draftId: id } });
    await tx.postDraft.update({
      where: { userId_id: { userId, id } },
      data: { deletedAt: new Date(), title: '', caption: '', pollQuestion: '', preview: '', hasPhotos: false, content: {}, photoIds: [] },
    });
    return true;
  });
}

function validImageHeader(bytes: Buffer, mimeType: string) {
  switch (mimeType) {
    case 'image/jpeg': return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    case 'image/png': return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    case 'image/webp': return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
    default: return false;
  }
}

export async function uploadDraftPhotoChunk(
  db: PrismaClient, userId: string, draftId: string, id: string,
  input: { size: number; offset: number; mimeType: string; base64: string },
) {
  const { offset, size, mimeType, base64 } = input;
  if (!uuid.test(id) || offset < 0 || offset % chunkSize !== 0 || size <= offset || size > maxPhotoBytes ||
      base64.length > Math.ceil(chunkSize / 3) * 4) throw draftError('Invalid draft photo.');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== Math.min(chunkSize, size - offset) || bytes.toString('base64') !== base64 ||
      (offset === 0 && !validImageHeader(bytes, mimeType))) {
    throw draftError('Choose a JPEG, PNG, WebP, or GIF image up to 10 MB.');
  }
  return db.$transaction(async (tx) => {
    const draft = await lockDraft(tx, userId, draftId);
    requireEditable(draft);
    if (!draft?.photoIds.includes(id)) throw draftError('This photo was removed from the draft.');
    const [photo] = await tx.$queryRaw<{ size: number; mimeType: string; length: number; existing: Uint8Array }[]>`
      SELECT "size", "mimeType", octet_length("bytes") AS length,
        substring("bytes" from ${offset + 1}::int for ${bytes.length}::int) AS existing
      FROM "PostDraftPhoto" WHERE "userId" = ${userId} AND "draftId" = ${draftId} AND "id" = ${id}
    `;
    if (!photo && offset === 0) {
      await tx.postDraftPhoto.create({ data: { userId, draftId, id, mimeType, size, bytes } });
      return bytes.length;
    }
    if (!photo || photo.mimeType !== mimeType || photo.size !== size || offset > photo.length) {
      throw draftError('This photo upload changed. Reattach the photo and try again.');
    }
    if (offset < photo.length) {
      if (!Buffer.from(photo.existing).equals(bytes)) throw draftError('This photo upload changed.');
      return photo.length;
    }
    await tx.$executeRaw`
      UPDATE "PostDraftPhoto" SET "bytes" = "bytes" || ${bytes}
      WHERE "userId" = ${userId} AND "draftId" = ${draftId} AND "id" = ${id}
    `;
    return offset + bytes.length;
  });
}

export async function getDraftPhotoChunk(db: PrismaClient, userId: string, draftId: string, id: string, offset: number) {
  if (offset < 0 || offset % chunkSize !== 0 || offset >= maxPhotoBytes) throw draftError('Invalid photo offset.');
  const [photo] = await db.$queryRaw<{ size: number; mimeType: string; part: Uint8Array }[]>`
    SELECT p."size", p."mimeType", substring(p."bytes" from ${offset + 1}::int for ${chunkSize}::int) AS part
    FROM "PostDraftPhoto" p JOIN "PostDraft" d ON d."userId" = p."userId" AND d."id" = p."draftId"
    WHERE p."userId" = ${userId} AND p."draftId" = ${draftId} AND p."id" = ${id}
      AND p."id" = ANY(d."photoIds") AND d."deletedAt" IS NULL AND d."publishedAt" IS NULL
      AND octet_length(p."bytes") = p."size" AND ${offset} < p."size"
  `;
  return photo ? { size: photo.size, mimeType: photo.mimeType, base64: Buffer.from(photo.part).toString('base64') } : null;
}

function publicationInput(draft: NonNullable<Awaited<ReturnType<typeof lockDraft>>>) {
  const content = draft.content as unknown as DraftContent;
  const title = draft.title.trim();
  const caption = draft.caption.trim();
  const ingredients = [...content.ingredients, content.ingredientInput || ''].map((item) => item.trim()).filter(Boolean);
  const instructions = content.instructions.filter((step) => step.details.trim());
  const preparationTime = Number(content.preparationTime);
  const servings = Number(content.servings);
  if (draft.mode === 'RECIPE' && (!title || !ingredients.length || !instructions.length ||
      !Number.isInteger(preparationTime) || preparationTime < 1 || preparationTime > 10_080 ||
      !Number.isInteger(servings) || servings < 1 || servings > 1000)) {
    throw draftError('Add a recipe title, ingredients, instructions, cooking time, and servings.');
  }
  if (draft.mode === 'CASUAL' && !caption && !draft.photoIds.length && !content.legacyImages?.length) {
    throw draftError('Add a caption or photo before publishing.');
  }
  const poll = draft.mode === 'POLL' ? content.poll : null;
  if (draft.mode === 'POLL' && !poll) throw draftError('Add a poll question and answers.');
  if (poll?.expiresAt && !(+new Date(poll.expiresAt) > Date.now())) {
    throw draftError('Choose a future closing time for your poll.');
  }
  return {
    postType: draft.mode, groupId: draft.groupId, audience: content.audience, title, caption, poll,
    ingredients, instructions: instructions.map((step) => JSON.stringify(step)), preparationTime, servings,
    cuisine: content.cuisine, mentionedUserIds: content.mentionedPeople.map((person) => person.id),
    taggedUserIds: content.taggedPeople.map((person) => person.id),
  };
}

export async function publishPostDraft(db: PrismaClient, userId: string, id: string, version: number) {
  const where = { userId_id: { userId, id } };
  const existing = await db.postDraft.findUnique({ where });
  if (!existing) throw draftError('Draft not found.', 'NOT_FOUND');
  const published = async (postId: string) => {
    const post = await db.post.findUnique({ where: { id: postId, deletedAt: null }, select: { id: true, status: true, groupId: true } });
    if (!post) throw draftError('The published post has been removed.', 'NOT_FOUND');
    return post;
  };
  if (existing.publishedPostId) return published(existing.publishedPostId);
  requireEditable(existing);
  requireVersion(existing.version, version);

  const input = publicationInput(existing);
  const content = existing.content as unknown as DraftContent;
  const images = [...(content.legacyImages ?? [])];
  const preference = existing.photoIds.length ? await db.userPreference.findUnique({
    where: { userId }, select: { highQualityUploads: true },
  }) : null;
  for (const photoId of existing.photoIds) {
    const photo = await db.postDraftPhoto.findUnique({
      where: { userId_draftId_id: { userId, draftId: id, id: photoId } },
      select: { bytes: true, size: true, mimeType: true },
    });
    if (!photo || photo.bytes.length !== photo.size) throw draftError('Wait for your draft photos to finish saving.');
    const publicId = createHash('sha256').update(userId).update(id).update(photoId).digest('hex');
    const url = await uploadToCloudinary(Buffer.from(photo.bytes), 'hesheli/posts', publicId, {
      mimeType: photo.mimeType,
      highQuality: preference?.highQualityUploads ?? true,
    });
    images.push(url);
  }
  const write = await preparePostCreation(userId, { ...input, images });
  const result = await db.$transaction(async (tx) => {
    const row = await lockDraft(tx, userId, id);
    if (row?.publishedPostId) return { postId: row.publishedPostId };
    requireEditable(row);
    if (!row) throw draftError('Draft not found.', 'NOT_FOUND');
    requireVersion(row.version, version);
    const post = await write(tx);
    await tx.postDraft.update({
      where,
      data: { publishedPostId: post.id, publishedAt: new Date(), title: '', caption: '', pollQuestion: '', preview: '', hasPhotos: false, content: {}, photoIds: [] },
    });
    await tx.postDraftPhoto.deleteMany({ where: { userId, draftId: id } });
    return { post };
  });
  if (result.post) {
    await notifyPostCreated(result.post);
    return result.post;
  }
  return published(result.postId);
}

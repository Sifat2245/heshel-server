import type { Prisma } from '../../generated/prisma/client.js';

export const visibleAccount = {
  status: 'ACTIVE',
  deletedAt: null,
} satisfies Prisma.UserWhereInput;

export const visiblePostAuthor = { author: visibleAccount } satisfies Prisma.PostWhereInput;

import { Prisma } from '../../generated/prisma/client.js';

export function unblockedUser(viewerId?: string): Prisma.UserWhereInput {
  return viewerId ? {
    blocksIssued: { none: { blockedId: viewerId } },
    blocksReceived: { none: { blockerId: viewerId } },
  } : {};
}

export function blockBetween(firstId: string, secondId: string): Prisma.UserBlockWhereInput {
  return { OR: [
    { blockerId: firstId, blockedId: secondId },
    { blockerId: secondId, blockedId: firstId },
  ] };
}

// Use the same lock order for writes that create or remove a relationship.
export async function lockRelationshipUsers(tx: Prisma.TransactionClient, firstId: string, ...otherIds: string[]) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${Prisma.join([firstId, ...otherIds])}) ORDER BY id FOR NO KEY UPDATE`;
}

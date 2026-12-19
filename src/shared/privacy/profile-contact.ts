import type { Prisma } from '../../generated/prisma/client.js';

export type ProfileVisibility = 'PUBLIC' | 'FRIENDS' | 'PRIVATE';

type ContactVisibility = {
  contactVisibility?: string | null;
  emailVisibility?: string | null;
  phoneVisibility?: string | null;
} | null | undefined;

export function getContactVisibility(profile: ContactVisibility) {
  const contactVisibility = profile?.contactVisibility ?? 'PUBLIC';
  return {
    contactVisibility,
    emailVisibility: profile?.emailVisibility ?? contactVisibility,
    phoneVisibility: profile?.phoneVisibility ?? contactVisibility,
  };
}

export function canViewProfileField(visibility: string, isMe: boolean, isFriend: boolean) {
  return isMe || visibility === 'PUBLIC' || (visibility === 'FRIENDS' && isFriend);
}

export function visibleProfileEmailWhere(viewerId?: string): Prisma.UserWhereInput {
  const publicEmail: Prisma.UserWhereInput[] = [
    { profile: null },
    { profile: { emailVisibility: 'PUBLIC' } },
    { profile: { emailVisibility: null, contactVisibility: 'PUBLIC' } },
  ];
  if (!viewerId) return { OR: publicEmail };

  return {
    blocksIssued: { none: { blockedId: viewerId } },
    blocksReceived: { none: { blockerId: viewerId } },
    OR: [
      { id: viewerId },
      ...publicEmail,
      {
        AND: [
          { OR: [
            { profile: { emailVisibility: 'FRIENDS' } },
            { profile: { emailVisibility: null, contactVisibility: 'FRIENDS' } },
          ] },
          { OR: [
            { friendshipsAsLow: { some: { userHighId: viewerId } } },
            { friendshipsAsHigh: { some: { userLowId: viewerId } } },
          ] },
        ],
      },
    ],
  };
}

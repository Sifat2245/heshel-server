import type { Prisma } from '../../generated/prisma/client.js';
import { shareFriendWhere } from '../posts/post-sharing.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { unblockedUser } from '../../shared/privacy/user-block.js';

export function visibleMessages(viewerId: string, peerId?: string): Prisma.PostShareMessageWhereInput {
  return { OR: [
    { senderId: viewerId, recipientId: peerId, hiddenFromSender: false },
    { recipientId: viewerId, senderId: peerId, hiddenFromRecipient: false },
  ] };
}

export function unblockedMessengerWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...visibleAccount,
    ...unblockedUser(viewerId),
    chatPreferences: { none: { peerId: viewerId, blocksMessages: true } },
    peerChatPreferences: { none: { userId: viewerId, blocksMessages: true } },
  };
}

export function messengerContactWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...shareFriendWhere(viewerId), ...unblockedMessengerWhere(viewerId),
  };
}

export function messengerConversationWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...unblockedMessengerWhere(viewerId),
    OR: [
      ...shareFriendWhere(viewerId).OR!,
      { sentDirectMessageRequests: { some: { recipientId: viewerId, status: 'ACCEPTED' } } },
      { receivedDirectMessageRequests: { some: { senderId: viewerId, status: 'ACCEPTED' } } },
    ],
  };
}

export function canReceiveRequestWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...unblockedMessengerWhere(viewerId),
    OR: [{ messengerPreference: null }, { messengerPreference: { allowRequests: true } }],
  };
}

export function withUnrestrictedPresence(viewerId: string, where: Prisma.UserWhereInput): Prisma.UserWhereInput {
  return { AND: [where, {
    chatPreferences: { none: { peerId: viewerId, restricted: true } },
    peerChatPreferences: { none: { userId: viewerId, restricted: true } },
  }] };
}

export function messengerSendWhere(viewerId: string, where: Prisma.UserWhereInput): Prisma.UserWhereInput {
  return { AND: [where, { peerChatPreferences: { none: { userId: viewerId, restricted: true } } }] };
}

export function restoreArchivedChats(db: Prisma.TransactionClient, senderId: string, recipients: string[]) {
  return db.directChatPreference.updateMany({ where: {
    archived: true,
    OR: [{ userId: senderId, peerId: { in: recipients } }, { peerId: senderId, userId: { in: recipients } }],
  }, data: { archived: false } });
}

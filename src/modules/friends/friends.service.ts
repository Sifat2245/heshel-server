import { emitToUser, invalidateMessengerTyping } from '../../realtime/socket.js';
import { endCallsBetween } from '../messenger/audio-call.service.js';
import { blockBetween, lockRelationshipUsers } from '../../shared/privacy/user-block.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import prisma from '../../lib/prisma.js';
import { canViewProfileField, getContactVisibility, visibleProfileEmailWhere } from '../../shared/privacy/profile-contact.js';
import { NotificationService } from '../notifications/notification.service.js';

export function getCanonicalPair(u1: string, u2: string) {
  return u1 < u2 ? { userLowId: u1, userHighId: u2 } : { userLowId: u2, userHighId: u1 };
}

function followsBetween(firstId: string, secondId: string) {
  return { OR: [
    { followerId: firstId, followingId: secondId },
    { followerId: secondId, followingId: firstId },
  ] };
}

export class FriendsService {
  /**
   * Resolves any user identifier (CUID, @handle, username, email, or 'me') into a valid User CUID.
   */
  static async resolveUserId(idOrHandle?: string, currentUserId?: string): Promise<string> {
    if (!idOrHandle || idOrHandle === 'me') return currentUserId || idOrHandle || '';
    const clean = idOrHandle.replace(/^@/, '').trim();

    // 1. Direct match on user ID
    const existingById = await prisma.user.findUnique({
      where: { id: idOrHandle },
      select: { id: true },
    });
    if (existingById) return existingById.id;

    // 2. Match by username or email
    const user = await prisma.user.findFirst({
      where: {
        ...visibleAccount,
        OR: [
          { profile: { username: { equals: clean, mode: 'insensitive' } } },
          { AND: [{ email: { equals: clean, mode: 'insensitive' } }, visibleProfileEmailWhere(currentUserId)] },
          { email: { startsWith: `${clean}@`, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });

    return user ? user.id : idOrHandle;
  }

  /**
   * Helper to retrieve all friend IDs for a given user.
   */
  static async getFriendIdsForUser(userId: string): Promise<Set<string>> {
    const friendships = await prisma.friendship.findMany({
      where: {
        OR: [{ userLowId: userId }, { userHighId: userId }],
        userLow: visibleAccount,
        userHigh: visibleAccount,
      },
      select: {
        userLowId: true,
        userHighId: true,
      },
    });

    const friendIds = new Set<string>();
    for (const f of friendships) {
      if (f.userLowId === userId) {
        friendIds.add(f.userHighId);
      } else {
        friendIds.add(f.userLowId);
      }
    }
    return friendIds;
  }

  /**
   * Batch calculate mutual friend counts for any user against a reference user's friend network.
   * Runs in 1 single database query!
   */
  static async getMutualCountsMap(
    primaryFriendIds: Set<string>,
    userId: string
  ): Promise<Map<string, number>> {
    const mutualCounts = new Map<string, number>();
    if (primaryFriendIds.size === 0) return mutualCounts;

    const primaryFriendsArr = Array.from(primaryFriendIds);
    const mutualFriendships = await prisma.friendship.findMany({
      where: {
        OR: [
          { userLowId: { in: primaryFriendsArr } },
          { userHighId: { in: primaryFriendsArr } },
        ],
      },
      select: {
        userLowId: true,
        userHighId: true,
      },
    });

    for (const f of mutualFriendships) {
      if (primaryFriendIds.has(f.userLowId) && f.userHighId !== userId) {
        mutualCounts.set(f.userHighId, (mutualCounts.get(f.userHighId) || 0) + 1);
      }
      if (primaryFriendIds.has(f.userHighId) && f.userLowId !== userId) {
        mutualCounts.set(f.userLowId, (mutualCounts.get(f.userLowId) || 0) + 1);
      }
    }

    return mutualCounts;
  }

  /**
   * Calculate mutual friend count between two users.
   */
  static async getMutualFriends(userAId: string, userBId: string) {
    if (userAId === userBId) return { count: 0, sample: [] };

    const [friendsA, friendsB] = await Promise.all([
      this.getFriendIdsForUser(userAId),
      this.getFriendIdsForUser(userBId),
    ]);

    const mutualIds: string[] = [];
    for (const id of friendsA) {
      if (friendsB.has(id)) {
        mutualIds.push(id);
      }
    }

    let sample: any[] = [];
    if (mutualIds.length > 0) {
      sample = await prisma.user.findMany({
        where: { id: { in: mutualIds.slice(0, 3) }, ...visibleAccount },
        select: {
          id: true,
          name: true,
          image: true,
        },
      });
    }

    return {
      count: mutualIds.length,
      sample,
    };
  }

  /**
   * Get all accepted friends of a user.
   */
  static async getFriends(userId: string, currentUserId?: string, search?: string) {
    const resolvedUserId = await this.resolveUserId(userId, currentUserId);
    const friendships = await prisma.friendship.findMany({
      where: {
        OR: [{ userLowId: resolvedUserId }, { userHighId: resolvedUserId }],
        userLow: visibleAccount,
        userHigh: visibleAccount,
      },
      include: {
        userLow: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            profile: {
              select: {
                username: true,
                emailVisibility: true,
                contactVisibility: true,
                city: true,
                work: true,
                bio: true,
              },
            },
          },
        },
        userHigh: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            profile: {
              select: {
                username: true,
                emailVisibility: true,
                contactVisibility: true,
                city: true,
                work: true,
                bio: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const viewerId = currentUserId || resolvedUserId;
    let viewerMutualCounts: Map<string, number> | null = null;
    let viewerFriends: Set<string> | undefined;
    if (viewerId !== resolvedUserId) {
      viewerFriends = await this.getFriendIdsForUser(viewerId);
      viewerMutualCounts = await this.getMutualCountsMap(viewerFriends, viewerId);
    }

    const friends = friendships.map((f) => {
      const isLow = f.userLowId === resolvedUserId;
      const target = isLow ? f.userHigh : f.userLow;

      const mutualCount = viewerMutualCounts ? viewerMutualCounts.get(target.id) || 0 : 0;

      const isFriend = Boolean(currentUserId && (currentUserId === resolvedUserId || viewerFriends?.has(target.id)));
      const canSeeEmail = canViewProfileField(getContactVisibility(target.profile).emailVisibility, currentUserId === target.id, isFriend);
      return {
        id: target.id,
        name: target.name,
        email: canSeeEmail ? target.email : '',
        username: target.profile?.username || target.email?.split('@')[0] || '',
        image: target.image || null,
        city: target.profile?.city || null,
        work: target.profile?.work || null,
        bio: target.profile?.bio || null,
        mutualFriends: mutualCount,
        friendshipId: f.id,
        since: f.createdAt,
      };
    });

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      return friends.filter(
        (f) =>
          (f.name || '').toLowerCase().includes(q) ||
          (f.username || '').toLowerCase().includes(q) ||
          (f.city && f.city.toLowerCase().includes(q))
      );
    }

    return friends;
  }

  /**
   * Get incoming pending friend requests for a user.
   */
  static async getFriendRequests(userId: string) {
    const [requests, myFriendIds] = await Promise.all([
      prisma.friendshipRequest.findMany({
        where: {
          receiverId: userId,
          status: 'PENDING',
          sender: visibleAccount,
        },
        include: {
          sender: {
            select: {
              id: true,
              name: true,
              image: true,
              profile: {
                select: {
                  username: true,
                  city: true,
                  work: true,
                  bio: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.getFriendIdsForUser(userId),
    ]);

    const mutualCounts = await this.getMutualCountsMap(myFriendIds, userId);

    const result = requests.map((req) => {
      const mutualCount = mutualCounts.get(req.sender.id) || 0;

      return {
        id: req.id,
        senderId: req.senderId,
        receiverId: req.receiverId,
        status: req.status,
        userId: req.sender.id,
        name: req.sender.name,
        username: req.sender.profile?.username || '',
        image: req.sender.image || null,
        city: req.sender.profile?.city || null,
        work: req.sender.profile?.work || null,
        bio: req.sender.profile?.bio || null,
        mutualFriends: mutualCount,
        sender: {
          id: req.sender.id,
          name: req.sender.name,
          image: req.sender.image || null,
          username: req.sender.profile?.username || '',
          city: req.sender.profile?.city || null,
          bio: req.sender.profile?.bio || null,
        },
        createdAt: req.createdAt,
      };
    });

    return result;
  }

  /**
   * Facebook-style People You May Know (PYMK) suggestions.
   */
  static async getSuggestions(userId: string, limit: number = 25) {
    const [myFriendIds, blocksIssued, blocksReceived, pendingRequests, myUser] = await Promise.all([
      this.getFriendIdsForUser(userId),
      prisma.userBlock.findMany({ where: { blockerId: userId }, select: { blockedId: true } }),
      prisma.userBlock.findMany({ where: { blockedId: userId }, select: { blockerId: true } }),
      prisma.friendshipRequest.findMany({
        where: {
          OR: [{ senderId: userId }, { receiverId: userId }],
          status: 'PENDING',
        },
        select: { senderId: true, receiverId: true },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          profile: {
            select: { city: true, work: true, education: true },
          },
        },
      }),
    ]);

    const excludeIds = new Set<string>();
    excludeIds.add(userId);
    myFriendIds.forEach((id) => excludeIds.add(id));
    blocksIssued.forEach((b) => excludeIds.add(b.blockedId));
    blocksReceived.forEach((b) => excludeIds.add(b.blockerId));
    pendingRequests.forEach((r) => {
      excludeIds.add(r.senderId);
      excludeIds.add(r.receiverId);
    });

    const myCity = myUser?.profile?.city?.trim().toLowerCase();
    const myWork = myUser?.profile?.work?.trim().toLowerCase();
    const myEducation = myUser?.profile?.education?.trim().toLowerCase();

    // Query candidates and compute mutual friend counts concurrently
    const [candidates, mutualCounts] = await Promise.all([
      prisma.user.findMany({
        where: {
          id: { notIn: Array.from(excludeIds) },
          status: 'ACTIVE',
          isBanned: false,
        },
        select: {
          id: true,
          name: true,
          image: true,
          profile: {
            select: {
              username: true,
              city: true,
              work: true,
              education: true,
              bio: true,
            },
          },
        },
        take: 120, // ample candidate pool for scoring
      }),
      this.getMutualCountsMap(myFriendIds, userId),
    ]);

    const scored = candidates.map((candidate) => {
      const mutualCount = mutualCounts.get(candidate.id) || 0;
      const candidateCity = candidate.profile?.city?.trim().toLowerCase();
      const candidateWork = candidate.profile?.work?.trim().toLowerCase();
      const candidateEducation = candidate.profile?.education?.trim().toLowerCase();

      const sameCity = Boolean(
        myCity && candidateCity && (myCity.includes(candidateCity) || candidateCity.includes(myCity))
      );
      const sameWork = Boolean(
        myWork && candidateWork && (myWork.includes(candidateWork) || candidateWork.includes(myWork))
      );
      const sameEducation = Boolean(
        myEducation && candidateEducation && (myEducation.includes(candidateEducation) || candidateEducation.includes(myEducation))
      );

      // Facebook PYMK Scoring:
      // High weight on mutual friends, bonuses for same city, education, workplace, and profile photo
      const score =
        mutualCount * 100 +
        (sameCity ? 25 : 0) +
        (sameEducation ? 20 : 0) +
        (sameWork ? 15 : 0) +
        (candidate.image ? 5 : 0);

      let reason = 'Suggested for you';
      if (mutualCount > 0) {
        reason = `${mutualCount} mutual ${mutualCount === 1 ? 'friend' : 'friends'}`;
      } else if (sameEducation && candidate.profile?.education) {
        reason = `Studied at ${candidate.profile.education}`;
      } else if (sameWork && candidate.profile?.work) {
        reason = `Works at ${candidate.profile.work}`;
      } else if (sameCity && candidate.profile?.city) {
        reason = `Lives in ${candidate.profile.city}`;
      }

      return {
        id: candidate.id,
        name: candidate.name,
        username: candidate.profile?.username || '',
        image: candidate.image || null,
        city: candidate.profile?.city || null,
        work: candidate.profile?.work || null,
        education: candidate.profile?.education || null,
        bio: candidate.profile?.bio || null,
        mutualFriends: mutualCount,
        reason,
        score,
      };
    });

    // Sort by highest mutual score first, then alphabetically
    scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    return scored.slice(0, limit);
  }

  /**
   * Get relationship status between current user and target user.
   */
  static async getRelationshipStatus(currentUserId: string, targetUserId: string) {
    const resolvedTargetId = await this.resolveUserId(targetUserId, currentUserId);
    if (currentUserId === resolvedTargetId) {
      const friendsCount = await prisma.friendship.count({
        where: { OR: [{ userLowId: currentUserId }, { userHighId: currentUserId }] },
      });
      return { status: 'SELF', friendsCount, mutualCount: 0 };
    }

    // Check blocks
    const [blockByMe, blockByTarget] = await Promise.all([
      prisma.userBlock.findUnique({
        where: { blockerId_blockedId: { blockerId: currentUserId, blockedId: resolvedTargetId } },
      }),
      prisma.userBlock.findUnique({
        where: { blockerId_blockedId: { blockerId: resolvedTargetId, blockedId: currentUserId } },
      }),
    ]);

    if (blockByMe) return { status: 'BLOCKING', friendsCount: 0, mutualCount: 0 };
    if (blockByTarget) return { status: 'BLOCKED', friendsCount: 0, mutualCount: 0 };

    const { userLowId, userHighId } = getCanonicalPair(currentUserId, resolvedTargetId);

    const [friendship, sentRequest, receivedRequest, mutual] = await Promise.all([
      prisma.friendship.findUnique({
        where: { userLowId_userHighId: { userLowId, userHighId } },
      }),
      prisma.friendshipRequest.findUnique({
        where: { senderId_receiverId: { senderId: currentUserId, receiverId: resolvedTargetId } },
      }),
      prisma.friendshipRequest.findUnique({
        where: { senderId_receiverId: { senderId: resolvedTargetId, receiverId: currentUserId } },
      }),
      this.getMutualFriends(currentUserId, resolvedTargetId),
    ]);

    const targetFriendsCount = await prisma.friendship.count({
      where: { OR: [{ userLowId: resolvedTargetId }, { userHighId: resolvedTargetId }] },
    });

    if (friendship) {
      return {
        status: 'FRIENDS',
        friendsCount: targetFriendsCount,
        mutualCount: mutual.count,
        mutualSample: mutual.sample,
      };
    }

    if (sentRequest && sentRequest.status === 'PENDING') {
      return {
        status: 'REQUEST_SENT',
        requestId: sentRequest.id,
        friendsCount: targetFriendsCount,
        mutualCount: mutual.count,
        mutualSample: mutual.sample,
      };
    }

    if (receivedRequest && receivedRequest.status === 'PENDING') {
      return {
        status: 'REQUEST_RECEIVED',
        requestId: receivedRequest.id,
        friendsCount: targetFriendsCount,
        mutualCount: mutual.count,
        mutualSample: mutual.sample,
      };
    }

    return {
      status: 'NONE',
      friendsCount: targetFriendsCount,
      mutualCount: mutual.count,
      mutualSample: mutual.sample,
    };
  }

  /**
   * Send a friend request (or auto-accept if crossed request exists).
   */
  static async sendFriendRequest(senderId: string, rawReceiverId: string) {
    const receiverId = await this.resolveUserId(rawReceiverId, senderId);
    if (senderId === receiverId) {
      throw new Error('You cannot send a friend request to yourself');
    }

    // Check blocks
    const receiver = await prisma.user.findFirst({
      where: { id: receiverId, ...visibleAccount, isBanned: false },
      select: { id: true },
    });
    if (!receiver) throw new NotFoundError('This profile is unavailable.');

    const pair = getCanonicalPair(senderId, receiverId);
    const result = await prisma.$transaction(async (tx) => {
      await lockRelationshipUsers(tx, senderId, receiverId);
      if (await tx.userBlock.findFirst({ where: blockBetween(senderId, receiverId), select: { blockerId: true } })) {
        throw new Error('Unable to send friend request to this user');
      }

      if (await tx.friendship.findUnique({ where: { userLowId_userHighId: pair } })) {
        return { status: 'FRIENDS', message: 'You are already friends' } as const;
      }

      const reverseRequest = await tx.friendshipRequest.findUnique({
        where: { senderId_receiverId: { senderId: receiverId, receiverId: senderId } },
      });
      if (reverseRequest?.status === 'PENDING') {
        const { count } = await tx.friendshipRequest.updateMany({
          where: { id: reverseRequest.id, status: 'PENDING' },
          data: { status: 'ACCEPTED' },
        });
        if (count) {
          await tx.friendship.upsert({ where: { userLowId_userHighId: pair }, update: {}, create: pair });
          return { status: 'FRIENDS', accepted: true, message: 'Mutual request detected, you are now friends!' } as const;
        }
      }

      const request = await tx.friendshipRequest.upsert({
        where: { senderId_receiverId: { senderId, receiverId } },
        update: { status: 'PENDING' },
        create: { senderId, receiverId, status: 'PENDING' },
      });
      return { status: 'REQUEST_SENT', requestId: request.id, message: 'Friend request sent' } as const;
    });

    if ('accepted' in result) {
      await Promise.all([
        NotificationService.resolveFriendRequestNotification(senderId, receiverId, 'ACCEPTED'),
        NotificationService.notifyFriendAccepted(senderId, receiverId),
      ]).catch(() => {});
    } else if (result.status === 'REQUEST_SENT') {
      await NotificationService.notifyFriendRequest(senderId, receiverId, result.requestId).catch(() => {});
    }

    return { success: true, status: result.status, message: result.message };
  }

  /**
   * Accept an incoming friend request.
   */
  static async acceptFriendRequest(currentUserId: string, requestIdOrSenderId: string) {
    const request = await prisma.friendshipRequest.findFirst({
      where: {
        receiverId: currentUserId,
        status: 'PENDING',
        OR: [{ id: requestIdOrSenderId }, { senderId: requestIdOrSenderId }],
      },
    });

    if (!request) {
      throw new Error('Pending friend request not found');
    }

    const { userLowId, userHighId } = getCanonicalPair(request.senderId, currentUserId);

    await prisma.$transaction(async (tx) => {
      await lockRelationshipUsers(tx, currentUserId, request.senderId);
      if (await tx.userBlock.findFirst({
        where: blockBetween(currentUserId, request.senderId), select: { blockerId: true },
      })) throw new Error('Pending friend request not found');

      const { count } = await tx.friendshipRequest.updateMany({
        where: { id: request.id, status: 'PENDING' },
        data: { status: 'ACCEPTED' },
      });
      if (!count) throw new Error('Pending friend request not found');
      await tx.friendship.upsert({
        where: { userLowId_userHighId: { userLowId, userHighId } },
        update: {},
        create: { userLowId, userHighId },
      });
    });

    await Promise.all([
      NotificationService.resolveFriendRequestNotification(
        currentUserId,
        request.senderId,
        'ACCEPTED'
      ),
      NotificationService.notifyFriendAccepted(currentUserId, request.senderId),
    ]).catch(() => {});

    return { success: true, message: 'Friend request accepted' };
  }

  /**
   * Decline an incoming friend request.
   */
  static async declineFriendRequest(currentUserId: string, requestIdOrSenderId: string) {
    const request = await prisma.friendshipRequest.findFirst({
      where: {
        receiverId: currentUserId,
        status: 'PENDING',
        OR: [{ id: requestIdOrSenderId }, { senderId: requestIdOrSenderId }],
      },
    });

    if (!request) {
      return { success: true, message: 'Friend request already processed' };
    }

    await prisma.friendshipRequest.update({
      where: { id: request.id },
      data: { status: 'DECLINED' },
    });

    await NotificationService.resolveFriendRequestNotification(
      currentUserId,
      request.senderId,
      'DECLINED'
    ).catch(() => {});

    return { success: true, message: 'Friend request declined' };
  }

  /**
   * Cancel an outgoing friend request.
   */
  static async cancelFriendRequest(senderId: string, rawReceiverId: string) {
    const receiverId = await this.resolveUserId(rawReceiverId, senderId);
    const request = await prisma.friendshipRequest.findFirst({
      where: {
        senderId,
        receiverId,
        status: 'PENDING',
      },
    });

    if (request) {
      await prisma.friendshipRequest.update({
        where: { id: request.id },
        data: { status: 'CANCELLED' },
      });

      await NotificationService.resolveFriendRequestNotification(
        receiverId,
        senderId,
        'CANCELLED'
      ).catch(() => {});
    }

    return { success: true, message: 'Friend request cancelled' };
  }

  /**
   * Unfriend a user.
   */
  static async unfriend(currentUserId: string, rawTargetUserId: string) {
    const targetUserId = await this.resolveUserId(rawTargetUserId, currentUserId);
    const { userLowId, userHighId } = getCanonicalPair(currentUserId, targetUserId);

    await prisma.$transaction([
      prisma.friendship.deleteMany({
        where: { userLowId, userHighId },
      }),
      prisma.friendshipRequest.deleteMany({
        where: {
          OR: [
            { senderId: currentUserId, receiverId: targetUserId },
            { senderId: targetUserId, receiverId: currentUserId },
          ],
        },
      }),
    ]);

    invalidateMessengerTyping(currentUserId, targetUserId);
    return { success: true, message: 'Friend removed' };
  }

  /**
   * Block a user.
   */
  static async blockUser(blockerId: string, rawBlockedId: string) {
    const blockedId = await this.resolveUserId(rawBlockedId, blockerId);
    if (blockerId === blockedId) {
      throw new Error('You cannot block yourself');
    }

    const { userLowId, userHighId } = getCanonicalPair(blockerId, blockedId);

    await prisma.$transaction(async (tx) => {
      await lockRelationshipUsers(tx, blockerId, blockedId);
      await tx.userBlock.upsert({
        where: { blockerId_blockedId: { blockerId, blockedId } },
        update: {},
        create: { blockerId, blockedId },
      });
      await tx.friendship.deleteMany({ where: { userLowId, userHighId } });
      await tx.friendshipRequest.deleteMany({ where: { OR: [
        { senderId: blockerId, receiverId: blockedId },
        { senderId: blockedId, receiverId: blockerId },
      ] } });
      await tx.follow.deleteMany({ where: followsBetween(blockerId, blockedId) });
    });

    await endCallsBetween(blockerId, blockedId).catch(() => {});
    invalidateMessengerTyping(blockerId, blockedId);
    emitToUser(blockerId, 'messenger:privacy-changed', { peerId: blockedId });
    emitToUser(blockedId, 'messenger:privacy-changed', { peerId: blockerId });
    return { success: true, message: 'User blocked' };
  }

  /**
   * Unblock a user.
   */
  static async unblockUser(blockerId: string, blockedId: string) {
    await prisma.$transaction(async (tx) => {
      await lockRelationshipUsers(tx, blockerId, blockedId);
      const { count } = await tx.userBlock.deleteMany({ where: { blockerId, blockedId } });
      // Older blocks could leave follows behind.
      if (count) await tx.follow.deleteMany({ where: followsBetween(blockerId, blockedId) });
    });

    invalidateMessengerTyping(blockerId, blockedId);
    return { success: true, message: 'User unblocked' };
  }

  /**
   * Get blocked users list.
   */
  static async getBlockedUsers(currentUserId: string) {
    const blocks = await prisma.userBlock.findMany({
      where: { blockerId: currentUserId },
      include: {
        blocked: {
          select: {
            id: true,
            name: true,
            image: true,
            profile: { select: { username: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return blocks.map((b) => ({
      id: b.blocked.id,
      name: b.blocked.name,
      username: b.blocked.profile?.username,
      image: b.blocked.image,
      blockedAt: b.createdAt,
    }));
  }
}

export default FriendsService;


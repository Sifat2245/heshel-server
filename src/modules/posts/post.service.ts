import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Prisma, type Post } from '../../generated/prisma/client.js';
import { groupPostAccess, visiblePosts } from './post-visibility.js';
import prisma from '../../lib/prisma.js';
import { paginationUtils } from '../../shared/pagination/pagination.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { FriendsService } from '../friends/friends.service.js';
import { NotificationService } from '../notifications/notification.service.js';
import { lockGroupRow } from '../groups/group-visibility.js';
import { assertNotGroupBanned } from '../groups/group-ban.service.js';
import { setPostReaction } from './post-reactions.service.js';
import { env } from '../../config/env.js';

const db = prisma as any;

const attachAuthorGroupRoles = async <
  T extends { groupId?: string | null; authorId?: string | null; group?: any }
>(
  posts: T[],
  viewerUserId?: string
): Promise<(T & { authorGroupRole: string | null })[]> => {
  const groupPosts = posts.filter((p) => p.groupId && p.authorId);
  if (groupPosts.length === 0) {
    return posts.map((p) => ({ ...p, authorGroupRole: null }));
  }

  const groupIds = Array.from(new Set(groupPosts.map((p) => p.groupId as string)));
  const userIds = Array.from(
    new Set([
      ...groupPosts.map((p) => p.authorId as string),
      ...(viewerUserId ? [viewerUserId] : []),
    ])
  );

  const memberships = await prisma.groupMember.findMany({
    where: {
      groupId: { in: groupIds },
      userId: { in: userIds },
      isApproved: true,
    },
    select: {
      groupId: true,
      userId: true,
      role: true,
    },
  });

  const roleMap = new Map<string, string>();
  for (const m of memberships) {
    roleMap.set(`${m.groupId}:${m.userId}`, m.role);
  }

  return posts.map((post) => {
    if (!post.groupId || !post.authorId) {
      return { ...post, authorGroupRole: null };
    }
    const effectiveOwnerId = post.group?.ownerId || post.group?.createdById;
    const authorGroupRole =
      effectiveOwnerId && effectiveOwnerId === post.authorId
        ? 'ADMIN'
        : roleMap.get(`${post.groupId}:${post.authorId}`) || null;

    const viewerIsMember = viewerUserId
      ? (effectiveOwnerId && effectiveOwnerId === viewerUserId) ||
        roleMap.has(`${post.groupId}:${viewerUserId}`)
      : false;

    return {
      ...post,
      authorGroupRole,
      group: post.group
        ? {
            ...post.group,
            isMember: viewerIsMember,
          }
        : post.group,
    };
  });
};

const filterOriginalPosts = async <T extends { originalPost?: { id: string } | null }>(
  posts: T[],
  viewerId?: string,
) => {
  const ids = posts.flatMap((post) => post.originalPost ? [post.originalPost.id] : []);
  if (!ids.length) return posts;

  const visible = await prisma.post.findMany({
    where: { id: { in: ids }, ...visiblePosts(viewerId) },
    select: { id: true },
  });
  const visibleIds = new Set(visible.map((post) => post.id));
  return posts.map((post) => post.originalPost && !visibleIds.has(post.originalPost.id)
    ? { ...post, originalPost: null, originalPostId: null }
    : post);
};

interface GetFeedParams extends Record<string, unknown> {
  page?: string;
  limit?: string;
  type?: string;
  cuisine?: string;
  search?: string;
  authorId?: string;
  groupId?: string;
  filter?: string;
}

const getFeed = async (query: GetFeedParams, currentUserId?: string) => {
  const { page, limit, skip } = paginationUtils.getPaginationOptions(query);
  const { type, cuisine, search, authorId, groupId, filter } = query;

  const where: any = {
    status: 'PUBLISHED',
    deletedAt: null,
  };

  if (type && ['CASUAL', 'RECIPE', 'REPOST', 'POLL'].includes(type.toUpperCase())) {
    where.postType = type.toUpperCase();
  }

  if (cuisine) {
    where.cuisine = { equals: cuisine, mode: 'insensitive' };
  }

  if (authorId) {
    where.authorId = authorId;
  }

  if (groupId) {
    where.groupId = groupId;
  }

  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { caption: { contains: search, mode: 'insensitive' } },
      { cuisine: { contains: search, mode: 'insensitive' } },
    ];
  }

  if (filter === 'FOLLOWING' && currentUserId) {
    const followingUsers = await prisma.follow.findMany({
      where: { followerId: currentUserId },
      select: { followingId: true },
    });
    const followingIds = followingUsers.map((f) => f.followingId);
    where.authorId = { in: [...followingIds, currentUserId] };
  }

  // Filter out any posts from blocked/blocking users
  if (currentUserId) {
    const blocks = await prisma.userBlock.findMany({
      where: {
        OR: [{ blockerId: currentUserId }, { blockedId: currentUserId }],
      },
      select: { blockerId: true, blockedId: true },
    });

    if (blocks.length > 0) {
      const blockedIds = blocks.map((b) => (b.blockerId === currentUserId ? b.blockedId : b.blockerId));
      if (authorId && blockedIds.includes(authorId)) {
        return { data: [], meta: { page, limit, total: 0, totalPages: 0 } };
      }
      if (where.authorId && typeof where.authorId === 'object' && where.authorId.in) {
        where.authorId.in = where.authorId.in.filter((id: string) => !blockedIds.includes(id));
      } else if (!where.authorId) {
        where.authorId = { notIn: blockedIds };
      }
    }
  }

  // Audience & Privacy Filter (Phase 4)
  // PUBLIC: visible to everyone
  // FRIENDS: visible only to accepted friends
  // ONLY_ME: visible only to the author
  if (currentUserId) {
    const friendIdsSet = await FriendsService.getFriendIdsForUser(currentUserId);
    const friendIds = Array.from(friendIdsSet);

    if (authorId) {
      if (authorId !== currentUserId) {
        // Viewing someone else's profile
        const isFriend = friendIdsSet.has(authorId);
        if (isFriend) {
          where.audience = { in: ['PUBLIC', 'FRIENDS'] };
        } else {
          where.audience = 'PUBLIC';
        }
      }
      // If authorId === currentUserId, the user can see all their own posts (PUBLIC, FRIENDS, ONLY_ME)
    } else {
      // General feed (no specific authorId requested)
      const audienceOr: any[] = [
        { authorId: currentUserId }, // Author sees all their own posts
        { audience: 'PUBLIC' },      // Public posts from anyone
      ];
      if (friendIds.length > 0) {
        audienceOr.push({
          audience: 'FRIENDS',
          authorId: { in: friendIds }, // Friends-only posts from user's friends
        });
      }

      if (where.OR) {
        where.AND = [
          { OR: where.OR },
          { OR: audienceOr },
        ];
        delete where.OR;
      } else {
        where.OR = audienceOr;
      }
    }
  } else {
    // Unauthenticated visitor: can only see PUBLIC posts
    where.audience = 'PUBLIC';
  }

  where.AND = [
    ...(where.AND || []),
    ...(filter === 'PROFILE' ? [{ groupId: null }] : []),
    groupPostAccess(currentUserId, Boolean(groupId)),
  ];

  const [posts, total] = await Promise.all([
    prisma.post.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            email: Boolean(currentUserId),
            image: true,
            role: true,
          },
        },
        group: {
          select: {
            id: true,
            name: true,
            slug: true,
            avatar: true,
            privacy: true,
          },
        },
        originalPost: {
          include: {
            author: {
              select: {
                id: true,
                name: true,
                image: true,
                role: true,
              },
            },
          },
        },
        _count: {
          select: {
            likes: true,
            comments: true,
            reposts: true,
          },
        },
        likes: currentUserId
          ? {
              where: { userId: currentUserId },
              select: { id: true },
            }
          : false,
        poll: {
          include: {
            post: { select: { authorId: true } },
            options: {
              include: {
                votes: {
                  include: {
                    user: { select: { id: true, name: true, image: true, role: true } },
                  },
                },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    }),
    prisma.post.count({ where }),
  ]);

  const formattedPosts = (await filterOriginalPosts(posts, currentUserId)).map((post: any) => ({
    ...post,
    likeCount: post._count.likes,
    commentCount: post._count.comments,
    repostCount: post._count.reposts,
    hasLiked: currentUserId ? post.likes && post.likes.length > 0 : false,
    likes: undefined,
  }));

  const meta = paginationUtils.getPaginationMeta(page, limit, total);
  return { meta, data: formattedPosts };
};

const getPostById = async (id: string, currentUserId?: string, includeComments = true) => {
  const post = await prisma.post.findFirst({
    where: { id, ...visiblePosts(currentUserId, true) },
    include: {
      author: {
        select: {
          id: true,
          name: true,
          email: Boolean(currentUserId),
          image: true,
          role: true,
          bio: true,
        },
      },
      group: {
        select: {
          id: true,
          name: true,
          slug: true,
          avatar: true,
          coverImage: true,
          privacy: true,
          status: true,
          ownerId: true,
          createdById: true,
        },
      },
      originalPost: {
        include: {
          author: {
            select: {
              id: true,
              name: true,
              image: true,
            },
          },
        },
      },
      comments: includeComments ? {
        where: { parentId: null },
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              image: true,
            },
          },
          _count: {
            select: { likes: true },
          },
          likes: currentUserId
            ? {
                where: { userId: currentUserId },
                select: { id: true },
              }
            : false,
          replies: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  image: true,
                },
              },
              _count: {
                select: { likes: true },
              },
              likes: currentUserId
                ? {
                    where: { userId: currentUserId },
                    select: { id: true },
                  }
                : false,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      } : false,
      poll: {
        include: {
          post: { select: { authorId: true } },
          options: {
            include: {
              votes: includeComments
                ? { include: { user: { select: { id: true, name: true, image: true, role: true } } } }
                : { select: { userId: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      },
      _count: {
        select: {
          likes: true,
          comments: true,
          reposts: true,
        },
      },
      likes: currentUserId
        ? {
            where: { userId: currentUserId },
            select: { id: true },
          }
        : false,
    },
  });

  if (!post || post.deletedAt) {
    throw new NotFoundError('Post not found');
  }

  const [withRole] = await attachAuthorGroupRoles(
    await filterOriginalPosts([post], currentUserId),
    currentUserId,
  );

  return {
    ...withRole,
    likeCount: post._count.likes,
    commentCount: post._count.comments,
    repostCount: post._count.reposts,
    hasLiked: currentUserId ? (post as any).likes && (post as any).likes.length > 0 : false,
    likes: undefined,
  };
};

export async function preparePostCreation(authorId: string, postData: any, originalPostId?: string) {
  const {
    postType = 'CASUAL',
    audience = 'PUBLIC',
    caption,
    title,
    image,
    images = [],
    ingredients,
    instructions,
    preparationTime,
    servings,
    cuisine,
    categories = [],
    groupId,
  } = postData;

  const validAudience = ['PUBLIC', 'FRIENDS', 'ONLY_ME'].includes(audience)
    ? audience
    : 'PUBLIC';

  const resolvedImages: string[] =
    Array.isArray(images) && images.length > 0
      ? images
      : image
      ? [image]
      : [];

  const primaryImage = resolvedImages[0] || image || null;

  if (postType === 'RECIPE' && (!title || !ingredients || !instructions)) {
    throw new Error('Recipe title, ingredients, and step instructions are required.');
  }

  const pollData = postData.poll;
  let cleanPollQuestion = '';
  let cleanPollOptions: string[] = [];

  if (postType === 'POLL' || pollData) {
    if (!pollData || !pollData.question || !Array.isArray(pollData.options)) {
      throw new Error('Poll question and answers are required.');
    }
    cleanPollQuestion = pollData.question.trim();
    cleanPollOptions = pollData.options
      .map((o: any) => (typeof o === 'string' ? o.trim() : ''))
      .filter(Boolean);

    if (cleanPollQuestion.length < 8 || cleanPollQuestion.length > 200) {
      throw new Error('Write a question between 8 and 200 characters.');
    }
    if (cleanPollOptions.length < 2 || cleanPollOptions.length > 6) {
      throw new Error('Add between two and six answers.');
    }
    if (
      new Set(cleanPollOptions.map((o: string) => o.toLowerCase())).size !==
      cleanPollOptions.length
    ) {
      throw new Error('Each answer needs to be different.');
    }
  }

  const [mentionedUserIds, taggedUserIds] = await Promise.all([
    NotificationService.resolveMentionedUserIdsFromContent(
      typeof caption === 'string' ? caption : '',
      Array.isArray(postData.mentionedUserIds) ? postData.mentionedUserIds : [],
      authorId,
    ),
    NotificationService.resolveTaggedUserIds(
      Array.isArray(postData.taggedUserIds) ? postData.taggedUserIds : [],
      authorId,
    ),
  ]);

  const writePost = (client: Prisma.TransactionClient, status: 'PUBLISHED' | 'PENDING_APPROVAL') => client.post.create({
    data: {
      authorId,
      groupId: groupId || null,
      originalPostId,
      postType,
      status,
      audience: groupId ? 'PUBLIC' : (validAudience as any),
      caption,
      mentionedUserIds,
      taggedUserIds,
      title: title || null,
      image: primaryImage,
      images: resolvedImages,
      ingredients: postType === 'RECIPE' ? ingredients : null,
      instructions: postType === 'RECIPE' ? instructions : null,
      preparationTime: preparationTime ? parseInt(preparationTime) : null,
      servings: servings ? parseInt(servings) : null,
      cuisine: cuisine || null,
      categories: Array.isArray(categories) ? categories : [],
      poll:
        (postType === 'POLL' || pollData) &&
        cleanPollQuestion &&
        cleanPollOptions.length >= 2
          ? {
              create: {
                question: cleanPollQuestion,
                multiple: Boolean(pollData?.multiple),
                expiresAt: pollData?.expiresAt
                  ? new Date(pollData.expiresAt)
                  : null,
                options: {
                  create: cleanPollOptions.map((text: string) => ({ text })),
                },
              },
            }
          : undefined,
    },
    include: {
      author: {
        select: { id: true, name: true, image: true, role: true },
      },
      group: {
        select: {
          id: true,
          name: true,
          slug: true,
          avatar: true,
          coverImage: true,
          privacy: true,
          status: true,
          ownerId: true,
          createdById: true,
        },
      },
      poll: {
        include: {
          post: { select: { authorId: true } },
          options: {
            include: {
              votes: {
                include: {
                  user: { select: { id: true, name: true, image: true, role: true } },
                },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      },
    },
  });

  return async (tx: Prisma.TransactionClient) => {
    if (!groupId) return writePost(tx, 'PUBLISHED');
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findUnique({
      where: { id: groupId },
      select: {
        status: true, ownerId: true, createdById: true, requiresPostApproval: true,
        members: { where: { userId: authorId, isApproved: true }, select: { role: true } },
      },
    });
    if (!group || group.status === 'DELETED') throw new Error('Target group not found.');
    if (group.status === 'PAUSED') throw new Error('This group is currently paused and not accepting new posts.');
    if (group.status === 'ARCHIVED') throw new Error('This group has been archived.');
    const member = group.members[0];
    if (!member) throw new Error('You are not an approved member of this group.');
    const isOwner = (group.ownerId ?? group.createdById) === authorId;
    return writePost(tx, group.requiresPostApproval && !isOwner && member.role === 'MEMBER'
      ? 'PENDING_APPROVAL' : 'PUBLISHED');
  };
}

export async function notifyPostCreated(newPost: Awaited<ReturnType<Awaited<ReturnType<typeof preparePostCreation>>>>) {
  if (newPost.status === 'PUBLISHED') {
    await NotificationService.notifyPostMentions(newPost).catch(console.error);
  } else if (newPost.group) {
    await NotificationService.notifyGroupPostPending(newPost, newPost.group).catch(console.error);
  }
}

const createPost = async (authorId: string, postData: any, _userRole: string, originalPostId?: string) => {
  const write = await preparePostCreation(authorId, postData, originalPostId);
  const newPost = postData.groupId ? await prisma.$transaction(write) : await write(prisma);
  await notifyPostCreated(newPost);
  const [withRole] = await attachAuthorGroupRoles([newPost], authorId);
  return withRole;
};

const repostPost = async (
  authorId: string,
  originalPostId: string,
  caption?: string,
  groupId?: string,
  audience?: any,
) => {
  if (!originalPostId) throw new Error('Original post ID is required to share.');

  const original = await prisma.post.findFirst({
    where: { id: originalPostId, ...visiblePosts(authorId) },
  });
  if (!original) throw new Error('Original post not found.');

  if (original.audience === 'ONLY_ME') {
    throw new Error('This post is private and cannot be shared.');
  }

  const resolvedGroupId =
    typeof groupId === 'string' &&
    groupId.trim() &&
    !['PUBLIC', 'FRIENDS', 'ONLY_ME'].includes(groupId)
      ? groupId.trim()
      : null;

  if (resolvedGroupId) {
    return createPost(authorId, {
      groupId: resolvedGroupId,
      postType: 'REPOST',
      caption,
    }, 'USER', original.id);
  }

  return await prisma.post.create({
    data: {
      authorId,
      groupId: resolvedGroupId,
      postType: 'REPOST',
      status: 'PUBLISHED',
      audience: audience || 'PUBLIC',
      caption,
      originalPostId: original.id,
    },
    include: {
      author: { select: { id: true, name: true, image: true } },
      originalPost: {
        include: {
          author: { select: { id: true, name: true, image: true } },
        },
      },
    },
  });
};

const toggleLike = async (userId: string, postId: string) => {
  const { myReaction, total } = await setPostReaction(userId, postId, 'toggle');
  return { liked: Boolean(myReaction), likeCount: total };
};

const toggleCommentLike = async (userId: string, commentId: string) => {
  const comment = await prisma.comment.findFirst({
    where: { id: commentId, post: visiblePosts(userId) },
  });
  if (!comment) throw new Error('Comment not found.');

  const existing = await db.commentLike.findUnique({
    where: {
      userId_commentId: {
        userId,
        commentId,
      },
    },
  });

  let liked = false;
  if (existing) {
    await db.commentLike.delete({ where: { id: existing.id } });
    liked = false;
  } else {
    await db.commentLike.create({
      data: {
        userId,
        commentId,
      },
    });
    liked = true;
  }

  const likeCount = await db.commentLike.count({
    where: { commentId },
  });

  if (liked) {
    await NotificationService.notifyCommentLike(userId, commentId).catch(() => {});
  } else {
    await NotificationService.removeLikeActor('comment', commentId, comment.userId, userId).catch(() => {});
  }

  return { liked, likeCount };
};

function commentImageUrl(value?: string | null) {
  if (value == null) return null;
  if (typeof value === 'string') {
    if (env.NODE_ENV !== 'production' && value.length < 2_800_000 &&
      /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      return value;
    }
    if (value.length <= 2048 && env.CLOUDINARY_CLOUD_NAME && URL.canParse(value)) {
      const url = new URL(value);
      if (url.origin === 'https://res.cloudinary.com' && !url.username && !url.password &&
        url.pathname.startsWith(`/${env.CLOUDINARY_CLOUD_NAME}/image/upload/`)) {
        return url.href;
      }
    }
  }
  throw new Error('Could not use this image. Upload a new image and try again.');
}

export interface CommentMediaReference {
  provider: 'GIPHY' | 'KLIPY';
  id: string;
}

const createComment = async (
  userId: string,
  postId: string,
  content: string,
  parentId?: string,
  mentionedUserIds: string[] = [],
  image?: string | null,
  media?: CommentMediaReference | null,
) => {
  const text = typeof content === 'string' ? content.trim() : '';
  const imageUrl = commentImageUrl(image);
  if (media) {
    const key = media.provider === 'GIPHY' ? env.GIPHY_API_KEY : env.KLIPY_API_KEY;
    if (!key || !/^[A-Za-z0-9_-]{1,128}$/.test(media.id)) {
      throw new Error('Choose a GIF or sticker from the picker.');
    }
    if (imageUrl) throw new Error('Choose one attachment for your comment.');
  }
  if (!text && !imageUrl && !media) throw new Error('Write a comment or add an attachment.');

  const post = await prisma.post.findFirst({
    where: { id: postId, ...visiblePosts(userId) },
    select: { id: true, isCommentDisabled: true },
  });

  if (!post) throw new Error('Post not found.');

  if (post.isCommentDisabled) {
    throw new Error('Commenting has been turned off for this post.');
  }

  if (parentId && !await prisma.comment.findFirst({
    where: { id: parentId, postId },
    select: { id: true },
  })) {
    throw new Error('Reply target not found on this post.');
  }

  const resolvedMentionIds = await NotificationService.resolveMentionedUserIdsFromContent(
    text,
    mentionedUserIds,
    userId
  );

  const created = await prisma.comment.create({
    data: {
      userId,
      postId,
      parentId: parentId || null,
      content: text,
      ...(imageUrl ? { imageUrl } : {}),
      ...(media ? { media: { provider: media.provider, id: media.id } } : {}),
      mentionedUserIds: resolvedMentionIds,
    },
    include: {
      user: {
        select: { id: true, name: true, image: true, role: true },
      },
      replies: {
        include: {
          user: { select: { id: true, name: true, image: true, role: true } },
        },
      },
    },
  });

  await NotificationService.notifyCommentAndMentions({
    actorId: userId,
    postId,
    commentId: created.id,
    parentId,
    content: created.content,
    mentionedUserIds: resolvedMentionIds,
  }).catch(() => {});

  return created;
};

const deletePost = async (userId: string, userRole: string, postId: string) => {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { group: { include: { members: { where: { userId } } } } },
  });

  if (!post || post.deletedAt) throw new Error('Post not found.');

  const isAuthor = post.authorId === userId;
  const isPlatformStaff = ['ADMIN', 'MODERATOR'].includes(userRole);
  const isGroupStaff =
    post.group &&
    post.group.members[0] &&
    ['ADMIN', 'MODERATOR'].includes(post.group.members[0].role);

  if (!isAuthor && !isPlatformStaff && !isGroupStaff) {
    throw new Error('Not authorized to delete this post.');
  }

  // Soft-delete to trash
  await prisma.post.update({
    where: { id: postId },
    data: { deletedAt: new Date() },
  });

  return { id: postId, trashed: true };
};

const getTrash = async (userId: string) => {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  // Automatically purge any trashed posts that have stayed in trash for over 30 days
  await prisma.post.deleteMany({
    where: {
      authorId: userId,
      deletedAt: {
        lt: thirtyDaysAgo,
      },
    },
  });

  // Retrieve valid trashed posts (within 30-day window)
  const trashedPosts = await prisma.post.findMany({
    where: {
      authorId: userId,
      deletedAt: {
        gte: thirtyDaysAgo,
      },
    },
    orderBy: {
      deletedAt: 'desc',
    },
    include: {
      author: {
        select: {
          id: true,
          name: true,
          image: true,
        },
      },
      _count: {
        select: {
          likes: true,
          comments: true,
        },
      },
    },
  });

  return trashedPosts.map((p) => {
    const deletedTime = p.deletedAt ? new Date(p.deletedAt).getTime() : Date.now();
    const elapsedDays = Math.floor((Date.now() - deletedTime) / (24 * 60 * 60 * 1000));
    const daysRemaining = Math.max(0, 30 - elapsedDays);
    return {
      ...p,
      daysRemaining,
      likeCount: p._count.likes,
      commentCount: p._count.comments,
    };
  });
};

const restorePost = async (userId: string, postId: string) => {
  const post = await prisma.post.findUnique({
    where: { id: postId },
  });

  if (!post || !post.deletedAt) {
    throw new Error('Post not found in trash.');
  }

  if (post.authorId !== userId) {
    throw new Error('Not authorized to restore this post.');
  }
  if (post.groupId && post.status === 'REJECTED') throw new Error('This post was removed by group staff.');

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  if (post.deletedAt < thirtyDaysAgo) {
    await prisma.post.delete({ where: { id: postId } });
    throw new Error('This post has passed the 30-day trash window and was permanently removed.');
  }

  const restored = await prisma.post.update({
    where: { id: postId, OR: [{ groupId: null }, { status: { not: 'REJECTED' } }] },
    data: { deletedAt: null },
  });

  return restored;
};

const permanentDeletePost = async (userId: string, userRole: string, postId: string) => {
  const post = await prisma.post.findUnique({
    where: { id: postId },
  });

  if (!post) {
    throw new Error('Post not found.');
  }

  const isAuthor = post.authorId === userId;
  const isPlatformStaff = ['ADMIN', 'MODERATOR'].includes(userRole);

  if (!isAuthor && !isPlatformStaff) {
    throw new Error('Not authorized to permanently delete this post.');
  }

  await prisma.post.delete({
    where: { id: postId },
  });

  return { id: postId, permanentlyDeleted: true };
};

const emptyTrash = async (userId: string) => {
  const result = await prisma.post.deleteMany({
    where: {
      authorId: userId,
      deletedAt: {
        not: null,
      },
    },
  });

  return { count: result.count };
};

const formatPoll = (
  poll: any,
  currentUserId?: string,
  fallbackAuthorId?: string
) => {
  if (!poll) return null;
  const people = new Set<string>();
  const options = (poll.options || []).map((opt: any) => {
    const voterIds: string[] = Array.isArray(opt.voterIds)
      ? opt.voterIds
      : (opt.votes || []).map((v: any) => v.userId);
    for (const voterId of voterIds) people.add(voterId);
    const hasVoted = currentUserId
      ? voterIds.includes(currentUserId)
      : typeof opt.hasVoted === 'boolean'
      ? opt.hasVoted
      : false;
    const voters = Array.isArray(opt.voters)
      ? opt.voters
      : (opt.votes || []).map((v: any) => v.user).filter(Boolean);
    return {
      id: opt.id,
      pollId: opt.pollId,
      text: opt.text,
      voteCount: voterIds.length,
      voterIds,
      hasVoted,
      voters,
    };
  });

  return {
    id: poll.id,
    postId: poll.postId,
    authorId: poll.post?.authorId || poll.authorId || fallbackAuthorId || '',
    question: poll.question,
    multiple: poll.multiple,
    closed: poll.closed,
    expiresAt: poll.expiresAt ? poll.expiresAt.toISOString() : null,
    totalVotes: people.size,
    options,
    createdAt:
      poll.createdAt instanceof Date
        ? poll.createdAt.toISOString()
        : String(poll.createdAt),
    updatedAt:
      poll.updatedAt instanceof Date
        ? poll.updatedAt.toISOString()
        : poll.updatedAt
        ? String(poll.updatedAt)
        : null,
  };
};

const getPollById = async (pollId: string, currentUserId?: string) => {
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    include: {
      post: { select: { authorId: true } },
      options: {
        include: {
          votes: { select: { userId: true } },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!poll) return null;
  return formatPoll(poll, currentUserId);
};

const withLockedPoll = async <T>(
  pollId: string,
  change: (tx: Prisma.TransactionClient) => Promise<T>,
) => prisma.$transaction(async (tx) => {
  await lockPoll(tx, pollId);
  return change(tx);
});

const votePoll = async (userId: string, pollId: string, optionId: string) => {
  await withLockedPoll(pollId, async (tx) => {
    const poll = await tx.poll.findFirst({
      where: { id: pollId, post: visiblePosts(userId) },
      include: { post: { select: { groupId: true, group: { select: { status: true } } } }, options: true },
    });
    if (!poll) throw new Error('Poll not found.');
    if (poll.closed || (poll.expiresAt && poll.expiresAt <= new Date())) {
      throw new Error('Voting has ended for this poll.');
    }

    if (poll.post.groupId) {
      if (poll.post.group?.status !== 'ACTIVE') {
        throw new Error('This group is not accepting votes.');
      }
      const membership = await tx.groupMember.findFirst({
        where: { groupId: poll.post.groupId, userId, isApproved: true },
      });
      if (!membership) throw new Error('You must be a member of this group to vote.');
    }

    if (!poll.options.some((option) => option.id === optionId)) {
      throw new Error('Option not found.');
    }

    const removed = await tx.pollVote.deleteMany({ where: { userId, optionId } });
    if (removed.count) return;

    if (!poll.multiple) {
      await tx.pollVote.deleteMany({ where: { userId, option: { pollId } } });
    }
    await tx.pollVote.create({ data: { userId, optionId } });
    if (!poll.firstVotedAt) {
      await tx.poll.update({ where: { id: pollId }, data: { firstVotedAt: new Date() } });
    }
  });

  return getPollById(pollId, userId);
};

const togglePollStatus = async (userId: string, userRole: string, pollId: string) => {
  await withLockedPoll(pollId, async (tx) => {
    const poll = await tx.poll.findUniqueOrThrow({
      where: { id: pollId },
      include: { post: { select: { authorId: true, groupId: true } } },
    });
    if (poll.post.authorId !== userId && !['ADMIN', 'MODERATOR'].includes(userRole)) {
      throw new Error('Only the author can change the status of this poll.');
    }
    if (poll.post.groupId) await assertNotGroupBanned(poll.post.groupId, userId, tx);

    const closed = poll.closed || Boolean(poll.expiresAt && poll.expiresAt <= new Date());
    await tx.poll.update({
      where: { id: pollId },
      data: { closed: !closed, expiresAt: closed ? null : poll.expiresAt },
    });
  });

  return getPollById(pollId, userId);
};

export interface PollEditInput {
  question?: string;
  options?: string[];
  multiple?: boolean;
  closed?: boolean;
  expiresAt?: string | null;
}

async function lockPoll(tx: Prisma.TransactionClient, pollId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Poll" WHERE id = ${pollId} FOR UPDATE
  `;
  if (!rows.length) throw new Error('Poll not found.');
}

async function preparePollEdit(tx: Prisma.TransactionClient, pollId: string, input: PollEditInput) {
  await lockPoll(tx, pollId);
  const poll = await tx.poll.findUniqueOrThrow({
    where: { id: pollId },
    include: { options: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  });
  const question = input.question?.trim() ?? poll.question;
  if (question.length < 8 || question.length > 200) {
    throw new Error('Write a question between 8 and 200 characters.');
  }
  const options = input.options?.map((option) => option.trim()).filter(Boolean);
  if (options && (options.length < 2 || options.length > 6)) {
    throw new Error('Add between two and six answers.');
  }
  if (options && new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
    throw new Error('Each answer needs to be different.');
  }

  // Older options may share a creation timestamp. Compare their text to
  // recognize a round trip from the existing editor without replacing IDs.
  const optionsChanged = Boolean(options && (options.length !== poll.options.length
    || options.some((text) => !poll.options.some((option) => option.text === text))));
  const multiple = input.multiple ?? poll.multiple;
  if (poll.firstVotedAt && (optionsChanged || question !== poll.question || multiple !== poll.multiple)) {
    throw new Error('The question, answers, and voting mode are locked after the first vote.');
  }

  const expiresAt = input.expiresAt === undefined ? poll.expiresAt : input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && !Number.isFinite(expiresAt.getTime())) throw new Error('Choose a valid closing time.');
  const closed = input.closed ?? poll.closed;
  const changed = optionsChanged || question !== poll.question || multiple !== poll.multiple ||
    closed !== poll.closed || expiresAt?.getTime() !== poll.expiresAt?.getTime();
  return { pollId, options: optionsChanged ? options : undefined, question, multiple, closed, expiresAt, changed };
}

async function applyPollEdit(tx: Prisma.TransactionClient, plan: Awaited<ReturnType<typeof preparePollEdit>>) {
  const { pollId, options, question, multiple, closed, expiresAt, changed } = plan;
  if (!changed) return;
  if (options) {
    await tx.pollOption.deleteMany({ where: { pollId } });
    await tx.pollOption.createMany({ data: options.map((text) => ({ pollId, text })) });
  }
  await tx.poll.update({ where: { id: pollId }, data: { question, multiple, closed, expiresAt } });
}

export type PostEditContent = Partial<Pick<Post,
  'caption' | 'mentionedUserIds' | 'taggedUserIds' | 'title' | 'audience' | 'image' | 'images' |
  'ingredients' | 'instructions' | 'preparationTime' | 'servings' | 'cuisine'
>> & { poll?: PollEditInput };

type PostEditInput = PostEditContent & { reviewToken?: string | null };

export async function applyPostEdit(tx: Prisma.TransactionClient, id: string, content: PostEditContent) {
  const { poll, ingredients, instructions, ...fields } = content;
  if (poll) {
    const current = await tx.poll.findUnique({ where: { postId: id }, select: { id: true } });
    if (!current) throw new Error('This post no longer has a poll.');
    await applyPollEdit(tx, await preparePollEdit(tx, current.id, poll));
  }
  return tx.post.update({
    where: { id },
    data: {
      ...fields,
      ingredients: ingredients === null ? Prisma.DbNull : ingredients,
      instructions: instructions === null ? Prisma.DbNull : instructions,
    },
  });
}

const updatePost = async (userId: string, userRole: string, id: string, input: PostEditInput) => {
  const saved = await prisma.$transaction(async (tx) => {
    const identity = await tx.post.findUnique({ where: { id }, select: { groupId: true } });
    if (!identity) throw new Error('Post not found.');
    if (identity.groupId) await lockGroupRow(tx, identity.groupId);
    await tx.$queryRaw`SELECT id FROM "Post" WHERE id = ${id} FOR UPDATE`;
    const post = await tx.post.findUnique({
      where: { id, deletedAt: null },
      include: {
        group: { select: { id: true, name: true, slug: true, ownerId: true, createdById: true, status: true, requiresPostApproval: true } },
        groupPostRevision: true,
        poll: { select: { id: true } },
      },
    });
    if (!post) throw new Error('Post not found.');
    if (post.authorId !== userId && userRole !== 'ADMIN') throw new Error('Not authorized to edit this post.');
    const group = post.group;
    let needsReview = false;
    if (group) {
      await assertNotGroupBanned(group.id, userId, tx);
      if (group.status !== 'ACTIVE' && group.status !== 'PAUSED') throw new Error('This group is closed to edits.');
      const member = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId: group.id, userId } },
      });
      const isOwner = (group.ownerId ?? group.createdById) === userId;
      if (!isOwner && !member?.isApproved) throw new Error('An active group membership is required to edit this post.');
      needsReview = post.status === 'PUBLISHED' && (
        post.submittedForApprovalAt !== null || (group.requiresPostApproval && !isOwner && member?.role === 'MEMBER')
      );
    }

    const revision = post.groupPostRevision;
    const token = revision?.reviewToken ?? (post.status === 'PENDING_APPROVAL' ? post.updatedAt.toISOString() : null);
    if ((revision || input.reviewToken) && input.reviewToken !== token) {
      throw new Error('This submission changed. Open Pending posts to edit the latest version.');
    }
    const draft = (revision?.content ?? {}) as PostEditContent;
    const { reviewToken: _token, poll, ...requested } = input;
    const fields = { ...requested };
    if (fields.caption !== undefined || fields.mentionedUserIds) {
      const currentCaption = draft.caption !== undefined ? draft.caption : post.caption;
      fields.mentionedUserIds = await NotificationService.resolveMentionedUserIdsFromContent(
        (fields.caption !== undefined ? fields.caption : currentCaption) ?? '',
        fields.mentionedUserIds ?? draft.mentionedUserIds ?? post.mentionedUserIds,
        post.authorId,
      );
    }
    if (fields.taggedUserIds) {
      fields.taggedUserIds = await NotificationService.resolveTaggedUserIds(fields.taggedUserIds, post.authorId);
    }
    if (fields.images !== undefined) {
      fields.images = fields.images ?? [];
      fields.image = fields.images[0] ?? null;
    } else if (fields.image && !(draft.images ?? post.images).length) {
      fields.images = [fields.image];
    }
    const base = { ...post, ...draft };
    const patch = Object.fromEntries(Object.entries(fields).filter(([field, value]) =>
      value !== undefined && !isDeepStrictEqual(value, base[field as keyof typeof base]),
    )) as PostEditContent;
    if (poll && post.poll) {
      const plan = await preparePollEdit(tx, post.poll.id, { ...draft.poll, ...poll });
      if (plan.changed) patch.poll = { ...draft.poll, ...poll };
      else if (draft.poll) {
        // The member reverted the poll to its published version.
        delete draft.poll;
        patch.poll = {};
      }
    }
    if (Object.keys(patch).length === 0) return { post, group, pendingEdit: Boolean(revision) };

    if (needsReview || revision) {
      const content = { ...draft, ...patch } as Prisma.InputJsonObject;
      const savedRevision = await tx.groupPostRevision.upsert({
        where: { postId: id },
        create: { postId: id, content, reviewToken: randomUUID() },
        update: { content, reviewToken: randomUUID() },
        select: { id: true },
      });
      return { post, group, pendingEdit: true, newRevisionId: revision ? undefined : savedRevision.id };
    }
    const updated = await applyPostEdit(tx, id, patch);
    return {
      post: updated, group, pendingEdit: false,
      previousMentions: [post.mentionedUserIds, post.taggedUserIds].flat(),
    };
  });

  if (saved.newRevisionId && saved.group) {
    await NotificationService.notifyGroupPostPending(saved.post, saved.group, saved.newRevisionId).catch(console.error);
  }
  if (saved.previousMentions && saved.post.status === 'PUBLISHED') {
    await NotificationService.notifyPostMentions(saved.post, saved.previousMentions, userId).catch(console.error);
  }
  return { ...await getPostById(id, userId, false), hasPendingEdit: saved.pendingEdit };
};

const updatePoll = async (userId: string, userRole: string, pollId: string, input: PollEditInput) => {
  const poll = await prisma.poll.findUniqueOrThrow({
    where: { id: pollId },
    select: { postId: true, post: { select: { authorId: true, groupId: true } } },
  });
  if (poll.post.authorId !== userId && !['ADMIN', 'MODERATOR'].includes(userRole)) {
    throw new Error('Only the author can update this poll.');
  }
  if (poll.post.groupId) {
    await updatePost(userId, userRole, poll.postId, { poll: input });
  } else {
    await prisma.$transaction(async (tx) => {
      const plan = await preparePollEdit(tx, pollId, input);
      await applyPollEdit(tx, plan);
    });
  }
  return getPollById(pollId, userId);
};

const deletePoll = async (userId: string, userRole: string, pollId: string) => {
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    include: { post: { select: { authorId: true, postType: true } } },
  });
  if (!poll) throw new Error('Poll not found.');

  const isAuthor = poll.post?.authorId === userId;
  const isStaff = ['ADMIN', 'MODERATOR'].includes(userRole);
  if (!isAuthor && !isStaff) {
    throw new Error('Only the author can delete this poll.');
  }

  await db.poll.delete({ where: { id: pollId } });
  if (poll.post?.postType === 'POLL') {
    await prisma.post.update({
      where: { id: poll.postId },
      data: { postType: 'CASUAL' },
    });
  }
  return true;
};

export const PostService = {
  filterOriginalPosts,
  attachAuthorGroupRoles,
  getFeed,
  getPostById,
  updatePost,
  createPost,
  repostPost,
  toggleLike,
  toggleCommentLike,
  createComment,
  deletePost,
  getTrash,
  restorePost,
  permanentDeletePost,
  emptyTrash,
  formatPoll,
  getPollById,
  votePoll,
  togglePollStatus,
  updatePoll,
  deletePoll,
};

export default PostService;


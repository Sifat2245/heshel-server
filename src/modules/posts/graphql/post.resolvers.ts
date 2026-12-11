import { NotificationService } from '../../notifications/notification.service.js';
import type { GraphQLContext } from '../../../graphql/graphql.types.js';
import { groupPostAccess, visiblePosts } from '../post-visibility.js';
import { assertNotGroupBanned } from '../../groups/group-ban.service.js';
import { PostService } from '../post.service.js';
import { FriendsService } from '../../friends/friends.service.js';

function toBase64(str: string): string {
  return Buffer.from(str, 'utf-8').toString('base64');
}

function fromBase64(str: string): string {
  try {
    return Buffer.from(str, 'base64').toString('utf-8');
  } catch {
    return '';
  }
}

function decodeRankedCursor(cursor: string): string[] {
  if (cursor.length > 16000) throw new Error('Invalid feed cursor.');
  try {
    const ids: unknown = JSON.parse(fromBase64(cursor.slice('ranked:'.length)));
    if (Array.isArray(ids) && ids.length <= 200 &&
      ids.every((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id))) {
      return [...new Set<string>(ids)];
    }
  } catch {
    throw new Error('Invalid feed cursor.');
  }
  throw new Error('Invalid feed cursor.');
}

const postPeople = async (ids: string[] | undefined, context: GraphQLContext) => {
  if (!ids?.length) return [];
  const viewerId = context.currentUser?.id;
  const people = await context.prisma.user.findMany({
    where: {
      id: { in: ids },
      status: 'ACTIVE',
      isBanned: false,
      deletedAt: null,
      ...(viewerId ? {
        blocksIssued: { none: { blockedId: viewerId } },
        blocksReceived: { none: { blockerId: viewerId } },
      } : {}),
    },
    select: { id: true, name: true, image: true, profile: { select: { username: true } } },
  });
  return people.map(({ profile, ...person }) => ({ ...person, username: profile?.username }));
};

type CommentPageArgs = { first?: number; after?: string; focusCommentId?: string };

const getCommentPage = async (postId: string, args: CommentPageArgs, context: GraphQLContext) => {
  const viewerId = context.currentUser?.id;
  const limit = Math.max(1, Math.min(50, args.first ?? 20));
  const commentDetails = {
    user: { select: { id: true, name: true, image: true } },
    _count: { select: { likes: true } },
    likes: viewerId ? { where: { userId: viewerId }, select: { id: true } } : false as const,
  };
  const include = {
    ...commentDetails,
    replies: { where: { postId }, orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }], include: commentDetails },
  };
  const where = { postId, parentId: null, post: visiblePosts(viewerId, true) };
  let cursor: { id: string; createdAt: Date } | undefined;
  if (args.after) {
    try {
      const [timestamp, id] = JSON.parse(fromBase64(args.after));
      const createdAt = new Date(timestamp);
      if (typeof id !== 'string' || typeof timestamp !== 'string' || Number.isNaN(createdAt.getTime())) {
        throw new Error('Invalid comment cursor.');
      }
      cursor = { id, createdAt };
    } catch {
      throw new Error('Invalid comment cursor.');
    }
  }
  const rows = await context.prisma.comment.findMany({
    where: {
      ...where,
      ...(cursor ? { OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ] } : {}),
    },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const nodes = rows.slice(0, limit);
  const focusId = args.focusCommentId;
  const alreadyLoaded = focusId && nodes.some((comment) =>
    comment.id === focusId || comment.replies.some((reply) => reply.id === focusId));
  const focusedThread = focusId && !alreadyLoaded
    ? await context.prisma.comment.findFirst({
      where: { ...where, OR: [{ id: focusId }, { replies: { some: { id: focusId, postId } } }] },
      include,
    })
    : null;

  const last = nodes.at(-1);
  const endCursor = rows.length > limit && last
    ? toBase64(JSON.stringify([last.createdAt.toISOString(), last.id]))
    : null;
  return { nodes, focusedThread, endCursor };
};

export const postResolvers = {
  Query: {
    feed: async (
      _parent: unknown,
      args: {
        first?: number;
        after?: string;
        type?: string;
        cuisine?: string;
        search?: string;
        authorId?: string;
        groupId?: string;
        groupFeatured?: boolean;
        groupSort?: 'NEWEST' | 'MOST_LIKED';
        filter?: string;
      },
      context: GraphQLContext
    ) => {
      const currentUserId = context.currentUser?.id;
      const { first = 10, after, type, cuisine, search, authorId, groupId, filter, groupFeatured, groupSort } = args;
      const limit = Math.min(Math.max(1, first || 10), 50);
      const upperFilter = (filter || '').toUpperCase();
      const isRankedFeed = !authorId && !groupId && (!upperFilter || upperFilter === 'ALL');
      const useGroupVisibility = Boolean(groupId);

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

      if (groupId) where.groupId = groupId;
      if (groupId && groupFeatured) where.groupFeaturedAt = { not: null };

      if (search) {
        where.OR = [
          { title: { contains: search, mode: 'insensitive' } },
          { caption: { contains: search, mode: 'insensitive' } },
          { cuisine: { contains: search, mode: 'insensitive' } },
          ...(groupId ? [{ poll: { question: { contains: search, mode: 'insensitive' } } }] : []),
        ];
      }

      const myUser = currentUserId && isRankedFeed
        ? await context.prisma.user.findUnique({
            where: { id: currentUserId },
            select: {
              profile: {
                select: { city: true, work: true, education: true },
              },
            },
          })
        : null;

      const myCity = myUser?.profile?.city?.trim().toLowerCase();
      const myWork = myUser?.profile?.work?.trim().toLowerCase();
      const myEducation = myUser?.profile?.education?.trim().toLowerCase();

      let friendIdsSet = new Set<string>();
      let followingIds: string[] = [];
      let myGroupIds: string[] = [];
      let mutualCountsMap: Map<string, number> | null = null;

      if (currentUserId && (!groupId || ['FRIENDS', 'FOLLOWING', 'GROUPS'].includes(upperFilter))) {
        const [friendsSet, follows, memberships] = await Promise.all([
          FriendsService.getFriendIdsForUser(currentUserId),
          context.prisma.follow.findMany({
            where: { followerId: currentUserId },
            select: { followingId: true },
          }),
          context.prisma.groupMember.findMany({
            where: { userId: currentUserId, isApproved: true },
            select: { groupId: true },
          }),
        ]);

        friendIdsSet = friendsSet;
        followingIds = follows.map((f) => f.followingId);
        myGroupIds = memberships.map((m) => m.groupId);

        if (isRankedFeed && friendIdsSet.size > 0) {
          mutualCountsMap = await FriendsService.getMutualCountsMap(
            friendIdsSet,
            currentUserId
          );
        }
      }

      // Explicit Filters handling
      if ((upperFilter === 'FRIENDS' || upperFilter === 'FOLLOWING') && currentUserId) {
        const allowedAuthorIds = Array.from(
          new Set([...friendIdsSet, ...followingIds, currentUserId])
        );
        where.authorId = { in: authorId ? allowedAuthorIds.filter((id) => id === authorId) : allowedAuthorIds };
      } else if (upperFilter === 'RECIPES') {
        where.postType = 'RECIPE';
      } else if (upperFilter === 'GROUPS' && currentUserId) {
        where.groupId = { in: groupId ? myGroupIds.filter((id) => id === groupId) : myGroupIds };
      }

      // Filter out blocked/blocking users
      if (currentUserId && !useGroupVisibility) {
        const blocks = await context.prisma.userBlock.findMany({
          where: {
            OR: [{ blockerId: currentUserId }, { blockedId: currentUserId }],
          },
          select: { blockerId: true, blockedId: true },
        });

        if (blocks.length > 0) {
          const blockedIds = blocks.map((b) => (b.blockerId === currentUserId ? b.blockedId : b.blockerId));
          if (authorId && blockedIds.includes(authorId)) {
            return {
              edges: [],
              pageInfo: {
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              totalCount: 0,
            };
          }
          if (where.authorId && typeof where.authorId === 'object' && where.authorId.in) {
            where.authorId.in = where.authorId.in.filter((id: string) => !blockedIds.includes(id));
          } else if (!where.authorId) {
            where.authorId = { notIn: blockedIds };
          }
        }
      }

      // Filter out posts hidden by the viewer
      if (currentUserId && !useGroupVisibility) {
        const hidden = await context.prisma.userHiddenPost.findMany({
          where: { userId: currentUserId },
          select: { postId: true },
        });
        if (hidden.length > 0) {
          const hiddenPostIds = hidden.map((h) => h.postId);
          if (where.id && typeof where.id === 'object' && where.id.notIn) {
            where.id.notIn = [...where.id.notIn, ...hiddenPostIds];
          } else {
            where.id = { notIn: hiddenPostIds };
          }
        }
      }

      // Audience & Candidate Sourcing Filters (applied for personal/general feeds, not single-group streams)
      if (!groupId) {
        if (currentUserId) {
          const friendIds = Array.from(friendIdsSet);

          if (authorId) {
            if (authorId !== currentUserId) {
              const isFriend = friendIdsSet.has(authorId);
              where.audience = isFriend ? { in: ['PUBLIC', 'FRIENDS'] } : 'PUBLIC';
            }
          } else if (upperFilter === 'FRIENDS' || upperFilter === 'FOLLOWING') {
            const audienceOr = [
              { authorId: currentUserId },
              { audience: 'PUBLIC' },
              { audience: 'FRIENDS', authorId: { in: friendIds } },
            ];
            where.AND = [{ OR: audienceOr }, ...(where.OR ? [{ OR: where.OR }] : [])];
            delete where.OR;
          } else {
            // Default Smart Candidate Sourcing:
            // 1. Own posts
            // 2. Friends' posts (Public & Friends)
            // 3. Followed accounts' public posts
            // 4. Posts from joined groups
            // 5. Public recipes from any user
            // 6. Public posts from strangers ONLY if they have engagement or match location/education/work
            const audienceOr: any[] = [
              { authorId: currentUserId },
              { postType: 'RECIPE', audience: 'PUBLIC' },
            ];

            if (friendIds.length > 0) {
              audienceOr.push({
                audience: 'FRIENDS',
                authorId: { in: friendIds },
              });
              audienceOr.push({
                audience: 'PUBLIC',
                authorId: { in: friendIds },
              });
            }

            if (followingIds.length > 0) {
              audienceOr.push({
                audience: 'PUBLIC',
                authorId: { in: followingIds },
              });
            }

            if (myGroupIds.length > 0) {
              audienceOr.push({
                groupId: { in: myGroupIds },
              });
            }

            // Engaging or contextually-matched public posts from the community
            const discoveryConditions: any[] = [
              { likes: { some: {} } },
              { comments: { some: {} } },
            ];
            if (myCity) {
              discoveryConditions.push({
                author: { profile: { city: { contains: myCity, mode: 'insensitive' } } },
              });
            }
            if (myEducation) {
              discoveryConditions.push({
                author: { profile: { education: { contains: myEducation, mode: 'insensitive' } } },
              });
            }
            if (myWork) {
              discoveryConditions.push({
                author: { profile: { work: { contains: myWork, mode: 'insensitive' } } },
              });
            }

            audienceOr.push({
              audience: 'PUBLIC',
              OR: discoveryConditions,
            });

            if (where.OR) {
              where.AND = [{ OR: where.OR }, { OR: audienceOr }];
              delete where.OR;
            } else {
              where.OR = audienceOr;
            }
          }
        } else {
          where.audience = 'PUBLIC';
        }
      }

      where.AND = [
        ...(where.AND || []),
        ...(useGroupVisibility
          ? [visiblePosts(currentUserId, true), ...(currentUserId ? [{ hiddenBy: { none: { userId: currentUserId } } }] : [])]
          : [groupPostAccess(currentUserId)]),
      ];

      let cursorObj: { id: string } | undefined = undefined;
      if (after) {
        const decodedId = fromBase64(after);
        if (decodedId) {
          cursorObj = { id: decodedId };
        }
      }

      const postInclude = {
        author: {
          select: {
            id: true,
            name: true,
            email: true,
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
                votes: { select: { userId: true } },
              },
              orderBy: { createdAt: 'asc' as const },
            },
          },
        },
      };

      let nodes: any[] = [];
      let hasNextPage = false;

      let rankedIds: string[] | undefined;
      let count: Promise<number> | undefined;
      const totalCount = () => (count ??= context.prisma.post.count({ where }));
      if (isRankedFeed && after?.startsWith('ranked:')) {
        const remaining = decodeRankedCursor(after);
        const candidates = remaining.length ? await context.prisma.post.findMany({
          where: { AND: [where, { id: { in: remaining } }] },
          select: { id: true },
        }) : [];
        const eligible = new Set(candidates.map(({ id }) => id));
        rankedIds = remaining.filter((id) => eligible.has(id));
      } else if (isRankedFeed) {
        const candidates = await context.prisma.post.findMany({
          where,
          take: 200,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            authorId: true,
            groupId: true,
            postType: true,
            createdAt: true,
            author: { select: { profile: { select: { city: true, work: true, education: true } } } },
            _count: { select: { likes: true, comments: true, reposts: true } },
          },
        });

        const scoredCandidates = candidates.map((post) => {
          const authorProfile = post.author?.profile;
          const authorCity = authorProfile?.city?.trim().toLowerCase();
          const authorWork = authorProfile?.work?.trim().toLowerCase();
          const authorEdu = authorProfile?.education?.trim().toLowerCase();

          const isAuthorSelf = currentUserId ? post.authorId === currentUserId : false;
          const isFriend = currentUserId ? friendIdsSet.has(post.authorId) : false;
          const isFollowing = currentUserId ? followingIds.includes(post.authorId) : false;
          const isJoinedGroup = currentUserId && post.groupId ? myGroupIds.includes(post.groupId) : false;
          const isRecipe = post.postType === 'RECIPE';
          const likeCount = post._count?.likes ?? 0;
          const commentCount = post._count?.comments ?? 0;
          const repostCount = post._count?.reposts ?? 0;
          const mutualFriends =
            currentUserId && mutualCountsMap ? mutualCountsMap.get(post.authorId) || 0 : 0;

          const sameCity = Boolean(
            myCity && authorCity && (authorCity.includes(myCity) || myCity.includes(authorCity))
          );
          const sameEducation = Boolean(
            myEducation && authorEdu && (authorEdu.includes(myEducation) || myEducation.includes(authorEdu))
          );
          const sameWork = Boolean(
            myWork && authorWork && (authorWork.includes(myWork) || myWork.includes(authorWork))
          );

          const ageHours = Math.max(
            0,
            (Date.now() - new Date(post.createdAt).getTime()) / (1000 * 60 * 60)
          );
          const timeDecay = Math.min(ageHours * 2.5, 400);

          const score =
            (isAuthorSelf ? 1200 : 0) +
            (isFriend ? 1000 : 0) +
            (isJoinedGroup ? 600 : 0) +
            (isFollowing ? 400 : 0) +
            (isRecipe ? 80 : 0) +
            likeCount * 4 +
            commentCount * 8 +
            repostCount * 12 +
            mutualFriends * 30 +
            (sameCity ? 35 : 0) +
            (sameEducation ? 25 : 0) +
            (sameWork ? 20 : 0) -
            timeDecay;

          return { post, score };
        });

        scoredCandidates.sort((a, b) => {
          if (b.score !== a.score) {
            return b.score - a.score;
          }
          return new Date(b.post.createdAt).getTime() - new Date(a.post.createdAt).getTime()
            || b.post.id.localeCompare(a.post.id);
        });

        let startIndex = 0;
        if (after) {
          const decodedId = fromBase64(after);
          const cursorIndex = scoredCandidates.findIndex((item) => item.post.id === decodedId);
          if (cursorIndex >= 0) {
            startIndex = cursorIndex + 1;
          }
        }

        rankedIds = scoredCandidates.slice(startIndex).map(({ post }) => post.id);
      }

      if (rankedIds) {
        const pageIds = rankedIds.slice(0, limit);
        const posts = pageIds.length ? await context.prisma.post.findMany({
          where: { AND: [where, { id: { in: pageIds } }] },
          include: postInclude,
        }) : [];
        const byId = new Map(posts.map((post) => [post.id, post]));
        nodes = pageIds.flatMap((id) => {
          const post = byId.get(id);
          return post ? [post] : [];
        });
        rankedIds = rankedIds.filter((id, index) => index >= pageIds.length || byId.has(id));
        hasNextPage = rankedIds.length > nodes.length;
      } else {
        const orderBy = [
          ...(groupId && groupFeatured ? [{ groupFeaturedAt: 'desc' as const }] : []),
          ...(groupId && !groupFeatured && groupSort === 'MOST_LIKED' ? [{ likes: { _count: 'desc' as const } }] : []),
          { createdAt: 'desc' as const },
          { id: 'desc' as const },
        ];
        const posts = await context.prisma.post.findMany({
          where,
          take: limit + 1,
          ...(cursorObj ? { cursor: cursorObj, skip: 1 } : {}),
          orderBy,
          include: postInclude,
        });

        hasNextPage = posts.length > limit;
        nodes = hasNextPage ? posts.slice(0, limit) : posts;
      }

      const nodesWithRoles = await PostService.attachAuthorGroupRoles(
        await PostService.filterOriginalPosts(nodes, currentUserId),
        currentUserId,
      );

      const rankedCursor = (index: number) =>
        `ranked:${toBase64(JSON.stringify(rankedIds!.slice(index)))}`;
      const edges = nodesWithRoles.map((post: any, index) => ({
        cursor: () => rankedIds ? rankedCursor(index + 1) : toBase64(post.id),
        node: {
          ...post,
          likeCount: post._count?.likes ?? 0,
          commentCount: post._count?.comments ?? 0,
          repostCount: post._count?.reposts ?? 0,
          hasLiked: currentUserId ? Boolean(post.likes && post.likes.length > 0) : false,
        },
      }));

      return {
        edges,
        pageInfo: {
          hasNextPage,
          hasPreviousPage: Boolean(after),
          startCursor: () => edges[0]?.cursor() ?? null,
          endCursor: () => edges.at(-1)?.cursor() ?? (rankedIds?.length ? rankedCursor(0) : null),
        },
        totalCount,
      };
    },

    post: async (_parent: unknown, args: { id: string }, context: GraphQLContext) => {
      const currentUserId = context.currentUser?.id;
      return await PostService.getPostById(args.id, currentUserId, false);
    },

    postComments: (_parent: unknown, args: CommentPageArgs & { postId: string }, context: GraphQLContext) =>
      getCommentPage(args.postId, args, context),

    pollVoters: (_parent: unknown, args: { pollId: string }, context: GraphQLContext) =>
      context.prisma.user.findMany({
        where: {
          pollVotes: { some: { option: { pollId: args.pollId, poll: { post: visiblePosts(context.currentUser?.id, true) } } } },
        },
        select: { id: true, name: true, image: true, role: true },
      }),

    trash: async (
      _parent: unknown,
      args: { first?: number; after?: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const userId = context.currentUser.id;
      const { first = 10, after } = args;
      const limit = Math.min(Math.max(1, first || 10), 50);
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      // Auto-purge past 30 days
      await context.prisma.post.deleteMany({
        where: {
          authorId: userId,
          deletedAt: {
            lt: thirtyDaysAgo,
          },
        },
      });

      let cursorObj: { id: string } | undefined = undefined;
      if (after) {
        const decodedId = fromBase64(after);
        if (decodedId) {
          cursorObj = { id: decodedId };
        }
      }

      const trashedPosts = await context.prisma.post.findMany({
        where: {
          authorId: userId,
          deletedAt: {
            gte: thirtyDaysAgo,
          },
        },
        take: limit + 1,
        ...(cursorObj ? { cursor: cursorObj, skip: 1 } : {}),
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
              reposts: true,
            },
          },
        },
      });

      const hasNextPage = trashedPosts.length > limit;
      const nodes = hasNextPage ? trashedPosts.slice(0, limit) : trashedPosts;

      const edges = nodes.map((p: any) => {
        const deletedTime = p.deletedAt ? new Date(p.deletedAt).getTime() : Date.now();
        const elapsedDays = Math.floor((Date.now() - deletedTime) / (24 * 60 * 60 * 1000));
        const daysRemaining = Math.max(0, 30 - elapsedDays);

        return {
          cursor: toBase64(p.id),
          node: {
            ...p,
            daysRemaining,
            likeCount: p._count?.likes ?? 0,
            commentCount: p._count?.comments ?? 0,
            repostCount: p._count?.reposts ?? 0,
            hasLiked: false,
          },
        };
      });

      const totalCount = await context.prisma.post.count({
        where: {
          authorId: userId,
          deletedAt: {
            gte: thirtyDaysAgo,
          },
        },
      });

      return {
        edges,
        pageInfo: {
          hasNextPage,
          hasPreviousPage: Boolean(after),
          startCursor: edges[0]?.cursor || null,
          endCursor: edges[edges.length - 1]?.cursor || null,
        },
        totalCount,
      };
    },
  },

  Mutation: {
    createPost: async (
      _parent: unknown,
      args: { input: any },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const post = await PostService.createPost(
        context.currentUser.id,
        args.input,
        context.currentUser.role
      );
      return {
        ...post,
        likeCount: 0,
        commentCount: 0,
        repostCount: 0,
        hasLiked: false,
      };
    },

    updatePost: async (
      _parent: unknown,
      args: {
        id: string;
        input: {
          caption?: string;
          mentionedUserIds?: string[];
          taggedUserIds?: string[];
          title?: string;
          audience?: any;
          image?: string;
          images?: string[];
          ingredients?: string[];
          instructions?: string[];
          preparationTime?: number;
          servings?: number;
          cuisine?: string;
          poll?: any;
        };
      },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const existing = await context.prisma.post.findUnique({
        where: { id: args.id },
      });
      if (!existing) {
        throw new Error('Post not found.');
      }
      if (existing.authorId !== context.currentUser.id && context.currentUser.role !== 'ADMIN') {
        throw new Error('Not authorized to edit this post.');
      }
      if (existing.groupId) await assertNotGroupBanned(existing.groupId, context.currentUser.id, context.prisma);

      if (args.input.poll) {
        const existingPoll = await (context.prisma as any).poll.findUnique({
          where: { postId: args.id },
        });
        if (existingPoll) {
          await PostService.updatePoll(
            context.currentUser.id,
            context.currentUser.role,
            existingPoll.id,
            args.input.poll
          );
        }
      }

      const updateData: any = {};
      if (args.input.caption !== undefined || args.input.mentionedUserIds) {
        updateData.mentionedUserIds = await NotificationService.resolveMentionedUserIdsFromContent(
          (args.input.caption === undefined ? existing.caption : args.input.caption) || '',
          args.input.mentionedUserIds ?? existing.mentionedUserIds,
          existing.authorId,
        );
      }
      if (args.input.taggedUserIds) {
        updateData.taggedUserIds = await NotificationService.resolveTaggedUserIds(
          args.input.taggedUserIds,
          existing.authorId,
        );
      }
      if (args.input.caption !== undefined) updateData.caption = args.input.caption;
      if (args.input.title !== undefined) updateData.title = args.input.title;
      if (args.input.audience !== undefined) updateData.audience = args.input.audience;
      if (args.input.ingredients !== undefined) updateData.ingredients = args.input.ingredients;
      if (args.input.instructions !== undefined) updateData.instructions = args.input.instructions;
      if (args.input.preparationTime !== undefined) updateData.preparationTime = args.input.preparationTime;
      if (args.input.servings !== undefined) updateData.servings = args.input.servings;
      if (args.input.cuisine !== undefined) updateData.cuisine = args.input.cuisine;
      if (args.input.images !== undefined) {
        updateData.images = args.input.images;
        updateData.image = args.input.images.length > 0 ? args.input.images[0] : null;
      } else if (args.input.image !== undefined) {
        updateData.image = args.input.image;
        if (args.input.image && (!existing.images || existing.images.length === 0)) {
          updateData.images = [args.input.image];
        }
      }

      const updated = await context.prisma.post.update({
        where: { id: args.id },
        data: updateData,
      });

      if (updated.status === 'PUBLISHED' && (updateData.mentionedUserIds || updateData.taggedUserIds)) {
        await NotificationService.notifyPostMentions(
          updated,
          [...existing.mentionedUserIds, ...existing.taggedUserIds],
          context.currentUser.id,
        ).catch(console.error);
      }
      const fullUpdatedPost = await PostService.getPostById(args.id, context.currentUser.id, false);
      return fullUpdatedPost;
    },

    repostPost: async (
      _parent: unknown,
      args: { originalPostId: string; caption?: string; audience?: any },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const repost = await PostService.repostPost(
        context.currentUser.id,
        args.originalPostId,
        args.caption,
        undefined,
        args.audience
      );
      return {
        ...repost,
        likeCount: 0,
        commentCount: 0,
        repostCount: 0,
        hasLiked: false,
      };
    },

    toggleLike: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.toggleLike(context.currentUser.id, args.postId);
    },

    toggleCommentsDisabled: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const post = await context.prisma.post.findUnique({
        where: { id: args.postId },
        include: {
          author: { select: { id: true, name: true, image: true, role: true, bio: true } },
          _count: { select: { likes: true, comments: true, reposts: true } },
        },
      });
      if (!post) throw new Error('Post not found.');
      const isAuthor = post.authorId === context.currentUser.id;
      const isPlatformStaff = ['ADMIN', 'MODERATOR'].includes(context.currentUser.role);
      if (!isAuthor && !isPlatformStaff) {
        throw new Error('Only the author can change commenting settings for this post.');
      }
      const updated = await context.prisma.post.update({
        where: { id: args.postId },
        data: { isCommentDisabled: !post.isCommentDisabled },
        include: {
          author: { select: { id: true, name: true, image: true, role: true, bio: true } },
          _count: { select: { likes: true, comments: true, reposts: true } },
        },
      });
      return {
        ...updated,
        likeCount: updated._count.likes,
        commentCount: updated._count.comments,
        repostCount: updated._count.reposts,
        hasLiked: false,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt ? updated.updatedAt.toISOString() : null,
      };
    },

    createComment: async (
      _parent: unknown,
      args: { postId: string; content: string; parentId?: string; mentionedUserIds?: string[] },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.createComment(
        context.currentUser.id,
        args.postId,
        args.content,
        args.parentId,
        args.mentionedUserIds || []
      );
    },

    updateComment: async (
      _parent: unknown,
      args: { id: string; content: string; mentionedUserIds?: string[] },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      if (!args.content || !args.content.trim()) {
        throw new Error('Comment content cannot be empty.');
      }
      const comment = await context.prisma.comment.findFirst({
        where: { id: args.id, post: visiblePosts(context.currentUser.id) },
      });
      if (!comment) throw new Error('Comment not found.');
      if (comment.userId !== context.currentUser.id) {
        throw new Error('You can only edit your own comments.');
      }
      const mentionedUserIds = await NotificationService.resolveMentionedUserIdsFromContent(
        args.content.trim(),
        args.mentionedUserIds ?? comment.mentionedUserIds,
        context.currentUser.id,
      );
      const updated = await context.prisma.comment.update({
        where: { id: args.id },
        data: { content: args.content.trim(), mentionedUserIds },
        include: {
          user: { select: { id: true, name: true, image: true, role: true } },
          replies: {
            include: {
              user: { select: { id: true, name: true, image: true, role: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      await NotificationService.notifyNewCommentMentions(updated, comment.mentionedUserIds)
        .catch(console.error);
      return {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt ? updated.updatedAt.toISOString() : null,
      };
    },

    deleteComment: async (
      _parent: unknown,
      args: { id: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      const comment = await context.prisma.comment.findUnique({
        where: { id: args.id },
        include: { post: { select: { authorId: true } } },
      });
      if (!comment) throw new Error('Comment not found.');
      const isCommentAuthor = comment.userId === context.currentUser.id;
      const isPostAuthor = comment.post?.authorId === context.currentUser.id;
      const isPlatformStaff = ['ADMIN', 'MODERATOR'].includes(context.currentUser.role);
      if (!isCommentAuthor && !isPostAuthor && !isPlatformStaff) {
        throw new Error('Not authorized to delete this comment.');
      }
      await context.prisma.comment.delete({ where: { id: args.id } });
      return true;
    },

    toggleCommentLike: async (
      _parent: unknown,
      args: { commentId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.toggleCommentLike(
        context.currentUser.id,
        args.commentId
      );
    },

    votePoll: async (
      _parent: unknown,
      args: { pollId: string; optionId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.votePoll(
        context.currentUser.id,
        args.pollId,
        args.optionId
      );
    },

    togglePollStatus: async (
      _parent: unknown,
      args: { pollId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.togglePollStatus(
        context.currentUser.id,
        context.currentUser.role,
        args.pollId
      );
    },

    updatePoll: async (
      _parent: unknown,
      args: { id: string; input: any },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.updatePoll(
        context.currentUser.id,
        context.currentUser.role,
        args.id,
        args.input
      );
    },

    deletePoll: async (
      _parent: unknown,
      args: { id: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.deletePoll(
        context.currentUser.id,
        context.currentUser.role,
        args.id
      );
    },

    deletePost: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await PostService.deletePost(
        context.currentUser.id,
        context.currentUser.role,
        args.postId
      );
      return { success: true, id: args.postId };
    },

    restorePost: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      return await PostService.restorePost(context.currentUser.id, args.postId);
    },

    permanentDeletePost: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await PostService.permanentDeletePost(
        context.currentUser.id,
        context.currentUser.role,
        args.postId
      );
      return { success: true, id: args.postId };
    },

    emptyTrash: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await PostService.emptyTrash(context.currentUser.id);
      return true;
    },

    hidePost: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await context.prisma.userHiddenPost.upsert({
        where: {
          userId_postId: {
            userId: context.currentUser.id,
            postId: args.postId,
          },
        },
        create: {
          userId: context.currentUser.id,
          postId: args.postId,
        },
        update: {},
      });
      return true;
    },

    unhidePost: async (
      _parent: unknown,
      args: { postId: string },
      context: GraphQLContext
    ) => {
      if (!context.currentUser) {
        throw new Error('Authentication required.');
      }
      await context.prisma.userHiddenPost.deleteMany({
        where: {
          userId: context.currentUser.id,
          postId: args.postId,
        },
      });
      return true;
    },
  },

  Post: {
    groupFeaturedAt: (post: { groupFeaturedAt?: Date | null }) => post.groupFeaturedAt?.toISOString() ?? null,
    mentionedUsers: (post: { mentionedUserIds?: string[] }, _args: unknown, context: GraphQLContext) =>
      postPeople(post.mentionedUserIds, context),
    taggedUsers: (post: { taggedUserIds?: string[] }, _args: unknown, context: GraphQLContext) =>
      postPeople(post.taggedUserIds, context),
    audience: (post: any) => {
      const aud = String(post.audience || 'PUBLIC').toUpperCase();
      return ['PUBLIC', 'FRIENDS', 'ONLY_ME'].includes(aud) ? aud : 'PUBLIC';
    },
    postType: (post: any) => {
      const pt = String(post.postType || 'CASUAL').toUpperCase();
      return ['CASUAL', 'RECIPE', 'REPOST', 'POLL'].includes(pt) ? pt : 'CASUAL';
    },
    poll: async (post: any, _args: unknown, context: GraphQLContext) => {
      if (Object.hasOwn(post, 'poll')) {
        return PostService.formatPoll(
          post.poll,
          context.currentUser?.id,
          post.authorId
        );
      }
      const poll = await (context.prisma as any).poll.findUnique({
        where: { postId: post.id },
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
      return PostService.formatPoll(poll, context.currentUser?.id, post.authorId);
    },
    status: (post: any) => post.status || 'PUBLISHED',
    images: (post: any) =>
      Array.isArray(post.images) && post.images.length > 0
        ? post.images
        : post.image
        ? [post.image]
        : [],
    categories: (post: any) => (Array.isArray(post.categories) ? post.categories : []),
    ingredients: (post: any) => {
      if (Array.isArray(post.ingredients)) {
        return post.ingredients.map((item: any) =>
          typeof item === 'string' ? item : item?.text || item?.name || JSON.stringify(item)
        );
      }
      if (typeof post.ingredients === 'string') {
        try {
          const parsed = JSON.parse(post.ingredients);
          if (Array.isArray(parsed)) {
            return parsed.map((item: any) =>
              typeof item === 'string' ? item : item?.text || item?.name || JSON.stringify(item)
            );
          }
          return [post.ingredients];
        } catch {
          return [post.ingredients];
        }
      }
      return [];
    },
    instructions: (post: any) => {
      if (Array.isArray(post.instructions)) {
        return post.instructions.map((item: any) =>
          typeof item === 'string' ? item : JSON.stringify(item)
        );
      }
      if (typeof post.instructions === 'string') {
        try {
          const parsed = JSON.parse(post.instructions);
          if (Array.isArray(parsed)) {
            return parsed.map((item: any) =>
              typeof item === 'string' ? item : JSON.stringify(item)
            );
          }
          return [post.instructions];
        } catch {
          return [post.instructions];
        }
      }
      return [];
    },
    createdAt: (post: any) =>
      post.createdAt instanceof Date ? post.createdAt.toISOString() : String(post.createdAt || ''),
    updatedAt: (post: any) =>
      post.updatedAt instanceof Date
        ? post.updatedAt.toISOString()
        : post.updatedAt
        ? String(post.updatedAt)
        : null,
    deletedAt: (post: any) =>
      post.deletedAt instanceof Date
        ? post.deletedAt.toISOString()
        : post.deletedAt
        ? String(post.deletedAt)
        : null,
    likeCount: (post: any) => post.likeCount ?? post._count?.likes ?? 0,
    commentCount: (post: any) => post.commentCount ?? post._count?.comments ?? 0,
    repostCount: (post: any) => post.repostCount ?? post._count?.reposts ?? 0,
    hasLiked: (post: any) => Boolean(post.hasLiked),
    isCommentDisabled: (post: any) => Boolean(post.isCommentDisabled),
    commentPage: (post: { id: string }, args: CommentPageArgs, context: GraphQLContext) =>
      getCommentPage(post.id, args, context),
    comments: async (post: any, _args: unknown, context: GraphQLContext) => {
      if (post.comments && Array.isArray(post.comments)) {
        return post.comments;
      }
      const currentUserId = context.currentUser?.id;
      return await context.prisma.comment.findMany({
        where: { postId: post.id, parentId: null },
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, name: true, image: true, role: true },
          },
          _count: {
            select: { likes: true },
          },
          likes: currentUserId
            ? { where: { userId: currentUserId }, select: { id: true } }
            : false,
          replies: {
            include: {
              user: { select: { id: true, name: true, image: true, role: true } },
              _count: { select: { likes: true } },
              likes: currentUserId
                ? { where: { userId: currentUserId }, select: { id: true } }
                : false,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
    },
  },

  PollOption: {
    voters: (option: { voters: { id: string }[]; voterIds: string[] }, _args: unknown, context: GraphQLContext) => {
      if (option.voters.length || !option.voterIds.length) return option.voters;
      return context.prisma.user.findMany({
        where: { id: { in: option.voterIds } },
        select: { id: true, name: true, image: true, role: true },
      });
    },
  },

  OriginalPost: {
    isCommentDisabled: (post: any) => Boolean(post.isCommentDisabled),
    postType: (post: any) => {
      const pt = String(post.postType || 'CASUAL').toUpperCase();
      return ['CASUAL', 'RECIPE', 'REPOST', 'POLL'].includes(pt) ? pt : 'CASUAL';
    },
    poll: async (post: any, _args: unknown, context: GraphQLContext) => {
      if (Object.hasOwn(post, 'poll')) {
        return PostService.formatPoll(
          post.poll,
          context.currentUser?.id,
          post.authorId
        );
      }
      const poll = await (context.prisma as any).poll.findUnique({
        where: { postId: post.id },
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
      return PostService.formatPoll(poll, context.currentUser?.id, post.authorId);
    },
    images: (post: any) =>
      Array.isArray(post.images) && post.images.length > 0
        ? post.images
        : post.image
        ? [post.image]
        : [],
    ingredients: (post: any) => {
      if (Array.isArray(post.ingredients)) {
        return post.ingredients.map((item: any) =>
          typeof item === 'string' ? item : item?.text || item?.name || JSON.stringify(item)
        );
      }
      if (typeof post.ingredients === 'string') {
        try {
          const parsed = JSON.parse(post.ingredients);
          if (Array.isArray(parsed)) {
            return parsed.map((item: any) =>
              typeof item === 'string' ? item : item?.text || item?.name || JSON.stringify(item)
            );
          }
          return [post.ingredients];
        } catch {
          return [post.ingredients];
        }
      }
      return [];
    },
    instructions: (post: any) => {
      if (Array.isArray(post.instructions)) {
        return post.instructions.map((item: any) =>
          typeof item === 'string' ? item : JSON.stringify(item)
        );
      }
      if (typeof post.instructions === 'string') {
        try {
          const parsed = JSON.parse(post.instructions);
          if (Array.isArray(parsed)) {
            return parsed.map((item: any) =>
              typeof item === 'string' ? item : JSON.stringify(item)
            );
          }
          return [post.instructions];
        } catch {
          return [post.instructions];
        }
      }
      return [];
    },
    createdAt: (post: any) =>
      post.createdAt instanceof Date ? post.createdAt.toISOString() : String(post.createdAt || ''),
  },

  PostComment: {
    createdAt: (c: any) =>
      c.createdAt instanceof Date ? c.createdAt.toISOString() : String(c.createdAt || ''),
    updatedAt: (c: any) =>
      c.updatedAt instanceof Date ? c.updatedAt.toISOString() : c.updatedAt ? String(c.updatedAt) : null,
    mentionedUserIds: (c: any) => (Array.isArray(c.mentionedUserIds) ? c.mentionedUserIds : []),
    mentionedUsers: async (c: any, _args: unknown, context: GraphQLContext) => {
      const ids = Array.isArray(c.mentionedUserIds) ? c.mentionedUserIds.filter(Boolean) : [];
      if (ids.length === 0) return [];
      return await context.prisma.user.findMany({
        where: { id: { in: ids }, deletedAt: null, isBanned: false },
        select: { id: true, name: true, image: true, role: true },
      });
    },
    likeCount: (c: any) => c.likeCount ?? c._count?.likes ?? 0,
    hasLiked: (c: any) =>
      typeof c.hasLiked === 'boolean'
        ? c.hasLiked
        : Boolean(c.likes && Array.isArray(c.likes) && c.likes.length > 0),
  },

  PostCommentReply: {
    createdAt: (c: any) =>
      c.createdAt instanceof Date ? c.createdAt.toISOString() : String(c.createdAt || ''),
    updatedAt: (c: any) =>
      c.updatedAt instanceof Date ? c.updatedAt.toISOString() : c.updatedAt ? String(c.updatedAt) : null,
    mentionedUserIds: (c: any) => (Array.isArray(c.mentionedUserIds) ? c.mentionedUserIds : []),
    mentionedUsers: async (c: any, _args: unknown, context: GraphQLContext) => {
      const ids = Array.isArray(c.mentionedUserIds) ? c.mentionedUserIds.filter(Boolean) : [];
      if (ids.length === 0) return [];
      return await context.prisma.user.findMany({
        where: { id: { in: ids }, deletedAt: null, isBanned: false },
        select: { id: true, name: true, image: true, role: true },
      });
    },
    likeCount: (c: any) => c.likeCount ?? c._count?.likes ?? 0,
    hasLiked: (c: any) =>
      typeof c.hasLiked === 'boolean'
        ? c.hasLiked
        : Boolean(c.likes && Array.isArray(c.likes) && c.likes.length > 0),
  },
};

export default postResolvers;


import prisma from '../src/lib/prisma.js';
import type { GroupRole, Prisma } from '../src/generated/prisma/client.js';
import { discussions } from './seed-feed-discussion.js';
import { photoUrl, recipes } from './seed-feed-recipes.js';

const prefix = 'heshel-demo-feed-v1';
const seedEmails = Array.from({ length: 100 }, (_, index) => `user${index + 1}@example.com`);
const demoEmails = ['chef.rahima@heshel.com', 'chef.rahima@hesheli.com'];
const reactions = ['LIKE', 'LOVE', 'WOW'] as const;

export async function seedFeed() {
  const users = await prisma.user.findMany({
    where: { email: { in: [...seedEmails, ...demoEmails] }, status: 'ACTIVE', role: 'USER' },
    select: { email: true, id: true },
  });
  const byEmail = new Map(users.map(({ email, id }) => [email, id]));
  const authors = seedEmails.map((email) => {
    const id = byEmail.get(email);
    if (!id) throw new Error(`Active seeded account ${email} is missing. Run the account seed first.`);
    return id;
  });
  const demo = demoEmails.map((email) => byEmail.get(email)).find(Boolean);
  const author = (index: number) => authors[index % authors.length];
  const now = Date.now();
  const postedAt = (index: number, offset: number) => new Date(now - (index * 3 + offset + 1) * 2 * 60 * 60 * 1000);
  const groups = discussions.map(({ name, slug, description }, index) => {
    const ownerId = author(index * 7 + 11);
    const isPrivate = index % 3 === 2 || index === 4;
    return {
      id: `${prefix}-group-${slug}`,
      slug: `heshel-${slug}`,
      name,
      description,
      avatar: photoUrl(recipes[index * 2].photo, 240),
      coverImage: photoUrl(recipes[index * 2].photo, 1400),
      privacy: isPrivate ? 'PRIVATE' : 'PUBLIC',
      joinMode: isPrivate ? 'ADMIN_APPROVAL' : 'DIRECT',
      requiresPostApproval: index % 2 === 1,
      challengeCreatorPolicy: index % 2 === 0 ? 'MEMBERS' : 'STAFF',
      ownerId,
      createdById: ownerId,
      createdAt: new Date(now - (35 + index) * 24 * 60 * 60 * 1000),
    } satisfies Prisma.GroupCreateManyInput;
  });

  const recipePosts = recipes.flatMap((recipe, family) =>
    recipe.variations.map(([title, ingredient, step], variant) => {
      const index = family * 5 + variant;
      return {
        id: `${prefix}-recipe-${index + 1}`,
        authorId: author(index),
        groupId: variant === 0 ? groups[Math.floor(family / 2)].id : null,
        postType: 'RECIPE',
        title,
        caption: step,
        image: photoUrl(recipe.photo),
        images: [photoUrl(recipe.photo)],
        ingredients: [...recipe.ingredients, ingredient],
        instructions: [...recipe.steps, ['Finish and serve', step]].map(([title, details]) =>
          JSON.stringify({ title, details }),
        ),
        preparationTime: recipe.minutes,
        servings: recipe.servings,
        cuisine: recipe.cuisine,
        categories: [recipe.tag],
        createdAt: postedAt(index, 0),
      } satisfies Prisma.PostCreateManyInput;
    }),
  );

  const casualPosts = discussions.flatMap(({ posts }, group) => posts.map((caption, localIndex) => {
    const index = group * 10 + localIndex;
    // Rotate these authors away from group recipe authors so every profile has a personal post.
    const inGroup = localIndex < 2;
    const image = inGroup ? photoUrl(recipes[group * 2 + localIndex].photo) : null;
    return {
      id: `${prefix}-casual-${index + 1}`,
      authorId: author(index + 47),
      groupId: inGroup ? groups[group].id : null,
      postType: 'CASUAL',
      caption,
      image,
      images: image ? [image] : [],
      createdAt: postedAt((index * 37) % 100, 1),
    } satisfies Prisma.PostCreateManyInput;
  }));

  const pollPosts = discussions.flatMap(({ polls }, group) =>
    polls.map(([question, options], localIndex) => {
      const index = group * 2 + localIndex;
      return {
        post: {
          id: `${prefix}-poll-${index + 1}`,
          authorId: author(index * 7 + 4),
          groupId: localIndex === 0 ? groups[group].id : null,
          postType: 'POLL',
          createdAt: postedAt(index * 5, 2),
        } satisfies Prisma.PostCreateManyInput,
        question,
        options,
        multiple: index % 3 === 2,
      };
    }),
  );
  const posts = [...recipePosts, ...casualPosts, ...pollPosts.map(({ post }) => post)];

  const added = await prisma.$transaction(async (tx) => {
    const newGroups = await tx.group.createManyAndReturn({ data: groups, skipDuplicates: true, select: { id: true } });
    const newGroupIds = new Set(newGroups.map(({ id }) => id));

    const memberships = groups.flatMap((group, index) => {
      if (!newGroupIds.has(group.id)) return [];
      const roster = new Map<string, GroupRole>();
      for (let member = 0; member < 20; member++) roster.set(author(index * 7 + member), 'MEMBER');
      for (const post of posts) {
        if (post.groupId === group.id) roster.set(post.authorId, 'MEMBER');
      }
      roster.set(group.ownerId, 'ADMIN');
      roster.set(author(index * 7 + 12), 'ADMIN');
      roster.set(author(index * 7 + 13), 'MODERATOR');
      roster.set(author(index * 7 + 14), 'MODERATOR');
      if (demo && index < 5) roster.set(demo, index === 0 ? 'ADMIN' : index === 4 ? 'MODERATOR' : 'MEMBER');
      return Array.from(roster, ([userId, role]) => ({ groupId: group.id, userId, role, createdAt: group.createdAt }));
    });
    await tx.groupMember.createMany({ data: memberships });

    // Seed group discussions on creation so a rerun respects moderation and membership changes.
    const initialPosts = posts.filter((post) => !post.groupId || newGroupIds.has(post.groupId));
    const newPosts = await tx.post.createManyAndReturn({
      data: initialPosts, skipDuplicates: true, select: { id: true, postType: true },
    });
    const newPostIds = new Set(newPosts.map(({ id }) => id));
    const newPolls = pollPosts.filter(({ post }) => newPostIds.has(post.id));
    await tx.poll.createMany({
      data: newPolls.map(({ post, question, multiple }) => ({
        id: post.id, postId: post.id, question, multiple, createdAt: post.createdAt,
      })),
    });
    await tx.pollOption.createMany({
      data: newPolls.flatMap(({ post, options }) => options.map((choice, index) => ({
        id: `${post.id}-option-${index + 1}`,
        pollId: post.id,
        text: choice,
        createdAt: new Date(post.createdAt.getTime() + index),
      }))),
    });

    // The existing home feed can discover public casual posts and polls through engagement.
    // Keep that activity within the seeded accounts and only add it to newly inserted posts.
    const likes = initialPosts.flatMap((post, index) => {
      if (post.postType === 'RECIPE' || !newPostIds.has(post.id)) return [];
      const audience = post.groupId
        ? memberships.filter(({ groupId, userId }) => groupId === post.groupId && userId !== demo).map(({ userId }) => userId)
        : authors;
      const voters = audience.filter((userId) => userId !== post.authorId);
      const count = index % 4 + 1;
      return Array.from({ length: count }, (_, offset) => ({
        postId: post.id,
        userId: voters[(index * 11 + offset) % voters.length],
        reaction: reactions[(index + offset) % reactions.length],
        createdAt: new Date(post.createdAt.getTime() + (offset + 1) * 60_000),
      }));
    });
    await tx.like.createMany({ data: likes });

    return {
      groups: newGroups.length,
      memberships: memberships.length,
      recipes: newPosts.filter(({ postType }) => postType === 'RECIPE').length,
      casual: newPosts.filter(({ postType }) => postType === 'CASUAL').length,
      polls: newPolls.length,
    };
  }, { maxWait: 20_000, timeout: 30_000 });

  console.log('[Seed] Feed records added', added);
}

if (process.argv[1]?.endsWith('seed-feed.ts') || process.argv[1]?.endsWith('seed-feed.js')) {
  seedFeed()
    .catch((error) => {
      console.error('[Seed Error]', error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

import { createSchema } from 'graphql-yoga';
import { healthTypeDefs } from '../modules/health/graphql/health.typeDefs.js';
import { healthResolvers } from '../modules/health/graphql/health.resolvers.js';
import { userTypeDefs } from '../modules/users/graphql/user.typeDefs.js';
import { userResolvers } from '../modules/users/graphql/user.resolvers.js';
import { postTypeDefs } from '../modules/posts/graphql/post.typeDefs.js';
import { postDraftTypeDefs, postDraftResolvers } from '../modules/posts/graphql/post-draft.graphql.js';
import { postResolvers } from '../modules/posts/graphql/post.resolvers.js';
import { friendsTypeDefs } from '../modules/friends/graphql/friends.typeDefs.js';
import { friendsResolvers } from '../modules/friends/graphql/friends.resolvers.js';
import { groupTypeDefs } from '../modules/groups/graphql/group.typeDefs.js';
import { groupResolvers } from '../modules/groups/graphql/group.resolvers.js';
import { searchTypeDefs } from '../modules/search/graphql/search.typeDefs.js';
import { searchResolvers } from '../modules/search/graphql/search.resolvers.js';
import { reportTypeDefs } from '../modules/admin/graphql/report.typeDefs.js';
import { reportResolvers } from '../modules/admin/graphql/report.resolvers.js';

import { notificationTypeDefs } from '../modules/notifications/graphql/notification.typeDefs.js';
import { notificationResolvers } from '../modules/notifications/graphql/notification.resolvers.js';

import { recipeLibraryTypeDefs, recipeLibraryResolvers } from '../modules/kitchen/recipe-library.graphql.js';
import { pantryTypeDefs, pantryResolvers } from '../modules/kitchen/pantry.graphql.js';

import { mealPlannerTypeDefs, mealPlannerResolvers } from '../modules/kitchen/meal-planner.graphql.js';

import { postShareTypeDefs, postShareResolvers } from '../modules/messenger/post-share.graphql.js';

import { messengerResolvers, messengerTypeDefs } from '../modules/messenger/direct-message.graphql.js';
import { messageRequestResolvers, messageRequestTypeDefs } from '../modules/messenger/message-request.graphql.js';
import { audioCallResolvers, audioCallTypeDefs } from '../modules/messenger/audio-call.graphql.js';

export const schema = createSchema({
  typeDefs: [
    healthTypeDefs,
    userTypeDefs,
    postTypeDefs,
    postShareTypeDefs,
    messengerTypeDefs,
    messageRequestTypeDefs,
    audioCallTypeDefs,
    postDraftTypeDefs,
    friendsTypeDefs,
    groupTypeDefs,
    searchTypeDefs,
    reportTypeDefs,
    notificationTypeDefs,
    recipeLibraryTypeDefs,
    pantryTypeDefs,
    mealPlannerTypeDefs,
  ],
  resolvers: [
    healthResolvers,
    userResolvers,
    postResolvers,
    postShareResolvers,
    messengerResolvers,
    messageRequestResolvers,
    audioCallResolvers,
    postDraftResolvers,
    friendsResolvers,
    groupResolvers,
    searchResolvers,
    reportResolvers,
    notificationResolvers,
    recipeLibraryResolvers,
    pantryResolvers,
    mealPlannerResolvers,
  ],
});

export default schema;


import type { ServerResponse } from 'node:http';
import type { YogaInitialContext } from 'graphql-yoga';
import { resolveAuthSession } from '../lib/auth-session.js';
import prisma from '../lib/prisma.js';
import type { GraphQLContext } from './graphql.types.js';

export const createContext = async (
  initialContext: YogaInitialContext & { res?: ServerResponse },
): Promise<GraphQLContext> => {
  const context: GraphQLContext = { ...initialContext, prisma, currentUser: null, session: null };
  try {
    const result = await resolveAuthSession(initialContext.request.headers, (cookies) => {
      initialContext.res?.appendHeader('Set-Cookie', cookies);
    });
    if (result) {
      context.currentUser = result.user;
      context.session = result.session;
      initialContext.res?.setHeader('Cache-Control', 'private, no-store');
    }
  } catch {
    // Public operations can continue when session verification is unavailable.
  }
  return context;
};

export default createContext;

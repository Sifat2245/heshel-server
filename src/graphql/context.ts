import type { ServerResponse } from 'node:http';
import type { YogaInitialContext } from 'graphql-yoga';
import auth from '../lib/auth.js';
import prisma from '../lib/prisma.js';
import jwtUtils from '../shared/utils/jwt.js';
import { env } from '../config/env.js';
import type { GraphQLContext } from './graphql.types.js';

const actorSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  role: true,
  isBanned: true,
  status: true,
  bio: true,
  coverImage: true,
  phone: true,
  emailVerified: true,
} as const;

export const createContext = async (
  initialContext: YogaInitialContext & { res?: ServerResponse },
): Promise<GraphQLContext> => {
  const context: GraphQLContext = { ...initialContext, prisma, currentUser: null, session: null };
  const { headers } = initialContext.request;

  const setActor = async (userId: string, session: GraphQLContext['session']) => {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: actorSelect });
    if (user?.status !== 'ACTIVE' || user.isBanned) return;
    context.currentUser = user;
    context.session = session;
    initialContext.res?.setHeader('Cache-Control', 'private, no-store');
  };

  try {
    const { response, headers: sessionHeaders } = await auth.api.getSession({
      headers,
      returnHeaders: true,
      query: { disableCookieCache: true },
    });
    const cookies = sessionHeaders?.getSetCookie() ?? [];
    if (cookies.length) initialContext.res?.appendHeader('Set-Cookie', cookies);

    if (response?.user.id) {
      await setActor(response.user.id, response.session);
      return context;
    }
  } catch {
    // A legacy Bearer credential can still be checked below.
  }

  try {
    // Existing REST clients can still authorize GraphQL using a Bearer credential.
    const authorization = headers.get('authorization');
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : null;
    const accessCookie = headers.get('cookie')?.match(/(?:^|;\s*)accessToken=([^;]*)/)?.[1];
    const token = bearer || (accessCookie ? decodeURIComponent(accessCookie) : null);
    if (!token) return context;

    let userId: string | undefined;
    try {
      const decoded = jwtUtils.verifyToken(token, env.JWT_ACCESS_SECRET) as { id?: string } | null;
      userId = decoded?.id;
    } catch {
      // Some older clients send the underlying session token as a Bearer credential.
    }
    if (userId) {
      await setActor(userId, null);
    } else if (bearer) {
      const session = await prisma.session.findUnique({ where: { token: bearer } });
      if (session && session.expiresAt > new Date()) await setActor(session.userId, session);
    }
  } catch {
    // Public GraphQL operations are available without an authenticated actor.
  }

  return context;
};

export default createContext;

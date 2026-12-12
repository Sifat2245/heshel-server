import type { YogaInitialContext } from 'graphql-yoga';
import type { PrismaClient, Session } from '../generated/prisma/client.js';

export interface GraphQLUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  role: string;
  isBanned: boolean;
  bio?: string | null;
  coverImage?: string | null;
}

export interface GraphQLContext extends YogaInitialContext {
  prisma: PrismaClient;
  currentUser: GraphQLUser | null;
  session: Pick<Session, 'id' | 'userId' | 'token' | 'expiresAt'> | null;
}


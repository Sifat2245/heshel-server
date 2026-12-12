import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from '../config/env.js';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient | undefined };

function postgresConnectionString(connectionString: string) {
  if (!URL.canParse(connectionString)) return connectionString;
  const url = new URL(connectionString);
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return connectionString;
  const mode = url.searchParams.get('sslmode');
  if ((mode === 'require' || mode === 'prefer' || mode === 'verify-ca') &&
    url.searchParams.get('uselibpqcompat') !== 'true') {
    // Preserve the current pg behavior when these aliases change meaning in pg 9.
    url.searchParams.set('sslmode', 'verify-full');
    return url.href;
  }
  return connectionString;
}

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    adapter: new PrismaPg({ connectionString: postgresConnectionString(env.DATABASE_URL) }),
    log: env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

globalForPrisma.prisma = prisma;

export default prisma;

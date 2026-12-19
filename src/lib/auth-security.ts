import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import type { Prisma } from '../generated/prisma/client.js';
import { UnauthorizedError, ValidationError } from '../shared/errors/app-error.js';
import prisma from './prisma.js';

export const minimumPasswordLength = 15;
export const maximumPasswordLength = 128;

export function validateNewPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length < minimumPasswordLength || password.length > maximumPasswordLength) {
    throw new ValidationError(`Use a password between ${minimumPasswordLength} and ${maximumPasswordLength} characters.`);
  }
}

export async function lockActiveAccount(tx: Prisma.TransactionClient, userId: string) {
  const [account] = await tx.$queryRaw<{ email: string }[]>`
    SELECT "email" FROM "User"
    WHERE "id" = ${userId} AND "status" = 'ACTIVE' AND "isBanned" = false AND "deletedAt" IS NULL
    FOR UPDATE
  `;
  if (!account) throw new UnauthorizedError('This account is unavailable.');
  return account;
}

export async function revokePendingSignIns(userId: string, db: Prisma.TransactionClient = prisma) {
  await db.verification.deleteMany({
    where: {
      value: userId,
      OR: [{ identifier: { startsWith: 'trust-device-' } }, { identifier: { startsWith: '2fa-' } }],
    },
  });
}

const otpPaths = new Set(['/two-factor/send-otp', '/two-factor/verify-otp']);
const loginPaths = new Set([
  '/sign-in/email', '/two-factor/verify-otp', '/two-factor/verify-totp',
  '/two-factor/verify-backup-code', '/passkey/verify-authentication',
]);

export const accountSecurity: BetterAuthPlugin = {
  id: 'heshel-account-security',
  hooks: {
    before: [
      {
        matcher: ({ path }) => Boolean(path && otpPaths.has(path)),
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getAuthoritativeSessionFromCtx(ctx);
          const challenge = session ? null : await ctx.getSignedCookie(
            ctx.context.createAuthCookie('two_factor').name,
            ctx.context.secret,
          );
          const verification = challenge ? await ctx.context.internalAdapter.findVerificationValue(challenge) : null;
          const userId = session?.user.id ??
            (verification && verification.expiresAt > new Date() ? verification.value : null);
          const user = userId ? await prisma.user.findUnique({
            where: { id: userId },
            select: { emailOtpEnabled: true, twoFactorEnabled: true, isBanned: true, status: true },
          }) : null;

          if (!user?.emailOtpEnabled || !user.twoFactorEnabled || user.isBanned || user.status === 'DELETED') {
            throw new APIError('FORBIDDEN', { message: 'Email codes are unavailable for this sign-in.' });
          }
        }),
      },
      {
        matcher: ({ path }) => path === '/two-factor/enable',
        handler: createAuthMiddleware(async (ctx) => {
          if ((ctx.body as { method?: string } | undefined)?.method === 'otp') {
            throw new APIError('BAD_REQUEST', { message: 'Enable email codes from Password and security.' });
          }
        }),
      },
      {
        matcher: ({ path }) => path === '/change-password',
        handler: createAuthMiddleware(async (ctx) => {
          return { context: { body: { ...(ctx.body as Record<string, unknown>), revokeOtherSessions: true } } };
        }),
      },
    ],
    after: [
      {
        matcher: ({ path }) => path === '/two-factor/enable',
        handler: createAuthMiddleware(async (ctx) => {
          const result = ctx.context.returned as { method?: string } | undefined;
          const userId = ctx.context.session?.user.id;
          if (result?.method === 'totp' && userId) {
            await prisma.twoFactor.updateMany({
              where: { userId, verified: false },
              data: { needsReenrollment: false },
            });
          }
        }),
      },
      {
        matcher: ({ path }) => Boolean(path && loginPaths.has(path)),
        handler: createAuthMiddleware(async (ctx) => {
          const session = ctx.context.newSession;
          if (!session) return;
          await prisma.user.updateMany({
            where: { id: session.user.id, status: 'DEACTIVATED', isBanned: false },
            data: { status: 'ACTIVE', deactivatedUntil: null },
          });
        }),
      },
    ],
  },
};

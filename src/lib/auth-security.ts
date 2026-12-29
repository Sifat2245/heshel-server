import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import type { Prisma } from '../generated/prisma/client.js';
import { UnauthorizedError, ValidationError } from '../shared/errors/app-error.js';
import prisma from './prisma.js';
import { isSharedDemoAccount, sharedDemoAccessMessage } from './shared-demo-account.js';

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
const personalAccountPaths = new Set([
  '/change-password', '/change-email', '/delete-user', '/delete-user/callback',
  '/email-otp/request-email-change', '/email-otp/change-email',
  '/link-social', '/unlink-account',
  '/list-sessions', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions',
  '/two-factor/enable', '/two-factor/disable',
  '/two-factor/get-totp-uri', '/two-factor/generate-backup-codes',
  '/passkey/generate-register-options', '/passkey/verify-registration',
  '/passkey/list-user-passkeys', '/passkey/update-passkey', '/passkey/delete-passkey',
]);
const passwordResetEmailPaths = new Set([
  '/request-password-reset', '/email-otp/request-password-reset',
  '/forget-password/email-otp', '/email-otp/reset-password',
]);

export const accountSecurity: BetterAuthPlugin = {
  id: 'heshel-account-security',
  hooks: {
    before: [
      {
        matcher: ({ path }) => Boolean(path && personalAccountPaths.has(path)),
        handler: createAuthMiddleware(async (ctx) => {
          // Resolve through the session endpoint so Better Auth applies bearer and cookie handling.
          const { auth } = await import('./auth.js');
          const session = await auth.api.getSession({
            headers: ctx.headers ?? ctx.request?.headers,
            query: { disableCookieCache: true, disableRefresh: true },
          });
          if (isSharedDemoAccount(session?.user.email)) {
            throw new APIError('FORBIDDEN', { message: sharedDemoAccessMessage });
          }
        }),
      },
      {
        matcher: ({ path }) => Boolean(path && (
          passwordResetEmailPaths.has(path) || path === '/reset-password' || path === '/email-otp/send-verification-otp'
        )),
        handler: createAuthMiddleware(async (ctx) => {
          const body = ctx.body as { type?: unknown; email?: unknown; token?: unknown } | undefined;
          const query = ctx.query as { token?: unknown } | undefined;
          if (ctx.path === '/email-otp/send-verification-otp' && body?.type !== 'forget-password') return;
          let email = body?.email;
          if (ctx.path === '/reset-password') {
            const token = body?.token ?? query?.token;
            const verification = typeof token === 'string'
              ? await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`)
              : null;
            if (verification) {
              const user = await ctx.context.internalAdapter.findUserById(verification.value);
              email = user?.email;
            }
          }
          if (isSharedDemoAccount(email)) {
            throw new APIError('FORBIDDEN', { message: sharedDemoAccessMessage });
          }
        }),
      },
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

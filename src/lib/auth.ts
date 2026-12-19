import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError } from 'better-auth/api';
import { emailOTP, bearer, twoFactor } from 'better-auth/plugins';
import { passkey } from '@better-auth/passkey';
import prisma from './prisma.js';
import { env } from '../config/env.js';
import { allowedOrigins } from '../config/cors.js';
import EmailService from '../shared/services/email.service.js';
import { accountSecurity, maximumPasswordLength, minimumPasswordLength, revokePendingSignIns } from './auth-security.js';

const authOrigins = Array.from(new Set([...allowedOrigins, env.BETTER_AUTH_URL.replace(/\/+$/, '')]));

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: 'postgresql',
    transaction: true,
  }),
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: authOrigins,
  disabledPaths: ['/sign-in/email-otp', '/two-factor/disable'],
  emailAndPassword: {
    enabled: true,
    autoSignIn: false,
    requireEmailVerification: true,
    minPasswordLength: minimumPasswordLength,
    maxPasswordLength: maximumPasswordLength,
    revokeSessionsOnPasswordReset: true,
    async onPasswordReset({ user }) {
      await revokePendingSignIns(user.id);
      const { disconnectUserSessions } = await import('../realtime/socket.js');
      disconnectUserSessions(user.id);
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  databaseHooks: {
    session: {
      create: {
        async before(session) {
          const user = await prisma.user.findUnique({
            where: { id: session.userId },
            select: { emailVerified: true, isBanned: true, status: true },
          });
          if (!user?.emailVerified || user.isBanned || user.status === 'DELETED') return false;
        },
      },
    },
  },
  advanced: {
    useSecureCookies: env.NODE_ENV === 'production',
    cookiePrefix: 'heshel',
    defaultCookieAttributes: {
      sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
      secure: env.NODE_ENV === 'production',
    },
  },
  plugins: [
    bearer(),
    passkey({
      rpName: 'Heshel',
      rpID: new URL(env.CLIENT_URL).hostname,
      origin: authOrigins,
    }),
    twoFactor({
      issuer: 'Heshel',
      otpOptions: {
        period: 10,
        storeOTP: 'hashed',
        async sendOTP({ user, otp }) {
          if (!await EmailService.sendTwoFactorOtpEmail(user.email, otp)) {
            throw new APIError('SERVICE_UNAVAILABLE', { message: 'Could not send a code. Try again shortly.' });
          }
        },
      },
    }),
    emailOTP({
      expiresIn: 600,
      sendVerificationOnSignUp: true,
      storeOTP: 'hashed',
      async sendVerificationOTP({ email, otp, type }) {
        await EmailService.sendOtpEmail({ email, otp, type });
      },
    }),
    accountSecurity,
  ],
  user: {
    additionalFields: {
      role: { type: 'string', defaultValue: 'USER', input: false },
      phone: { type: 'string', required: false },
      bio: { type: 'string', required: false },
      coverImage: { type: 'string', required: false },
      isBanned: { type: 'boolean', defaultValue: false, input: false },
    },
  },
});

export default auth;

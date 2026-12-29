import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { groupOwnerWhere } from '../groups/group-visibility.js';
import { getContactVisibility } from '../../shared/privacy/profile-contact.js';
import auth from '../../lib/auth.js';
import tokenUtils from '../../shared/utils/token.js';
import { fromNodeHeaders } from 'better-auth/node';
import { validateNewPassword, lockActiveAccount, revokePendingSignIns } from '../../lib/auth-security.js';
import { isSharedDemoAccount, requirePersonalAccount } from '../../lib/shared-demo-account.js';
import { disconnectAuthSessions, disconnectUserSessions } from '../../realtime/socket.js';
import { AppError, ConflictError, UnauthorizedError, ValidationError, ForbiddenError, NotFoundError } from '../../shared/errors/app-error.js';
import type { Request, Response } from 'express';

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  phone?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface VerifyOtpInput {
  email: string;
  otp: string;
}

export interface ResetPasswordInput {
  email: string;
  otp: string;
  password: string;
}

const signup = async (data: SignupInput) => {
  const { name, email, password, phone } = data;

  if (typeof email !== 'string' || !email.includes('@')) {
    throw new ValidationError('A valid email address is required.');
  }
  if (typeof name !== 'string' || name.trim().length < 2) {
    throw new ValidationError('Full name is required.');
  }
  validateNewPassword(password);

  const normalizedEmail = email.trim().toLowerCase();

  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });
  if (existingUser) return resendOTP(normalizedEmail);

  // Create user via Better Auth with emailOTP plugin
  const result = await auth.api.signUpEmail({
    body: {
      name: name.trim(),
      email: normalizedEmail,
      password,
    },
  });

  if (!result || !result.user) {
    throw new AppError('Failed to create account. Please try again.', 500);
  }

  // If user provided a phone number optionally, save it in transaction
  if (phone && phone.trim()) {
    await prisma.user.update({
      where: { id: result.user.id },
      data: { phone: phone.trim() },
    });
  }

  return {
    success: true,
    message: 'Account created successfully! Please check your email for the 6-digit verification code.',
    email: normalizedEmail,
    requiresVerification: true,
  };
};

const verifyOTP = async (data: VerifyOtpInput) => {
  const { email, otp } = data;
  if (typeof email !== 'string' || typeof otp !== 'string' || !/^\d{6}$/.test(otp.trim())) {
    throw new ValidationError('Enter your email and the 6-digit verification code.');
  }

  try {
    const result = await auth.api.verifyEmailOTP({
      body: { email: email.trim().toLowerCase(), otp: otp.trim() },
    });
    return {
      success: true,
      message: 'Email verified. Log in with your password to continue.',
      user: result.user,
    };
  } catch {
    throw new ValidationError('Invalid or expired verification code.');
  }
};

const resendOTP = async (email: string) => {
  if (typeof email !== 'string' || !email.includes('@')) {
    throw new ValidationError('Enter a valid email address.');
  }
  const normalizedEmail = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { emailVerified: true, status: true, isBanned: true },
  });
  if (user && !user.emailVerified && user.status === 'ACTIVE' && !user.isBanned) {
    await auth.api.sendVerificationOTP({
      body: { email: normalizedEmail, type: 'email-verification' },
    });
  }
  return {
    success: true,
    message: 'If your account needs verification, a new code will be sent.',
    email: normalizedEmail,
    requiresVerification: true,
  };
};

const forgotPassword = async (email: string) => {
  if (typeof email !== 'string' || !email.includes('@')) {
    throw new ValidationError('Enter a valid email address.');
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!isSharedDemoAccount(normalizedEmail)) {
    await auth.api.requestPasswordResetEmailOTP({ body: { email: normalizedEmail } });
  }
  return {
    success: true,
    message: 'If an account exists with this email, a 6-digit reset code will be sent.',
    email: normalizedEmail,
  };
};

const resetPassword = async (data: ResetPasswordInput) => {
  const { email, otp, password } = data;
  requirePersonalAccount(email);
  if (typeof email !== 'string' || typeof otp !== 'string' || !/^\d{6}$/.test(otp.trim())) {
    throw new ValidationError('Enter your email and the 6-digit reset code.');
  }
  validateNewPassword(password);

  try {
    await auth.api.resetPasswordEmailOTP({
      body: { email: email.trim().toLowerCase(), otp: otp.trim(), password },
    });
  } catch {
    throw new ValidationError('Invalid or expired reset code. You can request a new one.');
  }

  return {
    success: true,
    message: 'Password reset successfully. Log in with your new password.',
  };
};

function forwardAuthCookies(response: Response, headers: Headers) {
  const cookies = headers.getSetCookie();
  if (cookies.length) response.append('Set-Cookie', cookies);
}

const login = async (data: LoginInput, req: Request, res: Response) => {
  const { email, password } = data;
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    throw new ValidationError('Email and password are required.');
  }

  const normalizedEmail = email.trim().toLowerCase();
  let account = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true, email: true },
  });
  const aliasEmail = normalizedEmail.endsWith('@hesheli.com')
    ? normalizedEmail.replace(/@hesheli\.com$/, '@heshel.com')
    : normalizedEmail.endsWith('@heshel.com')
      ? normalizedEmail.replace(/@heshel\.com$/, '@hesheli.com')
      : normalizedEmail;
  if (!account && aliasEmail !== normalizedEmail) {
    account = await prisma.user.findUnique({ where: { email: aliasEmail }, select: { id: true, email: true } });
  }
  const loginEmail = account?.email ?? normalizedEmail;
  const headers = fromNodeHeaders(req.headers);
  if (req.ip) headers.set('x-forwarded-for', req.ip);

  const response = await auth.api.signInEmail({
    body: { email: loginEmail, password },
    headers,
    asResponse: true,
  });
  const result = await response.json();
  if (!response.ok) {
    if (result.code === 'EMAIL_NOT_VERIFIED' && account) {
      await resendOTP(loginEmail);
      return {
        success: false,
        requiresVerification: true,
        email: loginEmail,
        message: 'Verify your email using the 6-digit code.',
      };
    }
    throw new UnauthorizedError('Invalid email or password.');
  }

  forwardAuthCookies(res, response.headers);
  if (result.twoFactorRedirect) {
    const status = account ? await getTwoFactorStatus(account.id) : null;
    const methods: string[] = [];
    if (status?.totpEnabled) methods.push('totp', 'backup');
    if (status?.emailOtpEnabled) methods.push('otp');
    return {
      success: true,
      twoFactorRedirect: true,
      twoFactorMethods: methods,
      email: loginEmail,
      message: 'Complete two-factor authentication to continue.',
    };
  }
  return {
    success: true,
    message: 'Logged in successfully.',
    user: result.user,
    token: result.token,
  };
};

const logout = async (req: Request, res: Response) => {
  const sessionId = req.session?.id;
  if (sessionId && req.user) {
    await prisma.session.deleteMany({ where: { id: sessionId, userId: req.user.id } });
    disconnectAuthSessions([sessionId]);
  }
  tokenUtils.clearAuthCookies(res);
  return { success: true, message: 'Logged out successfully.' };
};

const getMe = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      image: true,
      bio: true,
      coverImage: true,
      phone: true,
      role: true,
      status: true,
      deletedAt: true,
      deactivatedUntil: true,
      isBanned: true,
      twoFactorEnabled: true,
      emailOtpEnabled: true,
      totpEnabled: true,
      twoFactors: {
        where: { verified: true },
        select: { id: true },
      },
      createdAt: true,
      profile: true,
      preferences: true,
      _count: {
        select: {
          posts: { where: { status: 'PUBLISHED' } },
          followers: true,
          following: true,
          createdGroups: true,
        },
      },
    },
  });

  if (!user) {
    throw new UnauthorizedError('User account not found.');
  }

  let profile = user.profile;
  if (!profile) {
    try {
      const defaultUsername = user.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '_');
      profile = await prisma.userProfile.create({
        data: {
          userId: user.id,
          username: defaultUsername,
          bio: user.bio || '',
          phone: user.phone || null,
        },
      });
    } catch {
      profile = null;
    }
  }

  return {
    ...user,
    username: profile?.username || user.email.split('@')[0],
    city: profile?.city || profile?.hometown || '',
    work: profile?.work || '',
    education: profile?.education || '',
    gender: profile?.gender || '',
    birthDate: profile?.birthDate || null,
    hometown: profile?.hometown || profile?.city || '',
    languages: profile?.languages || '',
    expertise: profile?.expertise || '',
    hobbies: profile?.hobbies || '',
    interests: profile?.interests || '',
    website: profile?.website || '',
    socialLinks: profile?.socialLinks || '',
    ...getContactVisibility(profile),
    birthdayVisibility: profile?.birthdayVisibility || 'FRIENDS',
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
    emailOtpEnabled: Boolean(user.emailOtpEnabled),
    totpEnabled: Boolean(user.totpEnabled),
    postsCount: user._count.posts,
    followersCount: user._count.followers,
    followingCount: user._count.following,
    createdGroupsCount: user._count.createdGroups,
  };
};

const changePassword = async (
  req: Request,
  res: Response,
  data: { currentPassword?: string; newPassword?: string },
) => {
  requirePersonalAccount(req.user!.email);
  const { currentPassword, newPassword } = data;
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw new ValidationError('Enter your current password.');
  }
  validateNewPassword(newPassword);
  const userId = req.user!.id;
  const previousSessions = await prisma.session.findMany({
    where: { userId },
    select: { id: true },
  });
  const response = await auth.api.changePassword({
    headers: fromNodeHeaders(req.headers),
    body: { currentPassword, newPassword, revokeOtherSessions: true },
    asResponse: true,
  });
  const result = await response.json();
  if (!response.ok) throw new ValidationError(result.message || 'Could not change your password.');

  forwardAuthCookies(res, response.headers);
  await revokePendingSignIns(userId);
  disconnectAuthSessions(previousSessions.map(({ id }) => id));
  return { success: true, message: 'Password changed. Other devices have been signed out.' };
};

function parseUserAgent(ua?: string | null): { device: string; type: 'MOBILE' | 'DESKTOP' } {
  if (!ua) return { device: 'Web Browser', type: 'DESKTOP' };

  const isMobile = /Mobile|Android|iPhone|iPad|iPod/i.test(ua);
  let browser = 'Browser';
  if (/Edg/i.test(ua)) browser = 'Microsoft Edge';
  else if (/Chrome/i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox/i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari/i.test(ua)) browser = 'Apple Safari';

  let os = '';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) os = 'macOS';
  else if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Linux/i.test(ua)) os = 'Linux';

  const device = os ? `${browser} on ${os}` : browser;
  return { device, type: isMobile ? 'MOBILE' : 'DESKTOP' };
}

function formatRelativeTime(date: Date): string {
  const diffMs = Date.now() - new Date(date).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

const getSessions = async (userId: string, currentSessionId?: string) => {
  const sessions = await prisma.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, userAgent: true, ipAddress: true, createdAt: true, updatedAt: true },
  });
  return sessions.map((session) => ({
    id: session.id,
    ...parseUserAgent(session.userAgent),
    ipAddress: session.ipAddress || null,
    lastActive: formatRelativeTime(session.updatedAt),
    activeNow: session.id === currentSessionId,
  }));
};

const revokeSession = async (userId: string, sessionId: string, currentSessionId?: string) => {
  const revoked = await prisma.session.deleteMany({ where: { id: sessionId, userId } });
  if (!revoked.count) throw new NotFoundError('Session not found or already signed out.');
  disconnectAuthSessions([sessionId]);
  const isCurrentSession = sessionId === currentSessionId;
  return {
    success: true,
    isCurrentSession,
    message: isCurrentSession ? 'You have been signed out.' : 'Device signed out.',
  };
};

const revokeOtherSessions = async (userId: string, currentSessionId?: string) => {
  if (!currentSessionId) throw new UnauthorizedError('Log in again to manage your sessions.');
  const revoked = await prisma.$queryRaw<{ id: string }[]>`
    DELETE FROM "Session" WHERE "userId" = ${userId} AND "id" <> ${currentSessionId} RETURNING "id"
  `;
  disconnectAuthSessions(revoked.map(({ id }) => id));
  return { success: true, message: 'Logged out of all other sessions successfully.' };
};

function ownedGroupsFilter(userId: string): Prisma.GroupWhereInput {
  return { ...groupOwnerWhere(userId), status: { not: 'DELETED' } };
}

const getOwnedGroupsForClosure = async (userId: string) => prisma.group.findMany({
  where: ownedGroupsFilter(userId),
  select: { name: true, slug: true, status: true },
  orderBy: [{ name: 'asc' }, { id: 'asc' }],
});

const deactivateAccount = async (
  userId: string,
  data: { password?: string; durationDays?: number | null },
  res: Response,
) => {
  if (data.durationDays != null && data.durationDays !== 0) {
    throw new ValidationError('Your account will stay hidden until you sign in again. Choose manual reactivation.');
  }

  await prisma.$transaction(async (tx) => {
    const account = await lockActiveAccount(tx, userId);
    requirePersonalAccount(account.email);
    await verifyUserPassword(userId, data.password, tx);
    await tx.user.update({
      where: { id: userId },
      data: { status: 'DEACTIVATED', deactivatedUntil: null },
    });
    await tx.session.deleteMany({ where: { userId } });
    await revokePendingSignIns(userId, tx);
  });

  disconnectUserSessions(userId);
  tokenUtils.clearAuthCookies(res);
  return { success: true, message: 'Your account is hidden. Sign in again to reactivate it.' };
};

const deleteAccount = async (userId: string, data: { password?: string }, res: Response) => {
  await prisma.$transaction(async (tx) => {
    const account = await lockActiveAccount(tx, userId);
    requirePersonalAccount(account.email);
    await verifyUserPassword(userId, data.password, tx);
    const group = await tx.group.findFirst({
      where: ownedGroupsFilter(userId),
      select: { id: true },
    });
    if (group) throw new ConflictError('Transfer ownership of your groups before closing your account.');

    // Preserve the user ID for shared discussions and moderation records.
    await tx.user.update({
      where: { id: userId },
      data: {
        status: 'DELETED',
        deletedAt: new Date(),
        deactivatedUntil: null,
        name: 'Deleted member',
        email: `${randomUUID()}@deleted.heshel.invalid`,
        emailVerified: false,
        image: null,
        bio: null,
        coverImage: null,
        phone: null,
        twoFactorEnabled: false,
        emailOtpEnabled: false,
        totpEnabled: false,
      },
    });

    await tx.session.deleteMany({ where: { userId } });
    await revokePendingSignIns(userId, tx);
    await tx.verification.deleteMany({
      where: { identifier: { in: [
        `email-verification-otp-${account.email}`,
        `forget-password-otp-${account.email}`,
        `sign-in-otp-${account.email}`,
      ] } },
    });
    await tx.account.deleteMany({ where: { userId } });
    await tx.passkey.deleteMany({ where: { userId } });
    await tx.twoFactor.deleteMany({ where: { userId } });
    await tx.userProfile.deleteMany({ where: { userId } });
    await tx.userPreference.deleteMany({ where: { userId } });
    await tx.notificationPreference.deleteMany({ where: { userId } });
    await tx.recentSearch.deleteMany({ where: { userId } });
    await tx.postDraft.deleteMany({ where: { userId } });
    await tx.cookbook.deleteMany({ where: { userId } });
    await tx.recipeBookmark.deleteMany({ where: { userId } });
    await tx.pantryItem.deleteMany({ where: { userId } });
    await tx.mealPlan.deleteMany({ where: { userId } });
  });

  disconnectUserSessions(userId);
  tokenUtils.clearAuthCookies(res);
  return { success: true, message: 'Your account has been permanently closed.' };
};

const verifyUserPassword = async (userId: string, passwordInput: unknown, db: Prisma.TransactionClient = prisma) => {
  if (typeof passwordInput !== 'string' || !passwordInput) {
    throw new ValidationError('Enter your current password to continue.');
  }
  const account = await db.account.findFirst({
    where: { userId, accountId: userId, providerId: 'credential' },
    select: { password: true },
  });
  if (!account?.password) {
    throw new ValidationError('No password-based sign-in is set up for this account.');
  }
  const { verifyPassword } = await import('better-auth/crypto');
  if (!await verifyPassword({ hash: account.password, password: passwordInput })) {
    throw new UnauthorizedError('Current password does not match.');
  }
};

const getTwoFactorStatus = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      twoFactorEnabled: true,
      emailOtpEnabled: true,
      twoFactors: { where: { verified: true }, select: { needsReenrollment: true } },
    },
  });
  if (!user) throw new NotFoundError('User not found.');

  const totpEnabled = user.twoFactors.length > 0;
  const emailOtpEnabled = Boolean(user.emailOtpEnabled);
  return {
    twoFactorEnabled: Boolean(user.twoFactorEnabled) && (emailOtpEnabled || totpEnabled),
    emailOtpEnabled,
    totpEnabled,
    authenticatorNeedsReenrollment: user.twoFactors.some(({ needsReenrollment }) => needsReenrollment),
  };
};

const confirmTotp = async (userId: string) => {
  const verified = await prisma.twoFactor.findFirst({
    where: { userId, verified: true },
    select: { id: true },
  });
  if (!verified) throw new ValidationError('Verify a code from your authenticator app first.');
  return { success: true, message: 'Two-factor settings updated.', ...(await getTwoFactorStatus(userId)) };
};

const updateTwoFactorMethods = async (
  userId: string,
  password: string,
  action: 'enable-email' | 'disable-email' | 'disable-authenticator' | 'disable-all',
) => {
  await verifyUserPassword(userId, password);
  await prisma.$transaction(async (tx) => {
    const account = await lockActiveAccount(tx, userId);
    requirePersonalAccount(account.email);
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { emailOtpEnabled: true, emailVerified: true },
    });
    const removeAuthenticator = action === 'disable-authenticator' || action === 'disable-all';
    if (removeAuthenticator) await tx.twoFactor.deleteMany({ where: { userId } });
    const authenticator = removeAuthenticator ? null : await tx.twoFactor.findFirst({
      where: { userId, verified: true },
      select: { id: true },
    });
    if (action === 'enable-email' && !user.emailVerified) {
      throw new ValidationError('Verify your email before enabling email codes.');
    }
    const emailOtpEnabled = action === 'enable-email' ||
      (action === 'disable-authenticator' && Boolean(user.emailOtpEnabled));
    const twoFactorEnabled = emailOtpEnabled || Boolean(authenticator);
    await tx.user.update({
      where: { id: userId },
      data: { emailOtpEnabled, twoFactorEnabled, totpEnabled: Boolean(authenticator) },
    });
    await tx.userPreference.upsert({
      where: { userId },
      create: { userId, twoFactorEnabled },
      update: { twoFactorEnabled },
    });
  });
  await revokePendingSignIns(userId);
  return { success: true, message: 'Two-factor settings updated.', ...(await getTwoFactorStatus(userId)) };
};

const enableEmailOtp = (userId: string, password: string) => updateTwoFactorMethods(userId, password, 'enable-email');
const disableEmailOtp = (userId: string, password: string) => updateTwoFactorMethods(userId, password, 'disable-email');
const disableTotp = (userId: string, password: string) => updateTwoFactorMethods(userId, password, 'disable-authenticator');
const disableAllTwoFactor = (userId: string, password: string) => updateTwoFactorMethods(userId, password, 'disable-all');

export const AuthService = {
  signup,
  verifyOTP,
  resendOTP,
  forgotPassword,
  resetPassword,
  login,
  logout,
  getMe,
  changePassword,
  getSessions,
  revokeSession,
  revokeOtherSessions,
  getOwnedGroupsForClosure,
  deactivateAccount,
  deleteAccount,
  getTwoFactorStatus,
  confirmTotp,
  enableEmailOtp,
  disableEmailOtp,
  disableTotp,
  disableAllTwoFactor,
};

export default AuthService;

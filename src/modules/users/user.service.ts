import { blockBetween, lockRelationshipUsers } from '../../shared/privacy/user-block.js';
import { visibleAccount } from '../../shared/privacy/account-visibility.js';
import { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { getCanonicalPair } from '../friends/friends.service.js';
import { canViewProfileField, getContactVisibility, visibleProfileEmailWhere, type ProfileVisibility } from '../../shared/privacy/profile-contact.js';
import { NotFoundError, UnauthorizedError, ValidationError } from '../../shared/errors/app-error.js';

export interface UpdateProfileInput {
  name?: string;
  username?: string | null;
  bio?: string;
  city?: string;
  work?: string;
  education?: string;
  phone?: string;
  gender?: string;
  birthDate?: string | Date | null;
  hometown?: string;
  languages?: string;
  expertise?: string;
  hobbies?: string;
  interests?: string;
  website?: string;
  socialLinks?: string;
  contactVisibility?: ProfileVisibility;
  emailVisibility?: ProfileVisibility;
  phoneVisibility?: ProfileVisibility;
  birthdayVisibility?: ProfileVisibility;
  image?: string;
  coverImage?: string;
}

export interface UpdatePreferencesInput {
  theme?: string;
  locale?: string;
  timezone?: string;
  defaultPostAudience?: string;
  friendRequestPolicy?: string;
  messagePolicy?: string;
  twoFactorEnabled?: boolean;
  highQualityUploads?: boolean;
  hdrVideo?: boolean;
  autoplay?: string;
  dataSaver?: boolean;
  stepGalleryFullscreen?: boolean;
  showNutritionOverlay?: boolean;
}

const getUserProfile = async (targetUserIdOrSlug: string, currentUserId?: string) => {
  const resolvedTargetId = targetUserIdOrSlug === 'me' && currentUserId ? currentUserId : targetUserIdOrSlug;
  if (!resolvedTargetId || resolvedTargetId === 'undefined' || resolvedTargetId === 'null') {
    throw new ValidationError('User ID or handle is required.');
  }

  if (targetUserIdOrSlug === 'me' && !currentUserId) {
    throw new UnauthorizedError('Authentication required to view your profile.');
  }

  const cleanHandle = resolvedTargetId.replace(/^@/, '').toLowerCase().trim();

  const user = await prisma.user.findFirst({
    where: {
      ...visibleAccount,
      ...(resolvedTargetId === currentUserId ? { id: currentUserId } : {
        OR: [
          { id: resolvedTargetId },
          { profile: { username: cleanHandle } },
          { AND: [{ email: cleanHandle }, visibleProfileEmailWhere(currentUserId)] },
          { email: { startsWith: `${cleanHandle}@` } },
        ],
      }),
    },
    include: {
      profile: true,
      preferences: true,
      _count: {
        select: {
          posts: { where: { status: 'PUBLISHED' } },
          followers: true,
          following: true,
          createdGroups: true,
          friendshipsAsLow: true,
          friendshipsAsHigh: true,
        },
      },
    },
  });

  if (!user) throw new NotFoundError('User not found.');

  // Auto-provision initial profile if user does not have one yet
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

  const isMe = currentUserId === user.id;
  const visibility = getContactVisibility(profile);
  const birthdayVis = profile?.birthdayVisibility ?? 'FRIENDS';
  let isFollowing = false;
  let isFriend = false;

  if (currentUserId && !isMe) {
    const viewerNeedsFriendship = [visibility.emailVisibility, visibility.phoneVisibility, birthdayVis].includes('FRIENDS');
    const [block, follow, friendship] = await Promise.all([
      prisma.userBlock.findFirst({
        where: {
          OR: [
            { blockerId: currentUserId, blockedId: user.id },
            { blockerId: user.id, blockedId: currentUserId },
          ],
        },
        select: { id: true },
      }),
      prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: currentUserId, followingId: user.id } },
        select: { followerId: true },
      }),
      viewerNeedsFriendship
        ? prisma.friendship.findUnique({
            where: { userLowId_userHighId: getCanonicalPair(currentUserId, user.id) },
            select: { id: true },
          })
        : null,
    ]);
    if (block) throw new NotFoundError("This content isn't available right now");
    isFollowing = Boolean(follow);
    isFriend = Boolean(friendship);
  }

  const canSeeEmail = canViewProfileField(visibility.emailVisibility, isMe, isFriend);
  const canSeePhone = canViewProfileField(visibility.phoneVisibility, isMe, isFriend);
  const canSeeBirthday = canViewProfileField(birthdayVis, isMe, isFriend);

  return {
    id: user.id,
    name: user.name,
    email: canSeeEmail ? user.email : '',
    emailVerified: isMe ? user.emailVerified : undefined,
    username: profile?.username || user.email.split('@')[0],
    image: user.image,
    coverImage: user.coverImage,
    bio: profile?.bio ?? user.bio ?? '',
    city: profile?.city ?? profile?.hometown ?? '',
    work: profile?.work || '',
    education: profile?.education || '',
    phone: canSeePhone ? (profile?.phone ?? user.phone ?? '') : '',
    gender: profile?.gender || '',
    birthDate: canSeeBirthday ? profile?.birthDate ?? null : null,
    hometown: profile?.hometown ?? profile?.city ?? '',
    languages: profile?.languages || '',
    expertise: profile?.expertise || '',
    hobbies: profile?.hobbies || '',
    interests: profile?.interests || '',
    website: profile?.website || '',
    socialLinks: profile?.socialLinks || '',
    ...visibility,
    birthdayVisibility: birthdayVis,
    role: user.role,
    createdAt: user.createdAt,
    recipesCount: user._count.posts,
    postsCount: user._count.posts,
    followersCount: user._count.followers,
    followingCount: user._count.following,
    friendsCount: ((user._count as any)?.friendshipsAsLow || 0) + ((user._count as any)?.friendshipsAsHigh || 0),
    createdGroupsCount: user._count.createdGroups,
    _count: user._count,
    isFollowing,
    isMe,
    twoFactorEnabled: isMe ? Boolean(user.twoFactorEnabled) : false,
    emailOtpEnabled: isMe ? Boolean(user.emailOtpEnabled) : false,
    totpEnabled: isMe ? Boolean(user.totpEnabled) : false,
    preferences: isMe ? user.preferences : null,
  };
};

const toggleFollow = async (currentUserId: string, targetUserId: string) => {
  if (!targetUserId || targetUserId === 'undefined' || targetUserId === 'null') {
    throw new ValidationError('Target user ID or handle is required.');
  }

  const cleanHandle = targetUserId.replace(/^@/, '').toLowerCase().trim();
  const targetUser = await prisma.user.findFirst({
    where: {
      ...visibleAccount,
      OR: [
        { id: targetUserId },
        { profile: { username: cleanHandle } },
        { AND: [{ email: cleanHandle }, visibleProfileEmailWhere(currentUserId)] },
      ],
    },
    select: { id: true },
  });

  if (!targetUser) throw new NotFoundError('User to follow not found.');

  if (currentUserId === targetUser.id) {
    throw new ValidationError('You cannot follow yourself.');
  }

  return prisma.$transaction(async (tx) => {
    const id = targetUser.id;
    await lockRelationshipUsers(tx, currentUserId, id);
    if (await tx.userBlock.findFirst({ where: blockBetween(currentUserId, id), select: { blockerId: true } })) {
      throw new NotFoundError('User to follow not found.');
    }

    const where = { followerId: currentUserId, followingId: id };
    const { count } = await tx.follow.deleteMany({ where });
    const following = count === 0;
    if (following) await tx.follow.create({ data: where });

    const followersCount = await tx.follow.count({ where: { followingId: id } });
    return { following, followersCount, isFollowing: following };
  });
};

const updateProfile = async (userId: string, data: UpdateProfileInput) => {
  const {
    name,
    username,
    bio,
    city,
    work,
    education,
    phone,
    gender,
    birthDate,
    hometown,
    languages,
    expertise,
    hobbies,
    interests,
    website,
    socialLinks,
    contactVisibility,
    emailVisibility,
    phoneVisibility,
    birthdayVisibility,
    image,
    coverImage,
  } = data;

  for (const [field, value] of Object.entries(data)) {
    if (field === 'birthDate' || (field === 'username' && value === null) || value === undefined) continue;
    if (typeof value !== 'string') throw new ValidationError(`Enter valid text for ${field}.`);
  }

  // Name validation
  if (name !== undefined) {
    if (!name.trim()) {
      throw new ValidationError('Name cannot be empty.');
    }
    if (name.trim().length > 70) {
      throw new ValidationError('Name cannot exceed 70 characters.');
    }
  }

  // Username validation
  let cleanUsername: string | null | undefined = undefined;
  if (username !== undefined) {
    if (username && username.trim()) {
      cleanUsername = username.trim().toLowerCase().replace(/^@/, '');
      if (!/^[a-zA-Z0-9_]{3,30}$/.test(cleanUsername)) {
        throw new ValidationError('Username must be 3-30 characters and contain only letters, numbers, and underscores.');
      }
    } else {
      cleanUsername = null;
    }
  }

  // Phone validation
  if (phone !== undefined) {
    const trimmedPhone = phone.trim();
    const digits = trimmedPhone.replace(/\D/g, '');
    if (trimmedPhone && (!/^\+?[0-9\s()-]+$/.test(trimmedPhone) || digits.length < 6 || digits.length > 20)) {
      throw new ValidationError('Please enter a valid phone number (6-20 digits).');
    }
  }

  // BirthDate validation
  let parsedBirthDate: Date | null | undefined = undefined;
  if (birthDate !== undefined) {
    if (birthDate === null || birthDate === '') {
      parsedBirthDate = null;
    } else {
      const d = new Date(birthDate);
      const dateOnly = typeof birthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birthDate);
      if (Number.isNaN(d.getTime()) || (dateOnly && d.toISOString().slice(0, 10) !== birthDate) || d > new Date()) {
        throw new ValidationError('Enter a valid birth date that is today or earlier.');
      }
      parsedBirthDate = d;
    }
  }

  for (const [label, visibility] of Object.entries({
    Contact: contactVisibility,
    Email: emailVisibility,
    Phone: phoneVisibility,
    Birthday: birthdayVisibility,
  })) {
    if (visibility !== undefined && !['PUBLIC', 'FRIENDS', 'PRIVATE'].includes(visibility)) {
      throw new ValidationError(`${label} visibility must be PUBLIC, FRIENDS, or PRIVATE.`);
    }
  }

  // An older client setting a shared audience applies it to both fields.
  const legacyAudienceOverride = contactVisibility === undefined ? undefined : null;

  try {
    await prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: {
          name: name !== undefined ? name.trim() : undefined,
          image: image !== undefined ? image : undefined,
          coverImage: coverImage !== undefined ? coverImage : undefined,
          bio: bio !== undefined ? bio.trim() : undefined,
          phone: phone !== undefined ? phone.trim() : undefined,
        },
      });

      await tx.userProfile.upsert({
        where: { userId },
        create: {
          userId,
          username: cleanUsername ?? null,
          bio: bio !== undefined ? bio.trim() : (updatedUser.bio || ''),
          city: city !== undefined ? city.trim() : null,
          work: work !== undefined ? work.trim() : null,
          education: education !== undefined ? education.trim() : null,
          phone: phone !== undefined ? phone.trim() : (updatedUser.phone || null),
          gender: gender !== undefined ? gender.trim() : null,
          birthDate: parsedBirthDate !== undefined ? parsedBirthDate : null,
          hometown: hometown !== undefined ? hometown.trim() : (city !== undefined ? city.trim() : null),
          languages: languages !== undefined ? languages.trim() : null,
          expertise: expertise !== undefined ? expertise.trim() : null,
          hobbies: hobbies !== undefined ? hobbies.trim() : null,
          interests: interests !== undefined ? interests.trim() : null,
          website: website !== undefined ? website.trim() : null,
          socialLinks: socialLinks !== undefined ? socialLinks.trim() : null,
          contactVisibility: contactVisibility ?? 'PUBLIC',
          emailVisibility,
          phoneVisibility,
          birthdayVisibility: birthdayVisibility || 'FRIENDS',
        },
        update: {
          username: cleanUsername !== undefined ? cleanUsername : undefined,
          bio: bio !== undefined ? bio.trim() : undefined,
          city: city !== undefined ? city.trim() : undefined,
          work: work !== undefined ? work.trim() : undefined,
          education: education !== undefined ? education.trim() : undefined,
          phone: phone !== undefined ? phone.trim() : undefined,
          gender: gender !== undefined ? gender.trim() : undefined,
          birthDate: parsedBirthDate !== undefined ? parsedBirthDate : undefined,
          hometown: hometown !== undefined ? hometown.trim() : undefined,
          languages: languages !== undefined ? languages.trim() : undefined,
          expertise: expertise !== undefined ? expertise.trim() : undefined,
          hobbies: hobbies !== undefined ? hobbies.trim() : undefined,
          interests: interests !== undefined ? interests.trim() : undefined,
          website: website !== undefined ? website.trim() : undefined,
          socialLinks: socialLinks !== undefined ? socialLinks.trim() : undefined,
          contactVisibility,
          emailVisibility: emailVisibility ?? legacyAudienceOverride,
          phoneVisibility: phoneVisibility ?? legacyAudienceOverride,
          birthdayVisibility: birthdayVisibility !== undefined ? birthdayVisibility : undefined,
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && cleanUsername) {
      throw new ValidationError(`Username @${cleanUsername} is already taken. Please choose another.`);
    }
    throw error;
  }

  return await getUserProfile(userId, userId);
};

const getPreferences = async (userId: string) => {
  let preferences = await prisma.userPreference.findUnique({
    where: { userId },
  });

  if (!preferences) {
    preferences = await prisma.userPreference.create({
      data: {
        userId,
        theme: 'SYSTEM',
        locale: 'bn',
        timezone: 'Asia/Dhaka',
        defaultPostAudience: 'PUBLIC',
        friendRequestPolicy: 'EVERYONE',
        messagePolicy: 'EVERYONE',
        twoFactorEnabled: false,
        highQualityUploads: true,
        hdrVideo: false,
        autoplay: 'WIFI_ONLY',
        dataSaver: false,
        stepGalleryFullscreen: true,
        showNutritionOverlay: false,
      },
    });
  }

  return preferences;
};

const updatePreferences = async (userId: string, data: UpdatePreferencesInput) => {
  const {
    theme,
    locale,
    timezone,
    defaultPostAudience,
    friendRequestPolicy,
    messagePolicy,
    twoFactorEnabled,
    highQualityUploads,
    hdrVideo,
    autoplay,
    dataSaver,
    stepGalleryFullscreen,
    showNutritionOverlay,
  } = data;

  if (theme !== undefined && !['SYSTEM', 'LIGHT', 'DARK'].includes(theme)) {
    throw new ValidationError('Theme must be SYSTEM, LIGHT, or DARK.');
  }
  if (locale !== undefined && !['bn', 'en'].includes(locale)) {
    throw new ValidationError('Locale must be bn or en.');
  }
  if (defaultPostAudience !== undefined && !['PUBLIC', 'FRIENDS', 'ONLY_ME'].includes(defaultPostAudience)) {
    throw new ValidationError('Default post audience must be PUBLIC, FRIENDS, or ONLY_ME.');
  }
  if (friendRequestPolicy !== undefined && !['EVERYONE', 'FRIENDS_OF_FRIENDS'].includes(friendRequestPolicy)) {
    throw new ValidationError('Friend request policy must be EVERYONE or FRIENDS_OF_FRIENDS.');
  }
  if (messagePolicy !== undefined && !['EVERYONE', 'FRIENDS'].includes(messagePolicy)) {
    throw new ValidationError('Message policy must be EVERYONE or FRIENDS.');
  }
  if (autoplay !== undefined && !['ALWAYS', 'WIFI_ONLY', 'NEVER'].includes(autoplay)) {
    throw new ValidationError('Autoplay must be ALWAYS, WIFI_ONLY, or NEVER.');
  }

  return await prisma.userPreference.upsert({
    where: { userId },
    create: {
      userId,
      theme: theme || 'SYSTEM',
      locale: locale || 'bn',
      timezone: timezone || 'Asia/Dhaka',
      defaultPostAudience: defaultPostAudience || 'PUBLIC',
      friendRequestPolicy: friendRequestPolicy || 'EVERYONE',
      messagePolicy: messagePolicy || 'EVERYONE',
      twoFactorEnabled: twoFactorEnabled !== undefined ? twoFactorEnabled : false,
      highQualityUploads: highQualityUploads !== undefined ? highQualityUploads : true,
      hdrVideo: hdrVideo !== undefined ? hdrVideo : false,
      autoplay: autoplay || 'WIFI_ONLY',
      dataSaver: dataSaver !== undefined ? dataSaver : false,
      stepGalleryFullscreen: stepGalleryFullscreen !== undefined ? stepGalleryFullscreen : true,
      showNutritionOverlay: showNutritionOverlay !== undefined ? showNutritionOverlay : false,
    },
    update: {
      theme: theme !== undefined ? theme : undefined,
      locale: locale !== undefined ? locale : undefined,
      timezone: timezone !== undefined ? timezone : undefined,
      defaultPostAudience: defaultPostAudience !== undefined ? defaultPostAudience : undefined,
      friendRequestPolicy: friendRequestPolicy !== undefined ? friendRequestPolicy : undefined,
      messagePolicy: messagePolicy !== undefined ? messagePolicy : undefined,
      twoFactorEnabled: twoFactorEnabled !== undefined ? twoFactorEnabled : undefined,
      highQualityUploads: highQualityUploads !== undefined ? highQualityUploads : undefined,
      hdrVideo: hdrVideo !== undefined ? hdrVideo : undefined,
      autoplay: autoplay !== undefined ? autoplay : undefined,
      dataSaver: dataSaver !== undefined ? dataSaver : undefined,
      stepGalleryFullscreen: stepGalleryFullscreen !== undefined ? stepGalleryFullscreen : undefined,
      showNutritionOverlay: showNutritionOverlay !== undefined ? showNutritionOverlay : undefined,
    },
  });
};

export const UserService = {
  getUserProfile,
  toggleFollow,
  updateProfile,
  getPreferences,
  updatePreferences,
};

export default UserService;

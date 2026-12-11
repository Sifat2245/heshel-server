import prisma from '../../lib/prisma.js';
import { groupStaffWhere, lockGroupRow } from './group-visibility.js';

export async function setGroupPostFeatured(userId: string, groupId: string, postId: string, featured: boolean) {
  return prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findFirst({
      where: { id: groupId, status: { in: ['ACTIVE', 'PAUSED'] }, ...groupStaffWhere(userId) },
      select: { id: true },
    });
    if (!group) throw new Error('Only group admins and moderators can feature posts in this group.');
    const post = await tx.post.findFirst({
      where: { id: postId, groupId, status: 'PUBLISHED', deletedAt: null },
      select: { groupFeaturedAt: true },
    });
    if (!post) throw new Error('Choose a published post in this group.');
    if (Boolean(post.groupFeaturedAt) === featured) return post.groupFeaturedAt?.toISOString() ?? null;

    const groupFeaturedAt = featured ? new Date() : null;
    const updated = await tx.post.updateMany({
      where: { id: postId, groupId, status: 'PUBLISHED', deletedAt: null },
      data: { groupFeaturedAt },
    });
    if (!updated.count) throw new Error('This post is no longer available.');
    return groupFeaturedAt?.toISOString() ?? null;
  });
}

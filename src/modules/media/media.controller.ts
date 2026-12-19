import type { Request, Response } from 'express';
import { CatchAsync } from '../../shared/utils/catch-async.js';
import { sendResponse } from '../../shared/utils/send-response.js';
import prisma from '../../lib/prisma.js';
import { uploadToCloudinary } from '../../lib/cloudinary.js';

const uploadImage = CatchAsync(async (req: Request, res: Response) => {
  if (!req.file) {
    return sendResponse(res, {
      statusCode: 400,
      success: false,
      message: 'No image file uploaded.',
    });
  }

  const rawFolder = (req.body.folder as string) || 'hesheli';
  // Sanitize folder: alphanumeric and hyphens/underscores only, max 32 chars to prevent path traversal
  const folder = rawFolder.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'hesheli';
  const preference = req.body.postPhoto === 'true'
    ? await prisma.userPreference.findUnique({ where: { userId: req.user!.id }, select: { highQualityUploads: true } })
    : undefined;
  const url = await uploadToCloudinary(req.file.buffer, folder, undefined, {
    mimeType: req.file.mimetype.toLowerCase(),
    highQuality: preference === undefined ? undefined : preference?.highQualityUploads ?? true,
  });

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Image uploaded successfully!',
    data: { url },
  });
});

export const MediaController = {
  uploadImage,
};

export const UploadController = MediaController;
export default MediaController;


import type { Request, Response } from 'express';
import prisma from '../../lib/prisma.js';
import { purgeExpiredTrash } from './post-trash.service.js';

export async function runTrashCleanup(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (!secret || req.get('authorization') !== `Bearer ${secret}`) {
    res.sendStatus(401);
    return;
  }

  res.json(await purgeExpiredTrash(prisma));
}

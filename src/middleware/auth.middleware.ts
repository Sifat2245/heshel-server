import type { IncomingMessage } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { resolveAuthSession } from '../lib/auth-session.js';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  role: 'USER' | 'MODERATOR' | 'ADMIN';
  isBanned: boolean;
  bio?: string | null;
  coverImage?: string | null;
  phone?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      session?: any;
    }
  }
}

export const resolveUserFromHeaders = async (
  req: IncomingMessage & { session?: any },
  overrideToken?: string | null,
  forwardCookies?: (cookies: string[]) => void,
): Promise<AuthenticatedUser | null> => {
  const headers = fromNodeHeaders(req.headers);
  if (overrideToken) headers.set('authorization', `Bearer ${overrideToken}`);
  const result = await resolveAuthSession(headers, forwardCookies);
  if (!result) return null;
  req.session = result.session;
  return result.user;
};

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveUserFromHeaders(req, null, (cookies) => res.append('Set-Cookie', cookies));

    if (!user) {
      return res.status(401).json({
        statusCode: 401,
        success: false,
        message: 'Authentication required. Please log in.',
      });
    }

    req.user = user;
    next();
  } catch (error) {
    console.error('[requireAuth Error]:', error);
    return res.status(500).json({
      statusCode: 500,
      success: false,
      message: 'Failed to authenticate request.',
    });
  }
};

export const optionalAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await resolveUserFromHeaders(req, null, (cookies) => res.append('Set-Cookie', cookies));
    if (user) {
      req.user = user;
    }
    next();
  } catch {
    next();
  }
};

export const requireRole = (allowedRoles: ('USER' | 'MODERATOR' | 'ADMIN')[] = ['ADMIN']) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        statusCode: 401,
        success: false,
        message: 'Authentication required.',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        statusCode: 403,
        success: false,
        message: `Access denied. Requires one of: ${allowedRoles.join(', ')}.`,
      });
    }

    next();
  };
};

export default {
  resolveUserFromHeaders,
  requireAuth,
  optionalAuth,
  requireRole,
};

import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { db } from '../db/index.ts';
import { adminUsers } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      ok: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in.',
      },
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      ok: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication token is empty.',
      },
    });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const allowlistedEmails = (process.env['ADMIN_EMAILS'] ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const hasAdminClaim = decoded.admin === true;
    const isAllowlisted = Boolean(decoded.email && allowlistedEmails.includes(decoded.email.toLowerCase()));
    if (!hasAdminClaim && !isAllowlisted) {
      res.status(403).json({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'Administrator access is required.' },
      });
      return;
    }

    req.user = decoded;

    // Audit only authorized administrators; authentication never grants access by itself.
    if (decoded.uid && decoded.email) {
      await db
        .insert(adminUsers)
        .values({
          uid: decoded.uid,
          email: decoded.email,
          displayName: typeof decoded.name === 'string' ? decoded.name : null,
          lastLoginAt: new Date(),
        })
        .onConflictDoUpdate({
          target: adminUsers.uid,
          set: {
            email: decoded.email,
            displayName: typeof decoded.name === 'string' ? decoded.name : null,
            lastLoginAt: new Date(),
          },
        });
    }

    next();
  } catch (error) {
    console.error('Auth verification error:', error instanceof Error ? error.message : 'Unknown error');
    res.status(401).json({
      ok: false,
      error: {
        code: 'INVALID_TOKEN',
        message: 'Session is invalid or expired. Please sign in again.',
      },
    });
  }
};

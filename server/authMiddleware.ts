import crypto from 'crypto';
import { NextFunction, Request, RequestHandler, Response } from 'express';

export interface AuthTokenPayload {
  uid: string;
  email: string;
  name?: string;
  email_verified: boolean;
  isPlatformOwner?: boolean;
  schoolId?: string;
  memberId?: string;
  roleKey?: string;
  portalKind?: string;
  sid?: string;
  exp?: number;
}

export interface AuthenticatedRequest extends Request {
  firebaseUser?: AuthTokenPayload;
}

export function getConfiguredSuperAdminEmail(): string {
  return String(process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
}

export function isConfiguredSuperAdminEmail(email?: string): boolean {
  const expected = getConfiguredSuperAdminEmail();
  const actual = String(email || '').trim().toLowerCase();
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifySuperAdminEnvCredentials(email: string, password: string): boolean {
  const expectedEmail = getConfiguredSuperAdminEmail();
  const expectedPassword = String(process.env.SUPER_ADMIN_PASSWORD || '');
  if (!expectedEmail || !expectedPassword) return false;

  const emailBuf = Buffer.from(email.trim().toLowerCase(), 'utf8');
  const expectedEmailBuf = Buffer.from(expectedEmail, 'utf8');
  if (emailBuf.length !== expectedEmailBuf.length) return false;
  if (!crypto.timingSafeEqual(emailBuf, expectedEmailBuf)) return false;

  const passBuf = Buffer.from(password, 'utf8');
  const expectedPassBuf = Buffer.from(expectedPassword, 'utf8');
  if (passBuf.length !== expectedPassBuf.length) return false;
  return crypto.timingSafeEqual(passBuf, expectedPassBuf);
}

export function signAuthToken(payload: AuthTokenPayload, signingKey: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', signingKey).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string, signingKey: string): AuthTokenPayload | null {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    const [encoded, providedSig] = parts;
    const expectedSig = crypto.createHmac('sha256', signingKey).update(encoded).digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AuthTokenPayload;
    if (!decoded || !decoded.email) return null;
    if (typeof decoded.exp === 'number' && decoded.exp <= Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function createRequireAuthMiddleware(
  signingKey: string,
  activeSessions: Map<string, { revoked?: boolean; expiresAt?: string }>,
): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Please sign in first.' });
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized: Missing session token.' });
    }
    const payload = verifyAuthToken(token, signingKey);
    if (!payload) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session.' });
    }
    if (payload.sid) {
      const ses = activeSessions.get(payload.sid);
      if (ses && ses.revoked) {
        return res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
      }
    }
    req.firebaseUser = {
      ...payload,
      email: String(payload.email || '').trim().toLowerCase(),
      email_verified: true,
    };
    return next();
  };
}

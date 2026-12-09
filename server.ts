import './server/loadEnv.ts';
import crypto from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  AuthenticatedRequest,
  AuthTokenPayload,
  createRequireAuthMiddleware,
  getConfiguredSuperAdminEmail,
  isConfiguredSuperAdminEmail,
  signAuthToken,
  verifySuperAdminEnvCredentials,
} from './server/authMiddleware.ts';
import { CommitWriteOp, fsCommit, fsGetDoc, fsListCollection } from './server/firestoreRest.ts';
import { getPgHealthSnapshot, initPgStore } from './server/pgStore.ts';
import { getRedisHealthSnapshot, initRedisStore } from './server/redisStore.ts';
import { createSchoolRouter } from './server/schoolRoutes.ts';
import { enrichSingleSchoolWithRealisticData, seedPlatformDemoData } from './server/seedDemoData.ts';
import { createSubAccountAuthRouter } from './server/subAccountAuth.ts';
import { createSuperAdminRouter } from './server/superAdminRoutes.ts';
import { getSchoolSubscriptionState } from './src/lib/platformAnalytics.ts';
import {
  PlatformAnnouncement,
  PlatformNotification,
  PlatformPayment,
  PlatformSettings,
  PortalKind,
  PortalSession,
  SchoolEntityDoc,
  SchoolMember,
  SchoolRecord,
  SubscriptionHistoryEntry,
  SubscriptionPlan,
  SupportTicket,
} from './src/lib/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SESSION_SIGNING_KEY =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

interface PortalSessionRecord {
  sessionId: string;
  uid: string;
  email: string;
  schoolId: string;
  roleKey: string;
  portalKind: string;
  issuedAt: string;
  expiresAt: string;
  revoked: boolean;
  revokedAt?: string;
  userAgent: string;
  ip: string;
}

interface ServerErrorEntry {
  id: string;
  timestamp: string;
  path: string;
  message: string;
}

const activeSessions = new Map<string, PortalSessionRecord>();
const loginHistory: Array<{
  id: string;
  email: string;
  schoolId: string;
  portalKind: string;
  status: 'SUCCESS' | 'BLOCKED' | 'REVOKED';
  timestamp: string;
  ip: string;
}> = [];
const serverErrors: ServerErrorEntry[] = [];
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

const serverBootedAt = new Date().toISOString();
let workerLastTickAt = new Date().toISOString();
let workerCycleCount = 0;

const workerInterval = setInterval(() => {
  workerLastTickAt = new Date().toISOString();
  workerCycleCount += 1;
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
}, 30_000);
workerInterval.unref();

function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

function makeId(prefix = 'rec'): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function recordServerError(reqPath: string, message: string) {
  serverErrors.unshift({
    id: crypto.randomBytes(6).toString('hex'),
    timestamp: new Date().toISOString(),
    path: reqPath,
    message: message.slice(0, 240),
  });
  if (serverErrors.length > 50) serverErrors.length = 50;
}

function createRateLimiter(maxRequests: number, windowMs: number, scope: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${scope}:${ip}`;
    const now = Date.now();
    const current = rateBuckets.get(key);
    if (!current || current.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (current.count >= maxRequests) {
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSeconds: Math.ceil((current.resetAt - now) / 1000),
      });
    }
    current.count += 1;
    return next();
  };
}

const requireFirebaseAuth = createRequireAuthMiddleware(SESSION_SIGNING_KEY, activeSessions);

function isPlatformOwnerToken(decoded?: AuthTokenPayload): boolean {
  const email = normalizeEmail(decoded?.email);
  return Boolean(decoded?.email_verified && (decoded?.isPlatformOwner || isConfiguredSuperAdminEmail(email)));
}

function requirePlatformOwner(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!isPlatformOwnerToken(req.firebaseUser)) {
    return res.status(403).json({ error: 'Forbidden: Super Admin privileges required.' });
  }
  return next();
}

function hashScrypt(password: string, existingSalt?: string): { salt: string; hash: string; algorithm: 'scrypt' } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived, algorithm: 'scrypt' };
}

function verifyPasswordHash(
  password: string,
  salt: string,
  expectedHash: string,
  algorithm?: string,
): { valid: boolean; needsUpgrade: boolean } {
  if (!password || !salt || !expectedHash) {
    return { valid: false, needsUpgrade: false };
  }
  if (algorithm === 'scrypt' || expectedHash.length === 128) {
    const derived = crypto.scryptSync(password, salt, 64);
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    if (derived.length !== expectedBuf.length) {
      return { valid: false, needsUpgrade: false };
    }
    return { valid: crypto.timingSafeEqual(derived, expectedBuf), needsUpgrade: false };
  }
  const legacyDigest = crypto.createHash('sha256').update(`${salt}::${password}`).digest();
  const expectedLegacyBuf = Buffer.from(expectedHash, 'hex');
  if (legacyDigest.length !== expectedLegacyBuf.length) {
    return { valid: false, needsUpgrade: false };
  }
  const valid = crypto.timingSafeEqual(legacyDigest, expectedLegacyBuf);
  return { valid, needsUpgrade: valid };
}

function generateStrongTempPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%!&*';
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[crypto.randomInt(0, pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function signSessionToken(payload: Record<string, any>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str: string): Buffer {
  const cleaned = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpAtCounter(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

function verifyTotpToken(secretBase32: string, token: string): boolean {
  const cleaned = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) return false;
  const currentCounter = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -1; delta <= 1; delta++) {
    const expected = generateTotpAtCounter(secretBase32, currentCounter + delta);
    if (crypto.timingSafeEqual(Buffer.from(cleaned), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

function buildPortalSessionFromMember(params: {
  uid: string;
  email: string;
  portalKind: PortalKind;
  school: SchoolRecord;
  memberDoc: SchoolEntityDoc<SchoolMember>;
  mustChangePassword: boolean;
  isPlatformOwner: boolean;
  sessionId: string;
  accessToken: string;
}): PortalSession {
  const member = params.memberDoc.payload;
  const deptIds =
    Array.isArray(member.departmentIds) && member.departmentIds.length
      ? member.departmentIds
      : member.departmentId
        ? [member.departmentId]
        : [];
  const deptNames =
    Array.isArray(member.departmentNames) && member.departmentNames.length
      ? member.departmentNames
      : member.departmentName
        ? [member.departmentName]
        : [];

  return {
    portal: params.portalKind,
    authUid: params.uid,
    authEmail: params.email,
    memberEmail: params.email,
    memberId: params.memberDoc.id,
    name: member.name,
    roleKey: member.roleKey,
    roleName: member.roleName || member.roleKey.replace(/_/g, ' '),
    schoolId: params.school.id,
    schoolName: params.school.name,
    schoolCode: params.school.code,
    departmentId: deptIds[0] || member.departmentId || null,
    departmentName: deptNames[0] || member.departmentName || null,
    departmentIds: deptIds,
    departmentNames: deptNames,
    assignedClassIds: Array.isArray(member.assignedClassIds) ? member.assignedClassIds : [],
    assignedClassNames: Array.isArray(member.assignedClassNames) ? member.assignedClassNames : [],
    canCreateSubordinates: Boolean(member.canCreateSubordinates),
    permissions: member.permissions || [],
    permissionMatrix: member.permissionMatrix || {},
    linkedStudentIds: member.linkedStudentIds || [],
    isPlatformOwner: params.isPlatformOwner,
    isImpersonatedSubAccount: false,
    mustChangePassword: params.mustChangePassword,
    sessionId: params.sessionId,
    accessToken: params.accessToken,
  };
}

async function startServer() {
  await initPgStore();
  await initRedisStore();

  const existingSchools = await fsListCollection<SchoolRecord>('', 'schools').catch(() => []);
  if (existingSchools.length === 0) {
    try {
      const ownerEmail = getConfiguredSuperAdminEmail() || 'mohnish.imgglobal@gmail.com';
      const demoPassword = process.env.DEMO_SCHOOL_PASSWORD?.trim() || 'DemoSchool@2026';
      const summary = await seedPlatformDemoData({
        idToken: '',
        uid: 'super_admin_root',
        ownerEmail,
        actorName: 'Platform Super Admin',
        demoPassword,
        hashScrypt: (pw) => hashScrypt(pw),
        includeTail: true,
        enrichExistingSchools: true,
      });
      console.log(
        `[seedDemoData] Initialized ${summary.schoolsCreated} schools, ${summary.studentsCreated} students, ${summary.staffCreated} staff (${summary.totalDocumentsWritten} docs).`,
      );
    } catch (seedErr: any) {
      console.warn('[seedDemoData] Auto-seed skipped:', seedErr?.message || seedErr);
    }
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '8mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  const superAdminEmail = getConfiguredSuperAdminEmail();
  const platformOwnerEmails = superAdminEmail ? [superAdminEmail] : [];

  const {
    router: superAdminRouter,
    requireSuperAdminUnlocked,
    issueVaultTokenForOwner,
    isVaultManuallyLocked,
  } = createSuperAdminRouter({
    requireFirebaseAuth,
    requirePlatformOwner,
    hashScrypt,
    verifyPasswordHash,
    generateStrongTempPassword,
    verifyTotpToken,
    sessionSigningKey: SESSION_SIGNING_KEY,
    activeSessions,
    createRateLimiter,
    recordServerError,
    platformOwnerEmails,
  });

  // ============================================================================
  // 1. POSTGRESQL + ENV-BASED AUTHENTICATION ROUTES
  // ============================================================================
  app.post('/api/auth/login', createRateLimiter(30, 60_000, 'auth-login'), async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.').max(254),
        password: z.string().min(1, 'Password is required.').max(128),
        portalKind: z.enum(['super', 'school', 'staff']).optional(),
        schoolId: z.string().trim().optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid login details.' });
      }

      const email = normalizeEmail(parsed.data.email);
      const { password, portalKind, schoolId } = parsed.data;
      const ip = req.ip || req.socket.remoteAddress || 'unknown';

      // Case A: Super Admin sign-in verified strictly against .env credentials -> opens Super Admin portal directly
      if (isConfiguredSuperAdminEmail(email)) {
        if (!verifySuperAdminEnvCredentials(email, password)) {
          loginHistory.unshift({
            id: crypto.randomBytes(6).toString('hex'),
            email,
            schoolId: 'platform',
            portalKind: 'super',
            status: 'BLOCKED',
            timestamp: new Date().toISOString(),
            ip,
          });
          if (loginHistory.length > 100) loginHistory.length = 100;
          return res.status(401).json({ error: 'Invalid Super Admin email or password.' });
        }

        const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
        const issuedAt = new Date();
        const expiresAt = new Date(issuedAt.getTime() + 12 * 60 * 60 * 1000);
        const uid = 'super_admin_root';

        activeSessions.set(sessionId, {
          sessionId,
          uid,
          email,
          schoolId: 'platform',
          roleKey: 'super_admin',
          portalKind: 'super',
          issuedAt: issuedAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
          revoked: false,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 140),
          ip,
        });
        loginHistory.unshift({
          id: crypto.randomBytes(6).toString('hex'),
          email,
          schoolId: 'platform',
          portalKind: 'super',
          status: 'SUCCESS',
          timestamp: issuedAt.toISOString(),
          ip,
        });
        if (loginHistory.length > 100) loginHistory.length = 100;

        const token = signAuthToken(
          {
            uid,
            email,
            name: 'Platform Super Admin',
            email_verified: true,
            isPlatformOwner: true,
            roleKey: 'super_admin',
            portalKind: 'super',
            sid: sessionId,
            exp: expiresAt.getTime(),
          },
          SESSION_SIGNING_KEY,
        );

        const vault = await issueVaultTokenForOwner('', uid, email).catch(() => null);
        const allSchools = await fsListCollection<SchoolRecord>('', 'schools').catch(() => []);
        return res.json({
          token,
          vaultToken: vault?.superAdminToken || null,
          vaultExpiresAt: vault?.expiresAt || null,
          portalKind: 'super',
          user: {
            uid,
            email,
            displayName: 'Platform Super Admin',
            emailVerified: true,
            isPlatformOwner: true,
          },
          schools: allSchools,
          session: null,
          school: null,
        });
      }

      if (portalKind === 'super' && !isConfiguredSuperAdminEmail(email)) {
        const configured = getConfiguredSuperAdminEmail();
        return res.status(401).json({
          error: configured
            ? 'This email does not match the configured SUPER_ADMIN_EMAIL in Secrets / .env.'
            : 'Super Admin credentials are not configured. Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in Secrets or .env.',
        });
      }

      // Case B: School Admin or Staff / Teacher account stored in Postgres schools/*/credentials
      const allSchools = await fsListCollection<SchoolRecord>('', 'schools');
      const candidates = schoolId
        ? allSchools.filter((s) => s.id === schoolId)
        : allSchools;

      let matchedSchool: SchoolRecord | null = null;
      let matchedCred: SchoolEntityDoc<any> | null = null;
      let wrongPasswordHit = false;
      let inactiveHit = false;

      for (const school of candidates) {
        const creds = await fsListCollection<SchoolEntityDoc<any>>('', `schools/${school.id}/credentials`).catch(() => []);
        const cred = creds.find((c) => normalizeEmail(c.payload?.email || c.userEmail) === email);
        if (!cred) continue;
        if (cred.payload?.active === false || cred.status === 'INACTIVE') {
          inactiveHit = true;
          continue;
        }
        const verified = verifyPasswordHash(
          password,
          String(cred.payload?.salt || ''),
          String(cred.payload?.hash || ''),
          cred.payload?.algorithm,
        );
        if (!verified.valid) {
          wrongPasswordHit = true;
          continue;
        }
        matchedSchool = school;
        matchedCred = cred;
        break;
      }

      if (!matchedSchool || !matchedCred) {
        loginHistory.unshift({
          id: crypto.randomBytes(6).toString('hex'),
          email,
          schoolId: '',
          portalKind: portalKind || 'school',
          status: 'BLOCKED',
          timestamp: new Date().toISOString(),
          ip,
        });
        if (loginHistory.length > 100) loginHistory.length = 100;
        if (wrongPasswordHit) {
          return res.status(401).json({ error: 'Incorrect password. Please try again or contact your School Admin.' });
        }
        if (inactiveHit) {
          return res.status(401).json({ error: 'This account has been deactivated.' });
        }
        return res.status(401).json({ error: 'No account found with that email and password.' });
      }

      if (matchedSchool.status !== 'ACTIVE') {
        return res.status(401).json({
          error: `School "${matchedSchool.name}" is currently ${String(matchedSchool.status).toLowerCase()}. Contact Super Admin.`,
        });
      }

      const memberId = String(matchedCred.payload?.memberId || '');
      const members = await fsListCollection<SchoolEntityDoc<SchoolMember>>('', `schools/${matchedSchool.id}/members`);
      const memberDoc =
        members.find((m) => (memberId ? m.id === memberId : normalizeEmail(m.userEmail || m.payload?.userEmail) === email)) ||
        null;

      if (!memberDoc || !memberDoc.payload || memberDoc.payload.active === false || memberDoc.status === 'INACTIVE') {
        return res.status(401).json({ error: 'Member profile is missing or deactivated by your School Admin.' });
      }

      const member = memberDoc.payload;
      const roleKey = String(member.roleKey || '').toLowerCase();
      if (roleKey === 'parent') {
        return res.status(403).json({ error: 'Parent portal access is disabled.' });
      }

      const isSchoolAdminRole = roleKey === 'school_admin' || roleKey === 'principal' || (member.permissions || []).includes('*');
      const effectivePortalKind: PortalKind = isSchoolAdminRole
        ? portalKind === 'staff'
          ? 'staff'
          : 'school'
        : 'staff';

      const subState = getSchoolSubscriptionState(matchedSchool);
      if (effectivePortalKind !== 'school' && (subState.isExpired || subState.isSuspended)) {
        return res.status(401).json({
          error: `Subscription or trial for ${matchedSchool.name} has expired. Ask your School Admin to renew.`,
        });
      }

      const nowIso = new Date().toISOString();
      await fsCommit('', [
        {
          docPath: `schools/${matchedSchool.id}/members/${memberDoc.id}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: {
            payload: {
              ...member,
              lastLoginAt: nowIso,
            },
          },
        },
      ]).catch(() => undefined);

      const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + 12 * 60 * 60 * 1000);
      const uid = memberDoc.id;

      activeSessions.set(sessionId, {
        sessionId,
        uid,
        email,
        schoolId: matchedSchool.id,
        roleKey: member.roleKey,
        portalKind: effectivePortalKind,
        issuedAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        revoked: false,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 140),
        ip,
      });
      loginHistory.unshift({
        id: crypto.randomBytes(6).toString('hex'),
        email,
        schoolId: matchedSchool.id,
        portalKind: effectivePortalKind,
        status: 'SUCCESS',
        timestamp: issuedAt.toISOString(),
        ip,
      });
      if (loginHistory.length > 100) loginHistory.length = 100;

      const token = signAuthToken(
        {
          uid,
          email,
          name: member.name,
          email_verified: true,
          isPlatformOwner: false,
          schoolId: matchedSchool.id,
          memberId: memberDoc.id,
          roleKey: member.roleKey,
          portalKind: effectivePortalKind,
          sid: sessionId,
          exp: expiresAt.getTime(),
        },
        SESSION_SIGNING_KEY,
      );

      const portalAccessToken = signSessionToken({
        sid: sessionId,
        email,
        schoolId: matchedSchool.id,
        roleKey: member.roleKey,
        exp: expiresAt.getTime(),
      });

      const session = buildPortalSessionFromMember({
        uid,
        email,
        portalKind: effectivePortalKind,
        school: matchedSchool,
        memberDoc,
        mustChangePassword: Boolean(matchedCred.payload?.mustChangePassword || member.mustChangePassword),
        isPlatformOwner: false,
        sessionId,
        accessToken: portalAccessToken,
      });

      return res.json({
        token,
        portalKind: effectivePortalKind,
        user: {
          uid,
          email,
          displayName: member.name,
          emailVerified: true,
          isPlatformOwner: false,
        },
        session,
        school: matchedSchool,
        schools: [matchedSchool],
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Login failed');
      return res.status(500).json({ error: err?.message || 'Unable to sign in.' });
    }
  });

  app.get('/api/auth/me', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const email = normalizeEmail(user.email);
      const isOwner = isPlatformOwnerToken(user);
      if (isOwner) {
        const vault = !isVaultManuallyLocked(user.uid)
          ? await issueVaultTokenForOwner('', user.uid, email).catch(() => null)
          : null;
        const allSchools = await fsListCollection<SchoolRecord>('', 'schools').catch(() => []);
        return res.json({
          user: {
            uid: user.uid,
            email,
            displayName: user.name || 'Platform Super Admin',
            emailVerified: true,
            isPlatformOwner: true,
          },
          vaultToken: vault?.superAdminToken || null,
          vaultExpiresAt: vault?.expiresAt || null,
          portalKind: 'super',
          schools: allSchools,
          session: null,
          school: null,
        });
      }

      if (!user.schoolId || !user.memberId) {
        return res.status(401).json({ error: 'Invalid user session.' });
      }
      const [school, memberDoc] = await Promise.all([
        fsGetDoc<SchoolRecord>('', `schools/${user.schoolId}`),
        fsGetDoc<SchoolEntityDoc<SchoolMember>>('', `schools/${user.schoolId}/members/${user.memberId}`),
      ]);
      if (!school || !memberDoc || !memberDoc.payload) {
        return res.status(401).json({ error: 'Account or school no longer exists.' });
      }
      const portalKind: PortalKind = user.portalKind === 'school' ? 'school' : 'staff';
      const portalAccessToken = signSessionToken({
        sid: user.sid || '',
        email,
        schoolId: school.id,
        roleKey: memberDoc.payload.roleKey,
        exp: user.exp || Date.now() + 8 * 60 * 60 * 1000,
      });
      const session = buildPortalSessionFromMember({
        uid: user.uid,
        email,
        portalKind,
        school,
        memberDoc,
        mustChangePassword: Boolean(memberDoc.payload.mustChangePassword),
        isPlatformOwner: false,
        sessionId: user.sid || '',
        accessToken: portalAccessToken,
      });

      return res.json({
        user: {
          uid: user.uid,
          email,
          displayName: memberDoc.payload.name,
          emailVerified: true,
          isPlatformOwner: false,
        },
        portalKind,
        session,
        school,
        schools: [school],
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Unable to verify session.' });
    }
  });

  app.post('/api/auth/logout', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const sid = req.firebaseUser?.sid;
    if (sid) {
      const rec = activeSessions.get(sid);
      if (rec) {
        rec.revoked = true;
        rec.revokedAt = new Date().toISOString();
      }
    }
    return res.json({ loggedOut: true });
  });

  // Self Password Reset for School Admin & Staff / Teachers
  app.post(
    '/api/auth/change-my-password',
    createRateLimiter(20, 60_000, 'change-my-pass'),
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        if (isPlatformOwnerToken(user)) {
          return res.status(400).json({
            error: 'Super Admin password is managed via .env (SUPER_ADMIN_PASSWORD).',
          });
        }

        const schema = z.object({
          currentPassword: z.string().min(1, 'Current password is required.').max(128),
          newPassword: z.string().min(6, 'New password must be at least 6 characters.').max(128),
          schoolId: z.string().optional(),
        });
        const input = schema.parse(req.body || {});
        const schoolId = String(user.schoolId || input.schoolId || '').trim();
        const email = normalizeEmail(user.email);

        if (!schoolId) {
          return res.status(400).json({ error: 'School context missing.' });
        }

        const [creds, members] = await Promise.all([
          fsListCollection<SchoolEntityDoc<any>>('', `schools/${schoolId}/credentials`),
          fsListCollection<SchoolEntityDoc<SchoolMember>>('', `schools/${schoolId}/members`),
        ]);

        const cred = creds.find((c) => normalizeEmail(c.payload?.email || c.userEmail) === email);
        if (!cred) {
          return res.status(404).json({ error: 'Account credentials record not found.' });
        }

        const verified = verifyPasswordHash(
          input.currentPassword,
          String(cred.payload?.salt || ''),
          String(cred.payload?.hash || ''),
          cred.payload?.algorithm,
        );
        if (!verified.valid) {
          return res.status(401).json({ error: 'Current password is incorrect.' });
        }

        const memberDoc = members.find(
          (m) =>
            m.id === cred.payload?.memberId ||
            normalizeEmail(m.userEmail || m.payload?.userEmail) === email,
        );
        const { salt, hash, algorithm } = hashScrypt(input.newPassword);
        const nowIso = new Date().toISOString();

        const ops: CommitWriteOp[] = [
          {
            docPath: `schools/${schoolId}/credentials/${cred.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(cred.payload || {}),
                salt,
                hash,
                algorithm,
                mustChangePassword: false,
                passwordChangedAt: nowIso,
              },
            },
          },
        ];

        if (memberDoc) {
          ops.push({
            docPath: `schools/${schoolId}/members/${memberDoc.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(memberDoc.payload || {}),
                mustChangePassword: false,
              },
            },
          });
        }

        await fsCommit('', ops);
        return res.json({ success: true, mustChangePassword: false });
      } catch (err: any) {
        const status = err instanceof z.ZodError ? 400 : 500;
        return res.status(status).json({ error: err?.message || 'Unable to change password.' });
      }
    },
  );

  // ============================================================================
  // 2. SCHOOL PORTAL PLATFORM CONTEXT, PROFILE, TICKETS, PAYMENTS & NOTIFS
  // ============================================================================
  app.get('/api/platform/context', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const isOwner = isPlatformOwnerToken(user);
      const requestedSchoolId = typeof req.query?.schoolId === 'string' ? req.query.schoolId.trim() : '';
      const schoolId = isOwner ? requestedSchoolId || user.schoolId || '' : user.schoolId || '';

      const [plans, settingsDoc, notifications, announcements, tickets, payments, subHistory, allSchools] =
        await Promise.all([
          fsListCollection<SubscriptionPlan>('', 'subscription_plans').catch(() => []),
          fsGetDoc<PlatformSettings>('', 'platform_settings/global').catch(() => null),
          fsListCollection<PlatformNotification>('', 'notifications').catch(() => []),
          fsListCollection<PlatformAnnouncement>('', 'platform_announcements').catch(() => []),
          fsListCollection<SupportTicket>('', 'support_tickets').catch(() => []),
          fsListCollection<PlatformPayment>('', 'payments').catch(() => []),
          fsListCollection<SubscriptionHistoryEntry>('', 'subscription_history').catch(() => []),
          fsListCollection<SchoolRecord>('', 'schools').catch(() => []),
        ]);

      const scopedSchools = isOwner ? allSchools : allSchools.filter((s) => s.id === schoolId);
      const userEmail = normalizeEmail(user.email);
      const scopedNotifications = isOwner
        ? notifications
        : notifications.filter(
            (n) =>
              !n.schoolId ||
              n.schoolId === schoolId ||
              (Array.isArray(n.accessEmails) && n.accessEmails.includes(userEmail)),
          );
      const scopedAnnouncements = isOwner
        ? announcements
        : announcements.filter(
            (a) =>
              a.isActive &&
              (a.targetScope === 'ALL_SCHOOLS' ||
                (a.targetScope === 'SPECIFIC_SCHOOL' && a.targetSchoolId === schoolId) ||
                a.targetScope === 'ACTIVE_ONLY' ||
                a.targetScope === 'TRIAL_ONLY'),
          );
      const scopedTickets = isOwner ? tickets : tickets.filter((t) => t.schoolId === schoolId);
      const scopedPayments = isOwner ? payments : payments.filter((p) => p.schoolId === schoolId);
      const scopedHistory = isOwner ? subHistory : subHistory.filter((h) => h.schoolId === schoolId);

      return res.json({
        plans,
        settings: settingsDoc,
        notifications: scopedNotifications,
        announcements: scopedAnnouncements,
        tickets: scopedTickets,
        payments: scopedPayments,
        subscriptionHistory: scopedHistory,
        schools: scopedSchools,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Unable to load platform context.' });
    }
  });

  app.patch('/api/school/:schoolId/profile', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const user = req.firebaseUser!;
      const isOwner = isPlatformOwnerToken(user);
      if (!isOwner && (user.schoolId !== schoolId || !['school_admin', 'principal'].includes(String(user.roleKey || '').toLowerCase()))) {
        return res.status(403).json({ error: 'Only School Admin can update school profile.' });
      }
      const existing = await fsGetDoc<SchoolRecord>('', `schools/${schoolId}`);
      if (!existing) return res.status(404).json({ error: 'School not found.' });

      const allowedKeys = [
        'name', 'email', 'phone', 'address', 'city', 'state', 'postalCode',
        'principalName', 'website', 'establishedYear', 'type',
      ];
      const patch: Record<string, any> = {};
      for (const k of allowedKeys) {
        if (req.body?.[k] !== undefined) patch[k] = req.body[k];
      }
      await fsCommit('', [
        {
          docPath: `schools/${schoolId}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: patch,
        },
      ]);
      const updated = await fsGetDoc<SchoolRecord>('', `schools/${schoolId}`);
      return res.json({ school: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Unable to update school profile.' });
    }
  });

  app.post('/api/school/:schoolId/support-tickets', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const user = req.firebaseUser!;
      const isOwner = isPlatformOwnerToken(user);
      if (!isOwner && user.schoolId !== schoolId) {
        return res.status(403).json({ error: 'Forbidden for this school.' });
      }
      const school = await fsGetDoc<SchoolRecord>('', `schools/${schoolId}`);
      if (!school) return res.status(404).json({ error: 'School not found.' });

      const schema = z.object({
        subject: z.string().min(2).max(200),
        description: z.string().min(2).max(2000),
        priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
        category: z.string().max(80).default('General'),
        requesterName: z.string().max(120).optional(),
        requesterEmail: z.string().email().optional(),
      });
      const input = schema.parse(req.body || {});
      const id = makeId('tkt');
      const notifId = makeId('ntf');
      const ticketData: SupportTicket = {
        id,
        schoolId,
        schoolName: school.name,
        subject: input.subject.trim(),
        description: input.description.trim(),
        category: input.category,
        priority: input.priority,
        status: 'OPEN',
        requesterEmail: normalizeEmail(input.requesterEmail || user.email),
        requesterName: input.requesterName || user.name || user.email,
        accessEmails: Array.from(new Set([...platformOwnerEmails, ...(school.accessEmails || []), normalizeEmail(user.email)].filter(Boolean))),
        createdByUid: user.uid,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await fsCommit('', [
        {
          docPath: `support_tickets/${id}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: ticketData as any,
        },
        {
          docPath: `notifications/${notifId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt'],
          data: {
            id: notifId,
            schoolId,
            schoolName: school.name,
            title: `New Support Ticket: ${input.subject.trim()}`,
            body: `[${input.priority}] ${input.description.trim().slice(0, 240)}`,
            category: 'SUPPORT_TICKET',
            readAt: null,
            accessEmails: ticketData.accessEmails,
            createdByUid: user.uid,
          },
        },
      ]);
      return res.status(201).json({ ticket: ticketData });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Unable to submit support ticket.' });
    }
  });

  app.post('/api/school/:schoolId/payments', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const user = req.firebaseUser!;
      const isOwner = isPlatformOwnerToken(user);
      if (!isOwner && user.schoolId !== schoolId) {
        return res.status(403).json({ error: 'Forbidden for this school.' });
      }
      const school = await fsGetDoc<SchoolRecord>('', `schools/${schoolId}`);
      if (!school) return res.status(404).json({ error: 'School not found.' });

      const schema = z.object({
        planName: z.string().min(1).max(80),
        billingCycle: z.enum(['Monthly', 'Quarterly', 'Yearly']),
        amount: z.number().positive(),
        utr: z.string().min(4).max(120),
        paymentMode: z.string().min(2).max(60),
        screenshotName: z.string().max(180).optional(),
        remarks: z.string().max(500).optional(),
        submittedByName: z.string().max(120).optional(),
        submittedByEmail: z.string().optional(),
      });
      const input = schema.parse(req.body || {});
      const id = makeId('pay');
      const notifId = makeId('ntf');
      const suffix = Date.now().toString().slice(-6);
      const invoiceNumber = `INV-${suffix}`;
      const receiptNumber = `SA-${suffix}`;
      const accessEmails = Array.from(
        new Set([...platformOwnerEmails, ...(school.accessEmails || []), normalizeEmail(user.email)].filter(Boolean)),
      );
      const paymentDoc: Record<string, any> = {
        id,
        schoolId,
        schoolName: school.name,
        planName: input.planName,
        billingCycle: input.billingCycle,
        amount: input.amount,
        utr: input.utr.trim(),
        paymentMode: input.paymentMode,
        screenshotName: input.screenshotName || '',
        remarks: input.remarks || '',
        status: 'PENDING',
        receiptNumber,
        invoiceNumber,
        accessEmails,
        createdByUid: user.uid,
        submittedByUid: user.uid,
        submittedByName: input.submittedByName || user.name || user.email,
        submittedByEmail: normalizeEmail(input.submittedByEmail || user.email),
        submittedAt: new Date().toISOString(),
      };
      await fsCommit('', [
        {
          docPath: `payments/${id}`,
          mode: 'create',
          serverTimestampFields: ['submittedAt', 'createdAt', 'updatedAt'],
          data: paymentDoc,
        },
        {
          docPath: `notifications/${notifId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt'],
          data: {
            id: notifId,
            schoolId,
            schoolName: school.name,
            title: 'Payment Verification Pending',
            body: `${school.name} submitted ₹${input.amount.toLocaleString('en-IN')} (${input.utr.trim()}) for ${input.planName}.`,
            category: 'PAYMENT',
            readAt: null,
            accessEmails,
            createdByUid: user.uid,
          },
        },
      ]);
      return res.status(201).json({ payment: paymentDoc });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Unable to submit payment.' });
    }
  });

  app.post('/api/platform/notifications', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const isOwner = isPlatformOwnerToken(user);
      const reqSchoolId = typeof req.body?.schoolId === 'string' ? req.body.schoolId.trim() : undefined;
      const effectiveSchoolId = isOwner ? reqSchoolId : user.schoolId || reqSchoolId;
      const id = makeId('ntf');
      const accessEmails = Array.from(
        new Set([
          ...platformOwnerEmails,
          ...(Array.isArray(req.body?.accessEmails) ? req.body.accessEmails.map((e: any) => normalizeEmail(String(e))) : []),
          req.body?.userEmail ? normalizeEmail(req.body.userEmail) : '',
          normalizeEmail(user.email),
        ].filter(Boolean)),
      ).slice(0, 95);
      await fsCommit('', [
        {
          docPath: `notifications/${id}`,
          mode: 'create',
          serverTimestampFields: ['createdAt'],
          data: {
            id,
            ...(effectiveSchoolId ? { schoolId: effectiveSchoolId } : {}),
            ...(req.body?.schoolName ? { schoolName: String(req.body.schoolName) } : {}),
            ...(req.body?.userEmail ? { userEmail: normalizeEmail(req.body.userEmail) } : {}),
            title: String(req.body?.title || 'Notification').slice(0, 180),
            body: String(req.body?.body || '').slice(0, 2000),
            category: String(req.body?.category || 'GENERAL'),
            readAt: null,
            accessEmails,
            createdByUid: user.uid,
          },
        },
      ]);
      return res.status(201).json({ id });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Unable to create notification.' });
    }
  });

  app.post('/api/platform/notifications/:id/read', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const user = req.firebaseUser!;
      const existing = await fsGetDoc<PlatformNotification>('', `notifications/${id}`);
      if (!existing) return res.status(404).json({ error: 'Notification not found.' });
      if (!isPlatformOwnerToken(user) && existing.schoolId && existing.schoolId !== user.schoolId) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
      await fsCommit('', [
        {
          docPath: `notifications/${id}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: { readAt: new Date().toISOString() },
        },
      ]);
      return res.json({ read: true });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Unable to update notification.' });
    }
  });

  app.post('/api/platform/audit-logs', requireFirebaseAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const id = makeId('aud');
      const schoolId = isPlatformOwnerToken(user) ? req.body?.schoolId || undefined : user.schoolId;
      await fsCommit('', [
        {
          docPath: `platform_audit_logs/${id}`,
          mode: 'create',
          serverTimestampFields: ['createdAt'],
          data: {
            id,
            action: String(req.body?.action || 'EVENT').slice(0, 80),
            actorUid: user.uid,
            actorEmail: normalizeEmail(user.email),
            actorName: String(req.body?.actorName || user.name || user.email),
            targetType: String(req.body?.targetType || 'system'),
            targetId: String(req.body?.targetId || ''),
            schoolId,
            details: req.body?.details && typeof req.body.details === 'object' ? req.body.details : {},
          },
        },
      ]);
      return res.status(201).json({ id });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Unable to record audit log.' });
    }
  });

  // ============================================================================
  // 3. MOUNT DOMAIN ROUTERS
  // ============================================================================
  app.use('/api/super-admin', superAdminRouter);

  const schoolRouter = createSchoolRouter({
    requireFirebaseAuth,
    hashScrypt,
    sessionSigningKey: SESSION_SIGNING_KEY,
    activeSessions,
    platformOwnerEmails,
    recordServerError,
  });
  app.use('/api/school', schoolRouter);

  const subAccountAuthRouter = createSubAccountAuthRouter({
    requireFirebaseAuth,
    isPlatformOwnerToken,
    hashScrypt,
    verifyPasswordHash,
    signSessionToken,
    activeSessions,
    loginHistory,
    createRateLimiter,
    recordServerError,
  });
  app.use('/api/security', subAccountAuthRouter);

  // ============================================================================
  // 4. HEALTH, DIAGNOSTICS & SECURITY UTILITY ROUTES
  // ============================================================================
  app.get('/api/health', async (_req, res) => {
    const mem = process.memoryUsage();
    const pg = await getPgHealthSnapshot();
    const redis = await getRedisHealthSnapshot();
    res.json({
      status: 'healthy',
      api: 'operational',
      database: {
        provider: pg.provider,
        host: pg.host,
        port: pg.port,
        databaseId: pg.database,
        connected: pg.connected,
        fallbackActive: pg.fallbackActive,
        configured: pg.configured,
        documentsCount: pg.documentCount,
      },
      redis: {
        provider: redis.provider,
        host: redis.host,
        port: redis.port,
        connected: redis.connected,
        fallbackActive: redis.fallbackActive,
        configured: redis.configured,
        keysCount: redis.keysCount,
      },
      worker: {
        status: 'running',
        lastTickAt: workerLastTickAt,
        cyclesCompleted: workerCycleCount,
      },
      uptimeSeconds: Math.round(process.uptime()),
      bootedAt: serverBootedAt,
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/system/diagnostics', requireFirebaseAuth, requirePlatformOwner, requireSuperAdminUnlocked, async (_req, res) => {
    const mem = process.memoryUsage();
    const pg = await getPgHealthSnapshot();
    res.json({
      status: 'healthy',
      bootedAt: serverBootedAt,
      uptimeSeconds: Math.round(process.uptime()),
      apiHealth: { status: 'OK', latencyMs: 1 },
      databaseHealth: {
        status: pg.connected ? 'CONNECTED' : 'STANDBY_LOCAL',
        projectId: pg.provider,
        databaseId: `${pg.host}:${pg.port}/${pg.database}`,
      },
      workerHealth: {
        status: 'ACTIVE',
        lastTickAt: workerLastTickAt,
        cyclesCompleted: workerCycleCount,
      },
      security: {
        passwordHashing: 'scrypt (N=16384, r=8, p=1)',
        rateLimiting: 'active',
        activeSessionsCount: Array.from(activeSessions.values()).filter((s) => !s.revoked).length,
        activeRateBuckets: rateBuckets.size,
      },
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      },
      recentErrors: serverErrors.slice(0, 20),
      loginHistory: loginHistory.slice(0, 25),
      activeSessions: Array.from(activeSessions.values()).slice(0, 30),
    });
  });

  app.post(
    '/api/security/generate-temp-password',
    createRateLimiter(40, 60_000, 'gen-pass'),
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const tempPassword = generateStrongTempPassword(12);
      const hashed = hashScrypt(tempPassword);
      return res.json({
        tempPassword,
        salt: hashed.salt,
        hash: hashed.hash,
        algorithm: hashed.algorithm,
        generatedBy: req.firebaseUser?.email,
      });
    },
  );

  app.post(
    '/api/security/hash-password',
    createRateLimiter(40, 60_000, 'hash-pass'),
    requireFirebaseAuth,
    (req, res) => {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (password.length < 6 || password.length > 128) {
        return res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      }
      const { salt, hash, algorithm } = hashScrypt(password);
      return res.json({ salt, hash, algorithm });
    },
  );

  app.post(
    '/api/security/verify-password',
    createRateLimiter(20, 60_000, 'verify-pass'),
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const salt = typeof req.body?.salt === 'string' ? req.body.salt : '';
      const expectedHash = typeof req.body?.hash === 'string' ? req.body.hash : '';
      const algorithm = typeof req.body?.algorithm === 'string' ? req.body.algorithm : undefined;
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const schoolId = typeof req.body?.schoolId === 'string' ? req.body.schoolId : '';
      const roleKey = typeof req.body?.roleKey === 'string' ? req.body.roleKey : '';
      const portalKind = typeof req.body?.portalKind === 'string' ? req.body.portalKind : '';

      if (!password || !salt || !expectedHash) {
        return res.status(400).json({ error: 'Missing password verification parameters.' });
      }

      const result = verifyPasswordHash(password, salt, expectedHash, algorithm);
      const ip = req.ip || req.socket.remoteAddress || 'unknown';

      if (!result.valid) {
        loginHistory.unshift({
          id: crypto.randomBytes(6).toString('hex'),
          email: email || req.firebaseUser?.email || 'unknown',
          schoolId,
          portalKind,
          status: 'BLOCKED',
          timestamp: new Date().toISOString(),
          ip,
        });
        if (loginHistory.length > 100) loginHistory.length = 100;
        return res.status(401).json({ valid: false, error: 'Incorrect password.' });
      }

      const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
      const issuedAt = new Date();
      const expiresAt = new Date(issuedAt.getTime() + 8 * 60 * 60 * 1000);
      const record: PortalSessionRecord = {
        sessionId,
        uid: req.firebaseUser?.uid || '',
        email: email || req.firebaseUser?.email || '',
        schoolId,
        roleKey,
        portalKind,
        issuedAt: issuedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        revoked: false,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 140),
        ip,
      };
      activeSessions.set(sessionId, record);
      loginHistory.unshift({
        id: crypto.randomBytes(6).toString('hex'),
        email: record.email,
        schoolId,
        portalKind,
        status: 'SUCCESS',
        timestamp: issuedAt.toISOString(),
        ip,
      });
      if (loginHistory.length > 100) loginHistory.length = 100;

      const accessToken = signSessionToken({
        sid: sessionId,
        email: record.email,
        schoolId,
        roleKey,
        exp: expiresAt.getTime(),
      });

      const upgradeHash = result.needsUpgrade ? hashScrypt(password) : null;

      return res.json({
        valid: true,
        needsUpgrade: result.needsUpgrade,
        upgradedCredential: upgradeHash,
        sessionId,
        accessToken,
        expiresAt: expiresAt.toISOString(),
      });
    },
  );

  app.get('/api/security/sessions', requireFirebaseAuth, requirePlatformOwner, requireSuperAdminUnlocked, (_req, res) => {
    res.json({
      sessions: Array.from(activeSessions.values()),
      loginHistory: loginHistory.slice(0, 50),
    });
  });

  app.post('/api/security/sessions/revoke', requireFirebaseAuth, requirePlatformOwner, requireSuperAdminUnlocked, (req, res) => {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const schoolId = typeof req.body?.schoolId === 'string' ? req.body.schoolId : '';
    let revokedCount = 0;

    for (const ses of activeSessions.values()) {
      if ((sessionId && ses.sessionId === sessionId) || (email && ses.email === email) || (schoolId && ses.schoolId === schoolId)) {
        ses.revoked = true;
        ses.revokedAt = new Date().toISOString();
        revokedCount += 1;
      }
    }

    return res.json({ revokedCount });
  });

  app.post('/api/security/sessions/register', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    const email = String(req.body?.email || req.firebaseUser?.email || '').trim().toLowerCase();
    const schoolId = typeof req.body?.schoolId === 'string' ? req.body.schoolId : 'platform';
    const roleKey = typeof req.body?.roleKey === 'string' ? req.body.roleKey : 'user';
    const portalKind = typeof req.body?.portalKind === 'string' ? req.body.portalKind : 'launcher';
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 8 * 60 * 60 * 1000);
    const record: PortalSessionRecord = {
      sessionId,
      uid: req.firebaseUser?.uid || '',
      email,
      schoolId,
      roleKey,
      portalKind,
      issuedAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      revoked: false,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 140),
      ip,
    };
    activeSessions.set(sessionId, record);
    loginHistory.unshift({
      id: crypto.randomBytes(6).toString('hex'),
      email,
      schoolId,
      portalKind,
      status: 'SUCCESS',
      timestamp: issuedAt.toISOString(),
      ip,
    });
    if (loginHistory.length > 100) loginHistory.length = 100;
    const accessToken = signSessionToken({ sid: sessionId, email, schoolId, roleKey, exp: expiresAt.getTime() });
    return res.json({ sessionId, accessToken, expiresAt: expiresAt.toISOString() });
  });

  app.post('/api/security/sessions/check', requireFirebaseAuth, (req, res) => {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    if (!sessionId) return res.json({ active: true });
    const record = activeSessions.get(sessionId);
    if (!record) return res.json({ active: true });
    return res.json({ active: !record.revoked && new Date(record.expiresAt).getTime() > Date.now(), revokedAt: record.revokedAt });
  });

  app.post('/api/security/totp/setup', requireFirebaseAuth, requirePlatformOwner, requireSuperAdminUnlocked, (req: AuthenticatedRequest, res) => {
    const secret = base32Encode(crypto.randomBytes(20));
    const issuer = encodeURIComponent('EduStream ERP');
    const account = encodeURIComponent(req.firebaseUser?.email || 'super-admin');
    const otpauthUrl = `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    return res.json({ secret, otpauthUrl });
  });

  app.post('/api/security/totp/verify', requireFirebaseAuth, requirePlatformOwner, requireSuperAdminUnlocked, (req, res) => {
    const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!secret || !code) {
      return res.status(400).json({ valid: false, error: 'Secret and 6-digit code are required.' });
    }
    const valid = verifyTotpToken(secret, code);
    return res.status(valid ? 200 : 400).json({ valid });
  });

  app.post(
    '/api/school-admin/populate-school-data',
    createRateLimiter(15, 5 * 60_000, 'school-populate'),
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const schoolId = typeof req.body?.schoolId === 'string' ? req.body.schoolId.trim() : '';
        if (!/^[a-zA-Z0-9_-]{3,80}$/.test(schoolId)) {
          return res.status(400).json({ error: 'Valid schoolId is required.' });
        }
        const rawPw = typeof req.body?.demoPassword === 'string' ? req.body.demoPassword.trim() : '';
        if (rawPw && (rawPw.length < 10 || rawPw.length > 64)) {
          return res.status(400).json({ error: 'Password must be between 10 and 64 characters.' });
        }
        const resolvedPassword = rawPw || generateStrongTempPassword(12);
        const user = req.firebaseUser!;
        const callerEmail = normalizeEmail(user.email);

        const school = await fsGetDoc<Record<string, any>>('', `schools/${schoolId}`);
        if (!school) {
          return res.status(404).json({ error: 'School not found.' });
        }

        const isOwner = isPlatformOwnerToken(user);
        const isPrimaryAdmin = normalizeEmail(school.primaryAdminEmail) === callerEmail;
        let isAuthorizedMember = false;
        if (!isOwner && !isPrimaryAdmin) {
          const members = await fsListCollection<Record<string, any>>('', `schools/${schoolId}/members`).catch(() => []);
          isAuthorizedMember = members.some((m) => {
            const mEmail = normalizeEmail(m.userEmail || m.payload?.email);
            const roleKey = String(m.payload?.roleKey || '').trim().toLowerCase();
            const status = String(m.status || 'ACTIVE').toUpperCase();
            return mEmail === callerEmail && status === 'ACTIVE' && ['school_admin', 'principal'].includes(roleKey);
          });
        }

        if (!isOwner && !isPrimaryAdmin && !isAuthorizedMember) {
          return res.status(403).json({ error: 'Forbidden: Only School Admin, Principal, or Super Admin can populate school data.' });
        }

        const result = await enrichSingleSchoolWithRealisticData({
          idToken: '',
          uid: user.uid,
          actorEmail: callerEmail,
          actorName: user.name || callerEmail || 'School Admin',
          schoolId,
          demoPassword: resolvedPassword,
          hashScrypt: (pw) => hashScrypt(pw),
        });

        return res.status(201).json({
          ...result,
          demoPassword: resolvedPassword,
        });
      } catch (err: any) {
        recordServerError(req.path, err?.message || 'Populate school data failed');
        return res.status(500).json({ error: err?.message || 'Unable to populate school data.' });
      }
    },
  );

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const msg = err?.message || 'Internal server error.';
    recordServerError(req.path, msg);
    if (req.path.startsWith('/api/')) {
      const status = Number(err?.status || err?.statusCode) || 500;
      return res.status(status >= 400 && status < 600 ? status : 500).json({ error: msg });
    }
    return next(err);
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`EduStream ERP server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

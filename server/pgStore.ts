import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

export interface CommitWriteOp {
  docPath: string;
  data?: Record<string, unknown>;
  mode: 'create' | 'upsert' | 'update' | 'delete';
  serverTimestampFields?: string[];
}

export interface PgHealthSnapshot {
  provider: string;
  configured: boolean;
  connected: boolean;
  fallbackActive: boolean;
  host: string;
  port: number;
  database: string;
  documentCount: number;
}

const FALLBACK_FILE = '/tmp/edustream-dev-data.json';

let pool: Pool | null = null;
let fallbackActive = false;
let schemaInitialized = false;
const memoryDocs = new Map<string, Record<string, any>>();

function normalizeDocPath(docPath: string): string {
  return String(docPath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
}

function normalizeCollectionPath(collectionPath: string): string {
  return String(collectionPath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
}

function splitDocPath(docPath: string): { collectionPath: string; docId: string; schoolId: string | null } {
  const clean = normalizeDocPath(docPath);
  const parts = clean.split('/').filter(Boolean);
  const docId = parts[parts.length - 1] || '';
  const collectionPath = parts.slice(0, -1).join('/');
  const schoolId = parts[0] === 'schools' && parts[1] ? parts[1] : null;
  return { collectionPath, docId, schoolId };
}

function loadFallbackDisk(): void {
  try {
    if (!fs.existsSync(FALLBACK_FILE)) return;
    const raw = fs.readFileSync(FALLBACK_FILE, 'utf8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      memoryDocs.clear();
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v === 'object') {
          memoryDocs.set(k, v as Record<string, any>);
        }
      }
    }
  } catch (err) {
    console.warn('[pgStore] Failed to load fallback snapshot:', err);
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persistFallbackDiskNow(): void {
  try {
    const obj: Record<string, Record<string, any>> = {};
    for (const [k, v] of memoryDocs.entries()) {
      obj[k] = v;
    }
    const dir = path.dirname(FALLBACK_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(FALLBACK_FILE, JSON.stringify(obj), 'utf8');
  } catch (err) {
    console.warn('[pgStore] Failed to persist fallback snapshot:', err);
  }
}

function persistFallbackDisk(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistFallbackDiskNow();
  }, 200);
  persistTimer.unref();
}

process.once('beforeExit', () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    persistFallbackDiskNow();
  }
});

function isConnectionFailure(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === '57P03' ||
    msg.includes('connect econnrefused') ||
    msg.includes('getaddrinfo enotfound') ||
    msg.includes('timeout expired')
  );
}

function createPgPool(): Pool {
  const connStr = process.env.DATABASE_URL?.trim();
  const host = process.env.PGHOST?.trim() || '127.0.0.1';
  const port = Number(process.env.PGPORT || 5433);
  const database = process.env.PGDATABASE?.trim() || 'edustream_erp';
  const user = process.env.PGUSER?.trim() || 'edustream';
  const password = process.env.PGPASSWORD ?? 'edustream_pg_pass';

  if (connStr) {
    return new Pool({
      connectionString: connStr,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 2_500,
    });
  }
  return new Pool({
    host,
    port,
    database,
    user,
    password,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 2_500,
  });
}

async function seedDefaultPlatformRecords(): Promise<void> {
  const existingGlobal = await pgGetDoc('platform_settings/global');
  const ops: CommitWriteOp[] = [];
  if (!existingGlobal) {
    ops.push({
      docPath: 'platform_settings/global',
      mode: 'upsert',
      serverTimestampFields: ['updatedAt'],
      data: {
        id: 'global',
        platformName: 'EduStream ERP',
        supportEmail: 'support@edustream.local',
        supportPhone: '+91 98000 00000',
        upiId: 'edustream@upi',
        qrCodeLabel: 'EduStream Institutional Billing',
        defaultTrialDays: 14,
        allowSchoolRegistration: true,
        updatedBy: 'system',
      },
    });
  }

  const plans = await pgListCollection('subscription_plans');
  if (plans.length === 0) {
    const defaultPlans = [
      {
        id: 'plan_standard',
        name: 'Starter Campus',
        code: 'STANDARD',
        priceMonthly: 2999,
        priceYearly: 29990,
        maxStudents: 999999,
        maxTeachers: 999999,
        billingCycles: ['Monthly', 'Quarterly', 'Yearly'],
        badge: 'Core',
        features: [
          'Students, Admissions, Classes & Attendance',
          'Fees Collection, PDF Receipts & Expenses',
          'Teachers, Staff & Payroll Basics',
        ],
        includedModules: [
          'students',
          'admissions',
          'classes',
          'attendance',
          'exams',
          'timetable',
          'academics',
          'fees',
          'expenses',
          'finance',
          'teachers',
          'staff',
          'hr',
          'payroll',
          'office',
          'settings',
        ],
        isActive: true,
        isPopular: false,
      },
      {
        id: 'plan_pro',
        name: 'Pro Institution',
        code: 'PRO',
        priceMonthly: 5999,
        priceYearly: 59990,
        maxStudents: 999999,
        maxTeachers: 999999,
        billingCycles: ['Monthly', 'Quarterly', 'Yearly'],
        badge: 'Most Popular',
        features: [
          'Everything in Starter + Transport, Hostel & Mess',
          'Department Budgets, Fund Requests & Approvals',
          'Employee Attendance, Shifts & Salary Slips',
        ],
        includedModules: [
          'students',
          'admissions',
          'classes',
          'attendance',
          'exams',
          'timetable',
          'academics',
          'fees',
          'expenses',
          'finance',
          'budgets',
          'fund_requests',
          'approvals',
          'teachers',
          'staff',
          'hr',
          'payroll',
          'employee_attendance',
          'salary_structures',
          'payslips',
          'transport',
          'drivers',
          'hostel',
          'mess',
          'inventory',
          'purchase',
          'maintenance',
          'documents',
          'tasks',
          'reports',
          'office',
          'settings',
        ],
        isActive: true,
        isPopular: true,
      },
      {
        id: 'plan_enterprise',
        name: 'Enterprise Campus',
        code: 'ENTERPRISE',
        priceMonthly: 9999,
        priceYearly: 99990,
        maxStudents: 999999,
        maxTeachers: 999999,
        billingCycles: ['Monthly', 'Quarterly', 'Yearly'],
        badge: 'Full Suite',
        features: [
          'All Modules Enabled + Custom Fields',
          'Executive Audit Trails & Priority SLA Support',
          'Unlimited Multi-Session & TC Lifecycle Automation',
        ],
        includedModules: [
          'students',
          'admissions',
          'classes',
          'attendance',
          'exams',
          'timetable',
          'academics',
          'fees',
          'expenses',
          'finance',
          'budgets',
          'fund_requests',
          'approvals',
          'ledger',
          'teachers',
          'staff',
          'hr',
          'payroll',
          'employee_attendance',
          'salary_structures',
          'payslips',
          'transport',
          'drivers',
          'hostel',
          'mess',
          'inventory',
          'purchase',
          'maintenance',
          'documents',
          'tasks',
          'reports',
          'audit',
          'custom_fields',
          'office',
          'settings',
        ],
        isActive: true,
        isPopular: false,
      },
    ];
    for (const p of defaultPlans) {
      ops.push({
        docPath: `subscription_plans/${p.id}`,
        mode: 'upsert',
        serverTimestampFields: ['updatedAt'],
        data: p,
      });
    }
  }

  if (ops.length > 0) {
    await pgCommit(ops);
  }
}

export async function initPgStore(): Promise<void> {
  if (schemaInitialized) return;
  try {
    pool = createPgPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS erp_documents (
        doc_path TEXT PRIMARY KEY,
        collection_path TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        school_id TEXT,
        user_email TEXT,
        status TEXT,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_erp_documents_collection ON erp_documents (collection_path);
      CREATE INDEX IF NOT EXISTS idx_erp_documents_school ON erp_documents (school_id);
      CREATE INDEX IF NOT EXISTS idx_erp_documents_access_emails ON erp_documents USING GIN ((data -> 'accessEmails'));

      CREATE TABLE IF NOT EXISTS employee_attendance (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL,
        staff_id TEXT NOT NULL,
        attendance_date TEXT NOT NULL,
        status TEXT NOT NULL,
        in_time TEXT DEFAULT '',
        out_time TEXT DEFAULT '',
        is_late BOOLEAN NOT NULL DEFAULT FALSE,
        late_minutes INTEGER NOT NULL DEFAULT 0,
        working_hours NUMERIC(6,2) NOT NULL DEFAULT 0,
        remarks TEXT DEFAULT '',
        created_by TEXT,
        updated_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (school_id, staff_id, attendance_date)
      );
      CREATE INDEX IF NOT EXISTS idx_emp_att_school_date ON employee_attendance (school_id, attendance_date);
      CREATE INDEX IF NOT EXISTS idx_emp_att_school_staff ON employee_attendance (school_id, staff_id);

      CREATE TABLE IF NOT EXISTS attendance_day_workflows (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL,
        attendance_date TEXT NOT NULL,
        workflow_state TEXT NOT NULL DEFAULT 'DRAFT',
        version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT,
        submitted_by TEXT,
        submitted_at TIMESTAMPTZ,
        approved_by TEXT,
        approved_at TIMESTAMPTZ,
        locked_by TEXT,
        locked_at TIMESTAMPTZ,
        returned_by TEXT,
        returned_at TIMESTAMPTZ,
        correction_reason TEXT,
        unlocked_by TEXT,
        unlocked_at TIMESTAMPTZ,
        unlock_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (school_id, attendance_date)
      );
      CREATE INDEX IF NOT EXISTS idx_att_wf_school_state ON attendance_day_workflows (school_id, workflow_state);

      CREATE TABLE IF NOT EXISTS attendance_audit_logs (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_role TEXT NOT NULL,
        action TEXT NOT NULL,
        attendance_date TEXT,
        employee_id TEXT,
        previous_value JSONB,
        new_value JSONB,
        action_reason TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_att_audit_school_date ON attendance_audit_logs (school_id, attendance_date);

      CREATE TABLE IF NOT EXISTS attendance_snapshots (
        id TEXT PRIMARY KEY,
        school_id TEXT NOT NULL,
        attendance_date TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        workflow_state TEXT NOT NULL,
        reason TEXT DEFAULT '',
        captured_by TEXT,
        records JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_att_snap_school_date ON attendance_snapshots (school_id, attendance_date);
    `);
    fallbackActive = false;
    schemaInitialized = true;
    console.log(
      `[pgStore] Connected to PostgreSQL (${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || 5433}/${process.env.PGDATABASE || 'edustream_erp'}).`,
    );
  } catch (err: any) {
    if (isConnectionFailure(err)) {
      console.warn(
        `[pgStore] PostgreSQL not reachable (${err?.code || err?.message}). Using local JSON standby store at ${FALLBACK_FILE}. Run via Docker Compose to connect PostgreSQL.`,
      );
      if (pool) {
        await pool.end().catch(() => undefined);
        pool = null;
      }
      fallbackActive = true;
      loadFallbackDisk();
      schemaInitialized = true;
    } else {
      throw err;
    }
  }
  await seedDefaultPlatformRecords();
}

export async function getPgHealthSnapshot(): Promise<PgHealthSnapshot> {
  const host = process.env.PGHOST?.trim() || '127.0.0.1';
  const port = Number(process.env.PGPORT || 5433);
  const database = process.env.PGDATABASE?.trim() || 'edustream_erp';
  if (!schemaInitialized) {
    await initPgStore().catch(() => undefined);
  }
  if (!fallbackActive && pool) {
    try {
      const countRes = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM erp_documents');
      return {
        provider: 'PostgreSQL',
        configured: true,
        connected: true,
        fallbackActive: false,
        host,
        port,
        database,
        documentCount: Number(countRes.rows[0]?.cnt || 0),
      };
    } catch {
      return {
        provider: 'PostgreSQL',
        configured: true,
        connected: false,
        fallbackActive: false,
        host,
        port,
        database,
        documentCount: 0,
      };
    }
  }
  return {
    provider: 'PostgreSQL (Standby Local Store)',
    configured: Boolean(process.env.PGHOST || process.env.DATABASE_URL),
    connected: false,
    fallbackActive: true,
    host,
    port,
    database,
    documentCount: memoryDocs.size,
  };
}

function hydrateDocRow<T = Record<string, any>>(docId: string, data: Record<string, any>): T {
  const copy = { ...(data || {}) };
  if (!copy.id && docId) copy.id = docId;
  return copy as T;
}

export async function pgGetDoc<T = Record<string, any>>(docPath: string): Promise<T | null> {
  if (!schemaInitialized) await initPgStore();
  const clean = normalizeDocPath(docPath);
  if (!clean) return null;

  if (!fallbackActive && pool) {
    const res = await pool.query<{ doc_id: string; data: Record<string, any> }>(
      'SELECT doc_id, data FROM erp_documents WHERE doc_path = $1 LIMIT 1',
      [clean],
    );
    if (!res.rows.length) return null;
    return hydrateDocRow<T>(res.rows[0].doc_id, res.rows[0].data);
  }

  const doc = memoryDocs.get(clean);
  if (!doc) return null;
  const { docId } = splitDocPath(clean);
  return hydrateDocRow<T>(docId, doc);
}

export async function pgListCollection<T = Record<string, any>>(collectionPath: string): Promise<T[]> {
  if (!schemaInitialized) await initPgStore();
  const cleanCol = normalizeCollectionPath(collectionPath);
  if (!cleanCol) return [];

  if (!fallbackActive && pool) {
    const res = await pool.query<{ doc_id: string; data: Record<string, any> }>(
      'SELECT doc_id, data FROM erp_documents WHERE collection_path = $1 ORDER BY created_at DESC',
      [cleanCol],
    );
    return res.rows.map((row) => hydrateDocRow<T>(row.doc_id, row.data));
  }

  const out: T[] = [];
  for (const [docPath, data] of memoryDocs.entries()) {
    const meta = splitDocPath(docPath);
    if (meta.collectionPath === cleanCol) {
      out.push(hydrateDocRow<T>(meta.docId, data));
    }
  }
  return out;
}

export async function pgQueryArrayContains<T = Record<string, any>>(
  collectionPath: string,
  fieldPath: string,
  value: string,
): Promise<T[]> {
  if (!schemaInitialized) await initPgStore();
  const cleanCol = normalizeCollectionPath(collectionPath);
  if (!cleanCol) return [];

  if (!fallbackActive && pool) {
    // Allowlist field path characters strictly to avoid SQL injection on JSONB key lookup
    const safeField = /^[a-zA-Z0-9_]+$/.test(fieldPath) ? fieldPath : 'accessEmails';
    const res = await pool.query<{ doc_id: string; data: Record<string, any> }>(
      `SELECT doc_id, data FROM erp_documents WHERE collection_path = $1 AND (data -> '${safeField}') @> $2::jsonb`,
      [cleanCol, JSON.stringify([value])],
    );
    return res.rows.map((row) => hydrateDocRow<T>(row.doc_id, row.data));
  }

  const out: T[] = [];
  for (const [docPath, data] of memoryDocs.entries()) {
    const meta = splitDocPath(docPath);
    if (meta.collectionPath !== cleanCol) continue;
    const arr = data?.[fieldPath];
    if (Array.isArray(arr) && arr.includes(value)) {
      out.push(hydrateDocRow<T>(meta.docId, data));
    }
  }
  return out;
}

function buildCleanPayload(op: CommitWriteOp, nowIso: string): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(op.data || {})) {
    if (v !== undefined) clean[k] = v;
  }
  for (const tsField of op.serverTimestampFields || []) {
    clean[tsField] = nowIso;
  }
  return clean;
}

export async function pgCommit(ops: CommitWriteOp[]): Promise<void> {
  if (!ops.length) return;
  if (!schemaInitialized) await initPgStore();
  const nowIso = new Date().toISOString();

  if (!fallbackActive && pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const op of ops) {
        const cleanPath = normalizeDocPath(op.docPath);
        if (!cleanPath) continue;
        const { collectionPath, docId, schoolId } = splitDocPath(cleanPath);

        if (collectionPath.endsWith('/attendance_audit_logs') && (op.mode === 'delete' || op.mode === 'update')) {
          const err: any = new Error('Audit logs are immutable and cannot be edited or deleted.');
          err.statusCode = 403;
          throw err;
        }

        if (op.mode === 'delete') {
          await client.query('DELETE FROM erp_documents WHERE doc_path = $1', [cleanPath]);
          if (collectionPath.endsWith('/staff_attendance') && schoolId) {
            await client.query('DELETE FROM employee_attendance WHERE id = $1 AND school_id = $2', [docId, schoolId]);
          }
          continue;
        }

        const patch = buildCleanPayload(op, nowIso);
        if (!patch.id && docId && op.mode !== 'update') {
          patch.id = docId;
        }

        let effectiveDoc: Record<string, any> = patch;
        if (op.mode === 'create') {
          const existing = await client.query('SELECT 1 FROM erp_documents WHERE doc_path = $1', [cleanPath]);
          if (existing.rows.length > 0) {
            const err: any = new Error(`Document already exists at ${cleanPath}`);
            err.statusCode = 409;
            throw err;
          }
          const userEmail = typeof patch.userEmail === 'string' ? patch.userEmail : null;
          const status = typeof patch.status === 'string' ? patch.status : null;
          await client.query(
            `INSERT INTO erp_documents (doc_path, collection_path, doc_id, school_id, user_email, status, data, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW(), NOW())`,
            [cleanPath, collectionPath, docId, schoolId, userEmail, status, JSON.stringify(patch)],
          );
        } else if (op.mode === 'update') {
          const existingRes = await client.query<{ data: Record<string, any> }>(
            'SELECT data FROM erp_documents WHERE doc_path = $1',
            [cleanPath],
          );
          if (!existingRes.rows.length) {
            const err: any = new Error(`Document not found at ${cleanPath}`);
            err.statusCode = 404;
            throw err;
          }
          const merged = { ...(existingRes.rows[0].data || {}), ...patch };
          effectiveDoc = merged;
          const userEmail = typeof merged.userEmail === 'string' ? merged.userEmail : null;
          const status = typeof merged.status === 'string' ? merged.status : null;
          await client.query(
            `UPDATE erp_documents SET data = $2::jsonb, user_email = $3, status = $4, updated_at = NOW() WHERE doc_path = $1`,
            [cleanPath, JSON.stringify(merged), userEmail, status],
          );
        } else {
          // upsert
          const existingRes = await client.query<{ data: Record<string, any> }>(
            'SELECT data FROM erp_documents WHERE doc_path = $1',
            [cleanPath],
          );
          const merged = existingRes.rows.length
            ? { ...(existingRes.rows[0].data || {}), ...patch }
            : patch;
          if (!merged.id && docId) merged.id = docId;
          effectiveDoc = merged;
          const userEmail = typeof merged.userEmail === 'string' ? merged.userEmail : null;
          const status = typeof merged.status === 'string' ? merged.status : null;
          await client.query(
            `INSERT INTO erp_documents (doc_path, collection_path, doc_id, school_id, user_email, status, data, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW(), NOW())
             ON CONFLICT (doc_path)
             DO UPDATE SET data = EXCLUDED.data, user_email = EXCLUDED.user_email, status = EXCLUDED.status, updated_at = NOW()`,
            [cleanPath, collectionPath, docId, schoolId, userEmail, status, JSON.stringify(merged)],
          );
        }

        // Sync normalized attendance tables inside the same PostgreSQL transaction
        if (schoolId && collectionPath.endsWith('/staff_attendance')) {
          const recType = String(effectiveDoc.recordType || '');
          const p = effectiveDoc.payload || {};
          if (recType === 'staff_attendance' && p.staffId && p.date) {
            await client.query(
              `INSERT INTO employee_attendance (id, school_id, staff_id, attendance_date, status, in_time, out_time, is_late, late_minutes, working_hours, remarks, created_by, updated_by, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
               ON CONFLICT (school_id, staff_id, attendance_date)
               DO UPDATE SET status = EXCLUDED.status, in_time = EXCLUDED.in_time, out_time = EXCLUDED.out_time, is_late = EXCLUDED.is_late, late_minutes = EXCLUDED.late_minutes, working_hours = EXCLUDED.working_hours, remarks = EXCLUDED.remarks, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
              [
                docId,
                schoolId,
                String(p.staffId),
                String(p.date),
                String(p.status || 'present'),
                String(p.inTime || ''),
                String(p.outTime || ''),
                Boolean(p.isLate),
                Math.round(Number(p.lateMinutes || 0)),
                Number(p.workingHours || 0),
                String(p.remarks || ''),
                String(p.createdBy || p.markedBy || ''),
                String(p.updatedBy || p.markedBy || ''),
              ],
            );
          } else if (recType === 'attendance_day_workflow' && p.date) {
            await client.query(
              `INSERT INTO attendance_day_workflows (id, school_id, attendance_date, workflow_state, version, created_by, submitted_by, submitted_at, approved_by, approved_at, locked_by, locked_at, returned_by, returned_at, correction_reason, unlocked_by, unlocked_at, unlock_reason, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW())
               ON CONFLICT (school_id, attendance_date)
               DO UPDATE SET workflow_state = EXCLUDED.workflow_state, version = EXCLUDED.version, submitted_by = EXCLUDED.submitted_by, submitted_at = EXCLUDED.submitted_at, approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at, locked_by = EXCLUDED.locked_by, locked_at = EXCLUDED.locked_at, returned_by = EXCLUDED.returned_by, returned_at = EXCLUDED.returned_at, correction_reason = EXCLUDED.correction_reason, unlocked_by = EXCLUDED.unlocked_by, unlocked_at = EXCLUDED.unlocked_at, unlock_reason = EXCLUDED.unlock_reason, updated_at = NOW()`,
              [
                docId,
                schoolId,
                String(p.date),
                String(p.workflowState || 'DRAFT'),
                Math.max(1, Number(p.version || 1)),
                p.createdBy || null,
                p.submittedBy || null,
                p.submittedAt || null,
                p.approvedBy || null,
                p.approvedAt || null,
                p.lockedBy || p.finalizedBy || null,
                p.lockedAt || p.finalizedAt || null,
                p.returnedBy || null,
                p.returnedAt || null,
                p.correctionReason || null,
                p.unlockedBy || p.reopenedBy || null,
                p.unlockedAt || p.reopenedAt || null,
                p.unlockReason || p.reopenReason || null,
              ],
            );
          } else if (recType === 'attendance_snapshot' && p.date) {
            await client.query(
              `INSERT INTO attendance_snapshots (id, school_id, attendance_date, version, workflow_state, reason, captured_by, records, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
               ON CONFLICT (id) DO NOTHING`,
              [
                docId,
                schoolId,
                String(p.date),
                Math.max(1, Number(p.version || 1)),
                String(p.workflowState || ''),
                String(p.reason || ''),
                String(p.capturedBy || ''),
                JSON.stringify(Array.isArray(p.records) ? p.records : []),
              ],
            );
          }
        } else if (schoolId && collectionPath.endsWith('/attendance_audit_logs') && op.mode === 'create') {
          const p = effectiveDoc.payload || {};
          await client.query(
            `INSERT INTO attendance_audit_logs (id, school_id, user_id, user_role, action, attendance_date, employee_id, previous_value, new_value, action_reason, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, NOW())
             ON CONFLICT (id) DO NOTHING`,
            [
              docId,
              schoolId,
              String(p.userId || effectiveDoc.createdByUid || ''),
              String(p.userRole || 'staff'),
              String(p.action || 'ATTENDANCE_ACTION'),
              p.date ? String(p.date) : null,
              p.employeeId ? String(p.employeeId) : null,
              p.previousValue !== undefined ? JSON.stringify(p.previousValue) : null,
              p.newValue !== undefined ? JSON.stringify(p.newValue) : null,
              String(p.reason || ''),
            ],
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return;
  }

  // Fallback atomic in-memory + disk transaction
  const snapshot = new Map(memoryDocs);
  try {
    for (const op of ops) {
      const cleanPath = normalizeDocPath(op.docPath);
      if (!cleanPath) continue;
      const { collectionPath, docId } = splitDocPath(cleanPath);

      if (collectionPath.endsWith('/attendance_audit_logs') && (op.mode === 'delete' || op.mode === 'update')) {
        const err: any = new Error('Audit logs are immutable and cannot be edited or deleted.');
        err.statusCode = 403;
        throw err;
      }

      if (op.mode === 'delete') {
        memoryDocs.delete(cleanPath);
        continue;
      }

      const patch = buildCleanPayload(op, nowIso);
      const existing = memoryDocs.get(cleanPath);

      if (op.mode === 'create') {
        if (existing) {
          const err: any = new Error(`Document already exists at ${cleanPath}`);
          err.statusCode = 409;
          throw err;
        }
        if (!patch.id && docId) patch.id = docId;
        memoryDocs.set(cleanPath, patch);
      } else if (op.mode === 'update') {
        if (!existing) {
          const err: any = new Error(`Document not found at ${cleanPath}`);
          err.statusCode = 404;
          throw err;
        }
        memoryDocs.set(cleanPath, { ...existing, ...patch });
      } else {
        const merged = existing ? { ...existing, ...patch } : patch;
        if (!merged.id && docId) merged.id = docId;
        memoryDocs.set(cleanPath, merged);
      }
    }
    persistFallbackDisk();
  } catch (err) {
    memoryDocs.clear();
    for (const [k, v] of snapshot.entries()) memoryDocs.set(k, v);
    throw err;
  }
}

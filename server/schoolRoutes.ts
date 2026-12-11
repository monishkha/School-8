import crypto from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AuthTokenPayload, isConfiguredSuperAdminEmail } from './authMiddleware.ts';
import { CommitWriteOp, fsCommit, fsGetDoc, fsListCollection } from './firestoreRest.ts';
import {
  getAvailableDepartments,
  getAvailablePermissions,
  getAvailableRoles,
  getBearerTokenFromReq,
  getSchoolEnabledModules,
  validateStaffEntitlementSubmission,
} from './moduleEntitlementService.ts';
import { mountEmployeeRoutes } from './employeeRoutes.ts';
import {
  assertStudentAttendanceTeacherAccess,
  doesEmployeeBelongToScope,
  hasAttendanceActionPerm,
  isSuperAdminActor,
  mountAttendanceRoutes,
  resolveAttendanceScope,
} from './attendanceRoutes.ts';
import {
  extractDayWorkflows,
  extractMonthlyFinalizations,
  isAttendanceMetaRecord,
  isWorkflowEditableByHr,
} from '../src/lib/attendanceEngine.ts';
import {
  buildAuditEventTargetModules,
  checkSubcollectionEntitlement,
  filterDepartmentsByEnabledModules,
  filterPermissionMatrixByEnabledModules,
  filterPermissionsByEnabledModules,
  filterRolesByEnabledModules,
  findDisabledPermissionsInSubmission,
  getDepartmentRequiredModules,
  getLegacyCompatibleModuleKeys,
  getModuleDefinition,
  getRoleRequiredModules,
  hasEffectiveModulePermission,
  isModuleEnabledInList,
  MODULE_CATALOG,
} from '../src/lib/moduleCatalog.ts';
import {
  flattenPermissionMatrix,
  ModulePermissionMap,
  PermissionAction,
  PortalSession,
  SchoolEntityDoc,
  SchoolRecord,
} from '../src/lib/types.ts';

interface AuthenticatedRequest extends Request {
  firebaseUser?: AuthTokenPayload;
}

export interface SchoolRoutesDeps {
  requireFirebaseAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => any;
  hashScrypt: (password: string, existingSalt?: string) => { salt: string; hash: string; algorithm: 'scrypt' };
  sessionSigningKey: string;
  activeSessions: Map<
    string,
    {
      sessionId: string;
      uid: string;
      email: string;
      schoolId: string;
      roleKey: string;
      portalKind: string;
      expiresAt: string;
      revoked: boolean;
    }
  >;
  platformOwnerEmails: string[];
  recordServerError: (path: string, message: string) => void;
}

interface ResolvedSchoolContext {
  school: SchoolRecord;
  schoolId: string;
  idToken: string;
  enabledModules: string[];
  actorUid: string;
  actorEmail: string;
  actorName: string;
  roleKey: string;
  permissions: string[];
  permissionMatrix: ModulePermissionMap;
  departmentIds: string[];
  assignedClassIds: string[];
  linkedStudentIds: string[];
  isPlatformOwner: boolean;
  isSchoolAdmin: boolean;
  memberDoc?: SchoolEntityDoc<any>;
  portalSession: PortalSession;
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function normalizeEmail(v?: string | null): string {
  return String(v || '').trim().toLowerCase();
}

function isValidDocId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

const ALLOWED_SCHOOL_SUBCOLLECTIONS = new Set([
  'members', 'custom_roles', 'departments', 'staff', 'salary_history',
  'employee_drafts', 'employee_education', 'employee_experience', 'employee_documents',
  'employee_bank_details', 'employee_salary_structures', 'employee_salary_revisions',
  'employee_activity_logs',
  'students', 'admissions', 'guardians', 'classes', 'subjects',
  'timetable', 'substitutions',
  'attendance', 'staff_attendance', 'attendance_audit_logs', 'attendance_snapshots', 'fee_structures', 'fees', 'fee_receipts', 'fee_refunds',
  'salary_runs', 'payroll_items', 'overtime_entries', 'leave_requests',
  'approvals', 'ledger_entries', 'fund_requests', 'fund_disbursements',
  'fund_expenses', 'expense_categories', 'fund_settlements', 'buses', 'drivers', 'transport_routes',
  'transport_assignments', 'transport_maintenance', 'transport_expenses',
  'hostel_buildings', 'hostel_rooms', 'hostel_allocations', 'hostel_charges',
  'hostel_complaints', 'inventory_items', 'inventory_transactions',
  'vendors', 'calendar_events', 'tc_records',
  'custom_fields', 'documents', 'tasks', 'reconciliations',
  'mess_purchases', 'mess_menus', 'reporting_lines', 'excel_imports',
  'school_settings', 'school_audit_logs', 'maintenance_logs', 'purchase_orders',
]);

function verifyPortalAccessToken(
  token: string | undefined,
  signingKey: string,
  activeSessions: SchoolRoutesDeps['activeSessions'],
): { sid: string; email: string; schoolId: string; roleKey: string } | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.', 2);
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', signingKey).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) return null;
    if (decoded.sid) {
      const ses = activeSessions.get(String(decoded.sid));
      if (ses && (ses.revoked || new Date(ses.expiresAt).getTime() <= Date.now())) {
        return null;
      }
    }
    return {
      sid: String(decoded.sid || ''),
      email: normalizeEmail(decoded.email),
      schoolId: String(decoded.schoolId || ''),
      roleKey: String(decoded.roleKey || ''),
    };
  } catch {
    return null;
  }
}

function getRequiredPermissionForSubcollection(
  subcollection: string,
  method: string,
): { moduleKeys: string[]; action: PermissionAction } | null {
  const action: PermissionAction =
    method === 'GET'
      ? 'view'
      : method === 'POST'
        ? 'create'
        : method === 'PATCH' || method === 'PUT'
          ? 'edit'
          : 'delete';

  const map: Record<string, string[]> = {
    students: ['students'],
    guardians: ['students'],
    admissions: ['admissions'],
    classes: ['classes', 'academics'],
    subjects: ['subjects', 'academics'],
    timetable: ['timetable', 'academics'],
    substitutions: ['teachers', 'timetable', 'hr', 'academics'],
    attendance: ['attendance'],
    staff_attendance: ['hr', 'attendance'],
    attendance_audit_logs: ['hr', 'attendance', 'reports'],
    staff: ['staff', 'teachers'],
    employee_drafts: ['staff'],
    employee_education: ['staff'],
    employee_experience: ['staff'],
    employee_documents: ['staff', 'documents'],
    employee_bank_details: ['staff'],
    employee_activity_logs: ['staff'],
    employee_salary_structures: ['salary', 'payroll'],
    employee_salary_revisions: ['salary', 'payroll'],
    departments: ['departments', 'office'],
    custom_roles: ['roles'],
    leave_requests: ['hr', 'leave_hr'],
    overtime_entries: ['hr', 'leave_hr'],
    approvals: ['hr', 'leave_hr', 'office', 'finance'],
    salary_history: ['salary', 'payroll'],
    salary_runs: ['payroll'],
    payroll_items: ['payroll'],
    fee_structures: ['fees'],
    fees: ['fees'],
    fee_receipts: ['fees'],
    fee_refunds: ['fees'],
    ledger_entries: ['reconciliation', 'finance'],
    reconciliations: ['reconciliation', 'finance'],
    fund_requests: ['fund_requests', 'expenses'],
    fund_disbursements: ['fund_requests', 'expenses'],
    fund_expenses: ['expenses'],
    expense_categories: ['expenses', 'finance', 'fund_requests'],
    fund_settlements: ['fund_requests', 'expenses'],
    buses: ['transport'],
    drivers: ['drivers', 'transport'],
    transport_routes: ['transport'],
    transport_assignments: ['transport'],
    transport_maintenance: ['transport'],
    transport_expenses: ['transport'],
    hostel_buildings: ['hostel'],
    hostel_rooms: ['hostel'],
    hostel_allocations: ['hostel'],
    hostel_charges: ['hostel'],
    hostel_complaints: ['hostel'],
    mess_purchases: ['mess', 'hostel'],
    mess_menus: ['mess', 'hostel'],
    tc_records: ['students'],
    inventory_items: ['inventory'],
    inventory_transactions: ['inventory'],
    vendors: ['purchase', 'inventory'],
    purchase_orders: ['purchase', 'inventory'],
    maintenance_logs: ['maintenance'],
    documents: ['documents'],
    tasks: ['tasks'],
    excel_imports: ['imports', 'reports'],
    calendar_events: ['custom_fields', 'office'],
    custom_fields: ['custom_fields', 'office'],
    school_audit_logs: ['audit', 'reports'],
  };

  const moduleKeys = map[subcollection];
  return moduleKeys ? { moduleKeys, action } : null;
}

const CUSTOM_FIELD_ENTITY_MODULES: Record<string, string[]> = {
  student: ['students'],
  staff: ['staff'],
  admission: ['admissions'],
  vendor: ['purchase', 'inventory'],
  inventory: ['inventory'],
  bus: ['transport'],
};

function getDisabledModuleForCustomFieldEntity(entityType: unknown, enabledModules: string[]): string | null {
  const et = String(entityType || '').trim().toLowerCase();
  const allowedMods = CUSTOM_FIELD_ENTITY_MODULES[et];
  if (!allowedMods || allowedMods.length === 0) return null;
  const anyEnabled = allowedMods.some((m) => isModuleEnabledInList(enabledModules, m));
  return anyEnabled ? null : allowedMods[0];
}

export function createSchoolRouter(deps: SchoolRoutesDeps) {
  const router = express.Router();

  // Cloud Run's nginx proxy intercepts HTTP 403 and replaces the JSON body with HTML.
  // Browser callers send `X-Client-Proxy-Safe: 1` so 403 responses are emitted as HTTP 422
  // with `X-Original-Status: 403` and `{ originalStatus: 403, ...body }`, keeping direct
  // API/test callers receiving raw HTTP 403 untouched.
  router.use((req, res, next) => {
    if (String(req.headers['x-client-proxy-safe'] || '') === '1') {
      const origJson = res.json.bind(res);
      res.json = ((body: any) => {
        if (res.statusCode === 403) {
          res.setHeader('X-Original-Status', '403');
          res.status(422);
          if (body && typeof body === 'object' && !Array.isArray(body)) {
            return origJson({ originalStatus: 403, ...body });
          }
        }
        return origJson(body);
      }) as Response['json'];
    }
    next();
  });

  router.use(deps.requireFirebaseAuth);

  async function resolveContext(req: AuthenticatedRequest, schoolId: string): Promise<{
    errorStatus?: number;
    errorBody?: Record<string, any>;
    ctx?: ResolvedSchoolContext;
  }> {
    if (!isValidDocId(schoolId)) {
      return { errorStatus: 400, errorBody: { error: 'Invalid schoolId format.' } };
    }
    const idToken = getBearerTokenFromReq(req);
    const user = req.firebaseUser!;
    const callerEmail = normalizeEmail(user.email);
    const isOwner = Boolean(
      user.email_verified &&
        (user.isPlatformOwner ||
          isConfiguredSuperAdminEmail(callerEmail) ||
          deps.platformOwnerEmails.includes(callerEmail)),
    );

    // Step 3: Strict schoolId boundary check against body/query tampering
    const bodySchoolId = req.body?.schoolId ? String(req.body.schoolId).trim() : '';
    const querySchoolId = req.query?.schoolId ? String(req.query.schoolId).trim() : '';
    if ((bodySchoolId && bodySchoolId !== schoolId) || (querySchoolId && querySchoolId !== schoolId)) {
      return {
        errorStatus: 403,
        errorBody: { error: 'CROSS_SCHOOL_ACCESS_DENIED', message: 'Cannot access or submit another school ID.' },
      };
    }

    const portalToken = req.headers['x-portal-access-token']
      ? String(req.headers['x-portal-access-token'])
      : undefined;
    const verifiedSubToken = portalToken
      ? verifyPortalAccessToken(portalToken, deps.sessionSigningKey, deps.activeSessions)
      : null;
    if (portalToken && !verifiedSubToken) {
      return { errorStatus: 401, errorBody: { error: 'Portal session expired or revoked. Please sign in again.' } };
    }
    if (verifiedSubToken && verifiedSubToken.schoolId && verifiedSubToken.schoolId !== schoolId) {
      return {
        errorStatus: 403,
        errorBody: { error: 'CROSS_SCHOOL_ACCESS_DENIED', message: 'Session is bound to a different school.' },
      };
    }

    const school = await fsGetDoc<SchoolRecord>(idToken, `schools/${schoolId}`).catch(() => null);
    if (!school) {
      return { errorStatus: 404, errorBody: { error: 'School not found.' } };
    }

    const effectiveEmail = verifiedSubToken?.email || callerEmail;
    const [members, enabledModules] = await Promise.all([
      fsListCollection<SchoolEntityDoc<any>>(idToken, `schools/${schoolId}/members`).catch(() => []),
      getSchoolEnabledModules(idToken, schoolId),
    ]);

    const memberDoc = members.find(
      (m) =>
        normalizeEmail(m.userEmail || m.payload?.userEmail) === effectiveEmail &&
        m.status !== 'INACTIVE' &&
        m.payload?.active !== false,
    );

    const isPrimaryAdmin = normalizeEmail(school.primaryAdminEmail) === effectiveEmail;
    const hasAccessEmail = Array.isArray(school.accessEmails) && school.accessEmails.map(normalizeEmail).includes(effectiveEmail);

    if (!isOwner && !isPrimaryAdmin && !memberDoc && !hasAccessEmail) {
      return { errorStatus: 403, errorBody: { error: 'Forbidden: You are not an authorized member of this school.' } };
    }

    const roleKey = String(
      verifiedSubToken?.roleKey ||
        memberDoc?.payload?.roleKey ||
        (isPrimaryAdmin || isOwner ? 'school_admin' : 'staff'),
    ).toLowerCase();

    const isSchoolAdmin = isOwner || isPrimaryAdmin || roleKey === 'school_admin';
    const permissions: string[] = isSchoolAdmin
      ? ['*']
      : Array.isArray(memberDoc?.payload?.permissions)
        ? memberDoc.payload.permissions
        : [];
    const permissionMatrix: ModulePermissionMap = memberDoc?.payload?.permissionMatrix || {};
    const departmentIds = Array.from(
      new Set(
        [memberDoc?.payload?.departmentId, ...(memberDoc?.payload?.departmentIds || [])].filter(
          (x): x is string => Boolean(x),
        ),
      ),
    );
    const assignedClassIds: string[] = Array.isArray(memberDoc?.payload?.assignedClassIds)
      ? memberDoc.payload.assignedClassIds
      : [];
    const linkedStudentIds: string[] = Array.isArray(memberDoc?.payload?.linkedStudentIds)
      ? memberDoc.payload.linkedStudentIds
      : [];

    if (roleKey === 'parent') {
      return {
        errorStatus: 403,
        errorBody: { error: 'Parent portal access has been removed.' },
      };
    }

    const portalSession: PortalSession = {
      portal: isSchoolAdmin ? 'school' : 'staff',
      authUid: user.uid,
      authEmail: callerEmail,
      memberEmail: effectiveEmail,
      memberId: memberDoc?.id || user.uid,
      name: memberDoc?.payload?.name || user.name || effectiveEmail,
      roleKey,
      roleName: memberDoc?.payload?.roleName || roleKey,
      schoolId,
      schoolName: school.name,
      schoolCode: school.code,
      departmentId: departmentIds[0] || null,
      departmentIds,
      assignedClassIds,
      canCreateSubordinates: Boolean(memberDoc?.payload?.canCreateSubordinates || isSchoolAdmin),
      permissions,
      permissionMatrix,
      linkedStudentIds,
      isPlatformOwner: isOwner,
      isImpersonatedSubAccount: Boolean(verifiedSubToken),
      enabledModules,
    };

    return {
      ctx: {
        school,
        schoolId,
        idToken,
        enabledModules,
        actorUid: user.uid,
        actorEmail: effectiveEmail,
        actorName: portalSession.name,
        roleKey,
        permissions,
        permissionMatrix,
        departmentIds,
        assignedClassIds,
        linkedStudentIds,
        isPlatformOwner: isOwner,
        isSchoolAdmin,
        memberDoc,
        portalSession,
      },
    };
  }

  function rejectModuleDisabled(res: Response, moduleKey: string, customMessage?: string) {
    const def = getModuleDefinition(moduleKey);
    return res.status(403).json({
      error: 'MODULE_NOT_ENABLED',
      code: 'MODULE_NOT_ENABLED',
      moduleKey,
      moduleName: def?.name || moduleKey,
      message: customMessage || `${def?.name || moduleKey} module is disabled for this school by Super Admin.`,
    });
  }

  // --------------------------------------------------------------------------
  // 1. SCHOOL ENTITLEMENTS HYDRATION (Modules + Filtered Departments/Roles/Perms)
  // --------------------------------------------------------------------------
  router.get('/:schoolId/entitlements', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      const [departments, roles, permInfo] = await Promise.all([
        getAvailableDepartments(ctx.idToken, schoolId),
        getAvailableRoles(ctx.idToken, schoolId),
        getAvailablePermissions(ctx.idToken, schoolId),
      ]);

      return res.json({
        schoolId,
        schoolName: ctx.school.name,
        enabledModules: ctx.enabledModules,
        legacyEnabledModules: getLegacyCompatibleModuleKeys(ctx.enabledModules),
        catalog: MODULE_CATALOG.map((m) => ({
          id: m.id,
          key: m.key,
          name: m.name,
          category: m.category,
          dependencies: m.dependencies,
          enabled: isModuleEnabledInList(ctx.enabledModules, m.key),
        })),
        departments: departments.map((d) => ({
          id: d.id,
          name: d.payload?.name || d.id,
          code: d.payload?.code || '',
          managerRoleKey: d.payload?.managerRoleKey || '',
          moduleKey: d.payload?.moduleKey || '',
        })),
        roles,
        permissions: permInfo.permissions,
        permissionModules: permInfo.permissionModules,
        actorRoleKey: ctx.portalSession.roleKey,
        actorRoleName: ctx.portalSession.roleName,
        actorPermissions: ctx.portalSession.permissions,
        actorPermissionMatrix: ctx.portalSession.permissionMatrix,
        actorAssignedClassIds: ctx.portalSession.assignedClassIds,
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Failed to load entitlements');
      return res.status(500).json({ error: err?.message || 'Unable to load school entitlements.' });
    }
  });

  // --------------------------------------------------------------------------
  // 2. READ RECORDS (Module-Gated + Dynamic Dept/Role Filtering)
  // --------------------------------------------------------------------------
  router.get('/:schoolId/records/:subcollection', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, subcollection } = req.params;
      if (!ALLOWED_SCHOOL_SUBCOLLECTIONS.has(subcollection)) {
        return res.status(400).json({ error: 'Invalid subcollection.' });
      }
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      // Module check (Super Admin / School Admin cannot bypass disabled modules!)
      const entitlement = checkSubcollectionEntitlement(subcollection, ctx.enabledModules);
      if (!entitlement.allowed) {
        return rejectModuleDisabled(res, entitlement.requiredModule || subcollection);
      }

      // Permission check (allowing personal self-reads cleanly)
      const permReq = getRequiredPermissionForSubcollection(subcollection, 'GET');
      const personalAllowedForStaff = new Set([
        'staff',
        'employee_salary_structures',
        'employee_salary_revisions',
        'salary_history',
        'staff_attendance',
        'leave_requests',
        'overtime_entries',
        'payroll_items',
        'approvals',
        'documents',
        'calendar_events',
        'departments',
        'custom_roles',
        'classes',
        'subjects',
        'substitutions',
        'custom_fields',
        'fee_structures',
      ]);

      const canReadByPerm =
        !permReq ||
        permReq.moduleKeys.some((k) =>
          hasEffectiveModulePermission(ctx.portalSession, k, 'view', ctx.enabledModules),
        ) ||
        personalAllowedForStaff.has(subcollection);

      if (!canReadByPerm) {
        return res.status(403).json({ error: `Permission denied to view ${subcollection}.` });
      }

      if (subcollection === 'employee_bank_details') {
        const isFinanceOrHr =
          ctx.isSchoolAdmin ||
          ctx.isPlatformOwner ||
          ['hr_manager', 'hr', 'finance_manager', 'accountant'].includes(ctx.roleKey) ||
          hasEffectiveModulePermission(ctx.portalSession, 'payroll', 'view', ctx.enabledModules);
        if (!isFinanceOrHr) {
          return res.status(403).json({ error: 'Permission denied to list employee bank details.' });
        }
      }

      let docs = await fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/${subcollection}`);

      // Dynamic filtering & RBAC field redaction
      if (subcollection === 'credentials' && !ctx.isSchoolAdmin && !ctx.isPlatformOwner) {
        docs = docs.filter(
          (c) => normalizeEmail(c.userEmail || c.payload?.email) === ctx.actorEmail,
        );
      } else if (subcollection === 'employee_salary_structures' || subcollection === 'employee_salary_revisions' || subcollection === 'salary_history') {
        const canSeeAllSalary =
          ctx.isSchoolAdmin ||
          ctx.isPlatformOwner ||
          ['hr_manager', 'hr', 'finance_manager', 'accountant'].includes(ctx.roleKey) ||
          hasEffectiveModulePermission(ctx.portalSession, 'payroll', 'view', ctx.enabledModules);
        if (!canSeeAllSalary) {
          docs = docs.filter(
            (d) =>
              normalizeEmail(d.userEmail || d.payload?.staffEmail) === ctx.actorEmail,
          );
        }
      } else if (subcollection === 'staff') {
        const canSeeAllSensitive =
          ctx.isSchoolAdmin ||
          ctx.isPlatformOwner ||
          ['hr_manager', 'hr', 'finance_manager', 'accountant'].includes(ctx.roleKey) ||
          hasEffectiveModulePermission(ctx.portalSession, 'payroll', 'view', ctx.enabledModules) ||
          hasEffectiveModulePermission(ctx.portalSession, 'staff', 'edit', ctx.enabledModules);
        if (!canSeeAllSensitive) {
          docs = docs.map((s) => {
            const isSelf = normalizeEmail(s.userEmail || s.payload?.email) === ctx.actorEmail;
            if (isSelf) return s;
            const p = { ...(s.payload || {}) };
            delete p.basicSalary;
            delete p.allowances;
            delete p.hra;
            delete p.da;
            delete p.ta;
            delete p.specialAllowance;
            delete p.allowanceItems;
            delete p.deductionItems;
            delete p.totalDeductions;
            delete p.grossSalary;
            delete p.netSalary;
            delete p.emergencyContact;
            delete p.alternateMobile;
            delete p.address;
            return { ...s, payload: p };
          });
        }
      } else if (subcollection === 'departments') {
        docs = filterDepartmentsByEnabledModules(docs, ctx.enabledModules);
      } else if (subcollection === 'custom_roles') {
        docs = filterRolesByEnabledModules(docs, ctx.enabledModules).map((r) => ({
          ...r,
          payload: {
            ...r.payload,
            matrix: filterPermissionMatrixByEnabledModules(r.payload?.matrix || {}, ctx.enabledModules),
            permissions: filterPermissionsByEnabledModules(r.payload?.permissions || [], ctx.enabledModules),
          },
        }));
      } else if (subcollection === 'custom_fields') {
        docs = docs.filter((cf) => !getDisabledModuleForCustomFieldEntity(cf.payload?.entityType, ctx.enabledModules));
      } else if (subcollection === 'staff_attendance') {
        const [staffList, deptList] = await Promise.all([
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments`).catch(() => []),
        ]);
        const scope = resolveAttendanceScope(ctx, deptList);
        if (!scope.isGlobal) {
          const staffById = new Map(staffList.map((s) => [s.id, s]));
          docs = docs.filter((rec) => {
            if (isAttendanceMetaRecord(rec)) return true;
            const recEmail = normalizeEmail(rec.userEmail || rec.payload?.staffEmail);
            if (recEmail && recEmail === ctx.actorEmail) return true;
            const emp = rec.payload?.staffId ? staffById.get(String(rec.payload.staffId)) : undefined;
            if (emp) return doesEmployeeBelongToScope(emp, scope, ctx.actorEmail, { allowSelf: true });
            const syntheticEmp: SchoolEntityDoc<any> = {
              id: String(rec.payload?.staffId || ''),
              schoolId,
              recordType: 'staff',
              status: 'ACTIVE',
              userEmail: recEmail,
              accessEmails: [],
              createdByUid: '',
              payload: {
                departmentId: rec.payload?.departmentId,
                departmentName: rec.payload?.departmentName,
                designation: rec.payload?.designation,
                roleKey: rec.payload?.roleKey,
                email: recEmail,
              },
            };
            return doesEmployeeBelongToScope(syntheticEmp, scope, ctx.actorEmail, { allowSelf: true });
          });
        }
      } else if (subcollection === 'school_audit_logs') {
        docs = docs.filter((ev) => {
          const reqMod = buildAuditEventTargetModules(ev);
          return !reqMod || isModuleEnabledInList(ctx.enabledModules, reqMod);
        });
      }

      return res.json({ records: docs });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Record list failed');
      return res.status(500).json({ error: err?.message || 'Unable to list records.' });
    }
  });

  // --------------------------------------------------------------------------
  // 3. CREATE / UPDATE / DELETE RECORDS (Strict Entitlement & Validation)
  // --------------------------------------------------------------------------
  router.post('/:schoolId/records/:subcollection', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, subcollection } = req.params;
      if (!ALLOWED_SCHOOL_SUBCOLLECTIONS.has(subcollection)) {
        return res.status(400).json({ error: 'Invalid subcollection.' });
      }
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      const entitlement = checkSubcollectionEntitlement(subcollection, ctx.enabledModules);
      if (!entitlement.allowed) {
        return rejectModuleDisabled(res, entitlement.requiredModule || subcollection);
      }

      const payload = (req.body?.payload || {}) as Record<string, any>;
      const recordType = String(req.body?.recordType || subcollection.replace(/s$/, '') || 'record').slice(0, 64);

      if (subcollection === 'attendance') {
        const teacherCheck = await assertStudentAttendanceTeacherAccess({
          ctx,
          idToken: ctx.idToken,
          schoolId,
          targetClassId: String(payload?.classId || ''),
          targetStudentId: String(payload?.studentId || ''),
          date: String(payload?.date || ''),
        });
        if (!teacherCheck.allowed) {
          return res.status(teacherCheck.status || 403).json({
            error: teacherCheck.error || 'FORBIDDEN',
            message: teacherCheck.message || 'Permission denied for student attendance.',
          });
        }
      } else if (subcollection === 'attendance_audit_logs' || subcollection === 'attendance_snapshots') {
        return res.status(403).json({
          error: 'IMMUTABLE_AUDIT_RECORD',
          message: 'Attendance audit logs and version snapshots are immutable and system-managed.',
        });
      } else if (subcollection === 'staff_attendance') {
        const isMeta = isAttendanceMetaRecord({ recordType } as any);
        if (isMeta) {
          if (!isSuperAdminActor(ctx)) {
            return res.status(403).json({ error: 'Only Super Admin can change attendance workflow lock.' });
          }
        } else {
          if (!hasAttendanceActionPerm(ctx, 'mark')) {
            return res.status(403).json({ error: 'Permission denied to mark employee attendance.' });
          }
          const [staffList, deptList, existingAtt] = await Promise.all([
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments`).catch(() => []),
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
          ]);
          const scope = resolveAttendanceScope(ctx, deptList);
          const emp = staffList.find((s) => s.id === payload?.staffId);
          if (emp && !doesEmployeeBelongToScope(emp, scope, ctx.actorEmail, { allowSelf: false })) {
            return res.status(403).json({
              error: 'DEPARTMENT_SCOPE_FORBIDDEN',
              message: 'Department Incharge cannot mark attendance for employees outside their department.',
            });
          }
          const dateStr = String(payload?.date || '').slice(0, 10);
          if (dateStr) {
            const monthFins = extractMonthlyFinalizations(existingAtt);
            const dayWfs = extractDayWorkflows(existingAtt);
            const wfState = dayWfs.get(dateStr)?.workflowState || 'DRAFT';
            if (monthFins.get(dateStr.slice(0, 7))?.finalized || wfState === 'LOCKED') {
              return res.status(409).json({
                error: 'ATTENDANCE_FINALIZED_LOCKED',
                message: 'Attendance for this period is Final Locked. Super Admin must unlock it before modifying records.',
              });
            }
            if (!isSuperAdminActor(ctx) && !isWorkflowEditableByHr(wfState)) {
              return res.status(403).json({
                error: 'ATTENDANCE_LOCKED_FOR_HR',
                message: `Attendance for ${dateStr} is ${wfState}. HR Staff cannot edit until Super Admin returns or unlocks it.`,
              });
            }
            if (payload?.staffId) {
              const dup = existingAtt.find(
                (r) =>
                  !isAttendanceMetaRecord(r) &&
                  String(r.payload?.date || '').slice(0, 10) === dateStr &&
                  String(r.payload?.staffId || '') === String(payload.staffId),
              );
              if (dup) {
                return res.status(409).json({
                  error: 'DUPLICATE_ATTENDANCE_RECORD',
                  message: `Attendance for employee "${payload.staffId}" on ${dateStr} already exists.`,
                });
              }
            }
          }
        }
      } else if (!ctx.isSchoolAdmin && !ctx.isPlatformOwner && !ctx.permissions.includes('*')) {
        const selfServiceSubs = new Set(['leave_requests', 'overtime_entries', 'fund_requests', 'approvals', 'employee_drafts']);
        const permReq = getRequiredPermissionForSubcollection(subcollection, 'POST');
        const hasPerm =
          !permReq ||
          selfServiceSubs.has(subcollection) ||
          permReq.moduleKeys.some(
            (k) =>
              hasEffectiveModulePermission(ctx.portalSession, k, 'create', ctx.enabledModules) ||
              hasEffectiveModulePermission(ctx.portalSession, k, 'edit', ctx.enabledModules) ||
              hasEffectiveModulePermission(ctx.portalSession, k, 'approve', ctx.enabledModules),
          );
        if (!hasPerm) {
          return res.status(403).json({ error: `Permission denied to create ${subcollection}.` });
        }
      }

      const docId =
        req.body?.customId && isValidDocId(String(req.body.customId))
          ? String(req.body.customId)
          : makeId(subcollection.slice(0, 3));

      // Special validations for departments, custom_roles, staff, members
      if (subcollection === 'departments') {
        const reqs = getDepartmentRequiredModules(payload);
        const disabled = reqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        if (disabled) {
          return rejectModuleDisabled(
            res,
            disabled,
            `Cannot create department "${payload.name || ''}" because module "${getModuleDefinition(disabled)?.name || disabled}" is disabled for this school.`,
          );
        }
      }

      if (subcollection === 'custom_roles') {
        const requestedRoleKey = String(payload?.key || payload?.roleKey || '').trim().toLowerCase();
        if (requestedRoleKey === 'parent') {
          return res.status(403).json({ error: 'Parent role is disabled.' });
        }
        if (requestedRoleKey === 'school_admin') {
          return res.status(403).json({
            error: 'PROTECTED_ROLE',
            message: 'School Admin is a protected primary role and cannot be duplicated or overridden.',
          });
        }
        const roleReqs = getRoleRequiredModules(payload);
        const disabledRoleMod = roleReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        if (disabledRoleMod) {
          return rejectModuleDisabled(res, disabledRoleMod);
        }
        const violations = findDisabledPermissionsInSubmission(
          payload.permissions,
          payload.matrix,
          ctx.enabledModules,
        );
        if (violations.length > 0) {
          return rejectModuleDisabled(
            res,
            violations[0].moduleKey,
            `Permission "${violations[0].permission}" cannot be assigned because module "${violations[0].moduleKey}" is disabled.`,
          );
        }
      }

      if (subcollection === 'custom_fields') {
        const disabledEntityMod = getDisabledModuleForCustomFieldEntity(payload?.entityType, ctx.enabledModules);
        if (disabledEntityMod) {
          return rejectModuleDisabled(res, disabledEntityMod);
        }
      }

      if (subcollection === 'fund_requests' || subcollection === 'fund_expenses') {
        const nameReqs = getDepartmentRequiredModules({ name: payload?.departmentName || '' });
        let disabledDeptMod = nameReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        const deptId = String(payload?.departmentId || '').trim();
        if (!disabledDeptMod && deptId && deptId !== 'general' && isValidDocId(deptId)) {
          const deptDoc = await fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments/${deptId}`).catch(() => null);
          if (deptDoc) {
            const docReqs = getDepartmentRequiredModules(deptDoc);
            disabledDeptMod = docReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
          }
        }
        if (disabledDeptMod) {
          return rejectModuleDisabled(
            res,
            disabledDeptMod,
            `Department "${payload?.departmentName || deptId}" is disabled because module "${getModuleDefinition(disabledDeptMod)?.name || disabledDeptMod}" is not enabled for this school.`,
          );
        }
      }

      if (subcollection === 'staff' || subcollection === 'members') {
        if (String(payload?.roleKey || '').trim().toLowerCase() === 'parent') {
          return res.status(403).json({ error: 'Parent portal accounts are disabled.' });
        }
        const err = await validateStaffEntitlementSubmission({
          idToken: ctx.idToken,
          schoolId,
          enabledModules: ctx.enabledModules,
          departmentId: payload.departmentId,
          departmentIds: payload.departmentIds,
          roleKey: payload.roleKey,
          roleName: payload.roleName,
          permissions: payload.permissions,
          permissionMatrix: payload.permissionMatrix,
        });
        if (err) {
          return res.status(403).json({
            error: err.code,
            code: err.code,
            moduleKey: err.moduleKey,
            message: err.message,
          });
        }
      }

      // Prevent disabling core school_modules or attendance_security via generic record route
      if (subcollection === 'school_settings' && docId === 'modules' && !ctx.isPlatformOwner) {
        return res.status(403).json({ error: 'Only Super Admin can change school module access.' });
      }
      if (subcollection === 'school_settings' && docId === 'attendance_security') {
        return res.status(403).json({ error: 'Attendance Unlock PIN must be managed via /attendance/pin.' });
      }

      if (subcollection === 'salary_runs' && payload?.monthLabel) {
        const monthLabelStr = String(payload.monthLabel).trim();
        const [existingRuns, rawAtt] = await Promise.all([
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/salary_runs`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
        ]);
        if (existingRuns.some((r) => String(r.payload?.monthLabel || '').trim() === monthLabelStr)) {
          return res.status(409).json({
            error: 'DUPLICATE_PAYROLL_RUN',
            message: `A payroll run already exists for ${monthLabelStr}.`,
          });
        }
        const dayWfs = extractDayWorkflows(rawAtt);
        const monthWfs = Array.from(dayWfs.values()).filter((w) => w.date.startsWith(monthLabelStr));
        const lockedDaysCount = monthWfs.filter((w) => w.workflowState === 'LOCKED').length;
        const draftOrPendingDaysCount = monthWfs.filter((w) => w.workflowState !== 'LOCKED').length;
        payload.attendanceVerification = {
          lockedDaysCount,
          draftOrPendingDaysCount,
          hasUnapprovedAttendance: draftOrPendingDaysCount > 0,
        };
      }

      const accessEmails = Array.from(
        new Set(
          [
            ...(ctx.school.accessEmails || []).map(normalizeEmail),
            ctx.actorEmail,
            req.body?.userEmail ? normalizeEmail(req.body.userEmail) : '',
          ].filter(Boolean),
        ),
      ).slice(0, 100);

      const docData: Record<string, unknown> = {
        id: docId,
        schoolId,
        recordType,
        status: String(req.body?.status || 'ACTIVE'),
        userEmail: req.body?.userEmail ? normalizeEmail(req.body.userEmail) : null,
        accessEmails,
        payload,
        createdByUid: ctx.actorUid,
      };

      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/${subcollection}/${docId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: docData,
        },
      ];

      if (req.body?.auditAction && isModuleEnabledInList(ctx.enabledModules, 'reports')) {
        const auditId = makeId('saud');
        ops.push({
          docPath: `schools/${schoolId}/school_audit_logs/${auditId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: auditId,
            schoolId,
            recordType: 'school_audit_log',
            status: 'LOGGED',
            accessEmails,
            payload: {
              action: String(req.body.auditAction),
              targetType: subcollection,
              targetId: docId,
              actorName: String(req.body?.actorName || ctx.actorName),
            },
            createdByUid: ctx.actorUid,
          },
        });
      }

      await fsCommit(ctx.idToken, ops);
      return res.status(201).json({
        record: {
          ...docData,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Create record failed');
      const status = err?.isFirestoreError && [403, 502, 503, 504].includes(Number(err?.statusCode)) ? 500 : err?.statusCode || 500;
      return res.status(status).json({ error: err?.message || 'Unable to create record.' });
    }
  });

  router.patch('/:schoolId/records/:subcollection/:docId', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, subcollection, docId } = req.params;
      if (!ALLOWED_SCHOOL_SUBCOLLECTIONS.has(subcollection) || !isValidDocId(docId)) {
        return res.status(400).json({ error: 'Invalid subcollection or document ID.' });
      }
      if (subcollection === 'school_settings' && docId === 'modules') {
        return res.status(403).json({ error: 'Only Super Admin can change school module access.' });
      }
      if (subcollection === 'school_settings' && docId === 'attendance_security') {
        return res.status(403).json({ error: 'Attendance Unlock PIN must be managed via /attendance/pin.' });
      }
      if (subcollection === 'attendance_audit_logs' || subcollection === 'attendance_snapshots') {
        return res.status(403).json({
          error: 'IMMUTABLE_AUDIT_RECORD',
          message: 'Attendance audit logs and version snapshots are immutable and cannot be edited.',
        });
      }

      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      const entitlement = checkSubcollectionEntitlement(subcollection, ctx.enabledModules);
      if (!entitlement.allowed) {
        return rejectModuleDisabled(res, entitlement.requiredModule || subcollection);
      }

      const existing = await fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/${subcollection}/${docId}`);
      if (!existing || existing.schoolId !== schoolId) {
        return res.status(404).json({ error: 'Record not found.' });
      }

      const nextPayload = req.body?.fullPayload
        ? req.body.fullPayload
        : { ...(existing.payload || {}), ...(req.body?.payloadPatch || {}) };

      if (subcollection === 'attendance') {
        const teacherCheck = await assertStudentAttendanceTeacherAccess({
          ctx,
          idToken: ctx.idToken,
          schoolId,
          targetClassId: String(nextPayload?.classId || existing.payload?.classId || ''),
          targetStudentId: String(nextPayload?.studentId || existing.payload?.studentId || ''),
          date: String(nextPayload?.date || existing.payload?.date || ''),
        });
        if (!teacherCheck.allowed) {
          return res.status(teacherCheck.status || 403).json({
            error: teacherCheck.error || 'FORBIDDEN',
            message: teacherCheck.message || 'Permission denied to update student attendance.',
          });
        }
      } else if (subcollection === 'staff_attendance') {
        const isMeta = isAttendanceMetaRecord(existing);
        if (isMeta) {
          if (!isSuperAdminActor(ctx)) {
            return res.status(403).json({ error: 'Only Super Admin can modify attendance lock or workflow records.' });
          }
        } else {
          if (!hasAttendanceActionPerm(ctx, 'edit')) {
            return res.status(403).json({ error: 'Permission denied to edit employee attendance.' });
          }
          const [staffList, deptList, existingAtt] = await Promise.all([
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments`).catch(() => []),
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
          ]);
          const scope = resolveAttendanceScope(ctx, deptList);
          const emp = staffList.find((s) => s.id === (nextPayload?.staffId || existing.payload?.staffId));
          if (emp && !doesEmployeeBelongToScope(emp, scope, ctx.actorEmail, { allowSelf: false })) {
            return res.status(403).json({
              error: 'DEPARTMENT_SCOPE_FORBIDDEN',
              message: 'Department Incharge cannot edit attendance for employees outside their department.',
            });
          }
          const dateStr = String(nextPayload?.date || existing.payload?.date || '').slice(0, 10);
          if (dateStr) {
            const monthFins = extractMonthlyFinalizations(existingAtt);
            const dayWfs = extractDayWorkflows(existingAtt);
            const wfState = dayWfs.get(dateStr)?.workflowState || 'DRAFT';
            if (monthFins.get(dateStr.slice(0, 7))?.finalized || wfState === 'LOCKED') {
              return res.status(409).json({
                error: 'ATTENDANCE_FINALIZED_LOCKED',
                message: 'Attendance for this period is Final Locked. Super Admin must unlock it before modifying records.',
              });
            }
            if (!isSuperAdminActor(ctx) && !isWorkflowEditableByHr(wfState)) {
              return res.status(403).json({
                error: 'ATTENDANCE_LOCKED_FOR_HR',
                message: `Attendance for ${dateStr} is ${wfState}. HR Staff cannot edit until Super Admin returns or unlocks it.`,
              });
            }
          }
        }
      } else if (!ctx.isSchoolAdmin && !ctx.isPlatformOwner && !ctx.permissions.includes('*')) {
        const selfServiceSubs = new Set(['leave_requests', 'overtime_entries', 'fund_requests', 'approvals', 'employee_drafts']);
        const permReq = getRequiredPermissionForSubcollection(subcollection, 'PATCH');
        const hasPerm =
          !permReq ||
          selfServiceSubs.has(subcollection) ||
          permReq.moduleKeys.some(
            (k) =>
              hasEffectiveModulePermission(ctx.portalSession, k, 'edit', ctx.enabledModules) ||
              hasEffectiveModulePermission(ctx.portalSession, k, 'approve', ctx.enabledModules),
          );
        if (!hasPerm) {
          return res.status(403).json({ error: `Permission denied to update ${subcollection}.` });
        }
      }

      if (subcollection === 'departments') {
        const reqs = getDepartmentRequiredModules(nextPayload);
        const disabled = reqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        if (disabled) return rejectModuleDisabled(res, disabled);
      }

      if (subcollection === 'custom_roles') {
        const existingRoleKey = String(existing.payload?.key || existing.payload?.roleKey || '').trim().toLowerCase();
        const requestedRoleKey = String(nextPayload?.key || nextPayload?.roleKey || existingRoleKey).trim().toLowerCase();
        if (requestedRoleKey === 'parent' || existingRoleKey === 'parent') {
          return res.status(403).json({ error: 'Parent role is disabled.' });
        }
        if (existingRoleKey === 'school_admin' || requestedRoleKey === 'school_admin') {
          return res.status(403).json({
            error: 'PROTECTED_ROLE',
            message: 'School Admin is the protected primary role with full access and cannot be modified or restricted.',
          });
        }
        const roleReqs = getRoleRequiredModules(nextPayload);
        const disabledRoleMod = roleReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        if (disabledRoleMod) return rejectModuleDisabled(res, disabledRoleMod);
        const violations = findDisabledPermissionsInSubmission(
          nextPayload.permissions,
          nextPayload.matrix,
          ctx.enabledModules,
        );
        if (violations.length > 0) {
          return rejectModuleDisabled(res, violations[0].moduleKey);
        }
      }

      if (subcollection === 'custom_fields') {
        const disabledEntityMod = getDisabledModuleForCustomFieldEntity(nextPayload?.entityType, ctx.enabledModules);
        if (disabledEntityMod) return rejectModuleDisabled(res, disabledEntityMod);
      }

      if (subcollection === 'fund_requests' || subcollection === 'fund_expenses') {
        const nameReqs = getDepartmentRequiredModules({ name: nextPayload?.departmentName || '' });
        let disabledDeptMod = nameReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
        const deptId = String(nextPayload?.departmentId || '').trim();
        if (!disabledDeptMod && deptId && deptId !== 'general' && isValidDocId(deptId)) {
          const deptDoc = await fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments/${deptId}`).catch(() => null);
          if (deptDoc) {
            const docReqs = getDepartmentRequiredModules(deptDoc);
            disabledDeptMod = docReqs.find((m) => !isModuleEnabledInList(ctx.enabledModules, m));
          }
        }
        if (disabledDeptMod) return rejectModuleDisabled(res, disabledDeptMod);
      }

      if (subcollection === 'staff' || subcollection === 'members') {
        if (String(nextPayload?.roleKey || '').trim().toLowerCase() === 'parent') {
          return res.status(403).json({ error: 'Parent portal accounts are disabled.' });
        }
        const err = await validateStaffEntitlementSubmission({
          idToken: ctx.idToken,
          schoolId,
          enabledModules: ctx.enabledModules,
          departmentId: nextPayload.departmentId,
          departmentIds: nextPayload.departmentIds,
          roleKey: nextPayload.roleKey,
          roleName: nextPayload.roleName,
          permissions: nextPayload.permissions,
          permissionMatrix: nextPayload.permissionMatrix,
        });
        if (err) {
          return res.status(403).json({
            error: err.code,
            code: err.code,
            moduleKey: err.moduleKey,
            message: err.message,
          });
        }
      }

      const updateFields: Record<string, unknown> = {
        payload: nextPayload,
      };
      if (req.body?.status !== undefined) updateFields.status = req.body.status;
      if (req.body?.userEmail !== undefined) {
        updateFields.userEmail = req.body.userEmail ? normalizeEmail(req.body.userEmail) : null;
      }

      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/${subcollection}/${docId}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: updateFields,
        },
      ];

      if (req.body?.auditAction && isModuleEnabledInList(ctx.enabledModules, 'reports')) {
        const auditId = makeId('saud');
        ops.push({
          docPath: `schools/${schoolId}/school_audit_logs/${auditId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: auditId,
            schoolId,
            recordType: 'school_audit_log',
            status: 'LOGGED',
            accessEmails: existing.accessEmails || ctx.school.accessEmails || [ctx.actorEmail],
            payload: {
              action: String(req.body.auditAction),
              targetType: subcollection,
              targetId: docId,
              actorName: String(req.body?.actorName || ctx.actorName),
            },
            createdByUid: ctx.actorUid,
          },
        });
      }

      if (subcollection === 'custom_roles') {
        const effectiveRoleKey = String(nextPayload?.key || existing.payload?.key || '').trim().toLowerCase();
        if (effectiveRoleKey && effectiveRoleKey !== 'school_admin') {
          const [schoolMembers, schoolStaff] = await Promise.all([
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/members`).catch(() => []),
            fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
          ]);
          const syncedMatrix = nextPayload?.matrix || {};
          const syncedPermissions = Array.isArray(nextPayload?.permissions) ? nextPayload.permissions : [];
          const syncedRoleName = String(nextPayload?.name || existing.payload?.name || effectiveRoleKey).trim();
          for (const mem of schoolMembers) {
            if (String(mem.payload?.roleKey || '').trim().toLowerCase() !== effectiveRoleKey) continue;
            ops.push({
              docPath: `schools/${schoolId}/members/${mem.id}`,
              mode: 'update',
              serverTimestampFields: ['updatedAt'],
              data: {
                payload: {
                  ...(mem.payload || {}),
                  roleName: syncedRoleName,
                  permissionMatrix: syncedMatrix,
                  permissions: syncedPermissions,
                },
              },
            });
          }
          for (const stf of schoolStaff) {
            if (String(stf.payload?.roleKey || '').trim().toLowerCase() !== effectiveRoleKey) continue;
            ops.push({
              docPath: `schools/${schoolId}/staff/${stf.id}`,
              mode: 'update',
              serverTimestampFields: ['updatedAt'],
              data: {
                payload: {
                  ...(stf.payload || {}),
                  roleName: syncedRoleName,
                },
              },
            });
          }
        }
      }

      await fsCommit(ctx.idToken, ops);
      return res.json({ updated: true, id: docId });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Update record failed');
      const status = err?.isFirestoreError && [403, 502, 503, 504].includes(Number(err?.statusCode)) ? 500 : err?.statusCode || 500;
      return res.status(status).json({ error: err?.message || 'Unable to update record.' });
    }
  });

  router.delete('/:schoolId/records/:subcollection/:docId', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, subcollection, docId } = req.params;
      if (!ALLOWED_SCHOOL_SUBCOLLECTIONS.has(subcollection) || !isValidDocId(docId)) {
        return res.status(400).json({ error: 'Invalid subcollection or document ID.' });
      }
      if (
        subcollection === 'school_settings' ||
        subcollection === 'school_audit_logs' ||
        subcollection === 'attendance_audit_logs' ||
        subcollection === 'attendance_snapshots'
      ) {
        return res.status(403).json({
          error: 'IMMUTABLE_AUDIT_RECORD',
          message: 'Protected audit/snapshot/settings records cannot be deleted.',
        });
      }
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      const entitlement = checkSubcollectionEntitlement(subcollection, ctx.enabledModules);
      if (!entitlement.allowed) {
        return rejectModuleDisabled(res, entitlement.requiredModule || subcollection);
      }

      const existing = await fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/${subcollection}/${docId}`);
      if (!existing || existing.schoolId !== schoolId) {
        return res.status(404).json({ error: 'Record not found.' });
      }
      if (
        subcollection === 'custom_roles' &&
        (String(existing.payload?.key || '').trim().toLowerCase() === 'school_admin' || Boolean(existing.payload?.isSystem))
      ) {
        return res.status(403).json({
          error: 'PROTECTED_ROLE',
          message: 'Primary School Admin and system roles cannot be deleted.',
        });
      }

      if (subcollection === 'attendance') {
        const teacherCheck = await assertStudentAttendanceTeacherAccess({
          ctx,
          idToken: ctx.idToken,
          schoolId,
          targetClassId: String(existing.payload?.classId || ''),
          targetStudentId: String(existing.payload?.studentId || ''),
          date: String(existing.payload?.date || ''),
        });
        if (!teacherCheck.allowed) {
          return res.status(teacherCheck.status || 403).json({
            error: teacherCheck.error || 'FORBIDDEN',
            message: teacherCheck.message || 'Permission denied to delete student attendance.',
          });
        }
      } else if (subcollection === 'staff_attendance') {
        if (!isSuperAdminActor(ctx)) {
          return res.status(403).json({
            error: 'ATTENDANCE_DELETE_FORBIDDEN',
            message: 'HR Staff and standard users cannot delete employee attendance records.',
          });
        }
        const existingAtt = await fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []);
        const dateStr = String(existing.payload?.date || '').slice(0, 10);
        if (dateStr) {
          const monthFins = extractMonthlyFinalizations(existingAtt);
          const dayWfs = extractDayWorkflows(existingAtt);
          const wfState = dayWfs.get(dateStr)?.workflowState || 'DRAFT';
          if (monthFins.get(dateStr.slice(0, 7))?.finalized || wfState === 'LOCKED' || wfState === 'APPROVED' || wfState === 'SUBMITTED') {
            return res.status(409).json({
              error: 'ATTENDANCE_FINALIZED_LOCKED',
              message: `Cannot delete attendance record while day status is ${wfState}.`,
            });
          }
        }
      } else if (!ctx.isSchoolAdmin && !ctx.isPlatformOwner && !ctx.permissions.includes('*')) {
        const permReq = getRequiredPermissionForSubcollection(subcollection, 'DELETE');
        const hasPerm =
          !permReq ||
          permReq.moduleKeys.some((k) =>
            hasEffectiveModulePermission(ctx.portalSession, k, 'delete', ctx.enabledModules),
          );
        if (!hasPerm) {
          return res.status(403).json({ error: `Permission denied to delete ${subcollection}.` });
        }
      }

      await fsCommit(ctx.idToken, [
        {
          docPath: `schools/${schoolId}/${subcollection}/${docId}`,
          mode: 'delete',
        },
      ]);
      return res.json({ deleted: true, id: docId });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Delete record failed');
      const status = err?.isFirestoreError && [403, 502, 503, 504].includes(Number(err?.statusCode)) ? 500 : err?.statusCode || 500;
      return res.status(status).json({ error: err?.message || 'Unable to delete record.' });
    }
  });

  // --------------------------------------------------------------------------
  // 4. DEDICATED STAFF PROVISIONING (Strictly validates depts, roles, perms)
  // --------------------------------------------------------------------------
  router.post('/:schoolId/staff', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      const requestedRoleKey = String(req.body?.roleKey || '').trim().toLowerCase();
      if (requestedRoleKey === 'parent') {
        return res.status(400).json({ error: 'Parent portal accounts are disabled.' });
      }
      if (!isModuleEnabledInList(ctx.enabledModules, 'staff')) {
        return rejectModuleDisabled(res, 'staff');
      }

      const schema = z.object({
        name: z.string().min(1).max(160),
        email: z.string().email().max(254),
        phone: z.string().max(32).optional(),
        password: z.string().min(6).max(128).optional(),
        roleKey: z.string().min(1).max(64),
        roleName: z.string().min(1).max(120),
        departmentId: z.string().nullable().optional(),
        departmentName: z.string().nullable().optional(),
        departmentIds: z.array(z.string()).optional(),
        departmentNames: z.array(z.string()).optional(),
        assignedClassIds: z.array(z.string()).optional(),
        assignedClassNames: z.array(z.string()).optional(),
        managerId: z.string().nullable().optional(),
        managerName: z.string().nullable().optional(),
        canCreateSubordinates: z.boolean().optional(),
        permissions: z.array(z.string()).optional(),
        permissionMatrix: z.record(z.string(), z.record(z.string(), z.boolean())).optional(),
        linkedStudentIds: z.array(z.string()).optional(),
        staffPayload: z.record(z.string(), z.any()).optional(),
        createStaffRecord: z.boolean().optional(),
      });

      const input = schema.parse(req.body || {});
      const entitlementErr = await validateStaffEntitlementSubmission({
        idToken: ctx.idToken,
        schoolId,
        enabledModules: ctx.enabledModules,
        departmentId: input.departmentId,
        departmentIds: input.departmentIds,
        roleKey: input.roleKey,
        roleName: input.roleName,
        permissions: input.permissions,
        permissionMatrix: input.permissionMatrix,
      });
      if (entitlementErr) {
        return res.status(403).json({
          error: entitlementErr.code,
          code: entitlementErr.code,
          moduleKey: entitlementErr.moduleKey,
          message: entitlementErr.message,
        });
      }

      const memberId = makeId('mem');
      const staffId = makeId('stf');
      const credId = makeId('crd');
      const cleanEmail = normalizeEmail(input.email);
      const accessEmails = Array.from(
        new Set(
          [
            normalizeEmail(ctx.school.primaryAdminEmail),
            ctx.actorEmail,
            cleanEmail,
            ...(ctx.school.accessEmails || []).map(normalizeEmail),
          ].filter(Boolean),
        ),
      ).slice(0, 100);

      const matrix = (input.permissionMatrix || {}) as ModulePermissionMap;
      const flatPermissions = Array.from(new Set([...(input.permissions || []), ...flattenPermissionMatrix(matrix)]));

      const memberPayload = {
        id: memberId,
        schoolId,
        userEmail: cleanEmail,
        name: input.name.trim(),
        phone: (input.phone || '').trim(),
        roleKey: input.roleKey,
        roleName: input.roleName,
        departmentId: input.departmentId || input.departmentIds?.[0] || null,
        departmentName: input.departmentName || input.departmentNames?.[0] || null,
        departmentIds: input.departmentIds || (input.departmentId ? [input.departmentId] : []),
        departmentNames: input.departmentNames || (input.departmentName ? [input.departmentName] : []),
        assignedClassIds: input.assignedClassIds || [],
        assignedClassNames: input.assignedClassNames || [],
        managerId: input.managerId || null,
        managerName: input.managerName || null,
        canCreateSubordinates: Boolean(input.canCreateSubordinates),
        permissions: flatPermissions,
        permissionMatrix: matrix,
        active: true,
        mustChangePassword: Boolean(input.password),
        linkedStudentIds: input.linkedStudentIds || [],
      };

      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/members/${memberId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: memberId,
            schoolId,
            recordType: 'member',
            status: 'ACTIVE',
            userEmail: cleanEmail,
            accessEmails,
            payload: memberPayload,
            createdByUid: ctx.actorUid,
          },
        },
      ];

      const canWriteRootAndCreds = ctx.isPlatformOwner || ctx.isSchoolAdmin;

      let credCreateOp: CommitWriteOp | null = null;
      if (input.password) {
        const { salt, hash, algorithm } = deps.hashScrypt(input.password);
        credCreateOp = {
          docPath: `schools/${schoolId}/credentials/${credId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: credId,
            schoolId,
            recordType: 'credential',
            status: 'ACTIVE',
            userEmail: cleanEmail,
            accessEmails,
            payload: {
              email: cleanEmail,
              salt,
              hash,
              algorithm,
              mustChangePassword: true,
              roleKey: input.roleKey,
              memberId,
              name: input.name.trim(),
              active: true,
            },
            createdByUid: ctx.actorUid,
          },
        };
        if (canWriteRootAndCreds) {
          ops.push(credCreateOp);
        }
      }

      if (input.createStaffRecord !== false) {
        ops.push({
          docPath: `schools/${schoolId}/staff/${staffId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: staffId,
            schoolId,
            recordType: 'staff',
            status: 'ACTIVE',
            userEmail: cleanEmail,
            accessEmails,
            payload: {
              ...(input.staffPayload || {}),
              memberId,
              name: input.name.trim(),
              email: cleanEmail,
              phone: (input.phone || '').trim(),
              roleKey: input.roleKey,
              roleName: input.roleName,
              departmentId: input.departmentId || input.departmentIds?.[0] || null,
              departmentName: input.departmentName || input.departmentNames?.[0] || null,
              departmentIds: input.departmentIds || (input.departmentId ? [input.departmentId] : []),
              departmentNames: input.departmentNames || (input.departmentName ? [input.departmentName] : []),
              assignedClassIds: input.assignedClassIds || [],
              assignedClassNames: input.assignedClassNames || [],
            },
            createdByUid: ctx.actorUid,
          },
        });
      }

      const existingAccessSet = new Set((ctx.school.accessEmails || []).map(normalizeEmail));
      const schoolAccessUpdateOp: CommitWriteOp | null =
        !existingAccessSet.has(cleanEmail) || accessEmails.length > (ctx.school.accessEmails || []).length
          ? {
              docPath: `schools/${schoolId}`,
              mode: 'update',
              serverTimestampFields: ['updatedAt'],
              data: { accessEmails },
            }
          : null;

      if (canWriteRootAndCreds && schoolAccessUpdateOp) {
        ops.push(schoolAccessUpdateOp);
      }

      await fsCommit(ctx.idToken, ops);

      let warning: string | undefined;
      if (!canWriteRootAndCreds) {
        if (schoolAccessUpdateOp) {
          await fsCommit(ctx.idToken, [schoolAccessUpdateOp]).catch(() => undefined);
        }
        if (credCreateOp) {
          try {
            await fsCommit(ctx.idToken, [credCreateOp]);
          } catch {
            warning =
              'Staff record created, but portal password must be set by Primary School Admin via Reset Credentials.';
            await fsCommit(ctx.idToken, [
              {
                docPath: `schools/${schoolId}/members/${memberId}`,
                mode: 'update',
                serverTimestampFields: ['updatedAt'],
                data: { payload: { ...memberPayload, mustChangePassword: false } },
              },
            ]).catch(() => undefined);
          }
        }
      }

      return res.status(201).json({
        memberId,
        staffId: input.createStaffRecord !== false ? staffId : null,
        ...(warning ? { warning } : {}),
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Staff provisioning failed');
      const status = err?.isFirestoreError && [403, 502, 503, 504].includes(Number(err?.statusCode)) ? 500 : err?.statusCode || 400;
      return res.status(status).json({ error: err?.message || 'Unable to provision staff.' });
    }
  });

  // --------------------------------------------------------------------------
  // 5. BULK IMPORT & SERVER EXPORT VALIDATION (Blocks Disabled Modules)
  // --------------------------------------------------------------------------
  router.post('/:schoolId/import', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      if (!isModuleEnabledInList(ctx.enabledModules, 'reports')) {
        return rejectModuleDisabled(res, 'reports');
      }

      const targetType = String(req.body?.targetType || req.body?.subcollection || '').trim();
      if (!ALLOWED_SCHOOL_SUBCOLLECTIONS.has(targetType)) {
        return res.status(400).json({ error: 'Unsupported import target.' });
      }
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const entitlement = checkSubcollectionEntitlement(targetType, ctx.enabledModules);
      if (!entitlement.allowed) {
        return rejectModuleDisabled(res, entitlement.requiredModule || targetType);
      }

      // If importing staff, inspect every row's department & role columns against enabled modules
      if (targetType === 'staff' || targetType === 'members') {
        for (const row of rows) {
          const deptVal = String(row.department || row.departmentName || row.departmentId || '').trim();
          const roleVal = String(row.roleKey || row.role || '').trim();
          if (roleVal.toLowerCase() === 'parent') {
            return res.status(403).json({
              error: 'ROLE_DISABLED',
              code: 'ROLE_DISABLED',
              message: 'Bulk import blocked: Parent portal accounts are disabled.',
            });
          }
          if (deptVal || roleVal) {
            const err = await validateStaffEntitlementSubmission({
              idToken: ctx.idToken,
              schoolId,
              enabledModules: ctx.enabledModules,
              departmentId: deptVal || undefined,
              roleKey: roleVal || undefined,
            });
            if (err) {
              return res.status(403).json({
                error: err.code,
                code: err.code,
                moduleKey: err.moduleKey,
                message: `Bulk import blocked: ${err.message}`,
              });
            }
          }
        }
      }

      return res.json({ authorized: true, targetType, rowCount: rows.length });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Import validation failed.' });
    }
  });

  router.post('/:schoolId/export', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      const moduleKey = String(req.body?.moduleKey || '').trim().toLowerCase();
      if (moduleKey && !isModuleEnabledInList(ctx.enabledModules, moduleKey)) {
        return rejectModuleDisabled(res, moduleKey);
      }
      if (!isModuleEnabledInList(ctx.enabledModules, 'reports') && moduleKey !== 'fees' && moduleKey !== 'payroll') {
        return rejectModuleDisabled(res, 'reports');
      }

      return res.json({ authorized: true, moduleKey: moduleKey || 'reports' });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Export validation failed.' });
    }
  });

  // --------------------------------------------------------------------------
  // 6. STRICT STAFF PASSWORD RESET (ONLY School Admin or Platform Owner)
  // --------------------------------------------------------------------------
  router.post('/:schoolId/staff/:targetId/reset-password', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, targetId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;

      if (!ctx.isPlatformOwner && ctx.roleKey !== 'school_admin') {
        return res.status(403).json({
          error: 'FORBIDDEN_PASSWORD_RESET',
          message: 'Only School Admin can reset staff and teacher passwords.',
        });
      }

      const newPasswordRaw = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
      if (newPasswordRaw && (newPasswordRaw.length < 6 || newPasswordRaw.length > 128)) {
        return res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      }
      const finalPassword =
        newPasswordRaw ||
        `Edu#${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      const [staffDocs, memberDocs, credDocs] = await Promise.all([
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/members`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/credentials`).catch(() => []),
      ]);

      const staffDoc = staffDocs.find((s) => s.id === targetId || s.payload?.memberId === targetId);
      const memberDoc =
        memberDocs.find(
          (m) =>
            m.id === targetId ||
            (staffDoc?.payload?.memberId && m.id === staffDoc.payload.memberId) ||
            (staffDoc?.userEmail && normalizeEmail(m.userEmail || m.payload?.userEmail) === normalizeEmail(staffDoc.userEmail)),
        ) || null;

      const targetEmail = normalizeEmail(
        staffDoc?.payload?.email ||
          staffDoc?.userEmail ||
          memberDoc?.payload?.userEmail ||
          memberDoc?.userEmail ||
          '',
      );
      if (!targetEmail) {
        return res.status(404).json({ error: 'Staff or teacher account email not found.' });
      }

      const memberId = memberDoc?.id || staffDoc?.payload?.memberId || targetId;
      const roleKey = String(memberDoc?.payload?.roleKey || staffDoc?.payload?.roleKey || 'staff');
      const targetName = String(memberDoc?.payload?.name || staffDoc?.payload?.name || targetEmail);
      const { salt, hash, algorithm } = deps.hashScrypt(finalPassword);
      const existingCred = credDocs.find(
        (c) =>
          normalizeEmail(c.userEmail || c.payload?.email) === targetEmail ||
          (memberId && c.payload?.memberId === memberId),
      );

      const accessEmails = Array.from(
        new Set(
          [
            ...(ctx.school.accessEmails || []).map(normalizeEmail),
            normalizeEmail(ctx.school.primaryAdminEmail),
            targetEmail,
            ctx.actorEmail,
          ].filter(Boolean),
        ),
      ).slice(0, 100);

      const credId = existingCred?.id || makeId('crd');
      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/credentials/${credId}`,
          mode: existingCred ? 'update' : 'create',
          serverTimestampFields: existingCred ? ['updatedAt'] : ['createdAt', 'updatedAt'],
          data: {
            id: credId,
            schoolId,
            recordType: 'credential',
            status: 'ACTIVE',
            userEmail: targetEmail,
            accessEmails,
            payload: {
              ...(existingCred?.payload || {}),
              email: targetEmail,
              salt,
              hash,
              algorithm,
              mustChangePassword: true,
              roleKey,
              memberId,
              name: targetName,
              active: true,
              resetBy: ctx.actorEmail,
              resetAt: new Date().toISOString(),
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
              mustChangePassword: true,
            },
          },
        });
      }

      if (staffDoc) {
        ops.push({
          docPath: `schools/${schoolId}/staff/${staffDoc.id}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: {
            payload: {
              ...(staffDoc.payload || {}),
              lastPasswordResetAt: new Date().toISOString(),
            },
          },
        });
      }

      const auditId = makeId('saud');
      ops.push({
        docPath: `schools/${schoolId}/school_audit_logs/${auditId}`,
        mode: 'create',
        serverTimestampFields: ['createdAt', 'updatedAt'],
        data: {
          id: auditId,
          schoolId,
          recordType: 'school_audit_log',
          status: 'LOGGED',
          accessEmails,
          payload: {
            action: 'STAFF_PASSWORD_RESET',
            targetType: 'members',
            targetId: memberId,
            targetEmail,
            actorName: ctx.actorName,
          },
          createdByUid: ctx.actorUid,
        },
      });

      await fsCommit(ctx.idToken, ops);

      for (const ses of deps.activeSessions.values()) {
        if (ses.schoolId === schoolId && normalizeEmail(ses.email) === targetEmail) {
          ses.revoked = true;
        }
      }

      return res.json({
        success: true,
        email: targetEmail,
        tempPassword: finalPassword,
        mustChangePassword: true,
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Staff password reset failed');
      return res.status(500).json({ error: err?.message || 'Unable to reset staff password.' });
    }
  });

  // --------------------------------------------------------------------------
  // 7. SESSION-WISE STUDENT PROMOTION (Pass / Fail / Graduate + Auto Fee Setup)
  // --------------------------------------------------------------------------
  router.post('/:schoolId/students/promote', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!isModuleEnabledInList(ctx.enabledModules, 'students')) {
        return rejectModuleDisabled(res, 'students');
      }
      if (
        !ctx.isSchoolAdmin &&
        !ctx.isPlatformOwner &&
        !hasEffectiveModulePermission(ctx.portalSession, 'students', 'edit', ctx.enabledModules)
      ) {
        return res.status(403).json({ error: 'Permission denied to promote students.' });
      }

      const schema = z.object({
        fromSession: z.string().min(4).max(32),
        toSession: z.string().min(4).max(32),
        autoAssignFees: z.boolean().optional().default(true),
        items: z
          .array(
            z.object({
              studentId: z.string().min(1).max(128),
              outcome: z.enum(['PASS', 'FAIL', 'GRADUATE']),
              targetClassId: z.string().max(128).optional().default(''),
              targetSection: z.string().max(32).optional().default(''),
              discount: z.number().min(0).optional().default(0),
              remarks: z.string().max(300).optional().default(''),
            }),
          )
          .min(1, 'Select at least one student to process.'),
      });

      const input = schema.parse(req.body || {});
      if (input.fromSession.trim() === input.toSession.trim()) {
        return res.status(400).json({ error: 'Target session must be different from the current session.' });
      }

      const [students, classes, feeStructures] = await Promise.all([
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/students`),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/classes`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/fee_structures`).catch(() => []),
      ]);

      const classById = new Map(classes.map((c) => [c.id, c]));
      const ops: CommitWriteOp[] = [];
      const results: Array<{ studentId: string; studentName: string; outcome: string; nextClassName: string; feeAssigned: number }> = [];
      const nowIso = new Date().toISOString();
      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const feesModuleEnabled = isModuleEnabledInList(ctx.enabledModules, 'fees');

      for (const item of input.items) {
        const student = students.find((s) => s.id === item.studentId);
        if (!student) continue;
        if (student.status === 'TRANSFERRED' || student.status === 'ARCHIVED') {
          return res.status(400).json({
            error: `Student "${student.payload?.name || item.studentId}" is ${student.status} and cannot be promoted.`,
          });
        }

        const p = { ...(student.payload || {}) };
        const fromClassId = String(p.classId || '');
        const fromClassName = String(p.className || 'Unassigned');

        let nextClassId = fromClassId;
        let nextClassName = fromClassName;
        let nextGradeKey = p.gradeKey || '';
        let nextSection = item.targetSection || p.section || 'A';
        let nextStatus = 'ACTIVE';

        if (item.outcome === 'PASS') {
          if (!item.targetClassId) {
            return res.status(400).json({ error: `Please select target class for "${p.name}".` });
          }
          const targetClass = classById.get(item.targetClassId);
          if (!targetClass) {
            return res.status(400).json({ error: `Target class not found for "${p.name}".` });
          }
          nextClassId = targetClass.id;
          nextClassName = `${targetClass.payload?.name || ''}${targetClass.payload?.section ? ` - ${targetClass.payload.section}` : ''}`.trim();
          nextGradeKey = targetClass.payload?.gradeKey || targetClass.payload?.key || '';
          nextSection = item.targetSection || targetClass.payload?.section || 'A';
        } else if (item.outcome === 'GRADUATE') {
          nextClassId = '';
          nextClassName = 'Graduated (Alumni)';
          nextStatus = 'ALUMNI';
        }

        let assignedFeeTotal = 0;
        if (item.outcome !== 'GRADUATE' && input.autoAssignFees && feesModuleEnabled && nextClassId) {
          const matchingStructures = feeStructures.filter(
            (fs) => String(fs.payload?.classId || '') === nextClassId && fs.status !== 'ARCHIVED',
          );
          const sessionStructure =
            matchingStructures.find((fs) => String(fs.payload?.academicSession || '') === input.toSession) ||
            matchingStructures[0];
          const targetClass = classById.get(nextClassId);
          const sp = sessionStructure?.payload || {};

          const tuition = Number(sp.tuitionFee ?? targetClass?.payload?.tuitionFee ?? p.tuitionFee ?? 0);
          const admissionOrAnnual = Number(sp.admissionFee ?? sp.annualFee ?? targetClass?.payload?.annualFee ?? 0);
          const examLab = Number(sp.examLabFee ?? sp.labFee ?? 0);
          const hostelFee = p.hostelRequired ? Number(sp.hostelFee ?? p.hostelFee ?? 0) : 0;
          const transportFee = p.transportRequired ? Number(sp.transportFee ?? p.transportFee ?? 0) : 0;
          const discount = Math.max(0, Number(item.discount || 0));
          const gross = tuition + admissionOrAnnual + examLab + hostelFee + transportFee;
          const net = Math.max(0, gross - discount);

          if (net > 0) {
            assignedFeeTotal = net;
            const feeId = makeId('fee');
            const dueYear = input.toSession.slice(0, 4);
            ops.push({
              docPath: `schools/${schoolId}/fees/${feeId}`,
              mode: 'create',
              serverTimestampFields: ['createdAt', 'updatedAt'],
              data: {
                id: feeId,
                schoolId,
                recordType: 'fee',
                status: 'PENDING',
                userEmail: student.userEmail || p.guardianEmail || null,
                accessEmails,
                payload: {
                  studentId: student.id,
                  studentName: p.name,
                  admissionNo: p.admissionNo || '',
                  classId: nextClassId,
                  className: nextClassName,
                  academicSession: input.toSession,
                  feeTitle: `${input.toSession} Session Fee — ${nextClassName}`,
                  tuitionFee: tuition,
                  annualFee: admissionOrAnnual,
                  examLabFee: examLab,
                  hostelFee,
                  transportFee,
                  discount,
                  amount: net,
                  paidAmount: 0,
                  dueDate: `${dueYear}-05-15`,
                  feeSource: item.outcome === 'FAIL' ? 'SESSION_RETENTION_AUTO' : 'SESSION_PROMOTION_AUTO',
                },
                createdByUid: ctx.actorUid,
              },
            });
          }
        }

        const existingHistory = Array.isArray(p.sessionHistory) ? p.sessionHistory : [];
        const historyEntry = {
          fromSession: input.fromSession,
          toSession: input.toSession,
          outcome: item.outcome,
          fromClassId,
          fromClassName,
          toClassId: nextClassId,
          toClassName: nextClassName,
          assignedFeeTotal,
          remarks: item.remarks || '',
          processedBy: ctx.actorName,
          processedAt: nowIso,
        };

        ops.push({
          docPath: `schools/${schoolId}/students/${student.id}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: {
            status: nextStatus,
            payload: {
              ...p,
              academicSession: input.toSession,
              classId: nextClassId,
              className: nextClassName,
              gradeKey: nextGradeKey,
              section: nextSection,
              lastPromotionOutcome: item.outcome,
              lastPromotedAt: nowIso,
              sessionHistory: [historyEntry, ...existingHistory].slice(0, 20),
            },
          },
        });

        results.push({
          studentId: student.id,
          studentName: p.name || student.id,
          outcome: item.outcome,
          nextClassName,
          feeAssigned: assignedFeeTotal,
        });
      }

      if (ops.length > 0) {
        const auditId = makeId('saud');
        ops.push({
          docPath: `schools/${schoolId}/school_audit_logs/${auditId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: auditId,
            schoolId,
            recordType: 'school_audit_log',
            status: 'LOGGED',
            accessEmails,
            payload: {
              action: 'SESSION_PROMOTION_EXECUTED',
              targetType: 'students',
              targetId: `${input.fromSession}->${input.toSession}`,
              count: results.length,
              actorName: ctx.actorName,
            },
            createdByUid: ctx.actorUid,
          },
        });
        await fsCommit(ctx.idToken, ops);
      }

      return res.json({
        success: true,
        fromSession: input.fromSession,
        toSession: input.toSession,
        processedCount: results.length,
        results,
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Student promotion failed');
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to process session promotion.' });
    }
  });

  // --------------------------------------------------------------------------
  // 8. ISSUE TRANSFER CERTIFICATE (TC) + AUTO CLEAR CLASS / HOSTEL / TRANSPORT
  // --------------------------------------------------------------------------
  router.post('/:schoolId/students/:studentId/issue-tc', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, studentId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!isModuleEnabledInList(ctx.enabledModules, 'students')) {
        return rejectModuleDisabled(res, 'students');
      }
      if (
        !ctx.isSchoolAdmin &&
        !ctx.isPlatformOwner &&
        !hasEffectiveModulePermission(ctx.portalSession, 'students', 'edit', ctx.enabledModules)
      ) {
        return res.status(403).json({ error: 'Permission denied to issue Transfer Certificate.' });
      }

      const schema = z.object({
        tcNumber: z.string().max(64).optional(),
        issueDate: z.string().min(4).max(32),
        dateOfLeaving: z.string().max(32).optional().default(''),
        reason: z.string().min(2).max(300),
        conduct: z.string().max(120).optional().default('Good'),
        remarks: z.string().max(400).optional().default(''),
        motherName: z.string().max(160).optional().default(''),
        dob: z.string().max(32).optional().default(''),
        academicSession: z.string().max(40).optional().default(''),
      });
      const input = schema.parse(req.body || {});

      const student = await fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/students/${studentId}`);
      if (!student || student.schoolId !== schoolId) {
        return res.status(404).json({ error: 'Student record not found.' });
      }
      if (student.status === 'TRANSFERRED' && student.payload?.tcIssued) {
        return res.status(400).json({ error: 'Transfer Certificate has already been issued for this student.' });
      }

      const p = { ...(student.payload || {}) };
      const tcNumber =
        (input.tcNumber || '').trim() ||
        `TC-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
      const nowIso = new Date().toISOString();
      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const resolvedLeavingDate = (input.dateOfLeaving || '').trim() || input.issueDate;
      const resolvedMotherName = (input.motherName || '').trim() || p.motherName || '';
      const resolvedDob = (input.dob || '').trim() || p.dob || '';
      const resolvedSession = (input.academicSession || '').trim() || p.academicSession || '';

      const [hostelAllocations, hostelRooms, transportAssignments, fees] = await Promise.all([
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/hostel_allocations`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/hostel_rooms`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/transport_assignments`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/fees`).catch(() => []),
      ]);

      const pendingDues = fees
        .filter((f) => f.payload?.studentId === studentId && f.status !== 'PAID')
        .reduce((sum, f) => sum + Math.max(0, Number(f.payload?.amount || 0) - Number(f.payload?.paidAmount || 0)), 0);

      const ops: CommitWriteOp[] = [];
      let vacatedHostelCount = 0;
      let cancelledTransportCount = 0;

      // Auto-vacate active hostel allocations
      const roomOccupiedAdjust = new Map<string, number>();
      for (const alloc of hostelAllocations) {
        if (alloc.payload?.studentId === studentId && alloc.status === 'ACTIVE') {
          vacatedHostelCount += 1;
          ops.push({
            docPath: `schools/${schoolId}/hostel_allocations/${alloc.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              status: 'VACATED',
              payload: {
                ...(alloc.payload || {}),
                vacatedDate: input.issueDate,
                vacatedReason: `TC Issued (${tcNumber})`,
              },
            },
          });
          const rid = String(alloc.payload?.roomId || '');
          if (rid) roomOccupiedAdjust.set(rid, (roomOccupiedAdjust.get(rid) || 0) + 1);
        }
      }

      for (const [roomId, dec] of roomOccupiedAdjust.entries()) {
        const room = hostelRooms.find((r) => r.id === roomId);
        if (room) {
          const prevCount = Number(room.payload?.occupiedCount || 0);
          ops.push({
            docPath: `schools/${schoolId}/hostel_rooms/${roomId}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(room.payload || {}),
                occupiedCount: Math.max(0, prevCount - dec),
              },
            },
          });
        }
      }

      // Auto-cancel active transport assignments
      for (const ta of transportAssignments) {
        if (ta.payload?.studentId === studentId && ta.status === 'ACTIVE') {
          cancelledTransportCount += 1;
          ops.push({
            docPath: `schools/${schoolId}/transport_assignments/${ta.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              status: 'CANCELLED',
              payload: {
                ...(ta.payload || {}),
                cancelledDate: input.issueDate,
                cancelledReason: `TC Issued (${tcNumber})`,
              },
            },
          });
        }
      }

      const tcRecordId = makeId('tcr');
      const existingHistory = Array.isArray(p.sessionHistory) ? p.sessionHistory : [];
      const historyEntry = {
        fromSession: resolvedSession || 'Current',
        toSession: 'TC Issued',
        outcome: 'TC_ISSUED',
        fromClassId: p.classId || '',
        fromClassName: p.className || 'Unassigned',
        toClassId: '',
        toClassName: 'Transferred (TC)',
        tcNumber,
        remarks: input.reason,
        processedBy: ctx.actorName,
        processedAt: nowIso,
      };

      const updatedStudentPayload = {
        ...p,
        motherName: resolvedMotherName,
        dob: resolvedDob,
        academicSession: resolvedSession,
        previousClassId: p.classId || '',
        previousClassName: p.className || '',
        classId: '',
        className: 'Transferred (TC)',
        hostelRequired: false,
        hasHostel: false,
        transportRequired: false,
        hasTransport: false,
        tcIssued: true,
        tcNumber,
        tcIssueDate: input.issueDate,
        tcLeavingDate: resolvedLeavingDate,
        tcReason: input.reason,
        tcConduct: input.conduct,
        tcRemarks: input.remarks,
        tcPendingDuesAtIssue: pendingDues,
        sessionHistory: [historyEntry, ...existingHistory].slice(0, 20),
      };

      ops.push({
        docPath: `schools/${schoolId}/students/${studentId}`,
        mode: 'update',
        serverTimestampFields: ['updatedAt'],
        data: {
          status: 'TRANSFERRED',
          payload: updatedStudentPayload,
        },
      });

      ops.push({
        docPath: `schools/${schoolId}/tc_records/${tcRecordId}`,
        mode: 'create',
        serverTimestampFields: ['createdAt', 'updatedAt'],
        data: {
          id: tcRecordId,
          schoolId,
          recordType: 'tc_record',
          status: 'ISSUED',
          accessEmails,
          payload: {
            studentId,
            studentName: p.name,
            admissionNo: p.admissionNo || '',
            guardianName: p.guardianName || '',
            motherName: resolvedMotherName,
            dob: resolvedDob,
            lastClassName: p.className || '',
            academicSession: resolvedSession,
            tcNumber,
            issueDate: input.issueDate,
            dateOfLeaving: resolvedLeavingDate,
            reason: input.reason,
            conduct: input.conduct,
            remarks: input.remarks,
            pendingDues,
            vacatedHostelCount,
            cancelledTransportCount,
            issuedBy: ctx.actorName,
          },
          createdByUid: ctx.actorUid,
        },
      });

      const auditId = makeId('saud');
      ops.push({
        docPath: `schools/${schoolId}/school_audit_logs/${auditId}`,
        mode: 'create',
        serverTimestampFields: ['createdAt', 'updatedAt'],
        data: {
          id: auditId,
          schoolId,
          recordType: 'school_audit_log',
          status: 'LOGGED',
          accessEmails,
          payload: {
            action: 'STUDENT_TC_ISSUED',
            targetType: 'students',
            targetId: studentId,
            tcNumber,
            actorName: ctx.actorName,
          },
          createdByUid: ctx.actorUid,
        },
      });

      await fsCommit(ctx.idToken, ops);

      return res.status(201).json({
        success: true,
        tcNumber,
        tcRecordId,
        pendingDues,
        vacatedHostelCount,
        cancelledTransportCount,
        student: { ...student, status: 'TRANSFERRED', payload: updatedStudentPayload },
      });
    } catch (err: any) {
      deps.recordServerError(req.path, err?.message || 'Issue TC failed');
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to issue Transfer Certificate.' });
    }
  });

  mountEmployeeRoutes(router, {
    resolveContext,
    rejectModuleDisabled,
    hashScrypt: deps.hashScrypt,
    platformOwnerEmails: deps.platformOwnerEmails,
    recordServerError: deps.recordServerError,
  });

  mountAttendanceRoutes(router, {
    resolveContext,
    rejectModuleDisabled,
    recordServerError: deps.recordServerError,
  });

  return router;
}

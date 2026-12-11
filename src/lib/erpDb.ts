import { createAuthUserSession, User } from './authTypes';
import { isAttendanceMetaRecord } from './attendanceEngine';
import {
  CompleteEmployeeBundle,
  DEFAULT_ROLE_TEMPLATES,
  DocumentVerificationStatus,
  EmployeeBankDetails,
  EmployeeDocumentRecord,
  EmployeeDraft,
  EmployeeEducationRecord,
  EmployeeExperienceRecord,
  EmployeeSalaryRevision,
  EmployeeSalaryStructure,
  EmployeeStatus,
  EmploymentType,
  ModulePermissionMap,
  PlatformAnnouncement,
  PlatformAuditLog,
  PlatformNotification,
  PlatformPayment,
  PlatformSettings,
  PortalKind,
  PortalSession,
  SalaryComponentItem,
  SchoolEntityDoc,
  SchoolMember,
  SchoolRecord,
  ServerLoginHistoryEntry,
  ServerSessionRecord,
  SubscriptionHistoryEntry,
  SubscriptionPlan,
  SuperAdminSecurityConfig,
  SupportTicket,
  SystemDiagnosticsSnapshot,
  TicketInternalNote,
} from './types';
import { enforceUnlimitedPlanPolicy } from './platformAnalytics';
import {
  clearSuperAdminVaultToken,
  getSuperAdminVaultToken,
  setSuperAdminVaultToken,
} from './superAdminVault';
import {
  checkSubcollectionEntitlement,
  DEFAULT_ENABLED_MODULE_KEYS,
  filterDepartmentsByEnabledModules,
  getDepartmentRequiredModules,
  isModuleEnabledInList,
  ModuleCategoryId,
  ModuleDeactivationImpact,
} from './moduleCatalog';

export function makeId(prefix = 'rec'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function tsToIso(value: any): string {
  if (!value) return new Date().toISOString();
  if (typeof value === 'string') return value;
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (typeof value?.seconds === 'number') return new Date(value.seconds * 1000).toISOString();
  return new Date(value).toISOString();
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function cleanPayload<T>(val: T): T {
  if (Array.isArray(val)) {
    return val
      .filter((v) => v !== undefined)
      .map((v) => cleanPayload(v)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const proto = Object.getPrototypeOf(val);
    if (proto !== Object.prototype && proto !== null) {
      return val;
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = cleanPayload(v);
      }
    }
    return out as T;
  }
  return val;
}

// Strict in-memory authentication & portal session state (never persisted to localStorage)
let activeAuthUser: User | null = null;
let activePortalAccessToken: string | null = null;

export function setActiveAuthUser(user: User | null): void {
  activeAuthUser = user || null;
}

export function getActiveAuthUser(): User | null {
  return activeAuthUser;
}

export function setActivePortalAccessToken(token?: string | null): void {
  activePortalAccessToken = token || null;
}

export function getActivePortalAccessToken(): string | null {
  return activePortalAccessToken;
}

function requireEffectiveAuthUser(authUser?: User | null): User {
  const effective = authUser || activeAuthUser;
  if (!effective) {
    throw new Error('Authentication session required. Please sign in again.');
  }
  return effective;
}

async function parseApiResponse<T = any>(res: Response, fallbackLabel: string): Promise<T> {
  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (res.status === 423) {
    clearSuperAdminVaultToken();
    throw new Error(data?.error || 'Super Admin Vault is locked. Please unlock with your Master Passcode.');
  }
  if (!res.ok) {
    const gatewayHint =
      res.status === 502 || res.status === 503 || res.status === 504
        ? `${fallbackLabel} timed out or gateway unavailable (${res.status}). Please try again.`
        : '';
    const snippet = !data?.error && rawText && !rawText.trim().startsWith('<') ? `: ${rawText.trim().slice(0, 140)}` : '';
    throw new Error(data?.error || data?.message || gatewayHint || `${fallbackLabel} (${res.status})${snippet}`);
  }
  return data as T;
}

async function authFetch(
  authUser: User,
  url: string,
  options: {
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: Record<string, any>;
    includeVaultToken?: boolean;
    includePortalToken?: boolean;
  },
): Promise<Response> {
  const token = await authUser.getIdToken(false);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (options.includeVaultToken) {
    const vaultToken = getSuperAdminVaultToken();
    if (vaultToken) headers['X-Super-Admin-Token'] = vaultToken;
  }
  if (options.includePortalToken && activePortalAccessToken) {
    headers['X-Portal-Access-Token'] = activePortalAccessToken;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(url, {
    method: options.method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

async function apiGet<T = any>(
  authUser: User,
  url: string,
  options?: { includeVaultToken?: boolean },
): Promise<T> {
  const res = await authFetch(authUser, url, {
    method: 'GET',
    includeVaultToken: options?.includeVaultToken,
  });
  return parseApiResponse<T>(res, 'Request failed');
}

async function apiPost<T = any>(
  authUser: User,
  url: string,
  body: Record<string, any> = {},
  options?: { includeVaultToken?: boolean },
): Promise<T> {
  const res = await authFetch(authUser, url, {
    method: 'POST',
    body,
    includeVaultToken: options?.includeVaultToken,
  });
  return parseApiResponse<T>(res, 'Request failed');
}

async function apiPatch<T = any>(
  authUser: User,
  url: string,
  body: Record<string, any> = {},
  options?: { includeVaultToken?: boolean },
): Promise<T> {
  const res = await authFetch(authUser, url, {
    method: 'PATCH',
    body,
    includeVaultToken: options?.includeVaultToken,
  });
  return parseApiResponse<T>(res, 'Request failed');
}

async function saApiRequest<T = any>(
  authUser: User,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  subPath: string,
  body?: Record<string, any>,
): Promise<T> {
  const url = subPath.startsWith('/') ? `/api/super-admin${subPath}` : `/api/super-admin/${subPath}`;
  const res = await authFetch(authUser, url, {
    method,
    body,
    includeVaultToken: true,
  });
  return parseApiResponse<T>(res, 'Super Admin request failed');
}

const saApiGet = <T = any>(authUser: User, subPath: string) => saApiRequest<T>(authUser, 'GET', subPath);
const saApiPost = <T = any>(authUser: User, subPath: string, body: Record<string, any> = {}) =>
  saApiRequest<T>(authUser, 'POST', subPath, body);
const saApiPatch = <T = any>(authUser: User, subPath: string, body: Record<string, any> = {}) =>
  saApiRequest<T>(authUser, 'PATCH', subPath, body);
const saApiPut = <T = any>(authUser: User, subPath: string, body: Record<string, any> = {}) =>
  saApiRequest<T>(authUser, 'PUT', subPath, body);

export class ModuleDisabledError extends Error {
  readonly code = 'MODULE_NOT_ENABLED' as const;
  readonly moduleKey: string;
  constructor(message: string, moduleKey: string) {
    super(message);
    this.name = 'ModuleDisabledError';
    this.moduleKey = moduleKey;
  }
}

async function schoolApiRequest<T = any>(
  authUser: User,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  subPath: string,
  body?: Record<string, any>,
): Promise<T> {
  const url = subPath.startsWith('/') ? `/api/school${subPath}` : `/api/school/${subPath}`;
  const res = await authFetch(authUser, url, {
    method,
    body,
    includePortalToken: true,
  });
  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  const originalStatusHeader = Number(res.headers.get('X-Original-Status') || 0);
  const effectiveStatus = Number(data?.originalStatus || originalStatusHeader || res.status);
  if (!res.ok || effectiveStatus >= 400) {
    if (effectiveStatus === 403 && (data?.code === 'MODULE_NOT_ENABLED' || data?.error === 'MODULE_NOT_ENABLED')) {
      throw new ModuleDisabledError(
        data?.message || `Module "${data?.moduleName || data?.moduleKey || ''}" is disabled for this school.`,
        String(data?.moduleKey || ''),
      );
    }
    throw new Error(data?.message || data?.error || `School API request failed (${effectiveStatus})`);
  }
  return data as T;
}

// ============================================================================
// POSTGRESQL + .ENV AUTHENTICATION & SELF PASSWORD MANAGEMENT
// ============================================================================

export async function loginWithPassword(
  email: string,
  password: string,
  portalKind?: 'super' | 'school' | 'staff',
  schoolId?: string,
): Promise<{
  token: string;
  portalKind: 'super' | 'school' | 'staff';
  authUser: User;
  schools: SchoolRecord[];
  session: PortalSession | null;
  school: SchoolRecord | null;
}> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: normalizeEmail(email),
      password,
      ...(portalKind ? { portalKind } : {}),
      ...(schoolId ? { schoolId } : {}),
    }),
  });
  const data = await parseApiResponse<{
    token: string;
    vaultToken?: string | null;
    vaultExpiresAt?: string | null;
    portalKind: 'super' | 'school' | 'staff';
    user: {
      uid: string;
      email: string;
      displayName: string;
      emailVerified: boolean;
      isPlatformOwner: boolean;
    };
    schools: SchoolRecord[];
    session: PortalSession | null;
    school: SchoolRecord | null;
  }>(res, 'Sign-in failed');

  const authUser = createAuthUserSession({
    ...data.user,
    token: data.token,
  });
  setActiveAuthUser(authUser);
  if (data.portalKind === 'super' && data.vaultToken) {
    setSuperAdminVaultToken(data.vaultToken, data.vaultExpiresAt || null);
  } else {
    clearSuperAdminVaultToken();
  }
  if (data.session?.accessToken) {
    setActivePortalAccessToken(data.session.accessToken);
  } else {
    setActivePortalAccessToken(null);
  }
  return {
    token: data.token,
    portalKind: data.portalKind,
    authUser,
    schools: data.schools || [],
    session: data.session || null,
    school: data.school || null,
  };
}

export async function fetchCurrentAuthSession(token: string): Promise<{
  authUser: User;
  portalKind: 'super' | 'school' | 'staff';
  schools: SchoolRecord[];
  session: PortalSession | null;
  school: SchoolRecord | null;
}> {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseApiResponse<any>(res, 'Session verification failed');
  const authUser = createAuthUserSession({ ...data.user, token });
  setActiveAuthUser(authUser);
  if (data.portalKind === 'super' && data.vaultToken) {
    setSuperAdminVaultToken(data.vaultToken, data.vaultExpiresAt || null);
  } else if (data.portalKind !== 'super') {
    clearSuperAdminVaultToken();
  }
  if (data.session?.accessToken) {
    setActivePortalAccessToken(data.session.accessToken);
  } else {
    setActivePortalAccessToken(null);
  }
  return {
    authUser,
    portalKind: data.portalKind,
    schools: data.schools || [],
    session: data.session || null,
    school: data.school || null,
  };
}

export async function logoutFromServer(authUser?: User | null): Promise<void> {
  const user = authUser || activeAuthUser;
  try {
    if (user) {
      await apiPost(user, '/api/auth/logout', {}).catch(() => undefined);
    }
  } finally {
    clearSuperAdminVaultToken();
    setActivePortalAccessToken(null);
    setActiveAuthUser(null);
  }
}

export async function changeMyPassword(
  authUser: User,
  currentPassword: string,
  newPassword: string,
  schoolId?: string,
): Promise<{ success: boolean; mustChangePassword: boolean }> {
  return apiPost(authUser, '/api/auth/change-my-password', {
    currentPassword,
    newPassword,
    ...(schoolId ? { schoolId } : {}),
  });
}

export function isOwnerEmail(email: string | null | undefined, authUser?: User | null): boolean {
  if (authUser?.isPlatformOwner) return true;
  const norm = normalizeEmail(email || '');
  if (!norm) return false;
  if (activeAuthUser?.isPlatformOwner && normalizeEmail(activeAuthUser.email) === norm) {
    return true;
  }
  return false;
}

export async function ensurePlatformInitialized(_user: User): Promise<void> {
  // Handled automatically by PostgreSQL backend on startup and Super Admin overview
}

// ============================================================================
// ENTITLEMENT, MODULE CATALOG & IMPORT/EXPORT WRAPPERS
// ============================================================================

export interface SchoolEntitlementsResponse {
  schoolId: string;
  schoolName: string;
  enabledModules: string[];
  legacyEnabledModules: string[];
  catalog: Array<{
    id: string;
    key: string;
    name: string;
    category: ModuleCategoryId;
    dependencies: string[];
    enabled: boolean;
  }>;
  departments: Array<{
    id: string;
    name: string;
    code: string;
    managerRoleKey: string;
    moduleKey: string;
  }>;
  roles: Array<{
    id: string;
    key: string;
    name: string;
    description?: string;
    isSystem?: boolean;
    matrix: ModulePermissionMap;
    permissions?: string[];
  }>;
  permissions: string[];
  permissionModules: Array<{
    moduleKey: string;
    moduleName: string;
    category: string;
    permissions: string[];
  }>;
  actorRoleKey?: string;
  actorRoleName?: string;
  actorPermissions?: string[];
  actorPermissionMatrix?: ModulePermissionMap;
  actorAssignedClassIds?: string[];
}

export interface ModuleChangeHistoryItem {
  id: string;
  schoolId: string;
  schoolName: string;
  action: 'INITIALIZED' | 'ENABLED' | 'DISABLED' | 'BULK_UPDATED';
  enabledModules: string[];
  disabledModules: string[];
  addedModules: string[];
  removedModules: string[];
  reason: string;
  actorUid: string;
  actorName: string;
  createdAt: any;
}

export interface SchoolModulesAdminResponse {
  schoolId: string;
  schoolName: string;
  enabledModules: string[];
  history: ModuleChangeHistoryItem[];
}

export async function fetchSchoolEntitlements(
  authUser: User,
  schoolId: string,
): Promise<SchoolEntitlementsResponse> {
  return schoolApiRequest<SchoolEntitlementsResponse>(authUser, 'GET', `/${schoolId}/entitlements`);
}

export async function authorizeSchoolImport(
  authUser: User,
  schoolId: string,
  targetType: string,
  rows: Array<Record<string, any>>,
): Promise<{ authorized: boolean; targetType: string; rowCount: number }> {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/import`, { targetType, rows });
}

export async function authorizeSchoolExport(
  authUser: User,
  schoolId: string,
  moduleKey: string,
  metadata?: Record<string, any>,
): Promise<{ authorized: boolean; moduleKey: string }> {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/export`, { moduleKey, ...(metadata || {}) });
}

export async function fetchSchoolModulesAdmin(
  authUser: User,
  schoolId: string,
): Promise<SchoolModulesAdminResponse> {
  return saApiGet<SchoolModulesAdminResponse>(authUser, `/schools/${schoolId}/modules`);
}

export async function previewModuleDeactivationImpact(
  authUser: User,
  schoolId: string,
  modulesToDisable: string[],
): Promise<ModuleDeactivationImpact> {
  return saApiPost<ModuleDeactivationImpact>(authUser, `/schools/${schoolId}/modules/impact`, {
    modulesToDisable,
  });
}

export async function updateSchoolModulesAdmin(
  authUser: User,
  schoolId: string,
  enabledModules: string[],
  reason?: string,
): Promise<{
  enabledModules: string[];
  addedModules: string[];
  removedModules: string[];
  historyId: string;
}> {
  return saApiPut(authUser, `/schools/${schoolId}/modules`, { enabledModules, reason });
}

// ============================================================================
// SUPER ADMIN VAULT & PLATFORM OPERATIONS
// ============================================================================

export interface SuperAdminSecurityStatus {
  passcodeConfigured: boolean;
  passcodeSource: 'env' | 'firestore' | 'none';
  totpEnabled: boolean;
  unlocked: boolean;
  expiresAt: string | null;
}

export async function getSuperAdminSecurityStatus(authUser: User): Promise<SuperAdminSecurityStatus> {
  return saApiGet<SuperAdminSecurityStatus>(authUser, '/security/status');
}

export async function setupSuperAdminPasscode(
  authUser: User,
  passcode: string,
  confirmPasscode?: string,
): Promise<{ unlocked: boolean; superAdminToken: string; expiresAt: string }> {
  const res = await saApiPost<{ unlocked: boolean; superAdminToken: string; expiresAt: string }>(
    authUser,
    '/security/setup-passcode',
    { passcode, confirmPasscode },
  );
  setSuperAdminVaultToken(res.superAdminToken, res.expiresAt);
  return res;
}

export async function unlockSuperAdminVault(
  authUser: User,
  passcode: string,
  totpCode?: string,
): Promise<{ unlocked: boolean; superAdminToken: string; expiresAt: string }> {
  const res = await saApiPost<{ unlocked: boolean; superAdminToken: string; expiresAt: string }>(
    authUser,
    '/security/unlock',
    { passcode, ...(totpCode ? { totpCode } : {}) },
  );
  setSuperAdminVaultToken(res.superAdminToken, res.expiresAt);
  return res;
}

export async function changeSuperAdminPasscode(
  authUser: User,
  currentPasscode: string,
  newPasscode: string,
): Promise<{ updated: boolean }> {
  return saApiPost<{ updated: boolean }>(authUser, '/security/change-passcode', {
    currentPasscode,
    newPasscode,
  });
}

export async function lockSuperAdminVault(authUser?: User | null): Promise<void> {
  try {
    if (authUser) {
      await saApiPost(authUser, '/security/lock', {});
    }
  } catch {
    // always clear in-memory vault token locally
  } finally {
    clearSuperAdminVaultToken();
  }
}

export interface SuperAdminApiWarning {
  collection: string;
  error: string;
}

export async function fetchSuperAdminOverview(authUser: User): Promise<{
  schools: SchoolRecord[];
  payments: PlatformPayment[];
  plans: SubscriptionPlan[];
  subHistory: SubscriptionHistoryEntry[];
  notifications: PlatformNotification[];
  auditLogs: PlatformAuditLog[];
  settings: PlatformSettings | null;
  openTicketCount: number;
  warnings?: SuperAdminApiWarning[];
}> {
  return saApiGet(authUser, '/overview');
}

export async function fetchSuperAdminSchools(authUser: User): Promise<SchoolRecord[]> {
  const res = await saApiGet<{ schools: SchoolRecord[] }>(authUser, '/schools');
  return res.schools || [];
}

export async function fetchSuperAdminSubscriptions(authUser: User): Promise<{
  schools: SchoolRecord[];
  subHistory: SubscriptionHistoryEntry[];
  plans: SubscriptionPlan[];
  warnings?: SuperAdminApiWarning[];
}> {
  return saApiGet(authUser, '/subscriptions');
}

export async function fetchSuperAdminPayments(authUser: User): Promise<PlatformPayment[]> {
  const res = await saApiGet<{ payments: PlatformPayment[] }>(authUser, '/payments');
  return res.payments || [];
}

export async function fetchSuperAdminPlans(authUser: User): Promise<SubscriptionPlan[]> {
  const res = await saApiGet<{ plans: SubscriptionPlan[] }>(authUser, '/plans');
  return (res.plans || []).map((p) => enforceUnlimitedPlanPolicy(p));
}

export async function fetchSuperAdminNotifications(authUser: User): Promise<PlatformNotification[]> {
  const res = await saApiGet<{ notifications: PlatformNotification[] }>(authUser, '/notifications');
  return res.notifications || [];
}

export async function fetchSuperAdminAuditLogs(authUser: User): Promise<PlatformAuditLog[]> {
  const res = await saApiGet<{ auditLogs: PlatformAuditLog[] }>(authUser, '/audit-logs');
  return res.auditLogs || [];
}

export async function fetchSuperAdminSettings(authUser: User): Promise<PlatformSettings | null> {
  const res = await saApiGet<{ settings: PlatformSettings | null }>(authUser, '/settings');
  return res.settings || null;
}

export async function enrichSchoolWithRealisticDataViaApi(
  authUser: User,
  schoolId: string,
  demoPassword: string,
): Promise<{ schoolId: string; schoolName: string; documentsWritten: number; skipped: boolean }> {
  const res = await saApiPost<{
    result: { schoolId: string; schoolName: string; documentsWritten: number; skipped: boolean };
  }>(authUser, '/enrich-school', { schoolId, demoPassword });
  return res.result;
}

export async function grantSchoolTrial(
  authUser: User,
  schoolId: string,
  trialDays = 7,
  options?: { planName?: string; notes?: string },
): Promise<{ trialDays: number; subscriptionStatus: string; trialEndsAt: string; subscriptionEndsAt: string }> {
  return saApiPost(authUser, `/schools/${schoolId}/trial`, {
    trialDays,
    ...(options?.planName ? { planName: options.planName } : {}),
    ...(options?.notes ? { notes: options.notes } : {}),
  });
}

export interface SeedDemoPlatformSummary {
  schoolsCreated: number;
  schoolsSkipped: number;
  totalSchoolsTarget: number;
  studentsCreated: number;
  staffCreated: number;
  requestsCreated: number;
  paymentsCreated: number;
  ticketsCreated: number;
  totalDocumentsWritten: number;
  sampleAccounts: Array<{
    schoolName: string;
    schoolCode: string;
    status: string;
    subscriptionStatus: string;
    adminEmail: string;
    staffEmail: string;
    teacherEmail: string;
  }>;
}

export interface SeedDemoProgress {
  step: number;
  total: number;
  schoolName: string;
}

export async function seedDemoPlatformData(
  authUser: User,
  demoPassword: string,
  options?: {
    totalSchools?: number;
    enrichExistingSchools?: boolean;
    onProgress?: (progress: SeedDemoProgress) => void;
  },
): Promise<SeedDemoPlatformSummary> {
  const totalSchools = options?.totalSchools ?? 10;
  const enrichExistingSchools = options?.enrichExistingSchools !== false;
  const aggregated: SeedDemoPlatformSummary = {
    schoolsCreated: 0,
    schoolsSkipped: 0,
    totalSchoolsTarget: totalSchools,
    studentsCreated: 0,
    staffCreated: 0,
    requestsCreated: 0,
    paymentsCreated: 0,
    ticketsCreated: 0,
    totalDocumentsWritten: 0,
    sampleAccounts: [],
  };

  for (let idx = 1; idx <= totalSchools; idx++) {
    options?.onProgress?.({
      step: idx,
      total: totalSchools,
      schoolName: `School ${idx} of ${totalSchools}`,
    });
    const res = await saApiPost<{ summary: SeedDemoPlatformSummary }>(authUser, '/seed-demo-data', {
      demoPassword,
      schoolIndex: idx,
      includeTail: idx === totalSchools,
      enrichExistingSchools: false,
    });
    const chunk = res.summary;
    aggregated.schoolsCreated += chunk.schoolsCreated;
    aggregated.schoolsSkipped += chunk.schoolsSkipped;
    aggregated.studentsCreated += chunk.studentsCreated;
    aggregated.staffCreated += chunk.staffCreated;
    aggregated.requestsCreated += chunk.requestsCreated;
    aggregated.paymentsCreated += chunk.paymentsCreated;
    aggregated.ticketsCreated += chunk.ticketsCreated;
    aggregated.totalDocumentsWritten += chunk.totalDocumentsWritten;
    aggregated.sampleAccounts.push(...chunk.sampleAccounts);
    if (chunk.sampleAccounts[0]?.schoolName) {
      options?.onProgress?.({
        step: idx,
        total: totalSchools,
        schoolName: chunk.sampleAccounts[0].schoolName,
      });
    }
  }

  if (enrichExistingSchools) {
    try {
      const allSchools = await fetchSuperAdminSchools(authUser);
      const customSchools = allSchools.filter((s) => s.id && !s.id.startsWith('sch_demo_'));
      const grandTotal = totalSchools + customSchools.length;
      for (let i = 0; i < customSchools.length; i++) {
        const cs = customSchools[i];
        options?.onProgress?.({
          step: totalSchools + i + 1,
          total: grandTotal,
          schoolName: `Enriching ${cs.name || cs.id}`,
        });
        try {
          const res = await enrichSchoolWithRealisticDataViaApi(authUser, cs.id, demoPassword);
          aggregated.totalDocumentsWritten += res.documentsWritten || 0;
        } catch {
          // continue enriching remaining schools cleanly
        }
      }
    } catch {
      // ignore if listing custom schools failed
    }
  }

  return aggregated;
}

export async function populateCurrentSchoolSampleData(
  authUser: User,
  schoolId: string,
  demoPassword?: string,
): Promise<{
  schoolId: string;
  schoolName: string;
  documentsWritten: number;
  skipped: boolean;
  demoPassword: string;
}> {
  return apiPost(authUser, '/api/school-admin/populate-school-data', {
    schoolId,
    ...(demoPassword ? { demoPassword } : {}),
  });
}

export async function generateTempPasswordFromServer(authUser: User): Promise<{
  tempPassword: string;
  salt: string;
  hash: string;
  algorithm: string;
}> {
  return apiPost(authUser, '/api/security/generate-temp-password', {});
}

export async function hashPasswordOnServer(
  authUser: User,
  password: string,
): Promise<{ salt: string; hash: string; algorithm: string }> {
  return apiPost(authUser, '/api/security/hash-password', { password });
}

export async function hashSecret(password: string, existingSalt?: string): Promise<{ salt: string; hash: string }> {
  const salt = existingSalt || makeId('slt');
  const data = new TextEncoder().encode(`${salt}::${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return { salt, hash };
}

export async function verifySecret(password: string, salt: string, expectedHash: string): Promise<boolean> {
  const { hash } = await hashSecret(password, salt);
  return hash === expectedHash;
}

// ============================================================================
// PLATFORM CONTEXT, SCHOOLS & SUBSCRIPTIONS
// ============================================================================

async function fetchPlatformContext(authUser?: User | null, schoolId?: string): Promise<{
  plans: SubscriptionPlan[];
  settings: PlatformSettings | null;
  notifications: PlatformNotification[];
  announcements: PlatformAnnouncement[];
  tickets: SupportTicket[];
  payments: PlatformPayment[];
  subscriptionHistory: SubscriptionHistoryEntry[];
  schools: SchoolRecord[];
}> {
  const user = requireEffectiveAuthUser(authUser);
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  return apiGet(user, `/api/platform/context${qs}`);
}

export async function listSchools(authUser: User): Promise<SchoolRecord[]> {
  if (isOwnerEmail(authUser.email, authUser) && getSuperAdminVaultToken()) {
    return fetchSuperAdminSchools(authUser);
  }
  const ctx = await fetchPlatformContext(authUser);
  return (ctx.schools || []).sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function createSchoolWithAdmin(
  authUser: User,
  input: {
    registrationNo: string;
    name: string;
    type: string;
    address: string;
    city: string;
    state: string;
    postalCode: string;
    phone: string;
    email: string;
    principalName?: string;
    studentCount?: number;
    teacherCount?: number;
    planName: string;
    billingCycle: 'Monthly' | 'Quarterly' | 'Yearly';
    planPrice: number;
    trialDays?: number;
    discountPercent?: number;
    adminName: string;
    adminEmail: string;
    adminPhone: string;
    adminPassword: string;
    enabledModules?: string[];
  },
): Promise<SchoolRecord> {
  const res = await saApiPost<{ school: SchoolRecord }>(authUser, '/schools', input);
  return res.school;
}

export async function updateSchoolStatus(
  authUser: User,
  schoolId: string,
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED',
  _schoolName?: string,
  reason?: string,
): Promise<void> {
  await saApiPatch(authUser, `/schools/${schoolId}/status`, { status, ...(reason ? { reason } : {}) });
}

export async function updateSchoolDetailsBySuperAdmin(
  authUser: User,
  school: SchoolRecord,
  patch: Partial<
    Pick<
      SchoolRecord,
      | 'name'
      | 'registrationNo'
      | 'type'
      | 'address'
      | 'city'
      | 'state'
      | 'postalCode'
      | 'phone'
      | 'email'
      | 'principalName'
      | 'studentCount'
      | 'teacherCount'
      | 'primaryAdminName'
      | 'primaryAdminEmail'
      | 'primaryAdminPhone'
    >
  >,
): Promise<void> {
  await saApiPatch(authUser, `/schools/${school.id}`, patch);
}

export async function updateSchoolProfile(
  schoolId: string,
  patch: Partial<Pick<SchoolRecord, 'name' | 'phone' | 'email' | 'address' | 'city' | 'state' | 'postalCode' | 'principalName'>>,
  authUser?: User,
): Promise<void> {
  const user = requireEffectiveAuthUser(authUser);
  await apiPatch(user, `/api/school/${schoolId}/profile`, cleanPayload(patch) as Record<string, any>);
}

export async function manageSchoolSubscription(
  authUser: User,
  school: SchoolRecord,
  input: {
    action: SubscriptionHistoryEntry['action'];
    planName?: string;
    billingCycle?: 'Monthly' | 'Quarterly' | 'Yearly';
    planPrice?: number;
    discountPercent?: number;
    extendDays?: number;
    trialDays?: number;
    notes?: string;
  },
): Promise<void> {
  await saApiPost(authUser, `/schools/${school.id}/subscription`, input);
}

export async function listSubscriptionHistory(authUser: User, schoolId?: string): Promise<SubscriptionHistoryEntry[]> {
  if (isOwnerEmail(authUser.email, authUser) && getSuperAdminVaultToken()) {
    const res = await fetchSuperAdminSubscriptions(authUser);
    return (res.subHistory || []).filter((entry) => (!schoolId ? true : entry.schoolId === schoolId));
  }
  const ctx = await fetchPlatformContext(authUser, schoolId);
  return (ctx.subscriptionHistory || [])
    .filter((entry) => (!schoolId ? true : entry.schoolId === schoolId))
    .sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function listPayments(authUser: User): Promise<PlatformPayment[]> {
  if (isOwnerEmail(authUser.email, authUser) && getSuperAdminVaultToken()) {
    return fetchSuperAdminPayments(authUser);
  }
  const ctx = await fetchPlatformContext(authUser);
  return (ctx.payments || []).sort((a, b) => tsToIso(b.submittedAt).localeCompare(tsToIso(a.submittedAt)));
}

export async function submitPlatformPayment(
  authUser: User,
  school: SchoolRecord,
  payload: { amount: number; utr: string; paymentMode: string; planName: string; billingCycle: string; remarks?: string },
): Promise<PlatformPayment> {
  const res = await apiPost<{ payment: PlatformPayment }>(authUser, `/api/school/${school.id}/payments`, {
    planName: payload.planName,
    billingCycle: payload.billingCycle,
    amount: Number(payload.amount),
    utr: payload.utr.trim(),
    paymentMode: payload.paymentMode,
    remarks: payload.remarks || '',
    submittedByName: authUser.displayName || authUser.email,
    submittedByEmail: authUser.email,
  });
  return res.payment;
}

export async function recordPlatformPaymentOrInvoice(
  authUser: User,
  school: SchoolRecord,
  payload: {
    planName: string;
    billingCycle: 'Monthly' | 'Quarterly' | 'Yearly';
    amount: number;
    discountAmount?: number;
    utr: string;
    paymentMode: string;
    status: 'PENDING' | 'VERIFIED' | 'FAILED';
    remarks?: string;
    failureReason?: string;
  },
): Promise<PlatformPayment> {
  const res = await saApiPost<{ payment: PlatformPayment }>(authUser, '/payments', {
    schoolId: school.id,
    ...payload,
  });
  return res.payment;
}

export async function verifyPlatformPayment(
  authUser: User,
  payment: PlatformPayment,
  decision: 'VERIFIED' | 'REJECTED' | 'FAILED' | 'REFUNDED',
  reason?: string,
): Promise<void> {
  await saApiPost(authUser, `/payments/${payment.id}/decision`, {
    decision,
    ...(reason ? { reason } : {}),
  });
}

export async function reconcilePlatformPayment(authUser: User, payment: PlatformPayment): Promise<void> {
  await saApiPost(authUser, `/payments/${payment.id}/reconcile`, {});
}

export async function listSubscriptionPlans(authUser: User): Promise<SubscriptionPlan[]> {
  if (isOwnerEmail(authUser.email, authUser) && getSuperAdminVaultToken()) {
    return fetchSuperAdminPlans(authUser);
  }
  const ctx = await fetchPlatformContext(authUser);
  return (ctx.plans || [])
    .filter((p) => p.isActive !== false)
    .map((p) => enforceUnlimitedPlanPolicy(p))
    .sort((a, b) => a.price - b.price);
}

export async function saveSubscriptionPlan(
  plan: Omit<SubscriptionPlan, 'createdAt' | 'studentLimit'> & { studentLimit?: null; isNew?: boolean },
  authUser?: User,
): Promise<void> {
  const user = requireEffectiveAuthUser(authUser);
  const payload = enforceUnlimitedPlanPolicy({
    id: plan.id,
    name: plan.name.trim(),
    description: (plan.description || '').trim(),
    billingCycle: plan.billingCycle,
    price: Number(plan.price),
    studentLimit: null,
    trialDays: Math.max(0, Number(plan.trialDays || 0)),
    discountPercent: Math.min(100, Math.max(0, Number(plan.discountPercent || 0))),
    moduleAccess: plan.moduleAccess || ['*'],
    isActive: plan.isActive,
    isNew: plan.isNew,
  });
  await saApiPost(user, '/plans', payload);
}

export async function listPlatformNotifications(authUser: User, schoolId?: string): Promise<PlatformNotification[]> {
  if (!schoolId && isOwnerEmail(authUser.email, authUser) && getSuperAdminVaultToken()) {
    return fetchSuperAdminNotifications(authUser);
  }
  const ctx = await fetchPlatformContext(authUser, schoolId);
  return (ctx.notifications || [])
    .filter((n) => (!schoolId ? true : n.schoolId === schoolId))
    .sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function createNotification(
  authUser: User,
  input: {
    schoolId?: string;
    schoolName?: string;
    userEmail?: string;
    title: string;
    body: string;
    category: string;
    accessEmails: string[];
  },
): Promise<void> {
  await apiPost(authUser, '/api/platform/notifications', input);
}

export async function markNotificationRead(notificationId: string, authUser?: User): Promise<void> {
  const user = requireEffectiveAuthUser(authUser);
  if (isOwnerEmail(user.email, user) && getSuperAdminVaultToken()) {
    await saApiPost(user, `/notifications/${notificationId}/read`, {});
    return;
  }
  await apiPost(user, `/api/platform/notifications/${notificationId}/read`, {});
}

export async function listPlatformAuditLogs(authUser?: User): Promise<PlatformAuditLog[]> {
  const user = authUser || activeAuthUser;
  if (user && isOwnerEmail(user.email, user) && getSuperAdminVaultToken()) {
    return fetchSuperAdminAuditLogs(user);
  }
  return [];
}

export async function getPlatformSettings(authUser?: User): Promise<PlatformSettings | null> {
  const user = authUser || activeAuthUser;
  if (!user) return null;
  if (isOwnerEmail(user.email, user) && getSuperAdminVaultToken()) {
    return fetchSuperAdminSettings(user);
  }
  const ctx = await fetchPlatformContext(user);
  return ctx.settings || null;
}

export async function savePlatformSettings(authUser: User, settings: Partial<PlatformSettings>): Promise<void> {
  await saApiPost(authUser, '/settings', settings as Record<string, any>);
}

// ============================================================================
// SUPPORT TICKETS, ANNOUNCEMENTS & SUPER ADMIN SECURITY
// ============================================================================

export async function listSupportTickets(authUser: User, schoolId?: string): Promise<SupportTicket[]> {
  if (!schoolId && isOwnerEmail(authUser.email, authUser)) {
    const res = await saApiGet<{ tickets: SupportTicket[] }>(authUser, '/tickets');
    return res.tickets || [];
  }
  const ctx = await fetchPlatformContext(authUser, schoolId);
  return (ctx.tickets || [])
    .filter((t) => (!schoolId ? true : t.schoolId === schoolId))
    .sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function createSupportTicket(
  authUser: User,
  school: Pick<SchoolRecord, 'id' | 'name' | 'accessEmails' | 'primaryAdminEmail'>,
  input: {
    subject: string;
    description: string;
    category?: string;
    priority: SupportTicket['priority'];
    requesterName?: string;
    requesterEmail?: string;
  },
): Promise<SupportTicket> {
  const res = await apiPost<{ ticket: SupportTicket }>(authUser, `/api/school/${school.id}/support-tickets`, {
    subject: input.subject.trim().slice(0, 200),
    description: input.description.trim().slice(0, 2000),
    category: input.category || 'General Support',
    priority: input.priority || 'MEDIUM',
    requesterName: input.requesterName || authUser.displayName || 'School Admin',
    requesterEmail: normalizeEmail(input.requesterEmail || authUser.email || ''),
  });
  return res.ticket;
}

export async function updateSupportTicket(
  authUser: User,
  ticket: SupportTicket,
  patch: {
    status?: SupportTicket['status'];
    priority?: SupportTicket['priority'];
    assignedTo?: string;
    resolutionSummary?: string;
  },
): Promise<void> {
  await saApiPatch(authUser, `/tickets/${ticket.id}`, patch);
}

export async function listTicketInternalNotes(ticketId: string, authUser?: User): Promise<TicketInternalNote[]> {
  const user = authUser || activeAuthUser;
  if (user && isOwnerEmail(user.email, user)) {
    const res = await saApiGet<{ notes: TicketInternalNote[] }>(user, `/tickets/${ticketId}/notes`);
    return res.notes || [];
  }
  return [];
}

export async function addTicketInternalNote(
  authUser: User,
  ticketId: string,
  note: string,
): Promise<TicketInternalNote> {
  const res = await saApiPost<{ note: TicketInternalNote }>(authUser, `/tickets/${ticketId}/notes`, {
    note: note.trim(),
  });
  return res.note;
}

export async function listPlatformAnnouncements(authUser?: User): Promise<PlatformAnnouncement[]> {
  const user = authUser || activeAuthUser;
  if (!user) return [];
  if (isOwnerEmail(user.email, user) && getSuperAdminVaultToken()) {
    const res = await saApiGet<{ announcements: PlatformAnnouncement[] }>(user, '/announcements');
    return res.announcements || [];
  }
  const ctx = await fetchPlatformContext(user);
  return (ctx.announcements || []).sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function publishPlatformAnnouncement(
  authUser: User,
  _schools: SchoolRecord[],
  input: {
    title: string;
    body: string;
    severity: PlatformAnnouncement['severity'];
    targetScope: PlatformAnnouncement['targetScope'];
    targetSchoolId?: string;
  },
): Promise<void> {
  await saApiPost(authUser, '/announcements', input);
}

export async function togglePlatformAnnouncement(authUser: User, ann: PlatformAnnouncement, isActive: boolean): Promise<void> {
  await saApiPatch(authUser, `/announcements/${ann.id}`, { isActive });
}

export async function fetchSystemDiagnostics(authUser: User): Promise<SystemDiagnosticsSnapshot> {
  return apiGet<SystemDiagnosticsSnapshot>(authUser, '/api/system/diagnostics', { includeVaultToken: true });
}

export async function fetchSecuritySessions(authUser: User): Promise<{
  sessions: ServerSessionRecord[];
  loginHistory: ServerLoginHistoryEntry[];
}> {
  return apiGet(authUser, '/api/security/sessions', { includeVaultToken: true });
}

export async function revokeSecuritySession(authUser: User, target: { sessionId?: string; email?: string }): Promise<{ revokedCount: number }> {
  const res = await apiPost<{ revokedCount: number }>(
    authUser,
    '/api/security/sessions/revoke',
    target,
    { includeVaultToken: true },
  );
  await apiPost(authUser, '/api/platform/audit-logs', {
    action: 'SESSION_REVOKED',
    targetType: 'Session',
    targetId: target.sessionId || target.email || 'session',
    actorName: authUser.displayName || authUser.email || 'Super Admin',
    details: { revokedCount: res.revokedCount },
  }).catch(() => undefined);
  return res;
}

export async function registerServerSession(
  authUser: User,
  info: { email?: string; schoolId?: string; roleKey?: string; portalKind?: string },
): Promise<{ sessionId: string; accessToken: string; expiresAt: string }> {
  return apiPost(authUser, '/api/security/sessions/register', info);
}

export async function setupSuperAdminTotp(authUser: User): Promise<{ secret: string; otpauthUrl: string }> {
  return apiPost(authUser, '/api/security/totp/setup', {}, { includeVaultToken: true });
}

export async function verifySuperAdminTotp(authUser: User, secret: string, code: string): Promise<{ valid: boolean }> {
  return apiPost(authUser, '/api/security/totp/verify', { secret, code }, { includeVaultToken: true });
}

export async function getSuperAdminSecurityConfig(uid: string, authUser?: User): Promise<SuperAdminSecurityConfig | null> {
  try {
    const user = requireEffectiveAuthUser(authUser);
    const status = await getSuperAdminSecurityStatus(user);
    return {
      uid,
      email: user.email,
      totpEnabled: Boolean(status.totpEnabled),
    };
  } catch {
    return null;
  }
}

export async function saveSuperAdminSecurityConfig(
  authUser: User,
  config: { totpEnabled: boolean; totpSecret?: string | null; roleTitle?: string; permissions?: string[] },
): Promise<void> {
  await saApiPost(authUser, '/security/totp/config', config);
}

// ============================================================================
// MULTI-TENANT SCHOOL SUBCOLLECTION ENGINE (EXPRESS + POSTGRES)
// ============================================================================

export async function listSchoolSubcollection<T = Record<string, any>>(
  schoolId: string,
  subcollection: string,
  authUser: User,
): Promise<Array<SchoolEntityDoc<T>>> {
  const res = await schoolApiRequest<{ records: Array<SchoolEntityDoc<T>> }>(
    authUser,
    'GET',
    `/${schoolId}/records/${subcollection}`,
  );
  return (res.records || []).sort((a, b) => tsToIso(b.createdAt).localeCompare(tsToIso(a.createdAt)));
}

export async function createSchoolRecord<T extends Record<string, any>>(params: {
  schoolId: string;
  subcollection: string;
  recordType: string;
  payload: T;
  status?: string;
  userEmail?: string | null;
  authUser: User;
  customId?: string;
  extraAccessEmails?: string[];
  auditAction?: string;
  actorName?: string;
}): Promise<SchoolEntityDoc<T>> {
  const res = await schoolApiRequest<{ record: SchoolEntityDoc<T> }>(
    params.authUser,
    'POST',
    `/${params.schoolId}/records/${params.subcollection}`,
    {
      recordType: params.recordType,
      status: params.status || 'ACTIVE',
      userEmail: params.userEmail || null,
      customId: params.customId,
      payload: cleanPayload(params.payload),
      auditAction: params.auditAction,
      actorName: params.actorName,
    },
  );
  return res.record;
}

export async function updateSchoolRecord<T extends Record<string, any>>(params: {
  schoolId: string;
  subcollection: string;
  docId: string;
  payloadPatch?: Partial<T>;
  fullPayload?: T;
  status?: string;
  userEmail?: string | null;
  extraAccessEmails?: string[];
  authUser: User;
  auditAction?: string;
  actorName?: string;
}): Promise<void> {
  await schoolApiRequest(
    params.authUser,
    'PATCH',
    `/${params.schoolId}/records/${params.subcollection}/${params.docId}`,
    {
      ...(params.payloadPatch !== undefined ? { payloadPatch: cleanPayload(params.payloadPatch) } : {}),
      ...(params.fullPayload !== undefined ? { fullPayload: cleanPayload(params.fullPayload) } : {}),
      ...(params.status !== undefined ? { status: params.status } : {}),
      ...(params.userEmail !== undefined ? { userEmail: params.userEmail } : {}),
      ...(params.auditAction ? { auditAction: params.auditAction } : {}),
      ...(params.actorName ? { actorName: params.actorName } : {}),
    },
  );
}

export async function deleteSchoolRecord(params: {
  schoolId: string;
  subcollection: string;
  docId: string;
  authUser: User;
  actorName?: string;
}): Promise<void> {
  await schoolApiRequest(
    params.authUser,
    'DELETE',
    `/${params.schoolId}/records/${params.subcollection}/${params.docId}`,
  );
}

// ============================================================================
// PORTAL ACCESS RESOLVER & SUB-ACCOUNT CREDENTIAL LOGIN
// ============================================================================

export async function resolvePortalMemberships(
  authUser: User,
  portalKind: PortalKind,
  preferredSchoolId?: string,
): Promise<{
  schools: SchoolRecord[];
  sessions: PortalSession[];
}> {
  const email = normalizeEmail(authUser.email || '');
  const owner = isOwnerEmail(email, authUser);

  if (owner && preferredSchoolId) {
    const all = await listSchools(authUser);
    const school = all.find((s) => s.id === preferredSchoolId);
    if (!school) return { schools: [], sessions: [] };

    const membersDocs = await listSchoolSubcollection<SchoolMember>(school.id, 'members', authUser).catch(() => []);
    const matched = membersDocs.filter((m) => {
      const role = m.payload?.roleKey;
      if (!m.payload?.active) return false;
      if (portalKind === 'school') {
        return role === 'school_admin' || role === 'principal' || (m.payload?.permissions || []).includes('*');
      }
      return role !== 'parent';
    });

    if (matched.length > 0) {
      const m = matched[0];
      const p = m.payload;
      const deptIds = Array.isArray(p.departmentIds) && p.departmentIds.length
        ? p.departmentIds
        : p.departmentId
        ? [p.departmentId]
        : [];
      const deptNames = Array.isArray(p.departmentNames) && p.departmentNames.length
        ? p.departmentNames
        : p.departmentName
        ? [p.departmentName]
        : [];
      return {
        schools: [school],
        sessions: [
          {
            portal: portalKind,
            authUid: authUser.uid,
            authEmail: email,
            memberEmail: normalizeEmail(p.userEmail || ''),
            memberId: m.id,
            name: p.name,
            roleKey: p.roleKey,
            roleName: p.roleName || p.roleKey.replace(/_/g, ' '),
            schoolId: school.id,
            schoolName: school.name,
            schoolCode: school.code,
            departmentId: deptIds[0] || p.departmentId || null,
            departmentName: deptNames[0] || p.departmentName || null,
            departmentIds: deptIds,
            departmentNames: deptNames,
            assignedClassIds: Array.isArray(p.assignedClassIds) ? p.assignedClassIds : [],
            assignedClassNames: Array.isArray(p.assignedClassNames) ? p.assignedClassNames : [],
            canCreateSubordinates: Boolean(p.canCreateSubordinates),
            permissions: p.permissions || [],
            permissionMatrix: p.permissionMatrix || {},
            linkedStudentIds: p.linkedStudentIds || [],
            isPlatformOwner: true,
            isImpersonatedSubAccount: normalizeEmail(p.userEmail) !== email,
          },
        ],
      };
    }

    if (portalKind === 'school') {
      return {
        schools: [school],
        sessions: [
          {
            portal: 'school',
            authUid: authUser.uid,
            authEmail: email,
            memberEmail: email,
            memberId: `owner_${school.id}`,
            name: authUser.displayName || 'School Admin (Platform Owner)',
            roleKey: 'school_admin',
            roleName: 'School Admin (Platform Owner)',
            schoolId: school.id,
            schoolName: school.name,
            schoolCode: school.code,
            departmentId: null,
            departmentName: null,
            departmentIds: [],
            departmentNames: [],
            assignedClassIds: [],
            assignedClassNames: [],
            canCreateSubordinates: true,
            permissions: ['*'],
            permissionMatrix: DEFAULT_ROLE_TEMPLATES[0].matrix,
            linkedStudentIds: [],
            isPlatformOwner: true,
            isImpersonatedSubAccount: false,
          },
        ],
      };
    }
    return { schools: [], sessions: [] };
  }

  const token = await authUser.getIdToken(false);
  const current = await fetchCurrentAuthSession(token);
  if (current.session && current.school && (!preferredSchoolId || current.school.id === preferredSchoolId)) {
    return {
      schools: [current.school],
      sessions: [current.session],
    };
  }
  return { schools: [], sessions: [] };
}

export async function loginSchoolSubAccount(params: {
  authUser?: User;
  email: string;
  password: string;
  portalKind: PortalKind;
  schoolId?: string;
}): Promise<{ session: PortalSession; school: SchoolRecord }> {
  const kind = params.portalKind === 'school' ? 'school' : 'staff';
  const res = await loginWithPassword(params.email, params.password, kind, params.schoolId);
  if (!res.session || !res.school) {
    throw new Error('Unable to open school session.');
  }
  return { session: res.session, school: res.school };
}

export async function completeFirstLoginPasswordChange(params: {
  authUser: User;
  schoolId: string;
  memberId?: string;
  memberEmail?: string;
  currentPassword: string;
  newPassword: string;
  actorName?: string;
}): Promise<void> {
  await changeMyPassword(params.authUser, params.currentPassword, params.newPassword, params.schoolId);
}

// ============================================================================
// MEMBER + CREDENTIAL PROVISIONING & ACCESS UPDATES (RBAC ENFORCED)
// ============================================================================

export async function provisionSchoolMember(params: {
  schoolId: string;
  authUser: User;
  name: string;
  email: string;
  phone?: string;
  password: string;
  roleKey: string;
  roleName: string;
  departmentId?: string | null;
  departmentName?: string | null;
  departmentIds?: string[];
  departmentNames?: string[];
  assignedClassIds?: string[];
  assignedClassNames?: string[];
  managerId?: string | null;
  managerName?: string | null;
  canCreateSubordinates?: boolean;
  permissions: string[];
  permissionMatrix: ModulePermissionMap;
  linkedStudentIds?: string[];
  mustChangePassword?: boolean;
  actorName?: string;
}): Promise<SchoolMember> {
  const memberEmail = normalizeEmail(params.email);
  const deptIds = params.departmentIds?.length
    ? params.departmentIds
    : params.departmentId
    ? [params.departmentId]
    : [];
  const deptNames = params.departmentNames?.length
    ? params.departmentNames
    : params.departmentName
    ? [params.departmentName]
    : [];

  const res = await schoolApiRequest<{ memberId: string }>(
    params.authUser,
    'POST',
    `/${params.schoolId}/staff`,
    {
      name: params.name.trim(),
      email: memberEmail,
      phone: (params.phone || '').trim(),
      password: params.password,
      roleKey: params.roleKey,
      roleName: params.roleName,
      departmentId: deptIds[0] || params.departmentId || null,
      departmentName: deptNames[0] || params.departmentName || null,
      departmentIds: deptIds,
      departmentNames: deptNames,
      assignedClassIds: params.assignedClassIds || [],
      assignedClassNames: params.assignedClassNames || [],
      managerId: params.managerId || null,
      managerName: params.managerName || null,
      canCreateSubordinates: Boolean(params.canCreateSubordinates),
      permissions: params.permissions,
      permissionMatrix: params.permissionMatrix,
      linkedStudentIds: params.linkedStudentIds || [],
      createStaffRecord: false,
    },
  );
  return cleanPayload({
    id: res.memberId,
    schoolId: params.schoolId,
    userEmail: memberEmail,
    name: params.name.trim(),
    phone: (params.phone || '').trim(),
    roleKey: params.roleKey,
    roleName: params.roleName,
    departmentId: deptIds[0] || params.departmentId || null,
    departmentName: deptNames[0] || params.departmentName || null,
    departmentIds: deptIds,
    departmentNames: deptNames,
    assignedClassIds: params.assignedClassIds || [],
    assignedClassNames: params.assignedClassNames || [],
    managerId: params.managerId || null,
    managerName: params.managerName || null,
    canCreateSubordinates: Boolean(params.canCreateSubordinates),
    permissions: params.permissions,
    permissionMatrix: params.permissionMatrix,
    active: true,
    mustChangePassword: params.mustChangePassword !== undefined ? params.mustChangePassword : true,
    lastLoginAt: null,
    linkedStudentIds: params.linkedStudentIds || [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

export async function resetStaffPasswordByAdmin(
  authUser: User,
  schoolId: string,
  targetId: string,
  newPassword?: string,
): Promise<{ success: boolean; email: string; tempPassword: string; mustChangePassword: boolean }> {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/staff/${targetId}/reset-password`, {
    ...(newPassword ? { newPassword } : {}),
  });
}

export async function resetMemberCredentials(params: {
  schoolId: string;
  authUser: User;
  memberId: string;
  memberEmail: string;
  newPassword?: string;
  actorName?: string;
}): Promise<{ tempPassword: string; email: string }> {
  return resetStaffPasswordByAdmin(
    params.authUser,
    params.schoolId,
    params.memberId,
    params.newPassword,
  );
}

export async function resetSchoolAdminCredentialsBySuperAdmin(
  authUser: User,
  school: SchoolRecord,
  options?: { newPassword?: string; memberId?: string; adminEmail?: string },
): Promise<{ tempPassword: string; email: string }> {
  return saApiPost<{ tempPassword: string; email: string }>(
    authUser,
    `/schools/${school.id}/reset-admin-password`,
    options || {},
  );
}

export async function updateSchoolAdminAccountStatus(
  authUser: User,
  params: { school: SchoolRecord; memberId: string; adminEmail: string; active: boolean },
): Promise<void> {
  await saApiPatch(authUser, `/schools/${params.school.id}/admin-status`, {
    memberId: params.memberId,
    adminEmail: params.adminEmail,
    active: params.active,
  });
}

export async function listSchoolAdminRosterForSuperAdmin(
  authUser: User,
  _schools: SchoolRecord[],
): Promise<
  Array<{
    school: SchoolRecord;
    memberId: string;
    name: string;
    email: string;
    phone: string;
    roleName: string;
    active: boolean;
    mustChangePassword: boolean;
    lastLoginAt: string | null;
    createdAt: string;
  }>
> {
  const res = await saApiGet<{ roster: any[] }>(authUser, '/admin-roster');
  return res.roster;
}

// ============================================================================
// SESSION PROMOTION & TRANSFER CERTIFICATE (TC) LIFECYCLE APIS
// ============================================================================

export async function promoteStudentsSession(
  authUser: User,
  schoolId: string,
  body: {
    fromSession: string;
    toSession: string;
    autoAssignFees?: boolean;
    items: Array<{
      studentId: string;
      outcome: 'PASS' | 'FAIL' | 'GRADUATE';
      targetClassId?: string;
      targetSection?: string;
      discount?: number;
      remarks?: string;
    }>;
  },
): Promise<{
  success: boolean;
  fromSession: string;
  toSession: string;
  processedCount: number;
  results: Array<{
    studentId: string;
    studentName: string;
    outcome: string;
    nextClassName: string;
    feeAssigned: number;
  }>;
}> {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/students/promote`, body as Record<string, any>);
}

export async function issueStudentTransferCertificate(
  authUser: User,
  schoolId: string,
  studentId: string,
  body: {
    tcNumber?: string;
    issueDate: string;
    dateOfLeaving?: string;
    reason: string;
    conduct?: string;
    remarks?: string;
    motherName?: string;
    dob?: string;
    academicSession?: string;
  },
): Promise<{
  success: boolean;
  tcNumber: string;
  tcRecordId: string;
  pendingDues: number;
  vacatedHostelCount: number;
  cancelledTransportCount: number;
  student: SchoolEntityDoc<any>;
}> {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/students/${studentId}/issue-tc`, body as Record<string, any>);
}

// ============================================================================
// REAL SCHOOL DASHBOARD ANALYTICS & CASHFLOW
// ============================================================================

export async function computeSchoolDashboard(
  schoolId: string,
  authUser: User,
  enabledModules?: string[] | null,
) {
  const safeList = (subcollection: string) => {
    if (enabledModules && !checkSubcollectionEntitlement(subcollection, enabledModules).allowed) {
      return Promise.resolve([] as Array<SchoolEntityDoc<any>>);
    }
    return listSchoolSubcollection(schoolId, subcollection, authUser).catch((err) => {
      if (err instanceof ModuleDisabledError) return [];
      throw err;
    });
  };

  const [
    students,
    staff,
    classes,
    departments,
    attendance,
    staffAttendance,
    fees,
    ledger,
    approvals,
    overtime,
    leaves,
    refunds,
    buses,
    transportAssignments,
    transportMaintenance,
    hostelRooms,
    hostelAllocations,
    messPurchases,
    inventory,
    salaryRuns,
    fundExpenses,
    tasks,
    documents,
    audits,
  ] = await Promise.all([
    safeList('students'),
    safeList('staff'),
    safeList('classes'),
    safeList('departments'),
    safeList('attendance'),
    safeList('staff_attendance'),
    safeList('fees'),
    safeList('ledger_entries'),
    safeList('approvals'),
    safeList('overtime_entries'),
    safeList('leave_requests'),
    safeList('fee_refunds'),
    safeList('buses'),
    safeList('transport_assignments'),
    safeList('transport_maintenance'),
    safeList('hostel_rooms'),
    safeList('hostel_allocations'),
    safeList('mess_purchases'),
    safeList('inventory_items'),
    safeList('salary_runs'),
    safeList('fund_expenses'),
    safeList('tasks'),
    safeList('documents'),
    safeList('school_audit_logs'),
  ]);

  const activeStudents = students.filter(
    (s) => s.status !== 'ARCHIVED' && s.status !== 'TRANSFERRED' && s.status !== 'ALUMNI',
  );
  const activeStaff = staff.filter((s) => s.status === 'ACTIVE');
  const teachers = activeStaff.filter(
    (s) =>
      String(s.payload?.roleKey || s.payload?.category || '').toLowerCase().includes('teacher') ||
      Boolean(s.payload?.isTeacher),
  );

  const today = new Date().toISOString().slice(0, 10);
  const todayAtt = attendance.filter((a) => a.payload?.date === today);
  const presentToday = todayAtt.filter((a) => a.payload?.status === 'present').length;
  const absentToday = todayAtt.filter((a) => a.payload?.status === 'absent').length;
  const lateToday = todayAtt.filter((a) => a.payload?.status === 'late').length;

  const todayStaffAtt = staffAttendance.filter((a) => !isAttendanceMetaRecord(a) && a.payload?.date === today);
  const staffPresent = todayStaffAtt.filter((a) => a.payload?.status === 'present').length;
  const staffAbsent = todayStaffAtt.filter((a) => a.payload?.status === 'absent').length;
  const staffLate = todayStaffAtt.filter((a) => a.payload?.status === 'late').length;

  const feesCollected = fees.reduce((sum, f) => sum + Number(f.payload?.paidAmount || 0), 0);
  const totalFeesBilled = fees.reduce((sum, f) => sum + Number(f.payload?.amount || 0), 0);
  const pendingFees = Math.max(0, totalFeesBilled - feesCollected);

  const incomeTotal = ledger
    .filter((l) => l.payload?.entryType === 'INCOME')
    .reduce((sum, l) => sum + Number(l.payload?.amount || 0), 0);
  const ledgerExpenseTotal = ledger
    .filter((l) => l.payload?.entryType === 'EXPENSE')
    .reduce((sum, l) => sum + Number(l.payload?.amount || 0), 0);

  const transportSpend = transportMaintenance.reduce((sum, m) => sum + Number(m.payload?.cost || 0), 0);
  const messSpend = messPurchases.reduce((sum, m) => sum + Number(m.payload?.amount || 0), 0);
  const fundDisbursed = fundExpenses.reduce((sum, e) => sum + Number(e.payload?.amount || 0), 0);
  const payrollDisbursed = salaryRuns
    .filter((r) => r.status === 'PAID' || r.status === 'APPROVED')
    .reduce((sum, r) => sum + Number(r.payload?.totalNet || 0), 0);

  const totalMoneyIn = incomeTotal > 0 ? Math.max(feesCollected, incomeTotal) : feesCollected;
  const totalMoneyOut = Math.max(ledgerExpenseTotal, payrollDisbursed + fundDisbursed + transportSpend + messSpend);

  const pendingApprovalCount =
    approvals.filter((a) => a.status === 'PENDING').length +
    overtime.filter((o) => o.status === 'PENDING').length +
    leaves.filter((l) => l.status === 'PENDING').length +
    refunds.filter((r) => r.status === 'PENDING').length;

  const activeRawDepts = departments.filter((d) => d.status === 'ACTIVE');
  const activeDepartments = enabledModules
    ? filterDepartmentsByEnabledModules(activeRawDepts, enabledModules)
    : activeRawDepts;
  const departmentBudgets = activeDepartments.map((d) => {
    const budget = Number(d.payload?.budget || 0);
    const deptName = String(d.payload?.name || 'Department');
    const deptFundSpend = fundExpenses
      .filter(
        (e) =>
          e.payload?.departmentId === d.id ||
          String(e.payload?.departmentName || '').toLowerCase() === deptName.toLowerCase(),
      )
      .reduce((sum, e) => sum + Number(e.payload?.amount || 0), 0);
    const deptLedgerSpend = ledger
      .filter(
        (l) =>
          l.payload?.entryType === 'EXPENSE' &&
          (l.payload?.departmentId === d.id ||
            String(l.payload?.departmentName || l.payload?.category || '').toLowerCase() === deptName.toLowerCase()),
      )
      .reduce((sum, l) => sum + Number(l.payload?.amount || 0), 0);
    const spent = Math.max(deptFundSpend, deptLedgerSpend);
    return {
      id: d.id,
      name: deptName,
      code: String(d.payload?.code || ''),
      budget,
      spent,
      remaining: Math.max(0, budget - spent),
      utilization: budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0,
    };
  });
  const totalAllocatedBudget = departmentBudgets.reduce((sum, d) => sum + d.budget, 0);
  const totalDeptBudgetSpent = departmentBudgets.reduce((sum, d) => sum + d.spent, 0);
  const availableBudget =
    totalAllocatedBudget > 0
      ? Math.max(0, totalAllocatedBudget - Math.max(totalDeptBudgetSpent, fundDisbursed))
      : 0;

  const deptCounts = new Map<string, number>();
  for (const s of activeStaff) {
    const names: string[] = Array.isArray(s.payload?.departmentNames) && s.payload.departmentNames.length
      ? s.payload.departmentNames
      : [s.payload?.departmentName || 'General'];
    for (const dName of names) {
      const cleanName = dName || 'General';
      if (enabledModules) {
        const reqs = getDepartmentRequiredModules({ name: cleanName });
        if (reqs.some((m) => !isModuleEnabledInList(enabledModules, m))) continue;
      }
      deptCounts.set(cleanName, (deptCounts.get(cleanName) || 0) + 1);
    }
  }
  const staffByDepartment = Array.from(deptCounts.entries()).map(([department, count]) => ({
    department,
    count,
  }));

  const monthBuckets = new Map<string, { monthKey: string; label: string; income: number; expenses: number }>();
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString('en-IN', { month: 'short' });
    monthBuckets.set(key, { monthKey: key, label, income: 0, expenses: 0 });
  }
  for (const entry of ledger) {
    const dateStr = String(entry.payload?.entryDate || tsToIso(entry.createdAt)).slice(0, 7);
    const bucket = monthBuckets.get(dateStr);
    if (!bucket) continue;
    if (entry.payload?.entryType === 'INCOME') bucket.income += Number(entry.payload?.amount || 0);
    if (entry.payload?.entryType === 'EXPENSE') bucket.expenses += Number(entry.payload?.amount || 0);
  }

  const activeBuses = buses.filter((b) => b.status === 'ACTIVE').length;
  const activeRooms = hostelRooms.filter((r) => r.status === 'ACTIVE');
  const bedCapacity = activeRooms.reduce((s, r) => s + Number(r.payload?.capacity || 0), 0);
  const occupiedBeds = hostelAllocations.filter((a) => a.status === 'ACTIVE').length;
  const lowStockItems = inventory.filter((item) => Number(item.payload?.currentStock || 0) <= Number(item.payload?.minStock || 5));

  const doneTasks = tasks.filter((t) => t.status === 'COMPLETED').length;
  const overdueTasks = tasks.filter((t) => t.status !== 'COMPLETED' && t.payload?.dueDate && t.payload.dueDate < today).length;

  return {
    studentsCount: activeStudents.length,
    staffCount: activeStaff.length,
    teachersCount: teachers.length,
    nonTeachingCount: Math.max(0, activeStaff.length - teachers.length),
    classesCount: classes.length,
    departmentsCount: activeDepartments.length,
    departments: activeDepartments,
    departmentBudgets,
    totalAllocatedBudget,
    availableBudget,
    attendance: {
      marked: todayAtt.length > 0,
      totalMarked: todayAtt.length,
      present: presentToday,
      absent: absentToday,
      late: lateToday,
      rate: todayAtt.length ? Math.round(((presentToday + lateToday) / todayAtt.length) * 100) : null,
    },
    staffAttendance: {
      present: staffPresent,
      absent: staffAbsent,
      late: staffLate,
    },
    feesCollected: totalMoneyIn,
    pendingFees,
    expenses: totalMoneyOut,
    financeBreakdown: {
      totalMoneyIn,
      totalMoneyOut,
      netSurplus: totalMoneyIn - totalMoneyOut,
      payrollDisbursed,
      transportSpend,
      messSpend,
      fundDisbursed,
    },
    pendingApprovals: pendingApprovalCount,
    staffByDepartment,
    cashflowSeries: Array.from(monthBuckets.values()),
    transport: {
      activeBuses,
      totalBuses: buses.length,
      assignedStudents: transportAssignments.filter((t) => t.status === 'ACTIVE').length,
      maintenanceSpend: transportSpend,
    },
    hostel: {
      activeRooms: activeRooms.length,
      occupiedBeds,
      bedCapacity,
      messSpend,
    },
    inventory: {
      totalItems: inventory.length,
      lowStockCount: lowStockItems.length,
    },
    tasks: {
      total: tasks.length,
      completed: doneTasks,
      overdue: overdueTasks,
      rate: tasks.length ? Math.round((doneTasks / tasks.length) * 100) : 0,
    },
    recentDocuments: documents.slice(0, 5),
    recentAudits: audits.slice(0, 8),
    pendingAlertItems: [
      ...overtime.filter((o) => o.status === 'PENDING').map((o) => ({ id: o.id, kind: 'Overtime', label: `${o.payload?.staffName || 'Staff'} · ${o.payload?.hours || 0}h`, createdAt: tsToIso(o.createdAt) })),
      ...leaves.filter((l) => l.status === 'PENDING').map((l) => ({ id: l.id, kind: 'Leave', label: `${l.payload?.staffName || 'Staff'} · ${l.payload?.fromDate}`, createdAt: tsToIso(l.createdAt) })),
      ...refunds.filter((r) => r.status === 'PENDING').map((r) => ({ id: r.id, kind: 'Fee Refund', label: `${r.payload?.studentName || 'Student'} · ₹${r.payload?.amount || 0}`, createdAt: tsToIso(r.createdAt) })),
    ].slice(0, 6),
  };
}

export async function getSchoolOverviewCounts(schoolId: string, authUser: User) {
  if (isOwnerEmail(authUser.email, authUser)) {
    return saApiGet(authUser, `/schools/${schoolId}/overview`);
  }
  const summary = await computeSchoolDashboard(schoolId, authUser);
  const [students, staff, fees, transport, hostel, expenses, documents] = await Promise.all([
    listSchoolSubcollection(schoolId, 'students', authUser),
    listSchoolSubcollection(schoolId, 'staff', authUser),
    listSchoolSubcollection(schoolId, 'fees', authUser),
    listSchoolSubcollection(schoolId, 'buses', authUser),
    listSchoolSubcollection(schoolId, 'hostel_rooms', authUser),
    listSchoolSubcollection(schoolId, 'fund_expenses', authUser),
    listSchoolSubcollection(schoolId, 'documents', authUser),
  ]);
  return {
    summary,
    students,
    staff,
    fees,
    transport,
    hostel,
    expenses,
    documents,
  };
}

export async function getSchoolModuleConfig(
  school: Pick<SchoolRecord, 'id' | 'planName'>,
  authUser: User,
): Promise<{
  planAllowed: string[];
  enabledModules: string[];
  hasExplicitSettings: boolean;
}> {
  try {
    const ent = await fetchSchoolEntitlements(authUser, school.id);
    return {
      planAllowed: [...DEFAULT_ENABLED_MODULE_KEYS],
      enabledModules: ent.enabledModules,
      hasExplicitSettings: true,
    };
  } catch {
    return {
      planAllowed: [...DEFAULT_ENABLED_MODULE_KEYS],
      enabledModules: [...DEFAULT_ENABLED_MODULE_KEYS],
      hasExplicitSettings: false,
    };
  }
}

export async function saveSchoolModuleConfig(
  schoolId: string,
  authUser: User,
  enabledModules: string[],
  actorName?: string,
): Promise<void> {
  if (isOwnerEmail(authUser.email, authUser)) {
    await updateSchoolModulesAdmin(
      authUser,
      schoolId,
      enabledModules,
      actorName ? `Updated by ${actorName}` : 'Updated by Super Admin',
    );
    return;
  }
  throw new Error('Only Super Admin can enable or disable school modules.');
}

// ============================================================================
// COMPLETE ADD EMPLOYEE, DRAFTS, DOCUMENTS & SALARY REVISION API WRAPPERS
// ============================================================================

export interface CreateOrUpdateEmployeePayload {
  personal: {
    employeeCode?: string;
    name: string;
    fatherName?: string;
    motherName?: string;
    profilePhoto?: string;
    dob?: string;
    gender?: string;
    mobile: string;
    alternateMobile?: string;
    email: string;
    address?: string;
    city?: string;
    district?: string;
    state?: string;
    pinCode?: string;
    bloodGroup?: string;
    maritalStatus?: string;
    emergencyContact?: string;
    password?: string;
  };
  job: {
    departmentId?: string | null;
    departmentName?: string | null;
    departmentIds?: string[];
    departmentNames?: string[];
    designation?: string;
    roleKey?: string;
    roleName?: string;
    joiningDate?: string;
    employmentType?: EmploymentType;
    managerId?: string | null;
    managerName?: string | null;
    workLocation?: string;
    shift?: string;
    employeeStatus?: EmployeeStatus;
    jobRemarks?: string;
    assignedClassIds?: string[];
    assignedClassNames?: string[];
    subjects?: string;
    permissions?: string[];
    permissionMatrix?: ModulePermissionMap;
    custom?: Record<string, any>;
  };
  education?: EmployeeEducationRecord[];
  experience?: EmployeeExperienceRecord[];
  documents?: Array<{
    id?: string;
    categoryKey: string;
    categoryLabel: string;
    customCategory?: string;
    fileName: string;
    mimeType: string;
    dataUrl: string;
    verificationStatus?: DocumentVerificationStatus;
    verificationNotes?: string;
  }>;
  bankDetails?: Partial<EmployeeBankDetails>;
  salaryDetails?: {
    basicSalary: number;
    allowances: SalaryComponentItem[];
    deductions: SalaryComponentItem[];
    overtimeHourlyRate?: number;
    effectiveFrom?: string;
    reason?: string;
  };
  draftId?: string;
}

export async function fetchNextEmployeeCode(authUser: User, schoolId: string): Promise<string> {
  const res = await schoolApiRequest<{ employeeCode: string }>(
    authUser,
    'GET',
    `/${schoolId}/employees/next-code`,
  );
  return res.employeeCode;
}

export async function listEmployeeDrafts(authUser: User, schoolId: string): Promise<EmployeeDraft[]> {
  const res = await schoolApiRequest<{ drafts: EmployeeDraft[] }>(
    authUser,
    'GET',
    `/${schoolId}/employees/drafts`,
  );
  return res.drafts || [];
}

export async function saveEmployeeDraft(
  authUser: User,
  schoolId: string,
  payload: { draftId?: string; activeTab: number; draftTitle?: string; data: Record<string, any> },
): Promise<EmployeeDraft> {
  const res = await schoolApiRequest<{ draft: EmployeeDraft }>(
    authUser,
    'POST',
    `/${schoolId}/employees/drafts`,
    payload,
  );
  return res.draft;
}

export async function deleteEmployeeDraft(authUser: User, schoolId: string, draftId: string): Promise<void> {
  await schoolApiRequest(authUser, 'DELETE', `/${schoolId}/employees/drafts/${draftId}`);
}

export async function createCompleteEmployee(
  authUser: User,
  schoolId: string,
  body: CreateOrUpdateEmployeePayload,
): Promise<{ staffId: string; memberId: string; employeeCode: string; warning?: string }> {
  return schoolApiRequest<{ staffId: string; memberId: string; employeeCode: string; warning?: string }>(
    authUser,
    'POST',
    `/${schoolId}/employees`,
    cleanPayload(body) as Record<string, any>,
  );
}

export async function fetchCompleteEmployeeProfile(
  authUser: User,
  schoolId: string,
  employeeId: string,
): Promise<CompleteEmployeeBundle> {
  return schoolApiRequest<CompleteEmployeeBundle>(
    authUser,
    'GET',
    `/${schoolId}/employees/${employeeId}`,
  );
}

export async function updateCompleteEmployee(
  authUser: User,
  schoolId: string,
  employeeId: string,
  body: {
    personal?: Partial<CreateOrUpdateEmployeePayload['personal']>;
    job?: Partial<CreateOrUpdateEmployeePayload['job']>;
    education?: EmployeeEducationRecord[];
    experience?: EmployeeExperienceRecord[];
    bankDetails?: Partial<EmployeeBankDetails>;
  },
): Promise<void> {
  await schoolApiRequest(
    authUser,
    'PATCH',
    `/${schoolId}/employees/${employeeId}`,
    cleanPayload(body) as Record<string, any>,
  );
}

export async function updateEmployeeLifecycleStatus(
  authUser: User,
  schoolId: string,
  employeeId: string,
  employeeStatus: EmployeeStatus,
): Promise<void> {
  await schoolApiRequest(
    authUser,
    'PATCH',
    `/${schoolId}/employees/${employeeId}/status`,
    { employeeStatus },
  );
}

export async function uploadEmployeeDocument(
  authUser: User,
  schoolId: string,
  employeeId: string,
  docInput: {
    categoryKey: string;
    categoryLabel: string;
    customCategory?: string;
    fileName: string;
    mimeType: string;
    dataUrl: string;
    verificationStatus?: DocumentVerificationStatus;
    verificationNotes?: string;
  },
): Promise<EmployeeDocumentRecord> {
  const res = await schoolApiRequest<{ document: EmployeeDocumentRecord }>(
    authUser,
    'POST',
    `/${schoolId}/employees/${employeeId}/documents`,
    cleanPayload(docInput) as Record<string, any>,
  );
  return res.document;
}

export async function updateEmployeeDocument(
  authUser: User,
  schoolId: string,
  employeeId: string,
  docId: string,
  patch: {
    fileName?: string;
    mimeType?: string;
    dataUrl?: string;
    verificationStatus?: DocumentVerificationStatus;
    verificationNotes?: string;
    categoryLabel?: string;
  },
): Promise<EmployeeDocumentRecord> {
  const res = await schoolApiRequest<{ document: EmployeeDocumentRecord }>(
    authUser,
    'PATCH',
    `/${schoolId}/employees/${employeeId}/documents/${docId}`,
    cleanPayload(patch) as Record<string, any>,
  );
  return res.document;
}

export async function deleteEmployeeDocument(
  authUser: User,
  schoolId: string,
  employeeId: string,
  docId: string,
): Promise<void> {
  await schoolApiRequest(
    authUser,
    'DELETE',
    `/${schoolId}/employees/${employeeId}/documents/${docId}`,
  );
}

export async function submitEmployeeSalaryRevision(
  authUser: User,
  schoolId: string,
  employeeId: string,
  revisionInput: {
    basicSalary: number;
    allowances: SalaryComponentItem[];
    deductions: SalaryComponentItem[];
    overtimeHourlyRate?: number;
    effectiveFrom?: string;
    reason?: string;
  },
): Promise<{ salaryStructure: EmployeeSalaryStructure; revision: EmployeeSalaryRevision }> {
  return schoolApiRequest<{ salaryStructure: EmployeeSalaryStructure; revision: EmployeeSalaryRevision }>(
    authUser,
    'POST',
    `/${schoolId}/employees/${employeeId}/salary-revision`,
    cleanPayload(revisionInput) as Record<string, any>,
  );
}

// ============================================================================
// EMPLOYEE ATTENDANCE MODULE API WRAPPERS
// ============================================================================

export async function fetchAttendanceDashboard(
  authUser: User,
  schoolId: string,
  params: { date: string; departmentId?: string },
) {
  const qs = new URLSearchParams({ date: params.date });
  if (params.departmentId) qs.set('departmentId', params.departmentId);
  return schoolApiRequest(authUser, 'GET', `/${schoolId}/attendance/dashboard?${qs.toString()}`);
}

export async function fetchDailyAttendanceSheet(
  authUser: User,
  schoolId: string,
  params: {
    date: string;
    departmentId?: string;
    designation?: string;
    shift?: string;
    status?: string;
    employeeId?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  },
) {
  const qs = new URLSearchParams({ date: params.date });
  if (params.departmentId) qs.set('departmentId', params.departmentId);
  if (params.designation) qs.set('designation', params.designation);
  if (params.shift) qs.set('shift', params.shift);
  if (params.status) qs.set('status', params.status);
  if (params.employeeId) qs.set('employeeId', params.employeeId);
  if (params.search) qs.set('search', params.search);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  return schoolApiRequest(authUser, 'GET', `/${schoolId}/attendance/daily?${qs.toString()}`);
}

export async function markAttendanceBatch(
  authUser: User,
  schoolId: string,
  body: {
    date: string;
    mode?: 'DRAFT' | 'SUBMITTED' | 'APPROVE_AND_LOCK' | 'FINALIZED';
    editReason?: string;
    bulkAction?: string;
    entries: Array<{
      staffId: string;
      status: string;
      inTime?: string;
      outTime?: string;
      shift?: string;
      shiftStart?: string;
      shiftEnd?: string;
      breakMinutes?: number;
      isOvernightShift?: boolean;
      isLate?: boolean;
      leaveType?: string;
      remarks?: string;
      overrideHoliday?: boolean;
    }>;
  },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/mark`, cleanPayload(body) as Record<string, any>);
}

export async function transitionAttendanceWorkflow(
  authUser: User,
  schoolId: string,
  body: {
    scope: 'DAY' | 'MONTH';
    date?: string;
    monthLabel?: string;
    action: 'DRAFT' | 'SUBMIT' | 'APPROVE' | 'RETURN' | 'FINALIZE' | 'LOCK' | 'SELF_APPROVE_LOCK' | 'REOPEN' | 'UNLOCK';
    reason?: string;
    pin?: string;
  },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/workflow`, cleanPayload(body) as Record<string, any>);
}

export async function fetchAttendanceSecurityStatus(authUser: User, schoolId: string) {
  return schoolApiRequest<{
    pinConfigured: boolean;
    updatedAt: string | null;
    updatedBy: string | null;
    isSuperAdmin: boolean;
  }>(authUser, 'GET', `/${schoolId}/attendance/security-status`);
}

export async function setupAttendanceUnlockPin(
  authUser: User,
  schoolId: string,
  body: { pin: string; currentPin?: string },
) {
  return schoolApiRequest<{ success: boolean; pinConfigured: boolean; updatedAt: string }>(
    authUser,
    'POST',
    `/${schoolId}/attendance/pin`,
    cleanPayload(body) as Record<string, any>,
  );
}

export async function fetchPendingAttendanceApprovals(authUser: User, schoolId: string) {
  return schoolApiRequest<{
    pendingCount: number;
    pending: Array<any>;
    approved: Array<any>;
    returned: Array<any>;
    locked: Array<any>;
    unlocked: Array<any>;
    allWorkflows: Array<any>;
    pinConfigured: boolean;
    permissions: Record<string, boolean>;
  }>(authUser, 'GET', `/${schoolId}/attendance/pending-approvals`);
}

export async function fetchAttendanceDayDetails(authUser: User, schoolId: string, date: string) {
  const qs = new URLSearchParams({ date });
  return schoolApiRequest<{
    date: string;
    workflowState: string;
    dayWorkflow: any;
    summary: any;
    departmentSummaries: Array<any>;
    rows: Array<any>;
    snapshots: Array<SchoolEntityDoc<any>>;
    auditLogs: Array<SchoolEntityDoc<any>>;
    pinConfigured: boolean;
    monthPayrollStatus: {
      monthLabel: string;
      hasRuns: boolean;
      hasPaidRun: boolean;
      recomputeRequired: boolean;
      runCount: number;
    };
    permissions: Record<string, boolean>;
  }>(authUser, 'GET', `/${schoolId}/attendance/day-details?${qs.toString()}`);
}

export async function approveAttendanceDay(
  authUser: User,
  schoolId: string,
  body: { date: string; remarks?: string },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/approve`, cleanPayload(body) as Record<string, any>);
}

export async function returnAttendanceDay(
  authUser: User,
  schoolId: string,
  body: { date: string; reason: string },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/return`, cleanPayload(body) as Record<string, any>);
}

export async function lockAttendanceDay(
  authUser: User,
  schoolId: string,
  body: { date: string; selfApprove?: boolean; remarks?: string },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/lock`, cleanPayload(body) as Record<string, any>);
}

export async function unlockAttendanceDay(
  authUser: User,
  schoolId: string,
  body: { date: string; reason: string; pin: string },
) {
  return schoolApiRequest(authUser, 'POST', `/${schoolId}/attendance/unlock`, cleanPayload(body) as Record<string, any>);
}

export async function recalculateUnlockedPayroll(
  authUser: User,
  schoolId: string,
  body: { monthLabel: string; reason?: string },
) {
  return schoolApiRequest<{
    success: boolean;
    monthLabel: string;
    updatedItemsCount: number;
    paidVarianceFlaggedCount: number;
  }>(authUser, 'POST', `/${schoolId}/payroll/recalculate-unlocked`, cleanPayload(body) as Record<string, any>);
}

export async function fetchAttendanceReportData(
  authUser: User,
  schoolId: string,
  params: {
    type: string;
    date?: string;
    month?: string;
    departmentId?: string;
    employeeId?: string;
  },
): Promise<{
  title: string;
  periodLabel: string;
  summaryItems: Array<{ label: string; value: string | number }>;
  headers: string[];
  rows: Array<Array<unknown>>;
}> {
  const qs = new URLSearchParams({ type: params.type });
  if (params.date) qs.set('date', params.date);
  if (params.month) qs.set('month', params.month);
  if (params.departmentId) qs.set('departmentId', params.departmentId);
  if (params.employeeId) qs.set('employeeId', params.employeeId);
  return schoolApiRequest(authUser, 'GET', `/${schoolId}/attendance/reports?${qs.toString()}`);
}

export async function fetchAttendanceAuditLogs(
  authUser: User,
  schoolId: string,
  params?: { date?: string; month?: string },
) {
  const qs = new URLSearchParams();
  if (params?.date) qs.set('date', params.date);
  if (params?.month) qs.set('month', params.month);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return schoolApiRequest<{ records: Array<SchoolEntityDoc<any>> }>(
    authUser,
    'GET',
    `/${schoolId}/attendance/audit-logs${suffix}`,
  );
}


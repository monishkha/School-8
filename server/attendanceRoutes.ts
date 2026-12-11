import crypto from 'crypto';
import express, { Response } from 'express';
import { z } from 'zod';
import { CommitWriteOp, fsCommit, fsGetDoc, fsListCollection } from './firestoreRest.ts';
import type { AuthenticatedRequest, SharedSchoolContext } from './employeeRoutes.ts';
import {
  ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
  ATTENDANCE_FINALIZATION_RECORD_TYPE,
  ATTENDANCE_SNAPSHOT_RECORD_TYPE,
  calculateDetailedAttendanceMetrics,
  computeMonthlyEmployeeSummaries,
  DayAttendanceWorkflowRecord,
  DayAttendanceWorkflowState,
  DayWorkflowDepartmentSummary,
  DayWorkflowSummarySnapshot,
  extractCalendarDataFromEvents,
  extractDayWorkflows,
  extractMonthlyFinalizations,
  getPreviousWorkingDate,
  isAttendanceMetaRecord,
  isWorkflowEditableByHr,
  normalizeStatusValue,
  normalizeWorkflowState,
  resolveCalendarDay,
  validateAttendanceTimeRequirements,
} from '../src/lib/attendanceEngine.ts';
import { computeMonthlyPayslip } from '../src/lib/payrollCalculator.ts';
import { hasEffectiveModulePermission, isModuleEnabledInList } from '../src/lib/moduleCatalog.ts';
import { isHrRoleSession, SchoolEntityDoc } from '../src/lib/types.ts';

export interface AttendanceRouterHelpers {
  resolveContext: (
    req: AuthenticatedRequest,
    schoolId: string,
  ) => Promise<{
    errorStatus?: number;
    errorBody?: Record<string, any>;
    ctx?: SharedSchoolContext;
  }>;
  rejectModuleDisabled: (res: Response, moduleKey: string, customMessage?: string) => any;
  recordServerError: (path: string, message: string) => void;
}

export type AttendanceActionType =
  | 'view'
  | 'mark'
  | 'edit'
  | 'submit'
  | 'approve'
  | 'return'
  | 'finalize'
  | 'lock'
  | 'self_approve_lock'
  | 'reopen'
  | 'unlock'
  | 'pin_manage'
  | 'export'
  | 'audit_view';

export interface AttendanceDepartmentScope {
  isGlobal: boolean;
  allowedDeptIds: Set<string>;
  allowedDeptKeywords: string[];
  allowedRoleKeywords: string[];
}

const ATTENDANCE_SECURITY_DOC_ID = 'attendance_security';
const dayLockQueues = new Map<string, Promise<void>>();

async function withDayLock<T>(schoolId: string, date: string, fn: () => Promise<T>): Promise<T> {
  const key = `${schoolId}:${date}`;
  const prev = dayLockQueues.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  dayLockQueues.set(key, gate);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (dayLockQueues.get(key) === gate) {
      dayLockQueues.delete(key);
    }
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function normalizeEmail(v?: string | null): string {
  return String(v || '').trim().toLowerCase();
}

function isActiveEmployee(emp: SchoolEntityDoc<any>): boolean {
  const empStatus = String(emp.payload?.employeeStatus || emp.status || 'ACTIVE').toUpperCase();
  return !['RESIGNED', 'TERMINATED', 'INACTIVE', 'ARCHIVED', 'EXITED'].includes(empStatus);
}

export function isSuperAdminActor(ctx: SharedSchoolContext): boolean {
  const rk = String(ctx.roleKey || '').toLowerCase();
  return Boolean(
    ctx.isSchoolAdmin ||
      ctx.isPlatformOwner ||
      rk === 'super_admin' ||
      rk === 'school_admin' ||
      ctx.permissions.includes('*'),
  );
}

export function isHrStaffActor(ctx: SharedSchoolContext): boolean {
  if (isSuperAdminActor(ctx)) return false;
  const rk = String(ctx.roleKey || '').toLowerCase();
  return Boolean(
    isHrRoleSession(ctx.portalSession) ||
      rk === 'hr_manager' ||
      rk === 'hr' ||
      rk === 'hr_staff' ||
      /^hr[_-]/.test(rk) ||
      (rk !== 'teacher' && ctx.permissions.includes('hr.manage')),
  );
}

function hashUnlockPin(pin: string, existingSalt?: string): { salt: string; pinHash: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const pinHash = crypto.scryptSync(pin, salt, 64).toString('hex');
  return { salt, pinHash };
}

export function verifyUnlockPinAgainstDoc(
  pin: string,
  securityDoc: SchoolEntityDoc<any> | null | undefined,
): { valid: boolean; reason?: string } {
  const storedHash = String(securityDoc?.payload?.pinHash || '').trim();
  const storedSalt = String(securityDoc?.payload?.pinSalt || '').trim();
  if (!storedHash || !storedSalt) {
    return { valid: false, reason: 'UNLOCK_PIN_NOT_CONFIGURED' };
  }
  try {
    const { pinHash } = hashUnlockPin(pin, storedSalt);
    const a = Buffer.from(pinHash, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length !== b.length) return { valid: false, reason: 'INVALID_UNLOCK_PIN' };
    return crypto.timingSafeEqual(a, b)
      ? { valid: true }
      : { valid: false, reason: 'INVALID_UNLOCK_PIN' };
  } catch {
    return { valid: false, reason: 'INVALID_UNLOCK_PIN' };
  }
}

/**
 * Enforces Student Attendance (`attendance` subcollection) write access:
 * - School Admin / Platform Owner / Principal -> full access across all classes
 * - Assigned Class Teachers (or active substitute teachers for that date) -> scoped to assigned + cover classes
 * - Non-HR roles explicitly granted `attendance.create` / `attendance.edit` / `attendance.mark` via Roles & Permissions -> allowed
 * - HR-only roles and unauthorized staff remain blocked (`STUDENT_ATTENDANCE_TEACHER_ONLY`)
 */
export async function assertStudentAttendanceTeacherAccess(params: {
  ctx: SharedSchoolContext;
  idToken: string;
  schoolId: string;
  targetClassId?: string;
  targetStudentId?: string;
  date?: string;
}): Promise<{ allowed: boolean; status?: number; error?: string; message?: string }> {
  const { ctx, idToken, schoolId } = params;

  const roleKey = String(ctx.roleKey || '').toLowerCase();
  const roleName = String(ctx.portalSession.roleName || '').toLowerCase();

  if (
    ctx.isSchoolAdmin ||
    ctx.isPlatformOwner ||
    ctx.permissions.includes('*') ||
    roleKey === 'principal'
  ) {
    return { allowed: true };
  }

  if (isHrRoleSession(ctx.portalSession)) {
    return {
      allowed: false,
      status: 403,
      error: 'STUDENT_ATTENDANCE_TEACHER_ONLY',
      message:
        'HR Staff manages Employee Attendance only. Student attendance is handled by Teachers, School Admin, or authorized staff roles.',
    };
  }

  const isTeacherActor =
    roleKey === 'teacher' ||
    Boolean(ctx.memberDoc?.payload?.isTeacher) ||
    roleName.includes('teacher');

  const hasStudentAttPerm =
    hasEffectiveModulePermission(ctx.portalSession, 'attendance', 'create', ctx.enabledModules) ||
    hasEffectiveModulePermission(ctx.portalSession, 'attendance', 'edit', ctx.enabledModules) ||
    (isModuleEnabledInList(ctx.enabledModules, 'attendance') && ctx.permissions.includes('attendance.mark'));

  if (!isTeacherActor && !hasStudentAttPerm) {
    return {
      allowed: false,
      status: 403,
      error: 'STUDENT_ATTENDANCE_TEACHER_ONLY',
      message: 'Only assigned Class Teachers, School Admin, or roles with Student Attendance permission can mark student attendance.',
    };
  }

  // Non-teacher staff roles explicitly granted attendance permission (without class restriction) get full access
  if (!isTeacherActor && hasStudentAttPerm && (ctx.assignedClassIds || []).length === 0) {
    return { allowed: true };
  }

  let effectiveClassId = String(params.targetClassId || '').trim();
  if (!effectiveClassId && params.targetStudentId) {
    const stuDoc = await fsGetDoc<SchoolEntityDoc<any>>(
      idToken,
      `schools/${schoolId}/students/${params.targetStudentId}`,
    ).catch(() => null);
    effectiveClassId = String(stuDoc?.payload?.classId || '').trim();
  }

  const allowedClasses = new Set<string>(ctx.assignedClassIds || []);
  const dateStr = String(params.date || '').trim();
  const substitutions = await fsListCollection<SchoolEntityDoc<any>>(
    idToken,
    `schools/${schoolId}/substitutions`,
  ).catch(() => []);

  for (const sub of substitutions) {
    if (sub.status === 'CANCELLED' || sub.status === 'REJECTED') continue;
    const sp = sub.payload || {};
    const subEmail = normalizeEmail(sp.substituteEmail || sp.substituteTeacherEmail);
    const subMemberId = String(sp.substituteStaffId || sp.substituteTeacherId || '');
    const matchesTeacher =
      (subEmail && subEmail === ctx.actorEmail) ||
      (subMemberId && ctx.memberDoc?.id && subMemberId === ctx.memberDoc.id);
    if (!matchesTeacher) continue;
    const subDate = String(sp.date || '').trim();
    if (!dateStr || !subDate || subDate === dateStr) {
      if (sp.classId) allowedClasses.add(String(sp.classId));
    }
  }

  if (!effectiveClassId || !allowedClasses.has(effectiveClassId)) {
    return {
      allowed: false,
      status: 403,
      error: 'ASSIGNED_CLASS_ONLY',
      message:
        'You can only mark or modify student attendance for your assigned classes or active substitute cover classes.',
    };
  }

  return { allowed: true };
}

export function resolveAttendanceScope(
  ctx: SharedSchoolContext,
  departments: Array<SchoolEntityDoc<any>> = [],
): AttendanceDepartmentScope {
  const rk = String(ctx.roleKey || '').toLowerCase();
  const isGlobal =
    isSuperAdminActor(ctx) ||
    isHrStaffActor(ctx) ||
    ['principal', 'vice_principal'].includes(rk);

  if (isGlobal) {
    return {
      isGlobal: true,
      allowedDeptIds: new Set<string>(),
      allowedDeptKeywords: [],
      allowedRoleKeywords: [],
    };
  }

  const allowedDeptIds = new Set<string>(ctx.departmentIds || []);
  const memberDeptNames: string[] = Array.isArray(ctx.memberDoc?.payload?.departmentNames)
    ? ctx.memberDoc!.payload.departmentNames
    : ctx.memberDoc?.payload?.departmentName
      ? [String(ctx.memberDoc.payload.departmentName)]
      : [];

  const allowedDeptKeywords: string[] = memberDeptNames
    .map((d) => String(d || '').trim().toLowerCase())
    .filter(Boolean);
  const allowedRoleKeywords: string[] = [];

  if (['transport_incharge', 'bus_manager', 'driver_manager'].includes(rk)) {
    allowedDeptKeywords.push('transport', 'fleet', 'bus', 'driver');
    allowedRoleKeywords.push('driver', 'conductor', 'transport', 'bus');
  } else if (['academic_manager', 'teaching_incharge'].includes(rk) || rk.includes('teaching')) {
    allowedDeptKeywords.push('academic', 'teaching', 'faculty');
    allowedRoleKeywords.push('teacher', 'academic');
  } else if (['office_manager', 'office_incharge'].includes(rk) || rk.includes('office')) {
    allowedDeptKeywords.push('office', 'administration', 'front desk');
    allowedRoleKeywords.push('clerk', 'receptionist', 'peon', 'office');
  } else if (['finance_manager', 'accountant', 'accounts_incharge'].includes(rk) || rk.includes('account')) {
    allowedDeptKeywords.push('finance', 'account');
    allowedRoleKeywords.push('accountant', 'finance');
  } else if (rk === 'hostel_incharge') {
    allowedDeptKeywords.push('hostel', 'warden', 'boarding');
    allowedRoleKeywords.push('hostel', 'warden');
  } else if (rk === 'mess_manager') {
    allowedDeptKeywords.push('mess', 'canteen', 'kitchen');
    allowedRoleKeywords.push('mess', 'cook');
  } else if (rk === 'maintenance_manager') {
    allowedDeptKeywords.push('maintenance');
    allowedRoleKeywords.push('maintenance', 'security', 'guard');
  } else if (rk === 'inventory_manager' || rk === 'purchase_manager') {
    allowedDeptKeywords.push('inventory', 'purchase', 'store');
    allowedRoleKeywords.push('inventory', 'purchase', 'store');
  }

  for (const dept of departments) {
    const dName = String(dept.payload?.name || '').toLowerCase();
    const dMgr = String(dept.payload?.managerRoleKey || '').toLowerCase();
    if (allowedDeptKeywords.some((kw) => dName.includes(kw)) || (dMgr && dMgr === rk)) {
      allowedDeptIds.add(dept.id);
    }
  }

  return {
    isGlobal: false,
    allowedDeptIds,
    allowedDeptKeywords: Array.from(new Set(allowedDeptKeywords)),
    allowedRoleKeywords: Array.from(new Set(allowedRoleKeywords)),
  };
}

export function doesEmployeeBelongToScope(
  emp: SchoolEntityDoc<any>,
  scope: AttendanceDepartmentScope,
  actorEmail?: string,
  options?: { allowSelf?: boolean },
): boolean {
  if (scope.isGlobal) return true;
  const p = emp.payload || {};
  const empEmail = normalizeEmail(emp.userEmail || p.email);
  if (options?.allowSelf && actorEmail && empEmail && empEmail === actorEmail) {
    return true;
  }

  const empDeptId = String(p.departmentId || '').trim();
  const empDeptIds: string[] = Array.isArray(p.departmentIds) ? p.departmentIds.map(String) : [];
  if (empDeptId && scope.allowedDeptIds.has(empDeptId)) return true;
  if (empDeptIds.some((id) => scope.allowedDeptIds.has(id))) return true;

  const empDeptText = `${String(p.departmentName || '')} ${(Array.isArray(p.departmentNames) ? p.departmentNames.join(' ') : '')}`.toLowerCase();
  if (empDeptText.trim() && scope.allowedDeptKeywords.some((kw) => empDeptText.includes(kw))) {
    return true;
  }

  const empRoleText = `${String(p.roleKey || '')} ${String(p.roleName || '')} ${String(p.designation || '')} ${String(p.category || '')}`.toLowerCase();
  if (empRoleText.trim() && scope.allowedRoleKeywords.some((kw) => empRoleText.includes(kw))) {
    return true;
  }

  return false;
}

export function hasAttendanceActionPerm(ctx: SharedSchoolContext, action: AttendanceActionType): boolean {
  if (isSuperAdminActor(ctx)) {
    return true;
  }

  // Strict server-side restriction for HR Staff:
  // HR Staff can view, mark, edit (in Draft/Returned/Unlocked), submit, export, view audit logs.
  // HR Staff MUST NEVER approve, return, final lock, self-approve-lock, unlock, or manage Unlock PIN.
  if (isHrStaffActor(ctx)) {
    if (
      action === 'approve' ||
      action === 'return' ||
      action === 'finalize' ||
      action === 'lock' ||
      action === 'self_approve_lock' ||
      action === 'reopen' ||
      action === 'unlock' ||
      action === 'pin_manage'
    ) {
      return false;
    }
    return true;
  }

  const perms = new Set(ctx.permissions || []);
  const rk = String(ctx.roleKey || '').toLowerCase();
  const isDeptLead = [
    'department_manager',
    'transport_incharge',
    'bus_manager',
    'driver_manager',
    'academic_manager',
    'office_manager',
    'finance_manager',
    'hostel_incharge',
    'mess_manager',
    'maintenance_manager',
    'inventory_manager',
    'purchase_manager',
  ].includes(rk);

  if (
    action === 'approve' ||
    action === 'return' ||
    action === 'finalize' ||
    action === 'lock' ||
    action === 'self_approve_lock' ||
    action === 'reopen' ||
    action === 'unlock' ||
    action === 'pin_manage'
  ) {
    return false;
  }
  if (action === 'export') {
    return (
      perms.has('hr.export') ||
      perms.has('reports.export') ||
      perms.has('attendance.export') ||
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'view', ctx.enabledModules) ||
      isDeptLead
    );
  }
  if (action === 'mark' || action === 'edit' || action === 'submit') {
    return (
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'create', ctx.enabledModules) ||
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'edit', ctx.enabledModules) ||
      perms.has('attendance.take') ||
      (isDeptLead && (perms.has('hr.view') || perms.has('staff.view') || perms.has('attendance.view')))
    );
  }
  // action === 'view' | 'audit_view'
  return (
    hasEffectiveModulePermission(ctx.portalSession, 'hr', 'view', ctx.enabledModules) ||
    hasEffectiveModulePermission(ctx.portalSession, 'attendance', 'view', ctx.enabledModules) ||
    perms.has('staff.view') ||
    isDeptLead ||
    Boolean(ctx.memberDoc)
  );
}

function getEmployeeDesignationCategory(emp: SchoolEntityDoc<any>): string {
  const p = emp.payload || {};
  return String(p.designation || p.roleName || p.category || p.roleKey || 'Staff').trim();
}

export function mountAttendanceRoutes(router: express.Router, deps: AttendanceRouterHelpers) {
  const { resolveContext, rejectModuleDisabled, recordServerError } = deps;

  function ensureAttendanceModuleEnabled(ctx: SharedSchoolContext, res: Response): boolean {
    if (!isModuleEnabledInList(ctx.enabledModules, 'hr') && !isModuleEnabledInList(ctx.enabledModules, 'attendance')) {
      rejectModuleDisabled(res, 'hr');
      return false;
    }
    return true;
  }

  async function loadAttendanceDomainData(ctx: SharedSchoolContext, schoolId: string) {
    const [staffDocs, rawAttendanceDocs, calendarDocs, leaveDocs, overtimeDocs, deptDocs, auditDocs, snapshotDocs, securityDoc] =
      await Promise.all([
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/calendar_events`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/leave_requests`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/overtime_entries`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/attendance_audit_logs`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/attendance_snapshots`).catch(() => []),
        fsGetDoc<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/school_settings/${ATTENDANCE_SECURITY_DOC_ID}`).catch(() => null),
      ]);

    const activeStaff = staffDocs.filter(isActiveEmployee);
    const parsedCalendar = extractCalendarDataFromEvents(calendarDocs, {
      useDefaultWeeklyOffWhenUnconfigured: true,
    });
    const scope = resolveAttendanceScope(ctx, deptDocs);
    const scopedStaff = activeStaff.filter((s) =>
      doesEmployeeBelongToScope(s, scope, ctx.actorEmail, { allowSelf: true }),
    );
    const dayWorkflows = extractDayWorkflows(rawAttendanceDocs);
    const monthFinalizations = extractMonthlyFinalizations(rawAttendanceDocs);

    return {
      staffDocs,
      activeStaff,
      scopedStaff,
      rawAttendanceDocs,
      calendarDocs,
      parsedCalendar,
      leaveDocs,
      overtimeDocs,
      deptDocs,
      auditDocs,
      snapshotDocs,
      securityDoc,
      scope,
      dayWorkflows,
      monthFinalizations,
    };
  }

  function buildDayMetricsSnapshot(
    dateStr: string,
    employees: Array<SchoolEntityDoc<any>>,
    rawAttendanceDocs: Array<SchoolEntityDoc<any>>,
    leaveDocs: Array<SchoolEntityDoc<any>>,
    parsedCalendar: ReturnType<typeof extractCalendarDataFromEvents>,
  ) {
    const calDay = resolveCalendarDay(dateStr, parsedCalendar);
    const policy = parsedCalendar.config.policy;
    const shifts = policy.shifts || [];

    const byStaff = new Map<string, SchoolEntityDoc<any>>();
    for (const rec of rawAttendanceDocs) {
      if (isAttendanceMetaRecord(rec)) continue;
      if (String(rec.payload?.date || '').trim() !== dateStr) continue;
      if (rec.payload?.staffId) {
        byStaff.set(String(rec.payload.staffId), rec);
      }
    }

    const approvedLeaves = leaveDocs.filter(
      (l) =>
        l.status === 'APPROVED' &&
        String(l.payload?.fromDate || '') <= dateStr &&
        String(l.payload?.toDate || '') >= dateStr,
    );

    let presentCount = 0;
    let absentCount = 0;
    let lateCount = 0;
    let halfDayCount = 0;
    let leaveCount = 0;
    let notMarkedCount = 0;
    let holidayOrOffCount = 0;
    let wfhCount = 0;
    let compOffCount = 0;

    const rows = employees.map((emp) => {
      const ep = emp.payload || {};
      const rec = byStaff.get(emp.id);
      const rp = rec?.payload || {};
      const matchedShift =
        shifts.find((s) => s.id === rp.shiftId || s.name === (rp.shift || ep.shift)) || undefined;
      const shiftStart = String(rp.shiftStart || matchedShift?.start || policy.shiftStart);
      const shiftEnd = String(rp.shiftEnd || matchedShift?.end || policy.shiftEnd);
      const breakMinutes = Number(rp.breakMinutes ?? matchedShift?.breakMinutes ?? policy.breakMinutes ?? 0);
      const graceMinutes = Number(rp.graceMinutes ?? matchedShift?.graceMinutes ?? policy.graceMinutes ?? 0);
      const isOvernightShift = Boolean(
        rp.isOvernightShift ?? matchedShift?.isOvernight ?? shiftEnd < shiftStart,
      );

      let status = rec ? normalizeStatusValue(rp.status || rec.status) : 'not_marked';
      const empEmail = normalizeEmail(emp.userEmail || ep.email);
      const approvedLeave = approvedLeaves.find(
        (lv) =>
          lv.payload?.staffId === emp.id ||
          (empEmail && normalizeEmail(lv.payload?.staffEmail || lv.userEmail) === empEmail),
      );

      if (!rec) {
        if (approvedLeave) {
          const lt = String(approvedLeave.payload?.leaveType || '').toLowerCase();
          status = lt.includes('unpaid') || lt.includes('lop') ? 'unpaid_leave' : 'paid_leave';
        } else if (calDay.dayType === 'HOLIDAY' || calDay.dayType === 'VACATION') {
          status = 'holiday';
        } else if (calDay.dayType === 'WEEKLY_OFF') {
          status = 'weekly_off';
        }
      }

      const inTime = String(rp.inTime || rp.checkInTime || '').trim();
      const outTime = String(rp.outTime || rp.checkOutTime || '').trim();
      const metrics = calculateDetailedAttendanceMetrics({
        status,
        inTime,
        outTime,
        calendarDayType: calDay.dayType,
        policy,
        shiftStart,
        shiftEnd,
        breakMinutes,
        graceMinutes,
        isOvernightShift,
      });

      const lateMinutes =
        rp.lateMinutes !== undefined && rp.lateMinutes !== null && rp.lateMinutes !== ''
          ? Math.max(0, Number(rp.lateMinutes))
          : metrics.lateMinutes;
      const earlyDepartureMinutes =
        rp.earlyDepartureMinutes !== undefined &&
        rp.earlyDepartureMinutes !== null &&
        rp.earlyDepartureMinutes !== ''
          ? Math.max(0, Number(rp.earlyDepartureMinutes))
          : metrics.earlyDepartureMinutes;
      const workingHours =
        rp.workingHours !== undefined && rp.workingHours !== null && rp.workingHours !== ''
          ? Math.max(0, Number(rp.workingHours))
          : metrics.workingHours;
      const overtimeHours =
        rp.overtimeHours !== undefined && rp.overtimeHours !== null && rp.overtimeHours !== ''
          ? Math.max(0, Number(rp.overtimeHours))
          : metrics.overtimeHours;
      const isLate =
        typeof rp.isLate === 'boolean'
          ? rp.isLate || lateMinutes > 0 || status === 'late'
          : lateMinutes > 0 || status === 'late';

      if (status === 'present' || status === 'late') {
        presentCount += 1;
        if (isLate) lateCount += 1;
      } else if (status === 'work_from_home') {
        presentCount += 1;
        wfhCount += 1;
        if (isLate) lateCount += 1;
      } else if (status === 'absent') {
        absentCount += 1;
      } else if (status === 'half_day') {
        halfDayCount += 1;
        if (isLate) lateCount += 1;
      } else if (status === 'paid_leave' || status === 'unpaid_leave' || status === 'leave') {
        leaveCount += 1;
      } else if (status === 'comp_off') {
        compOffCount += 1;
        leaveCount += 1;
      } else if (status === 'holiday' || status === 'weekly_off') {
        holidayOrOffCount += 1;
      } else {
        notMarkedCount += 1;
      }

      return {
        staffId: emp.id,
        employeeCode: String(ep.employeeCode || '—'),
        name: String(ep.name || 'Employee'),
        photo: String(ep.profilePhoto || ''),
        designation: getEmployeeDesignationCategory(emp),
        departmentId: String(ep.departmentId || ''),
        departmentName: String(ep.departmentName || 'General'),
        roleKey: String(ep.roleKey || 'staff'),
        mobile: String(ep.mobile || ep.phone || ''),
        email: empEmail,
        shift: String(rp.shift || matchedShift?.name || ep.shift || 'General Shift'),
        shiftStart,
        shiftEnd,
        breakMinutes,
        isOvernightShift,
        inTime,
        outTime,
        workingHours,
        lateMinutes,
        earlyDepartureMinutes,
        overtimeHours,
        isLate,
        missingCheckout: metrics.missingCheckout,
        status,
        leaveType: String(rp.leaveType || approvedLeave?.payload?.leaveType || ''),
        remarks: String(rp.remarks || (rec ? '' : approvedLeave ? `Approved Leave (${approvedLeave.payload?.leaveType || 'Leave'})` : '')),
        savedDocId: rec?.id || null,
        markedBy: String(rp.markedBy || ''),
        updatedAt: rec?.updatedAt || rec?.createdAt || null,
        lockedByApprovedLeave: Boolean(!rec && approvedLeave),
      };
    });

    const totalEmployees = employees.length;
    const pct = (n: number) => (totalEmployees > 0 ? Math.round((n / totalEmployees) * 100) : 0);

    return {
      calendarDay: calDay,
      rows,
      summary: {
        totalEmployees,
        presentToday: presentCount,
        absentToday: absentCount,
        lateArrivals: lateCount,
        halfDay: halfDayCount,
        onLeave: leaveCount,
        notMarked: notMarkedCount,
        weeklyOffOrHoliday: holidayOrOffCount,
        wfhCount,
        compOffCount,
        percentages: {
          presentToday: pct(presentCount),
          absentToday: pct(absentCount),
          lateArrivals: pct(lateCount),
          halfDay: pct(halfDayCount),
          onLeave: pct(leaveCount),
          notMarked: pct(notMarkedCount),
          weeklyOffOrHoliday: pct(holidayOrOffCount),
        },
      },
    };
  }

  function toSummarySnapshot(summary: ReturnType<typeof buildDayMetricsSnapshot>['summary']): DayWorkflowSummarySnapshot {
    return {
      total: summary.totalEmployees,
      present: summary.presentToday,
      absent: summary.absentToday,
      halfDay: summary.halfDay,
      leave: summary.onLeave,
      late: summary.lateArrivals,
      notMarked: summary.notMarked,
      holidayOrOff: summary.weeklyOffOrHoliday,
    };
  }

  function buildDepartmentSummaries(
    rows: ReturnType<typeof buildDayMetricsSnapshot>['rows'],
  ): DayWorkflowDepartmentSummary[] {
    const map = new Map<string, DayWorkflowDepartmentSummary>();
    for (const r of rows) {
      const deptKey = r.departmentName || 'General';
      const cur = map.get(deptKey) || {
        departmentId: r.departmentId || undefined,
        departmentName: deptKey,
        total: 0,
        present: 0,
        absent: 0,
        halfDay: 0,
        leave: 0,
        late: 0,
        notMarked: 0,
      };
      cur.total += 1;
      if (r.status === 'present' || r.status === 'late' || r.status === 'work_from_home') {
        cur.present += 1;
      } else if (r.status === 'absent') {
        cur.absent += 1;
      } else if (r.status === 'half_day') {
        cur.halfDay += 1;
      } else if (r.status === 'paid_leave' || r.status === 'unpaid_leave' || r.status === 'leave' || r.status === 'comp_off') {
        cur.leave += 1;
      } else if (r.status !== 'holiday' && r.status !== 'weekly_off') {
        cur.notMarked += 1;
      }
      if (r.isLate) cur.late += 1;
      map.set(deptKey, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.departmentName.localeCompare(b.departmentName));
  }

  function buildNotificationOp(params: {
    ctx: SharedSchoolContext;
    schoolId: string;
    category: string;
    title: string;
    body: string;
    targetEmails?: string[];
  }): CommitWriteOp {
    const notifId = makeId('ntf');
    const accessEmails = Array.from(
      new Set([
        ...(params.ctx.school.accessEmails || []).map(normalizeEmail),
        ...(params.targetEmails || []).map(normalizeEmail),
        params.ctx.actorEmail,
      ].filter(Boolean)),
    ).slice(0, 100);
    return {
      docPath: `notifications/${notifId}`,
      mode: 'create',
      serverTimestampFields: ['createdAt'],
      data: {
        id: notifId,
        schoolId: params.schoolId,
        schoolName: params.ctx.school.name || '',
        title: params.title,
        body: params.body,
        category: params.category,
        readAt: null,
        accessEmails,
        createdByUid: params.ctx.actorUid,
      },
    };
  }

  function buildAuditOp(params: {
    ctx: SharedSchoolContext;
    schoolId: string;
    action: string;
    date: string;
    workflowMode?: string;
    reason?: string;
    changes?: Array<Record<string, any>>;
    extra?: Record<string, any>;
  }): CommitWriteOp {
    const attAuditId = makeId('aaud');
    const accessEmails = params.ctx.school.accessEmails || [params.ctx.actorEmail];
    return {
      docPath: `schools/${params.schoolId}/attendance_audit_logs/${attAuditId}`,
      mode: 'create',
      serverTimestampFields: ['createdAt', 'updatedAt'],
      data: {
        id: attAuditId,
        schoolId: params.schoolId,
        recordType: 'attendance_audit_log',
        status: 'LOGGED',
        accessEmails,
        payload: {
          action: params.action,
          date: params.date,
          workflowMode: params.workflowMode || '',
          reason: params.reason || '',
          actorName: params.ctx.actorName,
          actorEmail: params.ctx.actorEmail,
          actorRole: isSuperAdminActor(params.ctx) ? 'SUPER_ADMIN' : isHrStaffActor(params.ctx) ? 'HR_STAFF' : params.ctx.roleKey,
          changesCount: params.changes ? params.changes.length : 0,
          changes: params.changes ? params.changes.slice(0, 50) : [],
          timestamp: new Date().toISOString(),
          ...(params.extra || {}),
        },
        createdByUid: params.ctx.actorUid,
      },
    };
  }

  function buildSnapshotOp(params: {
    ctx: SharedSchoolContext;
    schoolId: string;
    date: string;
    triggerAction: string;
    reason?: string;
    dayWorkflow: DayAttendanceWorkflowRecord | undefined;
    daySnap: ReturnType<typeof buildDayMetricsSnapshot>;
  }): CommitWriteOp {
    const snapId = makeId('asnp');
    const accessEmails = params.ctx.school.accessEmails || [params.ctx.actorEmail];
    return {
      docPath: `schools/${params.schoolId}/attendance_snapshots/${snapId}`,
      mode: 'create',
      serverTimestampFields: ['createdAt', 'updatedAt'],
      data: {
        id: snapId,
        schoolId: params.schoolId,
        recordType: ATTENDANCE_SNAPSHOT_RECORD_TYPE,
        status: 'SNAPSHOT',
        accessEmails,
        payload: {
          date: params.date,
          version: params.dayWorkflow?.version || 1,
          previousWorkflowState: params.dayWorkflow?.workflowState || 'DRAFT',
          triggerAction: params.triggerAction,
          reason: params.reason || '',
          capturedAt: new Date().toISOString(),
          capturedBy: params.ctx.actorName,
          capturedByEmail: params.ctx.actorEmail,
          summary: toSummarySnapshot(params.daySnap.summary),
          departmentSummaries: buildDepartmentSummaries(params.daySnap.rows),
          entries: params.daySnap.rows.map((r) => ({
            staffId: r.staffId,
            employeeCode: r.employeeCode,
            name: r.name,
            departmentName: r.departmentName,
            designation: r.designation,
            status: r.status,
            inTime: r.inTime,
            outTime: r.outTime,
            isLate: r.isLate,
            lateMinutes: r.lateMinutes,
            workingHours: r.workingHours,
            remarks: r.remarks,
          })),
        },
        createdByUid: params.ctx.actorUid,
      },
    };
  }

  async function buildPayrollImpactForMonth(ctx: SharedSchoolContext, schoolId: string, monthLabel: string) {
    const [runs, items] = await Promise.all([
      fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/salary_runs`).catch(() => []),
      fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/payroll_items`).catch(() => []),
    ]);
    const monthRuns = runs.filter((r) => String(r.payload?.monthLabel || '') === monthLabel);
    const monthItems = items.filter((i) => String(i.payload?.monthLabel || '') === monthLabel);
    return {
      monthRuns,
      monthItems,
      hasRuns: monthRuns.length > 0,
      hasPaidRun: monthRuns.some((r) => r.status === 'PAID') || monthItems.some((i) => i.status === 'PAID'),
      recomputeRequired:
        monthRuns.some((r) => Boolean(r.payload?.attendanceUnlockedRecomputeRequired)) ||
        monthItems.some((i) => Boolean(i.payload?.attendanceUnlockedRecomputeRequired)),
    };
  }

  function buildPermissionMatrixSummary(ctx: SharedSchoolContext, isGlobalScope: boolean) {
    const superAdmin = isSuperAdminActor(ctx);
    const hrStaff = isHrStaffActor(ctx);
    return {
      canView: hasAttendanceActionPerm(ctx, 'view'),
      canMark: hasAttendanceActionPerm(ctx, 'mark'),
      canEdit: hasAttendanceActionPerm(ctx, 'edit'),
      canSubmit: hasAttendanceActionPerm(ctx, 'submit'),
      canApprove: superAdmin,
      canReturn: superAdmin,
      canFinalize: superAdmin,
      canLock: superAdmin,
      canSelfApproveLock: superAdmin,
      canReopen: superAdmin,
      canUnlock: superAdmin,
      canManagePin: superAdmin,
      canDelete: superAdmin,
      canExport: hasAttendanceActionPerm(ctx, 'export'),
      isSuperAdmin: superAdmin,
      isHrStaff: hrStaff,
      isGlobalScope,
    };
  }

  // 0. UNLOCK PIN SECURITY STATUS & SETUP (Super Admin Only)
  router.get('/:schoolId/attendance/security-status', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied.' });
      }
      const securityDoc = await fsGetDoc<SchoolEntityDoc<any>>(
        ctx.idToken,
        `schools/${schoolId}/school_settings/${ATTENDANCE_SECURITY_DOC_ID}`,
      ).catch(() => null);
      return res.json({
        pinConfigured: Boolean(securityDoc?.payload?.pinHash),
        updatedAt: securityDoc?.payload?.updatedAt || null,
        updatedBy: securityDoc?.payload?.updatedBy || null,
        isSuperAdmin: isSuperAdminActor(ctx),
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Security status failed');
      return res.status(500).json({ error: err?.message || 'Unable to fetch attendance security status.' });
    }
  });

  router.post('/:schoolId/attendance/pin', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'pin_manage')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_PIN',
          message: 'Only Super Admin can configure or update the Attendance Unlock PIN.',
        });
      }

      const schema = z.object({
        pin: z
          .string()
          .trim()
          .regex(/^[a-zA-Z0-9]{4,16}$/, 'Unlock PIN must be 4–16 alphanumeric characters.'),
        currentPin: z.string().trim().optional(),
      });
      const input = schema.parse(req.body || {});

      const existing = await fsGetDoc<SchoolEntityDoc<any>>(
        ctx.idToken,
        `schools/${schoolId}/school_settings/${ATTENDANCE_SECURITY_DOC_ID}`,
      ).catch(() => null);

      const isAlreadyConfigured = Boolean(existing?.payload?.pinHash);
      if (isAlreadyConfigured) {
        if (!input.currentPin) {
          return res.status(400).json({
            error: 'CURRENT_PIN_REQUIRED',
            message: 'Enter the current Unlock PIN before rotating to a new PIN.',
          });
        }
        const verified = verifyUnlockPinAgainstDoc(input.currentPin, existing);
        if (!verified.valid) {
          return res.status(403).json({
            error: 'INVALID_UNLOCK_PIN',
            message: 'Current Unlock PIN is incorrect.',
          });
        }
      }

      const { salt, pinHash } = hashUnlockPin(input.pin);
      const nowIso = new Date().toISOString();
      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/school_settings/${ATTENDANCE_SECURITY_DOC_ID}`,
          mode: existing ? 'update' : 'create',
          serverTimestampFields: existing ? ['updatedAt'] : ['createdAt', 'updatedAt'],
          data: {
            id: ATTENDANCE_SECURITY_DOC_ID,
            schoolId,
            recordType: 'attendance_security',
            status: 'ACTIVE',
            accessEmails,
            payload: {
              pinSalt: salt,
              pinHash,
              algorithm: 'scrypt',
              updatedAt: nowIso,
              updatedBy: ctx.actorName,
              updatedByEmail: ctx.actorEmail,
            },
            createdByUid: ctx.actorUid,
          },
        },
        buildAuditOp({
          ctx,
          schoolId,
          action: isAlreadyConfigured ? 'ATTENDANCE_UNLOCK_PIN_ROTATED' : 'ATTENDANCE_UNLOCK_PIN_CONFIGURED',
          date: nowIso.slice(0, 10),
          reason: isAlreadyConfigured ? 'Super Admin rotated Attendance Unlock PIN' : 'Super Admin configured Attendance Unlock PIN',
        }),
      ];

      await fsCommit(ctx.idToken, ops);
      return res.json({ success: true, pinConfigured: true, updatedAt: nowIso });
    } catch (err: any) {
      const status = err instanceof z.ZodError ? 400 : 500;
      const msg = err instanceof z.ZodError ? err.issues[0]?.message || 'Invalid PIN format.' : err?.message || 'Unable to set Unlock PIN.';
      return res.status(status).json({ error: msg });
    }
  });

  // 1. DASHBOARD SUMMARY (8 KPI Cards + Prev Working Day Deltas)
  router.get('/:schoolId/attendance/dashboard', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view employee attendance dashboard.' });
      }

      const date = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const departmentId = String(req.query.departmentId || '').trim();
      const domain = await loadAttendanceDomainData(ctx, schoolId);

      const filteredEmployees = departmentId
        ? domain.scopedStaff.filter((s) => s.payload?.departmentId === departmentId)
        : domain.scopedStaff;

      const todaySnap = buildDayMetricsSnapshot(
        date,
        filteredEmployees,
        domain.rawAttendanceDocs,
        domain.leaveDocs,
        domain.parsedCalendar,
      );

      const prevWorkingDate = getPreviousWorkingDate(date, domain.parsedCalendar);
      const prevSnap = prevWorkingDate
        ? buildDayMetricsSnapshot(
            prevWorkingDate,
            filteredEmployees,
            domain.rawAttendanceDocs,
            domain.leaveDocs,
            domain.parsedCalendar,
          )
        : null;

      const delta = (curr: number, prevVal?: number) =>
        prevVal === undefined ? 0 : curr - prevVal;

      const monthLabel = date.slice(0, 7);
      const dayWorkflow = domain.dayWorkflows.get(date) || {
        date,
        workflowState: 'DRAFT' as DayAttendanceWorkflowState,
      };
      const monthFinalization = domain.monthFinalizations.get(monthLabel) || null;
      const pendingApprovalsCount = Array.from(domain.dayWorkflows.values()).filter(
        (w) => w.workflowState === 'SUBMITTED',
      ).length;

      return res.json({
        date,
        prevWorkingDate,
        calendarDay: todaySnap.calendarDay,
        workflowState: monthFinalization?.finalized ? 'LOCKED' : dayWorkflow.workflowState,
        dayWorkflow,
        monthFinalization,
        pendingApprovalsCount,
        pinConfigured: Boolean(domain.securityDoc?.payload?.pinHash),
        permissions: buildPermissionMatrixSummary(ctx, domain.scope.isGlobal),
        scope: {
          isGlobal: domain.scope.isGlobal,
          allowedDepartmentIds: Array.from(domain.scope.allowedDeptIds),
        },
        summary: todaySnap.summary,
        comparison: prevSnap
          ? {
              totalEmployees: delta(todaySnap.summary.totalEmployees, prevSnap.summary.totalEmployees),
              presentToday: delta(todaySnap.summary.presentToday, prevSnap.summary.presentToday),
              absentToday: delta(todaySnap.summary.absentToday, prevSnap.summary.absentToday),
              lateArrivals: delta(todaySnap.summary.lateArrivals, prevSnap.summary.lateArrivals),
              halfDay: delta(todaySnap.summary.halfDay, prevSnap.summary.halfDay),
              onLeave: delta(todaySnap.summary.onLeave, prevSnap.summary.onLeave),
              notMarked: delta(todaySnap.summary.notMarked, prevSnap.summary.notMarked),
              weeklyOffOrHoliday: delta(
                todaySnap.summary.weeklyOffOrHoliday,
                prevSnap.summary.weeklyOffOrHoliday,
              ),
            }
          : null,
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance dashboard failed');
      return res.status(500).json({ error: err?.message || 'Unable to compute attendance dashboard.' });
    }
  });

  // 2. DAILY ATTENDANCE SHEET (Filters + Pagination + Permissions + Metrics)
  router.get('/:schoolId/attendance/daily', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view employee attendance.' });
      }

      const date = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const departmentId = String(req.query.departmentId || '').trim();
      const designation = String(req.query.designation || '').trim().toLowerCase();
      const shiftFilter = String(req.query.shift || '').trim().toLowerCase();
      const statusFilter = String(req.query.status || '').trim().toLowerCase();
      const employeeId = String(req.query.employeeId || '').trim();
      const search = String(req.query.search || '').trim().toLowerCase();
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.max(1, Math.min(200, Number(req.query.pageSize || 15)));

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      if (
        departmentId &&
        !domain.scope.isGlobal &&
        domain.scope.allowedDeptIds.size > 0 &&
        !domain.scope.allowedDeptIds.has(departmentId)
      ) {
        return res.status(403).json({
          error: 'DEPARTMENT_SCOPE_FORBIDDEN',
          message: 'Department Incharge cannot query attendance for an unauthorized department.',
        });
      }

      const snapshot = buildDayMetricsSnapshot(
        date,
        domain.scopedStaff,
        domain.rawAttendanceDocs,
        domain.leaveDocs,
        domain.parsedCalendar,
      );

      let filteredRows = snapshot.rows;
      if (departmentId) {
        filteredRows = filteredRows.filter((r) => r.departmentId === departmentId);
      }
      if (designation) {
        filteredRows = filteredRows.filter((r) => r.designation.toLowerCase() === designation);
      }
      if (shiftFilter) {
        filteredRows = filteredRows.filter((r) => r.shift.toLowerCase() === shiftFilter);
      }
      if (employeeId) {
        filteredRows = filteredRows.filter((r) => r.staffId === employeeId);
      }
      if (statusFilter) {
        if (statusFilter === 'late') {
          filteredRows = filteredRows.filter((r) => r.isLate || r.status === 'late');
        } else if (statusFilter === 'leave' || statusFilter === 'on_leave') {
          filteredRows = filteredRows.filter(
            (r) =>
              r.status === 'paid_leave' ||
              r.status === 'unpaid_leave' ||
              r.status === 'leave' ||
              r.status === 'comp_off',
          );
        } else if (statusFilter === 'off_or_holiday') {
          filteredRows = filteredRows.filter(
            (r) => r.status === 'holiday' || r.status === 'weekly_off',
          );
        } else {
          filteredRows = filteredRows.filter((r) => r.status === statusFilter);
        }
      }
      if (search) {
        filteredRows = filteredRows.filter(
          (r) =>
            r.name.toLowerCase().includes(search) ||
            r.employeeCode.toLowerCase().includes(search) ||
            r.mobile.toLowerCase().includes(search),
        );
      }

      const totalCount = filteredRows.length;
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const safePage = Math.min(page, totalPages);
      const pagedRows = filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize);

      const monthLabel = date.slice(0, 7);
      const dayWorkflow = domain.dayWorkflows.get(date) || { date, workflowState: 'DRAFT' as DayAttendanceWorkflowState };
      const monthFinalization = domain.monthFinalizations.get(monthLabel) || null;
      const effectiveWorkflowState = monthFinalization?.finalized ? 'LOCKED' : dayWorkflow.workflowState;
      const payrollStatus = await buildPayrollImpactForMonth(ctx, schoolId, monthLabel);

      return res.json({
        date,
        calendarDay: snapshot.calendarDay,
        policy: domain.parsedCalendar.config.policy,
        workflowState: effectiveWorkflowState,
        dayWorkflow: { ...dayWorkflow, workflowState: effectiveWorkflowState },
        monthFinalization,
        pinConfigured: Boolean(domain.securityDoc?.payload?.pinHash),
        payrollStatus: {
          hasRuns: payrollStatus.hasRuns,
          hasPaidRun: payrollStatus.hasPaidRun,
          recomputeRequired: payrollStatus.recomputeRequired,
        },
        summary: snapshot.summary,
        totalCount,
        page: safePage,
        pageSize,
        totalPages,
        rows: pagedRows,
        permissions: buildPermissionMatrixSummary(ctx, domain.scope.isGlobal),
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Daily attendance query failed');
      return res.status(500).json({ error: err?.message || 'Unable to fetch daily attendance.' });
    }
  });

  // 2B. PENDING APPROVALS & WORKFLOW QUEUE
  router.get('/:schoolId/attendance/pending-approvals', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view attendance approvals.' });
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const datesWithRecords = new Set<string>(Array.from(domain.dayWorkflows.keys()));
      for (const rec of domain.rawAttendanceDocs) {
        if (isAttendanceMetaRecord(rec)) continue;
        const d = String(rec.payload?.date || '').trim();
        if (d) datesWithRecords.add(d);
      }

      const items = Array.from(datesWithRecords)
        .sort((a, b) => b.localeCompare(a))
        .map((dateStr) => {
          const wf = domain.dayWorkflows.get(dateStr) || {
            date: dateStr,
            workflowState: 'DRAFT' as DayAttendanceWorkflowState,
          };
          const snap = buildDayMetricsSnapshot(
            dateStr,
            domain.scopedStaff,
            domain.rawAttendanceDocs,
            domain.leaveDocs,
            domain.parsedCalendar,
          );
          const monthFin = domain.monthFinalizations.get(dateStr.slice(0, 7));
          const effectiveState: DayAttendanceWorkflowState = monthFin?.finalized ? 'LOCKED' : wf.workflowState;
          return {
            date: dateStr,
            workflowState: effectiveState,
            version: wf.version || 1,
            submissionType: wf.submissionType || null,
            createdBy: wf.createdBy || null,
            createdAt: wf.createdAt || null,
            submittedBy: wf.submittedBy || null,
            submittedByEmail: wf.submittedByEmail || null,
            submittedAt: wf.submittedAt || null,
            approvedBy: wf.approvedBy || null,
            approvedAt: wf.approvedAt || null,
            lockedBy: wf.lockedBy || wf.finalizedBy || null,
            lockedAt: wf.lockedAt || wf.finalizedAt || null,
            returnedBy: wf.returnedBy || null,
            returnedAt: wf.returnedAt || null,
            correctionReason: wf.correctionReason || null,
            unlockedBy: wf.unlockedBy || wf.reopenedBy || null,
            unlockedAt: wf.unlockedAt || wf.reopenedAt || null,
            unlockReason: wf.unlockReason || wf.reopenReason || null,
            summary: wf.summarySnapshot && effectiveState === 'LOCKED' ? wf.summarySnapshot : toSummarySnapshot(snap.summary),
            departmentSummaries:
              wf.departmentSummaries && wf.departmentSummaries.length > 0 && effectiveState === 'LOCKED'
                ? wf.departmentSummaries
                : buildDepartmentSummaries(snap.rows),
          };
        });

      const pending = items.filter((i) => i.workflowState === 'SUBMITTED');
      const approved = items.filter((i) => i.workflowState === 'APPROVED');
      const returned = items.filter((i) => i.workflowState === 'RETURNED_FOR_CORRECTION');
      const locked = items.filter((i) => i.workflowState === 'LOCKED');
      const unlocked = items.filter((i) => i.workflowState === 'UNLOCKED_FOR_CORRECTION');

      return res.json({
        pendingCount: pending.length,
        pending,
        approved,
        returned,
        locked,
        unlocked,
        allWorkflows: items,
        pinConfigured: Boolean(domain.securityDoc?.payload?.pinHash),
        permissions: buildPermissionMatrixSummary(ctx, domain.scope.isGlobal),
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Pending approvals failed');
      return res.status(500).json({ error: err?.message || 'Unable to load attendance approvals.' });
    }
  });

  // 2C. DETAILED REVIEW DRAWER / DAY DETAILS (Rows + Snapshots + Audit Logs + Payroll Check)
  router.get('/:schoolId/attendance/day-details', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view attendance details.' });
      }

      const date = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const snap = buildDayMetricsSnapshot(
        date,
        domain.scopedStaff,
        domain.rawAttendanceDocs,
        domain.leaveDocs,
        domain.parsedCalendar,
      );
      const wf = domain.dayWorkflows.get(date) || {
        date,
        workflowState: 'DRAFT' as DayAttendanceWorkflowState,
      };
      const monthLabel = date.slice(0, 7);
      const monthFin = domain.monthFinalizations.get(monthLabel) || null;
      const effectiveState: DayAttendanceWorkflowState = monthFin?.finalized ? 'LOCKED' : wf.workflowState;

      const daySnapshots = domain.snapshotDocs
        .filter((s) => String(s.payload?.date || '') === date)
        .sort((a, b) => String(b.payload?.capturedAt || b.createdAt || '').localeCompare(String(a.payload?.capturedAt || a.createdAt || '')));

      const dayAuditLogs = domain.auditDocs
        .filter((a) => String(a.payload?.date || '') === date)
        .sort((a, b) => String(b.payload?.timestamp || b.createdAt || '').localeCompare(String(a.payload?.timestamp || a.createdAt || '')));

      const payrollStatus = await buildPayrollImpactForMonth(ctx, schoolId, monthLabel);

      return res.json({
        date,
        workflowState: effectiveState,
        dayWorkflow: { ...wf, workflowState: effectiveState },
        summary: toSummarySnapshot(snap.summary),
        departmentSummaries: buildDepartmentSummaries(snap.rows),
        rows: snap.rows,
        snapshots: daySnapshots,
        auditLogs: dayAuditLogs,
        pinConfigured: Boolean(domain.securityDoc?.payload?.pinHash),
        monthPayrollStatus: {
          monthLabel,
          hasRuns: payrollStatus.hasRuns,
          hasPaidRun: payrollStatus.hasPaidRun,
          recomputeRequired: payrollStatus.recomputeRequired,
          runCount: payrollStatus.monthRuns.length,
        },
        permissions: buildPermissionMatrixSummary(ctx, domain.scope.isGlobal),
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Day details failed');
      return res.status(500).json({ error: err?.message || 'Unable to load attendance day details.' });
    }
  });

  // 3. MARK / UPDATE ATTENDANCE (Single & Bulk Transactional Upsert + Role Workflow + Duplicate Prevention)
  router.post('/:schoolId/attendance/mark', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;

      const schema = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        mode: z.enum(['DRAFT', 'SUBMITTED', 'APPROVE_AND_LOCK', 'FINALIZED']).optional(),
        editReason: z.string().max(400).optional(),
        bulkAction: z.string().max(80).optional(),
        entries: z
          .array(
            z.object({
              staffId: z.string().min(1).max(128),
              status: z.string().min(1).max(40),
              inTime: z.string().max(10).optional().default(''),
              outTime: z.string().max(10).optional().default(''),
              shift: z.string().max(80).optional(),
              shiftStart: z.string().max(10).optional(),
              shiftEnd: z.string().max(10).optional(),
              breakMinutes: z.number().min(0).max(240).optional(),
              isOvernightShift: z.boolean().optional(),
              isLate: z.boolean().optional(),
              leaveType: z.string().max(60).optional(),
              remarks: z.string().max(400).optional().default(''),
              overrideHoliday: z.boolean().optional().default(false),
            }),
          )
          .min(1),
      });

      const input = schema.parse(req.body || {});
      const normalizedMode: 'DRAFT' | 'SUBMITTED' | 'APPROVE_AND_LOCK' | undefined =
        input.mode === 'FINALIZED' ? 'APPROVE_AND_LOCK' : input.mode;

      if (!hasAttendanceActionPerm(ctx, 'mark') && !hasAttendanceActionPerm(ctx, 'edit')) {
        return res.status(403).json({ error: 'Permission denied to mark or edit employee attendance.' });
      }
      if (normalizedMode === 'SUBMITTED' && !hasAttendanceActionPerm(ctx, 'submit')) {
        return res.status(403).json({ error: 'Permission denied to submit attendance.' });
      }
      if (normalizedMode === 'APPROVE_AND_LOCK' && !hasAttendanceActionPerm(ctx, 'self_approve_lock')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_LOCK',
          message: 'HR Staff cannot final approve or lock attendance. Submit attendance to Super Admin instead.',
        });
      }

      // Duplicate staffId check within same request batch
      const seenStaffIds = new Set<string>();
      for (const item of input.entries) {
        if (seenStaffIds.has(item.staffId)) {
          return res.status(400).json({
            error: 'DUPLICATE_EMPLOYEE_ENTRY',
            message: `Duplicate attendance entry detected for employee "${item.staffId}" on ${input.date}.`,
          });
        }
        seenStaffIds.add(item.staffId);
      }

      const result = await withDayLock(schoolId, input.date, async () => {
        const domain = await loadAttendanceDomainData(ctx, schoolId);
        const monthLabel = input.date.slice(0, 7);
        const monthFin = domain.monthFinalizations.get(monthLabel);
        if (monthFin?.finalized) {
          return {
            status: 409,
            body: {
              error: 'ATTENDANCE_FINALIZED_LOCKED',
              message: `Monthly attendance for ${monthLabel} is locked. Super Admin must unlock it before editing.`,
            },
          };
        }

        const existingDayWorkflow = domain.dayWorkflows.get(input.date);
        const currentWorkflowState: DayAttendanceWorkflowState = existingDayWorkflow?.workflowState || 'DRAFT';
        if (currentWorkflowState === 'LOCKED') {
          return {
            status: 409,
            body: {
              error: 'ATTENDANCE_FINALIZED_LOCKED',
              message: `Attendance for ${input.date} is Final Locked. Super Admin must unlock it with PIN before modifying records.`,
            },
          };
        }

        // Strict HR Staff edit lock after submission / approval
        if (!isSuperAdminActor(ctx) && !isWorkflowEditableByHr(currentWorkflowState)) {
          return {
            status: 403,
            body: {
              error: 'ATTENDANCE_LOCKED_FOR_HR',
              message: `Attendance for ${input.date} is ${currentWorkflowState}. Editing is locked until Super Admin returns or unlocks it.`,
            },
          };
        }

        const calDay = resolveCalendarDay(input.date, domain.parsedCalendar);
        const policy = domain.parsedCalendar.config.policy;
        const shifts = policy.shifts || [];

        const existingByStaff = new Map<string, SchoolEntityDoc<any>>();
        for (const rec of domain.rawAttendanceDocs) {
          if (isAttendanceMetaRecord(rec)) continue;
          if (String(rec.payload?.date || '').trim() !== input.date) continue;
          if (rec.payload?.staffId && !existingByStaff.has(String(rec.payload.staffId))) {
            existingByStaff.set(String(rec.payload.staffId), rec);
          }
        }

        const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
        const ops: CommitWriteOp[] = [];
        const auditChanges: Array<Record<string, any>> = [];
        let createdCount = 0;
        let updatedCount = 0;
        const nowIso = new Date().toISOString();

        for (const item of input.entries) {
          const emp = domain.activeStaff.find((s) => s.id === item.staffId);
          if (!emp) {
            return { status: 404, body: { error: `Employee "${item.staffId}" not found or inactive.` } };
          }
          if (!doesEmployeeBelongToScope(emp, domain.scope, ctx.actorEmail, { allowSelf: false })) {
            return {
              status: 403,
              body: {
                error: 'DEPARTMENT_SCOPE_FORBIDDEN',
                message: `You do not have permission to mark attendance for ${emp.payload?.name || emp.id} (${emp.payload?.departmentName || 'unauthorized department'}).`,
              },
            };
          }

          const normStatus = normalizeStatusValue(item.status);
          if (normStatus === 'not_marked') {
            return { status: 400, body: { error: `Invalid attendance status "${item.status}".` } };
          }
          if (normStatus === 'work_from_home' && policy.enableWfhStatus === false) {
            return { status: 400, body: { error: 'Work From Home status is disabled in Attendance Policy.' } };
          }
          if (normStatus === 'comp_off' && policy.enableCompOffStatus === false) {
            return { status: 400, body: { error: 'Compensatory Off status is disabled in Attendance Policy.' } };
          }

          const ep = emp.payload || {};
          const matchedShift =
            shifts.find((s) => s.name === (item.shift || ep.shift) || s.id === (item.shift || ep.shift)) || undefined;
          const shiftStart = String(item.shiftStart || matchedShift?.start || policy.shiftStart);
          const shiftEnd = String(item.shiftEnd || matchedShift?.end || policy.shiftEnd);
          const breakMinutes = Number(item.breakMinutes ?? matchedShift?.breakMinutes ?? policy.breakMinutes ?? 0);
          const graceMinutes = Number(matchedShift?.graceMinutes ?? policy.graceMinutes ?? 0);
          const isOvernightShift = Boolean(
            item.isOvernightShift ?? matchedShift?.isOvernight ?? shiftEnd < shiftStart,
          );

          const validationErr = validateAttendanceTimeRequirements({
            status: normStatus,
            inTime: item.inTime,
            outTime: item.outTime,
            policy,
            shiftStart,
            shiftEnd,
            isOvernightShift,
          });
          if (validationErr) {
            return {
              status: 400,
              body: { error: `${ep.name || item.staffId}: ${validationErr}` },
            };
          }

          const metrics = calculateDetailedAttendanceMetrics({
            status: normStatus,
            inTime: item.inTime,
            outTime: item.outTime,
            calendarDayType: calDay.dayType,
            policy,
            shiftStart,
            shiftEnd,
            breakMinutes,
            graceMinutes,
            isOvernightShift,
          });

          const canBeLate =
            normStatus === 'present' ||
            normStatus === 'late' ||
            normStatus === 'half_day' ||
            normStatus === 'work_from_home';
          const effectiveIsLate = canBeLate
            ? typeof item.isLate === 'boolean'
              ? item.isLate || metrics.lateMinutes > 0 || normStatus === 'late'
              : metrics.isLate || normStatus === 'late'
            : false;
          const effectiveLateMinutes = effectiveIsLate ? metrics.lateMinutes : 0;

          const existingRec = existingByStaff.get(emp.id);
          const oldStatus = existingRec ? normalizeStatusValue(existingRec.payload?.status || existingRec.status) : null;
          const oldIn = String(existingRec?.payload?.inTime || '');
          const oldOut = String(existingRec?.payload?.outTime || '');
          const oldIsLate = Boolean(existingRec?.payload?.isLate);
          const isModifyingSaved =
            Boolean(existingRec) &&
            (oldStatus !== (normStatus === 'late' ? 'present' : normStatus) ||
              oldIn !== (item.inTime || '') ||
              oldOut !== (item.outTime || '') ||
              oldIsLate !== effectiveIsLate);

          if (
            isModifyingSaved &&
            (currentWorkflowState === 'SUBMITTED' || currentWorkflowState === 'APPROVED') &&
            !String(input.editReason || '').trim()
          ) {
            return {
              status: 400,
              body: {
                error: 'EDIT_REASON_REQUIRED',
                message: 'A mandatory edit reason is required when Super Admin modifies submitted or approved attendance records.',
              },
            };
          }

          const storedStatus = normStatus === 'late' ? 'present' : normStatus;
          const payload = {
            staffId: emp.id,
            staffName: String(ep.name || 'Employee'),
            staffEmail: normalizeEmail(emp.userEmail || ep.email),
            employeeCode: String(ep.employeeCode || ''),
            departmentId: String(ep.departmentId || ''),
            departmentName: String(ep.departmentName || 'General'),
            designation: getEmployeeDesignationCategory(emp),
            shift: String(item.shift || matchedShift?.name || ep.shift || 'General Shift'),
            shiftStart,
            shiftEnd,
            breakMinutes,
            isOvernightShift,
            date: input.date,
            inTime: item.inTime || '',
            outTime: item.outTime || '',
            status: storedStatus,
            isLate: effectiveIsLate,
            lateMinutes: effectiveLateMinutes,
            earlyDepartureMinutes: metrics.earlyDepartureMinutes,
            workingHours: metrics.workingHours,
            overtimeHours: metrics.overtimeHours,
            leaveType: item.leaveType || '',
            remarks: item.remarks || '',
            calendarDayType: calDay.dayType,
            overrideHoliday: Boolean(item.overrideHoliday),
            markedBy: ctx.actorName,
            markedByEmail: ctx.actorEmail,
            createdBy: existingRec?.payload?.createdBy || ctx.actorName,
            createdByEmail: existingRec?.payload?.createdByEmail || ctx.actorEmail,
            updatedBy: ctx.actorName,
            updatedByEmail: ctx.actorEmail,
            editReason: input.editReason || '',
            updatedAtIso: nowIso,
          };

          if (existingRec) {
            updatedCount += 1;
            ops.push({
              docPath: `schools/${schoolId}/staff_attendance/${existingRec.id}`,
              mode: 'update',
              serverTimestampFields: ['updatedAt'],
              data: {
                status: storedStatus.toUpperCase(),
                payload: { ...(existingRec.payload || {}), ...payload },
              },
            });
          } else {
            createdCount += 1;
            const docId = makeId('sat');
            const newDoc = {
              id: docId,
              schoolId,
              recordType: 'staff_attendance',
              status: storedStatus.toUpperCase(),
              userEmail: normalizeEmail(emp.userEmail || ep.email) || null,
              accessEmails,
              payload,
              createdByUid: ctx.actorUid,
            };
            existingByStaff.set(emp.id, newDoc as any);
            ops.push({
              docPath: `schools/${schoolId}/staff_attendance/${docId}`,
              mode: 'create',
              serverTimestampFields: ['createdAt', 'updatedAt'],
              data: newDoc,
            });
          }

          if (!existingRec || isModifyingSaved) {
            auditChanges.push({
              staffId: emp.id,
              staffName: payload.staffName,
              employeeCode: payload.employeeCode,
              departmentName: payload.departmentName,
              date: input.date,
              previousStatus: oldStatus || 'not_marked',
              previousInTime: oldIn,
              previousOutTime: oldOut,
              newStatus: storedStatus,
              newInTime: payload.inTime,
              newOutTime: payload.outTime,
              isLate: effectiveIsLate,
              lateMinutes: effectiveLateMinutes,
              earlyDepartureMinutes: metrics.earlyDepartureMinutes,
              workingHours: metrics.workingHours,
            });
          }

          if (metrics.overtimeHours > 0) {
            const existingOt = domain.overtimeDocs.find(
              (o) =>
                o.payload?.staffId === emp.id &&
                o.payload?.date === input.date &&
                o.payload?.source === 'checkin',
            );
            if (existingOt) {
              ops.push({
                docPath: `schools/${schoolId}/overtime_entries/${existingOt.id}`,
                mode: 'update',
                serverTimestampFields: ['updatedAt'],
                data: {
                  payload: {
                    ...(existingOt.payload || {}),
                    hours: metrics.overtimeHours,
                    remarks: `Auto-calculated from attendance (${payload.inTime}–${payload.outTime})`,
                  },
                },
              });
            } else {
              const otId = makeId('otm');
              ops.push({
                docPath: `schools/${schoolId}/overtime_entries/${otId}`,
                mode: 'create',
                serverTimestampFields: ['createdAt', 'updatedAt'],
                data: {
                  id: otId,
                  schoolId,
                  recordType: 'overtime_entry',
                  status: 'PENDING',
                  userEmail: normalizeEmail(emp.userEmail || ep.email) || null,
                  accessEmails,
                  payload: {
                    staffId: emp.id,
                    staffName: payload.staffName,
                    staffEmail: payload.staffEmail,
                    departmentName: payload.departmentName,
                    date: input.date,
                    hours: metrics.overtimeHours,
                    source: 'checkin',
                    reason: `Auto Overtime (${payload.inTime}–${payload.outTime})`,
                  },
                  createdByUid: ctx.actorUid,
                },
              });
            }
          }
        }

        // Recompute day summary incorporating newly written entries
        const projectedDocs = [
          ...domain.rawAttendanceDocs.filter((d) => isAttendanceMetaRecord(d) || String(d.payload?.date || '') !== input.date),
          ...Array.from(existingByStaff.entries()).map(([sId, doc]) => {
            const matchedInput = input.entries.find((e) => e.staffId === sId);
            if (!matchedInput) return doc;
            const norm = normalizeStatusValue(matchedInput.status);
            const st = norm === 'late' ? 'present' : norm;
            const prev = doc.payload || {};
            return {
              ...doc,
              status: st.toUpperCase(),
              payload: {
                ...prev,
                status: st,
                inTime: matchedInput.inTime ?? prev.inTime ?? '',
                outTime: matchedInput.outTime ?? prev.outTime ?? '',
                isLate: typeof matchedInput.isLate === 'boolean' ? matchedInput.isLate : prev.isLate,
              },
            };
          }),
        ];
        const postSnap = buildDayMetricsSnapshot(
          input.date,
          domain.activeStaff,
          projectedDocs,
          domain.leaveDocs,
          domain.parsedCalendar,
        );
        const summarySnapshot = toSummarySnapshot(postSnap.summary);
        const departmentSummaries = buildDepartmentSummaries(postSnap.rows);

        const nextWorkflowState: DayAttendanceWorkflowState =
          normalizedMode === 'APPROVE_AND_LOCK'
            ? 'LOCKED'
            : normalizedMode === 'SUBMITTED'
              ? 'SUBMITTED'
              : currentWorkflowState === 'RETURNED_FOR_CORRECTION' || currentWorkflowState === 'UNLOCKED_FOR_CORRECTION'
                ? currentWorkflowState
                : 'DRAFT';

        const wfDocId = existingDayWorkflow?.id || `wf_day_${input.date}`;
        const prevWfPayload = existingDayWorkflow?.sourceDoc?.payload || {};
        const wfPayload: Record<string, any> = {
          ...prevWfPayload,
          date: input.date,
          workflowState: nextWorkflowState,
          version: Number(prevWfPayload.version || 1),
          createdBy: prevWfPayload.createdBy || ctx.actorName,
          createdByEmail: prevWfPayload.createdByEmail || ctx.actorEmail,
          createdAt: prevWfPayload.createdAt || nowIso,
          summarySnapshot,
          departmentSummaries,
        };

        if (normalizedMode === 'SUBMITTED') {
          wfPayload.submissionType = isSuperAdminActor(ctx) ? 'SUPER_ADMIN_DIRECT' : 'HR_SUBMISSION';
          wfPayload.submittedAt = nowIso;
          wfPayload.submittedBy = ctx.actorName;
          wfPayload.submittedByEmail = ctx.actorEmail;
        } else if (normalizedMode === 'APPROVE_AND_LOCK') {
          wfPayload.submissionType = 'SUPER_ADMIN_DIRECT';
          wfPayload.submittedAt = prevWfPayload.submittedAt || nowIso;
          wfPayload.submittedBy = prevWfPayload.submittedBy || ctx.actorName;
          wfPayload.submittedByEmail = prevWfPayload.submittedByEmail || ctx.actorEmail;
          wfPayload.approvedAt = nowIso;
          wfPayload.approvedBy = ctx.actorName;
          wfPayload.approvedByEmail = ctx.actorEmail;
          wfPayload.lockedAt = nowIso;
          wfPayload.lockedBy = ctx.actorName;
          wfPayload.lockedByEmail = ctx.actorEmail;
          wfPayload.finalizedAt = nowIso;
          wfPayload.finalizedBy = ctx.actorName;
        }

        if (normalizedMode || !existingDayWorkflow?.sourceDoc) {
          ops.push({
            docPath: `schools/${schoolId}/staff_attendance/${wfDocId}`,
            mode: existingDayWorkflow?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existingDayWorkflow?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: wfDocId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: nextWorkflowState,
              accessEmails,
              payload: wfPayload,
              createdByUid: ctx.actorUid,
            },
          });
        }

        if (normalizedMode === 'SUBMITTED') {
          ops.push(
            buildNotificationOp({
              ctx,
              schoolId,
              category: 'ATTENDANCE_PENDING_APPROVAL',
              title: `Attendance Submitted for Approval (${input.date})`,
              body: `${ctx.actorName} submitted attendance for ${input.date}: ${summarySnapshot.present} Present, ${summarySnapshot.absent} Absent, ${summarySnapshot.halfDay} Half Day, ${summarySnapshot.leave} Leave.`,
              targetEmails: ctx.school.primaryAdminEmail ? [ctx.school.primaryAdminEmail] : undefined,
            }),
          );
        } else if (normalizedMode === 'APPROVE_AND_LOCK') {
          ops.push(
            buildNotificationOp({
              ctx,
              schoolId,
              category: 'ATTENDANCE_LOCKED',
              title: `Attendance Approved & Final Locked (${input.date})`,
              body: `${ctx.actorName} self-approved and locked attendance for ${input.date} (${summarySnapshot.present} Present, ${summarySnapshot.absent} Absent, ${summarySnapshot.halfDay} Half Day).`,
            }),
          );
        }

        if (auditChanges.length > 0 || normalizedMode === 'SUBMITTED' || normalizedMode === 'APPROVE_AND_LOCK') {
          const auditAction =
            normalizedMode === 'APPROVE_AND_LOCK'
              ? 'ATTENDANCE_SELF_APPROVED_AND_LOCKED'
              : normalizedMode === 'SUBMITTED'
                ? 'ATTENDANCE_SUBMITTED'
                : input.bulkAction
                  ? `BULK_${input.bulkAction}`
                  : updatedCount > 0
                    ? 'ATTENDANCE_UPDATED'
                    : 'ATTENDANCE_MARKED';
          ops.push(
            buildAuditOp({
              ctx,
              schoolId,
              action: auditAction,
              date: input.date,
              workflowMode: nextWorkflowState,
              reason: input.editReason || '',
              changes: auditChanges,
              extra: { summarySnapshot },
            }),
          );
        }

        await fsCommit(ctx.idToken, ops);

        return {
          status: 200,
          body: {
            success: true,
            date: input.date,
            createdCount,
            updatedCount,
            workflowState: nextWorkflowState,
            summarySnapshot,
          },
        };
      });

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance mark failed');
      const status = err instanceof z.ZodError ? 400 : err?.statusCode || 500;
      return res.status(status).json({ error: err?.message || 'Unable to save attendance.' });
    }
  });

  // 4A. SUPER ADMIN: APPROVE SUBMITTED ATTENDANCE
  router.post('/:schoolId/attendance/approve', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'approve')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_APPROVAL',
          message: 'HR Staff cannot approve submitted attendance. Super Admin approval is required.',
        });
      }

      const schema = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        remarks: z.string().max(400).optional().default(''),
      });
      const input = schema.parse(req.body || {});

      const result = await withDayLock(schoolId, input.date, async () => {
        const domain = await loadAttendanceDomainData(ctx, schoolId);
        const existing = domain.dayWorkflows.get(input.date);
        const state = existing?.workflowState || 'DRAFT';
        if (state === 'LOCKED') {
          return {
            status: 409,
            body: { error: 'ATTENDANCE_ALREADY_LOCKED', message: `Attendance for ${input.date} is already Final Locked.` },
          };
        }
        if (state !== 'SUBMITTED') {
          return {
            status: 409,
            body: {
              error: 'INVALID_WORKFLOW_TRANSITION',
              message: `Cannot approve attendance while status is ${state}. Wait for HR submission or use Approve & Final Lock.`,
            },
          };
        }

        const snap = buildDayMetricsSnapshot(
          input.date,
          domain.activeStaff,
          domain.rawAttendanceDocs,
          domain.leaveDocs,
          domain.parsedCalendar,
        );
        const summarySnapshot = toSummarySnapshot(snap.summary);
        const departmentSummaries = buildDepartmentSummaries(snap.rows);
        const nowIso = new Date().toISOString();
        const docId = existing?.id || `wf_day_${input.date}`;
        const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];

        const ops: CommitWriteOp[] = [
          {
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: existing?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: 'APPROVED',
              accessEmails,
              payload: {
                ...(existing?.sourceDoc?.payload || {}),
                date: input.date,
                workflowState: 'APPROVED',
                approvedAt: nowIso,
                approvedBy: ctx.actorName,
                approvedByEmail: ctx.actorEmail,
                summarySnapshot,
                departmentSummaries,
              },
              createdByUid: ctx.actorUid,
            },
          },
          buildAuditOp({
            ctx,
            schoolId,
            action: 'ATTENDANCE_APPROVED',
            date: input.date,
            workflowMode: 'APPROVED',
            reason: input.remarks || 'Approved by Super Admin',
            extra: { summarySnapshot },
          }),
          buildNotificationOp({
            ctx,
            schoolId,
            category: 'ATTENDANCE_APPROVED',
            title: `Attendance Approved (${input.date})`,
            body: `Super Admin ${ctx.actorName} approved attendance for ${input.date}.`,
            targetEmails: existing?.submittedByEmail ? [existing.submittedByEmail] : undefined,
          }),
        ];

        await fsCommit(ctx.idToken, ops);
        return {
          status: 200,
          body: { success: true, date: input.date, workflowState: 'APPROVED', approvedBy: ctx.actorName, approvedAt: nowIso },
        };
      });

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to approve attendance.' });
    }
  });

  // 4B. SUPER ADMIN: RETURN / REJECT FOR CORRECTION (Mandatory Reason + Version Snapshot)
  router.post('/:schoolId/attendance/return', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'return')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_RETURN',
          message: 'Only Super Admin can return submitted attendance for correction.',
        });
      }

      const schema = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().trim().min(3, 'A mandatory correction reason (at least 3 characters) is required.').max(500),
      });
      const input = schema.parse(req.body || {});

      const result = await withDayLock(schoolId, input.date, async () => {
        const domain = await loadAttendanceDomainData(ctx, schoolId);
        const existing = domain.dayWorkflows.get(input.date);
        const state = existing?.workflowState || 'DRAFT';
        if (state === 'LOCKED') {
          return {
            status: 409,
            body: {
              error: 'ATTENDANCE_ALREADY_LOCKED',
              message: 'Final locked attendance must be unlocked using Admin Unlock PIN first.',
            },
          };
        }
        if (state !== 'SUBMITTED' && state !== 'APPROVED') {
          return {
            status: 409,
            body: {
              error: 'INVALID_WORKFLOW_TRANSITION',
              message: `Only SUBMITTED or APPROVED attendance can be returned for correction (current status: ${state}).`,
            },
          };
        }

        const snap = buildDayMetricsSnapshot(
          input.date,
          domain.activeStaff,
          domain.rawAttendanceDocs,
          domain.leaveDocs,
          domain.parsedCalendar,
        );
        const nowIso = new Date().toISOString();
        const docId = existing?.id || `wf_day_${input.date}`;
        const nextVersion = Number(existing?.version || 1) + 1;
        const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];

        const ops: CommitWriteOp[] = [
          buildSnapshotOp({
            ctx,
            schoolId,
            date: input.date,
            triggerAction: 'RETURNED_FOR_CORRECTION',
            reason: input.reason,
            dayWorkflow: existing,
            daySnap: snap,
          }),
          {
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: existing?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: 'RETURNED_FOR_CORRECTION',
              accessEmails,
              payload: {
                ...(existing?.sourceDoc?.payload || {}),
                date: input.date,
                workflowState: 'RETURNED_FOR_CORRECTION',
                version: nextVersion,
                returnedAt: nowIso,
                returnedBy: ctx.actorName,
                returnedByEmail: ctx.actorEmail,
                correctionReason: input.reason,
                summarySnapshot: toSummarySnapshot(snap.summary),
                departmentSummaries: buildDepartmentSummaries(snap.rows),
              },
              createdByUid: ctx.actorUid,
            },
          },
          buildAuditOp({
            ctx,
            schoolId,
            action: 'ATTENDANCE_RETURNED_FOR_CORRECTION',
            date: input.date,
            workflowMode: 'RETURNED_FOR_CORRECTION',
            reason: input.reason,
            extra: { version: nextVersion },
          }),
          buildNotificationOp({
            ctx,
            schoolId,
            category: 'ATTENDANCE_RETURNED',
            title: `Attendance Returned for Correction (${input.date})`,
            body: `Super Admin ${ctx.actorName} returned attendance for ${input.date}: "${input.reason}". Edit and resubmit required.`,
            targetEmails: existing?.submittedByEmail ? [existing.submittedByEmail] : undefined,
          }),
        ];

        await fsCommit(ctx.idToken, ops);
        return {
          status: 200,
          body: {
            success: true,
            date: input.date,
            workflowState: 'RETURNED_FOR_CORRECTION',
            correctionReason: input.reason,
            version: nextVersion,
          },
        };
      });

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      const status = err instanceof z.ZodError ? 400 : 500;
      const msg = err instanceof z.ZodError ? err.issues[0]?.message || 'Correction reason is required.' : err?.message || 'Unable to return attendance.';
      return res.status(status).json({ error: status === 400 ? 'REASON_REQUIRED' : msg, message: msg });
    }
  });

  // 4C. SUPER ADMIN: FINAL LOCK OR SELF-APPROVE & DIRECT FINAL LOCK
  router.post('/:schoolId/attendance/lock', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'lock')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_LOCK',
          message: 'HR Staff cannot final lock attendance. Submit to Super Admin for Final Lock.',
        });
      }

      const schema = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        selfApprove: z.boolean().optional().default(true),
        remarks: z.string().max(400).optional().default(''),
      });
      const input = schema.parse(req.body || {});

      const result = await withDayLock(schoolId, input.date, async () => {
        const domain = await loadAttendanceDomainData(ctx, schoolId);
        const existing = domain.dayWorkflows.get(input.date);
        const state = existing?.workflowState || 'DRAFT';
        if (state === 'LOCKED') {
          return {
            status: 409,
            body: {
              error: 'ATTENDANCE_ALREADY_LOCKED',
              message: `Attendance for ${input.date} is already Final Locked.`,
            },
          };
        }

        const isDirectSelfApproval = state === 'DRAFT' || state === 'RETURNED_FOR_CORRECTION' || state === 'UNLOCKED_FOR_CORRECTION';
        if (isDirectSelfApproval && input.selfApprove === false) {
          return {
            status: 400,
            body: {
              error: 'SELF_APPROVAL_CONFIRMATION_REQUIRED',
              message: 'Confirm Super Admin self-approval to directly Final Lock Draft attendance.',
            },
          };
        }

        const snap = buildDayMetricsSnapshot(
          input.date,
          domain.activeStaff,
          domain.rawAttendanceDocs,
          domain.leaveDocs,
          domain.parsedCalendar,
        );
        const summarySnapshot = toSummarySnapshot(snap.summary);
        const departmentSummaries = buildDepartmentSummaries(snap.rows);
        const nowIso = new Date().toISOString();
        const docId = existing?.id || `wf_day_${input.date}`;
        const prevPayload = existing?.sourceDoc?.payload || {};
        const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];

        const nextPayload: Record<string, any> = {
          ...prevPayload,
          date: input.date,
          workflowState: 'LOCKED',
          version: Number(prevPayload.version || 1),
          submissionType: isDirectSelfApproval ? 'SUPER_ADMIN_DIRECT' : prevPayload.submissionType || 'HR_SUBMISSION',
          createdBy: prevPayload.createdBy || ctx.actorName,
          createdByEmail: prevPayload.createdByEmail || ctx.actorEmail,
          createdAt: prevPayload.createdAt || nowIso,
          submittedBy: prevPayload.submittedBy || ctx.actorName,
          submittedByEmail: prevPayload.submittedByEmail || ctx.actorEmail,
          submittedAt: prevPayload.submittedAt || nowIso,
          approvedBy: prevPayload.approvedBy || ctx.actorName,
          approvedByEmail: prevPayload.approvedByEmail || ctx.actorEmail,
          approvedAt: prevPayload.approvedAt || nowIso,
          lockedBy: ctx.actorName,
          lockedByEmail: ctx.actorEmail,
          lockedAt: nowIso,
          finalizedBy: ctx.actorName,
          finalizedAt: nowIso,
          summarySnapshot,
          departmentSummaries,
        };

        const ops: CommitWriteOp[] = [
          {
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: existing?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: 'LOCKED',
              accessEmails,
              payload: nextPayload,
              createdByUid: ctx.actorUid,
            },
          },
          buildAuditOp({
            ctx,
            schoolId,
            action: isDirectSelfApproval ? 'ATTENDANCE_SELF_APPROVED_AND_LOCKED' : 'ATTENDANCE_FINAL_LOCKED',
            date: input.date,
            workflowMode: 'LOCKED',
            reason: input.remarks || (isDirectSelfApproval ? 'Super Admin Direct Self-Approval & Final Lock' : 'Final Locked by Super Admin'),
            extra: { summarySnapshot, submissionType: nextPayload.submissionType },
          }),
          buildNotificationOp({
            ctx,
            schoolId,
            category: 'ATTENDANCE_LOCKED',
            title: `Attendance Final Locked (${input.date})`,
            body: `Super Admin ${ctx.actorName} finalized and locked employee attendance for ${input.date}.`,
          }),
        ];

        await fsCommit(ctx.idToken, ops);
        return {
          status: 200,
          body: {
            success: true,
            date: input.date,
            workflowState: 'LOCKED',
            submissionType: nextPayload.submissionType,
            createdBy: nextPayload.createdBy,
            submittedBy: nextPayload.submittedBy,
            approvedBy: nextPayload.approvedBy,
            lockedBy: nextPayload.lockedBy,
            lockedAt: nowIso,
            summarySnapshot,
          },
        };
      });

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to final lock attendance.' });
    }
  });

  // 4D. SUPER ADMIN: UNLOCK FINAL LOCKED ATTENDANCE (Mandatory Reason + Verified PIN + Payroll Flag)
  router.post('/:schoolId/attendance/unlock', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'unlock')) {
        return res.status(403).json({
          error: 'FORBIDDEN_HR_UNLOCK',
          message: 'Only Super Admin can unlock final locked attendance.',
        });
      }

      const schema = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        reason: z.string().trim().min(3, 'A mandatory unlock reason is required.').max(500),
        pin: z.string().trim().min(1, 'Super Admin Unlock PIN is required.'),
      });
      const input = schema.parse(req.body || {});

      const result = await withDayLock(schoolId, input.date, async () => {
        const domain = await loadAttendanceDomainData(ctx, schoolId);
        const pinCheck = verifyUnlockPinAgainstDoc(input.pin, domain.securityDoc);
        if (!pinCheck.valid) {
          return {
            status: pinCheck.reason === 'UNLOCK_PIN_NOT_CONFIGURED' ? 400 : 403,
            body: {
              error: pinCheck.reason || 'INVALID_UNLOCK_PIN',
              message:
                pinCheck.reason === 'UNLOCK_PIN_NOT_CONFIGURED'
                  ? 'Set a Super Admin Unlock PIN before unlocking finalized attendance.'
                  : 'Invalid Super Admin Unlock PIN. Attendance remains Final Locked.',
            },
          };
        }

        const existing = domain.dayWorkflows.get(input.date);
        const monthLabel = input.date.slice(0, 7);
        const monthFin = domain.monthFinalizations.get(monthLabel);
        const isMonthLocked = Boolean(monthFin?.finalized);
        const isDayLocked = existing?.workflowState === 'LOCKED';

        if (!isDayLocked && !isMonthLocked) {
          return {
            status: 409,
            body: {
              error: 'ATTENDANCE_NOT_LOCKED',
              message: `Attendance for ${input.date} is not currently Final Locked.`,
            },
          };
        }

        const snap = buildDayMetricsSnapshot(
          input.date,
          domain.activeStaff,
          domain.rawAttendanceDocs,
          domain.leaveDocs,
          domain.parsedCalendar,
        );
        const nowIso = new Date().toISOString();
        const docId = existing?.id || `wf_day_${input.date}`;
        const nextVersion = Number(existing?.version || 1) + 1;
        const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];

        const ops: CommitWriteOp[] = [
          buildSnapshotOp({
            ctx,
            schoolId,
            date: input.date,
            triggerAction: 'UNLOCKED_FOR_CORRECTION',
            reason: input.reason,
            dayWorkflow: existing,
            daySnap: snap,
          }),
          {
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: existing?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: 'UNLOCKED_FOR_CORRECTION',
              accessEmails,
              payload: {
                ...(existing?.sourceDoc?.payload || {}),
                date: input.date,
                workflowState: 'UNLOCKED_FOR_CORRECTION',
                version: nextVersion,
                unlockedAt: nowIso,
                unlockedBy: ctx.actorName,
                unlockedByEmail: ctx.actorEmail,
                unlockReason: input.reason,
                reopenedAt: nowIso,
                reopenedBy: ctx.actorName,
                reopenReason: input.reason,
              },
              createdByUid: ctx.actorUid,
            },
          },
        ];

        // If month finalization was locked, also mark it unlocked cleanly
        if (monthFin?.sourceDoc && monthFin.finalized) {
          ops.push({
            docPath: `schools/${schoolId}/staff_attendance/${monthFin.sourceDoc.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              status: 'OPEN',
              payload: {
                ...(monthFin.sourceDoc.payload || {}),
                finalized: false,
                unlockedAt: nowIso,
                unlockedByName: ctx.actorName,
                unlockReason: input.reason,
              },
            },
          });
        }

        // Payroll safeguard: check existing salary runs & payroll items for this month, flag instead of silently mutating!
        const payrollImpact = await buildPayrollImpactForMonth(ctx, schoolId, monthLabel);
        for (const runDoc of payrollImpact.monthRuns) {
          const prevDates = Array.isArray(runDoc.payload?.unlockedAttendanceDates)
            ? runDoc.payload.unlockedAttendanceDates
            : [];
          ops.push({
            docPath: `schools/${schoolId}/salary_runs/${runDoc.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(runDoc.payload || {}),
                attendanceUnlockedRecomputeRequired: true,
                unlockedAttendanceDates: Array.from(new Set([...prevDates, input.date])),
                lastAttendanceUnlockAt: nowIso,
                lastAttendanceUnlockReason: input.reason,
                lastAttendanceUnlockedBy: ctx.actorName,
              },
            },
          });
        }
        for (const itemDoc of payrollImpact.monthItems) {
          const prevDates = Array.isArray(itemDoc.payload?.unlockedAttendanceDates)
            ? itemDoc.payload.unlockedAttendanceDates
            : [];
          ops.push({
            docPath: `schools/${schoolId}/payroll_items/${itemDoc.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(itemDoc.payload || {}),
                attendanceUnlockedRecomputeRequired: true,
                unlockedAttendanceDates: Array.from(new Set([...prevDates, input.date])),
                lastAttendanceUnlockAt: nowIso,
                lastAttendanceUnlockReason: input.reason,
                lastAttendanceUnlockedBy: ctx.actorName,
              },
            },
          });
        }

        ops.push(
          buildAuditOp({
            ctx,
            schoolId,
            action: 'ATTENDANCE_UNLOCKED',
            date: input.date,
            workflowMode: 'UNLOCKED_FOR_CORRECTION',
            reason: input.reason,
            extra: {
              version: nextVersion,
              payrollAffected: payrollImpact.hasRuns || payrollImpact.monthItems.length > 0,
              affectedPayrollRunIds: payrollImpact.monthRuns.map((r) => r.id),
            },
          }),
          buildNotificationOp({
            ctx,
            schoolId,
            category: payrollImpact.hasRuns ? 'PAYROLL_RECALC_REQUIRED' : 'ATTENDANCE_UNLOCKED',
            title: payrollImpact.hasRuns
              ? `Attendance Unlocked — Payroll Recalculation Required (${input.date})`
              : `Attendance Unlocked for Correction (${input.date})`,
            body: payrollImpact.hasRuns
              ? `Super Admin ${ctx.actorName} unlocked attendance for ${input.date} (${input.reason}). Existing ${monthLabel} payroll runs have been flagged for explicit recalculation.`
              : `Super Admin ${ctx.actorName} unlocked attendance for ${input.date}: "${input.reason}".`,
          }),
        );

        await fsCommit(ctx.idToken, ops);

        return {
          status: 200,
          body: {
            success: true,
            date: input.date,
            workflowState: 'UNLOCKED_FOR_CORRECTION',
            version: nextVersion,
            unlockReason: input.reason,
            payrollAffected: payrollImpact.hasRuns || payrollImpact.monthItems.length > 0,
            affectedPayrollRunCount: payrollImpact.monthRuns.length,
          },
        };
      });

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      const status = err instanceof z.ZodError ? 400 : 500;
      const msg = err instanceof z.ZodError ? err.issues[0]?.message || 'Unlock reason and PIN are required.' : err?.message || 'Unable to unlock attendance.';
      return res.status(status).json({ error: status === 400 ? 'UNLOCK_VALIDATION_FAILED' : msg, message: msg });
    }
  });

  // 4E. CONTROLLED PAYROLL RECALCULATION AFTER ATTENDANCE UNLOCK
  router.post('/:schoolId/payroll/recalculate-unlocked', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!isModuleEnabledInList(ctx.enabledModules, 'salary') && !isModuleEnabledInList(ctx.enabledModules, 'hr')) {
        return rejectModuleDisabled(res, 'salary');
      }
      if (
        !isSuperAdminActor(ctx) &&
        !hasEffectiveModulePermission(ctx.portalSession, 'salary', 'edit', ctx.enabledModules) &&
        !hasEffectiveModulePermission(ctx.portalSession, 'salary', 'approve', ctx.enabledModules)
      ) {
        return res.status(403).json({ error: 'Permission denied to recalculate payroll.' });
      }

      const schema = z.object({
        monthLabel: z.string().regex(/^\d{4}-\d{2}$/),
        reason: z.string().max(400).optional().default('Recalculated after unlocked attendance correction'),
      });
      const input = schema.parse(req.body || {});

      const [runs, items, staffDocs, rawAttDocs, overtimeDocs, salaryStructs, leaveDocs, calendarDocs] =
        await Promise.all([
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/salary_runs`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/payroll_items`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/overtime_entries`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/employee_salary_structures`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/leave_requests`).catch(() => []),
          fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/calendar_events`).catch(() => []),
        ]);

      const cleanAttDocs = rawAttDocs.filter((r) => !isAttendanceMetaRecord(r));
      const monthRuns = runs.filter((r) => String(r.payload?.monthLabel || '') === input.monthLabel);
      const monthItems = items.filter((i) => String(i.payload?.monthLabel || '') === input.monthLabel);

      if (monthRuns.length === 0 && monthItems.length === 0) {
        return res.status(404).json({ error: `No payroll runs or payslips found for ${input.monthLabel}.` });
      }

      const nowIso = new Date().toISOString();
      const ops: CommitWriteOp[] = [];
      let updatedItemsCount = 0;
      let paidVarianceFlaggedCount = 0;
      const netByRunId = new Map<string, number>();

      for (const item of monthItems) {
        const staffDoc = staffDocs.find((s) => s.id === item.payload?.staffId);
        if (!staffDoc) continue;
        const workingDays = Number(item.payload?.workingDays || 26);
        const calc = computeMonthlyPayslip({
          staffDoc,
          monthLabel: input.monthLabel,
          workingDays,
          salaryDivisorDays: workingDays,
          staffAttendance: cleanAttDocs,
          overtimeEntries: overtimeDocs,
          salaryStructures: salaryStructs as any,
          leaveRequests: leaveDocs,
          calendarEvents: calendarDocs,
        });

        const runId = String(item.payload?.runId || '');
        if (item.status === 'PAID') {
          const origNet = Number(item.payload?.netSalary || 0);
          const variance = calc.netSalary - origNet;
          if (variance !== 0) paidVarianceFlaggedCount += 1;
          netByRunId.set(runId, (netByRunId.get(runId) || 0) + origNet);
          ops.push({
            docPath: `schools/${schoolId}/payroll_items/${item.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              payload: {
                ...(item.payload || {}),
                attendanceUnlockedRecomputeRequired: false,
                postPaidVarianceReviewRequired: variance !== 0,
                postPaidAttendanceVariance: {
                  recalculatedNetSalary: calc.netSalary,
                  originalPaidNetSalary: origNet,
                  netVariance: variance,
                  recalculatedPresentDays: calc.attendance.presentDays,
                  recalculatedAbsentDays: calc.attendance.absentDays,
                  recalculatedHalfDays: calc.attendance.halfDays,
                  recalculatedAt: nowIso,
                  recalculatedBy: ctx.actorName,
                },
              },
            },
          });
        } else {
          updatedItemsCount += 1;
          netByRunId.set(runId, (netByRunId.get(runId) || 0) + calc.netSalary);
          ops.push({
            docPath: `schools/${schoolId}/payroll_items/${item.id}`,
            mode: 'update',
            serverTimestampFields: ['updatedAt'],
            data: {
              status: 'DRAFT',
              payload: {
                ...(item.payload || {}),
                presentDays: calc.attendance.presentDays,
                lateDays: calc.attendance.lateDays,
                halfDays: calc.attendance.halfDays,
                absentDays: calc.attendance.absentDays,
                leaveDays: calc.attendance.leaveDays,
                paidLeaveDays: calc.extendedAttendance.paidLeaveDays,
                unpaidLeaveDays: calc.extendedAttendance.unpaidLeaveDays,
                overtimeHours: calc.overtimeHours,
                overtimePay: calc.overtimePay,
                attendanceDeduction: calc.attendanceDeduction,
                deductions: calc.attendanceDeduction + Number(item.payload?.fixedDeductions || calc.fixedDeductions) + Number(item.payload?.extraDeductions || 0),
                netSalary: calc.netSalary,
                attendanceUnlockedRecomputeRequired: false,
                recalculatedAt: nowIso,
                recalculatedBy: ctx.actorName,
                recalculationReason: input.reason,
              },
            },
          });
        }
      }

      for (const runDoc of monthRuns) {
        const isPaid = runDoc.status === 'PAID';
        ops.push({
          docPath: `schools/${schoolId}/salary_runs/${runDoc.id}`,
          mode: 'update',
          serverTimestampFields: ['updatedAt'],
          data: {
            status: isPaid ? 'PAID' : 'DRAFT',
            payload: {
              ...(runDoc.payload || {}),
              totalNet: isPaid ? runDoc.payload?.totalNet : netByRunId.get(runDoc.id) ?? runDoc.payload?.totalNet,
              attendanceUnlockedRecomputeRequired: false,
              recalculatedAt: nowIso,
              recalculatedBy: ctx.actorName,
              recalculationReason: input.reason,
              postPaidVarianceFlaggedCount: paidVarianceFlaggedCount,
            },
          },
        });
      }

      ops.push(
        buildAuditOp({
          ctx,
          schoolId,
          action: 'PAYROLL_RECALCULATED_AFTER_UNLOCK',
          date: `${input.monthLabel}-01`,
          reason: input.reason,
          extra: {
            monthLabel: input.monthLabel,
            updatedItemsCount,
            paidVarianceFlaggedCount,
          },
        }),
      );

      await fsCommit(ctx.idToken, ops);
      return res.json({
        success: true,
        monthLabel: input.monthLabel,
        updatedItemsCount,
        paidVarianceFlaggedCount,
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Payroll recalculate failed');
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to recalculate payroll.' });
    }
  });

  // 4F. UNIFIED WORKFLOW TRANSITIONS (Compatible endpoint enforcing strict roles & states)
  router.post('/:schoolId/attendance/workflow', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;

      const schema = z.object({
        scope: z.enum(['DAY', 'MONTH']),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        monthLabel: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        action: z.enum([
          'DRAFT',
          'SUBMIT',
          'APPROVE',
          'RETURN',
          'FINALIZE',
          'LOCK',
          'SELF_APPROVE_LOCK',
          'REOPEN',
          'UNLOCK',
        ]),
        reason: z.string().max(400).optional().default(''),
        pin: z.string().max(32).optional(),
      });
      const input = schema.parse(req.body || {});

      if (input.action === 'APPROVE' && !hasAttendanceActionPerm(ctx, 'approve')) {
        return res.status(403).json({ error: 'FORBIDDEN_HR_APPROVAL', message: 'HR Staff cannot approve submitted attendance.' });
      }
      if (input.action === 'RETURN' && !hasAttendanceActionPerm(ctx, 'return')) {
        return res.status(403).json({ error: 'FORBIDDEN_HR_RETURN', message: 'Only Super Admin can return submitted attendance.' });
      }
      if ((input.action === 'FINALIZE' || input.action === 'LOCK' || input.action === 'SELF_APPROVE_LOCK') && !hasAttendanceActionPerm(ctx, 'lock')) {
        return res.status(403).json({ error: 'FORBIDDEN_HR_LOCK', message: 'HR Staff cannot final lock attendance.' });
      }
      if ((input.action === 'REOPEN' || input.action === 'UNLOCK') && !hasAttendanceActionPerm(ctx, 'unlock')) {
        return res.status(403).json({
          error: 'FORBIDDEN_REOPEN_ATTENDANCE',
          message: 'Only Super Admin can unlock finalized attendance.',
        });
      }
      if ((input.action === 'SUBMIT' || input.action === 'DRAFT') && !hasAttendanceActionPerm(ctx, 'submit')) {
        return res.status(403).json({ error: 'Permission denied to submit attendance.' });
      }

      if (input.scope === 'DAY') {
        if (!input.date) return res.status(400).json({ error: 'date is required for DAY workflow.' });
        const targetDate = input.date;

        if ((input.action === 'RETURN' || input.action === 'REOPEN' || input.action === 'UNLOCK') && !input.reason.trim()) {
          return res.status(400).json({ error: 'A mandatory reason is required for this workflow action.' });
        }

        const result = await withDayLock(schoolId, targetDate, async () => {
          const domain = await loadAttendanceDomainData(ctx, schoolId);
          const existing = domain.dayWorkflows.get(targetDate);
          const currentState = existing?.workflowState || 'DRAFT';
          const nowIso = new Date().toISOString();
          const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
          const docId = existing?.id || `wf_day_${targetDate}`;
          const ops: CommitWriteOp[] = [];

          if (input.action === 'UNLOCK' || input.action === 'REOPEN') {
            if (currentState !== 'LOCKED') {
              return { status: 409, body: { error: 'ATTENDANCE_NOT_LOCKED', message: 'Attendance is not locked.' } };
            }
            if (!input.pin) {
              return { status: 400, body: { error: 'UNLOCK_PIN_REQUIRED', message: 'Super Admin Unlock PIN is required.' } };
            }
            const pinCheck = verifyUnlockPinAgainstDoc(input.pin, domain.securityDoc);
            if (!pinCheck.valid) {
              return {
                status: pinCheck.reason === 'UNLOCK_PIN_NOT_CONFIGURED' ? 400 : 403,
                body: { error: pinCheck.reason || 'INVALID_UNLOCK_PIN', message: 'Invalid Super Admin Unlock PIN.' },
              };
            }
          }

          if ((input.action === 'LOCK' || input.action === 'FINALIZE' || input.action === 'SELF_APPROVE_LOCK') && currentState === 'LOCKED') {
            return { status: 409, body: { error: 'ATTENDANCE_ALREADY_LOCKED', message: 'Attendance is already Final Locked.' } };
          }

          if (input.action === 'SUBMIT' && !isSuperAdminActor(ctx) && !isWorkflowEditableByHr(currentState)) {
            return { status: 409, body: { error: 'ATTENDANCE_ALREADY_SUBMITTED', message: `Attendance is currently ${currentState}.` } };
          }

          const snap = buildDayMetricsSnapshot(
            targetDate,
            domain.activeStaff,
            domain.rawAttendanceDocs,
            domain.leaveDocs,
            domain.parsedCalendar,
          );
          const summarySnapshot = toSummarySnapshot(snap.summary);
          const departmentSummaries = buildDepartmentSummaries(snap.rows);

          let nextState: DayAttendanceWorkflowState = currentState;
          if (input.action === 'UNLOCK' || input.action === 'REOPEN') nextState = 'UNLOCKED_FOR_CORRECTION';
          else if (input.action === 'RETURN') nextState = 'RETURNED_FOR_CORRECTION';
          else if (input.action === 'LOCK' || input.action === 'FINALIZE' || input.action === 'SELF_APPROVE_LOCK') nextState = 'LOCKED';
          else if (input.action === 'APPROVE') nextState = 'APPROVED';
          else if (input.action === 'SUBMIT') nextState = 'SUBMITTED';
          else nextState = 'DRAFT';

          const prevPayload = existing?.sourceDoc?.payload || {};
          const nextVersion =
            nextState === 'RETURNED_FOR_CORRECTION' || nextState === 'UNLOCKED_FOR_CORRECTION'
              ? Number(prevPayload.version || 1) + 1
              : Number(prevPayload.version || 1);

          if (nextState === 'RETURNED_FOR_CORRECTION' || nextState === 'UNLOCKED_FOR_CORRECTION') {
            ops.push(
              buildSnapshotOp({
                ctx,
                schoolId,
                date: targetDate,
                triggerAction: nextState,
                reason: input.reason,
                dayWorkflow: existing,
                daySnap: snap,
              }),
            );
          }

          ops.push({
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: existing?.sourceDoc ? 'update' : 'create',
            serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
              status: nextState,
              accessEmails,
              payload: {
                ...prevPayload,
                date: targetDate,
                workflowState: nextState,
                version: nextVersion,
                summarySnapshot,
                departmentSummaries,
                ...(input.action === 'SUBMIT'
                  ? { submittedAt: nowIso, submittedBy: ctx.actorName, submittedByEmail: ctx.actorEmail, submissionType: isSuperAdminActor(ctx) ? 'SUPER_ADMIN_DIRECT' : 'HR_SUBMISSION' }
                  : {}),
                ...(input.action === 'APPROVE'
                  ? { approvedAt: nowIso, approvedBy: ctx.actorName, approvedByEmail: ctx.actorEmail }
                  : {}),
                ...(nextState === 'LOCKED'
                  ? {
                      approvedAt: prevPayload.approvedAt || nowIso,
                      approvedBy: prevPayload.approvedBy || ctx.actorName,
                      lockedAt: nowIso,
                      lockedBy: ctx.actorName,
                      lockedByEmail: ctx.actorEmail,
                      finalizedAt: nowIso,
                      finalizedBy: ctx.actorName,
                    }
                  : {}),
                ...(nextState === 'RETURNED_FOR_CORRECTION'
                  ? { returnedAt: nowIso, returnedBy: ctx.actorName, correctionReason: input.reason }
                  : {}),
                ...(nextState === 'UNLOCKED_FOR_CORRECTION'
                  ? {
                      unlockedAt: nowIso,
                      unlockedBy: ctx.actorName,
                      unlockReason: input.reason,
                      reopenedAt: nowIso,
                      reopenedBy: ctx.actorName,
                      reopenReason: input.reason,
                    }
                  : {}),
              },
              createdByUid: ctx.actorUid,
            },
          });

          ops.push(
            buildAuditOp({
              ctx,
              schoolId,
              action: `WORKFLOW_DAY_${input.action}`,
              date: targetDate,
              workflowMode: nextState,
              reason: input.reason,
            }),
          );

          await fsCommit(ctx.idToken, ops);
          return { status: 200, body: { success: true, scope: 'DAY', action: input.action, workflowState: nextState } };
        });

        return res.status(result.status).json(result.body);
      }

      // MONTH scope
      if (!input.monthLabel) {
        return res.status(400).json({ error: 'monthLabel is required for MONTH workflow.' });
      }
      if ((input.action === 'REOPEN' || input.action === 'UNLOCK') && !input.reason.trim()) {
        return res.status(400).json({ error: 'A reopen reason is required to audit unlocking attendance.' });
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const nowIso = new Date().toISOString();
      const existing = domain.monthFinalizations.get(input.monthLabel);
      const finalized = input.action === 'FINALIZE' || input.action === 'LOCK' || input.action === 'SELF_APPROVE_LOCK';
      const docId = existing?.id || `fin_month_${input.monthLabel}`;
      const monthly = computeMonthlyEmployeeSummaries({
        staff: domain.activeStaff,
        monthLabel: input.monthLabel,
        staffAttendance: domain.rawAttendanceDocs,
        calendarEvents: domain.calendarDocs,
        overtimeEntries: domain.overtimeDocs,
        leaveRequests: domain.leaveDocs,
      });

      const ops: CommitWriteOp[] = [
        {
          docPath: `schools/${schoolId}/staff_attendance/${docId}`,
          mode: existing?.sourceDoc ? 'update' : 'create',
          serverTimestampFields: existing?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
          data: {
            id: docId,
            schoolId,
            recordType: ATTENDANCE_FINALIZATION_RECORD_TYPE,
            status: finalized ? 'FINALIZED' : 'OPEN',
            accessEmails,
            payload: {
              monthLabel: input.monthLabel,
              finalized,
              workingDaysCount: monthly.calendar.workingDaysCount,
              holidayDaysCount: monthly.calendar.holidayDaysCount,
              weeklyOffDaysCount: monthly.calendar.weeklyOffDaysCount,
              totalEmployees: domain.activeStaff.length,
              ...(finalized
                ? { finalizedAt: nowIso, finalizedByName: ctx.actorName, finalizedByEmail: ctx.actorEmail }
                : { unlockedAt: nowIso, unlockedByName: ctx.actorName, unlockReason: input.reason }),
            },
            createdByUid: ctx.actorUid,
          },
        },
        buildAuditOp({
          ctx,
          schoolId,
          action: `WORKFLOW_MONTH_${input.action}`,
          date: input.monthLabel,
          reason: input.reason,
        }),
      ];

      await fsCommit(ctx.idToken, ops);
      return res.json({ success: true, scope: 'MONTH', action: input.action });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance workflow transition failed');
      const status = err instanceof z.ZodError ? 400 : 500;
      return res.status(status).json({ error: err?.message || 'Unable to update attendance workflow.' });
    }
  });

  // 5. MONTHLY SUMMARY
  router.get('/:schoolId/attendance/monthly', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view monthly attendance.' });
      }

      const monthLabel = String(req.query.month || new Date().toISOString().slice(0, 7)).slice(0, 7);
      const departmentId = String(req.query.departmentId || '').trim();
      const search = String(req.query.search || '').trim().toLowerCase();

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      if (
        departmentId &&
        !domain.scope.isGlobal &&
        domain.scope.allowedDeptIds.size > 0 &&
        !domain.scope.allowedDeptIds.has(departmentId)
      ) {
        return res.status(403).json({
          error: 'DEPARTMENT_SCOPE_FORBIDDEN',
          message: 'Department Incharge cannot view monthly attendance for an unauthorized department.',
        });
      }

      const monthly = computeMonthlyEmployeeSummaries({
        staff: domain.scopedStaff,
        monthLabel,
        staffAttendance: domain.rawAttendanceDocs,
        calendarEvents: domain.calendarDocs,
        overtimeEntries: domain.overtimeDocs,
        leaveRequests: domain.leaveDocs,
      });

      let rows = monthly.rows;
      if (departmentId) rows = rows.filter((r) => r.departmentId === departmentId);
      if (search) {
        rows = rows.filter(
          (r) =>
            r.staffName.toLowerCase().includes(search) ||
            r.employeeCode.toLowerCase().includes(search) ||
            r.designation.toLowerCase().includes(search),
        );
      }

      return res.json({
        monthLabel,
        finalized: Boolean(domain.monthFinalizations.get(monthLabel)?.finalized),
        finalizationRecord: domain.monthFinalizations.get(monthLabel) || null,
        calendarSummary: {
          workingDaysCount: monthly.calendar.workingDaysCount,
          holidayDaysCount: monthly.calendar.holidayDaysCount,
          weeklyOffDaysCount: monthly.calendar.weeklyOffDaysCount,
          vacationDaysCount: monthly.calendar.vacationDaysCount,
          recommendedSalaryDivisorDays: monthly.calendar.recommendedSalaryDivisorDays,
        },
        rows,
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Monthly attendance failed');
      return res.status(500).json({ error: err?.message || 'Unable to load monthly attendance.' });
    }
  });

  // 6. INDIVIDUAL EMPLOYEE DETAIL
  router.get('/:schoolId/attendance/employee/:employeeId', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId, employeeId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;

      const monthLabel = String(req.query.month || new Date().toISOString().slice(0, 7)).slice(0, 7);
      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const emp = domain.staffDocs.find((s) => s.id === employeeId);
      if (!emp) return res.status(404).json({ error: 'Employee not found.' });

      if (!doesEmployeeBelongToScope(emp, domain.scope, ctx.actorEmail, { allowSelf: true })) {
        return res.status(403).json({
          error: 'DEPARTMENT_SCOPE_FORBIDDEN',
          message: 'You cannot inspect attendance details for an employee outside your department.',
        });
      }

      const monthly = computeMonthlyEmployeeSummaries({
        staff: [emp],
        monthLabel,
        staffAttendance: domain.rawAttendanceDocs,
        calendarEvents: domain.calendarDocs,
        overtimeEntries: domain.overtimeDocs,
        leaveRequests: domain.leaveDocs,
      });

      return res.json({
        monthLabel,
        employee: {
          id: emp.id,
          name: emp.payload?.name || 'Employee',
          employeeCode: emp.payload?.employeeCode || '',
          departmentName: emp.payload?.departmentName || 'General',
          designation: getEmployeeDesignationCategory(emp),
        },
        summary: monthly.rows[0] || null,
        days: monthly.calendar.days,
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Employee attendance detail failed');
      return res.status(500).json({ error: err?.message || 'Unable to load employee attendance detail.' });
    }
  });

  // 7. AUDIT LOGS (Immutable read-only)
  router.get('/:schoolId/attendance/audit-logs', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'audit_view')) {
        return res.status(403).json({ error: 'Permission denied to view attendance audit logs.' });
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const dateFilter = String(req.query.date || '').trim();
      const monthFilter = String(req.query.month || '').trim();

      let logs = [...domain.auditDocs].sort((a, b) =>
        String(b.payload?.timestamp || b.createdAt || '').localeCompare(String(a.payload?.timestamp || a.createdAt || '')),
      );
      if (dateFilter) {
        logs = logs.filter((l) => String(l.payload?.date || '') === dateFilter);
      } else if (monthFilter) {
        logs = logs.filter((l) => String(l.payload?.date || '').startsWith(monthFilter));
      }

      if (!domain.scope.isGlobal) {
        const scopedIds = new Set(domain.scopedStaff.map((s) => s.id));
        logs = logs.map((l) => {
          const changes = Array.isArray(l.payload?.changes)
            ? l.payload.changes.filter((c: any) => scopedIds.has(c.staffId))
            : [];
          return { ...l, payload: { ...l.payload, changes } };
        });
      }

      return res.json({ records: logs });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance audit logs failed');
      return res.status(500).json({ error: err?.message || 'Unable to fetch attendance audit logs.' });
    }
  });

  // 8. COMPREHENSIVE REPORTS HUB (12 Report Types incl. Locked Attendance & Pending Approvals)
  router.get('/:schoolId/attendance/reports', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'export') && !hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to generate attendance reports.' });
      }

      const type = String(req.query.type || 'daily').toLowerCase();
      const date = String(req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const month = String(req.query.month || date.slice(0, 7)).slice(0, 7);
      const departmentId = String(req.query.departmentId || '').trim();
      const employeeId = String(req.query.employeeId || '').trim();

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const scopedEmployees = departmentId
        ? domain.scopedStaff.filter((s) => s.payload?.departmentId === departmentId)
        : domain.scopedStaff;

      const monthly = computeMonthlyEmployeeSummaries({
        staff: scopedEmployees,
        monthLabel: month,
        staffAttendance: domain.rawAttendanceDocs,
        calendarEvents: domain.calendarDocs,
        overtimeEntries: domain.overtimeDocs,
        leaveRequests: domain.leaveDocs,
      });

      const daySnap = buildDayMetricsSnapshot(
        date,
        scopedEmployees,
        domain.rawAttendanceDocs,
        domain.leaveDocs,
        domain.parsedCalendar,
      );

      if (type === 'locked') {
        const lockedDays = Array.from(domain.dayWorkflows.values())
          .filter((wf) => normalizeWorkflowState(wf.workflowState) === 'LOCKED' && (!month || wf.date.startsWith(month)))
          .sort((a, b) => b.date.localeCompare(a.date));
        return res.json({
          title: `Locked Attendance Report — ${month}`,
          periodLabel: month,
          summaryItems: [{ label: 'Final Locked Days', value: lockedDays.length }],
          headers: ['Date', 'Type', 'Submitted By', 'Approved By', 'Locked By', 'Locked At', 'Present', 'Absent', 'Half Day', 'Leave'],
          rows: lockedDays.map((wf) => [
            wf.date,
            wf.submissionType === 'SUPER_ADMIN_DIRECT' ? 'Direct Self-Approval' : 'HR + Super Admin',
            wf.submittedBy || '—',
            wf.approvedBy || '—',
            wf.lockedBy || wf.finalizedBy || 'Admin',
            (wf.lockedAt || wf.finalizedAt || '').slice(0, 16).replace('T', ' '),
            wf.summarySnapshot?.present ?? '—',
            wf.summarySnapshot?.absent ?? '—',
            wf.summarySnapshot?.halfDay ?? '—',
            wf.summarySnapshot?.leave ?? '—',
          ]),
        });
      }

      if (type === 'pending_approvals') {
        const pendingDays = Array.from(domain.dayWorkflows.values())
          .filter((wf) => ['SUBMITTED', 'APPROVED', 'RETURNED_FOR_CORRECTION'].includes(normalizeWorkflowState(wf.workflowState)))
          .sort((a, b) => b.date.localeCompare(a.date));
        return res.json({
          title: `Pending Attendance Approvals & Returns Report`,
          periodLabel: month,
          summaryItems: [
            { label: 'Pending Review', value: pendingDays.filter((d) => d.workflowState === 'SUBMITTED').length },
            { label: 'Returned for Correction', value: pendingDays.filter((d) => d.workflowState === 'RETURNED_FOR_CORRECTION').length },
          ],
          headers: ['Date', 'Workflow Status', 'Submitted By', 'Submitted At', 'Present', 'Absent', 'Half Day', 'Notes / Correction Reason'],
          rows: pendingDays.map((wf) => [
            wf.date,
            wf.workflowState.replace(/_/g, ' '),
            wf.submittedBy || '—',
            (wf.submittedAt || '').slice(0, 16).replace('T', ' ') || '—',
            wf.summarySnapshot?.present ?? '—',
            wf.summarySnapshot?.absent ?? '—',
            wf.summarySnapshot?.halfDay ?? '—',
            wf.correctionReason || 'Awaiting Super Admin review',
          ]),
        });
      }

      if (type === 'monthly') {
        return res.json({
          title: `Monthly Attendance Report — ${month}`,
          periodLabel: month,
          summaryItems: [
            { label: 'Employees', value: monthly.rows.length },
            { label: 'Working Days', value: monthly.calendar.workingDaysCount },
          ],
          headers: ['Emp ID', 'Employee', 'Department', 'Present', 'Late', 'Absent', 'Half Day', 'Leave', 'OT Hrs', 'Payable Days'],
          rows: monthly.rows.map((r) => [
            r.employeeCode,
            r.staffName,
            r.departmentName,
            r.presentDays,
            r.lateDays,
            r.absentDays,
            r.halfDays,
            r.paidLeaveDays + r.unpaidLeaveDays,
            r.overtimeHours,
            r.payableDays,
          ]),
        });
      }

      if (type === 'department') {
        const deptAgg = new Map<string, { dept: string; headcount: number; present: number; absent: number; late: number; half: number; leave: number; ot: number }>();
        for (const r of monthly.rows) {
          const cur = deptAgg.get(r.departmentName) || {
            dept: r.departmentName,
            headcount: 0,
            present: 0,
            absent: 0,
            late: 0,
            half: 0,
            leave: 0,
            ot: 0,
          };
          cur.headcount += 1;
          cur.present += r.presentDays;
          cur.absent += r.absentDays;
          cur.late += r.lateDays;
          cur.half += r.halfDays;
          cur.leave += r.paidLeaveDays + r.unpaidLeaveDays;
          cur.ot += r.overtimeHours;
          deptAgg.set(r.departmentName, cur);
        }
        const list = Array.from(deptAgg.values());
        return res.json({
          title: `Department-Wise Attendance Report — ${month}`,
          periodLabel: month,
          summaryItems: [{ label: 'Departments', value: list.length }, { label: 'Employees', value: monthly.rows.length }],
          headers: ['Department', 'Employees', 'Present Days', 'Late Occurrences', 'Absent Days', 'Half Days', 'Leaves', 'Overtime Hrs'],
          rows: list.map((d) => [d.dept, d.headcount, d.present, d.late, d.absent, d.half, d.leave, d.ot.toFixed(1)]),
        });
      }

      if (type === 'employee') {
        const target = monthly.rows.find((r) => r.staffId === employeeId) || monthly.rows[0];
        const detailRows = target
          ? Object.values(target.dayDetails)
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((d) => [
                d.date,
                d.status.replace(/_/g, ' ').toUpperCase(),
                d.inTime || '—',
                d.outTime || '—',
                `${d.workingHours}h`,
                `${d.lateMinutes}m`,
                d.remarks || '—',
              ])
          : [];
        return res.json({
          title: `Employee-Wise Attendance Report — ${target?.staffName || 'Employee'} (${month})`,
          periodLabel: month,
          summaryItems: target
            ? [
                { label: 'Present', value: target.presentDays },
                { label: 'Absent', value: target.absentDays },
                { label: 'Payable Days', value: target.payableDays },
              ]
            : [],
          headers: ['Date', 'Status', 'Check In', 'Check Out', 'Working Hrs', 'Late Min', 'Remarks'],
          rows: detailRows,
        });
      }

      if (type === 'absent' || type === 'late' || type === 'half_day' || type === 'leave' || type === 'overtime') {
        const filtered = daySnap.rows.filter((r) => {
          if (type === 'absent') return r.status === 'absent';
          if (type === 'late') return r.isLate || r.lateMinutes > 0;
          if (type === 'half_day') return r.status === 'half_day';
          if (type === 'leave') {
            return r.status === 'paid_leave' || r.status === 'unpaid_leave' || r.status === 'leave' || r.status === 'comp_off';
          }
          return r.overtimeHours > 0;
        });
        return res.json({
          title: `${type.replace('_', ' ').toUpperCase()} Report — ${date}`,
          periodLabel: date,
          summaryItems: [{ label: 'Matched Staff', value: filtered.length }],
          headers: ['Emp ID', 'Employee', 'Department', 'Designation', 'In', 'Out', 'Late (m)', 'OT (h)', 'Status', 'Remarks'],
          rows: filtered.map((r) => [
            r.employeeCode,
            r.name,
            r.departmentName,
            r.designation,
            r.inTime || '—',
            r.outTime || '—',
            r.lateMinutes,
            r.overtimeHours,
            r.status.replace(/_/g, ' ').toUpperCase(),
            r.remarks || '—',
          ]),
        });
      }

      if (type === 'correction') {
        const corrRows: Array<Array<unknown>> = [];
        for (const log of domain.auditDocs) {
          const p = log.payload || {};
          if (month && !String(p.date || '').startsWith(month)) continue;
          const changes = Array.isArray(p.changes) ? p.changes : [];
          if (changes.length > 0) {
            for (const ch of changes) {
              corrRows.push([
                p.date || ch.date || '—',
                ch.employeeCode || '—',
                ch.staffName || '—',
                `${ch.previousStatus} (${ch.previousInTime || '—'}/${ch.previousOutTime || '—'})`,
                `${ch.newStatus} (${ch.newInTime || '—'}/${ch.newOutTime || '—'})`,
                p.reason || '—',
                p.actorName || 'Admin',
              ]);
            }
          } else if (
            String(p.action || '').includes('RETURN') ||
            String(p.action || '').includes('UNLOCK') ||
            String(p.action || '').includes('REOPEN')
          ) {
            corrRows.push([
              p.date || '—',
              'ALL',
              p.action || 'WORKFLOW',
              '—',
              p.workflowMode || '—',
              p.reason || '—',
              p.actorName || 'Super Admin',
            ]);
          }
        }
        return res.json({
          title: `Attendance Correction Audit Report — ${month}`,
          periodLabel: month,
          summaryItems: [{ label: 'Corrections Logged', value: corrRows.length }],
          headers: ['Date', 'Emp ID', 'Employee', 'Previous', 'Updated', 'Reason', 'Modified By'],
          rows: corrRows,
        });
      }

      return res.json({
        title: `Daily Attendance Report — ${date}`,
        periodLabel: date,
        summaryItems: [
          { label: 'Total', value: daySnap.summary.totalEmployees },
          { label: 'Present', value: daySnap.summary.presentToday },
          { label: 'Absent', value: daySnap.summary.absentToday },
          { label: 'Late', value: daySnap.summary.lateArrivals },
        ],
        headers: ['Emp ID', 'Employee', 'Department', 'Designation', 'Shift', 'In', 'Out', 'Late(m)', 'Hrs', 'Status', 'Remarks'],
        rows: daySnap.rows.map((r) => [
          r.employeeCode,
          r.name,
          r.departmentName,
          r.designation,
          r.shift,
          r.inTime || '—',
          r.outTime || '—',
          r.lateMinutes,
          r.workingHours,
          r.status.replace(/_/g, ' ').toUpperCase(),
          r.remarks || '—',
        ]),
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance report failed');
      return res.status(500).json({ error: err?.message || 'Unable to generate attendance report.' });
    }
  });
}

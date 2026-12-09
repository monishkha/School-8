import crypto from 'crypto';
import express, { Response } from 'express';
import { z } from 'zod';
import { CommitWriteOp, fsCommit, fsGetDoc, fsListCollection } from './firestoreRest.ts';
import type { AuthenticatedRequest, SharedSchoolContext } from './employeeRoutes.ts';
import {
  ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
  ATTENDANCE_FINALIZATION_RECORD_TYPE,
  calculateDetailedAttendanceMetrics,
  computeMonthlyEmployeeSummaries,
  extractCalendarDataFromEvents,
  extractDayWorkflows,
  extractMonthlyFinalizations,
  getPreviousWorkingDate,
  isAttendanceMetaRecord,
  normalizeStatusValue,
  resolveCalendarDay,
  validateAttendanceTimeRequirements,
} from '../src/lib/attendanceEngine.ts';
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
  | 'approve'
  | 'finalize'
  | 'reopen'
  | 'export';

export interface AttendanceDepartmentScope {
  isGlobal: boolean;
  allowedDeptIds: Set<string>;
  allowedDeptKeywords: string[];
  allowedRoleKeywords: string[];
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

/**
 * Enforces that ONLY assigned class teachers (or active substitute teachers for that date)
 * can mark or modify Student Attendance (`attendance` subcollection).
 * School Admin and HR roles are explicitly blocked from taking student attendance.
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

  if (ctx.isSchoolAdmin || isHrRoleSession(ctx.portalSession)) {
    return {
      allowed: false,
      status: 403,
      error: 'STUDENT_ATTENDANCE_TEACHER_ONLY',
      message:
        'Student attendance can only be marked by Assigned Class Teachers. School Admin and HR do not take student attendance.',
    };
  }

  const roleKey = String(ctx.roleKey || '').toLowerCase();
  const roleName = String(ctx.portalSession.roleName || '').toLowerCase();
  const isTeacherActor =
    roleKey === 'teacher' ||
    Boolean(ctx.memberDoc?.payload?.isTeacher) ||
    roleName.includes('teacher');

  if (!isTeacherActor) {
    return {
      allowed: false,
      status: 403,
      error: 'STUDENT_ATTENDANCE_TEACHER_ONLY',
      message: 'Only teachers assigned as class teachers can mark or edit student attendance.',
    };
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
    ctx.isSchoolAdmin ||
    ctx.isPlatformOwner ||
    isHrRoleSession(ctx.portalSession) ||
    ['hr_manager', 'hr', 'principal', 'vice_principal', 'super_admin'].includes(rk) ||
    ctx.permissions.includes('*') ||
    ctx.permissions.includes('hr.manage');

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
  if (
    ctx.isSchoolAdmin ||
    ctx.isPlatformOwner ||
    isHrRoleSession(ctx.portalSession) ||
    ['hr_manager', 'hr', 'principal', 'vice_principal'].includes(ctx.roleKey) ||
    ctx.permissions.includes('*') ||
    ctx.permissions.includes('hr.manage')
  ) {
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

  if (action === 'reopen') {
    return perms.has('hr.reopen');
  }
  if (action === 'finalize') {
    return perms.has('hr.finalize') || perms.has('hr.approve');
  }
  if (action === 'approve') {
    return (
      perms.has('hr.approve') ||
      perms.has('leave_hr.approve') ||
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'approve', ctx.enabledModules)
    );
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
  if (action === 'mark' || action === 'edit') {
    return (
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'create', ctx.enabledModules) ||
      hasEffectiveModulePermission(ctx.portalSession, 'hr', 'edit', ctx.enabledModules) ||
      perms.has('attendance.take') ||
      (isDeptLead && (perms.has('hr.view') || perms.has('staff.view') || perms.has('attendance.view')))
    );
  }
  // action === 'view'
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
    const [staffDocs, rawAttendanceDocs, calendarDocs, leaveDocs, overtimeDocs, deptDocs, auditDocs] =
      await Promise.all([
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/staff_attendance`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/calendar_events`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/leave_requests`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/overtime_entries`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/departments`).catch(() => []),
        fsListCollection<SchoolEntityDoc<any>>(ctx.idToken, `schools/${schoolId}/attendance_audit_logs`).catch(() => []),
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
      const isLate = Boolean(rp.isLate) || lateMinutes > 0 || status === 'late';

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
        workflowState: 'DRAFT',
      };
      const monthFinalization = domain.monthFinalizations.get(monthLabel) || null;

      return res.json({
        date,
        prevWorkingDate,
        calendarDay: todaySnap.calendarDay,
        workflowState: dayWorkflow.workflowState,
        dayWorkflow,
        monthFinalization,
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
      const dayWorkflow = domain.dayWorkflows.get(date) || { date, workflowState: 'DRAFT' };
      const monthFinalization = domain.monthFinalizations.get(monthLabel) || null;

      return res.json({
        date,
        calendarDay: snapshot.calendarDay,
        policy: domain.parsedCalendar.config.policy,
        workflowState: dayWorkflow.workflowState,
        dayWorkflow,
        monthFinalization,
        summary: snapshot.summary,
        totalCount,
        page: safePage,
        pageSize,
        totalPages,
        rows: pagedRows,
        permissions: {
          canView: hasAttendanceActionPerm(ctx, 'view'),
          canMark: hasAttendanceActionPerm(ctx, 'mark'),
          canEdit: hasAttendanceActionPerm(ctx, 'edit'),
          canApprove: hasAttendanceActionPerm(ctx, 'approve'),
          canFinalize: hasAttendanceActionPerm(ctx, 'finalize'),
          canReopen: hasAttendanceActionPerm(ctx, 'reopen'),
          canExport: hasAttendanceActionPerm(ctx, 'export'),
          isGlobalScope: domain.scope.isGlobal,
        },
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Daily attendance query failed');
      return res.status(500).json({ error: err?.message || 'Unable to fetch daily attendance.' });
    }
  });

  // 3. MARK / UPDATE ATTENDANCE (Single & Bulk Transactional Upsert + Audit Trail)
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
        mode: z.enum(['DRAFT', 'SUBMITTED', 'FINALIZED']).optional(),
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
              leaveType: z.string().max(60).optional(),
              remarks: z.string().max(400).optional().default(''),
              overrideHoliday: z.boolean().optional().default(false),
            }),
          )
          .min(1),
      });

      const input = schema.parse(req.body || {});
      if (!hasAttendanceActionPerm(ctx, 'mark') && !hasAttendanceActionPerm(ctx, 'edit')) {
        return res.status(403).json({ error: 'Permission denied to mark or edit employee attendance.' });
      }
      if (input.mode === 'SUBMITTED' && !hasAttendanceActionPerm(ctx, 'approve') && !hasAttendanceActionPerm(ctx, 'mark')) {
        return res.status(403).json({ error: 'Permission denied to submit attendance.' });
      }
      if (input.mode === 'FINALIZED' && !hasAttendanceActionPerm(ctx, 'finalize')) {
        return res.status(403).json({ error: 'Permission denied to finalize attendance.' });
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const monthLabel = input.date.slice(0, 7);
      const monthFin = domain.monthFinalizations.get(monthLabel);
      if (monthFin?.finalized) {
        return res.status(409).json({
          error: 'ATTENDANCE_FINALIZED_LOCKED',
          message: `Monthly attendance for ${monthLabel} is finalized. Authorized users must reopen it before editing.`,
        });
      }

      const existingDayWorkflow = domain.dayWorkflows.get(input.date);
      if (existingDayWorkflow?.workflowState === 'FINALIZED') {
        return res.status(409).json({
          error: 'ATTENDANCE_FINALIZED_LOCKED',
          message: `Attendance for ${input.date} is finalized. Reopen attendance before modifying records.`,
        });
      }

      const calDay = resolveCalendarDay(input.date, domain.parsedCalendar);
      const policy = domain.parsedCalendar.config.policy;
      const shifts = policy.shifts || [];

      const existingByStaff = new Map<string, SchoolEntityDoc<any>>();
      for (const rec of domain.rawAttendanceDocs) {
        if (isAttendanceMetaRecord(rec)) continue;
        if (String(rec.payload?.date || '').trim() !== input.date) continue;
        if (rec.payload?.staffId) existingByStaff.set(String(rec.payload.staffId), rec);
      }

      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const ops: CommitWriteOp[] = [];
      const auditChanges: Array<Record<string, any>> = [];
      let createdCount = 0;
      let updatedCount = 0;

      for (const item of input.entries) {
        const emp = domain.activeStaff.find((s) => s.id === item.staffId);
        if (!emp) {
          return res.status(404).json({ error: `Employee "${item.staffId}" not found or inactive.` });
        }
        if (!doesEmployeeBelongToScope(emp, domain.scope, ctx.actorEmail, { allowSelf: false })) {
          return res.status(403).json({
            error: 'DEPARTMENT_SCOPE_FORBIDDEN',
            message: `You do not have permission to mark attendance for ${emp.payload?.name || emp.id} (${emp.payload?.departmentName || 'unauthorized department'}).`,
          });
        }

        const normStatus = normalizeStatusValue(item.status);
        if (normStatus === 'not_marked') {
          return res.status(400).json({ error: `Invalid attendance status "${item.status}".` });
        }
        if (normStatus === 'work_from_home' && policy.enableWfhStatus === false) {
          return res.status(400).json({ error: 'Work From Home status is disabled in Attendance Policy.' });
        }
        if (normStatus === 'comp_off' && policy.enableCompOffStatus === false) {
          return res.status(400).json({ error: 'Compensatory Off status is disabled in Attendance Policy.' });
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
          return res.status(400).json({
            error: `${ep.name || item.staffId}: ${validationErr}`,
          });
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

        const existingRec = existingByStaff.get(emp.id);
        const oldStatus = existingRec ? normalizeStatusValue(existingRec.payload?.status || existingRec.status) : null;
        const oldIn = String(existingRec?.payload?.inTime || '');
        const oldOut = String(existingRec?.payload?.outTime || '');
        const isModifyingSaved =
          Boolean(existingRec) &&
          (oldStatus !== normStatus || oldIn !== (item.inTime || '') || oldOut !== (item.outTime || ''));

        if (isModifyingSaved && existingDayWorkflow?.workflowState === 'SUBMITTED' && !String(input.editReason || '').trim()) {
          return res.status(400).json({
            error: 'EDIT_REASON_REQUIRED',
            message: 'A mandatory edit reason is required when modifying submitted attendance records.',
          });
        }

        // Convert legacy 'late' to 'present' + isLate flag cleanly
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
          isLate: metrics.isLate,
          lateMinutes: metrics.lateMinutes,
          earlyDepartureMinutes: metrics.earlyDepartureMinutes,
          workingHours: metrics.workingHours,
          overtimeHours: metrics.overtimeHours,
          leaveType: item.leaveType || '',
          remarks: item.remarks || '',
          calendarDayType: calDay.dayType,
          overrideHoliday: Boolean(item.overrideHoliday),
          markedBy: ctx.actorName,
          markedByEmail: ctx.actorEmail,
          editReason: input.editReason || '',
          updatedAtIso: new Date().toISOString(),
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
          ops.push({
            docPath: `schools/${schoolId}/staff_attendance/${docId}`,
            mode: 'create',
            serverTimestampFields: ['createdAt', 'updatedAt'],
            data: {
              id: docId,
              schoolId,
              recordType: 'staff_attendance',
              status: storedStatus.toUpperCase(),
              userEmail: normalizeEmail(emp.userEmail || ep.email) || null,
              accessEmails,
              payload,
              createdByUid: ctx.actorUid,
            },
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
            lateMinutes: metrics.lateMinutes,
            earlyDepartureMinutes: metrics.earlyDepartureMinutes,
            workingHours: metrics.workingHours,
          });
        }

        // Auto-sync overtime entry when overtimeHours > 0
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

      if (input.mode) {
        const wfDocId = existingDayWorkflow?.id || `wf_day_${input.date}`;
        const nowIso = new Date().toISOString();
        const wfPayload: Record<string, any> = {
          ...(existingDayWorkflow?.sourceDoc?.payload || {}),
          date: input.date,
          workflowState: input.mode,
          ...(input.mode === 'SUBMITTED' ? { submittedAt: nowIso, submittedBy: ctx.actorName } : {}),
          ...(input.mode === 'FINALIZED' ? { finalizedAt: nowIso, finalizedBy: ctx.actorName } : {}),
        };
        ops.push({
          docPath: `schools/${schoolId}/staff_attendance/${wfDocId}`,
          mode: existingDayWorkflow?.sourceDoc ? 'update' : 'create',
          serverTimestampFields: existingDayWorkflow?.sourceDoc ? ['updatedAt'] : ['createdAt', 'updatedAt'],
          data: {
            id: wfDocId,
            schoolId,
            recordType: ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE,
            status: input.mode,
            accessEmails,
            payload: wfPayload,
            createdByUid: ctx.actorUid,
          },
        });
      }

      if (auditChanges.length > 0) {
        const attAuditId = makeId('aaud');
        ops.push({
          docPath: `schools/${schoolId}/attendance_audit_logs/${attAuditId}`,
          mode: 'create',
          serverTimestampFields: ['createdAt', 'updatedAt'],
          data: {
            id: attAuditId,
            schoolId,
            recordType: 'attendance_audit_log',
            status: 'LOGGED',
            accessEmails,
            payload: {
              action: input.bulkAction ? `BULK_${input.bulkAction}` : updatedCount > 0 ? 'ATTENDANCE_UPDATED' : 'ATTENDANCE_MARKED',
              date: input.date,
              workflowMode: input.mode || existingDayWorkflow?.workflowState || 'DRAFT',
              reason: input.editReason || '',
              actorName: ctx.actorName,
              actorEmail: ctx.actorEmail,
              changesCount: auditChanges.length,
              changes: auditChanges.slice(0, 50),
            },
            createdByUid: ctx.actorUid,
          },
        });
      }

      await fsCommit(ctx.idToken, ops);

      return res.json({
        success: true,
        date: input.date,
        createdCount,
        updatedCount,
        workflowState: input.mode || existingDayWorkflow?.workflowState || 'DRAFT',
      });
    } catch (err: any) {
      recordServerError(req.path, err?.message || 'Attendance mark failed');
      const status = err instanceof z.ZodError ? 400 : err?.statusCode || 500;
      return res.status(status).json({ error: err?.message || 'Unable to save attendance.' });
    }
  });

  // 4. WORKFLOW TRANSITIONS (DRAFT -> SUBMITTED -> FINALIZED, REOPEN)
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
        action: z.enum(['DRAFT', 'SUBMIT', 'FINALIZE', 'REOPEN']),
        reason: z.string().max(400).optional().default(''),
      });
      const input = schema.parse(req.body || {});

      if (input.action === 'REOPEN') {
        if (!hasAttendanceActionPerm(ctx, 'reopen')) {
          return res.status(403).json({
            error: 'FORBIDDEN_REOPEN_ATTENDANCE',
            message: 'Only authorized admins/HR managers can reopen finalized attendance.',
          });
        }
        if (!input.reason.trim()) {
          return res.status(400).json({ error: 'A reopen reason is required to audit unlocking attendance.' });
        }
      } else if (input.action === 'FINALIZE') {
        if (!hasAttendanceActionPerm(ctx, 'finalize')) {
          return res.status(403).json({ error: 'Permission denied to finalize attendance.' });
        }
      } else if (input.action === 'SUBMIT') {
        if (!hasAttendanceActionPerm(ctx, 'approve') && !hasAttendanceActionPerm(ctx, 'mark')) {
          return res.status(403).json({ error: 'Permission denied to submit attendance.' });
        }
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const accessEmails = ctx.school.accessEmails || [ctx.actorEmail];
      const nowIso = new Date().toISOString();
      const ops: CommitWriteOp[] = [];

      if (input.scope === 'DAY') {
        if (!input.date) return res.status(400).json({ error: 'date is required for DAY workflow.' });
        const existing = domain.dayWorkflows.get(input.date);
        const nextState =
          input.action === 'REOPEN'
            ? 'DRAFT'
            : input.action === 'FINALIZE'
              ? 'FINALIZED'
              : input.action === 'SUBMIT'
                ? 'SUBMITTED'
                : 'DRAFT';
        const docId = existing?.id || `wf_day_${input.date}`;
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
              ...(existing?.sourceDoc?.payload || {}),
              date: input.date,
              workflowState: nextState,
              ...(input.action === 'SUBMIT' ? { submittedAt: nowIso, submittedBy: ctx.actorName } : {}),
              ...(input.action === 'FINALIZE' ? { finalizedAt: nowIso, finalizedBy: ctx.actorName } : {}),
              ...(input.action === 'REOPEN' ? { reopenedAt: nowIso, reopenedBy: ctx.actorName, reopenReason: input.reason } : {}),
            },
            createdByUid: ctx.actorUid,
          },
        });
      } else {
        if (!input.monthLabel) {
          return res.status(400).json({ error: 'monthLabel is required for MONTH workflow.' });
        }
        const existing = domain.monthFinalizations.get(input.monthLabel);
        const finalized = input.action === 'FINALIZE';
        const docId = existing?.id || `fin_month_${input.monthLabel}`;
        const monthly = computeMonthlyEmployeeSummaries({
          staff: domain.activeStaff,
          monthLabel: input.monthLabel,
          staffAttendance: domain.rawAttendanceDocs,
          calendarEvents: domain.calendarDocs,
          overtimeEntries: domain.overtimeDocs,
          leaveRequests: domain.leaveDocs,
        });
        ops.push({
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
        });
      }

      const attAuditId = makeId('aaud');
      ops.push({
        docPath: `schools/${schoolId}/attendance_audit_logs/${attAuditId}`,
        mode: 'create',
        serverTimestampFields: ['createdAt', 'updatedAt'],
        data: {
          id: attAuditId,
          schoolId,
          recordType: 'attendance_audit_log',
          status: 'LOGGED',
          accessEmails,
          payload: {
            action: `WORKFLOW_${input.scope}_${input.action}`,
            date: input.date || input.monthLabel,
            reason: input.reason || '',
            actorName: ctx.actorName,
            actorEmail: ctx.actorEmail,
          },
          createdByUid: ctx.actorUid,
        },
      });

      await fsCommit(ctx.idToken, ops);
      return res.json({ success: true, scope: input.scope, action: input.action });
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

  // 7. AUDIT LOGS
  router.get('/:schoolId/attendance/audit-logs', async (req: AuthenticatedRequest, res) => {
    try {
      const { schoolId } = req.params;
      const resolved = await resolveContext(req, schoolId);
      if (resolved.errorStatus || !resolved.ctx) {
        return res.status(resolved.errorStatus || 403).json(resolved.errorBody);
      }
      const { ctx } = resolved;
      if (!ensureAttendanceModuleEnabled(ctx, res)) return;
      if (!hasAttendanceActionPerm(ctx, 'view')) {
        return res.status(403).json({ error: 'Permission denied to view attendance audit logs.' });
      }

      const domain = await loadAttendanceDomainData(ctx, schoolId);
      const dateFilter = String(req.query.date || '').trim();
      const monthFilter = String(req.query.month || '').trim();

      let logs = domain.auditDocs;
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

  // 8. COMPREHENSIVE REPORTS HUB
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

import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  CalendarCheck2,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  LayoutGrid,
  Lock,
  LogIn,
  LogOut,
  Printer,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Table2,
  Unlock,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  authorizeSchoolExport,
  fetchAttendanceAuditLogs,
  fetchAttendanceReportData,
  listSchoolSubcollection,
  markAttendanceBatch,
  transitionAttendanceWorkflow,
  tsToIso,
} from '../../lib/erpDb';
import {
  AttendanceShiftDefinition,
  calculateDetailedAttendanceMetrics,
  DayAttendanceWorkflowState,
  EMPLOYEE_ATTENDANCE_STATUS_OPTIONS,
  EmployeeAttendanceStatus,
  extractCalendarDataFromEvents,
  extractDayWorkflows,
  extractMonthlyFinalizations,
  getPreviousWorkingDate,
  isAttendanceMetaRecord,
  normalizeStatusValue,
  resolveCalendarDay,
  validateAttendanceTimeRequirements,
} from '../../lib/attendanceEngine';
import {
  downloadCsv,
  downloadXlsx,
  generateAttendanceReportPdf,
  generateDailyAttendancePdf,
} from '../../lib/exports';
import { PortalSession, SchoolEntityDoc } from '../../lib/types';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import {
  filterDepartmentsByEnabledModules,
  getDepartmentRequiredModules,
  isModuleEnabledInList,
} from '../../lib/moduleCatalog';
import {
  ConfirmDialog,
  EmptyState,
  Modal,
  SkeletonLoader,
  StatusBadge,
} from '../../components/UiPrimitives';
import { AttendanceModuleNav, AttendanceSuitePageId } from './AttendanceModuleNav';

type DraftStatus = EmployeeAttendanceStatus | 'not_marked';

interface AttendanceCorrectionEntry {
  editedAt: string;
  editedBy: string;
  previousStatus: string;
  newStatus: string;
  previousInTime?: string;
  newInTime?: string;
  previousOutTime?: string;
  newOutTime?: string;
  previousRemarks?: string;
  newRemarks?: string;
  reason?: string;
}

interface EmployeeDraftRow {
  status: DraftStatus;
  inTime: string;
  outTime: string;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  workingHours: number;
  overtimeHours: number;
  isLate: boolean;
  missingCheckout: boolean;
  otManuallyEdited: boolean;
  remarks: string;
  wasPreviouslySaved?: boolean;
  error?: string | null;
}

type PendingBulkAction =
  | { kind: 'mark_all_present' }
  | { kind: 'mark_all_absent' }
  | { kind: 'mark_selected_present' }
  | { kind: 'mark_selected_absent' }
  | { kind: 'mark_selected_half_day' }
  | { kind: 'mark_selected_leave' }
  | { kind: 'bulk_status' }
  | { kind: 'bulk_remarks' };

const REPORT_TYPES = [
  { id: 'daily', label: '1. Daily Attendance Report' },
  { id: 'monthly', label: '2. Monthly Attendance Register' },
  { id: 'employee', label: '3. Employee-wise Attendance' },
  { id: 'department', label: '4. Department-wise Summary' },
  { id: 'absent', label: '5. Absent Employees Report' },
  { id: 'late', label: '6. Late Arrival Report' },
  { id: 'half_day', label: '7. Half-Day Report' },
  { id: 'leave', label: '8. Leave Report' },
  { id: 'overtime', label: '9. Overtime Report' },
  { id: 'correction', label: '10. Attendance Correction Log' },
] as const;

function getCurrentHhMm(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function formatTime12h(hhmm?: string): string {
  const clean = String(hhmm || '').trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (!match) return '--:--';
  const h24 = Number(match[1]);
  const mins = match[2];
  if (Number.isNaN(h24) || h24 < 0 || h24 > 23) return '--:--';
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${period}`;
}

function addHoursToHhMm(hhmm: string, hoursToAdd: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return '13:00';
  const total = (Number(m[1]) * 60 + Number(m[2]) + Math.round(hoursToAdd * 60)) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function getEmployeePhoto(ep: Record<string, any>): string | null {
  if (ep.profilePhoto) return String(ep.profilePhoto);
  if (ep.photoUrl) return String(ep.photoUrl);
  if (ep.avatarUrl) return String(ep.avatarUrl);
  if (Array.isArray(ep.attachments)) {
    const img = ep.attachments.find(
      (a: any) =>
        String(a?.category || '').toLowerCase().includes('photo') ||
        String(a?.mimeType || '').startsWith('image/'),
    );
    if (img?.dataUrl) return String(img.dataUrl);
  }
  return null;
}

function getInitials(name: string): string {
  return (name || 'EM')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function statusPillBadgeClass(status: DraftStatus): string {
  switch (status) {
    case 'present':
      return 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/45';
    case 'absent':
    case 'unpaid_leave':
      return 'bg-rose-500/20 text-rose-200 border border-rose-400/45';
    case 'half_day':
    case 'late':
      return 'bg-amber-500/20 text-amber-200 border border-amber-400/45';
    case 'paid_leave':
    case 'leave':
      return 'bg-violet-500/20 text-violet-200 border border-violet-400/45';
    case 'work_from_home':
      return 'bg-sky-500/20 text-sky-200 border border-sky-400/45';
    case 'comp_off':
      return 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/45';
    case 'holiday':
    case 'weekly_off':
      return 'bg-slate-600/35 text-slate-200 border border-slate-400/35';
    default:
      return 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/35';
  }
}

function formatStatusLabel(status: DraftStatus): string {
  switch (status) {
    case 'not_marked':
      return 'Not Marked';
    case 'paid_leave':
      return 'Paid Leave';
    case 'unpaid_leave':
      return 'Unpaid Leave';
    case 'half_day':
      return 'Half Day';
    case 'weekly_off':
      return 'Weekly Off';
    case 'work_from_home':
      return 'WFH';
    case 'comp_off':
      return 'Comp Off';
    default:
      return status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' ');
  }
}

export function EmployeeAttendancePage({
  session,
  authUser,
  notify,
  showModuleNav = true,
  onNavigate,
  onOpenEmployeeDetail,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  showModuleNav?: boolean;
  onNavigate?: (tabId: AttendanceSuitePageId) => void;
  onOpenEmployeeDetail?: (employeeId: string, year: number, month: number) => void;
}) {
  const { enabledModules, hasAccess, isSubcollectionEnabled } = useSchoolModules();
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().slice(0, 10));
  const [pendingDateSwitch, setPendingDateSwitch] = useState<string | null>(null);

  const [staff, setStaff] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [departments, setDepartments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staffAttendance, setStaffAttendance] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [calendarEvents, setCalendarEvents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [leaveRequests, setLeaveRequests] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [attendanceAudits, setAttendanceAudits] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [designationFilter, setDesignationFilter] = useState('ALL');
  const [employeeFilter, setEmployeeFilter] = useState('ALL');
  const [shiftFilter, setShiftFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [baselineDraft, setBaselineDraft] = useState<Record<string, EmployeeDraftRow>>({});
  const [draft, setDraft] = useState<Record<string, EmployeeDraftRow>>({});
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [bulkStatus, setBulkStatus] = useState<EmployeeAttendanceStatus>('present');
  const [bulkInTime, setBulkInTime] = useState('');
  const [bulkOutTime, setBulkOutTime] = useState('');
  const [bulkRemarks, setBulkRemarks] = useState('');
  const [allowHolidayOverride, setAllowHolidayOverride] = useState(false);

  const [pendingBulkConfirm, setPendingBulkConfirm] = useState<PendingBulkAction | null>(null);
  const [saveSummaryModal, setSaveSummaryModal] = useState<{
    mode: 'DRAFT' | 'SUBMITTED' | 'FINALIZED';
  } | null>(null);
  const [editReason, setEditReason] = useState('');
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');

  const [inspectEmpId, setInspectEmpId] = useState<string | null>(null);
  const [auditModalOpen, setAuditModalOpen] = useState(false);

  // Reports modal state
  const [reportsOpen, setReportsOpen] = useState(false);
  const [reportType, setReportType] = useState<string>('daily');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportResult, setReportResult] = useState<{
    title: string;
    periodLabel: string;
    summaryItems: Array<{ label: string; value: string | number }>;
    headers: string[];
    rows: Array<Array<unknown>>;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const isGlobalAttendanceAuthority =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.roleKey === 'principal' ||
    session.roleKey === 'hr_manager' ||
    session.permissions.includes('*') ||
    hasAccess('hr', 'edit');

  const canApproveOrFinalize =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.roleKey === 'principal' ||
    session.roleKey === 'hr_manager' ||
    session.permissions.includes('*') ||
    hasAccess('hr', 'approve') ||
    session.permissions.includes('hr.finalize') ||
    hasAccess('leave_hr', 'approve');

  const canReopen =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.roleKey === 'principal' ||
    session.permissions.includes('*') ||
    session.permissions.includes('hr.reopen');

  const assignedDepartmentScope = useMemo(() => {
    if (isGlobalAttendanceAuthority) return null;
    const list = [
      ...(Array.isArray(session.departmentNames) ? session.departmentNames : []),
      ...(session.departmentName ? [session.departmentName] : []),
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    return list.length > 0 ? new Set(list.map((d) => d.toLowerCase())) : null;
  }, [isGlobalAttendanceAuthority, session.departmentName, session.departmentNames]);

  async function loadAll() {
    setLoading(true);
    try {
      const [sf, depts, sAtt, cal, lvs, aud, attAud] = await Promise.all([
        isSubcollectionEnabled('staff') ? listSchoolSubcollection(session.schoolId, 'staff', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('departments') ? listSchoolSubcollection(session.schoolId, 'departments', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('staff_attendance') ? listSchoolSubcollection(session.schoolId, 'staff_attendance', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('calendar_events') ? listSchoolSubcollection(session.schoolId, 'calendar_events', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('leave_requests') ? listSchoolSubcollection(session.schoolId, 'leave_requests', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('school_audit_logs') ? listSchoolSubcollection(session.schoolId, 'school_audit_logs', authUser).catch(() => []) : Promise.resolve([]),
        fetchAttendanceAuditLogs(authUser, session.schoolId).then((r) => r.records || []).catch(() => []),
      ]);
      setStaff(sf.filter((s) => s.status === 'ACTIVE'));
      setDepartments(depts.filter((d) => d.status === 'ACTIVE'));
      setStaffAttendance(sAtt);
      setCalendarEvents(cal);
      setLeaveRequests(lvs);
      setAuditLogs(aud);
      setAttendanceAudits(attAud);
    } catch (err: any) {
      notify(err?.message || 'Unable to load employee attendance data.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [session.schoolId, enabledModules.join(',')]);

  const parsedCalendar = useMemo(
    () =>
      extractCalendarDataFromEvents(calendarEvents, {
        useDefaultWeeklyOffWhenUnconfigured: true,
      }),
    [calendarEvents],
  );

  const policy = parsedCalendar.config.policy;

  const statusChoices = useMemo(() => {
    return EMPLOYEE_ATTENDANCE_STATUS_OPTIONS.filter((opt) => {
      if (opt.value === 'work_from_home') return Boolean(policy.enableWfhStatus);
      if (opt.value === 'comp_off') return Boolean(policy.enableCompOffStatus);
      return true;
    });
  }, [policy.enableWfhStatus, policy.enableCompOffStatus]);

  const calendarDay = useMemo(
    () => resolveCalendarDay(selectedDate, parsedCalendar),
    [selectedDate, parsedCalendar],
  );

  const prevWorkingDate = useMemo(
    () => getPreviousWorkingDate(selectedDate, parsedCalendar),
    [selectedDate, parsedCalendar],
  );

  const isNonWorkingCalendarDay =
    calendarDay.dayType === 'HOLIDAY' ||
    calendarDay.dayType === 'WEEKLY_OFF' ||
    calendarDay.dayType === 'VACATION';

  const monthLabel = selectedDate.slice(0, 7);
  const finalizationMap = useMemo(
    () => extractMonthlyFinalizations(staffAttendance),
    [staffAttendance],
  );
  const currentMonthFinalized = Boolean(finalizationMap.get(monthLabel)?.finalized);

  const dayWorkflowMap = useMemo(
    () => extractDayWorkflows(staffAttendance),
    [staffAttendance],
  );
  const currentDayWorkflow = dayWorkflowMap.get(selectedDate);
  const dayWorkflowState: DayAttendanceWorkflowState = currentMonthFinalized
    ? 'FINALIZED'
    : currentDayWorkflow?.workflowState || 'DRAFT';
  const isLockedForEdits = dayWorkflowState === 'FINALIZED';

  useEffect(() => {
    setBulkInTime((prev) => prev || policy.shiftStart);
    setBulkOutTime((prev) => prev || policy.shiftEnd);
  }, [policy.shiftStart, policy.shiftEnd]);

  useEffect(() => {
    setAllowHolidayOverride(false);
  }, [selectedDate]);

  // Scope visible staff for enabled modules and optional Department Incharge boundaries
  const accessibleStaff = useMemo(() => {
    return staff.filter((emp) => {
      const ep = emp.payload || {};
      const deptName = String(ep.departmentName || 'General').trim();
      const deptNames = Array.isArray(ep.departmentNames) && ep.departmentNames.length
        ? ep.departmentNames.map((n: any) => String(n || '').trim()).filter(Boolean)
        : [deptName];
      const reqs = deptNames.flatMap((n: string) => getDepartmentRequiredModules({ name: n }));
      if (reqs.length > 0 && reqs.some((m: string) => !isModuleEnabledInList(enabledModules, m))) {
        return false;
      }
      if (assignedDepartmentScope) {
        const matchesDept = deptNames.some((n: string) => assignedDepartmentScope.has(n.toLowerCase()));
        const roleTxt = `${ep.roleKey || ''} ${ep.designation || ''} ${ep.roleName || ''}`.toLowerCase();
        const isTransport =
          assignedDepartmentScope.has('transport') &&
          (roleTxt.includes('driver') || roleTxt.includes('conductor'));
        if (!matchesDept && !isTransport) return false;
      }
      return true;
    });
  }, [staff, enabledModules, assignedDepartmentScope]);

  const shiftDefinitionMap = useMemo(() => {
    const map = new Map<string, AttendanceShiftDefinition>();
    for (const sh of policy.shifts || []) {
      if (sh.name) map.set(sh.name.trim().toLowerCase(), sh);
    }
    return map;
  }, [policy.shifts]);

  function getEmployeeShiftConfig(ep: Record<string, any>) {
    const shName = String(ep.shift || '').trim();
    const matched = shName ? shiftDefinitionMap.get(shName.toLowerCase()) : undefined;
    return {
      shiftLabel: shName || `Default (${policy.shiftStart}–${policy.shiftEnd})`,
      shiftStart: String(ep.shiftStart || matched?.start || policy.shiftStart),
      shiftEnd: String(ep.shiftEnd || matched?.end || policy.shiftEnd),
      breakMinutes: Number(ep.breakMinutes ?? matched?.breakMinutes ?? policy.breakMinutes ?? 0),
      isOvernightShift: Boolean(
        ep.isOvernightShift ?? matched?.isOvernight ?? policy.allowOvernightShift,
      ),
    };
  }

  const departmentOptions = useMemo(() => {
    const enabledDepts = filterDepartmentsByEnabledModules(departments, enabledModules);
    const set = new Set<string>();
    for (const d of enabledDepts) {
      const n = String(d.payload?.name || '').trim();
      if (!n) continue;
      if (assignedDepartmentScope && !assignedDepartmentScope.has(n.toLowerCase())) continue;
      set.add(n);
    }
    for (const emp of accessibleStaff) {
      const n = String(emp.payload?.departmentName || '').trim();
      if (n) set.add(n);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [departments, accessibleStaff, enabledModules, assignedDepartmentScope]);

  useEffect(() => {
    if (departmentFilter !== 'ALL' && !departmentOptions.includes(departmentFilter)) {
      setDepartmentFilter('ALL');
    }
  }, [departmentFilter, departmentOptions]);

  const designationOptions = useMemo(() => {
    const set = new Set<string>();
    for (const emp of accessibleStaff) {
      const d = String(emp.payload?.designation || emp.payload?.roleName || '').trim();
      if (d) set.add(d);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [accessibleStaff]);

  const shiftOptions = useMemo(() => {
    const set = new Set<string>([`Default (${policy.shiftStart}–${policy.shiftEnd})`]);
    for (const sh of policy.shifts || []) {
      if (sh.name) set.add(sh.name.trim());
    }
    for (const emp of accessibleStaff) {
      const sh = String(emp.payload?.shift || '').trim();
      if (sh) set.add(sh);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [accessibleStaff, policy.shiftStart, policy.shiftEnd, policy.shifts]);

  // Approved leave lookup for selected date
  const approvedLeaveByStaff = useMemo(() => {
    const map = new Map<string, SchoolEntityDoc<any>>();
    for (const lv of leaveRequests) {
      if (lv.status !== 'APPROVED') continue;
      const from = String(lv.payload?.fromDate || '');
      const to = String(lv.payload?.toDate || '');
      if (!from || !to || selectedDate < from || selectedDate > to) continue;
      if (lv.payload?.staffId) map.set(lv.payload.staffId, lv);
    }
    return map;
  }, [leaveRequests, selectedDate]);

  // Hydrate baseline + working draft rows whenever date, roster, saved logs, or calendar day changes
  useEffect(() => {
    const next: Record<string, EmployeeDraftRow> = {};
    for (const emp of accessibleStaff) {
      const ep = emp.payload || {};
      const shCfg = getEmployeeShiftConfig(ep);
      const existing = staffAttendance.find(
        (a) =>
          !isAttendanceMetaRecord(a) &&
          a.payload?.date === selectedDate &&
          (a.payload?.staffId === emp.id ||
            (ep.email &&
              String(a.payload?.staffEmail || a.userEmail || '').toLowerCase() ===
                String(ep.email).toLowerCase())),
      );

      if (existing) {
        const rp = existing.payload || {};
        const status = normalizeStatusValue(rp.status || existing.status);
        const inTime = String(rp.inTime || rp.checkInTime || '').trim();
        const outTime = String(rp.outTime || rp.checkOutTime || '').trim();
        const computed = calculateDetailedAttendanceMetrics({
          status,
          inTime,
          outTime,
          calendarDayType: calendarDay.dayType,
          policy,
          shiftStart: rp.shiftStart || shCfg.shiftStart,
          shiftEnd: rp.shiftEnd || shCfg.shiftEnd,
          breakMinutes: rp.breakMinutes ?? shCfg.breakMinutes,
          isOvernightShift: rp.isOvernightShift ?? shCfg.isOvernightShift,
        });
        const lateMinutes =
          rp.lateMinutes !== undefined && rp.lateMinutes !== null && rp.lateMinutes !== ''
            ? Number(rp.lateMinutes)
            : computed.lateMinutes;
        next[emp.id] = {
          status,
          inTime,
          outTime,
          lateMinutes,
          earlyDepartureMinutes:
            rp.earlyDepartureMinutes !== undefined && rp.earlyDepartureMinutes !== null
              ? Number(rp.earlyDepartureMinutes)
              : computed.earlyDepartureMinutes,
          workingHours:
            rp.workingHours !== undefined && rp.workingHours !== null && rp.workingHours !== ''
              ? Number(rp.workingHours)
              : computed.workingHours,
          overtimeHours:
            rp.overtimeHours !== undefined && rp.overtimeHours !== null && rp.overtimeHours !== ''
              ? Number(rp.overtimeHours)
              : computed.overtimeHours,
          isLate: Boolean(rp.isLate) || lateMinutes > 0 || status === 'late',
          missingCheckout: computed.missingCheckout,
          otManuallyEdited: Boolean(rp.otManuallyEdited),
          remarks: String(rp.remarks || ''),
          wasPreviouslySaved: true,
          error: null,
        };
      } else {
        let defaultStatus: DraftStatus = 'not_marked';
        let defaultRemarks = '';
        if (policy.autoFillHolidayWeeklyOff) {
          if (calendarDay.dayType === 'HOLIDAY' || calendarDay.dayType === 'VACATION') {
            defaultStatus = 'holiday';
            defaultRemarks = calendarDay.label;
          } else if (calendarDay.dayType === 'WEEKLY_OFF') {
            defaultStatus = 'weekly_off';
            defaultRemarks = calendarDay.label;
          }
        }
        if (defaultStatus === 'not_marked') {
          const approvedLv = approvedLeaveByStaff.get(emp.id);
          if (approvedLv) {
            const lvType = String(approvedLv.payload?.leaveType || '').toLowerCase();
            defaultStatus = lvType.includes('unpaid') || lvType.includes('lop') ? 'unpaid_leave' : 'paid_leave';
            defaultRemarks = `Approved: ${approvedLv.payload?.leaveType || 'Leave'}`;
          }
        }
        next[emp.id] = {
          status: defaultStatus,
          inTime: '',
          outTime: '',
          lateMinutes: 0,
          earlyDepartureMinutes: 0,
          workingHours: 0,
          overtimeHours: 0,
          isLate: false,
          missingCheckout: false,
          otManuallyEdited: false,
          remarks: defaultRemarks,
          wasPreviouslySaved: false,
          error: null,
        };
      }
    }
    setBaselineDraft(next);
    setDraft(next);
    setSelectedIds({});
  }, [selectedDate, accessibleStaff, staffAttendance, calendarDay, policy, approvedLeaveByStaff]);

  const preStatusFilteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accessibleStaff
      .filter((emp) => {
        const ep = emp.payload || {};
        if (employeeFilter !== 'ALL' && emp.id !== employeeFilter) return false;
        const deptName = String(ep.departmentName || 'General').trim();
        const deptNames = Array.isArray(ep.departmentNames) ? ep.departmentNames.map(String) : [deptName];
        if (departmentFilter !== 'ALL' && !deptNames.includes(departmentFilter)) return false;
        const desig = String(ep.designation || ep.roleName || '').trim();
        if (designationFilter !== 'ALL' && desig !== designationFilter) return false;
        const empShift = String(ep.shift || `Default (${policy.shiftStart}–${policy.shiftEnd})`).trim();
        if (shiftFilter !== 'ALL' && empShift !== shiftFilter) return false;
        if (q) {
          const blob = `${ep.name || ''} ${ep.employeeCode || ''} ${ep.phone || ep.mobile || ''} ${ep.email || ''} ${deptName} ${desig}`.toLowerCase();
          if (!blob.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => String(a.payload?.name || '').localeCompare(String(b.payload?.name || '')));
  }, [
    accessibleStaff,
    employeeFilter,
    departmentFilter,
    designationFilter,
    shiftFilter,
    searchQuery,
    policy.shiftStart,
    policy.shiftEnd,
  ]);

  const filteredEmployees = useMemo(() => {
    if (statusFilter === 'ALL') return preStatusFilteredEmployees;
    return preStatusFilteredEmployees.filter((emp) => {
      const row = draft[emp.id];
      const st = row?.status || 'not_marked';
      if (statusFilter === 'late_arrivals') {
        return st === 'late' || Boolean(row?.isLate) || Number(row?.lateMinutes || 0) > 0;
      }
      if (statusFilter === 'on_leave') {
        return st === 'paid_leave' || st === 'unpaid_leave' || st === 'leave' || st === 'comp_off';
      }
      if (statusFilter === 'holiday_off') {
        return st === 'holiday' || st === 'weekly_off';
      }
      return st === statusFilter;
    });
  }, [preStatusFilteredEmployees, statusFilter, draft]);

  const activeFilterCount =
    (departmentFilter !== 'ALL' ? 1 : 0) +
    (designationFilter !== 'ALL' ? 1 : 0) +
    (employeeFilter !== 'ALL' ? 1 : 0) +
    (shiftFilter !== 'ALL' ? 1 : 0) +
    (statusFilter !== 'ALL' ? 1 : 0) +
    (searchQuery.trim() ? 1 : 0);

  function clearAllFilters() {
    setDepartmentFilter('ALL');
    setDesignationFilter('ALL');
    setEmployeeFilter('ALL');
    setShiftFilter('ALL');
    setStatusFilter('ALL');
    setSearchQuery('');
  }

  // Reset pagination on filter or pageSize change
  useEffect(() => {
    setPage(1);
  }, [departmentFilter, designationFilter, employeeFilter, shiftFilter, statusFilter, searchQuery, selectedDate, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedEmployees = filteredEmployees.slice((safePage - 1) * pageSize, safePage * pageSize);

  // Track unsaved changes across draft vs baseline
  const dirtyEmployeeIds = useMemo(() => {
    const dirty: string[] = [];
    for (const emp of accessibleStaff) {
      const base = baselineDraft[emp.id];
      const cur = draft[emp.id];
      if (!base || !cur) continue;
      if (
        base.status !== cur.status ||
        base.inTime !== cur.inTime ||
        base.outTime !== cur.outTime ||
        base.overtimeHours !== cur.overtimeHours ||
        base.remarks !== cur.remarks
      ) {
        dirty.push(emp.id);
      }
    }
    return dirty;
  }, [accessibleStaff, baselineDraft, draft]);

  const hasUnsavedChanges = dirtyEmployeeIds.length > 0;

  function ensureHolidayWritable(targetStatus: DraftStatus): boolean {
    if (
      isNonWorkingCalendarDay &&
      !allowHolidayOverride &&
      (targetStatus === 'present' ||
        targetStatus === 'absent' ||
        targetStatus === 'half_day' ||
        targetStatus === 'late' ||
        targetStatus === 'work_from_home')
    ) {
      notify(
        `${selectedDate} is marked as ${calendarDay.label}. Enable "Authorized Holiday / Off Override" to mark working attendance on this date.`,
        'error',
      );
      return false;
    }
    return true;
  }

  function isWorkedStatus(st: DraftStatus): boolean {
    return st === 'present' || st === 'late' || st === 'half_day' || st === 'work_from_home';
  }

  function updateEmployeeRow(
    staffId: string,
    patch: Partial<EmployeeDraftRow>,
    options?: { keepManualOt?: boolean },
  ) {
    if (patch.status && !ensureHolidayWritable(patch.status)) {
      return;
    }
    const empDoc = accessibleStaff.find((e) => e.id === staffId);
    const shCfg = getEmployeeShiftConfig(empDoc?.payload || {});

    setDraft((prev) => {
      const cur = prev[staffId] || {
        status: 'not_marked' as DraftStatus,
        inTime: '',
        outTime: '',
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        workingHours: 0,
        overtimeHours: 0,
        isLate: false,
        missingCheckout: false,
        otManuallyEdited: false,
        remarks: '',
      };
      const merged: EmployeeDraftRow = { ...cur, ...patch };
      const worked = isWorkedStatus(merged.status);

      if (patch.status && !worked) {
        merged.inTime = '';
        merged.outTime = '';
        merged.lateMinutes = 0;
        merged.earlyDepartureMinutes = 0;
        merged.workingHours = 0;
        merged.overtimeHours = 0;
        merged.isLate = false;
        merged.missingCheckout = false;
        merged.otManuallyEdited = false;
      }

      if (worked) {
        const calc = calculateDetailedAttendanceMetrics({
          status: merged.status,
          inTime: merged.inTime,
          outTime: merged.outTime,
          calendarDayType: calendarDay.dayType,
          policy,
          shiftStart: shCfg.shiftStart,
          shiftEnd: shCfg.shiftEnd,
          breakMinutes: shCfg.breakMinutes,
          isOvernightShift: shCfg.isOvernightShift,
        });
        merged.lateMinutes = calc.lateMinutes;
        merged.earlyDepartureMinutes = calc.earlyDepartureMinutes;
        merged.workingHours = calc.workingHours;
        merged.isLate = calc.isLate || merged.status === 'late';
        merged.missingCheckout = calc.missingCheckout;
        if (!options?.keepManualOt && !merged.otManuallyEdited) {
          merged.overtimeHours = calc.overtimeHours;
        }
      }

      merged.error = validateAttendanceTimeRequirements({
        status: merged.status,
        inTime: merged.inTime,
        outTime: merged.outTime,
        policy: shCfg.isOvernightShift ? { ...policy, allowOvernightShift: true } : policy,
      });

      return { ...prev, [staffId]: merged };
    });
  }

  function handleStatusSelect(emp: SchoolEntityDoc<any>, nextStatus: DraftStatus) {
    const ep = emp.payload || {};
    const shCfg = getEmployeeShiftConfig(ep);
    const cur = draft[emp.id];
    const nextWorked = isWorkedStatus(nextStatus);
    let nextIn = '';
    let nextOut = '';
    if (nextWorked) {
      if (nextStatus === 'half_day') {
        nextIn = cur?.inTime || shCfg.shiftStart;
        nextOut = cur?.outTime || addHoursToHhMm(nextIn, 4);
      } else {
        nextIn = cur?.inTime || shCfg.shiftStart;
        nextOut = cur?.outTime || shCfg.shiftEnd;
      }
    }
    updateEmployeeRow(emp.id, {
      status: nextStatus,
      inTime: nextIn,
      outTime: nextOut,
    });
  }

  function captureNowTime(staffId: string, field: 'inTime' | 'outTime') {
    const nowTime = getCurrentHhMm();
    const cur = draft[staffId];
    const empDoc = accessibleStaff.find((e) => e.id === staffId);
    const shCfg = getEmployeeShiftConfig(empDoc?.payload || {});
    if (
      field === 'outTime' &&
      cur?.inTime &&
      nowTime < cur.inTime &&
      !shCfg.isOvernightShift &&
      !policy.allowOvernightShift
    ) {
      notify('Current Check Out time cannot be earlier than Check In time.', 'error');
      return;
    }
    const nextStatus: DraftStatus =
      cur && isWorkedStatus(cur.status) ? cur.status : 'present';
    if (!ensureHolidayWritable(nextStatus)) return;
    updateEmployeeRow(staffId, { status: nextStatus, [field]: nowTime });
  }

  const selectedKeys = useMemo(
    () => filteredEmployees.filter((e) => selectedIds[e.id]).map((e) => e.id),
    [filteredEmployees, selectedIds],
  );
  const allFilteredSelected =
    filteredEmployees.length > 0 && selectedKeys.length === filteredEmployees.length;

  function toggleSelectAll() {
    if (allFilteredSelected) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const e of filteredEmployees) next[e.id] = true;
      setSelectedIds(next);
    }
  }

  function applyBulkTargetStatus(
    targets: string[],
    targetStatus: EmployeeAttendanceStatus,
    inTimeOverride?: string,
    outTimeOverride?: string,
  ) {
    if (!targets.length) return;
    if (!ensureHolidayWritable(targetStatus)) return;
    const worked = isWorkedStatus(targetStatus);

    setDraft((prev) => {
      const next = { ...prev };
      for (const id of targets) {
        const empDoc = accessibleStaff.find((e) => e.id === id);
        const shCfg = getEmployeeShiftConfig(empDoc?.payload || {});
        const cur = next[id] || {
          status: 'not_marked' as DraftStatus,
          inTime: '',
          outTime: '',
          lateMinutes: 0,
          earlyDepartureMinutes: 0,
          workingHours: 0,
          overtimeHours: 0,
          isLate: false,
          missingCheckout: false,
          otManuallyEdited: false,
          remarks: '',
        };
        const inTime = worked ? inTimeOverride || cur.inTime || shCfg.shiftStart : '';
        const outTime = worked
          ? outTimeOverride ||
            cur.outTime ||
            (targetStatus === 'half_day' ? addHoursToHhMm(inTime, 4) : shCfg.shiftEnd)
          : '';
        const metrics = calculateDetailedAttendanceMetrics({
          status: targetStatus,
          inTime,
          outTime,
          calendarDayType: calendarDay.dayType,
          policy,
          shiftStart: shCfg.shiftStart,
          shiftEnd: shCfg.shiftEnd,
          breakMinutes: shCfg.breakMinutes,
          isOvernightShift: shCfg.isOvernightShift,
        });
        next[id] = {
          ...cur,
          status: targetStatus,
          inTime,
          outTime,
          lateMinutes: metrics.lateMinutes,
          earlyDepartureMinutes: metrics.earlyDepartureMinutes,
          workingHours: metrics.workingHours,
          isLate: metrics.isLate,
          missingCheckout: metrics.missingCheckout,
          overtimeHours: worked && cur.otManuallyEdited ? cur.overtimeHours : metrics.overtimeHours,
          otManuallyEdited: worked ? cur.otManuallyEdited : false,
          error: validateAttendanceTimeRequirements({
            status: targetStatus,
            inTime,
            outTime,
            policy: shCfg.isOvernightShift ? { ...policy, allowOvernightShift: true } : policy,
          }),
        };
      }
      return next;
    });
    const label = formatStatusLabel(targetStatus);
    notify(`Applied ${label} to ${targets.length} employee(s). Review & Save Attendance to persist.`);
  }

  function applyBulkRemarksAction(targets: string[]) {
    if (!targets.length || !bulkRemarks.trim()) return;
    const txt = bulkRemarks.trim();
    setDraft((prev) => {
      const next = { ...prev };
      for (const id of targets) {
        if (!next[id]) continue;
        next[id] = { ...next[id], remarks: txt };
      }
      return next;
    });
    notify(`Applied remarks to ${targets.length} employee(s).`);
  }

  function executeConfirmedBulkAction() {
    if (!pendingBulkConfirm) return;
    const allFilteredIds = filteredEmployees.map((e) => e.id);
    if (pendingBulkConfirm.kind === 'mark_all_present') {
      applyBulkTargetStatus(allFilteredIds, 'present');
    } else if (pendingBulkConfirm.kind === 'mark_all_absent') {
      applyBulkTargetStatus(allFilteredIds, 'absent');
    } else if (pendingBulkConfirm.kind === 'mark_selected_present') {
      applyBulkTargetStatus(selectedKeys, 'present');
    } else if (pendingBulkConfirm.kind === 'mark_selected_absent') {
      applyBulkTargetStatus(selectedKeys, 'absent');
    } else if (pendingBulkConfirm.kind === 'mark_selected_half_day') {
      applyBulkTargetStatus(selectedKeys, 'half_day');
    } else if (pendingBulkConfirm.kind === 'mark_selected_leave') {
      applyBulkTargetStatus(selectedKeys, 'paid_leave');
    } else if (pendingBulkConfirm.kind === 'bulk_status') {
      const targets = selectedKeys.length > 0 ? selectedKeys : allFilteredIds;
      applyBulkTargetStatus(targets, bulkStatus, bulkInTime, bulkOutTime);
    } else if (pendingBulkConfirm.kind === 'bulk_remarks') {
      const targets = selectedKeys.length > 0 ? selectedKeys : allFilteredIds;
      applyBulkRemarksAction(targets);
    }
    setPendingBulkConfirm(null);
  }

  function resetUnsavedChanges() {
    setDraft(baselineDraft);
    notify('Reverted unsaved attendance edits.');
  }

  function handleDateChange(nextDate: string) {
    if (!nextDate || nextDate === selectedDate) return;
    if (hasUnsavedChanges) {
      setPendingDateSwitch(nextDate);
      return;
    }
    setSelectedDate(nextDate);
  }

  // Real-time counts for all 8 Summary Cards + comparison with previous working day
  const stats = useMemo(() => {
    const scope = preStatusFilteredEmployees;
    let present = 0;
    let absent = 0;
    let halfDay = 0;
    let onLeave = 0;
    let lateArrivals = 0;
    let notMarked = 0;
    let holidayOrOff = 0;

    for (const emp of scope) {
      const row = draft[emp.id];
      const st = row?.status || 'not_marked';
      if (st === 'present' || st === 'late' || st === 'work_from_home') present += 1;
      else if (st === 'absent') absent += 1;
      else if (st === 'half_day') halfDay += 1;
      else if (st === 'paid_leave' || st === 'unpaid_leave' || st === 'leave' || st === 'comp_off') onLeave += 1;
      else if (st === 'holiday' || st === 'weekly_off') holidayOrOff += 1;
      else notMarked += 1;

      if (st === 'late' || Boolean(row?.isLate) || Number(row?.lateMinutes || 0) > 0) {
        lateArrivals += 1;
      }
    }

    // Previous working day comparison
    const prevStats = { present: 0, absent: 0, late: 0, halfDay: 0, onLeave: 0 };
    if (prevWorkingDate) {
      const prevScopeIds = new Set(scope.map((e) => e.id));
      for (const rec of staffAttendance) {
        if (isAttendanceMetaRecord(rec) || rec.payload?.date !== prevWorkingDate) continue;
        if (rec.payload?.staffId && !prevScopeIds.has(rec.payload.staffId)) continue;
        const st = normalizeStatusValue(rec.payload?.status || rec.status);
        if (st === 'present' || st === 'late' || st === 'work_from_home') prevStats.present += 1;
        else if (st === 'absent') prevStats.absent += 1;
        else if (st === 'half_day') prevStats.halfDay += 1;
        else if (st === 'paid_leave' || st === 'unpaid_leave' || st === 'leave' || st === 'comp_off') prevStats.onLeave += 1;
        if (st === 'late' || Boolean(rec.payload?.isLate) || Number(rec.payload?.lateMinutes || 0) > 0) {
          prevStats.late += 1;
        }
      }
    }

    const total = scope.length;
    const pct = (n: number, base = total) => (base > 0 ? Math.round((n / base) * 100) : 0);
    const delta = (cur: number, prev: number) => (prevWorkingDate ? cur - prev : null);

    return {
      total,
      present,
      presentPct: pct(present),
      presentDelta: delta(present, prevStats.present),
      absent,
      absentPct: pct(absent),
      absentDelta: delta(absent, prevStats.absent),
      lateArrivals,
      latePct: pct(lateArrivals, present || total),
      lateDelta: delta(lateArrivals, prevStats.late),
      halfDay,
      halfDayPct: pct(halfDay),
      halfDayDelta: delta(halfDay, prevStats.halfDay),
      onLeave,
      onLeavePct: pct(onLeave),
      onLeaveDelta: delta(onLeave, prevStats.onLeave),
      notMarked,
      notMarkedPct: pct(notMarked),
      holidayOrOff,
      holidayOrOffPct: pct(holidayOrOff),
    };
  }, [preStatusFilteredEmployees, draft, prevWorkingDate, staffAttendance]);

  // Pre-save inspection: check validation and whether previously saved records are being modified
  const pendingSavePlan = useMemo(() => {
    const toSave = filteredEmployees.filter((emp) => {
      const row = draft[emp.id];
      if (!row || row.status === 'not_marked') return false;
      const base = baselineDraft[emp.id];
      const changed =
        !base ||
        base.status !== row.status ||
        base.inTime !== row.inTime ||
        base.outTime !== row.outTime ||
        base.overtimeHours !== row.overtimeHours ||
        base.remarks !== row.remarks;
      return changed;
    });

    const effectiveList =
      toSave.length > 0
        ? toSave
        : filteredEmployees.filter((emp) => {
            const row = draft[emp.id];
            return row && row.status !== 'not_marked';
          });

    const modifiesExistingSaved = effectiveList.some((emp) => Boolean(baselineDraft[emp.id]?.wasPreviouslySaved));
    const counts = { present: 0, absent: 0, late: 0, halfDay: 0, leave: 0, other: 0 };
    for (const emp of effectiveList) {
      const row = draft[emp.id];
      if (!row) continue;
      if (row.status === 'present' || row.status === 'work_from_home') counts.present += 1;
      else if (row.status === 'absent') counts.absent += 1;
      else if (row.status === 'half_day') counts.halfDay += 1;
      else if (row.status === 'paid_leave' || row.status === 'unpaid_leave' || row.status === 'leave' || row.status === 'comp_off') counts.leave += 1;
      else counts.other += 1;
      if (row.isLate || row.lateMinutes > 0 || row.status === 'late') counts.late += 1;
    }

    return { effectiveList, dirtyCount: toSave.length, modifiesExistingSaved, counts };
  }, [filteredEmployees, draft, baselineDraft]);

  function openPreSaveReview(mode: 'DRAFT' | 'SUBMITTED' | 'FINALIZED') {
    if (isLockedForEdits) {
      notify(`Attendance for ${selectedDate} is finalized. Reopen it before editing.`, 'error');
      return;
    }

    let firstError: string | null = null;
    const validatedDraft: Record<string, EmployeeDraftRow> = {};
    for (const emp of accessibleStaff) {
      const row = draft[emp.id];
      if (!row) continue;
      const shCfg = getEmployeeShiftConfig(emp.payload || {});
      const requirePresentInOut =
        mode !== 'DRAFT' && row.status === 'present' ? true : policy.requireInOutTimes;
      const err = validateAttendanceTimeRequirements({
        status: row.status,
        inTime: row.inTime,
        outTime: row.outTime,
        policy: {
          ...policy,
          requireInOutTimes: requirePresentInOut,
          ...(shCfg.isOvernightShift ? { allowOvernightShift: true } : {}),
        },
      });
      validatedDraft[emp.id] = { ...row, error: err };
      if (err && !firstError) {
        firstError = `${emp.payload?.name || 'Employee'}: ${err}`;
      }
    }

    if (firstError) {
      setDraft((prev) => ({ ...prev, ...validatedDraft }));
      notify(firstError, 'error');
      return;
    }

    if (pendingSavePlan.effectiveList.length === 0 && mode === 'DRAFT') {
      notify('Mark attendance for at least one employee before saving.', 'error');
      return;
    }

    setEditReason('');
    setSaveSummaryModal({ mode });
  }

  async function confirmAndPersistAttendance() {
    if (!saveSummaryModal) return;
    const targetMode = saveSummaryModal.mode;
    if (
      (pendingSavePlan.modifiesExistingSaved || dayWorkflowState === 'SUBMITTED') &&
      pendingSavePlan.dirtyCount > 0 &&
      editReason.trim().length < 3
    ) {
      notify('Please enter a reason (min 3 characters) when updating previously saved attendance.', 'error');
      return;
    }

    setSaving(true);
    try {
      if (pendingSavePlan.effectiveList.length > 0) {
        const entries = pendingSavePlan.effectiveList.map((emp) => {
          const ep = emp.payload || {};
          const shCfg = getEmployeeShiftConfig(ep);
          const row = draft[emp.id]!;
          return {
            staffId: emp.id,
            status: row.status,
            inTime: row.inTime || undefined,
            outTime: row.outTime || undefined,
            shift: shCfg.shiftLabel,
            shiftStart: shCfg.shiftStart,
            shiftEnd: shCfg.shiftEnd,
            breakMinutes: shCfg.breakMinutes,
            isOvernightShift: shCfg.isOvernightShift,
            remarks: row.remarks.trim() || undefined,
            overrideHoliday: isNonWorkingCalendarDay && allowHolidayOverride,
          };
        });

        await markAttendanceBatch(authUser, session.schoolId, {
          date: selectedDate,
          mode: targetMode,
          editReason: editReason.trim() || undefined,
          entries,
        });
      }

      if (targetMode === 'SUBMITTED' || targetMode === 'FINALIZED') {
        await transitionAttendanceWorkflow(authUser, session.schoolId, {
          scope: 'DAY',
          date: selectedDate,
          action: targetMode === 'FINALIZED' ? 'FINALIZE' : 'SUBMIT',
          reason: editReason.trim() || undefined,
        });
      }

      setSaveSummaryModal(null);
      setEditReason('');
      await loadAll();
      notify(
        targetMode === 'FINALIZED'
          ? `Finalized and locked attendance for ${selectedDate}.`
          : targetMode === 'SUBMITTED'
          ? `Submitted daily attendance for ${selectedDate}.`
          : `Saved attendance (${pendingSavePlan.effectiveList.length} employee(s)) for ${selectedDate}.`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to save employee attendance.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleReopenDay(e: React.FormEvent) {
    e.preventDefault();
    if (reopenReason.trim().length < 3) {
      notify('Please provide a reason for reopening attendance.', 'error');
      return;
    }
    setSaving(true);
    try {
      await transitionAttendanceWorkflow(authUser, session.schoolId, {
        scope: 'DAY',
        date: selectedDate,
        action: 'REOPEN',
        reason: reopenReason.trim(),
      });
      setReopenModalOpen(false);
      setReopenReason('');
      await loadAll();
      notify(`Reopened attendance for ${selectedDate} for authorized edits.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to reopen attendance.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function runAttendanceReport(nextType = reportType) {
    setReportLoading(true);
    try {
      const deptId =
        departmentFilter !== 'ALL'
          ? departments.find((d) => String(d.payload?.name || '').trim() === departmentFilter)?.id
          : undefined;
      const data = await fetchAttendanceReportData(authUser, session.schoolId, {
        type: nextType,
        date: selectedDate,
        month: monthLabel,
        departmentId: deptId,
        employeeId: employeeFilter !== 'ALL' ? employeeFilter : undefined,
      });
      setReportResult(data);
    } catch (err: any) {
      notify(err?.message || 'Unable to generate attendance report.', 'error');
    } finally {
      setReportLoading(false);
    }
  }

  useEffect(() => {
    if (reportsOpen) {
      runAttendanceReport(reportType);
    }
  }, [reportsOpen, reportType]);

  async function handleExportExcel() {
    try {
      await authorizeSchoolExport(authUser, session.schoolId, 'attendance', {
        format: 'XLSX',
        recordCount: filteredEmployees.length,
      }).catch(() => undefined);

      downloadXlsx(
        `daily-employee-attendance-${selectedDate}`,
        `Attendance ${selectedDate}`,
        [
          'Employee ID',
          'Employee Name',
          'Department',
          'Designation',
          'Shift',
          'Check In',
          'Check Out',
          'Late (mins)',
          'Early Out (mins)',
          'Working Hours',
          'OT Hours',
          'Status',
          'Remarks',
        ],
        filteredEmployees.map((emp) => {
          const ep = emp.payload || {};
          const row = draft[emp.id];
          return [
            ep.employeeCode || '—',
            ep.name || 'Employee',
            ep.departmentName || 'General',
            ep.designation || ep.roleName || 'Staff',
            getEmployeeShiftConfig(ep).shiftLabel,
            row?.inTime || '—',
            row?.outTime || '—',
            row?.lateMinutes || 0,
            row?.earlyDepartureMinutes || 0,
            row?.workingHours || 0,
            row?.overtimeHours || 0,
            formatStatusLabel(row?.status || 'not_marked'),
            row?.remarks || '',
          ];
        }),
      );
      notify(`Exported daily attendance Excel for ${selectedDate}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to export Excel.', 'error');
    }
  }

  async function handleExportCsv() {
    try {
      downloadCsv(
        `daily-employee-attendance-${selectedDate}`,
        [
          'Employee ID',
          'Employee Name',
          'Department',
          'Designation',
          'Check In',
          'Check Out',
          'Late Mins',
          'Work Hrs',
          'Status',
          'Remarks',
        ],
        filteredEmployees.map((emp) => {
          const ep = emp.payload || {};
          const row = draft[emp.id];
          return [
            ep.employeeCode || '—',
            ep.name || 'Employee',
            ep.departmentName || 'General',
            ep.designation || ep.roleName || 'Staff',
            row?.inTime || '',
            row?.outTime || '',
            row?.lateMinutes || 0,
            row?.workingHours || 0,
            formatStatusLabel(row?.status || 'not_marked'),
            row?.remarks || '',
          ];
        }),
      );
      notify(`Exported CSV for ${selectedDate}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to export CSV.', 'error');
    }
  }

  async function handleExportPdf() {
    try {
      await authorizeSchoolExport(authUser, session.schoolId, 'attendance', {
        format: 'PDF',
        recordCount: filteredEmployees.length,
      }).catch(() => undefined);

      generateDailyAttendancePdf({
        schoolName: session.schoolName,
        date: selectedDate,
        calendarLabel: calendarDay.label,
        departmentLabel: departmentFilter === 'ALL' ? 'All Departments' : departmentFilter,
        rows: filteredEmployees.map((emp) => {
          const ep = emp.payload || {};
          const row = draft[emp.id];
          return {
            employeeCode: ep.employeeCode || '—',
            staffName: ep.name || 'Employee',
            departmentName: ep.departmentName || 'General',
            designation: ep.designation || ep.roleName || 'Staff',
            shift: getEmployeeShiftConfig(ep).shiftLabel,
            inTime: row?.inTime || '',
            outTime: row?.outTime || '',
            lateMinutes: row?.lateMinutes || 0,
            workingHours: row?.workingHours || 0,
            status: row?.status || 'not_marked',
            remarks: row?.remarks || '',
          };
        }),
      });
      notify(`Exported daily attendance PDF for ${selectedDate}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to export PDF.', 'error');
    }
  }

  const attendanceAuditItems = useMemo(() => {
    const dedicated = attendanceAudits.map((a) => ({
      id: a.id,
      at: String(a.payload?.createdAt || tsToIso(a.createdAt)),
      actor: String(a.payload?.actorName || 'System'),
      action: String(a.payload?.action || 'ATTENDANCE_ACTION').replace(/_/g, ' '),
      detail: [a.payload?.staffName, a.payload?.date, a.payload?.reason, a.payload?.summary]
        .filter(Boolean)
        .join(' · '),
    }));

    const serverAudits = auditLogs
      .filter((a) => {
        const entityType = String(a.payload?.entityType || '');
        const action = String(a.payload?.action || '');
        return entityType === 'staff_attendance' || action.includes('ATTENDANCE');
      })
      .map((a) => ({
        id: a.id,
        at: tsToIso(a.createdAt),
        actor: String(a.payload?.actorName || 'System'),
        action: String(a.payload?.action || 'UPDATED').replace(/_/g, ' '),
        detail: String(a.payload?.summary || a.payload?.entityId || ''),
      }));

    const dayChanges: Array<{ id: string; at: string; actor: string; action: string; detail: string }> = [];
    for (const rec of staffAttendance) {
      if (isAttendanceMetaRecord(rec) || rec.payload?.date !== selectedDate) continue;
      const hist: AttendanceCorrectionEntry[] = Array.isArray(rec.payload?.correctionHistory)
        ? rec.payload.correctionHistory
        : [];
      hist.forEach((h, i) => {
        dayChanges.push({
          id: `${rec.id}_h_${i}`,
          at: h.editedAt,
          actor: h.editedBy,
          action: `${rec.payload?.staffName || 'Employee'} (${selectedDate})`,
          detail: `${h.previousStatus} (${h.previousInTime || '--'}-${h.previousOutTime || '--'}) → ${h.newStatus} (${h.newInTime || '--'}-${h.newOutTime || '--'})${h.reason ? ` · Reason: ${h.reason}` : ''}`,
        });
      });
    }

    return [...dedicated, ...dayChanges, ...serverAudits]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 60);
  }, [attendanceAudits, auditLogs, staffAttendance, selectedDate]);

  const inspectedEmp = useMemo(
    () => (inspectEmpId ? accessibleStaff.find((s) => s.id === inspectEmpId) || null : null),
    [inspectEmpId, accessibleStaff],
  );
  const inspectedSavedDoc = useMemo(() => {
    if (!inspectedEmp) return null;
    return (
      staffAttendance.find(
        (a) =>
          !isAttendanceMetaRecord(a) &&
          a.payload?.date === selectedDate &&
          a.payload?.staffId === inspectedEmp.id,
      ) || null
    );
  }, [inspectedEmp, staffAttendance, selectedDate]);

  const confirmDialogConfig = useMemo(() => {
    if (!pendingBulkConfirm) return null;
    if (pendingBulkConfirm.kind === 'mark_all_present') {
      return {
        title: `Mark All ${filteredEmployees.length} Employees Present?`,
        message: `Applies Present status with assigned shift timings (${policy.shiftStart}–${policy.shiftEnd}) to all ${filteredEmployees.length} filtered employee(s) on ${selectedDate}.`,
        confirmLabel: 'Mark All Present',
        danger: false,
      };
    }
    if (pendingBulkConfirm.kind === 'mark_all_absent') {
      return {
        title: `Mark All ${filteredEmployees.length} Employees Absent?`,
        message: `Marks all ${filteredEmployees.length} filtered employee(s) as Absent on ${selectedDate}.`,
        confirmLabel: 'Mark All Absent',
        danger: true,
      };
    }
    if (pendingBulkConfirm.kind === 'mark_selected_present') {
      return {
        title: `Mark ${selectedKeys.length} Selected Present?`,
        message: `Applies Present status and shift timings to ${selectedKeys.length} selected employee(s) on ${selectedDate}.`,
        confirmLabel: 'Mark Selected Present',
        danger: false,
      };
    }
    if (pendingBulkConfirm.kind === 'mark_selected_absent') {
      return {
        title: `Mark ${selectedKeys.length} Selected Absent?`,
        message: `Applies Absent status to ${selectedKeys.length} selected employee(s) on ${selectedDate}.`,
        confirmLabel: 'Mark Selected Absent',
        danger: true,
      };
    }
    if (pendingBulkConfirm.kind === 'mark_selected_half_day') {
      return {
        title: `Mark ${selectedKeys.length} Selected Half Day?`,
        message: `Applies Half Day status to ${selectedKeys.length} selected employee(s) on ${selectedDate}.`,
        confirmLabel: 'Mark Selected Half Day',
        danger: false,
      };
    }
    if (pendingBulkConfirm.kind === 'mark_selected_leave') {
      return {
        title: `Mark ${selectedKeys.length} Selected On Leave?`,
        message: `Applies Paid Leave status to ${selectedKeys.length} selected employee(s) on ${selectedDate}.`,
        confirmLabel: 'Mark Selected On Leave',
        danger: false,
      };
    }
    if (pendingBulkConfirm.kind === 'bulk_remarks') {
      const targetCount = selectedKeys.length > 0 ? selectedKeys.length : filteredEmployees.length;
      return {
        title: `Apply Remarks to ${targetCount} Employee(s)?`,
        message: `Sets remarks "${bulkRemarks.trim()}" on ${selectedKeys.length > 0 ? 'selected' : 'all filtered'} employees (${targetCount}).`,
        confirmLabel: 'Apply Remarks',
        danger: false,
      };
    }
    const targetCount = selectedKeys.length > 0 ? selectedKeys.length : filteredEmployees.length;
    const statusLabel = formatStatusLabel(bulkStatus);
    return {
      title: `Apply "${statusLabel}" to ${targetCount} Employee(s)?`,
      message: `Bulk update will update ${selectedKeys.length > 0 ? 'selected' : 'all filtered'} employees (${targetCount}) on ${selectedDate}.`,
      confirmLabel: 'Apply Bulk Update',
      danger: bulkStatus === 'absent',
    };
  }, [pendingBulkConfirm, filteredEmployees.length, selectedKeys.length, policy.shiftStart, policy.shiftEnd, selectedDate, bulkStatus, bulkRemarks]);

  function renderDeltaPill(delta: number | null, invertMeaning = false) {
    if (delta === null || !prevWorkingDate) return null;
    if (delta === 0) {
      return <span className="text-[10px] text-slate-400">Same vs {prevWorkingDate.slice(5)}</span>;
    }
    const positive = delta > 0;
    const good = invertMeaning ? !positive : positive;
    return (
      <span className={`text-[10px] font-semibold ${good ? 'text-emerald-300' : 'text-amber-300'}`}>
        {positive ? `+${delta}` : delta} vs {prevWorkingDate.slice(5)}
      </span>
    );
  }

  return (
    <div className="space-y-4">
      {showModuleNav && <AttendanceModuleNav activePage="employee_attendance" onNavigate={onNavigate} />}

      {/* Header + Date + Workflow + Filters */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                <CalendarCheck2 className="w-5 h-5 text-cyan-400" /> Employee Daily Attendance
              </h2>
              <StatusBadge status={dayWorkflowState} />
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Shift <b className="text-cyan-200">{policy.shiftStart}–{policy.shiftEnd}</b> · Grace{' '}
              <b className="text-cyan-200">{policy.graceMinutes}m</b> · Break{' '}
              <b className="text-cyan-200">{policy.breakMinutes ?? 0}m</b> · OT after{' '}
              <b className="text-cyan-200">{policy.overtimeThresholdHours}h</b> · In/Out{' '}
              <b className={policy.requireInOutTimes ? 'text-amber-300' : 'text-emerald-300'}>
                {policy.requireInOutTimes ? 'Required' : 'Optional'}
              </b>
              {assignedDepartmentScope && (
                <span className="ml-2 text-amber-300 font-semibold">· Department-Scoped Access</span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <div className="flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-cyan-400 shrink-0" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="erp-input !w-auto text-xs font-semibold"
                aria-label="Attendance date"
              />
            </div>
            <button
              type="button"
              onClick={() => setReportsOpen(true)}
              className="erp-btn-secondary text-xs"
            >
              <BarChart3 className="w-3.5 h-3.5 text-cyan-300" /> Reports (10)
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={!filteredEmployees.length}
              className="erp-btn-secondary text-xs disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" /> Excel
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!filteredEmployees.length}
              className="erp-btn-secondary text-xs disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-sky-300" /> CSV
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={!filteredEmployees.length}
              className="erp-btn-secondary text-xs disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5 text-cyan-400" /> PDF
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="erp-btn-secondary text-xs"
            >
              <Printer className="w-3.5 h-3.5 text-slate-300" /> Print
            </button>
            <button
              type="button"
              onClick={() => setAuditModalOpen(true)}
              className="erp-btn-secondary text-xs"
            >
              <History className="w-3.5 h-3.5 text-violet-300" /> Audit
            </button>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('monthly_attendance_summary')}
                className="erp-btn-secondary text-xs"
              >
                Monthly Summary
              </button>
            )}
          </div>
        </div>

        {/* Integrated Attendance Calendar Day Banner */}
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3 ${
            calendarDay.dayType === 'HOLIDAY'
              ? 'border-rose-400/45 bg-rose-500/15 text-rose-100'
              : calendarDay.dayType === 'WEEKLY_OFF'
              ? 'border-slate-400/40 bg-slate-700/35 text-slate-200'
              : calendarDay.dayType === 'SPECIAL_WORKING_DAY'
              ? 'border-amber-400/50 bg-amber-500/15 text-amber-100'
              : calendarDay.dayType === 'VACATION'
              ? 'border-violet-400/45 bg-violet-500/15 text-violet-100'
              : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-100'
          }`}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>
              <b>Calendar Status ({selectedDate}):</b> {calendarDay.label}
              {calendarDay.description ? ` — ${calendarDay.description}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {isNonWorkingCalendarDay && !isLockedForEdits && (
              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer px-2.5 py-1 rounded-lg bg-black/25 border border-white/15">
                <input
                  type="checkbox"
                  checked={allowHolidayOverride}
                  onChange={(e) => setAllowHolidayOverride(e.target.checked)}
                  className="w-3.5 h-3.5 accent-amber-400"
                />
                <span>Authorized Holiday / Off Override</span>
              </label>
            )}
            <StatusBadge status={calendarDay.dayType.replace(/_/g, ' ')} />
          </div>
        </div>

        {isLockedForEdits && (
          <div className="rounded-xl border border-amber-400/50 bg-amber-950/40 px-4 py-2.5 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-300 shrink-0" />
              <b>
                {currentMonthFinalized
                  ? `Monthly Attendance Locked (${monthLabel}):`
                  : `Daily Attendance Finalized (${selectedDate}):`}
              </b>{' '}
              Modifications are locked. {canReopen ? 'Use Reopen Attendance if an authorized correction is required.' : 'Contact an authorized School Admin to reopen.'}
            </span>
            {!currentMonthFinalized && canReopen && (
              <button
                type="button"
                onClick={() => setReopenModalOpen(true)}
                className="px-3 py-1 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-100 hover:bg-amber-500/30 font-semibold inline-flex items-center gap-1"
              >
                <Unlock className="w-3.5 h-3.5" /> Reopen Attendance
              </button>
            )}
          </div>
        )}

        {hasUnsavedChanges && (
          <div className="rounded-xl border border-amber-400/50 bg-amber-500/15 px-4 py-2.5 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-300 shrink-0" />
              <b>Unsaved Changes ({dirtyEmployeeIds.length} employee{dirtyEmployeeIds.length === 1 ? '' : 's'}):</b> Save Attendance to commit modifications to payroll &amp; monthly records.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={resetUnsavedChanges}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-400/40 bg-black/20 text-amber-100 hover:bg-black/35 text-[11px] font-semibold"
              >
                <RotateCcw className="w-3 h-3" /> Undo Unsaved Changes
              </button>
              <button
                type="button"
                disabled={saving || isLockedForEdits}
                onClick={() => openPreSaveReview('DRAFT')}
                className="px-3 py-1 rounded-lg bg-emerald-500/25 border border-emerald-400/50 text-emerald-100 hover:bg-emerald-500/35 text-[11px] font-bold"
              >
                Review &amp; Save
              </button>
            </div>
          </div>
        )}

        {/* Dynamic Multi-Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Department</label>
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="erp-input text-xs"
              aria-label="Filter by department"
            >
              <option value="ALL">All Departments</option>
              {departmentOptions.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Designation</label>
            <select
              value={designationFilter}
              onChange={(e) => setDesignationFilter(e.target.value)}
              className="erp-input text-xs"
              aria-label="Filter by designation"
            >
              <option value="ALL">All Designations</option>
              {designationOptions.map((desig) => (
                <option key={desig} value={desig}>
                  {desig}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Employee</label>
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className="erp-input text-xs"
              aria-label="Filter by specific employee"
            >
              <option value="ALL">All Employees ({accessibleStaff.length})</option>
              {accessibleStaff.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.payload?.employeeCode ? `${emp.payload.employeeCode} – ` : ''}
                  {emp.payload?.name || 'Employee'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Shift</label>
            <select
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value)}
              className="erp-input text-xs"
              aria-label="Filter by shift"
            >
              <option value="ALL">All Shifts</option>
              {shiftOptions.map((sh) => (
                <option key={sh} value={sh}>
                  {sh}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Attendance Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="erp-input text-xs"
              aria-label="Filter by attendance status"
            >
              <option value="ALL">All Statuses</option>
              <option value="not_marked">Not Marked</option>
              <option value="present">Present</option>
              <option value="absent">Absent</option>
              <option value="half_day">Half Day</option>
              <option value="on_leave">On Leave</option>
              <option value="late_arrivals">Late Arrivals</option>
              {policy.enableWfhStatus && <option value="work_from_home">Work From Home</option>}
              {policy.enableCompOffStatus && <option value="comp_off">Compensatory Off</option>}
              <option value="holiday_off">Weekly Off / Holiday</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">Search Name / ID / Mobile</label>
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Name, ID, Mobile…"
                  className="erp-input !pl-8 text-xs"
                />
              </div>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  title="Clear all filters"
                  className="erp-btn-secondary !px-2.5 !h-[38px] text-xs shrink-0"
                >
                  <X className="w-3.5 h-3.5 text-rose-300" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 8 Real-Time KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
        <button
          type="button"
          onClick={() => setStatusFilter('ALL')}
          className={`erp-glass rounded-xl p-3 text-left transition hover:border-cyan-400/50 ${
            statusFilter === 'ALL' ? 'ring-1 ring-cyan-400/60' : ''
          }`}
        >
          <span className="text-[11px] text-slate-400 block truncate">Total Employees</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.total}</p>
            <span className="text-[10px] font-semibold text-cyan-300 tabular-nums">100%</span>
          </div>
          <span className="text-[10px] text-slate-400">Active roster</span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('present')}
          className={`erp-glass-emerald rounded-xl p-3 text-left transition hover:border-emerald-400/60 ${
            statusFilter === 'present' ? 'ring-1 ring-emerald-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-emerald-300 block truncate">Present Today</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.present}</p>
            <span className="text-[10px] font-semibold text-emerald-300 tabular-nums">{stats.presentPct}%</span>
          </div>
          {renderDeltaPill(stats.presentDelta)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('absent')}
          className={`erp-glass-rose rounded-xl p-3 text-left transition hover:border-rose-400/60 ${
            statusFilter === 'absent' ? 'ring-1 ring-rose-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-rose-300 block truncate">Absent Today</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.absent}</p>
            <span className="text-[10px] font-semibold text-rose-300 tabular-nums">{stats.absentPct}%</span>
          </div>
          {renderDeltaPill(stats.absentDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('late_arrivals')}
          className={`erp-glass-amber rounded-xl p-3 text-left transition hover:border-amber-400/60 ${
            statusFilter === 'late_arrivals' ? 'ring-1 ring-amber-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-amber-200 block truncate">Late Arrivals</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.lateArrivals}</p>
            <span className="text-[10px] font-semibold text-amber-300 tabular-nums">{stats.latePct}%</span>
          </div>
          {renderDeltaPill(stats.lateDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('half_day')}
          className={`erp-glass-amber rounded-xl p-3 text-left transition hover:border-amber-400/60 ${
            statusFilter === 'half_day' ? 'ring-1 ring-amber-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-amber-300 block truncate">Half Day</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.halfDay}</p>
            <span className="text-[10px] font-semibold text-amber-300 tabular-nums">{stats.halfDayPct}%</span>
          </div>
          {renderDeltaPill(stats.halfDayDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('on_leave')}
          className={`erp-glass-violet rounded-xl p-3 text-left transition hover:border-violet-400/60 ${
            statusFilter === 'on_leave' ? 'ring-1 ring-violet-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-violet-300 block truncate">On Leave</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.onLeave}</p>
            <span className="text-[10px] font-semibold text-violet-300 tabular-nums">{stats.onLeavePct}%</span>
          </div>
          {renderDeltaPill(stats.onLeaveDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('not_marked')}
          className={`erp-glass-cyan rounded-xl p-3 text-left transition hover:border-cyan-400/60 ${
            statusFilter === 'not_marked' ? 'ring-1 ring-cyan-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-cyan-300 block truncate">Not Marked</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.notMarked}</p>
            <span className="text-[10px] font-semibold text-cyan-300 tabular-nums">{stats.notMarkedPct}%</span>
          </div>
          <span className="text-[10px] text-slate-400">Pending input</span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('holiday_off')}
          className={`erp-glass rounded-xl p-3 text-left transition hover:border-slate-400/60 ${
            statusFilter === 'holiday_off' ? 'ring-1 ring-slate-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-slate-300 block truncate">Weekly Off / Hol</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.holidayOrOff}</p>
            <span className="text-[10px] font-semibold text-slate-300 tabular-nums">{stats.holidayOrOffPct}%</span>
          </div>
          <span className="text-[10px] text-slate-400 truncate block">{calendarDay.dayType.replace(/_/g, ' ')}</span>
        </button>
      </div>

      {/* Search Employee + Quick Attendance Card (Screenshots 1 & 2) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        <div className="erp-glass rounded-2xl p-4 lg:col-span-5 flex flex-col justify-center">
          <label className="text-xs font-semibold text-slate-300 block mb-1.5">
            Search Employee
          </label>
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name, ID or mobile number…"
              className="erp-input !h-11 !rounded-full !pl-10 !pr-9 text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-3 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span className="tabular-nums">
              Showing <b className="text-white">{filteredEmployees.length}</b> of{' '}
              <b className="text-white">{accessibleStaff.length}</b> staff &amp; teachers
            </span>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-rose-300 hover:text-rose-200 font-semibold"
              >
                Clear All Filters
              </button>
            )}
          </div>
        </div>

        <div className="erp-glass rounded-2xl p-4 lg:col-span-7 flex flex-col justify-between gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Quick Attendance</h3>
              <p className="text-xs text-slate-400">
                {selectedKeys.length > 0
                  ? `Apply status to ${selectedKeys.length} selected employee(s)`
                  : `Apply status to all filtered employees (${filteredEmployees.length})`}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[#284f86] bg-[#081530] text-xs font-semibold text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectAll}
                className="w-4 h-4 accent-cyan-400"
              />
              <span className="tabular-nums">
                Select All ({selectedKeys.length}/{filteredEmployees.length})
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={isLockedForEdits || !filteredEmployees.length}
              onClick={() =>
                setPendingBulkConfirm({
                  kind: selectedKeys.length > 0 ? 'mark_selected_present' : 'mark_all_present',
                })
              }
              className="min-h-[44px] rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition shadow-sm disabled:opacity-45 whitespace-nowrap cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {selectedKeys.length > 0
                ? `Mark Selected Present (${selectedKeys.length})`
                : 'Mark All Present'}
            </button>
            <button
              type="button"
              disabled={isLockedForEdits || !filteredEmployees.length}
              onClick={() =>
                setPendingBulkConfirm({
                  kind: selectedKeys.length > 0 ? 'mark_selected_absent' : 'mark_all_absent',
                })
              }
              className="min-h-[44px] rounded-full border-2 border-rose-500/80 text-rose-400 hover:bg-rose-500/10 text-sm font-bold flex items-center justify-center gap-2 transition disabled:opacity-45 whitespace-nowrap cursor-pointer"
            >
              <XCircle className="w-4 h-4" />
              {selectedKeys.length > 0
                ? `Mark Selected Absent (${selectedKeys.length})`
                : 'Mark All Absent'}
            </button>
          </div>

          <p className="text-[11px] text-slate-400">
            Bulk action applies only to employees visible in the current filter.
          </p>
        </div>
      </div>

      {/* Employee Attendance List + Filter Chips + Bulk Tools + Cards/Table View */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        {/* List Header with Employee Count & View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-base font-bold text-white">Employee Attendance List</h3>
            <span className="px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-cyan-200 text-xs font-bold tabular-nums">
              {filteredEmployees.length} Employees
            </span>
          </div>

          <div className="hidden md:flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-[#24497d] bg-[#081530] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition whitespace-nowrap cursor-pointer ${
                  viewMode === 'cards' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> Cards
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition whitespace-nowrap cursor-pointer ${
                  viewMode === 'table' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" /> Table
              </button>
            </div>
          </div>
        </div>

        {/* Clickable Status Filter Chips (Screenshot 1) */}
        <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-[#1c396b]">
          {[
            {
              key: 'ALL',
              label: `All (${stats.total})`,
              activeClass: 'bg-cyan-500 text-slate-950 border-cyan-300 shadow-sm',
              idleClass: 'border-[#274b80] bg-[#081530] text-slate-300 hover:border-cyan-400',
            },
            {
              key: 'present',
              label: `Present (${stats.present})`,
              activeClass: 'bg-emerald-500 text-white border-emerald-400 shadow-sm',
              idleClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 hover:bg-emerald-500/25',
            },
            {
              key: 'absent',
              label: `Absent (${stats.absent})`,
              activeClass: 'bg-rose-500 text-white border-rose-400 shadow-sm',
              idleClass: 'bg-rose-500/15 text-rose-300 border-rose-400/35 hover:bg-rose-500/25',
            },
            {
              key: 'half_day',
              label: `Half Day (${stats.halfDay})`,
              activeClass: 'bg-amber-500 text-white border-amber-400 shadow-sm',
              idleClass: 'bg-amber-500/15 text-amber-300 border-amber-400/35 hover:bg-amber-500/25',
            },
            {
              key: 'on_leave',
              label: `Leave (${stats.onLeave})`,
              activeClass: 'bg-sky-500 text-white border-sky-400 shadow-sm',
              idleClass: 'bg-sky-500/15 text-sky-300 border-sky-400/35 hover:bg-sky-500/25',
            },
            {
              key: 'not_marked',
              label: `Not Marked (${stats.notMarked})`,
              activeClass: 'bg-slate-600 text-white border-slate-400 shadow-sm',
              idleClass: 'bg-slate-500/15 text-slate-300 border-slate-400/30 hover:bg-slate-500/25',
            },
          ].map((chip) => {
            const active = statusFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setStatusFilter(active && chip.key !== 'ALL' ? 'ALL' : chip.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition whitespace-nowrap cursor-pointer tabular-nums ${
                  active ? chip.activeClass : chip.idleClass
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* Selected & Advanced Bulk Toolbar */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-3 border-b border-[#1c396b]">
          <div className="flex flex-wrap items-center gap-2">
            {selectedKeys.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={isLockedForEdits}
                  onClick={() => setPendingBulkConfirm({ kind: 'mark_selected_half_day' })}
                  className="px-2.5 py-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 text-amber-200 text-xs font-semibold hover:bg-amber-500/25 disabled:opacity-50"
                >
                  Selected Half Day ({selectedKeys.length})
                </button>
                <button
                  type="button"
                  disabled={isLockedForEdits}
                  onClick={() => setPendingBulkConfirm({ kind: 'mark_selected_leave' })}
                  className="px-2.5 py-1.5 rounded-xl border border-violet-400/40 bg-violet-500/15 text-violet-200 text-xs font-semibold hover:bg-violet-500/25 disabled:opacity-50"
                >
                  Selected On Leave ({selectedKeys.length})
                </button>
              </>
            )}

            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#24497d] bg-[#081530] p-1.5">
              <span className="text-[11px] text-slate-300 px-1.5 font-semibold">
                {selectedKeys.length > 0 ? `Bulk (${selectedKeys.length}):` : 'Bulk Time / Status:'}
              </span>
              <select
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value as EmployeeAttendanceStatus)}
                className="erp-input !h-8 !w-auto text-xs"
                aria-label="Bulk attendance status"
              >
                {statusChoices.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {(bulkStatus === 'present' || bulkStatus === 'half_day' || bulkStatus === 'work_from_home') && (
                <>
                  <input
                    type="time"
                    value={bulkInTime}
                    onChange={(e) => setBulkInTime(e.target.value)}
                    aria-label="Bulk Check-In Time"
                    title="Bulk Check-in"
                    className="erp-input !h-8 !w-auto text-xs"
                  />
                  <input
                    type="time"
                    value={bulkOutTime}
                    onChange={(e) => setBulkOutTime(e.target.value)}
                    aria-label="Bulk Check-Out Time"
                    title="Bulk Check-out"
                    className="erp-input !h-8 !w-auto text-xs"
                  />
                </>
              )}
              <button
                type="button"
                disabled={isLockedForEdits || !filteredEmployees.length}
                onClick={() => setPendingBulkConfirm({ kind: 'bulk_status' })}
                className="px-2.5 py-1 rounded-lg bg-cyan-500/20 border border-cyan-400/40 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50"
              >
                Apply
              </button>
            </div>

            <div className="flex items-center gap-1.5 rounded-xl border border-[#24497d] bg-[#081530] p-1.5">
              <input
                type="text"
                value={bulkRemarks}
                onChange={(e) => setBulkRemarks(e.target.value)}
                placeholder="Bulk remarks…"
                className="erp-input !h-8 !w-36 text-xs"
              />
              <button
                type="button"
                disabled={isLockedForEdits || !filteredEmployees.length || !bulkRemarks.trim()}
                onClick={() => setPendingBulkConfirm({ kind: 'bulk_remarks' })}
                className="px-2.5 py-1 rounded-lg bg-violet-500/20 border border-violet-400/40 text-xs font-semibold text-violet-200 hover:bg-violet-500/30 disabled:opacity-50"
              >
                Apply Note
              </button>
            </div>
          </div>

          <div className="hidden md:flex flex-wrap items-center gap-2">
            {hasUnsavedChanges && (
              <button
                type="button"
                onClick={resetUnsavedChanges}
                className="erp-btn-secondary text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5 text-amber-300" /> Undo
              </button>
            )}
            <button
              type="button"
              disabled={saving || isLockedForEdits || !filteredEmployees.length}
              onClick={() => openPreSaveReview('DRAFT')}
              className="erp-btn-secondary text-xs disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5 text-cyan-300" /> Save Draft
            </button>
            <button
              type="button"
              disabled={saving || isLockedForEdits || !filteredEmployees.length}
              onClick={() => openPreSaveReview('SUBMITTED')}
              className="erp-btn-primary text-xs disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" /> Submit Attendance
            </button>
            {canApproveOrFinalize && !isLockedForEdits && (
              <button
                type="button"
                disabled={saving || !filteredEmployees.length}
                onClick={() => openPreSaveReview('FINALIZED')}
                className="px-3 py-2 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Lock className="w-3.5 h-3.5" /> Finalize Day
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <SkeletonLoader variant="table" rows={6} />
        ) : filteredEmployees.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No employees match your filters"
            description="Try adjusting Department, Designation, Employee, Shift, Attendance Status, or Search query."
          />
        ) : (
          <>
            {/* Responsive Cards View (default on mobile & desktop when Cards selected) */}
            <div className={viewMode === 'cards' ? 'grid grid-cols-1 lg:grid-cols-2 gap-3.5' : 'md:hidden space-y-3'}>
              {pagedEmployees.map((emp) => {
                const ep = emp.payload || {};
                const row = draft[emp.id] || {
                  status: 'not_marked' as DraftStatus,
                  inTime: '',
                  outTime: '',
                  lateMinutes: 0,
                  earlyDepartureMinutes: 0,
                  workingHours: 0,
                  overtimeHours: 0,
                  isLate: false,
                  missingCheckout: false,
                  otManuallyEdited: false,
                  remarks: '',
                };
                const worked = isWorkedStatus(row.status);
                const checked = Boolean(selectedIds[emp.id]);
                const shCfg = getEmployeeShiftConfig(ep);
                const quickOptions: Array<{ value: DraftStatus; label: string }> = [
                  { value: 'present', label: 'Present' },
                  { value: 'absent', label: 'Absent' },
                  { value: 'half_day', label: 'Half Day' },
                  { value: 'paid_leave', label: 'Leave' },
                  ...(policy.enableWfhStatus ? [{ value: 'work_from_home' as DraftStatus, label: 'WFH' }] : []),
                  ...(policy.enableCompOffStatus ? [{ value: 'comp_off' as DraftStatus, label: 'Comp Off' }] : []),
                ];

                return (
                  <div
                    key={emp.id}
                    className={`rounded-2xl border p-4 space-y-3 transition ${
                      row.error
                        ? 'border-rose-500/60 bg-rose-950/30'
                        : checked
                        ? 'border-cyan-400/75 bg-cyan-500/10'
                        : 'border-[#1f3e6e] bg-[#081530]/90'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setSelectedIds((p) => ({ ...p, [emp.id]: !p[emp.id] }))}
                          aria-label={`Select ${ep.name}`}
                          className="w-4 h-4 mt-1 accent-cyan-400 shrink-0 cursor-pointer"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-white truncate">
                            {ep.employeeCode ? `${ep.employeeCode} – ` : ''}
                            {ep.name || 'Employee'}
                          </p>
                          <p className="text-xs text-slate-400 truncate mt-0.5">
                            {ep.departmentName || 'General'} · {ep.designation || ep.roleName || 'Staff'}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${statusPillBadgeClass(row.status)}`}>
                          {formatStatusLabel(row.status)}
                        </span>
                        {row.isLate && row.lateMinutes > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/40 text-[10px] font-semibold whitespace-nowrap">
                            Late {row.lateMinutes}m
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                          <span>Check In</span>
                          <span className="tabular-nums font-semibold text-cyan-300">
                            {worked ? formatTime12h(row.inTime) : '--:--'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 rounded-full border border-[#284f86] bg-[#0a1a3a] px-3 h-10">
                          <input
                            type="time"
                            disabled={!worked || isLockedForEdits}
                            value={worked ? row.inTime : ''}
                            onChange={(e) => updateEmployeeRow(emp.id, { inTime: e.target.value })}
                            aria-label={`Check In for ${ep.name}`}
                            className="bg-transparent text-xs text-white w-full focus:outline-none disabled:opacity-40"
                          />
                          {!isLockedForEdits && (
                            <button
                              type="button"
                              onClick={() => captureNowTime(emp.id, 'inTime')}
                              title="Capture current Check-In time"
                              className="text-cyan-300 shrink-0"
                            >
                              <LogIn className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                          <span>Check Out</span>
                          <span className="tabular-nums font-semibold text-emerald-300">
                            {worked ? formatTime12h(row.outTime) : '--:--'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 rounded-full border border-[#284f86] bg-[#0a1a3a] px-3 h-10">
                          <input
                            type="time"
                            disabled={!worked || isLockedForEdits}
                            value={worked ? row.outTime : ''}
                            onChange={(e) => updateEmployeeRow(emp.id, { outTime: e.target.value })}
                            aria-label={`Check Out for ${ep.name}`}
                            className="bg-transparent text-xs text-white w-full focus:outline-none disabled:opacity-40"
                          />
                          {!isLockedForEdits && (
                            <button
                              type="button"
                              onClick={() => captureNowTime(emp.id, 'outTime')}
                              title="Capture current Check-Out time"
                              className="text-emerald-300 shrink-0"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {row.error && (
                      <p className="text-[11px] text-rose-300 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {row.error}
                      </p>
                    )}

                    {row.missingCheckout && !row.error && (
                      <p className="text-[11px] text-amber-300 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> Missing Check-Out time
                      </p>
                    )}

                    {/* Single-tap horizontal status selector (Screenshot 1) */}
                    <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
                      {quickOptions.map((opt) => {
                        const active =
                          row.status === opt.value ||
                          (opt.value === 'paid_leave' && (row.status === 'unpaid_leave' || row.status === 'leave')) ||
                          (opt.value === 'present' && row.status === 'late');
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={isLockedForEdits}
                            onClick={() => handleStatusSelect(emp, opt.value)}
                            className={`min-h-[38px] px-3 py-1.5 rounded-full text-xs font-semibold transition whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                              active
                                ? 'bg-white/15 text-white border border-cyan-400/60 shadow-sm'
                                : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-2 border-t border-[#173059]">
                      <span className="tabular-nums">
                        Shift: <b className="text-slate-300">{shCfg.shiftStart}–{shCfg.shiftEnd}</b> · Work:{' '}
                        <b className="text-cyan-200">{row.workingHours.toFixed(1)}h</b>
                        {row.overtimeHours > 0 && ` · OT ${row.overtimeHours}h`}
                        {row.earlyDepartureMinutes > 0 && ` · Early Out ${row.earlyDepartureMinutes}m`}
                      </span>
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setInspectEmpId(emp.id)}
                          className="text-cyan-300 font-semibold hover:underline"
                        >
                          Details / Remarks
                        </button>
                        {onOpenEmployeeDetail && (
                          <button
                            type="button"
                            onClick={() => {
                              const [yr, mo] = selectedDate.split('-').map(Number);
                              onOpenEmployeeDetail(emp.id, yr, mo);
                            }}
                            title="Open Monthly Attendance Detail"
                            className="text-sky-300 font-semibold hover:underline"
                          >
                            Monthly
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Spreadsheet Table (shown on >= md when Table view selected) */}
            <div className={viewMode === 'table' ? 'hidden md:block overflow-x-auto rounded-xl border border-[#1f3e6e]' : 'hidden'}>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#0c2047] border-b border-[#1f3e6e] text-slate-300">
                    <th className="px-3 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAll}
                        aria-label="Select all employees"
                        className="w-4 h-4 accent-cyan-400 cursor-pointer"
                      />
                    </th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Employee ID</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Employee Name</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Designation</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Department</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Shift</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">
                      Check In {policy.requireInOutTimes && <span className="text-amber-300">*</span>}
                    </th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">
                      Check Out {policy.requireInOutTimes && <span className="text-amber-300">*</span>}
                    </th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Work / OT</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Late / Early</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Status</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Remarks</th>
                    <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#173059] bg-[#07132b]/75">
                  {pagedEmployees.map((emp) => {
                    const ep = emp.payload || {};
                    const row = draft[emp.id] || {
                      status: 'not_marked' as DraftStatus,
                      inTime: '',
                      outTime: '',
                      lateMinutes: 0,
                      earlyDepartureMinutes: 0,
                      workingHours: 0,
                      overtimeHours: 0,
                      isLate: false,
                      missingCheckout: false,
                      otManuallyEdited: false,
                      remarks: '',
                    };
                    const worked = isWorkedStatus(row.status);
                    const checked = Boolean(selectedIds[emp.id]);
                    const hasApprovedLeave = approvedLeaveByStaff.get(emp.id);
                    const photoUrl = getEmployeePhoto(ep);
                    const shCfg = getEmployeeShiftConfig(ep);
                    const isDirty = dirtyEmployeeIds.includes(emp.id);

                    return (
                      <tr
                        key={emp.id}
                        className={`${
                          checked ? 'bg-cyan-500/10' : isDirty ? 'bg-amber-500/5' : 'hover:bg-[#0e2349]/65'
                        } ${row.error ? 'bg-rose-950/30' : ''}`}
                      >
                        <td className="px-3 py-2.5 align-middle">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => setSelectedIds((p) => ({ ...p, [emp.id]: !p[emp.id] }))}
                            aria-label={`Select ${ep.name}`}
                            className="w-4 h-4 accent-cyan-400 cursor-pointer"
                          />
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-cyan-300 whitespace-nowrap">
                          {ep.employeeCode || '—'}
                        </td>
                        <td className="px-3 py-2.5 min-w-[185px]">
                          <div className="flex items-center gap-2.5">
                            {photoUrl ? (
                              <img
                                src={photoUrl}
                                alt={ep.name || 'Employee'}
                                className="w-8 h-8 rounded-full object-cover border border-cyan-400/40 shrink-0"
                              />
                            ) : (
                              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-cyan-500/30 to-indigo-600/40 border border-cyan-400/40 flex items-center justify-center text-[11px] font-bold text-cyan-100 shrink-0">
                                {getInitials(ep.name || 'EM')}
                              </div>
                            )}
                            <div className="min-w-0">
                              {onOpenEmployeeDetail ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const [yr, mo] = selectedDate.split('-').map(Number);
                                    onOpenEmployeeDetail(emp.id, yr, mo);
                                  }}
                                  className="font-semibold text-white hover:text-cyan-300 text-left truncate block max-w-[145px]"
                                  title="Open Monthly Attendance Detail"
                                >
                                  {ep.name || 'Employee'}
                                </button>
                              ) : (
                                <p className="font-semibold text-white truncate max-w-[145px]">
                                  {ep.name || 'Employee'}
                                </p>
                              )}
                              {ep.phone && (
                                <p className="text-[10px] text-slate-400 tabular-nums">{ep.phone}</p>
                              )}
                              {hasApprovedLeave && (
                                <span className="inline-block mt-0.5 text-[10px] px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-400/35">
                                  Leave Approved ({hasApprovedLeave.payload?.leaveType || 'Leave'})
                                </span>
                              )}
                              {row.error && (
                                <p className="text-[11px] text-rose-300 mt-1 flex items-center gap-1">
                                  <AlertTriangle className="w-3 h-3 shrink-0" /> {row.error}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-300 whitespace-nowrap">
                          {ep.designation || ep.roleName || 'Staff'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-200 whitespace-nowrap">
                          {ep.departmentName || 'General'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-400 whitespace-nowrap text-[11px]">
                          <div>{shCfg.shiftLabel}</div>
                          {shCfg.isOvernightShift && (
                            <span className="text-[10px] text-indigo-300 font-semibold">Overnight</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 min-w-[140px]">
                          <div className="flex items-center gap-1">
                            <input
                              type="time"
                              disabled={!worked || isLockedForEdits}
                              value={row.inTime}
                              onChange={(e) => updateEmployeeRow(emp.id, { inTime: e.target.value })}
                              aria-label={`In Time for ${ep.name}`}
                              className="erp-input !h-8 text-xs disabled:opacity-40"
                            />
                            {!isLockedForEdits && (
                              <button
                                type="button"
                                onClick={() => captureNowTime(emp.id, 'inTime')}
                                title="Capture current Check-In time"
                                className="h-8 px-2 rounded-lg border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25 shrink-0"
                              >
                                <LogIn className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 min-w-[145px]">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="time"
                                disabled={!worked || isLockedForEdits}
                                value={row.outTime}
                                onChange={(e) => updateEmployeeRow(emp.id, { outTime: e.target.value })}
                                aria-label={`Out Time for ${ep.name}`}
                                className="erp-input !h-8 text-xs disabled:opacity-40"
                              />
                              {!isLockedForEdits && (
                                <button
                                  type="button"
                                  onClick={() => captureNowTime(emp.id, 'outTime')}
                                  title="Capture current Check-Out time"
                                  className="h-8 px-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 shrink-0"
                                >
                                  <LogOut className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                            {row.missingCheckout && (
                              <span className="inline-flex items-center gap-1 text-[10px] text-amber-300">
                                <AlertTriangle className="w-3 h-3" /> Missing Check-Out
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 min-w-[110px]">
                          <div className="flex items-center gap-1.5">
                            <span className="tabular-nums whitespace-nowrap text-cyan-200 font-semibold">
                              {row.workingHours.toFixed(1)}h
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              min={0}
                              max={16}
                              disabled={!worked || isLockedForEdits}
                              value={row.overtimeHours}
                              onChange={(e) =>
                                updateEmployeeRow(
                                  emp.id,
                                  {
                                    overtimeHours: Math.max(0, Number(e.target.value) || 0),
                                    otManuallyEdited: true,
                                  },
                                  { keepManualOt: true },
                                )
                              }
                              aria-label={`Overtime hours for ${ep.name}`}
                              title="Overtime hours"
                              className="erp-input !h-7 !w-14 text-right text-[11px] tabular-nums disabled:opacity-40"
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 tabular-nums whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            {row.lateMinutes > 0 || row.isLate ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 font-semibold w-fit">
                                <Clock className="w-3 h-3" /> Late {row.lateMinutes}m
                              </span>
                            ) : (
                              <span className="text-slate-400">0m</span>
                            )}
                            {row.earlyDepartureMinutes > 0 && (
                              <span className="text-[10px] text-rose-300">
                                Early Out: {row.earlyDepartureMinutes}m
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 min-w-[140px]">
                          <select
                            disabled={isLockedForEdits}
                            value={row.status}
                            onChange={(e) => handleStatusSelect(emp, e.target.value as DraftStatus)}
                            aria-label={`Attendance status for ${ep.name}`}
                            className={`erp-input !h-8 text-xs font-semibold ${
                              row.status === 'present' || row.status === 'work_from_home'
                                ? 'border-emerald-500/60 text-emerald-200'
                                : row.status === 'absent' || row.status === 'unpaid_leave'
                                ? 'border-rose-500/60 text-rose-200'
                                : row.status === 'half_day' || row.status === 'late'
                                ? 'border-amber-500/60 text-amber-200'
                                : row.status === 'paid_leave' || row.status === 'leave' || row.status === 'comp_off'
                                ? 'border-violet-500/60 text-violet-200'
                                : row.status === 'not_marked'
                                ? 'border-cyan-500/40 text-slate-300'
                                : 'border-slate-500/50 text-slate-200'
                            }`}
                          >
                            <option value="not_marked">Not Marked</option>
                            {statusChoices.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                            {row.status === 'late' && <option value="late">Late</option>}
                            {row.status === 'leave' && <option value="leave">Leave</option>}
                          </select>
                        </td>
                        <td className="px-3 py-2.5 min-w-[150px]">
                          <input
                            type="text"
                            disabled={isLockedForEdits}
                            value={row.remarks}
                            onChange={(e) => updateEmployeeRow(emp.id, { remarks: e.target.value })}
                            placeholder="Remarks…"
                            className="erp-input !h-8 text-xs"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setInspectEmpId(emp.id)}
                              title="Edit / Inspect Details"
                              className="p-1.5 rounded-lg border border-[#24497d] bg-[#091838] text-slate-200 hover:border-cyan-400 hover:text-cyan-200"
                            >
                              {isLockedForEdits ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                            </button>
                            {onOpenEmployeeDetail && (
                              <button
                                type="button"
                                onClick={() => {
                                  const [yr, mo] = selectedDate.split('-').map(Number);
                                  onOpenEmployeeDetail(emp.id, yr, mo);
                                }}
                                title="Open Monthly Attendance Detail"
                                className="p-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25"
                              >
                                <CalendarDays className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination & Page Size Control */}
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400 pt-2 border-t border-[#1c396b]">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Showing {pagedEmployees.length} of {filteredEmployees.length} employees
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value) || 15)}
                    className="erp-input !h-7 !w-auto text-xs"
                    aria-label="Page size"
                  >
                    <option value={10}>10</option>
                    <option value={15}>15</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                {totalPages > 1 && (
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 rounded-lg border border-[#23487d] bg-[#091734] hover:border-cyan-400/50 disabled:opacity-40"
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                )}
                <span className="px-2 tabular-nums">
                  Page {safePage} of {totalPages}
                </span>
                {totalPages > 1 && (
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="p-1.5 rounded-lg border border-[#23487d] bg-[#091734] hover:border-cyan-400/50 disabled:opacity-40"
                    aria-label="Next page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Bottom Attendance Actions Card (Screenshot 1 - Mobile & Desktop) */}
            <div className="rounded-2xl border border-[#24497d] bg-[#081530] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm sm:text-base font-bold text-white">Attendance Actions</h4>
                  <p className="text-xs text-slate-400 tabular-nums">
                    {selectedDate} · {stats.present + stats.absent + stats.halfDay + stats.onLeave} marked · {stats.notMarked} pending
                    {hasUnsavedChanges ? ` · ${dirtyEmployeeIds.length} unsaved edit(s)` : ''}
                  </p>
                </div>
                <StatusBadge status={dayWorkflowState} />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={saving || isLockedForEdits || !filteredEmployees.length}
                  onClick={() => openPreSaveReview('SUBMITTED')}
                  className="w-full min-h-[46px] rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving Attendance…' : 'Save Attendance'}
                </button>
                <button
                  type="button"
                  disabled={!hasUnsavedChanges || saving}
                  onClick={resetUnsavedChanges}
                  className="w-full min-h-[46px] rounded-full border border-[#2a4f86] bg-[#0c1d42] hover:border-cyan-400/60 text-slate-200 text-sm font-semibold flex items-center justify-center gap-2 transition disabled:opacity-40 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  Reset Changes
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Pre-Save Summary & Mandatory Edit Reason Modal */}
      <Modal
        open={Boolean(saveSummaryModal)}
        onClose={() => setSaveSummaryModal(null)}
        title={
          saveSummaryModal?.mode === 'FINALIZED'
            ? 'Review & Finalize Daily Attendance'
            : saveSummaryModal?.mode === 'SUBMITTED'
            ? 'Review & Submit Daily Attendance'
            : 'Review & Save Attendance Draft'
        }
        subtitle={`Date: ${selectedDate} · ${pendingSavePlan.effectiveList.length} employee record(s) included`}
        maxWidth="max-w-lg"
      >
        {saveSummaryModal && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center">
              <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 p-2">
                <p className="text-[10px] text-emerald-200">Present</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.present}</p>
              </div>
              <div className="rounded-xl border border-rose-400/35 bg-rose-500/15 p-2">
                <p className="text-[10px] text-rose-200">Absent</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.absent}</p>
              </div>
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/15 p-2">
                <p className="text-[10px] text-amber-200">Late Flag</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.late}</p>
              </div>
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/15 p-2">
                <p className="text-[10px] text-amber-200">Half Day</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.halfDay}</p>
              </div>
              <div className="rounded-xl border border-violet-400/35 bg-violet-500/15 p-2">
                <p className="text-[10px] text-violet-200">Leave</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.leave}</p>
              </div>
              <div className="rounded-xl border border-slate-400/35 bg-slate-600/20 p-2">
                <p className="text-[10px] text-slate-300">Hol/Off</p>
                <p className="text-base font-bold text-white tabular-nums">{pendingSavePlan.counts.other}</p>
              </div>
            </div>

            {pendingSavePlan.modifiesExistingSaved && pendingSavePlan.dirtyCount > 0 && (
              <div className="rounded-xl border border-amber-400/45 bg-amber-950/35 p-3 space-y-2">
                <p className="font-semibold text-amber-200">
                  Modifying {pendingSavePlan.dirtyCount} previously saved record(s) — Mandatory Edit Reason:
                </p>
                <input
                  type="text"
                  required
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="e.g. Corrected biometric punch out time per Principal approval"
                  className="erp-input text-xs"
                />
              </div>
            )}

            {saveSummaryModal.mode === 'FINALIZED' && (
              <div className="rounded-xl border border-rose-400/40 bg-rose-950/30 p-3 text-rose-100">
                Finalizing attendance locks {selectedDate} against further silent edits. Only authorized admins can reopen a finalized day with an audit reason.
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSaveSummaryModal(null)}
                className="erp-btn-secondary text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={confirmAndPersistAttendance}
                className="erp-btn-primary text-xs"
              >
                {saving
                  ? 'Saving…'
                  : saveSummaryModal.mode === 'FINALIZED'
                  ? 'Confirm & Finalize'
                  : saveSummaryModal.mode === 'SUBMITTED'
                  ? 'Confirm & Submit'
                  : 'Confirm & Save Draft'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reopen Finalized Day Modal */}
      <Modal
        open={reopenModalOpen}
        onClose={() => setReopenModalOpen(false)}
        title={`Reopen Finalized Attendance · ${selectedDate}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleReopenDay} className="space-y-3 text-xs">
          <p className="text-slate-300">
            Reopening unlocks attendance edits for {selectedDate} and records your reason in the permanent audit trail.
          </p>
          <div>
            <label className="text-slate-300 block mb-1">Mandatory Reopen Reason *</label>
            <input
              required
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="e.g. Driver overtime & night shift correction"
              className="erp-input text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReopenModalOpen(false)} className="erp-btn-secondary text-xs">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="erp-btn-primary text-xs">
              {saving ? 'Reopening…' : 'Confirm Reopen'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Comprehensive 10-Report Modal */}
      <Modal
        open={reportsOpen}
        onClose={() => setReportsOpen(false)}
        title="Employee Attendance Reports Center"
        subtitle={`Period: ${selectedDate} / ${monthLabel} · ${departmentFilter === 'ALL' ? 'All Departments' : departmentFilter}`}
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="erp-input !w-auto min-w-[260px] text-xs font-semibold"
              aria-label="Select Attendance Report Type"
            >
              {REPORT_TYPES.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.label}
                </option>
              ))}
            </select>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!reportResult}
                onClick={() => {
                  if (!reportResult) return;
                  generateAttendanceReportPdf({
                    schoolName: session.schoolName,
                    reportTitle: reportResult.title,
                    periodLabel: reportResult.periodLabel,
                    summaryItems: reportResult.summaryItems,
                    headers: reportResult.headers,
                    rows: reportResult.rows,
                    filename: `attendance-report-${reportType}-${reportResult.periodLabel}`,
                  });
                }}
                className="erp-btn-secondary text-xs disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5 text-cyan-300" /> Export PDF
              </button>
              <button
                type="button"
                disabled={!reportResult}
                onClick={() => {
                  if (!reportResult) return;
                  downloadXlsx(
                    `attendance-report-${reportType}-${reportResult.periodLabel}`,
                    reportResult.title.slice(0, 28),
                    reportResult.headers,
                    reportResult.rows,
                  );
                }}
                className="erp-btn-secondary text-xs disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-300" /> Export Excel
              </button>
              <button
                type="button"
                disabled={!reportResult}
                onClick={() => {
                  if (!reportResult) return;
                  downloadCsv(
                    `attendance-report-${reportType}-${reportResult.periodLabel}`,
                    reportResult.headers,
                    reportResult.rows,
                  );
                }}
                className="erp-btn-secondary text-xs disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5 text-sky-300" /> CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="erp-btn-secondary text-xs"
              >
                <Printer className="w-3.5 h-3.5" /> Print
              </button>
            </div>
          </div>

          {reportLoading ? (
            <SkeletonLoader variant="table" rows={5} />
          ) : reportResult ? (
            <div className="space-y-3">
              {reportResult.summaryItems.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {reportResult.summaryItems.map((item, idx) => (
                    <div key={idx} className="rounded-xl border border-[#24497d] bg-[#081530] p-2.5">
                      <span className="text-[11px] text-slate-400">{item.label}</span>
                      <p className="text-base font-bold text-white tabular-nums">{item.value}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto max-h-[52vh] rounded-xl border border-[#1f3e6e]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0c2047] border-b border-[#1f3e6e] text-slate-300 sticky top-0">
                      {reportResult.headers.map((h) => (
                        <th key={h} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#173059] bg-[#07132b]/80">
                    {reportResult.rows.length === 0 ? (
                      <tr>
                        <td colSpan={reportResult.headers.length} className="px-4 py-8 text-center text-slate-400">
                          No records found for this report criteria.
                        </td>
                      </tr>
                    ) : (
                      reportResult.rows.map((r, rIdx) => (
                        <tr key={rIdx} className="hover:bg-[#0e2349]/60">
                          {r.map((cell, cIdx) => (
                            <td key={cIdx} className="px-3 py-2 text-slate-200 whitespace-nowrap">
                              {String(cell ?? '—')}
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      </Modal>

      {/* Individual Edit / Inspect Modal */}
      <Modal
        open={Boolean(inspectedEmp)}
        onClose={() => setInspectEmpId(null)}
        title={inspectedEmp ? `Attendance · ${inspectedEmp.payload?.name || 'Employee'}` : 'Attendance'}
        subtitle={`${selectedDate} · ${inspectedEmp?.payload?.employeeCode || ''}`}
        maxWidth="max-w-lg"
      >
        {inspectedEmp && draft[inspectedEmp.id] && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl border border-[#24497d] bg-[#081530] p-3 grid grid-cols-2 gap-2">
              <div>
                <span className="text-slate-400 block">Department</span>
                <b className="text-white">{inspectedEmp.payload?.departmentName || 'General'}</b>
              </div>
              <div>
                <span className="text-slate-400 block">Designation</span>
                <b className="text-white">{inspectedEmp.payload?.designation || inspectedEmp.payload?.roleName || 'Staff'}</b>
              </div>
              <div>
                <span className="text-slate-400 block">Working Hours</span>
                <b className="text-cyan-200 tabular-nums">{draft[inspectedEmp.id].workingHours}h</b>
              </div>
              <div>
                <span className="text-slate-400 block">Late / Early Departure</span>
                <b className="text-amber-300 tabular-nums">
                  {draft[inspectedEmp.id].lateMinutes}m late · {draft[inspectedEmp.id].earlyDepartureMinutes}m early
                </b>
              </div>
            </div>

            {!isLockedForEdits && (
              <div>
                <label className="text-slate-300 block mb-1">Attendance Remarks / Notes</label>
                <input
                  type="text"
                  value={draft[inspectedEmp.id].remarks}
                  onChange={(e) => updateEmployeeRow(inspectedEmp.id, { remarks: e.target.value })}
                  placeholder="Enter attendance note…"
                  className="erp-input text-xs"
                />
              </div>
            )}

            {Array.isArray(inspectedSavedDoc?.payload?.correctionHistory) &&
              inspectedSavedDoc.payload.correctionHistory.length > 0 && (
                <div className="rounded-xl border border-[#24497d] bg-[#081530] p-3 space-y-2">
                  <p className="font-semibold text-cyan-300 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5" /> Modification History ({selectedDate})
                  </p>
                  <div className="max-h-36 overflow-y-auto space-y-1.5">
                    {inspectedSavedDoc.payload.correctionHistory
                      .slice()
                      .reverse()
                      .map((entry: AttendanceCorrectionEntry, idx: number) => (
                        <div key={idx} className="rounded-lg bg-[#0b1c40] px-2.5 py-1.5 text-[11px] border border-[#1d3969]">
                          <p className="text-slate-200 font-semibold">
                            {entry.previousStatus} → {entry.newStatus}{' '}
                            {(entry.newInTime || entry.newOutTime) && `(${entry.newInTime || '--'}–${entry.newOutTime || '--'})`}
                          </p>
                          {entry.reason && <p className="text-amber-200">Reason: {entry.reason}</p>}
                          <p className="text-slate-400">
                            By {entry.editedBy} · {new Date(entry.editedAt).toLocaleString('en-IN')}
                          </p>
                        </div>
                      ))}
                  </div>
                </div>
              )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {onOpenEmployeeDetail && (
                <button
                  type="button"
                  onClick={() => {
                    const [yr, mo] = selectedDate.split('-').map(Number);
                    const id = inspectedEmp.id;
                    setInspectEmpId(null);
                    onOpenEmployeeDetail(id, yr, mo);
                  }}
                  className="erp-btn-primary text-xs"
                >
                  <CalendarDays className="w-3.5 h-3.5" /> Open Full Monthly Detail
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectEmpId(null)}
                className="erp-btn-secondary text-xs ml-auto"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Audit Log History Modal */}
      <Modal
        open={auditModalOpen}
        onClose={() => setAuditModalOpen(false)}
        title="Employee Attendance Audit History"
        subtitle={`Creation, edits, submissions, finalizations & reopens · ${selectedDate}`}
        maxWidth="max-w-2xl"
      >
        {attendanceAuditItems.length === 0 ? (
          <EmptyState
            icon={History}
            title="No attendance audit entries recorded yet"
            description="Attendance creation, edits, finalizations, and reopens appear here automatically."
          />
        ) : (
          <div className="space-y-2 max-h-[60vh] overflow-y-auto">
            {attendanceAuditItems.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-[#24497d] bg-[#081530] px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-white">{item.action}</p>
                  {item.detail && <p className="text-slate-300 mt-0.5 break-words">{item.detail}</p>}
                  <p className="text-[11px] text-slate-400 mt-0.5">Actor: {item.actor}</p>
                </div>
                <span className="text-[11px] text-cyan-300 whitespace-nowrap tabular-nums">
                  {new Date(item.at).toLocaleString('en-IN')}
                </span>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* Bulk Action Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(confirmDialogConfig)}
        title={confirmDialogConfig?.title || 'Confirm Bulk Attendance Action'}
        message={confirmDialogConfig?.message || ''}
        confirmLabel={confirmDialogConfig?.confirmLabel || 'Confirm'}
        danger={confirmDialogConfig?.danger}
        onConfirm={executeConfirmedBulkAction}
        onCancel={() => setPendingBulkConfirm(null)}
      />

      {/* Unsaved Changes Date Switch Confirmation */}
      <ConfirmDialog
        open={Boolean(pendingDateSwitch)}
        title="Discard Unsaved Attendance Changes?"
        message={`You have ${dirtyEmployeeIds.length} unsaved attendance change(s) on ${selectedDate}. Switching to ${pendingDateSwitch} will discard unsaved edits.`}
        confirmLabel="Discard & Switch Date"
        danger
        onConfirm={() => {
          const next = pendingDateSwitch;
          setPendingDateSwitch(null);
          if (next) setSelectedDate(next);
        }}
        onCancel={() => setPendingDateSwitch(null)}
      />
    </div>
  );
}

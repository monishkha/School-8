import { SchoolEntityDoc } from './types';

export type CalendarDayType =
  | 'WORKING_DAY'
  | 'HOLIDAY'
  | 'WEEKLY_OFF'
  | 'SPECIAL_WORKING_DAY'
  | 'VACATION';

export type EmployeeAttendanceStatus =
  | 'present'
  | 'absent'
  | 'paid_leave'
  | 'unpaid_leave'
  | 'half_day'
  | 'holiday'
  | 'weekly_off'
  | 'work_from_home'
  | 'comp_off'
  | 'late'
  | 'leave';

export type DayAttendanceWorkflowState =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'RETURNED_FOR_CORRECTION'
  | 'APPROVED'
  | 'LOCKED'
  | 'UNLOCKED_FOR_CORRECTION';

export interface AttendanceShiftDefinition {
  id: string;
  name: string;
  start: string; // HH:mm
  end: string; // HH:mm
  breakMinutes?: number;
  graceMinutes?: number;
  isOvernight?: boolean;
}

export interface WeeklyOffConfig {
  weekdays: number[]; // 0 = Sun, 1 = Mon ... 6 = Sat
  alternateSaturdaysOff?: boolean; // 2nd & 4th Saturday off when weekday 6 isn't always off
}

export interface AttendancePolicySettings {
  shiftStart: string; // HH:mm
  shiftEnd: string; // HH:mm
  graceMinutes: number;
  breakMinutes?: number;
  standardWorkHours: number;
  halfDayThresholdHours: number;
  overtimeThresholdHours: number;
  requireInOutTimes: boolean;
  salaryDivisorMode: 'calendar_working_days' | 'fixed_days';
  fixedSalaryDivisorDays: number;
  autoFillHolidayWeeklyOff: boolean;
  enableWfhStatus?: boolean;
  enableCompOffStatus?: boolean;
  latePenaltyEnabled?: boolean;
  latePenaltyCountForHalfDay?: number;
  allowOvernightShift?: boolean;
  shifts?: AttendanceShiftDefinition[];
}

export interface AttendanceCalendarConfig {
  weeklyOff: WeeklyOffConfig;
  policy: AttendancePolicySettings;
  configDocId?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface CalendarHolidayEntry {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  description?: string;
  sourceDoc?: SchoolEntityDoc<any>;
}

export interface CalendarVacationEntry {
  id: string;
  name: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  description?: string;
  sourceDoc?: SchoolEntityDoc<any>;
}

export interface SpecialWorkingDayEntry {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  description?: string;
  overrideWeeklyOff?: boolean;
  sourceDoc?: SchoolEntityDoc<any>;
}

export interface ParsedAttendanceCalendar {
  config: AttendanceCalendarConfig;
  holidays: CalendarHolidayEntry[];
  vacations: CalendarVacationEntry[];
  specialWorkingDays: SpecialWorkingDayEntry[];
}

export interface ResolvedCalendarDay {
  date: string;
  dayOfMonth: number;
  weekday: number;
  dayType: CalendarDayType;
  label: string;
  description?: string;
  isWorkingDay: boolean;
  isWeeklyOff: boolean;
  isHoliday: boolean;
  isVacation: boolean;
  isSpecialWorkingDay: boolean;
  holidayEntry?: CalendarHolidayEntry;
  vacationEntry?: CalendarVacationEntry;
  specialWorkingDayEntry?: SpecialWorkingDayEntry;
}

export interface CalculatedAttendanceMetrics {
  lateMinutes: number;
  workingHours: number;
  overtimeHours: number;
}

export interface DetailedAttendanceMetrics extends CalculatedAttendanceMetrics {
  earlyDepartureMinutes: number;
  workingMinutes: number;
  isLate: boolean;
  missingCheckout: boolean;
}

export interface AttendanceDayDetail {
  date: string;
  status: EmployeeAttendanceStatus | 'not_marked';
  inTime: string;
  outTime: string;
  lateMinutes: number;
  earlyDepartureMinutes?: number;
  isLate?: boolean;
  workingHours: number;
  overtimeHours: number;
  remarks: string;
  markedBy?: string;
  calendarDay: ResolvedCalendarDay;
  sourceDoc?: SchoolEntityDoc<any>;
}

export interface MonthlyEmployeeSummaryRow {
  staffId: string;
  staffName: string;
  employeeCode: string;
  departmentId: string;
  departmentName: string;
  designation: string;
  roleKey: string;
  presentDays: number;
  lateDays: number;
  absentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  halfDays: number;
  wfhDays?: number;
  compOffDays?: number;
  holidayDays: number;
  weeklyOffDays: number;
  notMarkedDays: number;
  overtimeHours: number;
  totalWorkingHours: number;
  totalLateMinutes: number;
  totalEarlyDepartureMinutes?: number;
  lateConvertedHalfDays?: number;
  workingDaysInMonth: number;
  payableDays: number;
  dayDetails: Record<string, AttendanceDayDetail>;
}

export interface MonthlyAttendanceFinalizationRecord {
  id?: string;
  monthLabel: string;
  finalized: boolean;
  finalizedAt?: string;
  finalizedByName?: string;
  finalizedByEmail?: string;
  unlockedAt?: string;
  unlockedByName?: string;
  workingDaysCount: number;
  holidayDaysCount: number;
  weeklyOffDaysCount: number;
  totalEmployees: number;
  sourceDoc?: SchoolEntityDoc<any>;
}

export interface DayWorkflowDepartmentSummary {
  departmentId?: string;
  departmentName: string;
  total: number;
  present: number;
  absent: number;
  halfDay: number;
  leave: number;
  late: number;
  notMarked: number;
}

export interface DayWorkflowSummarySnapshot {
  total: number;
  present: number;
  absent: number;
  halfDay: number;
  leave: number;
  late: number;
  notMarked: number;
  holidayOrOff?: number;
}

export interface DayAttendanceWorkflowRecord {
  id?: string;
  date: string;
  workflowState: DayAttendanceWorkflowState;
  version?: number;
  submissionType?: 'HR_SUBMISSION' | 'SUPER_ADMIN_DIRECT';
  createdBy?: string;
  createdByEmail?: string;
  createdAt?: string;
  submittedAt?: string;
  submittedBy?: string;
  submittedByEmail?: string;
  approvedAt?: string;
  approvedBy?: string;
  approvedByEmail?: string;
  lockedAt?: string;
  lockedBy?: string;
  lockedByEmail?: string;
  finalizedAt?: string;
  finalizedBy?: string;
  returnedAt?: string;
  returnedBy?: string;
  returnedByEmail?: string;
  correctionReason?: string;
  unlockedAt?: string;
  unlockedBy?: string;
  unlockedByEmail?: string;
  unlockReason?: string;
  reopenedAt?: string;
  reopenedBy?: string;
  reopenReason?: string;
  summarySnapshot?: DayWorkflowSummarySnapshot;
  departmentSummaries?: DayWorkflowDepartmentSummary[];
  sourceDoc?: SchoolEntityDoc<any>;
}

export const ATTENDANCE_CONFIG_DOC_ID = 'attendance_calendar_config';
export const ATTENDANCE_CONFIG_RECORD_TYPE = 'attendance_calendar_config';
export const ATTENDANCE_HOLIDAY_RECORD_TYPE = 'attendance_holiday';
export const ATTENDANCE_VACATION_RECORD_TYPE = 'attendance_vacation';
export const ATTENDANCE_SPECIAL_DAY_RECORD_TYPE = 'attendance_special_working_day';
export const ATTENDANCE_FINALIZATION_RECORD_TYPE = 'attendance_month_finalization';
export const ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE = 'attendance_day_workflow';
export const ATTENDANCE_SNAPSHOT_RECORD_TYPE = 'attendance_snapshot';

export const WEEKDAY_OPTIONS = [
  { value: 0, short: 'Sun', label: 'Sunday' },
  { value: 1, short: 'Mon', label: 'Monday' },
  { value: 2, short: 'Tuesday', labelFull: 'Tuesday' },
  { value: 3, short: 'Wed', label: 'Wednesday' },
  { value: 4, short: 'Thu', label: 'Thursday' },
  { value: 5, short: 'Fri', label: 'Friday' },
  { value: 6, short: 'Sat', label: 'Saturday' },
].map((w) => ({
  value: w.value,
  short: w.short,
  label: w.label || w.labelFull || w.short,
}));

export const DEFAULT_WEEKLY_OFF_CONFIG: WeeklyOffConfig = {
  weekdays: [0], // Sunday default
  alternateSaturdaysOff: false,
};

export const DEFAULT_ATTENDANCE_POLICY: AttendancePolicySettings = {
  shiftStart: '08:30',
  shiftEnd: '15:30',
  graceMinutes: 15,
  breakMinutes: 0,
  standardWorkHours: 7,
  halfDayThresholdHours: 4,
  overtimeThresholdHours: 7.5,
  requireInOutTimes: false,
  salaryDivisorMode: 'calendar_working_days',
  fixedSalaryDivisorDays: 26,
  autoFillHolidayWeeklyOff: true,
  enableWfhStatus: true,
  enableCompOffStatus: true,
  latePenaltyEnabled: false,
  latePenaltyCountForHalfDay: 3,
  allowOvernightShift: true,
  shifts: [
    { id: 'shift_general', name: 'General Shift', start: '08:30', end: '15:30', breakMinutes: 0, graceMinutes: 15 },
    { id: 'shift_office', name: 'Office Shift', start: '09:00', end: '17:00', breakMinutes: 30, graceMinutes: 15 },
    { id: 'shift_transport', name: 'Transport Shift', start: '07:00', end: '15:00', breakMinutes: 30, graceMinutes: 10 },
    { id: 'shift_night', name: 'Security Night Shift', start: '22:00', end: '06:00', breakMinutes: 30, graceMinutes: 15, isOvernight: true },
  ],
};

export const EMPLOYEE_ATTENDANCE_STATUS_OPTIONS: Array<{
  value: EmployeeAttendanceStatus;
  label: string;
  short: string;
}> = [
  { value: 'present', label: 'Present', short: 'P' },
  { value: 'absent', label: 'Absent', short: 'A' },
  { value: 'paid_leave', label: 'Paid Leave', short: 'PL' },
  { value: 'unpaid_leave', label: 'Unpaid Leave', short: 'UL' },
  { value: 'half_day', label: 'Half Day', short: 'HD' },
  { value: 'holiday', label: 'Holiday', short: 'H' },
  { value: 'weekly_off', label: 'Weekly Off', short: 'WO' },
  { value: 'work_from_home', label: 'Work From Home', short: 'WFH' },
  { value: 'comp_off', label: 'Compensatory Off', short: 'CO' },
];

export function isAttendanceMetaRecord(rec: SchoolEntityDoc<any> | null | undefined): boolean {
  if (!rec) return true;
  return (
    rec.recordType === ATTENDANCE_FINALIZATION_RECORD_TYPE ||
    rec.recordType === ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE ||
    rec.recordType === ATTENDANCE_SNAPSHOT_RECORD_TYPE ||
    rec.recordType === 'attendance_audit_log'
  );
}

export function normalizeWorkflowState(raw: unknown): DayAttendanceWorkflowState {
  const s = String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'LOCKED' || s === 'FINALIZED' || s === 'FINAL_LOCKED') return 'LOCKED';
  if (s === 'APPROVED') return 'APPROVED';
  if (s === 'RETURNED_FOR_CORRECTION' || s === 'RETURNED' || s === 'REJECTED') {
    return 'RETURNED_FOR_CORRECTION';
  }
  if (s === 'UNLOCKED_FOR_CORRECTION' || s === 'UNLOCKED' || s === 'REOPENED') {
    return 'UNLOCKED_FOR_CORRECTION';
  }
  if (s === 'SUBMITTED' || s === 'PENDING_APPROVAL') return 'SUBMITTED';
  return 'DRAFT';
}

export function isWorkflowLocked(state: DayAttendanceWorkflowState): boolean {
  return state === 'LOCKED';
}

export function isWorkflowEditableByHr(state: DayAttendanceWorkflowState): boolean {
  return state === 'DRAFT' || state === 'RETURNED_FOR_CORRECTION' || state === 'UNLOCKED_FOR_CORRECTION';
}

export function isWorkflowEditableBySuperAdmin(state: DayAttendanceWorkflowState): boolean {
  return state !== 'LOCKED';
}

export function isCalendarConfigRecord(rec: SchoolEntityDoc<any> | null | undefined): boolean {
  if (!rec) return false;
  return rec.recordType === ATTENDANCE_CONFIG_RECORD_TYPE || rec.id === ATTENDANCE_CONFIG_DOC_ID;
}

export function normalizeStatusValue(raw: unknown): EmployeeAttendanceStatus | 'not_marked' {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!s) return 'not_marked';
  if (s === 'present' || s === 'p') return 'present';
  if (s === 'absent' || s === 'a') return 'absent';
  if (s === 'paid_leave' || s === 'pl') return 'paid_leave';
  if (s === 'unpaid_leave' || s === 'ul' || s === 'lop') return 'unpaid_leave';
  if (s === 'half_day' || s === 'halfday' || s === 'hd') return 'half_day';
  if (s === 'holiday' || s === 'h') return 'holiday';
  if (s === 'weekly_off' || s === 'week_off' || s === 'wo') return 'weekly_off';
  if (s === 'work_from_home' || s === 'wfh') return 'work_from_home';
  if (s === 'comp_off' || s === 'compoff' || s === 'compensatory_off' || s === 'co') return 'comp_off';
  if (s === 'late') return 'late';
  if (s === 'leave') return 'leave';
  return 'not_marked';
}

export function parseTimeToMinutes(timeStr: string | undefined | null): number | null {
  const clean = String(timeStr || '').trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutesAsHours(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function calculateDetailedAttendanceMetrics(params: {
  status: EmployeeAttendanceStatus | 'not_marked';
  inTime?: string;
  outTime?: string;
  calendarDayType?: CalendarDayType;
  policy?: Partial<AttendancePolicySettings>;
  shiftStart?: string;
  shiftEnd?: string;
  breakMinutes?: number;
  graceMinutes?: number;
  isOvernightShift?: boolean;
}): DetailedAttendanceMetrics {
  const policy: AttendancePolicySettings = {
    ...DEFAULT_ATTENDANCE_POLICY,
    ...(params.policy || {}),
  };

  if (
    params.status === 'absent' ||
    params.status === 'paid_leave' ||
    params.status === 'unpaid_leave' ||
    params.status === 'leave' ||
    params.status === 'holiday' ||
    params.status === 'weekly_off' ||
    params.status === 'comp_off' ||
    params.status === 'not_marked'
  ) {
    return {
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      workingHours: 0,
      workingMinutes: 0,
      overtimeHours: 0,
      isLate: false,
      missingCheckout: false,
    };
  }

  const inMin = parseTimeToMinutes(params.inTime);
  const outMin = parseTimeToMinutes(params.outTime);
  const shiftStartMin = parseTimeToMinutes(params.shiftStart || policy.shiftStart) ?? 8 * 60 + 30;
  const shiftEndMin = parseTimeToMinutes(params.shiftEnd || policy.shiftEnd) ?? 15 * 60 + 30;
  const isOvernight = Boolean(params.isOvernightShift || shiftEndMin < shiftStartMin);
  const grace = Math.max(0, Number(params.graceMinutes ?? policy.graceMinutes ?? 0));
  const breakMins = Math.max(0, Number(params.breakMinutes ?? policy.breakMinutes ?? 0));

  let lateMinutes = 0;
  if (
    inMin !== null &&
    params.calendarDayType !== 'HOLIDAY' &&
    params.calendarDayType !== 'WEEKLY_OFF' &&
    params.calendarDayType !== 'VACATION'
  ) {
    const rawLate = inMin - shiftStartMin;
    if (rawLate > grace) {
      lateMinutes = rawLate;
    }
  }

  let workingMinutes = 0;
  if (inMin !== null && outMin !== null) {
    if (outMin > inMin) {
      workingMinutes = Math.max(0, outMin - inMin - breakMins);
    } else if (outMin < inMin && isOvernight) {
      workingMinutes = Math.max(0, 1440 - inMin + outMin - breakMins);
    }
  }
  const workingHours = Number((workingMinutes / 60).toFixed(2));

  let earlyDepartureMinutes = 0;
  if (
    outMin !== null &&
    inMin !== null &&
    params.status !== 'half_day' &&
    params.calendarDayType !== 'HOLIDAY' &&
    params.calendarDayType !== 'WEEKLY_OFF' &&
    params.calendarDayType !== 'VACATION'
  ) {
    if (isOvernight) {
      const normalizedOut = outMin < shiftStartMin ? outMin + 1440 : outMin;
      const normalizedEnd = shiftEndMin < shiftStartMin ? shiftEndMin + 1440 : shiftEndMin;
      if (normalizedOut < normalizedEnd) {
        earlyDepartureMinutes = normalizedEnd - normalizedOut;
      }
    } else if (outMin > inMin && outMin < shiftEndMin) {
      earlyDepartureMinutes = shiftEndMin - outMin;
    }
  }

  let overtimeHours = 0;
  if (workingHours > 0) {
    if (
      params.calendarDayType === 'HOLIDAY' ||
      params.calendarDayType === 'WEEKLY_OFF' ||
      params.calendarDayType === 'VACATION'
    ) {
      overtimeHours = workingHours;
    } else {
      const otThreshold = Math.max(1, Number(policy.overtimeThresholdHours || policy.standardWorkHours || 7.5));
      if (workingHours > otThreshold) {
        overtimeHours = Number((workingHours - otThreshold).toFixed(2));
      }
    }
  }

  const missingCheckout = inMin !== null && outMin === null;

  return {
    lateMinutes,
    earlyDepartureMinutes,
    workingHours,
    workingMinutes,
    overtimeHours,
    isLate: lateMinutes > 0 || params.status === 'late',
    missingCheckout,
  };
}

export function calculateAttendanceMetrics(params: {
  status: EmployeeAttendanceStatus | 'not_marked';
  inTime?: string;
  outTime?: string;
  calendarDayType?: CalendarDayType;
  policy?: Partial<AttendancePolicySettings>;
  shiftStart?: string;
  shiftEnd?: string;
  breakMinutes?: number;
  graceMinutes?: number;
  isOvernightShift?: boolean;
}): CalculatedAttendanceMetrics {
  const detailed = calculateDetailedAttendanceMetrics(params);
  return {
    lateMinutes: detailed.lateMinutes,
    workingHours: detailed.workingHours,
    overtimeHours: detailed.overtimeHours,
  };
}

export function validateAttendanceTimeRequirements(params: {
  status: EmployeeAttendanceStatus | 'not_marked';
  inTime?: string;
  outTime?: string;
  policy?: Partial<AttendancePolicySettings>;
  shiftStart?: string;
  shiftEnd?: string;
  isOvernightShift?: boolean;
}): string | null {
  const policy: AttendancePolicySettings = {
    ...DEFAULT_ATTENDANCE_POLICY,
    ...(params.policy || {}),
  };
  const isWorkedStatus =
    params.status === 'present' ||
    params.status === 'late' ||
    params.status === 'half_day' ||
    params.status === 'work_from_home';

  const inMin = parseTimeToMinutes(params.inTime);
  const outMin = parseTimeToMinutes(params.outTime);

  if (policy.requireInOutTimes && isWorkedStatus && params.status !== 'work_from_home') {
    if (inMin === null) return 'In Time is required by school attendance policy.';
    if (outMin === null) return 'Out Time is required by school attendance policy.';
  }

  const shiftStartMin = parseTimeToMinutes(params.shiftStart || policy.shiftStart);
  const shiftEndMin = parseTimeToMinutes(params.shiftEnd || policy.shiftEnd);
  const overnightAllowed = Boolean(
    params.isOvernightShift ||
      (shiftStartMin !== null && shiftEndMin !== null && shiftEndMin < shiftStartMin),
  );

  if (inMin !== null && outMin !== null && outMin < inMin && !overnightAllowed) {
    return 'Out Time cannot be earlier than In Time.';
  }

  return null;
}

export function getMonthDaysList(monthLabel: string): string[] {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthLabel || '').trim());
  if (!m) return [];
  const year = Number(m[1]);
  const month = Number(m[2]); // 1..12
  if (month < 1 || month > 12) return [];
  const daysInMonth = new Date(year, month, 0).getDate();
  const out: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    out.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

export function parseDateLocal(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return null;
  return dt;
}

export function isConfiguredWeeklyOffDate(dateStr: string, weeklyOff: WeeklyOffConfig): boolean {
  const dt = parseDateLocal(dateStr);
  if (!dt) return false;
  const wd = dt.getDay();
  if (Array.isArray(weeklyOff.weekdays) && weeklyOff.weekdays.includes(wd)) {
    return true;
  }
  if (weeklyOff.alternateSaturdaysOff && wd === 6) {
    const nthSaturday = Math.ceil(dt.getDate() / 7);
    if (nthSaturday === 2 || nthSaturday === 4) return true;
  }
  return false;
}

export function extractCalendarDataFromEvents(
  calendarEvents: Array<SchoolEntityDoc<any>>,
  options?: { useDefaultWeeklyOffWhenUnconfigured?: boolean },
): ParsedAttendanceCalendar {
  let configDoc: SchoolEntityDoc<any> | undefined;
  const holidays: CalendarHolidayEntry[] = [];
  const vacations: CalendarVacationEntry[] = [];
  const specialWorkingDays: SpecialWorkingDayEntry[] = [];

  for (const ev of calendarEvents || []) {
    const p = ev.payload || {};
    const recType = String(ev.recordType || '').trim();

    if (isCalendarConfigRecord(ev)) {
      configDoc = ev;
      continue;
    }

    const category = String(p.category || p.type || '').trim().toLowerCase();
    const date = String(p.date || p.eventDate || '').trim();
    const startDate = String(p.startDate || p.fromDate || date).trim();
    const endDate = String(p.endDate || p.toDate || startDate).trim();
    const title = String(p.name || p.title || '').trim();

    if (recType === ATTENDANCE_SPECIAL_DAY_RECORD_TYPE || category === 'special working day' || category === 'special_working_day') {
      if (date) {
        specialWorkingDays.push({
          id: ev.id,
          name: title || 'Special Working Day',
          date,
          description: p.description || '',
          overrideWeeklyOff: Boolean(p.overrideWeeklyOff ?? true),
          sourceDoc: ev,
        });
      }
      continue;
    }

    if (recType === ATTENDANCE_VACATION_RECORD_TYPE || category === 'vacation' || category.includes('vacation')) {
      if (startDate && endDate) {
        vacations.push({
          id: ev.id,
          name: title || 'School Vacation',
          startDate: startDate <= endDate ? startDate : endDate,
          endDate: endDate >= startDate ? endDate : startDate,
          description: p.description || '',
          sourceDoc: ev,
        });
      }
      continue;
    }

    if (recType === ATTENDANCE_HOLIDAY_RECORD_TYPE || category.includes('holiday')) {
      if (date) {
        holidays.push({
          id: ev.id,
          name: title || 'School Holiday',
          date,
          description: p.description || '',
          sourceDoc: ev,
        });
      }
    }
  }

  const rawWeeklyOff = configDoc?.payload?.weeklyOff;
  const rawPolicy = configDoc?.payload?.policy;

  const hasExplicitConfig = Boolean(configDoc);
  const useDefaultWeeklyOff = options?.useDefaultWeeklyOffWhenUnconfigured ?? true;

  const weeklyOff: WeeklyOffConfig = rawWeeklyOff
    ? {
        weekdays: Array.isArray(rawWeeklyOff.weekdays)
          ? rawWeeklyOff.weekdays.map(Number).filter((n: number) => n >= 0 && n <= 6)
          : DEFAULT_WEEKLY_OFF_CONFIG.weekdays,
        alternateSaturdaysOff: Boolean(rawWeeklyOff.alternateSaturdaysOff),
      }
    : useDefaultWeeklyOff
    ? { ...DEFAULT_WEEKLY_OFF_CONFIG, weekdays: [...DEFAULT_WEEKLY_OFF_CONFIG.weekdays] }
    : { weekdays: [], alternateSaturdaysOff: false };

  const policy: AttendancePolicySettings = {
    ...DEFAULT_ATTENDANCE_POLICY,
    ...(rawPolicy || {}),
    graceMinutes: Math.max(0, Number(rawPolicy?.graceMinutes ?? DEFAULT_ATTENDANCE_POLICY.graceMinutes)),
    standardWorkHours: Math.max(1, Number(rawPolicy?.standardWorkHours ?? DEFAULT_ATTENDANCE_POLICY.standardWorkHours)),
    halfDayThresholdHours: Math.max(1, Number(rawPolicy?.halfDayThresholdHours ?? DEFAULT_ATTENDANCE_POLICY.halfDayThresholdHours)),
    overtimeThresholdHours: Math.max(1, Number(rawPolicy?.overtimeThresholdHours ?? DEFAULT_ATTENDANCE_POLICY.overtimeThresholdHours)),
    fixedSalaryDivisorDays: Math.max(1, Math.min(31, Number(rawPolicy?.fixedSalaryDivisorDays ?? DEFAULT_ATTENDANCE_POLICY.fixedSalaryDivisorDays))),
    requireInOutTimes: Boolean(rawPolicy?.requireInOutTimes ?? DEFAULT_ATTENDANCE_POLICY.requireInOutTimes),
    autoFillHolidayWeeklyOff: Boolean(rawPolicy?.autoFillHolidayWeeklyOff ?? DEFAULT_ATTENDANCE_POLICY.autoFillHolidayWeeklyOff),
    salaryDivisorMode:
      rawPolicy?.salaryDivisorMode === 'fixed_days' ? 'fixed_days' : 'calendar_working_days',
  };

  holidays.sort((a, b) => a.date.localeCompare(b.date));
  vacations.sort((a, b) => a.startDate.localeCompare(b.startDate));
  specialWorkingDays.sort((a, b) => a.date.localeCompare(b.date));

  return {
    config: {
      weeklyOff,
      policy,
      configDocId: hasExplicitConfig ? configDoc?.id : undefined,
      updatedAt: configDoc?.payload?.updatedAt,
      updatedBy: configDoc?.payload?.updatedBy,
    },
    holidays,
    vacations,
    specialWorkingDays,
  };
}

export function resolveCalendarDay(dateStr: string, parsed: ParsedAttendanceCalendar): ResolvedCalendarDay {
  const dt = parseDateLocal(dateStr);
  const weekday = dt ? dt.getDay() : 0;
  const dayOfMonth = dt ? dt.getDate() : Number(dateStr.slice(-2)) || 1;

  const special = parsed.specialWorkingDays.find((s) => s.date === dateStr);
  const holiday = parsed.holidays.find((h) => h.date === dateStr);
  const vacation = parsed.vacations.find((v) => v.startDate <= dateStr && v.endDate >= dateStr);
  const weeklyOff = isConfiguredWeeklyOffDate(dateStr, parsed.config.weeklyOff);

  if (special) {
    return {
      date: dateStr,
      dayOfMonth,
      weekday,
      dayType: 'SPECIAL_WORKING_DAY',
      label: special.name || 'Special Working Day',
      description: special.description,
      isWorkingDay: true,
      isWeeklyOff: false,
      isHoliday: false,
      isVacation: false,
      isSpecialWorkingDay: true,
      specialWorkingDayEntry: special,
    };
  }

  if (holiday) {
    return {
      date: dateStr,
      dayOfMonth,
      weekday,
      dayType: 'HOLIDAY',
      label: holiday.name || 'School Holiday',
      description: holiday.description,
      isWorkingDay: false,
      isWeeklyOff: false,
      isHoliday: true,
      isVacation: false,
      isSpecialWorkingDay: false,
      holidayEntry: holiday,
    };
  }

  if (vacation) {
    return {
      date: dateStr,
      dayOfMonth,
      weekday,
      dayType: 'VACATION',
      label: vacation.name || 'School Vacation',
      description: vacation.description,
      isWorkingDay: false,
      isWeeklyOff: weeklyOff,
      isHoliday: false,
      isVacation: true,
      isSpecialWorkingDay: false,
      vacationEntry: vacation,
    };
  }

  if (weeklyOff) {
    const weekdayName = WEEKDAY_OPTIONS.find((w) => w.value === weekday)?.label || 'Weekly Off';
    return {
      date: dateStr,
      dayOfMonth,
      weekday,
      dayType: 'WEEKLY_OFF',
      label: `${weekdayName} (Weekly Off)`,
      isWorkingDay: false,
      isWeeklyOff: true,
      isHoliday: false,
      isVacation: false,
      isSpecialWorkingDay: false,
    };
  }

  return {
    date: dateStr,
    dayOfMonth,
    weekday,
    dayType: 'WORKING_DAY',
    label: 'Working Day',
    isWorkingDay: true,
    isWeeklyOff: false,
    isHoliday: false,
    isVacation: false,
    isSpecialWorkingDay: false,
  };
}

export function resolveMonthCalendarDays(
  monthLabel: string,
  calendarEvents: Array<SchoolEntityDoc<any>>,
  options?: { useDefaultWeeklyOffWhenUnconfigured?: boolean },
): {
  parsed: ParsedAttendanceCalendar;
  days: ResolvedCalendarDay[];
  workingDaysCount: number;
  holidayDaysCount: number;
  weeklyOffDaysCount: number;
  vacationDaysCount: number;
  specialWorkingDaysCount: number;
  recommendedSalaryDivisorDays: number;
} {
  const parsed = extractCalendarDataFromEvents(calendarEvents, options);
  const dates = getMonthDaysList(monthLabel);
  const days = dates.map((d) => resolveCalendarDay(d, parsed));

  let workingDaysCount = 0;
  let holidayDaysCount = 0;
  let weeklyOffDaysCount = 0;
  let vacationDaysCount = 0;
  let specialWorkingDaysCount = 0;

  for (const day of days) {
    if (day.dayType === 'SPECIAL_WORKING_DAY') {
      workingDaysCount += 1;
      specialWorkingDaysCount += 1;
    } else if (day.dayType === 'WORKING_DAY') {
      workingDaysCount += 1;
    } else if (day.dayType === 'HOLIDAY') {
      holidayDaysCount += 1;
    } else if (day.dayType === 'WEEKLY_OFF') {
      weeklyOffDaysCount += 1;
    } else if (day.dayType === 'VACATION') {
      vacationDaysCount += 1;
    }
  }

  const recommendedSalaryDivisorDays =
    parsed.config.policy.salaryDivisorMode === 'fixed_days'
      ? parsed.config.policy.fixedSalaryDivisorDays
      : Math.max(1, workingDaysCount);

  return {
    parsed,
    days,
    workingDaysCount,
    holidayDaysCount,
    weeklyOffDaysCount,
    vacationDaysCount,
    specialWorkingDaysCount,
    recommendedSalaryDivisorDays,
  };
}

function belongsToEmployee(rec: SchoolEntityDoc<any>, staffId: string, staffEmail: string): boolean {
  const p = rec.payload || {};
  if (p.staffId && p.staffId === staffId) return true;
  const rEmail = String(p.staffEmail || rec.userEmail || '').trim().toLowerCase();
  return Boolean(staffEmail && rEmail && rEmail === staffEmail);
}

export function extractMonthlyFinalizations(
  staffAttendanceDocs: Array<SchoolEntityDoc<any>>,
): Map<string, MonthlyAttendanceFinalizationRecord> {
  const out = new Map<string, MonthlyAttendanceFinalizationRecord>();
  for (const doc of staffAttendanceDocs || []) {
    if (doc.recordType !== ATTENDANCE_FINALIZATION_RECORD_TYPE) continue;
    const p = doc.payload || {};
    const monthLabel = String(p.monthLabel || '').trim();
    if (!monthLabel) continue;
    out.set(monthLabel, {
      id: doc.id,
      monthLabel,
      finalized: Boolean(p.finalized ?? (doc.status === 'FINALIZED')),
      finalizedAt: p.finalizedAt,
      finalizedByName: p.finalizedByName,
      finalizedByEmail: p.finalizedByEmail,
      unlockedAt: p.unlockedAt,
      unlockedByName: p.unlockedByName,
      workingDaysCount: Number(p.workingDaysCount || 0),
      holidayDaysCount: Number(p.holidayDaysCount || 0),
      weeklyOffDaysCount: Number(p.weeklyOffDaysCount || 0),
      totalEmployees: Number(p.totalEmployees || 0),
      sourceDoc: doc,
    });
  }
  return out;
}

export function extractDayWorkflows(
  staffAttendanceDocs: Array<SchoolEntityDoc<any>>,
): Map<string, DayAttendanceWorkflowRecord> {
  const out = new Map<string, DayAttendanceWorkflowRecord>();
  for (const doc of staffAttendanceDocs || []) {
    if (doc.recordType !== ATTENDANCE_DAY_WORKFLOW_RECORD_TYPE) continue;
    const p = doc.payload || {};
    const date = String(p.date || '').trim();
    if (!date) continue;
    const workflowState = normalizeWorkflowState(p.workflowState || doc.status);
    out.set(date, {
      id: doc.id,
      date,
      workflowState,
      version: Number(p.version || 1),
      submissionType: p.submissionType,
      createdBy: p.createdBy,
      createdByEmail: p.createdByEmail,
      createdAt: p.createdAt,
      submittedAt: p.submittedAt,
      submittedBy: p.submittedBy,
      submittedByEmail: p.submittedByEmail,
      approvedAt: p.approvedAt,
      approvedBy: p.approvedBy,
      approvedByEmail: p.approvedByEmail,
      lockedAt: p.lockedAt || p.finalizedAt,
      lockedBy: p.lockedBy || p.finalizedBy,
      lockedByEmail: p.lockedByEmail,
      finalizedAt: p.finalizedAt || p.lockedAt,
      finalizedBy: p.finalizedBy || p.lockedBy,
      returnedAt: p.returnedAt,
      returnedBy: p.returnedBy,
      returnedByEmail: p.returnedByEmail,
      correctionReason: p.correctionReason || p.returnReason,
      unlockedAt: p.unlockedAt || p.reopenedAt,
      unlockedBy: p.unlockedBy || p.reopenedBy,
      unlockedByEmail: p.unlockedByEmail,
      unlockReason: p.unlockReason || p.reopenReason,
      reopenedAt: p.reopenedAt || p.unlockedAt,
      reopenedBy: p.reopenedBy || p.unlockedBy,
      reopenReason: p.reopenReason || p.unlockReason,
      summarySnapshot: p.summarySnapshot,
      departmentSummaries: Array.isArray(p.departmentSummaries) ? p.departmentSummaries : undefined,
      sourceDoc: doc,
    });
  }
  return out;
}

export function getPreviousWorkingDate(dateStr: string, parsedCalendar: ParsedAttendanceCalendar): string | null {
  const dt = parseDateLocal(dateStr);
  if (!dt) return null;
  for (let i = 1; i <= 14; i++) {
    const prev = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - i);
    const prevStr = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;
    const resolved = resolveCalendarDay(prevStr, parsedCalendar);
    if (resolved.isWorkingDay) {
      return prevStr;
    }
  }
  return null;
}

export function computeMonthlyEmployeeSummaries(params: {
  staff: Array<SchoolEntityDoc<any>>;
  monthLabel: string;
  staffAttendance: Array<SchoolEntityDoc<any>>;
  calendarEvents: Array<SchoolEntityDoc<any>>;
  overtimeEntries?: Array<SchoolEntityDoc<any>>;
  leaveRequests?: Array<SchoolEntityDoc<any>>;
}): {
  calendar: ReturnType<typeof resolveMonthCalendarDays>;
  rows: MonthlyEmployeeSummaryRow[];
} {
  const calendar = resolveMonthCalendarDays(params.monthLabel, params.calendarEvents, {
    useDefaultWeeklyOffWhenUnconfigured: true,
  });

  const dailyRecords = (params.staffAttendance || []).filter((rec) => {
    if (isAttendanceMetaRecord(rec)) return false;
    const dateStr = String(rec.payload?.date || '').trim();
    return Boolean(dateStr && dateStr.startsWith(params.monthLabel));
  });

  const approvedLeaves = (params.leaveRequests || []).filter((l) => l.status === 'APPROVED');
  const approvedOts = (params.overtimeEntries || []).filter(
    (o) => o.status === 'APPROVED' && String(o.payload?.date || '').startsWith(params.monthLabel),
  );

  const policy = calendar.parsed.config.policy;

  const rows: MonthlyEmployeeSummaryRow[] = params.staff.map((emp) => {
    const ep = emp.payload || {};
    const staffId = emp.id;
    const staffEmail = String(ep.email || emp.userEmail || '').trim().toLowerCase();

    const byDate = new Map<string, SchoolEntityDoc<any>>();
    for (const rec of dailyRecords) {
      if (!belongsToEmployee(rec, staffId, staffEmail)) continue;
      byDate.set(String(rec.payload?.date || '').trim(), rec);
    }

    const empApprovedLeaves = approvedLeaves.filter((l) => belongsToEmployee(l, staffId, staffEmail));
    const empApprovedOts = approvedOts.filter((o) => belongsToEmployee(o, staffId, staffEmail));

    let presentDays = 0;
    let lateDays = 0;
    let absentDays = 0;
    let paidLeaveDays = 0;
    let unpaidLeaveDays = 0;
    let halfDays = 0;
    let wfhDays = 0;
    let compOffDays = 0;
    let holidayDays = 0;
    let weeklyOffDays = 0;
    let notMarkedDays = 0;
    let overtimeHours = 0;
    let totalWorkingHours = 0;
    let totalLateMinutes = 0;
    let totalEarlyDepartureMinutes = 0;

    const checkinOtDates = new Set<string>();
    for (const ot of empApprovedOts) {
      const otDate = String(ot.payload?.date || '').trim();
      const hrs = Math.max(0, Number(ot.payload?.hours || 0));
      overtimeHours += hrs;
      if (ot.payload?.source === 'checkin' && otDate) {
        checkinOtDates.add(otDate);
      }
    }

    const dayDetails: Record<string, AttendanceDayDetail> = {};

    for (const calDay of calendar.days) {
      const rec = byDate.get(calDay.date);
      if (rec) {
        const rp = rec.payload || {};
        const normStatus = normalizeStatusValue(rp.status || rec.status);
        const inTime = String(rp.inTime || rp.checkInTime || '').trim();
        const outTime = String(rp.outTime || rp.checkOutTime || '').trim();

        const computed = calculateDetailedAttendanceMetrics({
          status: normStatus,
          inTime,
          outTime,
          calendarDayType: calDay.dayType,
          policy,
          shiftStart: rp.shiftStart,
          shiftEnd: rp.shiftEnd,
          breakMinutes: rp.breakMinutes,
          isOvernightShift: Boolean(rp.isOvernightShift),
        });

        const lateMinutes =
          rp.lateMinutes !== undefined && rp.lateMinutes !== null && rp.lateMinutes !== ''
            ? Math.max(0, Number(rp.lateMinutes || 0))
            : computed.lateMinutes;
        const earlyDepartureMinutes =
          rp.earlyDepartureMinutes !== undefined && rp.earlyDepartureMinutes !== null && rp.earlyDepartureMinutes !== ''
            ? Math.max(0, Number(rp.earlyDepartureMinutes || 0))
            : computed.earlyDepartureMinutes;
        const workingHours =
          rp.workingHours !== undefined && rp.workingHours !== null && rp.workingHours !== ''
            ? Math.max(0, Number(rp.workingHours || 0))
            : computed.workingHours;
        const rowOtHours =
          rp.overtimeHours !== undefined && rp.overtimeHours !== null && rp.overtimeHours !== ''
            ? Math.max(0, Number(rp.overtimeHours || 0))
            : computed.overtimeHours;
        const rowIsLate = Boolean(rp.isLate) || lateMinutes > 0 || normStatus === 'late';

        if (normStatus === 'present') {
          presentDays += 1;
          if (rowIsLate) lateDays += 1;
        } else if (normStatus === 'late') {
          presentDays += 1;
          lateDays += 1;
        } else if (normStatus === 'work_from_home') {
          wfhDays += 1;
          presentDays += 1;
          if (rowIsLate) lateDays += 1;
        } else if (normStatus === 'comp_off') {
          compOffDays += 1;
        } else if (normStatus === 'absent') {
          absentDays += 1;
        } else if (normStatus === 'paid_leave') {
          paidLeaveDays += 1;
        } else if (normStatus === 'unpaid_leave') {
          unpaidLeaveDays += 1;
        } else if (normStatus === 'leave') {
          const leaveCategory = String(rp.leaveCategory || rp.leaveType || '').toLowerCase();
          const matchedReq = empApprovedLeaves.find(
            (lv) =>
              String(lv.payload?.fromDate || '') <= calDay.date &&
              String(lv.payload?.toDate || '') >= calDay.date,
          );
          const reqType = String(matchedReq?.payload?.leaveType || '').toLowerCase();
          if (leaveCategory.includes('unpaid') || reqType.includes('unpaid') || reqType.includes('lop')) {
            unpaidLeaveDays += 1;
          } else {
            paidLeaveDays += 1;
          }
        } else if (normStatus === 'half_day') {
          halfDays += 1;
        } else if (normStatus === 'holiday') {
          holidayDays += 1;
        } else if (normStatus === 'weekly_off') {
          weeklyOffDays += 1;
        }

        totalLateMinutes += lateMinutes;
        totalEarlyDepartureMinutes += earlyDepartureMinutes;
        totalWorkingHours += workingHours;
        if (!checkinOtDates.has(calDay.date) && rowOtHours > 0) {
          overtimeHours += rowOtHours;
        }

        dayDetails[calDay.date] = {
          date: calDay.date,
          status: normStatus,
          inTime,
          outTime,
          lateMinutes,
          earlyDepartureMinutes,
          isLate: rowIsLate,
          workingHours,
          overtimeHours: rowOtHours,
          remarks: String(rp.remarks || ''),
          markedBy: rp.markedBy,
          calendarDay: calDay,
          sourceDoc: rec,
        };
      } else {
        // No explicit record -> reflect Calendar Holiday / Vacation / Weekly Off or Not Marked
        let fallbackStatus: EmployeeAttendanceStatus | 'not_marked' = 'not_marked';
        if (calDay.dayType === 'HOLIDAY' || calDay.dayType === 'VACATION') {
          holidayDays += 1;
          fallbackStatus = 'holiday';
        } else if (calDay.dayType === 'WEEKLY_OFF') {
          weeklyOffDays += 1;
          fallbackStatus = 'weekly_off';
        } else {
          // Check approved leave request even if daily attendance wasn't explicitly saved
          const matchedReq = empApprovedLeaves.find(
            (lv) =>
              String(lv.payload?.fromDate || '') <= calDay.date &&
              String(lv.payload?.toDate || '') >= calDay.date,
          );
          if (matchedReq) {
            const reqType = String(matchedReq.payload?.leaveType || '').toLowerCase();
            if (reqType.includes('unpaid') || reqType.includes('lop')) {
              unpaidLeaveDays += 1;
              fallbackStatus = 'unpaid_leave';
            } else {
              paidLeaveDays += 1;
              fallbackStatus = 'paid_leave';
            }
          } else {
            notMarkedDays += 1;
          }
        }

        dayDetails[calDay.date] = {
          date: calDay.date,
          status: fallbackStatus,
          inTime: '',
          outTime: '',
          lateMinutes: 0,
          earlyDepartureMinutes: 0,
          isLate: false,
          workingHours: 0,
          overtimeHours: 0,
          remarks:
            calDay.dayType === 'HOLIDAY' || calDay.dayType === 'WEEKLY_OFF' || calDay.dayType === 'VACATION'
              ? calDay.label
              : '',
          calendarDay: calDay,
        };
      }
    }

    const lateThresholdCount = Math.max(1, Number(policy.latePenaltyCountForHalfDay || 3));
    const lateConvertedHalfDays = policy.latePenaltyEnabled
      ? Math.floor(lateDays / lateThresholdCount)
      : 0;

    const payableDays = Math.max(
      0,
      Number((presentDays + halfDays * 0.5 + paidLeaveDays + compOffDays - lateConvertedHalfDays * 0.5).toFixed(1)),
    );

    return {
      staffId,
      staffName: String(ep.name || 'Employee'),
      employeeCode: String(ep.employeeCode || '—'),
      departmentId: String(ep.departmentId || ''),
      departmentName: String(ep.departmentName || 'General'),
      designation: String(ep.designation || ep.roleName || 'Staff'),
      roleKey: String(ep.roleKey || 'staff'),
      presentDays,
      lateDays,
      absentDays,
      paidLeaveDays,
      unpaidLeaveDays,
      halfDays,
      wfhDays,
      compOffDays,
      holidayDays,
      weeklyOffDays,
      notMarkedDays,
      overtimeHours: Number(overtimeHours.toFixed(2)),
      totalWorkingHours: Number(totalWorkingHours.toFixed(2)),
      totalLateMinutes: Math.round(totalLateMinutes),
      totalEarlyDepartureMinutes: Math.round(totalEarlyDepartureMinutes),
      lateConvertedHalfDays,
      workingDaysInMonth: calendar.workingDaysCount,
      payableDays,
      dayDetails,
    };
  });

  rows.sort((a, b) => a.staffName.localeCompare(b.staffName));

  return { calendar, rows };
}

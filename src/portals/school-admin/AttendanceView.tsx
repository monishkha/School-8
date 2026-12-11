import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Save,
  RotateCcw,
  Search,
  UserCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  createNotification,
  createSchoolRecord,
  listSchoolSubcollection,
  updateSchoolRecord,
} from '../../lib/erpDb';
import { getClassSortOrder, normalizeGradeKey } from '../../lib/academicCatalog';
import { formatDateIN } from '../../lib/dateFormat';
import { downloadCsv, generateAttendanceRegisterPdf } from '../../lib/exports';
import {
  DEFAULT_ATTENDANCE_POLICY,
  isAttendanceMetaRecord,
} from '../../lib/attendanceEngine';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import { AttachmentItem, hasModulePermission, isHrRoleSession, PortalSession, SchoolEntityDoc } from '../../lib/types';
import { ConfirmDialog, IndianDateInput, KebabActionMenu, Modal, SearchableSelect, StatusBadge } from '../../components/UiPrimitives';

type AttendanceStatus = 'present' | 'absent' | 'late' | 'half_day' | 'leave';
type DraftAttendanceStatus = AttendanceStatus | 'not_marked';

interface RosterDraftEntry {
  status: DraftAttendanceStatus;
  inTime: string;
  outTime: string;
  remarks: string;
  overtimeHours?: string;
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

function getCurrentHhMm(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function addHoursToHhMm(hhmm: string, hoursToAdd: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return '13:00';
  const total = (Number(m[1]) * 60 + Number(m[2]) + Math.round(hoursToAdd * 60)) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function statusPillClasses(status: DraftAttendanceStatus): string {
  switch (status) {
    case 'present':
      return 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/45';
    case 'absent':
      return 'bg-rose-500/20 text-rose-200 border border-rose-400/45';
    case 'half_day':
    case 'late':
      return 'bg-amber-500/20 text-amber-200 border border-amber-400/45';
    case 'leave':
      return 'bg-sky-500/20 text-sky-200 border border-sky-400/45';
    default:
      return 'bg-slate-600/30 text-slate-300 border border-slate-400/35';
  }
}

function formatStatusLabel(status: DraftAttendanceStatus): string {
  switch (status) {
    case 'not_marked':
      return 'Not Marked';
    case 'half_day':
      return 'Half Day';
    default:
      return status.charAt(0).toUpperCase() + status.slice(1);
  }
}

export function AttendanceView({
  session,
  authUser,
  notify,
  restrictedClassIds,
  staffAttendanceOnly = false,
  studentAttendanceOnly = false,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  restrictedClassIds?: string[];
  staffAttendanceOnly?: boolean;
  studentAttendanceOnly?: boolean;
}) {
  const { isSubcollectionEnabled, isModuleEnabled, enabledModules, hasAccess, actorPermissions } = useSchoolModules();
  const isSchoolAdmin = session.roleKey === 'school_admin' || session.permissions.includes('*') || actorPermissions.includes('*');
  const isHrRole = isHrRoleSession(session);
  const isTeacherActor =
    session.roleKey === 'teacher' || String(session.roleName || '').toLowerCase().includes('teacher');
  const effectiveStaffOnly = staffAttendanceOnly || (!studentAttendanceOnly && isHrRole);
  const hasStudentWriteAccess =
    isSchoolAdmin ||
    session.roleKey === 'principal' ||
    hasAccess('attendance', 'create') ||
    hasAccess('attendance', 'edit') ||
    (isModuleEnabled('attendance') && actorPermissions.includes('attendance.mark')) ||
    isTeacherActor;
  const canMarkStudentAttendance = !effectiveStaffOnly && hasStudentWriteAccess && (!isHrRole || isSchoolAdmin);
  const canManageStaffAttendance =
    !studentAttendanceOnly &&
    (isSchoolAdmin ||
      isHrRole ||
      session.roleKey === 'principal' ||
      hasModulePermission(session, 'leave_hr', 'approve'));

  const [mode, setMode] = useState<'students' | 'staff'>(
    studentAttendanceOnly ? 'students' : effectiveStaffOnly ? 'staff' : 'students',
  );
  const [staffRoleFilter, setStaffRoleFilter] = useState<'all' | 'teachers' | 'non_teaching'>('all');
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staff, setStaff] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [substitutions, setSubstitutions] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [attendanceDocs, setAttendanceDocs] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staffAttendanceDocs, setStaffAttendanceDocs] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [overtimeDocs, setOvertimeDocs] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().slice(0, 10));
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DraftAttendanceStatus>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [baselineDraft, setBaselineDraft] = useState<Record<string, RosterDraftEntry>>({});
  const [draft, setDraft] = useState<Record<string, RosterDraftEntry>>({});
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [detailPerson, setDetailPerson] = useState<SchoolEntityDoc<any> | null>(null);
  const [pendingBulkConfirm, setPendingBulkConfirm] = useState<{
    status: AttendanceStatus;
    onlySelected: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (studentAttendanceOnly) {
      setMode('students');
    } else if (effectiveStaffOnly) {
      setMode('staff');
    } else if (!canManageStaffAttendance) {
      setMode('students');
    }
  }, [studentAttendanceOnly, effectiveStaffOnly, canManageStaffAttendance]);

  async function loadAll() {
    try {
      const [cls, st, sf, subs, att, sAtt, ot] = await Promise.all([
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
        !studentAttendanceOnly && isSubcollectionEnabled('staff') ? listSchoolSubcollection(session.schoolId, 'staff', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('substitutions') ? listSchoolSubcollection(session.schoolId, 'substitutions', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('attendance') ? listSchoolSubcollection(session.schoolId, 'attendance', authUser).catch(() => []) : Promise.resolve([]),
        !studentAttendanceOnly && canManageStaffAttendance && isSubcollectionEnabled('staff_attendance')
          ? listSchoolSubcollection(session.schoolId, 'staff_attendance', authUser).catch(() => [])
          : Promise.resolve([]),
        !studentAttendanceOnly && canManageStaffAttendance && isSubcollectionEnabled('overtime_entries')
          ? listSchoolSubcollection(session.schoolId, 'overtime_entries', authUser).catch(() => [])
          : Promise.resolve([]),
      ]);
      setClasses(cls);
      setStudents(st.filter((x) => x.status !== 'ARCHIVED' && x.status !== 'TRANSFERRED'));
      setStaff(sf.filter((x) => x.status === 'ACTIVE'));
      setSubstitutions(subs);
      setAttendanceDocs(att);
      setStaffAttendanceDocs(sAtt.filter((rec) => !isAttendanceMetaRecord(rec)));
      setOvertimeDocs(ot);
    } catch (err: any) {
      notify(err?.message || 'Unable to load attendance roster.', 'error');
    }
  }

  useEffect(() => {
    loadAll();
  }, [session.schoolId, enabledModules.join(',')]);

  const myStaff = useMemo(
    () =>
      staff.find(
        (s) =>
          s.payload?.memberId === session.memberId ||
          String(s.payload?.email || '').toLowerCase() === session.memberEmail.toLowerCase(),
      ),
    [staff, session.memberId, session.memberEmail],
  );

  // Today's substitute assignments for this teacher
  const mySubstituteClassesForDate = useMemo(() => {
    return substitutions.filter((sub) => {
      if (sub.payload?.date !== selectedDate) return false;
      const matchId = myStaff && sub.payload?.substituteTeacherId === myStaff.id;
      const matchEmail =
        sub.payload?.substituteEmail &&
        String(sub.payload.substituteEmail).toLowerCase() === session.memberEmail.toLowerCase();
      return Boolean(matchId || matchEmail);
    });
  }, [substitutions, selectedDate, myStaff, session.memberEmail]);

  const substituteClassIdSet = useMemo(
    () => new Set(mySubstituteClassesForDate.map((s) => s.payload?.classId).filter(Boolean)),
    [mySubstituteClassesForDate],
  );

  const availableClasses = useMemo(() => {
    const base = !restrictedClassIds
      ? classes
      : classes.filter((c) => {
          const merged = new Set([...restrictedClassIds, ...Array.from(substituteClassIdSet)]);
          return merged.has(c.id);
        });
    return [...base].sort(
      (a, b) =>
        getClassSortOrder(a.payload?.name || '') - getClassSortOrder(b.payload?.name || '') ||
        String(a.payload?.name || '').localeCompare(String(b.payload?.name || '')),
    );
  }, [classes, restrictedClassIds, substituteClassIdSet]);

  useEffect(() => {
    if (!availableClasses.length) return;
    if (!selectedClassId || !availableClasses.some((c) => c.id === selectedClassId)) {
      setSelectedClassId(availableClasses[0].id);
    }
  }, [availableClasses, selectedClassId]);

  const classRoster = useMemo(() => {
    if (restrictedClassIds && !availableClasses.length) return [];
    if (!selectedClassId) {
      if (!restrictedClassIds) return students;
      const ids = new Set(availableClasses.map((c) => c.id));
      const gKeys = new Set(availableClasses.map((c) => normalizeGradeKey(c.payload?.name || '')).filter(Boolean));
      return students.filter(
        (s) =>
          ids.has(s.payload?.classId) ||
          (!s.payload?.classId && gKeys.has(normalizeGradeKey(s.payload?.gradeKey || s.payload?.className || ''))),
      );
    }
    const selClass = classes.find((c) => c.id === selectedClassId);
    const selGradeKey = selClass ? normalizeGradeKey(selClass.payload?.name || '') : '';
    return students.filter(
      (s) =>
        s.payload?.classId === selectedClassId ||
        (!s.payload?.classId &&
          selGradeKey &&
          normalizeGradeKey(s.payload?.gradeKey || s.payload?.className || '') === selGradeKey),
    );
  }, [students, classes, selectedClassId, restrictedClassIds, availableClasses]);

  const filteredStaff = useMemo(() => {
    if (staffRoleFilter === 'teachers') {
      return staff.filter((s) => s.payload?.roleKey === 'teacher' || s.payload?.isTeacher);
    }
    if (staffRoleFilter === 'non_teaching') {
      return staff.filter((s) => s.payload?.roleKey !== 'teacher' && !s.payload?.isTeacher);
    }
    return staff;
  }, [staff, staffRoleFilter]);

  // Hydrate baseline + draft whenever class, date, filter, or attendance mode changes
  useEffect(() => {
    const next: Record<string, RosterDraftEntry> = {};
    if (mode === 'students') {
      for (const st of classRoster) {
        const existing = attendanceDocs.find(
          (a) => a.payload?.studentId === st.id && a.payload?.date === selectedDate,
        );
        const rawStatus = String(existing?.payload?.status || '').toLowerCase() as AttendanceStatus;
        next[st.id] = {
          status: rawStatus || 'not_marked',
          inTime: '',
          outTime: '',
          remarks: existing?.payload?.remarks || '',
        };
      }
    } else {
      for (const sf of filteredStaff) {
        const existing = staffAttendanceDocs.find(
          (a) => a.payload?.staffId === sf.id && a.payload?.date === selectedDate,
        );
        const rawStatus = String(existing?.payload?.status || '').toLowerCase();
        const normalized: DraftAttendanceStatus =
          rawStatus === 'paid_leave' || rawStatus === 'unpaid_leave'
            ? 'leave'
            : (rawStatus as AttendanceStatus) || 'not_marked';
        next[sf.id] = {
          status: normalized,
          inTime: String(existing?.payload?.inTime || existing?.payload?.checkInTime || ''),
          outTime: String(existing?.payload?.outTime || existing?.payload?.checkOutTime || ''),
          remarks: existing?.payload?.remarks || '',
          overtimeHours: existing?.payload?.overtimeHours !== undefined ? String(existing.payload.overtimeHours) : '0',
        };
      }
    }
    setBaselineDraft(next);
    setDraft(next);
    setSelectedIds({});
  }, [mode, selectedClassId, selectedDate, classRoster, filteredStaff, attendanceDocs, staffAttendanceDocs]);

  const baseRoster = mode === 'students' ? classRoster : filteredStaff;

  const searchFilteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return baseRoster;
    return baseRoster.filter((person) => {
      const p = person.payload || {};
      const blob =
        mode === 'students'
          ? `${p.name || ''} ${p.rollNo || ''} ${p.admissionNo || ''} ${p.className || ''} ${p.guardianPhone || ''}`
          : `${p.name || ''} ${p.employeeCode || ''} ${p.phone || p.mobile || ''} ${p.departmentName || ''} ${p.designation || p.roleKey || ''}`;
      return blob.toLowerCase().includes(q);
    });
  }, [baseRoster, searchQuery, mode]);

  const activeRows = useMemo(() => {
    if (statusFilter === 'all') return searchFilteredRows;
    return searchFilteredRows.filter((person) => (draft[person.id]?.status || 'not_marked') === statusFilter);
  }, [searchFilteredRows, statusFilter, draft]);

  // Reset pagination when filters change
  useEffect(() => {
    setPage(1);
  }, [mode, selectedClassId, selectedDate, staffRoleFilter, searchQuery, statusFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(activeRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRows = activeRows.slice((safePage - 1) * pageSize, safePage * pageSize);

  const selectedKeys = useMemo(() => activeRows.filter((r) => selectedIds[r.id]).map((r) => r.id), [activeRows, selectedIds]);
  const allSelected = activeRows.length > 0 && selectedKeys.length === activeRows.length;

  const hasUnsavedChanges = useMemo(() => {
    return baseRoster.some((person) => {
      const base = baselineDraft[person.id];
      const cur = draft[person.id];
      if (!base || !cur) return false;
      return (
        base.status !== cur.status ||
        base.inTime !== cur.inTime ||
        base.outTime !== cur.outTime ||
        base.remarks !== cur.remarks ||
        (base.overtimeHours || '0') !== (cur.overtimeHours || '0')
      );
    });
  }, [baseRoster, baselineDraft, draft]);

  const isSavedForDate = useMemo(() => {
    if (mode === 'students') {
      return classRoster.some((st) =>
        attendanceDocs.some((a) => a.payload?.studentId === st.id && a.payload?.date === selectedDate),
      );
    }
    return filteredStaff.some((sf) =>
      staffAttendanceDocs.some((a) => a.payload?.staffId === sf.id && a.payload?.date === selectedDate),
    );
  }, [mode, classRoster, filteredStaff, attendanceDocs, staffAttendanceDocs, selectedDate]);

  function getStaffShiftTimes(person: SchoolEntityDoc<any>) {
    const p = person.payload || {};
    return {
      start: String(p.shiftStart || DEFAULT_ATTENDANCE_POLICY.shiftStart),
      end: String(p.shiftEnd || DEFAULT_ATTENDANCE_POLICY.shiftEnd),
    };
  }

  function updatePersonStatus(person: SchoolEntityDoc<any>, nextStatus: AttendanceStatus) {
    const { start, end } = getStaffShiftTimes(person);
    setDraft((prev) => {
      const cur = prev[person.id] || {
        status: 'not_marked' as DraftAttendanceStatus,
        inTime: '',
        outTime: '',
        remarks: '',
        overtimeHours: '0',
      };
      let nextIn = cur.inTime;
      let nextOut = cur.outTime;
      if (mode === 'staff') {
        if (nextStatus === 'absent' || nextStatus === 'leave') {
          nextIn = '';
          nextOut = '';
        } else if (nextStatus === 'half_day') {
          nextIn = cur.inTime || start;
          nextOut = cur.outTime || addHoursToHhMm(nextIn, 4);
        } else {
          nextIn = cur.inTime || start;
          nextOut = cur.outTime || end;
        }
      }
      return {
        ...prev,
        [person.id]: {
          ...cur,
          status: nextStatus,
          inTime: nextIn,
          outTime: nextOut,
        },
      };
    });
  }

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const r of activeRows) next[r.id] = true;
      setSelectedIds(next);
    }
  }

  function applyStatusToRows(status: AttendanceStatus, onlySelected: boolean) {
    const targets = onlySelected && selectedKeys.length > 0 ? selectedKeys : activeRows.map((r) => r.id);
    if (!targets.length) return;
    setDraft((prev) => {
      const updated = { ...prev };
      for (const key of targets) {
        const person = baseRoster.find((r) => r.id === key);
        const cur = updated[key] || {
          status: 'not_marked' as DraftAttendanceStatus,
          inTime: '',
          outTime: '',
          remarks: '',
          overtimeHours: '0',
        };
        let nextIn = cur.inTime;
        let nextOut = cur.outTime;
        if (mode === 'staff' && person) {
          const { start, end } = getStaffShiftTimes(person);
          if (status === 'absent' || status === 'leave') {
            nextIn = '';
            nextOut = '';
          } else if (status === 'half_day') {
            nextIn = cur.inTime || start;
            nextOut = cur.outTime || addHoursToHhMm(nextIn, 4);
          } else {
            nextIn = cur.inTime || start;
            nextOut = cur.outTime || end;
          }
        }
        updated[key] = { ...cur, status, inTime: nextIn, outTime: nextOut };
      }
      return updated;
    });
    notify(`Applied ${formatStatusLabel(status)} to ${targets.length} ${mode === 'students' ? 'student(s)' : 'staff member(s)'}. Click Save Attendance to confirm.`);
  }

  function resetChanges() {
    setDraft(baselineDraft);
    setSelectedIds({});
    notify('Reverted unsaved attendance edits.');
  }

  async function saveAttendance() {
    if (mode === 'students' && !canMarkStudentAttendance) {
      notify(
        'You do not have permission to mark student attendance.',
        'error',
      );
      return;
    }
    const rows = activeRows.filter((r) => (draft[r.id]?.status || 'not_marked') !== 'not_marked');
    if (!rows.length) {
      notify(
        `Mark attendance for at least one ${mode === 'students' ? 'student' : 'staff member'} (or use Mark All Present) before saving.`,
        'error',
      );
      return;
    }

    if (mode === 'staff') {
      for (const person of rows) {
        const entry = draft[person.id];
        if (entry?.status === 'present' && (!entry.inTime || !entry.outTime)) {
          notify(`Check In and Check Out are required for ${person.payload?.name || 'staff member'} when marked Present.`, 'error');
          return;
        }
      }
    }

    setSaving(true);
    try {
      const selectedClass = classes.find((c) => c.id === selectedClassId);
      const classLabel = selectedClass ? `${selectedClass.payload?.name} ${selectedClass.payload?.section || ''}`.trim() : 'All Classes';

      for (const person of rows) {
        const entry = draft[person.id]!;
        if (entry.status === 'not_marked') continue;
        if (mode === 'students') {
          const existing = attendanceDocs.find(
            (a) => a.payload?.studentId === person.id && a.payload?.date === selectedDate,
          );
          const payload = {
            studentId: person.id,
            studentName: person.payload?.name,
            rollNo: person.payload?.rollNo || person.payload?.admissionNo || '',
            classId: person.payload?.classId || selectedClassId || '',
            className: person.payload?.className || classLabel,
            date: selectedDate,
            status: entry.status,
            remarks: entry.remarks,
            markedBy: session.name,
            guardianEmail: person.payload?.guardianEmail || null,
          };
          if (existing) {
            await updateSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'attendance',
              docId: existing.id,
              fullPayload: payload,
              status: entry.status.toUpperCase(),
              userEmail: person.payload?.guardianEmail || null,
              authUser,
              auditAction: 'ATTENDANCE_UPDATED',
              actorName: session.name,
            });
          } else {
            await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'attendance',
              recordType: 'attendance',
              status: entry.status.toUpperCase(),
              userEmail: person.payload?.guardianEmail || null,
              payload,
              authUser,
              auditAction: 'ATTENDANCE_MARKED',
              actorName: session.name,
            });
          }
          if (entry.status === 'absent' && person.payload?.guardianEmail) {
            await createNotification(authUser, {
              schoolId: session.schoolId,
              schoolName: session.schoolName,
              userEmail: person.payload.guardianEmail,
              title: `Attendance Alert: ${person.payload?.name}`,
              body: `${person.payload?.name} was marked ABSENT on ${formatDateIN(selectedDate)} (${classLabel}). ${entry.remarks ? 'Note: ' + entry.remarks : ''}`,
              category: 'ATTENDANCE_ALERT',
              accessEmails: [person.payload.guardianEmail, session.authEmail],
            });
          }
        } else {
          const existing = staffAttendanceDocs.find(
            (a) => a.payload?.staffId === person.id && a.payload?.date === selectedDate,
          );
          const otHrs = Math.max(0, Number(entry.overtimeHours || 0));
          const otHourlyRate = Number(person.payload?.overtimeHourlyRate || 250);
          const payload = {
            staffId: person.id,
            staffName: person.payload?.name,
            departmentName: person.payload?.departmentName || 'General',
            roleKey: person.payload?.roleKey || 'staff',
            date: selectedDate,
            status: entry.status === 'leave' ? 'paid_leave' : entry.status,
            inTime: entry.inTime || '',
            outTime: entry.outTime || '',
            overtimeHours: otHrs,
            remarks: entry.remarks,
            markedBy: session.name,
          };
          if (existing) {
            await updateSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'staff_attendance',
              docId: existing.id,
              fullPayload: { ...existing.payload, ...payload },
              status: payload.status.toUpperCase(),
              userEmail: person.payload?.email || null,
              authUser,
              auditAction: 'STAFF_ATTENDANCE_UPDATED',
              actorName: session.name,
            });
          } else {
            await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'staff_attendance',
              recordType: 'staff_attendance',
              status: payload.status.toUpperCase(),
              userEmail: person.payload?.email || null,
              payload,
              authUser,
              auditAction: 'STAFF_ATTENDANCE_MARKED',
              actorName: session.name,
            });
          }

          if (otHrs > 0) {
            const existingOt = overtimeDocs.find(
              (o) => o.payload?.staffId === person.id && o.payload?.date === selectedDate && o.payload?.source === 'checkin',
            );
            const otPayload = {
              staffId: person.id,
              staffName: person.payload?.name,
              staffEmail: person.payload?.email || null,
              date: selectedDate,
              hours: otHrs,
              hourlyRate: otHourlyRate,
              amount: Math.round(otHrs * otHourlyRate),
              reason: entry.remarks || 'HR Daily Attendance Overtime Log',
              reviewedBy: session.name,
              source: 'checkin',
            };
            if (existingOt) {
              await updateSchoolRecord({
                schoolId: session.schoolId,
                subcollection: 'overtime_entries',
                docId: existingOt.id,
                fullPayload: otPayload,
                status: 'APPROVED',
                authUser,
              });
            } else {
              await createSchoolRecord({
                schoolId: session.schoolId,
                subcollection: 'overtime_entries',
                recordType: 'overtime',
                status: 'APPROVED',
                userEmail: person.payload?.email || null,
                payload: otPayload,
                authUser,
              });
            }
          }
        }
      }
      await loadAll();
      notify(`${mode === 'students' ? 'Student' : 'Staff'} attendance saved for ${formatDateIN(selectedDate)} (${rows.length} record(s)).`);
    } catch (err: any) {
      notify(err?.message || 'Unable to save attendance.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const prevDateIso = useMemo(() => {
    const dt = new Date(`${selectedDate}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return '';
    dt.setUTCDate(dt.getUTCDate() - 1);
    return dt.toISOString().slice(0, 10);
  }, [selectedDate]);

  const stats = useMemo(() => {
    const scope = searchFilteredRows.map((r) => draft[r.id]?.status || 'not_marked');
    const total = scope.length;
    const pct = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);
    const present = scope.filter((s) => s === 'present').length;
    const absent = scope.filter((s) => s === 'absent').length;
    const late = scope.filter((s) => s === 'late').length;
    const halfDay = scope.filter((s) => s === 'half_day').length;
    const leave = scope.filter((s) => s === 'leave').length;
    const notMarked = scope.filter((s) => s === 'not_marked').length;

    let prevPresent = 0;
    let prevAbsent = 0;
    let prevLate = 0;
    let prevHalfDay = 0;
    let prevLeave = 0;
    let hasPrev = false;

    if (prevDateIso) {
      const docs = mode === 'students' ? attendanceDocs : staffAttendanceDocs;
      const idField = mode === 'students' ? 'studentId' : 'staffId';
      const idSet = new Set(searchFilteredRows.map((r) => r.id));
      for (const rec of docs) {
        if (rec.payload?.date !== prevDateIso) continue;
        if (!idSet.has(rec.payload?.[idField])) continue;
        hasPrev = true;
        const st = String(rec.payload?.status || '').toLowerCase();
        if (st === 'present') prevPresent += 1;
        else if (st === 'absent') prevAbsent += 1;
        else if (st === 'late') prevLate += 1;
        else if (st === 'half_day') prevHalfDay += 1;
        else if (st === 'leave' || st === 'paid_leave' || st === 'unpaid_leave') prevLeave += 1;
      }
    }

    return {
      total,
      present,
      absent,
      late,
      halfDay,
      leave,
      notMarked,
      presentPct: pct(present),
      absentPct: pct(absent),
      latePct: pct(late),
      halfDayPct: pct(halfDay),
      leavePct: pct(leave),
      notMarkedPct: pct(notMarked),
      presentDelta: hasPrev ? present - prevPresent : null,
      absentDelta: hasPrev ? absent - prevAbsent : null,
      lateDelta: hasPrev ? late - prevLate : null,
      halfDayDelta: hasPrev ? halfDay - prevHalfDay : null,
      leaveDelta: hasPrev ? leave - prevLeave : null,
    };
  }, [searchFilteredRows, draft, prevDateIso, mode, attendanceDocs, staffAttendanceDocs]);

  function renderDeltaText(delta: number | null, invertGood = false) {
    if (delta === null) return <span className="text-[10px] text-slate-400">No prev day log</span>;
    if (delta === 0) return <span className="text-[10px] text-slate-400 tabular-nums">Same as prev day</span>;
    const good = invertGood ? delta < 0 : delta > 0;
    return (
      <span className={`text-[10px] font-semibold tabular-nums ${good ? 'text-emerald-300' : 'text-amber-300'}`}>
        {delta > 0 ? `+${delta}` : delta} vs prev day
      </span>
    );
  }

  const classLabel =
    mode === 'staff'
      ? staffRoleFilter === 'teachers'
        ? 'Teachers Only'
        : staffRoleFilter === 'non_teaching'
        ? 'Non-Teaching Staff'
        : 'All Teachers & Staff'
      : availableClasses.find((c) => c.id === selectedClassId)?.payload?.name || 'All Students';

  const isViewingSubClass = Boolean(selectedClassId && substituteClassIdSet.has(selectedClassId));
  const isEditable = mode !== 'students' || canMarkStudentAttendance;
  const nounPlural = mode === 'students' ? 'students' : 'employees';
  const nounLabel = mode === 'students' ? 'Students' : 'Employees';

  const statusChips: Array<{
    key: DraftAttendanceStatus;
    label: string;
    count: number;
    activeClass: string;
    idleClass: string;
  }> = [
    {
      key: 'present',
      label: 'Present',
      count: stats.present,
      activeClass: 'bg-emerald-500 text-white border-emerald-400 shadow-sm',
      idleClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 hover:bg-emerald-500/25',
    },
    {
      key: 'absent',
      label: 'Absent',
      count: stats.absent,
      activeClass: 'bg-rose-500 text-white border-rose-400 shadow-sm',
      idleClass: 'bg-rose-500/15 text-rose-300 border-rose-400/35 hover:bg-rose-500/25',
    },
    {
      key: 'half_day',
      label: 'Half Day',
      count: stats.halfDay,
      activeClass: 'bg-amber-500 text-white border-amber-400 shadow-sm',
      idleClass: 'bg-amber-500/15 text-amber-300 border-amber-400/35 hover:bg-amber-500/25',
    },
    {
      key: 'leave',
      label: 'Leave',
      count: stats.leave,
      activeClass: 'bg-sky-500 text-white border-sky-400 shadow-sm',
      idleClass: 'bg-sky-500/15 text-sky-300 border-sky-400/35 hover:bg-sky-500/25',
    },
    {
      key: 'late',
      label: 'Late',
      count: stats.late,
      activeClass: 'bg-amber-500 text-white border-amber-400 shadow-sm',
      idleClass: 'bg-amber-500/15 text-amber-200 border-amber-400/35 hover:bg-amber-500/25',
    },
    {
      key: 'not_marked',
      label: 'Not Marked',
      count: stats.notMarked,
      activeClass: 'bg-slate-600 text-white border-slate-400 shadow-sm',
      idleClass: 'bg-slate-500/15 text-slate-300 border-slate-400/30 hover:bg-slate-500/25',
    },
  ];

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {studentAttendanceOnly ? (
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-sky-500/15 border border-sky-400/35 flex items-center justify-center shrink-0">
                <UserCheck className="w-4 h-4 text-sky-400" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-white leading-tight">Student Daily Attendance</h2>
                <p className="text-[11px] text-slate-400">Mark class-wise student attendance for any date</p>
              </div>
            </div>
          ) : (
            <>
              {!effectiveStaffOnly && (
                <button
                  type="button"
                  onClick={() => setMode('students')}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition whitespace-nowrap ${
                    mode === 'students'
                      ? 'bg-gradient-to-r from-[#0ba7ff] to-[#6d45f5] text-white'
                      : 'border border-[#284f86] bg-[#081530] text-slate-300'
                  }`}
                >
                  Student Attendance
                </button>
              )}
              {(canManageStaffAttendance || effectiveStaffOnly) && (
                <button
                  type="button"
                  onClick={() => setMode('staff')}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition whitespace-nowrap ${
                    mode === 'staff'
                      ? 'bg-gradient-to-r from-[#0ba7ff] to-[#6d45f5] text-white'
                      : 'border border-[#284f86] bg-[#081530] text-slate-300'
                  }`}
                >
                  {effectiveStaffOnly ? 'Teachers & Staff Attendance (HR)' : 'Teachers & Staff Attendance'}
                </button>
              )}
            </>
          )}
          {mode === 'students' && session.roleKey === 'teacher' && (
            <span className="text-[11px] font-semibold text-cyan-300">
              Assigned Class Teacher
            </span>
          )}
          {mode === 'staff' && (
            <div className="inline-flex rounded-xl border border-[#24497d] bg-[#081530] p-0.5 text-xs">
              {(['all', 'teachers', 'non_teaching'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStaffRoleFilter(k)}
                  className={`px-2.5 py-1.5 rounded-lg font-medium transition whitespace-nowrap ${
                    staffRoleFilter === k ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {k === 'all' ? 'All Staff' : k === 'teachers' ? 'Teachers Only' : 'Non-Teaching'}
                </button>
              ))}
            </div>
          )}
          {mode === 'students' && isViewingSubClass && (
            <span className="inline-flex items-center gap-1 text-amber-300 text-[11px] font-semibold">
              <UserCheck className="w-3.5 h-3.5" /> Substitute Cover Assigned
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
          {mode === 'students' && (
            <div className="w-full sm:w-52">
              <SearchableSelect
                value={selectedClassId}
                onChange={setSelectedClassId}
                ariaLabel="Select class"
                placeholder="Select class…"
                emptyOptionLabel={!restrictedClassIds ? 'All Classes' : undefined}
                options={availableClasses.map((c) => ({
                  value: c.id,
                  label: `${c.payload?.name || 'Class'}${c.payload?.section ? ` - ${c.payload.section}` : ''}${substituteClassIdSet.has(c.id) ? ' (Substitute)' : ''}`,
                }))}
              />
            </div>
          )}
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Calendar className="w-4 h-4 text-cyan-400 shrink-0" />
            <IndianDateInput
              value={selectedDate}
              onChange={setSelectedDate}
              className="w-full sm:!w-[175px] font-semibold text-xs"
              ariaLabel="Attendance date"
            />
          </div>
          {isEditable && (
            <button
              type="button"
              disabled={saving || !activeRows.length}
              onClick={saveAttendance}
              className="min-h-[38px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition shadow-sm disabled:opacity-45 whitespace-nowrap cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : 'Save Attendance'}
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              generateAttendanceRegisterPdf({
                schoolName: session.schoolName,
                className: classLabel,
                date: formatDateIN(selectedDate),
                rows: activeRows.map((p) => ({
                  rollNo: p.payload?.rollNo || p.payload?.admissionNo || p.payload?.employeeCode || '—',
                  studentName: p.payload?.name,
                  status: draft[p.id]?.status === 'not_marked' ? 'not marked' : draft[p.id]?.status || 'not marked',
                  remarks: draft[p.id]?.remarks || '',
                })),
              })
            }
            className="erp-btn-secondary whitespace-nowrap"
          >
            <FileText className="w-4 h-4" /> Register PDF
          </button>
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                `attendance-${classLabel}-${selectedDate}`,
                ['ID / Roll', 'Name', 'Date', 'Status', 'Remarks'],
                activeRows.map((p) => [
                  p.payload?.rollNo || p.payload?.admissionNo || p.payload?.employeeCode || p.id,
                  p.payload?.name,
                  formatDateIN(selectedDate),
                  draft[p.id]?.status || 'not_marked',
                  draft[p.id]?.remarks || '',
                ]),
              )
            }
            className="erp-btn-secondary whitespace-nowrap"
          >
            <Download className="w-4 h-4" /> CSV
          </button>
        </div>
      </div>

      {effectiveStaffOnly && (
        <div className="rounded-xl border border-violet-500/35 bg-violet-950/35 px-4 py-2.5 text-xs text-violet-100">
          <b>HR Teachers &amp; Staff Attendance Mode:</b> Mark daily Present, Half-Day, Absent, Late, Leave, Check-In/Out &amp; Overtime hours for teachers &amp; staff.
        </div>
      )}

      {mode === 'students' && !canMarkStudentAttendance && (
        <div className="rounded-xl border border-amber-500/45 bg-amber-950/40 px-4 py-3 text-xs text-amber-100">
          <b>View-Only Student Attendance:</b> Your role currently has view-only access for student attendance. Grant Student Attendance mark/edit permission in Roles &amp; Permissions to mark roll call.
        </div>
      )}

      {mode === 'students' && canMarkStudentAttendance && restrictedClassIds !== undefined && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            availableClasses.length > 0
              ? 'border-cyan-500/35 bg-cyan-950/35 text-cyan-100'
              : 'border-amber-500/40 bg-amber-950/35 text-amber-100'
          }`}
        >
          <span>
            {availableClasses.length > 0 ? (
              <>
                <b>Assigned Class Roster:</b> Showing <b>{classRoster.length}</b> enrolled student(s) in{' '}
                {availableClasses
                  .map((c) => `${c.payload?.name}${c.payload?.section ? ` (${c.payload.section})` : ''}`)
                  .join(', ')}.
              </>
            ) : (
              <>
                <b>No Class Assigned Yet:</b> Ask your School Admin or HR Manager to assign classes when editing your Teacher profile so your class students appear automatically.
              </>
            )}
          </span>
        </div>
      )}

      {/* 7 Real-Time KPI Summary Cards (Unified with Employee Attendance) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2.5">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`erp-glass rounded-xl p-3 text-left transition hover:border-cyan-400/50 cursor-pointer ${
            statusFilter === 'all' ? 'ring-1 ring-cyan-400/60' : ''
          }`}
        >
          <span className="text-[11px] text-slate-400 block truncate">Total {nounLabel}</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.total}</p>
            <span className="text-[10px] font-semibold text-cyan-300 tabular-nums">100%</span>
          </div>
          <span className="text-[10px] text-slate-400 truncate block">{classLabel}</span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'present' ? 'all' : 'present')}
          className={`erp-glass-emerald rounded-xl p-3 text-left transition hover:border-emerald-400/60 cursor-pointer ${
            statusFilter === 'present' ? 'ring-1 ring-emerald-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-emerald-300 block truncate">Present Today</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.present}</p>
            <span className="text-[10px] font-semibold text-emerald-300 tabular-nums">{stats.presentPct}%</span>
          </div>
          {renderDeltaText(stats.presentDelta)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'absent' ? 'all' : 'absent')}
          className={`erp-glass-rose rounded-xl p-3 text-left transition hover:border-rose-400/60 cursor-pointer ${
            statusFilter === 'absent' ? 'ring-1 ring-rose-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-rose-300 block truncate">Absent Today</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.absent}</p>
            <span className="text-[10px] font-semibold text-rose-300 tabular-nums">{stats.absentPct}%</span>
          </div>
          {renderDeltaText(stats.absentDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'late' ? 'all' : 'late')}
          className={`erp-glass-amber rounded-xl p-3 text-left transition hover:border-amber-400/60 cursor-pointer ${
            statusFilter === 'late' ? 'ring-1 ring-amber-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-amber-200 block truncate">Late Arrivals</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.late}</p>
            <span className="text-[10px] font-semibold text-amber-300 tabular-nums">{stats.latePct}%</span>
          </div>
          {renderDeltaText(stats.lateDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'half_day' ? 'all' : 'half_day')}
          className={`erp-glass-amber rounded-xl p-3 text-left transition hover:border-amber-400/60 cursor-pointer ${
            statusFilter === 'half_day' ? 'ring-1 ring-amber-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-amber-300 block truncate">Half Day</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.halfDay}</p>
            <span className="text-[10px] font-semibold text-amber-300 tabular-nums">{stats.halfDayPct}%</span>
          </div>
          {renderDeltaText(stats.halfDayDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'leave' ? 'all' : 'leave')}
          className={`erp-glass-violet rounded-xl p-3 text-left transition hover:border-violet-400/60 cursor-pointer ${
            statusFilter === 'leave' ? 'ring-1 ring-violet-400/70' : ''
          }`}
        >
          <span className="text-[11px] text-violet-300 block truncate">On Leave</span>
          <div className="flex items-baseline justify-between gap-1 mt-0.5">
            <p className="text-xl font-bold text-white tabular-nums">{stats.leave}</p>
            <span className="text-[10px] font-semibold text-violet-300 tabular-nums">{stats.leavePct}%</span>
          </div>
          {renderDeltaText(stats.leaveDelta, true)}
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'not_marked' ? 'all' : 'not_marked')}
          className={`erp-glass-cyan rounded-xl p-3 text-left transition hover:border-cyan-400/60 cursor-pointer ${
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
      </div>

      {/* Search Bar + Quick Attendance Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        {/* Search Input Card */}
        <div className={`erp-glass rounded-2xl p-4 flex flex-col justify-center ${isEditable ? 'lg:col-span-5' : 'lg:col-span-12'}`}>
          <label className="text-xs font-semibold text-slate-300 block mb-1.5">
            {mode === 'students' ? 'Search Student' : 'Search Staff / Teacher'}
          </label>
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                mode === 'students'
                  ? 'Search by student name, roll no, or admission no…'
                  : 'Search by name, employee ID, department, or mobile…'
              }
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
          <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-400 tabular-nums">
            <span>Roster: <b className="text-white">{stats.total}</b></span>
            <span>Present: <b className="text-emerald-300">{stats.present}</b></span>
            <span>Absent: <b className="text-rose-300">{stats.absent}</b></span>
            <span>Half Day: <b className="text-amber-300">{stats.halfDay}</b></span>
            <span>Leave: <b className="text-sky-300">{stats.leave}</b></span>
            <span>Pending: <b className="text-slate-300">{stats.notMarked}</b></span>
          </div>
        </div>

        {/* Quick Attendance Card (Screenshot 2) */}
        {isEditable && (
          <div className="erp-glass rounded-2xl p-4 lg:col-span-7 flex flex-col justify-between gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">Quick Attendance</h3>
                <p className="text-xs text-slate-400">
                  {selectedKeys.length > 0
                    ? `Apply status to ${selectedKeys.length} selected ${nounPlural}`
                    : `Apply status to all filtered ${nounPlural} (${activeRows.length})`}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[#284f86] bg-[#081530] text-xs font-semibold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  className="w-4 h-4 accent-cyan-400"
                />
                <span className="tabular-nums">Select All ({selectedKeys.length}/{activeRows.length})</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={!activeRows.length}
                onClick={() => setPendingBulkConfirm({ status: 'present', onlySelected: selectedKeys.length > 0 })}
                className="min-h-[44px] rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition shadow-sm disabled:opacity-45 whitespace-nowrap cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {selectedKeys.length > 0 ? `Mark Selected Present (${selectedKeys.length})` : 'Mark All Present'}
              </button>
              <button
                type="button"
                disabled={!activeRows.length}
                onClick={() => setPendingBulkConfirm({ status: 'absent', onlySelected: selectedKeys.length > 0 })}
                className="min-h-[44px] rounded-full border-2 border-rose-500/80 text-rose-400 hover:bg-rose-500/10 text-sm font-bold flex items-center justify-center gap-2 transition disabled:opacity-45 whitespace-nowrap cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
                {selectedKeys.length > 0 ? `Mark Selected Absent (${selectedKeys.length})` : 'Mark All Absent'}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-400">
                Bulk action applies only to {nounPlural} visible in the current filter.
              </p>
              {selectedKeys.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyStatusToRows('half_day', true)}
                    className="px-2.5 py-1 rounded-full border border-amber-400/45 bg-amber-500/15 text-amber-200 text-[11px] font-semibold"
                  >
                    Selected Half Day
                  </button>
                  <button
                    type="button"
                    onClick={() => applyStatusToRows('leave', true)}
                    className="px-2.5 py-1 rounded-full border border-sky-400/45 bg-sky-500/15 text-sky-200 text-[11px] font-semibold"
                  >
                    Selected Leave
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Attendance List Card */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-base font-bold text-white">
              {mode === 'students' ? 'Student Attendance List' : 'Teachers & Staff Attendance List'}
            </h3>
            <span className="px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-cyan-200 text-xs font-bold tabular-nums">
              {activeRows.length} {nounLabel}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Date: <span className="font-semibold text-slate-200 tabular-nums">{formatDateIN(selectedDate)}</span> · Click any row to view full profile details
          </p>
        </div>

        {/* Status Filter Chips Row */}
        <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-[#1c396b]">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition whitespace-nowrap cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-cyan-600 text-white border-cyan-500 shadow-sm'
                : 'border-[#274b80] bg-[#081530] text-slate-300 hover:border-cyan-400'
            }`}
          >
            All ({stats.total})
          </button>
          {statusChips.map((chip) => {
            const active = statusFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setStatusFilter(active ? 'all' : chip.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition whitespace-nowrap cursor-pointer tabular-nums ${
                  active ? chip.activeClass : chip.idleClass
                }`}
              >
                {chip.label} ({chip.count})
              </button>
            );
          })}
        </div>

        {activeRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#24497d] p-8 text-center">
            <Users className="w-8 h-8 text-slate-400 mx-auto mb-2" />
            <p className="text-sm font-semibold text-white">No {nounPlural} match your current filter</p>
            <p className="text-xs text-slate-400 mt-1">
              {searchQuery || statusFilter !== 'all'
                ? 'Clear search or switch status filter to view the full roster.'
                : mode === 'students'
                ? 'Enroll students into this class/section first to mark daily attendance.'
                : 'Add staff members first to record staff attendance.'}
            </p>
            {(searchQuery || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('all');
                }}
                className="erp-btn-secondary mt-3 text-xs"
              >
                Show All {nounLabel}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border border-[#1c396b]">
              <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#1c396b] bg-[#081530] text-[11px] uppercase tracking-wider text-slate-400">
                      {isEditable && (
                        <th className="py-3 pl-3 pr-2 w-9" data-no-row-click="true">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={toggleSelectAll}
                            aria-label="Select all visible rows"
                            className="w-4 h-4 accent-cyan-400 cursor-pointer"
                          />
                        </th>
                      )}
                      <th className="py-3 px-3">{mode === 'students' ? 'Student' : 'Employee'}</th>
                      <th className="py-3 px-3">{mode === 'students' ? 'Class' : 'Department'}</th>
                      {mode === 'staff' && <th className="py-3 px-3">Check In / Out &amp; OT</th>}
                      <th className="py-3 px-3">Attendance Status</th>
                      <th className="py-3 px-3">Remarks</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#173059]">
                    {pagedRows.map((person) => {
                      const p = person.payload || {};
                      const cur = draft[person.id] || {
                        status: 'not_marked' as DraftAttendanceStatus,
                        inTime: '',
                        outTime: '',
                        remarks: '',
                        overtimeHours: '0',
                      };
                      const checked = Boolean(selectedIds[person.id]);
                      const quickStatuses: Array<{ value: AttendanceStatus; label: string }> = [
                        { value: 'present', label: 'Present' },
                        { value: 'absent', label: 'Absent' },
                        { value: 'half_day', label: 'Half Day' },
                        { value: 'leave', label: 'Leave' },
                        { value: 'late', label: 'Late' },
                      ];
                      const staffTimeEnabled =
                        mode === 'staff' && (cur.status === 'present' || cur.status === 'half_day' || cur.status === 'late');
                      const atts: AttachmentItem[] = Array.isArray(p.attachments) ? p.attachments : [];
                      const photo = atts.find((a) => a.category === 'Passport Photo' || a.mimeType?.startsWith('image/'));

                      return (
                        <tr
                          key={person.id}
                          onClick={(e) => {
                            const target = e.target as HTMLElement | null;
                            if (target?.closest('[data-no-row-click="true"],button,input,select,a,label')) return;
                            setDetailPerson(person);
                          }}
                          className={`cursor-pointer transition hover:bg-[#102652]/40 ${
                            checked ? 'bg-cyan-500/10' : ''
                          }`}
                        >
                          {isEditable && (
                            <td className="py-2.5 pl-3 pr-2 align-middle" data-no-row-click="true">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedIds((prev) => ({ ...prev, [person.id]: !prev[person.id] }))
                                }
                                aria-label={`Select ${p.name}`}
                                className="w-4 h-4 accent-cyan-400 cursor-pointer"
                              />
                            </td>
                          )}
                          <td className="py-2.5 px-3 align-middle min-w-[210px]">
                            <div className="flex items-center gap-2.5">
                              {photo ? (
                                <img
                                  src={photo.dataUrl}
                                  alt={p.name}
                                  className="w-8 h-8 rounded-full object-cover border border-cyan-400/40 shrink-0"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-full bg-[#102652] border border-[#284e84] flex items-center justify-center text-[10px] font-bold text-cyan-300 shrink-0">
                                  {String(p.name || 'U').slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-white truncate">{p.name || 'Unnamed'}</span>
                                  {mode === 'students' && p.rollNo && (
                                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-semibold text-cyan-200 tabular-nums">
                                      Roll #{p.rollNo}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                  {mode === 'students'
                                    ? `Guardian: ${p.guardianName || '—'}${p.guardianPhone ? ` · ${p.guardianPhone}` : ''}`
                                    : `${p.departmentName || 'General'} · ${p.designation || p.roleKey || 'Staff'}`}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 align-middle whitespace-nowrap">
                            <span className="font-semibold text-slate-200">
                              {mode === 'students' ? p.className || classLabel : p.departmentName || 'General'}
                            </span>
                          </td>
                          {mode === 'staff' && (
                            <td className="py-2.5 px-3 align-middle" data-no-row-click="true">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="time"
                                  disabled={!staffTimeEnabled || !isEditable}
                                  value={staffTimeEnabled ? cur.inTime : ''}
                                  onChange={(e) =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      [person.id]: { ...cur, inTime: e.target.value },
                                    }))
                                  }
                                  aria-label={`Check In for ${p.name}`}
                                  className="erp-input !h-8 !w-[104px] text-[11px] tabular-nums disabled:opacity-40"
                                />
                                <input
                                  type="time"
                                  disabled={!staffTimeEnabled || !isEditable}
                                  value={staffTimeEnabled ? cur.outTime : ''}
                                  onChange={(e) =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      [person.id]: { ...cur, outTime: e.target.value },
                                    }))
                                  }
                                  aria-label={`Check Out for ${p.name}`}
                                  className="erp-input !h-8 !w-[104px] text-[11px] tabular-nums disabled:opacity-40"
                                />
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  max="12"
                                  disabled={!isEditable}
                                  value={cur.overtimeHours ?? '0'}
                                  onChange={(e) =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      [person.id]: { ...cur, overtimeHours: e.target.value },
                                    }))
                                  }
                                  title="Overtime hours"
                                  aria-label={`Overtime hours for ${p.name}`}
                                  className="erp-input !h-8 !w-14 text-[11px] text-right tabular-nums"
                                />
                              </div>
                            </td>
                          )}
                          <td className="py-2.5 px-3 align-middle min-w-[340px]" data-no-row-click="true">
                            <div className="inline-flex flex-nowrap items-center gap-1 whitespace-nowrap">
                              {quickStatuses.map((st) => {
                                const active = cur.status === st.value;
                                return (
                                  <button
                                    key={st.value}
                                    type="button"
                                    disabled={!isEditable}
                                    onClick={() => updatePersonStatus(person, st.value)}
                                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer ${
                                      active
                                        ? st.value === 'present'
                                          ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                                          : st.value === 'absent'
                                          ? 'bg-rose-600 text-white border-rose-500 shadow-sm'
                                          : st.value === 'half_day' || st.value === 'late'
                                          ? 'bg-amber-600 text-white border-amber-500 shadow-sm'
                                          : 'bg-sky-600 text-white border-sky-500 shadow-sm'
                                        : 'border-[#274b80] bg-[#081530] text-slate-300 hover:border-cyan-400'
                                    }`}
                                  >
                                    {st.label}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 align-middle min-w-[150px]" data-no-row-click="true">
                            <input
                              type="text"
                              disabled={!isEditable}
                              value={cur.remarks}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  [person.id]: { ...cur, remarks: e.target.value },
                                }))
                              }
                              placeholder="Add remark…"
                              className="erp-input !h-8 text-xs disabled:opacity-50"
                            />
                          </td>
                          <td className="py-2.5 px-3 align-middle text-right" data-no-row-click="true">
                            <KebabActionMenu
                              label={`Actions for ${p.name || 'person'}`}
                              items={[
                                {
                                  label: 'View Details',
                                  onClick: () => setDetailPerson(person),
                                },
                                ...(isEditable && cur.status !== 'not_marked'
                                  ? [
                                      {
                                        label: 'Clear to Not Marked',
                                        onClick: () =>
                                          setDraft((prev) => ({
                                            ...prev,
                                            [person.id]: { ...cur, status: 'not_marked', inTime: '', outTime: '' },
                                          })),
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

            {/* Pagination Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400 pt-2 border-t border-[#1c396b]">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Showing {pagedRows.length} of {activeRows.length} {nounPlural}
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value) || 15)}
                    className="erp-input !h-7 !w-auto text-xs"
                    aria-label="Rows per page"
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
          </>
        )}
      </div>

      {/* Bottom Attendance Actions Card */}
      {isEditable && activeRows.length > 0 && (
        <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">Attendance Actions</h3>
              <p className="text-xs text-slate-400">
                Date: <span className="tabular-nums font-medium text-slate-300">{formatDateIN(selectedDate)}</span> ·{' '}
                <span className="tabular-nums">{stats.present + stats.absent + stats.halfDay + stats.leave + stats.late}</span> marked,{' '}
                <span className="tabular-nums">{stats.notMarked}</span> pending
              </p>
            </div>
            <StatusBadge status={hasUnsavedChanges ? 'DRAFT' : isSavedForDate ? 'SAVED' : 'DRAFT'} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={saving || !activeRows.length}
              onClick={saveAttendance}
              className="w-full min-h-[46px] rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition shadow-sm disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving Attendance…' : 'Save Attendance'}
            </button>
            <button
              type="button"
              disabled={!hasUnsavedChanges || saving}
              onClick={resetChanges}
              className="w-full min-h-[46px] rounded-full border border-[#2a4f86] bg-[#0c1d42] hover:border-cyan-400/60 text-slate-200 text-sm font-semibold flex items-center justify-center gap-2 transition disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reset Changes
            </button>
          </div>
        </div>
      )}

      {/* Person Full Profile & Attendance Details Modal */}
      <Modal
        open={Boolean(detailPerson)}
        title={detailPerson?.payload?.name || 'Profile Details'}
        subtitle={
          detailPerson
            ? mode === 'students'
              ? `${detailPerson.payload?.className || classLabel}${detailPerson.payload?.rollNo ? ` · Roll #${detailPerson.payload.rollNo}` : ''}`
              : `${detailPerson.payload?.departmentName || 'General'} · ${detailPerson.payload?.designation || detailPerson.payload?.roleKey || 'Staff'}`
            : ''
        }
        onClose={() => setDetailPerson(null)}
        maxWidth="max-w-lg"
      >
        {detailPerson && (() => {
          const dp = detailPerson.payload || {};
          const cur = draft[detailPerson.id];
          return (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-cyan-300">
                    {mode === 'students' ? 'Student Information' : 'Employee Information'}
                  </span>
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${statusPillClasses(cur?.status || 'not_marked')}`}>
                    {formatStatusLabel(cur?.status || 'not_marked')}
                  </span>
                </div>
                {mode === 'students' ? (
                  <>
                    <p><b className="text-slate-400">Admission ID:</b> <span className="font-mono">{dp.admissionNo || 'Auto-assigned'}</span></p>
                    <p><b className="text-slate-400">Roll Number:</b> {dp.rollNo || '—'}</p>
                    <p><b className="text-slate-400">Class:</b> {dp.className || classLabel}</p>
                    <p><b className="text-slate-400">Date of Birth:</b> {formatDateIN(dp.dob)}</p>
                    <p><b className="text-slate-400">Father / Guardian:</b> {dp.guardianName || '—'}</p>
                    <p><b className="text-slate-400">Guardian Phone:</b> {dp.guardianPhone || dp.phone || '—'}</p>
                    <p><b className="text-slate-400">Guardian Email:</b> {dp.guardianEmail || '—'}</p>
                  </>
                ) : (
                  <>
                    <p><b className="text-slate-400">Employee ID:</b> <span className="font-mono">{dp.employeeCode || 'Auto-assigned'}</span></p>
                    <p><b className="text-slate-400">Department:</b> {dp.departmentName || 'General'}</p>
                    <p><b className="text-slate-400">Designation:</b> {dp.designation || dp.roleKey || 'Staff'}</p>
                    <p><b className="text-slate-400">Mobile:</b> {dp.phone || dp.mobile || '—'}</p>
                    <p><b className="text-slate-400">Email:</b> {dp.email || '—'}</p>
                    <p><b className="text-slate-400">Attendance Date:</b> {formatDateIN(selectedDate)}</p>
                    {(cur?.inTime || cur?.outTime) && (
                      <p><b className="text-slate-400">Timing:</b> {formatTime12h(cur.inTime)} – {formatTime12h(cur.outTime)}</p>
                    )}
                  </>
                )}
                {cur?.remarks && <p><b className="text-slate-400">Remarks:</b> {cur.remarks}</p>}
              </div>
              <div className="flex justify-end">
                <button type="button" onClick={() => setDetailPerson(null)} className="erp-btn-secondary text-xs">
                  Close
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Bulk Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(pendingBulkConfirm)}
        title={
          pendingBulkConfirm
            ? `${pendingBulkConfirm.onlySelected ? 'Mark Selected' : 'Mark All'} ${formatStatusLabel(pendingBulkConfirm.status)}?`
            : 'Confirm Quick Attendance'
        }
        message={
          pendingBulkConfirm
            ? `This applies "${formatStatusLabel(pendingBulkConfirm.status)}" to ${
                pendingBulkConfirm.onlySelected ? selectedKeys.length : activeRows.length
              } visible ${nounPlural} on ${formatDateIN(selectedDate)}. You can review before clicking Save Attendance.`
            : ''
        }
        confirmLabel={
          pendingBulkConfirm
            ? `${pendingBulkConfirm.onlySelected ? 'Apply to Selected' : `Mark All ${formatStatusLabel(pendingBulkConfirm.status)}`}`
            : 'Confirm'
        }
        danger={pendingBulkConfirm?.status === 'absent'}
        onConfirm={() => {
          if (pendingBulkConfirm) {
            applyStatusToRows(pendingBulkConfirm.status, pendingBulkConfirm.onlySelected);
          }
          setPendingBulkConfirm(null);
        }}
        onCancel={() => setPendingBulkConfirm(null)}
      />
    </div>
  );
}

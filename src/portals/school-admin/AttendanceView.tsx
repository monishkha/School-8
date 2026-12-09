import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  LogIn,
  LogOut,
  RotateCcw,
  Save,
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
import { downloadCsv, generateAttendanceRegisterPdf } from '../../lib/exports';
import {
  DEFAULT_ATTENDANCE_POLICY,
  isAttendanceMetaRecord,
} from '../../lib/attendanceEngine';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import { hasModulePermission, isHrRoleSession, PortalSession, SchoolEntityDoc } from '../../lib/types';
import { ConfirmDialog, SearchableSelect, StatusBadge } from '../../components/UiPrimitives';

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
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  restrictedClassIds?: string[];
  staffAttendanceOnly?: boolean;
}) {
  const isSchoolAdmin = session.roleKey === 'school_admin' || session.permissions.includes('*');
  const isHrRole = isHrRoleSession(session);
  const isTeacherActor =
    !isSchoolAdmin &&
    !isHrRole &&
    (session.roleKey === 'teacher' || String(session.roleName || '').toLowerCase().includes('teacher'));
  const effectiveStaffOnly = staffAttendanceOnly || isHrRole;
  const canMarkStudentAttendance = isTeacherActor && !effectiveStaffOnly;
  const canManageStaffAttendance =
    isSchoolAdmin ||
    isHrRole ||
    session.roleKey === 'principal' ||
    hasModulePermission(session, 'leave_hr', 'approve');

  const [mode, setMode] = useState<'students' | 'staff'>(effectiveStaffOnly ? 'staff' : 'students');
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
  const [pendingBulkConfirm, setPendingBulkConfirm] = useState<{
    status: AttendanceStatus;
    onlySelected: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (effectiveStaffOnly) {
      setMode('staff');
    } else if (!canManageStaffAttendance) {
      setMode('students');
    }
  }, [effectiveStaffOnly, canManageStaffAttendance]);

  const { isSubcollectionEnabled, enabledModules } = useSchoolModules();

  async function loadAll() {
    try {
      const [cls, st, sf, subs, att, sAtt, ot] = await Promise.all([
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('staff') ? listSchoolSubcollection(session.schoolId, 'staff', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('substitutions') ? listSchoolSubcollection(session.schoolId, 'substitutions', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('attendance') ? listSchoolSubcollection(session.schoolId, 'attendance', authUser).catch(() => []) : Promise.resolve([]),
        canManageStaffAttendance && isSubcollectionEnabled('staff_attendance')
          ? listSchoolSubcollection(session.schoolId, 'staff_attendance', authUser).catch(() => [])
          : Promise.resolve([]),
        canManageStaffAttendance && isSubcollectionEnabled('overtime_entries')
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
        'Student attendance can only be marked by the Assigned Class Teacher (or active substitute cover).',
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
              body: `${person.payload?.name} was marked ABSENT on ${selectedDate} (${classLabel}). ${entry.remarks ? 'Note: ' + entry.remarks : ''}`,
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
      notify(`${mode === 'students' ? 'Student' : 'Staff'} attendance saved for ${selectedDate} (${rows.length} record(s)).`);
    } catch (err: any) {
      notify(err?.message || 'Unable to save attendance.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const stats = useMemo(() => {
    const scope = searchFilteredRows.map((r) => draft[r.id]?.status || 'not_marked');
    return {
      total: scope.length,
      present: scope.filter((s) => s === 'present').length,
      absent: scope.filter((s) => s === 'absent').length,
      late: scope.filter((s) => s === 'late').length,
      halfDay: scope.filter((s) => s === 'half_day').length,
      leave: scope.filter((s) => s === 'leave').length,
      notMarked: scope.filter((s) => s === 'not_marked').length,
    };
  }, [searchFilteredRows, draft]);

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
          {mode === 'students' && session.roleKey === 'teacher' && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-cyan-200 text-[11px] font-semibold">
              Assigned Class Teacher Only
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
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-200 text-[11px] font-semibold">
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
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="erp-input w-full sm:!w-auto font-semibold text-xs"
              aria-label="Attendance date"
            />
          </div>
          <button
            type="button"
            onClick={() =>
              generateAttendanceRegisterPdf({
                schoolName: session.schoolName,
                className: classLabel,
                date: selectedDate,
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
                  selectedDate,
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
          <b>HR Teachers &amp; Staff Attendance Mode:</b> Mark daily Present, Half-Day, Absent, Late, Leave, Check-In/Out &amp; Overtime hours for teachers &amp; staff. Student attendance is restricted to each class&apos;s assigned Teacher.
        </div>
      )}

      {mode === 'students' && !canMarkStudentAttendance && (
        <div className="rounded-xl border border-amber-500/45 bg-amber-950/40 px-4 py-3 text-xs text-amber-100">
          <b>View-Only Student Attendance Monitor:</b> Student roll-call can only be marked or modified by each class&apos;s assigned Class Teacher (or active substitute cover for that date). School Admins, HR Managers, and non-teaching staff cannot mark student attendance.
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

      {/* Attendance List Card (Screenshot 1) */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-white">
            {mode === 'students' ? 'Student Attendance List' : 'Teachers & Staff Attendance List'}
          </h3>
          <span className="px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-cyan-200 text-xs font-bold tabular-nums">
            {activeRows.length} {nounLabel}
          </span>
        </div>

        {/* Status Filter Chips Row */}
        <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-[#1c396b]">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition whitespace-nowrap cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-cyan-500 text-slate-950 border-cyan-300 shadow-sm'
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
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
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
                const identifier =
                  mode === 'students'
                    ? p.rollNo || p.admissionNo || 'ROLL'
                    : p.employeeCode || 'STAFF';
                const subtitle =
                  mode === 'students'
                    ? `${p.className || classLabel}${p.guardianName ? ` · Guardian: ${p.guardianName}` : ''}`
                    : `${p.departmentName || 'General'} · ${p.designation || p.roleKey || 'Staff'}`;

                const quickStatuses: Array<{ value: AttendanceStatus; label: string }> = [
                  { value: 'present', label: 'Present' },
                  { value: 'absent', label: 'Absent' },
                  { value: 'half_day', label: 'Half Day' },
                  { value: 'leave', label: 'Leave' },
                  { value: 'late', label: 'Late' },
                ];

                const staffTimeEnabled = mode === 'staff' && (cur.status === 'present' || cur.status === 'half_day' || cur.status === 'late');

                return (
                  <div
                    key={person.id}
                    className={`rounded-2xl border p-4 space-y-3 transition ${
                      checked
                        ? 'border-cyan-400/75 bg-cyan-500/10'
                        : 'border-[#1f3e70] bg-[#081530]/90'
                    }`}
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {isEditable && (
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => setSelectedIds((prev) => ({ ...prev, [person.id]: !prev[person.id] }))}
                            aria-label={`Select ${p.name}`}
                            className="w-4 h-4 mt-1 accent-cyan-400 shrink-0 cursor-pointer"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-white truncate">
                            {identifier} – {p.name || 'Unnamed'}
                          </p>
                          <p className="text-xs text-slate-400 truncate mt-0.5">{subtitle}</p>
                        </div>
                      </div>
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0 whitespace-nowrap ${statusPillClasses(cur.status)}`}>
                        {formatStatusLabel(cur.status)}
                      </span>
                    </div>

                    {/* Check In & Check Out pills for Staff / Teachers */}
                    {mode === 'staff' && (
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                            <span>Check In</span>
                            <span className="tabular-nums font-medium text-cyan-300">
                              {staffTimeEnabled ? formatTime12h(cur.inTime) : '--:--'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 rounded-full border border-[#284f86] bg-[#0a1a3a] px-3 h-10">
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
                              className="bg-transparent text-xs text-white w-full focus:outline-none disabled:opacity-40"
                            />
                            {isEditable && (
                              <button
                                type="button"
                                onClick={() => {
                                  const now = getCurrentHhMm();
                                  setDraft((prev) => ({
                                    ...prev,
                                    [person.id]: {
                                      ...cur,
                                      status: cur.status === 'absent' || cur.status === 'leave' || cur.status === 'not_marked' ? 'present' : cur.status,
                                      inTime: now,
                                    },
                                  }));
                                }}
                                title="Set Check In to now"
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
                            <span className="tabular-nums font-medium text-emerald-300">
                              {staffTimeEnabled ? formatTime12h(cur.outTime) : '--:--'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 rounded-full border border-[#284f86] bg-[#0a1a3a] px-3 h-10">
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
                              className="bg-transparent text-xs text-white w-full focus:outline-none disabled:opacity-40"
                            />
                            {isEditable && (
                              <button
                                type="button"
                                onClick={() => {
                                  const now = getCurrentHhMm();
                                  setDraft((prev) => ({
                                    ...prev,
                                    [person.id]: {
                                      ...cur,
                                      status: cur.status === 'absent' || cur.status === 'leave' || cur.status === 'not_marked' ? 'present' : cur.status,
                                      outTime: now,
                                    },
                                  }));
                                }}
                                title="Set Check Out to now"
                                className="text-emerald-300 shrink-0"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Single-Tap Horizontal Status Bar (Screenshot 1) */}
                    <div className="grid grid-cols-5 gap-1 pt-0.5">
                      {quickStatuses.map((st) => {
                        const active = cur.status === st.value;
                        return (
                          <button
                            key={st.value}
                            type="button"
                            disabled={!isEditable}
                            onClick={() => updatePersonStatus(person, st.value)}
                            className={`min-h-[38px] px-1.5 py-1.5 rounded-full text-xs font-semibold transition whitespace-nowrap disabled:opacity-50 cursor-pointer ${
                              active
                                ? st.value === 'present'
                                  ? 'bg-emerald-500/25 text-emerald-100 border border-emerald-400/60 shadow-sm'
                                  : st.value === 'absent'
                                  ? 'bg-rose-500/25 text-rose-100 border border-rose-400/60 shadow-sm'
                                  : st.value === 'half_day' || st.value === 'late'
                                  ? 'bg-amber-500/25 text-amber-100 border border-amber-400/60 shadow-sm'
                                  : 'bg-sky-500/25 text-sky-100 border border-sky-400/60 shadow-sm'
                                : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
                            }`}
                          >
                            {st.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Remarks & Optional OT */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#173059]">
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={cur.remarks}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, [person.id]: { ...cur, remarks: e.target.value } }))
                        }
                        placeholder="Add remark or note…"
                        className="erp-input !h-8 flex-1 min-w-[140px] text-xs disabled:opacity-50"
                      />
                      {mode === 'staff' && (
                        <div className="flex items-center gap-1 rounded-lg border border-[#274b80] bg-[#0b1b3c] px-2 h-8">
                          <span className="text-[10px] text-cyan-300 font-semibold whitespace-nowrap">OT Hrs</span>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            max="12"
                            value={cur.overtimeHours ?? '0'}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                [person.id]: { ...cur, overtimeHours: e.target.value },
                              }))
                            }
                            aria-label={`Overtime hours for ${p.name}`}
                            className="w-12 bg-transparent text-xs text-white text-right focus:outline-none tabular-nums"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Bar (Screenshot 1) */}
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

      {/* Bottom Attendance Actions Card (Screenshot 1) */}
      {isEditable && activeRows.length > 0 && (
        <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">Attendance Actions</h3>
              <p className="text-xs text-slate-400">
                Date: <span className="tabular-nums font-medium text-slate-300">{selectedDate}</span> ·{' '}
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
              } visible ${nounPlural} on ${selectedDate}. You can review before clicking Save Attendance.`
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

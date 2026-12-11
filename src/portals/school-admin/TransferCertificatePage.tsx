import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Download,
  FileText,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Stamp,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  issueStudentTransferCertificate,
  listSchoolSubcollection,
  tsToIso,
} from '../../lib/erpDb';
import { generateTransferCertificatePdf } from '../../lib/exports';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import { PortalSession, SchoolEntityDoc, SchoolRecord } from '../../lib/types';
import { usePlatformTheme } from '../../lib/useTheme';
import {
  ClearFiltersButton,
  DataTable,
  FilterSelect,
  formatMoney,
  IndianDateInput,
  Modal,
  SearchableSelect,
  StatusBadge,
} from '../../components/UiPrimitives';
import { formatDateIN } from '../../lib/dateFormat';

const REASON_PRESETS = [
  'Family Relocation / Parent Transfer',
  'Completed Final Class / Graduating',
  'Higher Studies in Another Institution',
  'Personal / Health Reasons',
  'Distance / Commute Relocation',
  'Custom Reason',
];

function extractRecordYear(dateStr?: unknown, fallbackTs?: unknown): number | null {
  const s = String(dateStr || '').trim();
  const match = s.match(/^(\d{4})/);
  if (match) return Number(match[1]);
  if (fallbackTs) {
    const iso = tsToIso(fallbackTs);
    if (iso && iso.length >= 4) {
      const y = Number(iso.slice(0, 4));
      if (Number.isFinite(y)) return y;
    }
  }
  return null;
}

function resolveSchoolAddress(school?: SchoolRecord): string {
  if (!school) return '';
  return [school.address, school.city, school.state, school.postalCode].filter(Boolean).join(', ');
}

export function TransferCertificatePage({
  session,
  authUser,
  school,
  notify,
  restrictedClassIds,
  preselectedStudent,
  onClearPreselectedStudent,
  onBackToStudents,
}: {
  session: PortalSession;
  authUser: User;
  school?: SchoolRecord;
  notify: (msg: string, type?: 'success' | 'error') => void;
  restrictedClassIds?: string[];
  preselectedStudent?: SchoolEntityDoc<any> | null;
  onClearPreselectedStudent?: () => void;
  onBackToStudents?: () => void;
}) {
  const { theme } = usePlatformTheme();
  const { isModuleEnabled, isSubcollectionEnabled, hasAccess, enabledModules } = useSchoolModules();
  const canIssue = hasAccess('students', 'edit') || hasAccess('students', 'create');

  const [activeTab, setActiveTab] = useState<'issue' | 'registry'>('issue');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [admissions, setAdmissions] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fees, setFees] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [tcRecords, setTcRecords] = useState<Array<SchoolEntityDoc<any>>>([]);

  // Issue TC workspace filters & form
  const [classFilter, setClassFilter] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [tcForm, setTcForm] = useState({
    tcNumber: '',
    issueDate: new Date().toISOString().slice(0, 10),
    dateOfLeaving: new Date().toISOString().slice(0, 10),
    reasonPreset: REASON_PRESETS[0],
    customReason: '',
    conduct: 'Very Good',
    motherName: '',
    dob: '',
    academicSession: '2026–27',
    remarks: 'Promoted / Eligible for admission to next class',
  });

  // Registry filters & modal preview
  const currentCalendarYear = new Date().getFullYear();
  const lastCalendarYear = currentCalendarYear - 1;
  const [yearFilter, setYearFilter] = useState<'ALL' | 'THIS_YEAR' | 'LAST_YEAR'>('ALL');
  const [registryClassFilter, setRegistryClassFilter] = useState('');
  const [previewRecord, setPreviewRecord] = useState<Record<string, any> | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [stu, cls, adm, fe, tcs] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []),
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('admissions') ? listSchoolSubcollection(session.schoolId, 'admissions', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('fees') ? listSchoolSubcollection(session.schoolId, 'fees', authUser).catch(() => []) : Promise.resolve([]),
        listSchoolSubcollection(session.schoolId, 'tc_records', authUser).catch(() => []),
      ]);
      setStudents(stu);
      setClasses(cls);
      setAdmissions(adm);
      setFees(fe);
      setTcRecords(tcs);
    } catch (err: any) {
      notify(err?.message || 'Unable to load Transfer Certificate records.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [session.schoolId, enabledModules.join(',')]);

  const scopedStudents = useMemo(() => {
    if (!restrictedClassIds?.length) return students;
    return students.filter((s) => !s.payload?.classId || restrictedClassIds.includes(s.payload.classId));
  }, [students, restrictedClassIds]);

  const activeStudents = useMemo(
    () =>
      scopedStudents.filter((s) => {
        if ((s.status || 'ACTIVE') !== 'ACTIVE') return false;
        if (classFilter && String(s.payload?.className || '').trim() !== classFilter) return false;
        return true;
      }),
    [scopedStudents, classFilter],
  );

  // Sync preselected student when coming from Students Directory
  useEffect(() => {
    if (!preselectedStudent) return;
    setActiveTab('issue');
    setClassFilter('');
    setSelectedStudentId(preselectedStudent.id);
    onClearPreselectedStudent?.();
  }, [preselectedStudent?.id]);

  // Auto-populate form fields when a student is selected
  const selectedStudent = useMemo(
    () => scopedStudents.find((s) => s.id === selectedStudentId) || null,
    [scopedStudents, selectedStudentId],
  );

  useEffect(() => {
    if (!selectedStudent) return;
    const p = selectedStudent.payload || {};
    const autoNum = `TC-${currentCalendarYear}-${String(tcRecords.length + 101).padStart(4, '0')}`;
    setTcForm((prev) => ({
      ...prev,
      tcNumber: autoNum,
      motherName: p.motherName || '',
      dob: p.dob || '',
      academicSession: p.academicSession || prev.academicSession || '2026–27',
    }));
  }, [selectedStudent?.id]);

  const activeClassOptions = useMemo(() => {
    const names = new Set<string>();
    classes.forEach((c) => {
      const n = `${c.payload?.name || ''}${c.payload?.section ? ` ${c.payload.section}` : ''}`.trim();
      if (n) names.add(n);
    });
    scopedStudents
      .filter((s) => (s.status || 'ACTIVE') === 'ACTIVE')
      .forEach((s) => {
        const n = String(s.payload?.className || '').trim();
        if (n) names.add(n);
      });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [classes, scopedStudents]);

  const registryClassOptions = useMemo(
    () =>
      Array.from(new Set(tcRecords.map((t) => String(t.payload?.lastClassName || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [tcRecords],
  );

  const selectedStudentDues = useMemo(() => {
    if (!selectedStudent) return 0;
    return fees
      .filter((f) => f.payload?.studentId === selectedStudent.id && f.status !== 'PAID')
      .reduce((sum, f) => sum + Math.max(0, Number(f.payload?.amount || 0) - Number(f.payload?.paidAmount || 0)), 0);
  }, [fees, selectedStudent]);

  // Year-over-Year Analytics (This Year vs Last Year)
  const yearMetrics = useMemo(() => {
    const tcsThisYear = tcRecords.filter((t) => extractRecordYear(t.payload?.issueDate, t.createdAt) === currentCalendarYear);
    const tcsLastYear = tcRecords.filter((t) => extractRecordYear(t.payload?.issueDate, t.createdAt) === lastCalendarYear);

    const transferredStudents = scopedStudents.filter((s) => s.status === 'TRANSFERRED');
    const admThisYear = admissions.filter(
      (a) => extractRecordYear(a.payload?.applicationDate || a.payload?.admissionDate, a.createdAt) === currentCalendarYear,
    );
    const admLastYear = admissions.filter(
      (a) => extractRecordYear(a.payload?.applicationDate || a.payload?.admissionDate, a.createdAt) === lastCalendarYear,
    );

    const activeTotal = scopedStudents.filter((s) => (s.status || 'ACTIVE') === 'ACTIVE').length;
    const totalPendingAtExit = tcRecords.reduce((sum, t) => sum + Number(t.payload?.pendingDues || 0), 0);

    return {
      tcsThisYearCount: tcsThisYear.length,
      tcsLastYearCount: tcsLastYear.length,
      totalTcCount: tcRecords.length,
      transferredCount: transferredStudents.length,
      admThisYearCount: admThisYear.length,
      admLastYearCount: admLastYear.length,
      activeTotal,
      totalPendingAtExit,
    };
  }, [tcRecords, scopedStudents, admissions, currentCalendarYear, lastCalendarYear]);

  const filteredRegistry = useMemo(() => {
    return tcRecords.filter((t) => {
      const yr = extractRecordYear(t.payload?.issueDate, t.createdAt);
      if (yearFilter === 'THIS_YEAR' && yr !== currentCalendarYear) return false;
      if (yearFilter === 'LAST_YEAR' && yr !== lastCalendarYear) return false;
      if (registryClassFilter && String(t.payload?.lastClassName || '').trim() !== registryClassFilter) return false;
      return true;
    });
  }, [tcRecords, yearFilter, registryClassFilter, currentCalendarYear, lastCalendarYear]);

  const effectiveReason =
    tcForm.reasonPreset === 'Custom Reason' ? tcForm.customReason.trim() : tcForm.reasonPreset;

  const liveCertificateData = useMemo(() => {
    if (!selectedStudent) return null;
    const p = selectedStudent.payload || {};
    return {
      schoolName: school?.name || session.schoolName,
      schoolCode: session.schoolCode,
      schoolAddress: resolveSchoolAddress(school),
      principalName: school?.principalName || '',
      tcNumber: tcForm.tcNumber.trim() || `TC-${currentCalendarYear}-DRAFT`,
      issueDate: tcForm.issueDate,
      dateOfLeaving: tcForm.dateOfLeaving || tcForm.issueDate,
      studentName: p.name || 'Student',
      admissionNo: p.admissionNo || '—',
      guardianName: p.guardianName || '—',
      motherName: tcForm.motherName || p.motherName || '—',
      dob: tcForm.dob || p.dob || '—',
      lastClassName: p.className || '—',
      academicSession: tcForm.academicSession || p.academicSession || '2026–27',
      reason: effectiveReason || 'Family Relocation / Parent Transfer',
      conduct: tcForm.conduct || 'Very Good',
      pendingDues: selectedStudentDues,
      remarks: tcForm.remarks.trim(),
      issuedBy: session.name,
    };
  }, [selectedStudent, tcForm, effectiveReason, selectedStudentDues, school, session, currentCalendarYear]);

  async function handleIssueTc(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudent) {
      notify('Select an active student first.', 'error');
      return;
    }
    if (!effectiveReason) {
      notify('Enter a valid reason for leaving.', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await issueStudentTransferCertificate(authUser, session.schoolId, selectedStudent.id, {
        tcNumber: tcForm.tcNumber.trim() || undefined,
        issueDate: tcForm.issueDate,
        dateOfLeaving: tcForm.dateOfLeaving || tcForm.issueDate,
        reason: effectiveReason,
        conduct: tcForm.conduct.trim() || 'Good',
        remarks: tcForm.remarks.trim(),
        motherName: tcForm.motherName.trim(),
        dob: tcForm.dob.trim(),
        academicSession: tcForm.academicSession.trim(),
      });
      const issuedPayload = {
        ...liveCertificateData,
        tcNumber: res.tcNumber,
        pendingDues: res.pendingDues,
      };
      setPreviewRecord(issuedPayload);
      setSelectedStudentId('');
      await loadAll();
      setActiveTab('registry');
      notify(
        `Transfer Certificate ${res.tcNumber} issued! Vacated ${res.vacatedHostelCount} hostel room(s) & cancelled ${res.cancelledTransportCount} transport pass(es).`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to issue Transfer Certificate.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function handlePrintCertificate(certData: Record<string, any>) {
    const win = window.open('', '_blank', 'width=900,height=780');
    if (!win) {
      generateTransferCertificatePdf({
        schoolName: certData.schoolName || session.schoolName,
        schoolCode: certData.schoolCode || session.schoolCode,
        schoolAddress: certData.schoolAddress || resolveSchoolAddress(school),
        principalName: certData.principalName || school?.principalName,
        tcNumber: certData.tcNumber,
        issueDate: certData.issueDate,
        dateOfLeaving: certData.dateOfLeaving,
        studentName: certData.studentName,
        admissionNo: certData.admissionNo,
        guardianName: certData.guardianName,
        motherName: certData.motherName,
        dob: certData.dob,
        lastClassName: certData.lastClassName,
        academicSession: certData.academicSession,
        reason: certData.reason,
        conduct: certData.conduct,
        pendingDues: certData.pendingDues,
        remarks: certData.remarks,
        issuedBy: certData.issuedBy,
      });
      return;
    }
    const duesText =
      Number(certData.pendingDues || 0) > 0
        ? `Pending Dues: INR ${Number(certData.pendingDues).toLocaleString('en-IN')}`
        : 'All School, Hostel & Transport Dues Cleared';
    const esc = (v: unknown) =>
      String(v ?? '—').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));

    win.document.write(`<!doctype html>
<html>
<head>
  <title>Transfer Certificate — ${esc(certData.tcNumber)}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; padding: 28px; color: #0f172a; background: #fff; }
    .sheet { max-width: 780px; margin: 0 auto; border: 3px solid #1e3a8a; padding: 24px 28px; position: relative; }
    .header { text-align: center; border-bottom: 2px solid #1e3a8a; padding-bottom: 12px; margin-bottom: 16px; }
    .header h1 { margin: 0; font-size: 22px; color: #0f172a; text-transform: uppercase; letter-spacing: 0.5px; }
    .header p { margin: 4px 0 0; font-size: 12px; color: #475569; }
    .badge { display: inline-block; margin-top: 10px; padding: 5px 16px; background: #0c1d42; color: #fde047; font-weight: bold; font-size: 13px; letter-spacing: 1px; }
    .meta { display: flex; justify-content: space-between; background: #f1f5f9; padding: 8px 12px; font-size: 12px; font-weight: bold; margin-bottom: 16px; border: 1px solid #cbd5e1; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    td.lbl { width: 42%; font-weight: 600; color: #334155; }
    .decl { margin-top: 18px; font-size: 12px; font-style: italic; color: #475569; }
    .footer { margin-top: 38px; display: flex; justify-content: space-between; align-items: flex-end; }
    .seal { width: 112px; height: 112px; border: 2px dashed #1d4ed8; border-radius: 50%; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 10px; font-weight: bold; color: #1d4ed8; }
    .sign-block { text-align: center; min-width: 170px; border-top: 1px solid #334155; padding-top: 6px; font-size: 12px; }
    @media print { body { padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <h1>${esc(certData.schoolName || session.schoolName)}</h1>
      <p>${esc(certData.schoolAddress || resolveSchoolAddress(school) || session.schoolCode)}</p>
      <div class="badge">TRANSFER CERTIFICATE</div>
    </div>
    <div class="meta">
      <span>TC No.: ${esc(certData.tcNumber)}</span>
      <span>Admission No.: ${esc(certData.admissionNo)}</span>
      <span>Issue Date: ${esc(certData.issueDate)}</span>
    </div>
    <table>
      <tr><td class="lbl">1. Student Name</td><td>${esc(certData.studentName)}</td></tr>
      <tr><td class="lbl">2. Father / Guardian Name</td><td>${esc(certData.guardianName)}</td></tr>
      <tr><td class="lbl">3. Mother Name</td><td>${esc(certData.motherName)}</td></tr>
      <tr><td class="lbl">4. Date of Birth</td><td>${esc(certData.dob)}</td></tr>
      <tr><td class="lbl">5. Class Last Studied</td><td>${esc(certData.lastClassName)}</td></tr>
      <tr><td class="lbl">6. Academic Session</td><td>${esc(certData.academicSession)}</td></tr>
      <tr><td class="lbl">7. Date of Leaving School</td><td>${esc(certData.dateOfLeaving || certData.issueDate)}</td></tr>
      <tr><td class="lbl">8. Reason for Leaving</td><td>${esc(certData.reason)}</td></tr>
      <tr><td class="lbl">9. Conduct &amp; Character</td><td>${esc(certData.conduct)}</td></tr>
      <tr><td class="lbl">10. Fee &amp; Dues Clearance</td><td>${esc(duesText)}</td></tr>
      <tr><td class="lbl">11. Remarks</td><td>${esc(certData.remarks || '—')}</td></tr>
    </table>
    <p class="decl">Certified that the above particulars match the official School Admission and Withdrawal Register.</p>
    <div class="footer">
      <div class="seal">OFFICIAL<br/>SCHOOL SEAL<br/>/ STAMP</div>
      <div class="sign-block">Prepared / Verified By<br/><small>${esc(certData.issuedBy || session.name)}</small></div>
      <div class="sign-block"><b>Principal / Head of School</b><br/><small>${esc(certData.principalName || school?.principalName || 'Signature & Stamp')}</small></div>
    </div>
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`);
    win.document.close();
  }

  const cardBg =
    theme === 'light'
      ? 'bg-white border border-slate-200 shadow-sm text-slate-900'
      : 'erp-glass text-white';

  const mutedText = theme === 'light' ? 'text-slate-600' : 'text-slate-400';
  const labelText = theme === 'light' ? 'text-slate-700' : 'text-slate-300';

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className={`${cardBg} rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className={`text-lg font-extrabold tracking-tight ${theme === 'light' ? 'text-slate-950' : 'text-white'}`}>
              Transfer Certificate (TC) Management
            </h2>
            <span className={`text-xs font-medium ${mutedText}`}>
              {session.schoolName} · Official Issue, Seal &amp; Year-over-Year Exit Register
            </span>
          </div>
          <p className={`text-xs ${mutedText}`}>
            Track who left this year vs last year, verify pending fees, generate printable TC forms with school stamp &amp; principal signature, and download PDF certificates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onBackToStudents && (
            <button type="button" onClick={onBackToStudents} className="erp-btn-secondary text-xs whitespace-nowrap">
              Back to Students
            </button>
          )}
          <button type="button" onClick={loadAll} disabled={loading} className="erp-btn-secondary text-xs whitespace-nowrap">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Year-over-Year Analytics Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className={`${cardBg} rounded-2xl p-4`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${mutedText}`}>TC Issued ({currentCalendarYear})</span>
            <FileText className={`w-4 h-4 ${theme === 'light' ? 'text-amber-600' : 'text-amber-300'}`} />
          </div>
          <p className={`text-2xl font-extrabold mt-1 tabular-nums ${theme === 'light' ? 'text-slate-950' : 'text-white'}`}>
            {yearMetrics.tcsThisYearCount}
          </p>
          <p className={`text-[11px] mt-1 ${mutedText}`}>
            Admissions {currentCalendarYear}: <b className={theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}>{yearMetrics.admThisYearCount}</b> · Total TCs: {yearMetrics.totalTcCount}
          </p>
        </div>

        <div className={`${cardBg} rounded-2xl p-4`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${mutedText}`}>TC Issued ({lastCalendarYear})</span>
            <Award className={`w-4 h-4 ${theme === 'light' ? 'text-indigo-600' : 'text-indigo-300'}`} />
          </div>
          <p className={`text-2xl font-extrabold mt-1 tabular-nums ${theme === 'light' ? 'text-slate-950' : 'text-white'}`}>
            {yearMetrics.tcsLastYearCount}
          </p>
          <p className={`text-[11px] mt-1 ${mutedText}`}>
            Admissions {lastCalendarYear}: <b className={theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}>{yearMetrics.admLastYearCount}</b> · Departed Last Yr
          </p>
        </div>

        <div className={`${cardBg} rounded-2xl p-4`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${mutedText}`}>Active Enrolled</span>
            <Users className={`w-4 h-4 ${theme === 'light' ? 'text-emerald-600' : 'text-emerald-300'}`} />
          </div>
          <p className={`text-2xl font-extrabold mt-1 tabular-nums ${theme === 'light' ? 'text-slate-950' : 'text-white'}`}>
            {yearMetrics.activeTotal}
          </p>
          <p className={`text-[11px] mt-1 ${mutedText}`}>
            Eligible for TC · Transferred: {yearMetrics.transferredCount}
          </p>
        </div>

        <div className={`${cardBg} rounded-2xl p-4`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${mutedText}`}>Dues Recorded at Exit</span>
            <ShieldCheck className={`w-4 h-4 ${theme === 'light' ? 'text-rose-600' : 'text-rose-300'}`} />
          </div>
          <p className={`text-2xl font-extrabold mt-1 tabular-nums ${theme === 'light' ? 'text-slate-950' : 'text-white'}`}>
            {formatMoney(yearMetrics.totalPendingAtExit)}
          </p>
          <p className={`text-[11px] mt-1 ${mutedText}`}>
            Auto-clears Hostel &amp; Transport on TC issue
          </p>
        </div>
      </div>

      {/* Mode Switch Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('issue')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'issue'
              ? 'bg-gradient-to-r from-[#0ea5e9] via-[#2563eb] to-[#4f46e5] text-white shadow-sm'
              : theme === 'light'
                ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                : 'border border-[#274d83] bg-[#081530] text-slate-300 hover:text-white'
          }`}
        >
          Prepare &amp; Issue TC Form
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('registry')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
            activeTab === 'registry'
              ? 'bg-gradient-to-r from-[#0ea5e9] via-[#2563eb] to-[#4f46e5] text-white shadow-sm'
              : theme === 'light'
                ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                : 'border border-[#274d83] bg-[#081530] text-slate-300 hover:text-white'
          }`}
        >
          Issued TC Registry ({tcRecords.length})
        </button>
      </div>

      {activeTab === 'issue' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left: Student Selector + Fillable TC Form */}
          <form onSubmit={handleIssueTc} className={`${cardBg} rounded-2xl p-4 sm:p-5 xl:col-span-6 space-y-4 h-fit`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className={`text-base font-bold ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
                Official TC Preparation Form
              </h3>
              <span className={`text-xs font-medium ${mutedText}`}>
                {activeStudents.length} active student(s) in filter
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className={`block text-xs font-semibold ${labelText}`}>Filter by Class</label>
                <select
                  className="erp-input"
                  value={classFilter}
                  onChange={(e) => {
                    setClassFilter(e.target.value);
                    setSelectedStudentId('');
                  }}
                >
                  <option value="">All Classes</option>
                  {activeClassOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className={`block text-xs font-semibold ${labelText}`}>Select Student *</label>
                <SearchableSelect
                  required
                  value={selectedStudentId}
                  placeholder="Choose student for TC *"
                  emptyOptionLabel="Choose student for TC *"
                  searchPlaceholder="Search student name, admission no…"
                  options={activeStudents.map((s) => ({
                    value: s.id,
                    label: String(s.payload?.name || s.id),
                    subLabel: `${s.payload?.className || 'No Class'} · ${s.payload?.admissionNo || 'No Adm#'}`,
                  }))}
                  onChange={(id) => setSelectedStudentId(id)}
                />
              </div>
            </div>

            {selectedStudent && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  selectedStudentDues > 0
                    ? theme === 'light'
                      ? 'border-amber-300 bg-amber-50 text-amber-900'
                      : 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : theme === 'light'
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                <span className="flex items-center gap-1.5 font-semibold">
                  {selectedStudentDues > 0 ? (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  )}
                  {selectedStudent.payload?.name} · {selectedStudent.payload?.className || 'Class'} · Father:{' '}
                  {selectedStudent.payload?.guardianName || '—'}
                </span>
                <span className="font-bold tabular-nums">
                  {selectedStudentDues > 0 ? `Pending Fees: ${formatMoney(selectedStudentDues)}` : 'No Fee Dues'}
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">TC Number</span>
                <input
                  className="erp-input"
                  placeholder="Auto-generated if blank"
                  value={tcForm.tcNumber}
                  onChange={(e) => setTcForm({ ...tcForm, tcNumber: e.target.value })}
                />
              </label>
              <div className={`text-xs space-y-1 ${labelText}`}>
                <span className="block font-semibold">Issue Date *</span>
                <IndianDateInput
                  value={tcForm.issueDate}
                  onChange={(val) => setTcForm({ ...tcForm, issueDate: val })}
                  ariaLabel="TC issue date"
                />
              </div>
              <div className={`text-xs space-y-1 ${labelText}`}>
                <span className="block font-semibold">Date of Leaving</span>
                <IndianDateInput
                  value={tcForm.dateOfLeaving}
                  onChange={(val) => setTcForm({ ...tcForm, dateOfLeaving: val })}
                  ariaLabel="Date of leaving school"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Mother Name</span>
                <input
                  className="erp-input"
                  placeholder="Mother's full name"
                  value={tcForm.motherName}
                  onChange={(e) => setTcForm({ ...tcForm, motherName: e.target.value })}
                />
              </label>
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Date of Birth</span>
                <input
                  className="erp-input"
                  placeholder="DD/MM/YYYY"
                  value={tcForm.dob}
                  onChange={(e) => setTcForm({ ...tcForm, dob: e.target.value })}
                />
              </label>
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Academic Session</span>
                <input
                  className="erp-input"
                  placeholder="e.g. 2026–27"
                  value={tcForm.academicSession}
                  onChange={(e) => setTcForm({ ...tcForm, academicSession: e.target.value })}
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Reason for Leaving *</span>
                <select
                  className="erp-input"
                  value={tcForm.reasonPreset}
                  onChange={(e) => setTcForm({ ...tcForm, reasonPreset: e.target.value })}
                >
                  {REASON_PRESETS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Character &amp; Conduct</span>
                <select
                  className="erp-input"
                  value={tcForm.conduct}
                  onChange={(e) => setTcForm({ ...tcForm, conduct: e.target.value })}
                >
                  <option value="Excellent">Excellent</option>
                  <option value="Very Good">Very Good</option>
                  <option value="Good">Good</option>
                  <option value="Satisfactory">Satisfactory</option>
                </select>
              </label>
            </div>

            {tcForm.reasonPreset === 'Custom Reason' && (
              <label className={`block text-xs space-y-1 ${labelText}`}>
                <span className="font-semibold">Specify Custom Reason *</span>
                <input
                  required
                  className="erp-input"
                  placeholder="Enter exact reason to print on TC"
                  value={tcForm.customReason}
                  onChange={(e) => setTcForm({ ...tcForm, customReason: e.target.value })}
                />
              </label>
            )}

            <label className={`block text-xs space-y-1 ${labelText}`}>
              <span className="font-semibold">Official Remarks</span>
              <textarea
                rows={2}
                className="erp-input"
                placeholder="Promotion status, scholarships, or library clearance notes…"
                value={tcForm.remarks}
                onChange={(e) => setTcForm({ ...tcForm, remarks: e.target.value })}
              />
            </label>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {liveCertificateData && (
                <>
                  <button
                    type="button"
                    onClick={() => handlePrintCertificate(liveCertificateData)}
                    className="erp-btn-secondary text-xs whitespace-nowrap"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => generateTransferCertificatePdf(liveCertificateData)}
                    className="erp-btn-secondary text-xs whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Draft PDF
                  </button>
                </>
              )}
              {canIssue && (
                <button
                  type="submit"
                  disabled={busy || !selectedStudent}
                  className="erp-btn-primary text-xs whitespace-nowrap"
                >
                  <Stamp className="w-3.5 h-3.5" /> {busy ? 'Issuing Official TC…' : 'Issue & Save Official TC'}
                </button>
              )}
            </div>
          </form>

          {/* Right: Live Printable Official Certificate Preview with Seal & Principal Signatory */}
          <div className={`${cardBg} rounded-2xl p-4 sm:p-5 xl:col-span-6`}>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div>
                <h3 className={`text-base font-bold ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
                  Live Official Certificate Sheet
                </h3>
                <p className={`text-xs ${mutedText}`}>
                  Ready for print, school seal / stamp, and Principal signature
                </p>
              </div>
              {liveCertificateData && (
                <button
                  type="button"
                  onClick={() => generateTransferCertificatePdf(liveCertificateData)}
                  className="erp-btn-secondary text-xs whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" /> PDF
                </button>
              )}
            </div>

            {!liveCertificateData ? (
              <div
                className={`rounded-2xl border-2 border-dashed p-10 text-center space-y-2 ${
                  theme === 'light' ? 'border-slate-300 bg-slate-50 text-slate-600' : 'border-[#25497e] bg-[#07142e]/60 text-slate-400'
                }`}
              >
                <FileText className="w-9 h-9 mx-auto opacity-60" />
                <p className="text-sm font-semibold">Select a Student on the Left</p>
                <p className="text-xs">
                  The Transfer Certificate preview updates live as you fill student details, conduct, leaving date, and remarks.
                </p>
              </div>
            ) : (
              <div className="rounded-xl border-2 border-blue-800 bg-white text-slate-900 p-4 sm:p-5 shadow-md space-y-3">
                <div className="text-center border-b-2 border-blue-900 pb-3">
                  <p className="text-base font-extrabold uppercase tracking-wide text-slate-950">
                    {liveCertificateData.schoolName}
                  </p>
                  {liveCertificateData.schoolAddress && (
                    <p className="text-[11px] text-slate-600">{liveCertificateData.schoolAddress}</p>
                  )}
                  <span className="inline-block mt-2 px-3 py-1 rounded bg-slate-900 text-amber-300 text-[11px] font-bold tracking-wider">
                    TRANSFER CERTIFICATE
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2 text-xs font-bold text-slate-900">
                  <span>TC No.: {liveCertificateData.tcNumber}</span>
                  <span>Adm No.: {liveCertificateData.admissionNo}</span>
                  <span>Date: {formatDateIN(liveCertificateData.issueDate)}</span>
                </div>

                <div className="divide-y divide-slate-200 text-xs">
                  {[
                    ['Student Name', liveCertificateData.studentName],
                    ['Father / Guardian Name', liveCertificateData.guardianName],
                    ['Mother Name', liveCertificateData.motherName],
                    ['Date of Birth', liveCertificateData.dob],
                    ['Class Last Studied', `${liveCertificateData.lastClassName} (${liveCertificateData.academicSession})`],
                    ['Date of Leaving', formatDateIN(liveCertificateData.dateOfLeaving)],
                    ['Reason for Leaving', liveCertificateData.reason],
                    ['Conduct & Character', liveCertificateData.conduct],
                    [
                      'Fee Clearance',
                      liveCertificateData.pendingDues > 0
                        ? `Pending Dues: ${formatMoney(liveCertificateData.pendingDues)}`
                        : 'All Dues Cleared (No Dues)',
                    ],
                    ['Remarks', liveCertificateData.remarks || '—'],
                  ].map(([lbl, val]) => (
                    <div key={lbl} className="grid grid-cols-12 py-1.5 gap-2">
                      <span className="col-span-5 font-semibold text-slate-600">{lbl}</span>
                      <span className="col-span-7 font-medium text-slate-950">{val}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-4 mt-2 border-t border-slate-200 flex flex-wrap items-end justify-between gap-4">
                  <div className="w-20 h-20 rounded-full border-2 border-dashed border-blue-700 flex flex-col items-center justify-center text-[9px] font-bold text-blue-800 text-center leading-tight shrink-0">
                    <span>SCHOOL</span>
                    <span>SEAL /</span>
                    <span>STAMP</span>
                  </div>
                  <div className="text-center min-w-[120px] border-t border-slate-400 pt-1 text-[11px] text-slate-700">
                    <p className="font-semibold">Prepared By</p>
                    <p className="text-[10px] text-slate-500">{liveCertificateData.issuedBy}</p>
                  </div>
                  <div className="text-center min-w-[140px] border-t border-slate-700 pt-1 text-[11px] text-slate-900">
                    <p className="font-bold">Principal Sign &amp; Stamp</p>
                    <p className="text-[10px] text-slate-600">
                      {liveCertificateData.principalName || 'Head of Institution'}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'registry' && (
        <div className={`${cardBg} rounded-2xl p-4 sm:p-5`}>
          <DataTable
            data={filteredRegistry}
            rowKey={(r) => r.id}
            searchPlaceholder="Search TC number, student name, admission no, reason…"
            filters={
              <>
                <FilterSelect
                  label="Filter TCs by academic/issue year"
                  value={yearFilter}
                  onChange={(v) => setYearFilter(v as any)}
                  options={[
                    { value: 'ALL', label: 'All Years' },
                    { value: 'THIS_YEAR', label: `This Year (${currentCalendarYear})` },
                    { value: 'LAST_YEAR', label: `Last Year (${lastCalendarYear})` },
                  ]}
                />
                {registryClassOptions.length > 0 && (
                  <FilterSelect
                    label="Filter TCs by last class"
                    value={registryClassFilter}
                    onChange={setRegistryClassFilter}
                    options={[
                      { value: '', label: 'All Classes' },
                      ...registryClassOptions.map((c) => ({ value: c, label: c })),
                    ]}
                  />
                )}
                <ClearFiltersButton
                  activeCount={(yearFilter !== 'ALL' ? 1 : 0) + (registryClassFilter ? 1 : 0)}
                  onClick={() => {
                    setYearFilter('ALL');
                    setRegistryClassFilter('');
                  }}
                />
              </>
            }
            columns={[
              {
                key: 'tc',
                header: 'TC Number',
                sortValue: (r) => r.payload?.tcNumber || '',
                render: (r) => (
                  <div>
                    <b className={theme === 'light' ? 'text-sky-700 font-mono' : 'text-cyan-300 font-mono'}>
                      {r.payload?.tcNumber}
                    </b>
                    <p className={`text-[11px] ${mutedText}`}>{formatDateIN(r.payload?.issueDate)}</p>
                  </div>
                ),
              },
              {
                key: 'stu',
                header: 'Student',
                sortValue: (r) => r.payload?.studentName || '',
                render: (r) => (
                  <div>
                    <b>{r.payload?.studentName}</b>
                    <p className={`text-[11px] ${mutedText}`}>
                      Adm: {r.payload?.admissionNo || '—'} · Guardian: {r.payload?.guardianName || '—'}
                    </p>
                  </div>
                ),
              },
              {
                key: 'cls',
                header: 'Last Class',
                render: (r) => (
                  <div>
                    <span>{r.payload?.lastClassName || '—'}</span>
                    {r.payload?.academicSession && (
                      <p className={`text-[11px] ${mutedText}`}>{r.payload.academicSession}</p>
                    )}
                  </div>
                ),
              },
              {
                key: 'reason',
                header: 'Reason & Conduct',
                render: (r) => (
                  <div>
                    <span className="line-clamp-1">{r.payload?.reason || '—'}</span>
                    <p className={`text-[11px] ${mutedText}`}>Conduct: {r.payload?.conduct || 'Good'}</p>
                  </div>
                ),
              },
              {
                key: 'dues',
                header: 'Dues at Exit',
                render: (r) =>
                  Number(r.payload?.pendingDues || 0) > 0 ? (
                    <span className={`font-bold tabular-nums ${theme === 'light' ? 'text-rose-700' : 'text-rose-300'}`}>
                      {formatMoney(r.payload?.pendingDues)}
                    </span>
                  ) : (
                    <span className={`text-xs font-semibold ${theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}`}>
                      Cleared
                    </span>
                  ),
              },
              {
                key: 'status',
                header: 'Status',
                render: (r) => <StatusBadge status={r.status || 'ISSUED'} />,
              },
              {
                key: 'actions',
                header: 'Certificate Actions',
                render: (r) => {
                  const certPayload = {
                    schoolName: school?.name || session.schoolName,
                    schoolCode: session.schoolCode,
                    schoolAddress: resolveSchoolAddress(school),
                    principalName: school?.principalName || '',
                    tcNumber: r.payload?.tcNumber,
                    issueDate: r.payload?.issueDate,
                    dateOfLeaving: r.payload?.dateOfLeaving || r.payload?.issueDate,
                    studentName: r.payload?.studentName,
                    admissionNo: r.payload?.admissionNo,
                    guardianName: r.payload?.guardianName,
                    motherName: r.payload?.motherName,
                    dob: r.payload?.dob,
                    lastClassName: r.payload?.lastClassName,
                    academicSession: r.payload?.academicSession,
                    reason: r.payload?.reason,
                    conduct: r.payload?.conduct,
                    pendingDues: r.payload?.pendingDues,
                    remarks: r.payload?.remarks,
                    issuedBy: r.payload?.issuedBy,
                  };
                  return (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewRecord(certPayload)}
                        className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => generateTransferCertificatePdf(certPayload)}
                        className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                      >
                        <Download className="w-3 h-3" /> PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintCertificate(certPayload)}
                        className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                      >
                        <Printer className="w-3 h-3" /> Print
                      </button>
                    </div>
                  );
                },
              },
            ]}
          />
        </div>
      )}

      {/* Official Certificate Modal Preview */}
      <Modal
        open={Boolean(previewRecord)}
        title={`Official Transfer Certificate — ${previewRecord?.tcNumber || ''}`}
        subtitle={previewRecord?.studentName || ''}
        onClose={() => setPreviewRecord(null)}
        maxWidth="max-w-2xl"
      >
        {previewRecord && (
          <div className="space-y-4">
            <div className="rounded-xl border-2 border-blue-800 bg-white text-slate-900 p-5 space-y-3">
              <div className="text-center border-b-2 border-blue-900 pb-3">
                <p className="text-base font-extrabold uppercase text-slate-950">
                  {previewRecord.schoolName || session.schoolName}
                </p>
                {previewRecord.schoolAddress && (
                  <p className="text-xs text-slate-600">{previewRecord.schoolAddress}</p>
                )}
                <span className="inline-block mt-2 px-3 py-1 rounded bg-slate-900 text-amber-300 text-xs font-bold tracking-wider">
                  TRANSFER CERTIFICATE
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2 text-xs font-bold text-slate-900">
                <span>TC No.: {previewRecord.tcNumber}</span>
                <span>Adm No.: {previewRecord.admissionNo || '—'}</span>
                <span>Issue Date: {formatDateIN(previewRecord.issueDate)}</span>
              </div>

              <div className="divide-y divide-slate-200 text-xs">
                {[
                  ['Student Name', previewRecord.studentName],
                  ['Father / Guardian Name', previewRecord.guardianName || '—'],
                  ['Mother Name', previewRecord.motherName || '—'],
                  ['Date of Birth', previewRecord.dob || '—'],
                  ['Class Last Studied', previewRecord.lastClassName || '—'],
                  ['Academic Session', previewRecord.academicSession || '—'],
                  ['Date of Leaving', formatDateIN(previewRecord.dateOfLeaving || previewRecord.issueDate)],
                  ['Reason for Leaving', previewRecord.reason],
                  ['Character & Conduct', previewRecord.conduct || 'Good'],
                  [
                    'Fee & Dues Status',
                    Number(previewRecord.pendingDues || 0) > 0
                      ? `Pending: ${formatMoney(previewRecord.pendingDues)}`
                      : 'All Dues Cleared (No Dues)',
                  ],
                  ['Remarks', previewRecord.remarks || '—'],
                ].map(([lbl, val]) => (
                  <div key={lbl} className="grid grid-cols-12 py-1.5 gap-2">
                    <span className="col-span-5 font-semibold text-slate-600">{lbl}</span>
                    <span className="col-span-7 font-medium text-slate-950">{val}</span>
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-slate-200 flex flex-wrap items-end justify-between gap-4">
                <div className="w-20 h-20 rounded-full border-2 border-dashed border-blue-700 flex flex-col items-center justify-center text-[9px] font-bold text-blue-800 text-center leading-tight">
                  <span>SCHOOL</span>
                  <span>SEAL /</span>
                  <span>STAMP</span>
                </div>
                <div className="text-center min-w-[120px] border-t border-slate-400 pt-1 text-[11px] text-slate-700">
                  <p className="font-semibold">Prepared By</p>
                  <p className="text-[10px] text-slate-500">{previewRecord.issuedBy || session.name}</p>
                </div>
                <div className="text-center min-w-[140px] border-t border-slate-700 pt-1 text-[11px] text-slate-900">
                  <p className="font-bold">Principal Sign &amp; Stamp</p>
                  <p className="text-[10px] text-slate-600">
                    {previewRecord.principalName || school?.principalName || 'Head of Institution'}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setPreviewRecord(null)} className="erp-btn-secondary">
                Close
              </button>
              <button
                type="button"
                onClick={() => handlePrintCertificate(previewRecord)}
                className="erp-btn-secondary"
              >
                <Printer className="w-4 h-4" /> Print with Seal &amp; Sign
              </button>
              <button
                type="button"
                onClick={() =>
                  generateTransferCertificatePdf({
                    schoolName: previewRecord.schoolName || session.schoolName,
                    schoolCode: previewRecord.schoolCode || session.schoolCode,
                    schoolAddress: previewRecord.schoolAddress || resolveSchoolAddress(school),
                    principalName: previewRecord.principalName || school?.principalName,
                    tcNumber: previewRecord.tcNumber,
                    issueDate: previewRecord.issueDate,
                    dateOfLeaving: previewRecord.dateOfLeaving,
                    studentName: previewRecord.studentName,
                    admissionNo: previewRecord.admissionNo,
                    guardianName: previewRecord.guardianName,
                    motherName: previewRecord.motherName,
                    dob: previewRecord.dob,
                    lastClassName: previewRecord.lastClassName,
                    academicSession: previewRecord.academicSession,
                    reason: previewRecord.reason,
                    conduct: previewRecord.conduct,
                    pendingDues: previewRecord.pendingDues,
                    remarks: previewRecord.remarks,
                    issuedBy: previewRecord.issuedBy,
                  })
                }
                className="erp-btn-primary"
              >
                <Download className="w-4 h-4" /> Download Official TC PDF
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

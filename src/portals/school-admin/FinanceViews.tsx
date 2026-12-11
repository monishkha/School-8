import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  AlertTriangle,
  BarChart3,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  IndianRupee,
  LockKeyhole,
  Paperclip,
  Plus,
  Printer,
  ReceiptText,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import {
  authorizeSchoolImport,
  createNotification,
  createSchoolRecord,
  deleteSchoolRecord,
  listSchoolSubcollection,
  makeId,
  recalculateUnlockedPayroll,
  submitEmployeeSalaryRevision,
  tsToIso,
  updateSchoolRecord,
} from '../../lib/erpDb';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import { filterDepartmentsByEnabledModules } from '../../lib/moduleCatalog';
import {
  downloadCsv,
  downloadXlsx,
  generateAnnualExpenseReportPdf,
  generateFeeReceiptPdf,
  generatePayslipPdf,
  parseSpreadsheetFile,
} from '../../lib/exports';
import {
  AttachmentItem,
  EmployeeSalaryStructure,
  hasModulePermission,
  PortalSession,
  SalaryComponentItem,
  SchoolEntityDoc,
} from '../../lib/types';
import {
  buildMergedClassOptions,
  getStreamOption,
  isSeniorSecondaryClass,
  normalizeGradeKey,
  resolveClassOnboardingFees,
  SENIOR_STREAMS,
  STANDARD_CLASS_CATALOG,
} from '../../lib/academicCatalog';
import {
  computeStudentFeeStatusesForDemand,
  DEFAULT_FEE_TYPES,
  getDefaultSelectedStudentIds,
  resolveFeeAmountForType,
  splitClassAndSection,
} from '../../lib/feeDemandHelper';
import {
  computeMonthlyPayslip,
  computeNetSalaryWithOverrides,
  resolveSalaryStructureForMonth,
  resolveStaffAllowanceItems,
  resolveStaffDeductions,
} from '../../lib/payrollCalculator';
import {
  computeMonthlyEmployeeSummaries,
  extractDayWorkflows,
  extractMonthlyFinalizations,
  isAttendanceMetaRecord,
  resolveMonthCalendarDays,
} from '../../lib/attendanceEngine';
import { AttachmentGalleryModal, ClearFiltersButton, ConfirmDialog, DataTable, FilterSelect, formatMoney, IndianDateInput, KebabActionMenu, Modal, MultiAttachmentInput, SearchableSelect, StatusBadge } from '../../components/UiPrimitives';
import { formatDateIN } from '../../lib/dateFormat';
import { usePlatformTheme } from '../../lib/useTheme';
import { SalaryComponentsEditor } from '../../components/SalaryComponentField';
import { DEFAULT_ALLOWANCE_PRESETS, DEFAULT_DEDUCTION_PRESETS } from '../../lib/salaryPresets';

function FeeTypeDropdown({
  schoolId,
  value,
  onChange,
  label,
}: {
  schoolId: string;
  value: string;
  onChange: (nextType: string) => void;
  label?: string;
}) {
  const { theme } = usePlatformTheme();
  const storageKey = `educore_custom_fee_types_${schoolId}`;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [newTypeName, setNewTypeName] = useState('');
  const [customTypes, setCustomTypes] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
    } catch {
      return [];
    }
  });

  const allTypes = useMemo(() => {
    const merged = [...DEFAULT_FEE_TYPES, ...customTypes];
    const seen = new Set<string>();
    return merged.filter((item) => {
      const k = item.trim().toLowerCase();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [customTypes]);

  const filteredTypes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allTypes;
    return allTypes.filter((t) => t.toLowerCase().includes(q));
  }, [allTypes, search]);

  function persistCustom(next: string[]) {
    setCustomTypes(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }

  function handleAddCustomType() {
    const clean = newTypeName.trim();
    if (!clean) return;
    if (!allTypes.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      persistCustom([...customTypes, clean]);
    }
    onChange(clean);
    setNewTypeName('');
    setSearch('');
    setOpen(false);
  }

  return (
    <div className="relative space-y-1">
      {label && (
        <span className={`block text-xs font-semibold ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
          {label}
        </span>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`erp-input flex items-center justify-between gap-2 text-left cursor-pointer ${
          theme === 'light' ? 'text-slate-900' : 'text-white'
        }`}
      >
        <span className="truncate font-medium">{value || 'Tuition Fee'}</span>
        <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          className={`absolute left-0 right-0 z-40 mt-1 rounded-xl border shadow-2xl p-2 space-y-2 ${
            theme === 'light'
              ? 'border-slate-300 bg-white text-slate-900'
              : 'border-[#2d5794] bg-[#071530] text-white'
          }`}
        >
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search fee type…"
              className="erp-input !pl-8 !py-1.5 text-xs"
              autoFocus
            />
          </div>

          <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
            {filteredTypes.map((ft) => {
              const isCustom = customTypes.some((c) => c.toLowerCase() === ft.toLowerCase());
              const isSelected = value.trim().toLowerCase() === ft.toLowerCase();
              return (
                <div
                  key={ft}
                  className={`flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
                    isSelected
                      ? theme === 'light'
                        ? 'bg-sky-100 text-sky-900 font-bold'
                        : 'bg-cyan-500/20 text-cyan-200 font-bold'
                      : theme === 'light'
                        ? 'hover:bg-slate-100 text-slate-800'
                        : 'hover:bg-[#102652] text-slate-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onChange(ft);
                      setOpen(false);
                    }}
                    className="flex-1 text-left truncate cursor-pointer"
                  >
                    {ft}
                  </button>
                  {isCustom && (
                    <button
                      type="button"
                      title={`Remove custom type ${ft}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        persistCustom(customTypes.filter((c) => c.toLowerCase() !== ft.toLowerCase()));
                      }}
                      className="p-0.5 rounded text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
            {filteredTypes.length === 0 && (
              <p className="text-[11px] text-slate-400 text-center py-2">No matching fee type.</p>
            )}
          </div>

          <div className={`pt-2 border-t ${theme === 'light' ? 'border-slate-200' : 'border-[#204274]'} space-y-1.5`}>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>
              + Add Custom Fee Type
            </p>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newTypeName}
                onChange={(e) => setNewTypeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomType();
                  }
                }}
                placeholder="e.g. Smart Class Fee"
                className="erp-input !py-1.5 text-xs flex-1"
              />
              <button
                type="button"
                onClick={handleAddCustomType}
                disabled={!newTypeName.trim()}
                className="erp-btn-primary !py-1.5 !px-2.5 text-xs whitespace-nowrap"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function FeesView({
  session,
  authUser,
  notify,
  title,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  title?: string;
}) {
  const { theme } = usePlatformTheme();
  const [subTab, setSubTab] = useState<'demands' | 'structures' | 'receipts' | 'refunds' | 'defaulters'>('demands');
  const [structures, setStructures] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fees, setFees] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [receipts, setReceipts] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [refunds, setRefunds] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [hostelRooms, setHostelRooms] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [transportRoutes, setTransportRoutes] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [editingStructure, setEditingStructure] = useState<SchoolEntityDoc<any> | null>(null);
  const [deleteFeeTarget, setDeleteFeeTarget] = useState<{ subcollection: 'fee_structures' | 'fees'; doc: SchoolEntityDoc<any>; label: string } | null>(null);
  const [structMode, setStructMode] = useState<'package' | 'head'>('package');
  const [structClassFilter, setStructClassFilter] = useState('');
  const [structFreqFilter, setStructFreqFilter] = useState('');
  const [demandStatusFilter, setDemandStatusFilter] = useState('');
  const [demandClassFilter, setDemandClassFilter] = useState('');
  const [demandTypeFilter, setDemandTypeFilter] = useState('');
  const [receiptModeFilter, setReceiptModeFilter] = useState('');
  const [refundStatusFilter, setRefundStatusFilter] = useState('');
  const [defaulterClassFilter, setDefaulterClassFilter] = useState('');
  const emptyStructForm = {
    title: '',
    category: 'Tuition Fee',
    classSelection: '',
    streamKey: '',
    admissionFee: '6000',
    tuitionFee: '3500',
    examLabFee: '800',
    hostelFee: '4500',
    transportFee: '1500',
    amount: '5000',
    frequency: 'Monthly',
  };
  const [structForm, setStructForm] = useState(emptyStructForm);

  // Manageable Tuition & Bulk Class/Section Demand State
  const currentMonthLabel = useMemo(
    () => new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
    [],
  );
  const [demandForm, setDemandForm] = useState({
    feeType: 'Tuition Fee',
    classFilter: '',
    sectionFilter: '',
    title: `${new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })} — Tuition Fee`,
    amount: '3500',
    discount: '0',
    dueDate: new Date().toISOString().slice(0, 10),
  });
  const [demandTitleDirty, setDemandTitleDirty] = useState(false);
  const [rosterSearch, setRosterSearch] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);

  const [collectTarget, setCollectTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [payRef, setPayRef] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<{
    receiptNumber: string;
    studentName: string;
    admissionNo?: string;
    className?: string;
    feeTitle: string;
    paymentDate: string;
    paymentMode: string;
    utrOrRef?: string;
    totalAmount: number;
    paidBefore: number;
    paidNow: number;
    cumulativePaid: number;
    balanceRemaining: number;
    collectedBy?: string;
  } | null>(null);

  const [refundModal, setRefundModal] = useState(false);
  const [refundForm, setRefundForm] = useState({ receiptId: '', amount: '', reason: '' });
  const [busy, setBusy] = useState(false);

  const { isModuleEnabled, isSubcollectionEnabled, enabledModules } = useSchoolModules();
  const hostelEnabled = isModuleEnabled('hostel');
  const transportEnabled = isModuleEnabled('transport');

  async function load() {
    try {
      const [st, fe, rc, rf, stu, cls, hRooms, tRoutes] = await Promise.all([
        isSubcollectionEnabled('fee_structures') ? listSchoolSubcollection(session.schoolId, 'fee_structures', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fees') ? listSchoolSubcollection(session.schoolId, 'fees', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fee_receipts') ? listSchoolSubcollection(session.schoolId, 'fee_receipts', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fee_refunds') ? listSchoolSubcollection(session.schoolId, 'fee_refunds', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_rooms', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'transport_routes', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setStructures(st);
      setFees(fe);
      setReceipts(rc);
      setRefunds(rf);
      setStudents(stu.filter((s) => s.status === 'ACTIVE'));
      setClasses(cls);
      setHostelRooms(hRooms);
      setTransportRoutes(tRoutes);
    } catch (err: any) {
      notify(err?.message || 'Unable to load fee management records.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  const mergedClassOptions = useMemo(() => buildMergedClassOptions(classes), [classes]);

  function resolveSelectedClassMeta(selectionValue: string) {
    if (!selectionValue) {
      return { classId: '', gradeKey: '', className: 'All Classes', isSenior: false };
    }
    if (selectionValue.startsWith('catalog:')) {
      const gKey = selectionValue.replace('catalog:', '');
      const spec = STANDARD_CLASS_CATALOG.find((c) => c.key === gKey);
      return {
        classId: '',
        gradeKey: gKey,
        className: spec?.name || gKey,
        isSenior: Boolean(spec?.requiresStream),
      };
    }
    const cls = classes.find((c) => c.id === selectionValue);
    const name = cls ? `${cls.payload?.name}${cls.payload?.section ? ` ${cls.payload.section}` : ''}`.trim() : 'All Classes';
    return {
      classId: cls?.id || '',
      gradeKey: cls ? normalizeGradeKey(cls.payload?.name || '') : '',
      className: name,
      isSenior: cls ? isSeniorSecondaryClass(cls.payload?.name || '') : false,
    };
  }

  function handleSelectStructureClass(selectionValue: string) {
    const meta = resolveSelectedClassMeta(selectionValue);
    const stdSpec = STANDARD_CLASS_CATALOG.find((c) => c.key === meta.gradeKey);
    const streamOpt = meta.isSenior ? getStreamOption(structForm.streamKey) : undefined;
    const autoTitle =
      structMode === 'package'
        ? `${meta.className}${streamOpt ? ` (${streamOpt.shortLabel})` : ''} Fee Plan`
        : structForm.title;
    setStructForm((prev) => ({
      ...prev,
      classSelection: selectionValue,
      streamKey: meta.isSenior ? prev.streamKey : '',
      title: editingStructure ? prev.title : autoTitle,
      ...(stdSpec && !editingStructure
        ? {
            admissionFee: String(stdSpec.defaultFees.admissionFee),
            tuitionFee: String(stdSpec.defaultFees.tuitionFee),
            examLabFee: String(stdSpec.defaultFees.examLabFee + (streamOpt?.defaultLabFeeBonus || 0)),
            hostelFee: hostelEnabled ? String(stdSpec.defaultFees.hostelFee) : '0',
            transportFee: transportEnabled ? String(stdSpec.defaultFees.transportFee) : '0',
          }
        : {}),
    }));
  }

  async function saveStructure(e: React.FormEvent) {
    e.preventDefault();
    const meta = resolveSelectedClassMeta(structForm.classSelection);
    const streamOpt = meta.isSenior && structForm.streamKey ? getStreamOption(structForm.streamKey) : undefined;

    if (structMode === 'package') {
      const admissionFee = Math.max(0, Number(structForm.admissionFee) || 0);
      const tuitionFee = Math.max(0, Number(structForm.tuitionFee) || 0);
      const examLabFee = Math.max(0, Number(structForm.examLabFee) || 0);
      const hostelFee = hostelEnabled ? Math.max(0, Number(structForm.hostelFee) || 0) : 0;
      const transportFee = transportEnabled ? Math.max(0, Number(structForm.transportFee) || 0) : 0;
      const combinedBase = admissionFee + tuitionFee + examLabFee;
      if (combinedBase <= 0 && hostelFee <= 0 && transportFee <= 0) {
        notify('Enter at least one fee component greater than ₹0.', 'error');
        return;
      }
      setBusy(true);
      try {
        const title =
          structForm.title.trim() ||
          `${meta.className}${streamOpt ? ` · ${streamOpt.shortLabel}` : ''} Complete Fee Plan`;
        const payload = {
          isClassPackage: true,
          title,
          category: 'Class Fee Package',
          classId: meta.classId,
          gradeKey: meta.gradeKey,
          className: meta.className,
          streamKey: streamOpt?.key || '',
          streamLabel: streamOpt?.label || '',
          admissionFee,
          tuitionFee,
          examLabFee,
          hostelFee,
          transportFee,
          amount: tuitionFee || combinedBase,
          frequency: structForm.frequency || 'Monthly',
        };
        if (editingStructure) {
          await updateSchoolRecord({
            schoolId: session.schoolId,
            subcollection: 'fee_structures',
            docId: editingStructure.id,
            fullPayload: payload,
            authUser,
            auditAction: 'FEE_STRUCTURE_UPDATED',
            actorName: session.name,
          });
          notify(`Fee plan updated for ${meta.className}.`);
        } else {
          await createSchoolRecord({
            schoolId: session.schoolId,
            subcollection: 'fee_structures',
            recordType: 'fee_structure',
            payload,
            authUser,
            auditAction: 'FEE_STRUCTURE_CREATED',
            actorName: session.name,
          });
          notify(`Class fee structure saved for ${meta.className}.`);
        }
        setEditingStructure(null);
        setStructForm(emptyStructForm);
        await load();
      } catch (err: any) {
        notify(err?.message || 'Unable to save class fee structure.', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    const amt = Number(structForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('Fee structure amount must be greater than zero.', 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        isClassPackage: false,
        title: structForm.title.trim(),
        category: structForm.category.trim() || 'Tuition',
        classId: meta.classId,
        gradeKey: meta.gradeKey,
        className: meta.className,
        streamKey: streamOpt?.key || '',
        streamLabel: streamOpt?.label || '',
        amount: amt,
        frequency: structForm.frequency,
      };
      if (editingStructure) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'fee_structures',
          docId: editingStructure.id,
          fullPayload: payload,
          authUser,
          auditAction: 'FEE_STRUCTURE_UPDATED',
          actorName: session.name,
        });
        notify('Fee structure updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'fee_structures',
          recordType: 'fee_structure',
          payload,
          authUser,
          auditAction: 'FEE_STRUCTURE_CREATED',
          actorName: session.name,
        });
        notify('Fee structure saved.');
      }
      setEditingStructure(null);
      setStructForm(emptyStructForm);
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save fee structure.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function initializeStandardFeeMatrix() {
    setBusy(true);
    try {
      const existingGradeKeys = new Set(
        structures
          .filter((s) => s.payload?.isClassPackage)
          .map((s) => String(s.payload?.gradeKey || normalizeGradeKey(s.payload?.className || '')))
          .filter(Boolean),
      );
      let created = 0;
      for (const spec of STANDARD_CLASS_CATALOG) {
        if (existingGradeKeys.has(spec.key)) continue;
        const matchedClass = classes.find((c) => normalizeGradeKey(c.payload?.name || '') === spec.key);
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'fee_structures',
          recordType: 'fee_structure',
          payload: {
            isClassPackage: true,
            title: `${spec.name} Standard Fee Plan`,
            category: 'Class Fee Package',
            classId: matchedClass?.id || '',
            gradeKey: spec.key,
            className: matchedClass ? `${matchedClass.payload?.name} ${matchedClass.payload?.section || ''}`.trim() : spec.name,
            streamKey: '',
            streamLabel: '',
            admissionFee: spec.defaultFees.admissionFee,
            tuitionFee: spec.defaultFees.tuitionFee,
            examLabFee: spec.defaultFees.examLabFee,
            hostelFee: hostelEnabled ? spec.defaultFees.hostelFee : 0,
            transportFee: transportEnabled ? spec.defaultFees.transportFee : 0,
            amount: spec.defaultFees.tuitionFee,
            frequency: 'Monthly',
          },
          authUser,
          auditAction: 'FEE_STRUCTURE_CREATED',
          actorName: session.name,
        });
        created += 1;
      }
      await load();
      notify(
        created > 0
          ? `Initialized pre-set fee structures for ${created} class(es) from Nursery to Class 12. You can edit any class anytime.`
          : 'All Nursery to Class 12 fee plans are already configured.',
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to initialize Nursery–12 fee matrix.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const demandGradeOptions = useMemo(() => {
    const map = new Map<string, { label: string; classId?: string }>();
    classes.forEach((c) => {
      const meta = splitClassAndSection({ className: c.payload?.name, section: c.payload?.section });
      if (meta.gradeLabel && !map.has(meta.gradeLabel.toLowerCase())) {
        map.set(meta.gradeLabel.toLowerCase(), { label: meta.gradeLabel, classId: c.id });
      }
    });
    students.forEach((s) => {
      const meta = splitClassAndSection(s.payload);
      if (meta.gradeLabel && !map.has(meta.gradeLabel.toLowerCase())) {
        map.set(meta.gradeLabel.toLowerCase(), { label: meta.gradeLabel, classId: s.payload?.classId });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [classes, students]);

  const demandSectionOptions = useMemo(() => {
    const secs = new Set<string>();
    classes.forEach((c) => {
      const meta = splitClassAndSection({ className: c.payload?.name, section: c.payload?.section });
      if (demandForm.classFilter && meta.gradeLabel.toLowerCase() !== demandForm.classFilter.toLowerCase()) return;
      if (meta.sectionLabel) secs.add(meta.sectionLabel);
    });
    students.forEach((s) => {
      const meta = splitClassAndSection(s.payload);
      if (demandForm.classFilter && meta.gradeLabel.toLowerCase() !== demandForm.classFilter.toLowerCase()) return;
      if (meta.sectionLabel) secs.add(meta.sectionLabel);
    });
    return Array.from(secs).sort((a, b) => a.localeCompare(b));
  }, [classes, students, demandForm.classFilter]);

  const studentFeeRoster = useMemo(
    () =>
      computeStudentFeeStatusesForDemand({
        students,
        fees,
        feeType: demandForm.feeType,
        demandTitle: demandForm.title,
        classFilter: demandForm.classFilter,
        sectionFilter: demandForm.sectionFilter,
      }),
    [students, fees, demandForm.feeType, demandForm.title, demandForm.classFilter, demandForm.sectionFilter],
  );

  // Automatically check unpaid / unreceived students and deselect already-paid students whenever roster or demand changes
  useEffect(() => {
    setSelectedStudentIds(getDefaultSelectedStudentIds(studentFeeRoster));
  }, [studentFeeRoster]);

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    if (!q) return studentFeeRoster;
    return studentFeeRoster.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.admissionNo.toLowerCase().includes(q) ||
        r.className.toLowerCase().includes(q),
    );
  }, [studentFeeRoster, rosterSearch]);

  function handleDemandTypeOrClassChange(nextFeeType: string, nextClass: string, nextSection: string) {
    const matchedClassOpt = demandGradeOptions.find((g) => g.label.toLowerCase() === nextClass.toLowerCase());
    const suggestedAmt = resolveFeeAmountForType({
      feeType: nextFeeType,
      gradeName: nextClass || 'Class 5',
      classId: matchedClassOpt?.classId || null,
      feeStructures: structures,
      hostelEnabled,
      transportEnabled,
    });
    const prefix = [nextClass, nextSection ? `Sec ${nextSection}` : ''].filter(Boolean).join(' ');
    const autoTitle = prefix ? `${prefix} — ${currentMonthLabel} ${nextFeeType}` : `${currentMonthLabel} — ${nextFeeType}`;
    setDemandForm((prev) => ({
      ...prev,
      feeType: nextFeeType,
      classFilter: nextClass,
      sectionFilter: nextSection,
      amount: suggestedAmt > 0 ? String(suggestedAmt) : prev.amount,
      title: demandTitleDirty ? prev.title : autoTitle,
    }));
  }

  async function createBulkOrSingleDemands(e: React.FormEvent) {
    e.preventDefault();
    const targets = studentFeeRoster.filter((row) => selectedStudentIds.includes(row.studentId));
    if (targets.length === 0) {
      notify('Select at least one unpaid student from the Class & Section list.', 'error');
      return;
    }
    const gross = Number(demandForm.amount) || 0;
    const discountRaw = Number(demandForm.discount) || 0;
    if (gross <= 0) {
      notify('Fee demand amount must be greater than zero.', 'error');
      return;
    }
    if (discountRaw < 0 || discountRaw > gross) {
      notify('Concession must be between ₹0 and total demand amount.', 'error');
      return;
    }
    const cleanTitle = demandForm.title.trim() || `${currentMonthLabel} — ${demandForm.feeType}`;
    // Only create demands for students who do not already have a matching active fee record for this exact demand
    const eligibleTargets = targets.filter((t) => {
      if (!t.matchedFeeDoc) return true;
      const existingTitle = String(t.matchedFeeDoc.payload?.title || '').trim().toLowerCase();
      return existingTitle !== cleanTitle.toLowerCase();
    });
    if (eligibleTargets.length === 0) {
      notify(
        `All ${targets.length} selected student(s) already have "${cleanTitle}" assigned. Click "Collect" on any pending row to record payment.`,
        'error',
      );
      return;
    }

    setBusy(true);
    try {
      const discount = Math.min(gross, discountRaw);
      const net = Math.max(0, gross - discount);
      let createdCount = 0;
      for (const row of eligibleTargets) {
        const stu = row.student;
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'fees',
          recordType: 'fee',
          status: net === 0 ? 'PAID' : 'PENDING',
          userEmail: stu.payload?.guardianEmail || null,
          payload: {
            studentId: stu.id,
            studentName: stu.payload?.name,
            admissionNo: stu.payload?.admissionNo,
            className: row.className,
            section: row.sectionLabel,
            guardianEmail: stu.payload?.guardianEmail || '',
            feeType: demandForm.feeType.trim() || 'Tuition Fee',
            title: cleanTitle,
            grossAmount: gross,
            discount,
            amount: net,
            paidAmount: 0,
            dueDate: demandForm.dueDate,
          },
          authUser,
          auditAction: 'FEE_DEMAND_CREATED',
          actorName: session.name,
        });
        createdCount += 1;
      }
      await load();
      const skipped = targets.length - createdCount;
      notify(
        skipped > 0
          ? `Fee demand "${cleanTitle}" sent to ${createdCount} student(s) (${skipped} already had this demand).`
          : `Fee demand "${cleanTitle}" sent to ${createdCount} student(s).`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to assign fee demands.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteFeeEntity() {
    if (!deleteFeeTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: deleteFeeTarget.subcollection,
        docId: deleteFeeTarget.doc.id,
        authUser,
        actorName: session.name,
      });
      setDeleteFeeTarget(null);
      await load();
      notify(`${deleteFeeTarget.label} deleted.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to delete record.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function collectPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!collectTarget) return;
    const paidBefore = Number(collectTarget.payload?.paidAmount || 0);
    const total = Number(collectTarget.payload?.amount || 0);
    const due = Math.max(0, total - paidBefore);
    const amt = Number(payAmount) || 0;
    if (amt <= 0 || amt > due) {
      notify(`Enter an amount between ₹1 and ₹${due}.`, 'error');
      return;
    }
    setBusy(true);
    try {
      const nextPaid = paidBefore + amt;
      const remainingAfter = Math.max(0, total - nextPaid);
      const nextStatus = nextPaid >= total ? 'PAID' : 'PARTIAL';
      const receiptNumber = `REC-${Date.now().toString().slice(-6)}`;
      const paymentDate = new Date().toISOString().slice(0, 10);
      const utrOrRef = payRef.trim() || 'Office Cash';

      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fees',
        docId: collectTarget.id,
        status: nextStatus,
        payloadPatch: { paidAmount: nextPaid, lastPaidAt: new Date().toISOString() },
        authUser,
        auditAction: 'FEE_COLLECTED',
        actorName: session.name,
      });

      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fee_receipts',
        recordType: 'fee_receipt',
        status: 'ISSUED',
        userEmail: collectTarget.payload?.guardianEmail || null,
        payload: {
          receiptNumber,
          feeId: collectTarget.id,
          studentId: collectTarget.payload?.studentId,
          studentName: collectTarget.payload?.studentName,
          admissionNo: collectTarget.payload?.admissionNo,
          className: collectTarget.payload?.className,
          feeType: collectTarget.payload?.feeType || 'Tuition Fee',
          feeTitle: collectTarget.payload?.title,
          totalAmount: total,
          paidBefore,
          amountPaid: amt,
          cumulativePaid: nextPaid,
          balanceRemaining: remainingAfter,
          paymentMode: payMode,
          utrOrRef,
          paymentDate,
          collectedBy: session.name,
        },
        authUser,
      });

      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'ledger_entries',
        recordType: 'ledger',
        status: 'POSTED',
        payload: {
          entryType: 'INCOME',
          category: collectTarget.payload?.feeType || 'Student Fees',
          reference: receiptNumber,
          amount: amt,
          description: `${collectTarget.payload?.title} — ${collectTarget.payload?.studentName}`,
          entryDate: paymentDate,
        },
        authUser,
      });

      if (collectTarget.payload?.guardianEmail) {
        await createNotification(authUser, {
          schoolId: session.schoolId,
          schoolName: session.schoolName,
          userEmail: collectTarget.payload.guardianEmail,
          title: `Fee Receipt ${receiptNumber}`,
          body: `Payment of ${formatMoney(amt)} received for ${collectTarget.payload?.studentName} (${collectTarget.payload?.title}). ${
            remainingAfter === 0 ? 'Fee settled in full.' : `Remaining balance: ${formatMoney(remainingAfter)}.`
          }`,
          category: 'FEE_RECEIPT',
          accessEmails: [collectTarget.payload.guardianEmail, session.authEmail],
        });
      }

      setReceiptPreview({
        receiptNumber,
        studentName: collectTarget.payload?.studentName || 'Student',
        admissionNo: collectTarget.payload?.admissionNo,
        className: collectTarget.payload?.className,
        feeTitle: collectTarget.payload?.title || 'School Fee',
        paymentDate,
        paymentMode: payMode,
        utrOrRef,
        totalAmount: total,
        paidBefore,
        paidNow: amt,
        cumulativePaid: nextPaid,
        balanceRemaining: remainingAfter,
        collectedBy: session.name,
      });

      setCollectTarget(null);
      setPayAmount('');
      setPayRef('');
      await load();
      notify(
        remainingAfter === 0
          ? `Full fee collected! Receipt ${receiptNumber} generated (No remaining dues).`
          : `Payment collected! Receipt ${receiptNumber} generated · Remaining due: ${formatMoney(remainingAfter)}.`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to record fee payment.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function requestRefund(e: React.FormEvent) {
    e.preventDefault();
    const rec = receipts.find((r) => r.id === refundForm.receiptId);
    if (!rec) return;
    const amt = Number(refundForm.amount) || 0;
    if (amt <= 0 || amt > Number(rec.payload?.amountPaid || 0)) {
      notify('Refund amount cannot exceed receipt payment.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fee_refunds',
        recordType: 'fee_refund',
        status: 'PENDING',
        payload: {
          receiptId: rec.id,
          receiptNumber: rec.payload?.receiptNumber,
          studentName: rec.payload?.studentName,
          amount: amt,
          reason: refundForm.reason.trim(),
          requestedByEmail: session.memberEmail,
          requestedByName: session.name,
        },
        authUser,
        auditAction: 'FEE_REFUND_REQUESTED',
        actorName: session.name,
      });
      setRefundModal(false);
      setRefundForm({ receiptId: '', amount: '', reason: '' });
      await load();
      notify('Refund request submitted for approval.');
    } catch (err: any) {
      notify(err?.message || 'Unable to submit refund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function advanceRefund(rf: SchoolEntityDoc<any>, action: 'APPROVED' | 'REJECTED' | 'PAID') {
    if (action === 'APPROVED' && rf.payload?.requestedByEmail === session.memberEmail && !session.isPlatformOwner) {
      notify('Separation of duties: requester cannot approve their own refund.', 'error');
      return;
    }
    if (action === 'PAID' && (rf.payload?.requestedByEmail === session.memberEmail || rf.payload?.approvedByEmail === session.memberEmail) && !session.isPlatformOwner) {
      notify('Separation of duties: payer must be distinct from requester and approver.', 'error');
      return;
    }
    setBusy(true);
    try {
      const patch: Record<string, any> =
        action === 'PAID'
          ? { paidByEmail: session.memberEmail, paidByName: session.name, paidAt: new Date().toISOString() }
          : { approvedByEmail: session.memberEmail, approvedByName: session.name, reviewedAt: new Date().toISOString() };
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fee_refunds',
        docId: rf.id,
        status: action,
        payloadPatch: patch,
        authUser,
        auditAction: `FEE_REFUND_${action}`,
        actorName: session.name,
      });
      if (action === 'PAID') {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'ledger_entries',
          recordType: 'ledger',
          status: 'POSTED',
          payload: {
            entryType: 'EXPENSE',
            category: 'Fee Refund',
            reference: rf.payload?.receiptNumber,
            amount: Number(rf.payload?.amount || 0),
            description: `Refund for ${rf.payload?.studentName}`,
            entryDate: new Date().toISOString().slice(0, 10),
          },
          authUser,
        });
      }
      await load();
      notify(`Refund marked ${action.toLowerCase()}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to update refund workflow.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const defaulters = useMemo(
    () => fees.filter((f) => Number(f.payload?.amount || 0) > Number(f.payload?.paidAmount || 0)),
    [fees],
  );

  const feeClassOptions = useMemo(
    () =>
      Array.from(new Set(fees.map((f) => String(f.payload?.className || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [fees],
  );

  const feeClassOptions = useMemo(
    () =>
      Array.from(new Set(fees.map((f) => String(f.payload?.className || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [fees],
  );

  const feeTypeFilterOptions = useMemo(
    () =>
      Array.from(new Set(fees.map((f) => String(f.payload?.feeType || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [fees],
  );

  const filteredDemands = useMemo(
    () =>
      fees.filter((f) => {
        if (demandStatusFilter && (f.status || 'PENDING') !== demandStatusFilter) return false;
        if (demandClassFilter && String(f.payload?.className || '').trim() !== demandClassFilter) return false;
        if (demandTypeFilter && String(f.payload?.feeType || '').trim() !== demandTypeFilter) return false;
        return true;
      }),
    [fees, demandStatusFilter, demandClassFilter, demandTypeFilter],
  );

  const filteredReceipts = useMemo(
    () =>
      receipts.filter((r) => {
        if (receiptModeFilter && String(r.payload?.paymentMode || '') !== receiptModeFilter) return false;
        return true;
      }),
    [receipts, receiptModeFilter],
  );

  const filteredRefunds = useMemo(
    () =>
      refunds.filter((r) => {
        if (refundStatusFilter && (r.status || 'PENDING') !== refundStatusFilter) return false;
        return true;
      }),
    [refunds, refundStatusFilter],
  );

  const filteredDefaulters = useMemo(
    () =>
      defaulters.filter((d) => {
        if (defaulterClassFilter && String(d.payload?.className || '').trim() !== defaulterClassFilter) return false;
        return true;
      }),
    [defaulters, defaulterClassFilter],
  );

  const paidRosterCount = studentFeeRoster.filter((r) => r.status === 'PAID').length;
  const unpaidRosterCount = studentFeeRoster.length - paidRosterCount;

  return (
    <div className="space-y-4">
      {title && (
        <div className="erp-glass rounded-2xl px-4 py-3 flex items-center justify-between gap-2">
          <h3 className={`text-base font-bold ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>{title}</h3>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {[
          ['demands', 'Tuition & Fee Demands'],
          ['structures', 'Class Fee Structures'],
          ['receipts', `Receipts & PDF (${receipts.length})`],
          ['refunds', 'Refund Workflow'],
          ['defaulters', `Defaulters (${defaulters.length})`],
        ].map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setSubTab(k as any)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
              subTab === k
                ? 'bg-gradient-to-r from-[#0ba7ff] to-[#6f46f5] text-white shadow-sm'
                : theme === 'light'
                  ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  : 'border border-[#274d83] bg-[#081530] text-slate-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'demands' && (
        <div className="space-y-4">
          {/* Top Manageable Tuition & Bulk Class/Section Demand Builder */}
          <form onSubmit={createBulkOrSingleDemands} className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className={`text-base font-bold ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
                  Assign Tuition / Fee Demand (Class &amp; Section Wise)
                </h3>
                <p className={`text-xs mt-0.5 ${theme === 'light' ? 'text-slate-600' : 'text-slate-400'}`}>
                  Select a Fee Type (like Tuition Fee or add your own custom type), Class &amp; Section. Students whose fee is already paid stay deselected automatically; unpaid students stay checked.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className={theme === 'light' ? 'text-slate-700' : 'text-slate-300'}>
                  In Filter: <b>{studentFeeRoster.length}</b> ·
                </span>
                <span className={theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}>
                  Paid (Unchecked): <b>{paidRosterCount}</b> ·
                </span>
                <span className={theme === 'light' ? 'text-amber-700' : 'text-amber-300'}>
                  Unpaid / Pending: <b>{unpaidRosterCount}</b>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="lg:col-span-1">
                <FeeTypeDropdown
                  schoolId={session.schoolId}
                  label="Fee Type *"
                  value={demandForm.feeType}
                  onChange={(nextType) =>
                    handleDemandTypeOrClassChange(nextType, demandForm.classFilter, demandForm.sectionFilter)
                  }
                />
              </div>
              <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="font-semibold">Select Class</span>
                <select
                  className="erp-input"
                  value={demandForm.classFilter}
                  onChange={(e) => handleDemandTypeOrClassChange(demandForm.feeType, e.target.value, '')}
                >
                  <option value="">All Classes</option>
                  {demandGradeOptions.map((g) => (
                    <option key={g.label} value={g.label}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="font-semibold">Select Section</span>
                <select
                  className="erp-input"
                  value={demandForm.sectionFilter}
                  onChange={(e) =>
                    handleDemandTypeOrClassChange(demandForm.feeType, demandForm.classFilter, e.target.value)
                  }
                >
                  <option value="">All Sections</option>
                  {demandSectionOptions.map((sec) => (
                    <option key={sec} value={sec}>
                      Section {sec}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`block text-xs space-y-1 lg:col-span-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="font-semibold">Fee Demand Title *</span>
                <input
                  className="erp-input"
                  required
                  placeholder="e.g. December 2026 — Tuition Fee"
                  value={demandForm.title}
                  onChange={(e) => {
                    setDemandTitleDirty(true);
                    setDemandForm({ ...demandForm, title: e.target.value });
                  }}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                  <span className="font-semibold">Amount (₹) *</span>
                  <input
                    type="number"
                    min={1}
                    className="erp-input"
                    required
                    value={demandForm.amount}
                    onChange={(e) => setDemandForm({ ...demandForm, amount: e.target.value })}
                  />
                </label>
                <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                  <span className="font-semibold">Concession</span>
                  <input
                    type="number"
                    min={0}
                    className="erp-input"
                    value={demandForm.discount}
                    onChange={(e) => setDemandForm({ ...demandForm, discount: e.target.value })}
                  />
                </label>
              </div>
              <div className={`text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="block font-semibold">Due Date</span>
                <IndianDateInput
                  value={demandForm.dueDate}
                  onChange={(val) => setDemandForm({ ...demandForm, dueDate: val })}
                  ariaLabel="Fee due date"
                />
              </div>
            </div>

            {/* Class & Section Student Checklist */}
            <div
              className={`rounded-xl border p-3 space-y-2.5 ${
                theme === 'light' ? 'border-slate-200 bg-slate-50/70' : 'border-[#22467c] bg-[#07142e]/80'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={rosterSearch}
                    onChange={(e) => setRosterSearch(e.target.value)}
                    placeholder="Search student in this class/section…"
                    className="erp-input !pl-8 !py-1.5 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedStudentIds(getDefaultSelectedStudentIds(studentFeeRoster))}
                    className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                  >
                    Select Unpaid Only ({unpaidRosterCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedStudentIds(studentFeeRoster.map((r) => r.studentId))}
                    className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedStudentIds([])}
                    className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                  >
                    Clear
                  </button>
                  <button
                    type="submit"
                    disabled={busy || selectedStudentIds.length === 0}
                    className="erp-btn-primary text-xs !py-1.5 !px-3.5 whitespace-nowrap"
                  >
                    Assign Fee Demand ({selectedStudentIds.length})
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-lg border border-inherit">
                <table className="w-full text-xs text-left">
                  <thead
                    className={`sticky top-0 z-10 ${
                      theme === 'light'
                        ? 'bg-slate-100 text-slate-700 border-b border-slate-200'
                        : 'bg-[#0b1f48] text-slate-300 border-b border-[#214275]'
                    }`}
                  >
                    <tr>
                      <th className="py-2 px-3 w-10">Pick</th>
                      <th className="py-2 px-3">Student</th>
                      <th className="py-2 px-3">Class &amp; Section</th>
                      <th className="py-2 px-3">Fee Status</th>
                      <th className="py-2 px-3 text-right">Paid / Balance</th>
                      <th className="py-2 px-3 text-right">Quick Action</th>
                    </tr>
                  </thead>
                  <tbody className={theme === 'light' ? 'divide-y divide-slate-200 bg-white' : 'divide-y divide-[#1b3664]'}>
                    {filteredRoster.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-400">
                          No active students found in the selected Class &amp; Section.
                        </td>
                      </tr>
                    ) : (
                      filteredRoster.map((row) => {
                        const checked = selectedStudentIds.includes(row.studentId);
                        return (
                          <tr
                            key={row.studentId}
                            className={
                              checked
                                ? theme === 'light'
                                  ? 'bg-sky-50/70'
                                  : 'bg-cyan-500/10'
                                : theme === 'light'
                                  ? 'hover:bg-slate-50'
                                  : 'hover:bg-[#0d2148]/60'
                            }
                          >
                            <td className="py-2 px-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                aria-label={`Select ${row.studentName}`}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedStudentIds((prev) =>
                                      prev.includes(row.studentId) ? prev : [...prev, row.studentId],
                                    );
                                  } else {
                                    setSelectedStudentIds((prev) => prev.filter((id) => id !== row.studentId));
                                  }
                                }}
                                className="w-4 h-4 rounded accent-sky-600 cursor-pointer"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <p className={`font-bold ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
                                {row.studentName}
                              </p>
                              <p className="text-[11px] text-slate-400">{row.admissionNo || 'No Adm#'}</p>
                            </td>
                            <td className="py-2 px-3">
                              <span className={theme === 'light' ? 'text-slate-700' : 'text-slate-200'}>
                                {row.className}
                              </span>
                            </td>
                            <td className="py-2 px-3">
                              {row.status === 'NOT_ASSIGNED' ? (
                                <span
                                  className={`text-[11px] font-semibold ${
                                    theme === 'light' ? 'text-slate-600' : 'text-slate-400'
                                  }`}
                                >
                                  Not Assigned Yet
                                </span>
                              ) : (
                                <StatusBadge status={row.status} />
                              )}
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums">
                              {row.matchedFeeDoc ? (
                                <div>
                                  <span className={theme === 'light' ? 'text-emerald-700 font-semibold' : 'text-emerald-300 font-semibold'}>
                                    Paid {formatMoney(row.paidAmount)}
                                  </span>
                                  {row.remainingAmount > 0 ? (
                                    <p className={`text-[11px] font-bold ${theme === 'light' ? 'text-rose-700' : 'text-rose-300'}`}>
                                      Due: {formatMoney(row.remainingAmount)}
                                    </p>
                                  ) : (
                                    <p className={`text-[11px] ${theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}`}>
                                      Settled
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right">
                              {row.matchedFeeDoc && row.remainingAmount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCollectTarget(row.matchedFeeDoc);
                                    setPayAmount(String(row.remainingAmount));
                                  }}
                                  className="erp-btn-primary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                                >
                                  Collect Fee
                                </button>
                              ) : row.status === 'PAID' ? (
                                <span className={`text-[11px] font-semibold ${theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}`}>
                                  Received
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-400">Ready</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </form>

          {/* All Assigned Fee Demands Ledger */}
          <div className="erp-glass rounded-2xl p-4 sm:p-5">
            <DataTable
              data={filteredDemands}
              rowKey={(r) => r.id}
              searchPlaceholder="Search student, class, fee title…"
              onRowClick={(r) => {
                const paidAmt = Number(r.payload?.paidAmount || 0);
                const rem = Math.max(0, Number(r.payload?.amount || 0) - paidAmt);
                if (rem > 0) {
                  setCollectTarget(r);
                  setPayAmount(String(rem));
                }
              }}
              filters={
                <>
                  <FilterSelect
                    label="Filter fee demands by status"
                    value={demandStatusFilter}
                    onChange={setDemandStatusFilter}
                    options={[
                      { value: '', label: 'All Statuses' },
                      { value: 'PENDING', label: 'Pending' },
                      { value: 'PARTIAL', label: 'Partial' },
                      { value: 'PAID', label: 'Paid' },
                    ]}
                  />
                  {feeClassOptions.length > 0 && (
                    <FilterSelect
                      label="Filter fee demands by class"
                      value={demandClassFilter}
                      onChange={setDemandClassFilter}
                      options={[
                        { value: '', label: 'All Classes' },
                        ...feeClassOptions.map((c) => ({ value: c, label: c })),
                      ]}
                    />
                  )}
                  {feeTypeFilterOptions.length > 0 && (
                    <FilterSelect
                      label="Filter fee demands by fee type"
                      value={demandTypeFilter}
                      onChange={setDemandTypeFilter}
                      options={[
                        { value: '', label: 'All Fee Types' },
                        ...feeTypeFilterOptions.map((t) => ({ value: t, label: t })),
                      ]}
                    />
                  )}
                  <ClearFiltersButton
                    activeCount={(demandStatusFilter ? 1 : 0) + (demandClassFilter ? 1 : 0) + (demandTypeFilter ? 1 : 0)}
                    onClick={() => {
                      setDemandStatusFilter('');
                      setDemandClassFilter('');
                      setDemandTypeFilter('');
                    }}
                  />
                </>
              }
              columns={[
                { key: 'stu', header: 'Student', render: (r) => <div><b>{r.payload?.studentName}</b><p className="text-[11px] text-slate-400">{r.payload?.className}</p></div> },
                {
                  key: 'title',
                  header: 'Fee Type & Title',
                  render: (r) => (
                    <div>
                      <p className="font-medium">{r.payload?.title}</p>
                      {r.payload?.feeType && (
                        <p className="text-[11px] text-slate-400">{r.payload.feeType}</p>
                      )}
                    </div>
                  ),
                },
                { key: 'net', header: 'Total Due', render: (r) => <span className="tabular-nums">{formatMoney(r.payload?.amount)}</span> },
                {
                  key: 'paid',
                  header: 'Paid / Remaining',
                  render: (r) => {
                    const paid = Number(r.payload?.paidAmount || 0);
                    const rem = Math.max(0, Number(r.payload?.amount || 0) - paid);
                    return (
                      <div className="tabular-nums">
                        <span className={theme === 'light' ? 'text-emerald-700 font-semibold' : 'text-emerald-300 font-semibold'}>
                          {formatMoney(paid)}
                        </span>
                        {rem > 0 ? (
                          <p className={`text-[11px] font-semibold ${theme === 'light' ? 'text-rose-700' : 'text-rose-300'}`}>
                            Bal: {formatMoney(rem)}
                          </p>
                        ) : (
                          <p className={`text-[11px] ${theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}`}>
                            Paid in Full
                          </p>
                        )}
                      </div>
                    );
                  },
                },
                { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'PENDING'} /> },
                {
                  key: 'act',
                  header: 'Action',
                  render: (r) => {
                    const paidAmt = Number(r.payload?.paidAmount || 0);
                    const rem = Math.max(0, Number(r.payload?.amount || 0) - paidAmt);
                    return (
                      <div className="flex items-center justify-end gap-2">
                        {rem > 0 ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCollectTarget(r);
                              setPayAmount(String(rem));
                            }}
                            className="erp-btn-primary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                          >
                            Collect
                          </button>
                        ) : (
                          <span className={`text-xs font-semibold ${theme === 'light' ? 'text-emerald-700' : 'text-emerald-400'}`}>
                            Settled
                          </span>
                        )}
                        <KebabActionMenu
                          ariaLabel={`Actions for fee ${r.payload?.studentName || ''}`}
                          items={[
                            {
                              key: 'collect',
                              label: 'Collect Payment',
                              variant: 'accent',
                              hidden: rem <= 0,
                              onClick: () => {
                                setCollectTarget(r);
                                setPayAmount(String(rem));
                              },
                            },
                            {
                              key: 'delete',
                              label: 'Delete Unpaid Fee',
                              variant: 'danger',
                              hidden: paidAmt !== 0,
                              onClick: () =>
                                setDeleteFeeTarget({
                                  subcollection: 'fees',
                                  doc: r,
                                  label: `Fee demand for ${r.payload?.studentName}`,
                                }),
                            },
                          ]}
                        />
                      </div>
                    );
                  },
                },
              ]}
            />
          </div>
        </div>
      )}

      {subTab === 'structures' && (() => {
        const selectedMeta = resolveSelectedClassMeta(structForm.classSelection);
        const filteredStructures = structures.filter((s) => {
          if (structClassFilter) {
            const gKey = String(s.payload?.gradeKey || normalizeGradeKey(s.payload?.className || ''));
            if (gKey !== structClassFilter && s.payload?.classId !== structClassFilter) return false;
          }
          if (structFreqFilter && String(s.payload?.frequency || 'Monthly') !== structFreqFilter) return false;
          return true;
        });
        return (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <form onSubmit={saveStructure} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-white">
                  {editingStructure ? 'Edit Class Fee Setup' : 'Configure Class Fees'}
                </h3>
                <div className="inline-flex rounded-lg border border-[#274d83] p-0.5 bg-[#081530] text-[11px]">
                  <button
                    type="button"
                    onClick={() => setStructMode('package')}
                    className={`px-2 py-1 rounded-md font-semibold ${structMode === 'package' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                  >
                    Class Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => setStructMode('head')}
                    className={`px-2 py-1 rounded-md font-semibold ${structMode === 'head' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                  >
                    Single Head
                  </button>
                </div>
              </div>

              <div className="block text-xs text-slate-300 space-y-1">
                <span>Target Class (Nursery – Class 12) *</span>
                <SearchableSelect
                  value={structForm.classSelection}
                  placeholder="All Classes (School Default)"
                  emptyOptionLabel="All Classes (School Default)"
                  searchPlaceholder="Search class…"
                  options={mergedClassOptions.map((opt) => ({
                    value: opt.value,
                    label: `${opt.gradeName}${opt.section && opt.existingClassId ? ` (${opt.section})` : ''}`,
                    subLabel: opt.existingClassId ? 'Configured' : 'Standard',
                  }))}
                  onChange={handleSelectStructureClass}
                />
              </div>

              {selectedMeta.isSenior && (
                <div className="block text-xs text-slate-300 space-y-1">
                  <span>Stream (Class 11 / 12)</span>
                  <SearchableSelect
                    value={structForm.streamKey}
                    placeholder="All Streams (Common Class Fee)"
                    emptyOptionLabel="All Streams (Common Class Fee)"
                    searchPlaceholder="Search stream…"
                    options={SENIOR_STREAMS.map((st) => ({ value: st.key, label: st.label }))}
                    onChange={(nextKey) => {
                      const sOpt = getStreamOption(nextKey);
                      setStructForm((prev) => ({
                        ...prev,
                        streamKey: nextKey,
                        title: editingStructure
                          ? prev.title
                          : `${selectedMeta.className}${sOpt ? ` (${sOpt.shortLabel})` : ''} Fee Plan`,
                      }));
                    }}
                  />
                </div>
              )}

              <label className="block text-xs text-slate-300 space-y-1">
                <span>Plan / Fee Title *</span>
                <input
                  className="erp-input"
                  required
                  placeholder={structMode === 'package' ? 'e.g. Class 12 Biology Fee Plan' : 'e.g. Annual Sports & Activity Fee'}
                  value={structForm.title}
                  onChange={(e) => setStructForm({ ...structForm, title: e.target.value })}
                />
              </label>

              {structMode === 'package' ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block text-xs text-slate-300 space-y-1">
                      <span>Admission Fee (₹)</span>
                      <input
                        type="number"
                        min={0}
                        className="erp-input"
                        value={structForm.admissionFee}
                        onChange={(e) => setStructForm({ ...structForm, admissionFee: e.target.value })}
                      />
                    </label>
                    <label className="block text-xs text-slate-300 space-y-1">
                      <span>Tuition Fee (₹)</span>
                      <input
                        type="number"
                        min={0}
                        className="erp-input"
                        value={structForm.tuitionFee}
                        onChange={(e) => setStructForm({ ...structForm, tuitionFee: e.target.value })}
                      />
                    </label>
                    <label className="block text-xs text-slate-300 space-y-1">
                      <span>Lab / Activity Fee (₹)</span>
                      <input
                        type="number"
                        min={0}
                        className="erp-input"
                        value={structForm.examLabFee}
                        onChange={(e) => setStructForm({ ...structForm, examLabFee: e.target.value })}
                      />
                    </label>
                    <label className="block text-xs text-slate-300 space-y-1">
                      <span>Tuition Frequency</span>
                      <select
                        className="erp-input"
                        value={structForm.frequency}
                        onChange={(e) => setStructForm({ ...structForm, frequency: e.target.value })}
                      >
                        <option>Monthly</option>
                        <option>Quarterly</option>
                        <option>Annual</option>
                        <option>One-Time</option>
                      </select>
                    </label>
                    {hostelEnabled && (
                      <label className="block text-xs text-slate-300 space-y-1">
                        <span>Default Hostel (₹/mo)</span>
                        <input
                          type="number"
                          min={0}
                          className="erp-input"
                          value={structForm.hostelFee}
                          onChange={(e) => setStructForm({ ...structForm, hostelFee: e.target.value })}
                        />
                      </label>
                    )}
                    {transportEnabled && (
                      <label className="block text-xs text-slate-300 space-y-1">
                        <span>Default Transport (₹/mo)</span>
                        <input
                          type="number"
                          min={0}
                          className="erp-input"
                          value={structForm.transportFee}
                          onChange={(e) => setStructForm({ ...structForm, transportFee: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                  <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/5 px-3 py-2 text-[11px] text-slate-300 flex items-center justify-between">
                    <span>Base Admission + Tuition + Lab</span>
                    <b className="text-cyan-300 tabular-nums">
                      {formatMoney(
                        (Number(structForm.admissionFee) || 0) +
                          (Number(structForm.tuitionFee) || 0) +
                          (Number(structForm.examLabFee) || 0),
                      )}
                    </b>
                  </div>
                </>
              ) : (
                <>
                  <FeeTypeDropdown
                    schoolId={session.schoolId}
                    label="Fee Type / Category *"
                    value={structForm.category || 'Tuition Fee'}
                    onChange={(nextCat) =>
                      setStructForm((prev) => ({
                        ...prev,
                        category: nextCat,
                        title: editingStructure ? prev.title : prev.title || nextCat,
                      }))
                    }
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min={1}
                      className="erp-input"
                      required
                      placeholder="Amount ₹"
                      value={structForm.amount}
                      onChange={(e) => setStructForm({ ...structForm, amount: e.target.value })}
                    />
                    <select
                      className="erp-input"
                      value={structForm.frequency}
                      onChange={(e) => setStructForm({ ...structForm, frequency: e.target.value })}
                    >
                      <option>Monthly</option>
                      <option>Quarterly</option>
                      <option>Annual</option>
                      <option>One-Time</option>
                    </select>
                  </div>
                </>
              )}

              <div className="flex gap-2">
                {editingStructure && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingStructure(null);
                      setStructMode('package');
                      setStructForm(emptyStructForm);
                    }}
                    className="erp-btn-secondary flex-1"
                  >
                    Cancel
                  </button>
                )}
                <button type="submit" disabled={busy} className="erp-btn-primary flex-1">
                  {editingStructure ? 'Update Fee Plan' : 'Save Fee Structure'}
                </button>
              </div>
            </form>

            <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
              <DataTable
                data={filteredStructures}
                rowKey={(r) => r.id}
                searchPlaceholder="Search class or fee plan…"
                filters={
                  <>
                    <FilterSelect
                      label="Filter fee structures by class"
                      value={structClassFilter}
                      onChange={setStructClassFilter}
                      options={[
                        { value: '', label: 'All Classes (Nursery–12)' },
                        ...STANDARD_CLASS_CATALOG.map((c) => ({ value: c.key, label: c.name })),
                      ]}
                    />
                    <FilterSelect
                      label="Filter fee structures by frequency"
                      value={structFreqFilter}
                      onChange={setStructFreqFilter}
                      options={[
                        { value: '', label: 'All Frequencies' },
                        { value: 'Monthly', label: 'Monthly' },
                        { value: 'Quarterly', label: 'Quarterly' },
                        { value: 'Annual', label: 'Annual' },
                        { value: 'One-Time', label: 'One-Time' },
                      ]}
                    />
                    <ClearFiltersButton
                      activeCount={(structClassFilter ? 1 : 0) + (structFreqFilter ? 1 : 0)}
                      onClick={() => {
                        setStructClassFilter('');
                        setStructFreqFilter('');
                      }}
                    />
                  </>
                }
                actions={
                  <button
                    type="button"
                    disabled={busy}
                    onClick={initializeStandardFeeMatrix}
                    className="erp-btn-secondary text-xs"
                  >
                    <Plus className="w-3.5 h-3.5" /> Initialize Nursery–12 Fees
                  </button>
                }
                columns={[
                  {
                    key: 'cls',
                    header: 'Class & Stream',
                    sortValue: (r) => r.payload?.className || '',
                    render: (r) => (
                      <div>
                        <b className="text-white">{r.payload?.className || 'All Classes'}</b>
                        {r.payload?.streamLabel && (
                          <p className="text-[11px] text-cyan-300">{r.payload.streamLabel}</p>
                        )}
                        <p className="text-[11px] text-slate-400">{r.payload?.title}</p>
                      </div>
                    ),
                  },
                  {
                    key: 'adm',
                    header: 'Admission',
                    render: (r) =>
                      r.payload?.isClassPackage ? (
                        <span className="tabular-nums text-xs">{formatMoney(r.payload?.admissionFee || 0)}</span>
                      ) : (
                        <span className="text-xs text-slate-400">{r.payload?.category}</span>
                      ),
                  },
                  {
                    key: 'tui',
                    header: 'Tuition / Head',
                    render: (r) => (
                      <div>
                        <span className="tabular-nums font-semibold text-white">
                          {formatMoney(r.payload?.isClassPackage ? r.payload?.tuitionFee : r.payload?.amount)}
                        </span>
                        <p className="text-[10px] text-slate-400">{r.payload?.frequency || 'Monthly'}</p>
                      </div>
                    ),
                  },
                  {
                    key: 'fac',
                    header: ['Lab', hostelEnabled ? 'Hostel' : '', transportEnabled ? 'Bus' : ''].filter(Boolean).join(' / '),
                    render: (r) =>
                      r.payload?.isClassPackage ? (
                        <div className="text-[11px] text-slate-300 space-y-0.5 tabular-nums">
                          <p>Lab/Activity: {formatMoney(r.payload?.examLabFee || 0)}</p>
                          {(hostelEnabled || transportEnabled) && (
                            <p className="text-violet-300">
                              {[
                                hostelEnabled ? `Hostel: ${formatMoney(r.payload?.hostelFee || 0)}` : '',
                                transportEnabled ? `Bus: ${formatMoney(r.payload?.transportFee || 0)}` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">Single head</span>
                      ),
                  },
                  {
                    key: 'act',
                    header: 'Actions',
                    render: (r) => (
                      <KebabActionMenu
                        ariaLabel={`Actions for structure ${r.payload?.title || ''}`}
                        items={[
                          {
                            key: 'edit',
                            label: 'Edit Fee Structure',
                            variant: 'accent',
                            onClick: () => {
                              setEditingStructure(r);
                              const isPkg = Boolean(r.payload?.isClassPackage);
                              setStructMode(isPkg ? 'package' : 'head');
                              const cSel = r.payload?.classId
                                ? r.payload.classId
                                : r.payload?.gradeKey
                                  ? `catalog:${r.payload.gradeKey}`
                                  : '';
                              setStructForm({
                                title: r.payload?.title || '',
                                category: r.payload?.category || 'Tuition',
                                classSelection: cSel,
                                streamKey: r.payload?.streamKey || '',
                                admissionFee: String(r.payload?.admissionFee ?? '6000'),
                                tuitionFee: String(r.payload?.tuitionFee ?? r.payload?.amount ?? '3500'),
                                examLabFee: String(r.payload?.examLabFee ?? '800'),
                                hostelFee: String(r.payload?.hostelFee ?? '4500'),
                                transportFee: String(r.payload?.transportFee ?? '1500'),
                                amount: String(r.payload?.amount || ''),
                                frequency: r.payload?.frequency || 'Monthly',
                              });
                            },
                          },
                          {
                            key: 'delete',
                            label: 'Delete Fee Structure',
                            variant: 'danger',
                            onClick: () =>
                              setDeleteFeeTarget({
                                subcollection: 'fee_structures',
                                doc: r,
                                label: `Structure ${r.payload?.title}`,
                              }),
                          },
                        ]}
                      />
                    ),
                  },
                ]}
              />
            </div>
          </div>
        );
      })()}

      {subTab === 'receipts' && (
        <div className="erp-glass rounded-2xl p-4 sm:p-5">
          <DataTable
            data={filteredReceipts}
            rowKey={(r) => r.id}
            searchPlaceholder="Search receipt no, student, reference…"
            filters={
              <>
                <FilterSelect
                  label="Filter receipts by payment mode"
                  value={receiptModeFilter}
                  onChange={setReceiptModeFilter}
                  options={[
                    { value: '', label: 'All Payment Modes' },
                    { value: 'UPI', label: 'UPI' },
                    { value: 'Cash', label: 'Cash' },
                    { value: 'Bank Transfer', label: 'Bank Transfer' },
                    { value: 'Cheque', label: 'Cheque' },
                  ]}
                />
                <ClearFiltersButton
                  activeCount={receiptModeFilter ? 1 : 0}
                  onClick={() => setReceiptModeFilter('')}
                />
              </>
            }
            actions={
              <button type="button" onClick={() => setRefundModal(true)} className="erp-btn-secondary text-xs">
                Request Refund
              </button>
            }
            columns={[
              { key: 'no', header: 'Receipt #', render: (r) => <span className={`font-mono font-semibold ${theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}`}>{r.payload?.receiptNumber}</span> },
              { key: 'stu', header: 'Student', render: (r) => <div><b>{r.payload?.studentName}</b><p className="text-[11px] text-slate-400">{r.payload?.className}</p></div> },
              { key: 'fee', header: 'Fee', render: (r) => r.payload?.feeTitle },
              {
                key: 'amt',
                header: 'Paid / Remaining',
                render: (r) => {
                  const rem = Math.max(0, Number(r.payload?.balanceRemaining || 0));
                  return (
                    <div className="tabular-nums">
                      <span className={theme === 'light' ? 'text-emerald-700 font-semibold' : 'text-emerald-300 font-semibold'}>
                        {formatMoney(r.payload?.amountPaid)}
                      </span>
                      <p className={`text-[11px] ${rem > 0 ? (theme === 'light' ? 'text-amber-700' : 'text-amber-300') : (theme === 'light' ? 'text-emerald-700' : 'text-emerald-300')}`}>
                        {rem > 0 ? `Bal: ${formatMoney(rem)}` : 'Paid in Full'}
                      </p>
                    </div>
                  );
                },
              },
              { key: 'mode', header: 'Mode / Ref', render: (r) => `${r.payload?.paymentMode} · ${r.payload?.utrOrRef}` },
              {
                key: 'pdf',
                header: 'Actions',
                render: (r) => {
                  const receiptData = {
                    receiptNumber: r.payload?.receiptNumber,
                    studentName: r.payload?.studentName,
                    admissionNo: r.payload?.admissionNo,
                    className: r.payload?.className,
                    feeTitle: r.payload?.feeTitle,
                    paymentDate: r.payload?.paymentDate,
                    paymentMode: r.payload?.paymentMode,
                    utrOrRef: r.payload?.utrOrRef,
                    totalAmount: Number(r.payload?.totalAmount || 0),
                    paidBefore: Number(r.payload?.paidBefore ?? Math.max(0, Number(r.payload?.totalAmount || 0) - Number(r.payload?.balanceRemaining || 0) - Number(r.payload?.amountPaid || 0))),
                    paidNow: Number(r.payload?.amountPaid || 0),
                    cumulativePaid: Number(r.payload?.cumulativePaid ?? Math.max(0, Number(r.payload?.totalAmount || 0) - Number(r.payload?.balanceRemaining || 0))),
                    balanceRemaining: Number(r.payload?.balanceRemaining || 0),
                    collectedBy: r.payload?.collectedBy,
                  };
                  return (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setReceiptPreview(receiptData)}
                        className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          generateFeeReceiptPdf({
                            schoolName: session.schoolName,
                            ...receiptData,
                          })
                        }
                        className="erp-btn-secondary text-[11px] !py-1 !px-2.5 whitespace-nowrap"
                      >
                        <FileText className="w-3.5 h-3.5" /> PDF
                      </button>
                    </div>
                  );
                },
              },
            ]}
          />
        </div>
      )}

      {subTab === 'refunds' && (
        <div className="erp-glass rounded-2xl p-4 sm:p-5">
          <DataTable
            data={filteredRefunds}
            rowKey={(r) => r.id}
            searchPlaceholder="Search receipt no, student, reason…"
            filters={
              <>
                <FilterSelect
                  label="Filter refunds by status"
                  value={refundStatusFilter}
                  onChange={setRefundStatusFilter}
                  options={[
                    { value: '', label: 'All Statuses' },
                    { value: 'PENDING', label: 'Pending' },
                    { value: 'APPROVED', label: 'Approved' },
                    { value: 'PAID', label: 'Paid' },
                    { value: 'REJECTED', label: 'Rejected' },
                  ]}
                />
                <ClearFiltersButton
                  activeCount={refundStatusFilter ? 1 : 0}
                  onClick={() => setRefundStatusFilter('')}
                />
              </>
            }
            actions={
              <button type="button" onClick={() => setRefundModal(true)} className="erp-btn-primary text-xs">
                <Plus className="w-4 h-4" /> New Refund Request
              </button>
            }
            columns={[
              { key: 'rc', header: 'Receipt #', render: (r) => <span className="font-mono text-cyan-300">{r.payload?.receiptNumber}</span> },
              { key: 'stu', header: 'Student', render: (r) => r.payload?.studentName },
              { key: 'amt', header: 'Amount', render: (r) => formatMoney(r.payload?.amount) },
              { key: 'reason', header: 'Reason', render: (r) => r.payload?.reason },
              { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'PENDING'} /> },
              {
                key: 'act',
                header: 'Workflow',
                render: (r) => (
                  <div className="flex gap-1.5">
                    {r.status === 'PENDING' && (
                      <>
                        <button type="button" disabled={busy} onClick={() => advanceRefund(r, 'APPROVED')} className="erp-btn-primary text-[11px] !py-1 !px-2.5">Approve</button>
                        <button type="button" disabled={busy} onClick={() => advanceRefund(r, 'REJECTED')} className="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 text-[11px]">Reject</button>
                      </>
                    )}
                    {r.status === 'APPROVED' && (
                      <button type="button" disabled={busy} onClick={() => advanceRefund(r, 'PAID')} className="erp-btn-primary text-[11px] !py-1 !px-2.5">Pay Refund</button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {subTab === 'defaulters' && (
        <div className="erp-glass rounded-2xl p-4 sm:p-5">
          <DataTable
            data={filteredDefaulters}
            rowKey={(r) => r.id}
            searchPlaceholder="Search defaulter student, class, fee…"
            filters={
              <>
                {feeClassOptions.length > 0 && (
                  <FilterSelect
                    label="Filter defaulters by class"
                    value={defaulterClassFilter}
                    onChange={setDefaulterClassFilter}
                    options={[
                      { value: '', label: 'All Classes' },
                      ...feeClassOptions.map((c) => ({ value: c, label: c })),
                    ]}
                  />
                )}
                <ClearFiltersButton
                  activeCount={defaulterClassFilter ? 1 : 0}
                  onClick={() => setDefaulterClassFilter('')}
                />
              </>
            }
            actions={
              <button
                type="button"
                onClick={() =>
                  downloadCsv(
                    'fee-defaulters',
                    ['Student', 'Class', 'Fee Title', 'Due Amount', 'Paid', 'Balance', 'Due Date'],
                    filteredDefaulters.map((d) => [
                      d.payload?.studentName,
                      d.payload?.className,
                      d.payload?.title,
                      d.payload?.amount,
                      d.payload?.paidAmount,
                      Number(d.payload?.amount || 0) - Number(d.payload?.paidAmount || 0),
                      d.payload?.dueDate,
                    ]),
                  )
                }
                className="erp-btn-secondary text-xs"
              >
                <Download className="w-3.5 h-3.5" /> Export Defaulters CSV
              </button>
            }
            columns={[
              { key: 'stu', header: 'Student', render: (r) => <b>{r.payload?.studentName}</b> },
              { key: 'cls', header: 'Class', render: (r) => r.payload?.className },
              { key: 'title', header: 'Fee', render: (r) => r.payload?.title },
              {
                key: 'bal',
                header: 'Balance Due',
                render: (r) => (
                  <span className="text-rose-300 font-bold tabular-nums">
                    {formatMoney(Number(r.payload?.amount || 0) - Number(r.payload?.paidAmount || 0))}
                  </span>
                ),
              },
              { key: 'due', header: 'Due Date', render: (r) => formatDateIN(r.payload?.dueDate) },
            ]}
          />
        </div>
      )}

      <Modal open={Boolean(collectTarget)} title={`Collect Fee — ${collectTarget?.payload?.studentName}`} onClose={() => setCollectTarget(null)} maxWidth="max-w-md">
        {collectTarget && (() => {
          const totalFee = Number(collectTarget.payload?.amount || 0);
          const paidBefore = Number(collectTarget.payload?.paidAmount || 0);
          const dueNow = Math.max(0, totalFee - paidBefore);
          const entering = Math.max(0, Number(payAmount) || 0);
          const afterBalance = Math.max(0, dueNow - entering);
          return (
            <form onSubmit={collectPayment} className="space-y-3">
              <div
                className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                  theme === 'light' ? 'border-slate-200 bg-slate-50 text-slate-800' : 'border-[#25497e] bg-[#081530] text-slate-200'
                }`}
              >
                <p className="font-bold">{collectTarget.payload?.title} · {collectTarget.payload?.className}</p>
                <div className="flex justify-between tabular-nums">
                  <span>Total Fee Demand</span>
                  <b>{formatMoney(totalFee)}</b>
                </div>
                <div className="flex justify-between tabular-nums">
                  <span>Previously Paid</span>
                  <b className={theme === 'light' ? 'text-emerald-700' : 'text-emerald-300'}>{formatMoney(paidBefore)}</b>
                </div>
                <div className="flex justify-between tabular-nums pt-1 border-t border-inherit">
                  <span>Remaining Balance After This Payment</span>
                  <b className={afterBalance === 0 ? (theme === 'light' ? 'text-emerald-700' : 'text-emerald-300') : (theme === 'light' ? 'text-amber-700' : 'text-amber-300')}>
                    {afterBalance === 0 ? '₹0 (PAID IN FULL)' : formatMoney(afterBalance)}
                  </b>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className={theme === 'light' ? 'text-slate-700 font-semibold' : 'text-slate-300 font-semibold'}>
                    Amount to Collect (₹) *
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPayAmount(String(dueNow))}
                      className={`text-[11px] font-semibold hover:underline cursor-pointer ${theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}`}
                    >
                      Full ({formatMoney(dueNow)})
                    </button>
                    {dueNow > 1 && (
                      <button
                        type="button"
                        onClick={() => setPayAmount(String(Math.round(dueNow / 2)))}
                        className={`text-[11px] font-semibold hover:underline cursor-pointer ${theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}`}
                      >
                        Half
                      </button>
                    )}
                  </div>
                </div>
                <input type="number" min={1} max={dueNow} required className="erp-input" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
              </div>

              <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="font-semibold">Payment Mode</span>
                <select className="erp-input" value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                  <option>UPI</option>
                  <option>Cash</option>
                  <option>Bank Transfer</option>
                  <option>Cheque</option>
                </select>
              </label>
              <label className={`block text-xs space-y-1 ${theme === 'light' ? 'text-slate-700' : 'text-slate-300'}`}>
                <span className="font-semibold">UTR / Reference</span>
                <input className="erp-input" value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Optional for cash" />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCollectTarget(null)} className="erp-btn-secondary">Cancel</button>
                <button type="submit" disabled={busy} className="erp-btn-primary">Confirm &amp; Generate Receipt</button>
              </div>
            </form>
          );
        })()}
      </Modal>

      {/* Auto-Generated Fee Receipt Preview Modal */}
      <Modal
        open={Boolean(receiptPreview)}
        title={`Official Fee Receipt — ${receiptPreview?.receiptNumber || ''}`}
        subtitle={receiptPreview?.studentName || ''}
        onClose={() => setReceiptPreview(null)}
        maxWidth="max-w-lg"
      >
        {receiptPreview && (() => {
          const isPaidFull = receiptPreview.balanceRemaining <= 0;
          return (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-300 bg-white text-slate-900 p-4 sm:p-5 space-y-3 shadow-sm">
                <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <p className="text-sm font-extrabold uppercase text-slate-950">{session.schoolName}</p>
                    <p className="text-[11px] text-slate-600">Official Fee Payment Receipt</p>
                  </div>
                  <div className="text-right text-xs">
                    <p className="font-mono font-bold text-sky-700">{receiptPreview.receiptNumber}</p>
                    <p className="text-[11px] text-slate-500">{formatDateIN(receiptPreview.paymentDate)}</p>
                  </div>
                </div>

                <div
                  className={`rounded-lg border px-3 py-2 text-xs font-bold flex items-center gap-2 ${
                    isPaidFull
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    {isPaidFull
                      ? 'PAID IN FULL — No remaining balance on this fee demand.'
                      : `PARTIAL PAYMENT — Remaining Balance Due: ${formatMoney(receiptPreview.balanceRemaining)}`}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 rounded-lg p-3 border border-slate-200">
                  <div>
                    <p className="text-slate-500 text-[11px]">Student</p>
                    <p className="font-bold text-slate-950">{receiptPreview.studentName}</p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">Class &amp; Adm No</p>
                    <p className="font-semibold text-slate-900">
                      {receiptPreview.className || '—'} · {receiptPreview.admissionNo || '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">Mode &amp; Reference</p>
                    <p className="font-semibold text-slate-900">
                      {receiptPreview.paymentMode} · {receiptPreview.utrOrRef || 'Office Cash'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">Collected By</p>
                    <p className="font-semibold text-slate-900">{receiptPreview.collectedBy || session.name}</p>
                  </div>
                </div>

                <div className="divide-y divide-slate-200 text-xs tabular-nums">
                  <div className="flex justify-between py-1.5">
                    <span className="text-slate-600">Total Demand ({receiptPreview.feeTitle})</span>
                    <span className="font-semibold text-slate-900">{formatMoney(receiptPreview.totalAmount)}</span>
                  </div>
                  {receiptPreview.paidBefore > 0 && (
                    <div className="flex justify-between py-1.5">
                      <span className="text-slate-600">Previously Paid</span>
                      <span className="text-slate-700">{formatMoney(receiptPreview.paidBefore)}</span>
                    </div>
                  )}
                  <div className="flex justify-between py-1.5">
                    <span className="font-bold text-slate-950">Paid Now (This Receipt)</span>
                    <span className="font-extrabold text-emerald-700">{formatMoney(receiptPreview.paidNow)}</span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-slate-600">Cumulative Paid To Date</span>
                    <span className="font-semibold text-slate-900">{formatMoney(receiptPreview.cumulativePaid)}</span>
                  </div>
                  <div className="flex justify-between py-2 font-bold">
                    <span className={isPaidFull ? 'text-emerald-700' : 'text-rose-700'}>Remaining Balance Due</span>
                    <span className={isPaidFull ? 'text-emerald-700' : 'text-rose-700'}>
                      {formatMoney(receiptPreview.balanceRemaining)}
                    </span>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-200 flex items-end justify-between text-[10px] text-slate-500">
                  <div className="border border-dashed border-slate-400 px-3 py-2 rounded font-bold text-slate-600">
                    SCHOOL SEAL / STAMP
                  </div>
                  <div className="border-t border-slate-400 pt-1 px-3 font-semibold text-slate-700">
                    Accounts Officer / Sign
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setReceiptPreview(null)} className="erp-btn-secondary">
                  Close
                </button>
                <button
                  type="button"
                  onClick={() =>
                    generateFeeReceiptPdf({
                      schoolName: session.schoolName,
                      ...receiptPreview,
                    })
                  }
                  className="erp-btn-primary"
                >
                  <Download className="w-4 h-4" /> Download Official Receipt PDF
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      <Modal open={refundModal} title="Request Fee Refund" onClose={() => setRefundModal(false)} maxWidth="max-w-md">
        <form onSubmit={requestRefund} className="space-y-3">
          <SearchableSelect
            required
            value={refundForm.receiptId}
            placeholder="Select Receipt *"
            emptyOptionLabel="Select Receipt *"
            searchPlaceholder="Search receipt # or student…"
            options={receipts.map((r) => ({
              value: r.id,
              label: `${r.payload?.receiptNumber} — ${r.payload?.studentName}`,
              subLabel: formatMoney(r.payload?.amountPaid),
            }))}
            onChange={(val) => setRefundForm({ ...refundForm, receiptId: val })}
          />
          <input type="number" className="erp-input" required placeholder="Refund Amount ₹" value={refundForm.amount} onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })} />
          <input className="erp-input" required placeholder="Reason for refund" value={refundForm.reason} onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRefundModal(false)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Submit Request</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteFeeTarget)}
        title={`Delete ${deleteFeeTarget?.label}?`}
        message="This removes the selected fee record permanently."
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={confirmDeleteFeeEntity}
        onCancel={() => setDeleteFeeTarget(null)}
      />
    </div>
  );
}

interface PayrollRowOverride {
  basicSalary?: number;
  allowances?: number;
  allowanceReason?: string;
  halfDays?: number;
  absentDays?: number;
  overtimeHours?: number;
  overtimePay?: number;
  attendanceDeduction?: number;
  fixedDeductions?: number;
  extraDeductions?: number;
  extraDeductionReason?: string;
  netSalary?: number;
  attendanceCutManual?: boolean;
  netManual?: boolean;
}

function buildEffectiveAllowanceItems(
  baseItems: SalaryComponentItem[],
  baseTotal: number,
  effectiveTotal: number,
  reason?: string,
): SalaryComponentItem[] {
  const cleanReason = (reason || '').trim();
  if (effectiveTotal <= 0) return [];
  if (effectiveTotal === baseTotal && baseItems.length > 0 && !cleanReason) {
    return baseItems;
  }
  if (baseItems.length === 0) {
    return [{ id: 'ov_alw_1', name: cleanReason || 'Special Allowance', amount: effectiveTotal }];
  }
  if (baseItems.length === 1) {
    return [{ ...baseItems[0], name: cleanReason || baseItems[0].name || 'Special Allowance', amount: effectiveTotal }];
  }
  if (cleanReason) {
    const delta = effectiveTotal - baseTotal;
    if (delta > 0) {
      return [...baseItems, { id: 'ov_alw_extra', name: cleanReason, amount: delta }];
    }
    return [{ id: 'ov_alw_custom', name: cleanReason, amount: effectiveTotal }];
  }
  return baseItems;
}

function buildEffectiveDeductionItems(
  baseItems: SalaryComponentItem[],
  extraDeductions: number,
  extraReason?: string,
): SalaryComponentItem[] {
  if (extraDeductions <= 0) return baseItems;
  return [
    ...baseItems,
    {
      id: 'ov_extra_ded',
      name: (extraReason || '').trim() || 'Other Deduction',
      amount: extraDeductions,
    },
  ];
}

export function PayrollView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [runs, setRuns] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [items, setItems] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staff, setStaff] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [overtime, setOvertime] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staffAttendance, setStaffAttendance] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [rawStaffAttendanceDocs, setRawStaffAttendanceDocs] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [salaryStructures, setSalaryStructures] = useState<Array<SchoolEntityDoc<EmployeeSalaryStructure>>>([]);
  const [leaveRequests, setLeaveRequests] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [calendarEvents, setCalendarEvents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [calendarLoaded, setCalendarLoaded] = useState(false);

  const [monthLabel, setMonthLabel] = useState(new Date().toISOString().slice(0, 7));
  const [workingDays, setWorkingDays] = useState(26);
  const [manualWorkingDaysOverride, setManualWorkingDaysOverride] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | 'teachers' | 'non_teaching'>('all');
  const [deptFilter, setDeptFilter] = useState('');
  const [payslipStatusFilter, setPayslipStatusFilter] = useState('');
  const [runStatusFilter, setRunStatusFilter] = useState('');
  const [savedSlipMonthFilter, setSavedSlipMonthFilter] = useState('');
  const [savedSlipStatusFilter, setSavedSlipStatusFilter] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [overrides, setOverrides] = useState<Record<string, PayrollRowOverride>>({});

  const [salarySetupTarget, setSalarySetupTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [salaryForm, setSalaryForm] = useState<{
    basicSalary: string;
    overtimeHourlyRate: string;
    effectiveFrom: string;
    reason: string;
    allowances: SalaryComponentItem[];
    deductions: SalaryComponentItem[];
  }>({
    basicSalary: '0',
    overtimeHourlyRate: '250',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    reason: 'Salary Structure Update',
    allowances: [],
    deductions: [],
  });

  const [quickOtTarget, setQuickOtTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [quickOtForm, setQuickOtForm] = useState({
    date: new Date().toISOString().slice(0, 10),
    hours: '2',
    amount: '500',
    reason: 'Extra Class / Supervision Duty',
  });

  const [payModal, setPayModal] = useState<SchoolEntityDoc<any> | null>(null);
  const [utr, setUtr] = useState('');
  const [deleteRunTarget, setDeleteRunTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [unapprovedRunConfirmOpen, setUnapprovedRunConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const { isSubcollectionEnabled, enabledModules } = useSchoolModules();

  async function load() {
    try {
      const [rn, it, sf, ot, sAtt, structs, lvs, cal] = await Promise.all([
        isSubcollectionEnabled('salary_runs') ? listSchoolSubcollection(session.schoolId, 'salary_runs', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('payroll_items') ? listSchoolSubcollection(session.schoolId, 'payroll_items', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('staff') ? listSchoolSubcollection(session.schoolId, 'staff', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('overtime_entries') ? listSchoolSubcollection(session.schoolId, 'overtime_entries', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('staff_attendance') ? listSchoolSubcollection(session.schoolId, 'staff_attendance', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('employee_salary_structures')
          ? listSchoolSubcollection<EmployeeSalaryStructure>(session.schoolId, 'employee_salary_structures', authUser).catch(() => [])
          : Promise.resolve([]),
        isSubcollectionEnabled('leave_requests') ? listSchoolSubcollection(session.schoolId, 'leave_requests', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('calendar_events') ? listSchoolSubcollection(session.schoolId, 'calendar_events', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setRuns(rn);
      setItems(it);
      setStaff(sf.filter((s) => s.status === 'ACTIVE'));
      setOvertime(ot);
      setRawStaffAttendanceDocs(sAtt);
      setStaffAttendance(sAtt.filter((rec) => !isAttendanceMetaRecord(rec)));
      setSalaryStructures(structs);
      setLeaveRequests(lvs);
      setCalendarEvents(cal);
      setCalendarLoaded(true);
    } catch (err: any) {
      notify(err?.message || 'Unable to load payroll data.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  const monthCalendarInfo = useMemo(
    () =>
      resolveMonthCalendarDays(monthLabel, calendarEvents, {
        useDefaultWeeklyOffWhenUnconfigured: true,
      }),
    [monthLabel, calendarEvents],
  );

  const monthFinalization = useMemo(
    () => extractMonthlyFinalizations(rawStaffAttendanceDocs).get(monthLabel) || null,
    [rawStaffAttendanceDocs, monthLabel],
  );

  const monthAttendanceStats = useMemo(() => {
    const dayWfs = extractDayWorkflows(rawStaffAttendanceDocs);
    const monthWfs = Array.from(dayWfs.values()).filter((w) => w.date.startsWith(monthLabel));
    const locked = monthWfs.filter((w) => w.workflowState === 'LOCKED').length;
    const submitted = monthWfs.filter((w) => w.workflowState === 'SUBMITTED').length;
    const returned = monthWfs.filter((w) => w.workflowState === 'RETURNED_FOR_CORRECTION').length;
    const unlocked = monthWfs.filter((w) => w.workflowState === 'UNLOCKED_FOR_CORRECTION').length;
    const draft = monthWfs.filter((w) => w.workflowState === 'DRAFT' || w.workflowState === 'APPROVED').length;
    const unapprovedCount = submitted + returned + unlocked + draft;
    return {
      totalWorkflowDays: monthWfs.length,
      locked,
      submitted,
      returned,
      unlocked,
      draft,
      unapprovedCount,
    };
  }, [rawStaffAttendanceDocs, monthLabel]);

  const unlockedRecomputeRuns = useMemo(
    () => runs.filter((r) => r.payload?.monthLabel === monthLabel && Boolean(r.payload?.attendanceUnlockedRecomputeRequired)),
    [runs, monthLabel],
  );
  const unlockedRecomputeItems = useMemo(
    () => items.filter((i) => i.payload?.monthLabel === monthLabel && Boolean(i.payload?.attendanceUnlockedRecomputeRequired)),
    [items, monthLabel],
  );
  const paidVarianceItems = useMemo(
    () => items.filter((i) => i.payload?.monthLabel === monthLabel && Boolean(i.payload?.postPaidVarianceReviewRequired)),
    [items, monthLabel],
  );

  const monthlySummaryByStaff = useMemo(() => {
    const { rows } = computeMonthlyEmployeeSummaries({
      staff,
      monthLabel,
      staffAttendance,
      calendarEvents,
      overtimeEntries: overtime,
      leaveRequests,
    });
    return new Map(rows.map((r) => [r.staffId, r]));
  }, [staff, monthLabel, staffAttendance, calendarEvents, overtime, leaveRequests]);

  useEffect(() => {
    setOverrides({});
    setManualWorkingDaysOverride(false);
  }, [monthLabel]);

  useEffect(() => {
    if (calendarLoaded && !manualWorkingDaysOverride) {
      setWorkingDays(monthCalendarInfo.recommendedSalaryDivisorDays);
    }
  }, [calendarLoaded, manualWorkingDaysOverride, monthCalendarInfo.recommendedSalaryDivisorDays]);

  const computedRows = useMemo(() => {
    return staff
      .map((s) => {
        const calc = computeMonthlyPayslip({
          staffDoc: s,
          monthLabel,
          workingDays,
          salaryDivisorDays: workingDays,
          staffAttendance,
          overtimeEntries: overtime,
          salaryStructures,
          leaveRequests,
          calendarEvents,
        });
        const ov = overrides[s.id] || {};
        const basicSalary = ov.basicSalary ?? calc.basicSalary;
        const allowances = ov.allowances ?? calc.allowances;
        const effectiveAllowanceItems = buildEffectiveAllowanceItems(
          calc.allowanceItems,
          calc.allowances,
          allowances,
          ov.allowanceReason,
        );
        const halfDays = ov.halfDays ?? calc.attendance.halfDays;
        const absentDays = ov.absentDays ?? calc.attendance.absentDays;
        const overtimeHours = ov.overtimeHours ?? calc.overtimeHours;
        const overtimePay = ov.overtimePay ?? calc.overtimePay;
        const gross = basicSalary + allowances;
        const perDay = workingDays > 0 ? gross / workingDays : 0;
        const unpaidLeaves = calc.extendedAttendance.unpaidLeaveDays || 0;
        const autoAttCut = Math.round((absentDays + unpaidLeaves + halfDays * 0.5) * perDay);
        const attendanceDeduction = ov.attendanceCutManual ? Math.max(0, Number(ov.attendanceDeduction ?? autoAttCut)) : autoAttCut;
        const fixedDeductions = Math.max(0, Number(ov.fixedDeductions ?? calc.fixedDeductions));
        const extraDeductions = Math.max(0, Number(ov.extraDeductions ?? 0));
        const effectiveDeductionItems = buildEffectiveDeductionItems(
          calc.deductionItems,
          extraDeductions,
          ov.extraDeductionReason,
        );
        const autoNet = computeNetSalaryWithOverrides({
          basicSalary,
          allowances,
          overtimePay,
          attendanceDeduction,
          fixedDeductions,
          extraDeductions,
        });
        const netSalary = ov.netManual ? Math.max(0, Number(ov.netSalary ?? autoNet)) : autoNet;
        const savedDoc = items.find((i) => i.payload?.monthLabel === monthLabel && i.payload?.staffId === s.id) || null;
        return {
          staffDoc: s,
          calc,
          effective: {
            ...calc,
            basicSalary,
            allowances,
            allowanceItems: effectiveAllowanceItems,
            allowanceReason: ov.allowanceReason || '',
            extraDeductionReason: ov.extraDeductionReason || '',
            grossMonthly: gross,
            perDaySalary: perDay,
            overtimeHours,
            overtimePay,
            attendanceDeduction,
            fixedDeductions,
            extraDeductions,
            deductionItems: effectiveDeductionItems,
            totalDeductions: attendanceDeduction + fixedDeductions + extraDeductions,
            halfDays,
            absentDays,
            netSalary,
            isManuallyAdjusted: Object.keys(ov).length > 0,
          },
          savedDoc,
        };
      })
      .filter((row) => {
        if (roleFilter === 'teachers' && !row.calc.isTeacher) return false;
        if (roleFilter === 'non_teaching' && row.calc.isTeacher) return false;
        if (deptFilter && row.calc.departmentName !== deptFilter) return false;
        if (payslipStatusFilter) {
          const st = row.savedDoc ? row.savedDoc.status || 'DRAFT' : 'NOT_GENERATED';
          if (st !== payslipStatusFilter) return false;
        }
        if (tableSearch.trim()) {
          const q = tableSearch.trim().toLowerCase();
          const text = `${row.calc.staffName} ${row.calc.employeeCode} ${row.calc.departmentName} ${row.calc.designation}`.toLowerCase();
          if (!text.includes(q)) return false;
        }
        return true;
      });
  }, [staff, monthLabel, workingDays, staffAttendance, overtime, salaryStructures, leaveRequests, calendarEvents, overrides, items, roleFilter, deptFilter, payslipStatusFilter, tableSearch]);

  const payrollDepartments = useMemo(
    () =>
      Array.from(
        new Set(
          staff
            .map((s) => String(s.payload?.departmentName || 'General').trim())
            .filter(Boolean),
        ),
      ).sort((a, b) => a.localeCompare(b)),
    [staff],
  );

  const filteredRuns = useMemo(
    () => (runStatusFilter ? runs.filter((r) => (r.status || 'DRAFT') === runStatusFilter) : runs),
    [runs, runStatusFilter],
  );

  const savedSlipMonths = useMemo(
    () =>
      Array.from(new Set(items.map((i) => String(i.payload?.monthLabel || '').trim()).filter(Boolean)))
        .sort()
        .reverse(),
    [items],
  );

  const filteredSavedSlips = useMemo(
    () =>
      items.filter((i) => {
        if (savedSlipMonthFilter && String(i.payload?.monthLabel || '').trim() !== savedSlipMonthFilter) return false;
        if (savedSlipStatusFilter && (i.status || 'DRAFT') !== savedSlipStatusFilter) return false;
        return true;
      }),
    [items, savedSlipMonthFilter, savedSlipStatusFilter],
  );

  function updateRowOverride(staffId: string, patch: Partial<PayrollRowOverride>) {
    setOverrides((prev) => ({
      ...prev,
      [staffId]: { ...(prev[staffId] || {}), ...patch },
    }));
  }

  function resetRowOverride(staffId: string) {
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[staffId];
      return next;
    });
  }

  function openSalarySetup(s: SchoolEntityDoc<any>) {
    const p = s.payload || {};
    const activeStruct = resolveSalaryStructureForMonth(s.id, monthLabel, salaryStructures);
    const allowanceList = resolveStaffAllowanceItems(p, activeStruct);
    const deductionList = resolveStaffDeductions(p, activeStruct).items;
    setSalarySetupTarget(s);
    setSalaryForm({
      basicSalary: String(activeStruct ? activeStruct.basicSalary : Number(p.basicSalary || 0)),
      overtimeHourlyRate: String(activeStruct ? activeStruct.overtimeHourlyRate : Number(p.overtimeHourlyRate || 250)),
      effectiveFrom: new Date().toISOString().slice(0, 10),
      reason: 'Payroll Salary Revision',
      allowances: allowanceList.map((a) => ({ ...a })),
      deductions: deductionList.map((d) => ({ ...d })),
    });
  }

  async function saveSalarySetup(e: React.FormEvent) {
    e.preventDefault();
    if (!salarySetupTarget) return;
    const basicSalary = Math.max(0, Number(salaryForm.basicSalary || 0));
    const overtimeHourlyRate = Math.max(0, Number(salaryForm.overtimeHourlyRate || 250));
    const allowances = salaryForm.allowances
      .map((a) => ({ ...a, name: a.name.trim(), amount: Math.max(0, Number(a.amount || 0)) }))
      .filter((a) => a.name || a.amount > 0);
    const deductions = salaryForm.deductions
      .map((d) => ({ ...d, name: d.name.trim(), amount: Math.max(0, Number(d.amount || 0)) }))
      .filter((d) => d.name || d.amount > 0);

    setBusy(true);
    try {
      await submitEmployeeSalaryRevision(authUser, session.schoolId, salarySetupTarget.id, {
        basicSalary,
        allowances,
        deductions,
        overtimeHourlyRate,
        effectiveFrom: salaryForm.effectiveFrom || new Date().toISOString().slice(0, 10),
        reason: salaryForm.reason.trim() || 'Payroll Salary Revision',
      });
      resetRowOverride(salarySetupTarget.id);
      setSalarySetupTarget(null);
      await load();
      notify(`Salary structure updated (revision logged) for ${salarySetupTarget.payload?.name}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to update salary structure.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveQuickOvertime(e: React.FormEvent) {
    e.preventDefault();
    if (!quickOtTarget) return;
    const hours = Number(quickOtForm.hours || 0);
    const amount = Number(quickOtForm.amount || 0);
    if (!Number.isFinite(hours) || hours <= 0) {
      notify('Enter valid overtime hours greater than 0.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'overtime_entries',
        recordType: 'overtime',
        status: 'APPROVED',
        userEmail: quickOtTarget.payload?.email || null,
        payload: {
          staffId: quickOtTarget.id,
          staffName: quickOtTarget.payload?.name,
          staffEmail: quickOtTarget.payload?.email || null,
          date: quickOtForm.date,
          hours,
          hourlyRate: Number(quickOtTarget.payload?.overtimeHourlyRate || 250),
          amount: Math.max(0, amount),
          reason: quickOtForm.reason || 'HR Overtime Assignment',
          reviewedBy: session.name,
          source: 'payroll_quick_ot',
        },
        authUser,
        auditAction: 'OVERTIME_LOGGED',
        actorName: session.name,
      });
      setQuickOtTarget(null);
      await load();
      notify(`Approved overtime (${hours}h · ${formatMoney(amount)}) logged for ${quickOtTarget.payload?.name}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to save overtime entry.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveSinglePayslip(row: (typeof computedRows)[number]) {
    const eff = row.effective;
    if (row.savedDoc && row.savedDoc.status === 'PAID') {
      notify(`${eff.staffName}'s payslip for ${monthLabel} is already paid and locked.`, 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        runId: row.savedDoc?.payload?.runId || `IND-${monthLabel}`,
        monthLabel,
        staffId: eff.staffId,
        staffName: eff.staffName,
        staffEmail: eff.staffEmail,
        employeeCode: eff.employeeCode,
        designation: eff.designation,
        departmentName: eff.departmentName,
        basicSalary: eff.basicSalary,
        allowances: eff.allowances,
        allowanceItems: eff.allowanceItems,
        deductionItems: eff.deductionItems,
        fixedDeductions: eff.fixedDeductions,
        overtimeHours: eff.overtimeHours,
        overtimePay: eff.overtimePay,
        workingDays,
        presentDays: eff.attendance.presentDays,
        lateDays: eff.attendance.lateDays,
        halfDays: eff.halfDays,
        absentDays: eff.absentDays,
        leaveDays: eff.attendance.leaveDays,
        paidLeaveDays: eff.extendedAttendance.paidLeaveDays,
        unpaidLeaveDays: eff.extendedAttendance.unpaidLeaveDays,
        attendanceDeduction: eff.attendanceDeduction,
        extraDeductions: eff.extraDeductions,
        deductions: eff.totalDeductions,
        netSalary: eff.netSalary,
        generatedBy: session.name,
      };
      if (row.savedDoc) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'payroll_items',
          docId: row.savedDoc.id,
          fullPayload: { ...row.savedDoc.payload, ...payload },
          status: row.savedDoc.status || 'DRAFT',
          userEmail: eff.staffEmail || null,
          authUser,
          auditAction: 'PAYSLIP_UPDATED',
          actorName: session.name,
        });
        notify(`Updated payslip for ${eff.staffName} (${monthLabel}).`);
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'payroll_items',
          recordType: 'payroll_item',
          status: 'DRAFT',
          userEmail: eff.staffEmail || null,
          payload,
          authUser,
          auditAction: 'PAYSLIP_CREATED',
          actorName: session.name,
        });
        notify(`Payslip generated for ${eff.staffName} (${monthLabel}).`);
      }
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save individual payslip.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecalculateUnlockedPayroll() {
    setBusy(true);
    try {
      const res = await recalculateUnlockedPayroll(authUser, session.schoolId, {
        monthLabel,
        reason: `Explicit payroll recalculation triggered by ${session.name}`,
      });
      await load();
      notify(
        `Payroll recalculated for ${monthLabel}: ${res.updatedItemsCount} draft/approved payslips updated${
          res.paidVarianceFlaggedCount > 0
            ? ` and ${res.paidVarianceFlaggedCount} paid payslips flagged for variance adjustment.`
            : '.'
        }`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to recalculate payroll.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function requestGenerateRun() {
    if (!staff.length) {
      notify('Add active staff members before generating payroll.', 'error');
      return;
    }
    if (runs.some((r) => r.payload?.monthLabel === monthLabel)) {
      notify(`A payroll run already exists for ${monthLabel}.`, 'error');
      return;
    }
    if (!monthFinalization?.finalized && monthAttendanceStats.unapprovedCount > 0) {
      setUnapprovedRunConfirmOpen(true);
      return;
    }
    void generateRun();
  }

  async function generateRun() {
    if (!staff.length) {
      notify('Add active staff members before generating payroll.', 'error');
      return;
    }
    if (runs.some((r) => r.payload?.monthLabel === monthLabel)) {
      notify(`A payroll run already exists for ${monthLabel}.`, 'error');
      return;
    }
    setUnapprovedRunConfirmOpen(false);
    setBusy(true);
    try {
      // Compute across all active staff regardless of search/filter so batch run covers everyone
      const allRows = staff.map((s) => {
        const calc = computeMonthlyPayslip({
          staffDoc: s,
          monthLabel,
          workingDays,
          salaryDivisorDays: workingDays,
          staffAttendance,
          overtimeEntries: overtime,
          salaryStructures,
          leaveRequests,
          calendarEvents,
        });
        const ov = overrides[s.id] || {};
        const basicSalary = ov.basicSalary ?? calc.basicSalary;
        const allowances = ov.allowances ?? calc.allowances;
        const effectiveAllowanceItems = buildEffectiveAllowanceItems(
          calc.allowanceItems,
          calc.allowances,
          allowances,
          ov.allowanceReason,
        );
        const halfDays = ov.halfDays ?? calc.attendance.halfDays;
        const absentDays = ov.absentDays ?? calc.attendance.absentDays;
        const overtimeHours = ov.overtimeHours ?? calc.overtimeHours;
        const overtimePay = ov.overtimePay ?? calc.overtimePay;
        const gross = basicSalary + allowances;
        const perDay = workingDays > 0 ? gross / workingDays : 0;
        const unpaidLeaves = calc.extendedAttendance.unpaidLeaveDays || 0;
        const autoAttCut = Math.round((absentDays + unpaidLeaves + halfDays * 0.5) * perDay);
        const attendanceDeduction = ov.attendanceCutManual ? Math.max(0, Number(ov.attendanceDeduction ?? autoAttCut)) : autoAttCut;
        const fixedDeductions = Math.max(0, Number(ov.fixedDeductions ?? calc.fixedDeductions));
        const extraDeductions = Math.max(0, Number(ov.extraDeductions ?? 0));
        const effectiveDeductionItems = buildEffectiveDeductionItems(
          calc.deductionItems,
          extraDeductions,
          ov.extraDeductionReason,
        );
        const autoNet = computeNetSalaryWithOverrides({
          basicSalary,
          allowances,
          overtimePay,
          attendanceDeduction,
          fixedDeductions,
          extraDeductions,
        });
        const netSalary = ov.netManual ? Math.max(0, Number(ov.netSalary ?? autoNet)) : autoNet;
        return {
          s,
          calc,
          basicSalary,
          allowances,
          allowanceItems: effectiveAllowanceItems,
          deductionItems: effectiveDeductionItems,
          halfDays,
          absentDays,
          overtimeHours,
          overtimePay,
          attendanceDeduction,
          fixedDeductions,
          extraDeductions,
          totalDeductions: attendanceDeduction + fixedDeductions + extraDeductions,
          netSalary,
        };
      });

      const totalNet = allRows.reduce((sum, r) => sum + r.netSalary, 0);
      const runDoc = await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'salary_runs',
        recordType: 'salary_run',
        status: 'DRAFT',
        payload: {
          monthLabel,
          workingDays,
          staffCount: allRows.length,
          totalNet,
          createdByEmail: session.memberEmail,
          createdByName: session.name,
        },
        authUser,
        auditAction: 'PAYROLL_GENERATED',
        actorName: session.name,
      });

      for (const r of allRows) {
        const existingIndividual = items.find(
          (i) => i.payload?.monthLabel === monthLabel && i.payload?.staffId === r.s.id,
        );
        const itemPayload = {
          runId: runDoc.id,
          monthLabel,
          staffId: r.s.id,
          staffName: r.calc.staffName,
          staffEmail: r.calc.staffEmail,
          employeeCode: r.calc.employeeCode,
          designation: r.calc.designation,
          departmentName: r.calc.departmentName,
          basicSalary: r.basicSalary,
          allowances: r.allowances,
          allowanceItems: r.allowanceItems,
          deductionItems: r.deductionItems,
          fixedDeductions: r.fixedDeductions,
          overtimeHours: r.overtimeHours,
          overtimePay: r.overtimePay,
          workingDays,
          presentDays: r.calc.attendance.presentDays,
          lateDays: r.calc.attendance.lateDays,
          halfDays: r.halfDays,
          absentDays: r.absentDays,
          leaveDays: r.calc.attendance.leaveDays,
          paidLeaveDays: r.calc.extendedAttendance.paidLeaveDays,
          unpaidLeaveDays: r.calc.extendedAttendance.unpaidLeaveDays,
          attendanceDeduction: r.attendanceDeduction,
          extraDeductions: r.extraDeductions,
          deductions: r.totalDeductions,
          netSalary: r.netSalary,
        };
        if (existingIndividual && existingIndividual.status !== 'PAID') {
          await updateSchoolRecord({
            schoolId: session.schoolId,
            subcollection: 'payroll_items',
            docId: existingIndividual.id,
            fullPayload: itemPayload,
            status: 'DRAFT',
            userEmail: r.calc.staffEmail || null,
            authUser,
          });
        } else if (!existingIndividual) {
          await createSchoolRecord({
            schoolId: session.schoolId,
            subcollection: 'payroll_items',
            recordType: 'payroll_item',
            status: 'DRAFT',
            userEmail: r.calc.staffEmail || null,
            payload: itemPayload,
            authUser,
          });
        }
      }

      await load();
      notify(`Payroll run generated for ${monthLabel} (${allRows.length} staff, Total ${formatMoney(totalNet)}).`);
    } catch (err: any) {
      notify(err?.message || 'Unable to generate payroll run.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function deleteDraftRun() {
    if (!deleteRunTarget || deleteRunTarget.status !== 'DRAFT') return;
    setBusy(true);
    try {
      const linked = items.filter((i) => i.payload?.runId === deleteRunTarget.id);
      for (const it of linked) {
        await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: 'payroll_items', docId: it.id, authUser });
      }
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'salary_runs',
        docId: deleteRunTarget.id,
        authUser,
        actorName: session.name,
      });
      setDeleteRunTarget(null);
      await load();
      notify('Draft payroll run deleted.');
    } catch (err: any) {
      notify(err?.message || 'Unable to delete draft payroll run.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const isTopAuthority =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.permissions.includes('*');

  async function approveRun(run: SchoolEntityDoc<any>) {
    if (run.payload?.attendanceUnlockedRecomputeRequired) {
      notify(
        'Attendance was unlocked after this payroll run was created. Click "Recalculate Affected Payroll" before approving.',
        'error',
      );
      return;
    }
    if (run.payload?.createdByEmail === session.memberEmail && !isTopAuthority) {
      notify('Separation of duties: payroll creator cannot approve their own run.', 'error');
      return;
    }
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'salary_runs',
        docId: run.id,
        status: 'APPROVED',
        payloadPatch: { approvedByEmail: session.memberEmail, approvedByName: session.name },
        authUser,
        auditAction: 'PAYROLL_APPROVED',
        actorName: session.name,
      });
      for (const it of items.filter((i) => i.payload?.runId === run.id)) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'payroll_items',
          docId: it.id,
          status: 'APPROVED',
          authUser,
        });
      }
      await load();
      notify('Payroll run approved.');
    } catch (err: any) {
      notify(err?.message || 'Unable to approve payroll run.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function payRun(e: React.FormEvent) {
    e.preventDefault();
    if (!payModal || !utr.trim()) return;
    if (payModal.status === 'PAID') {
      notify('Duplicate payment prevented: run already paid.', 'error');
      return;
    }
    if (
      (payModal.payload?.createdByEmail === session.memberEmail ||
        payModal.payload?.approvedByEmail === session.memberEmail) &&
      !isTopAuthority
    ) {
      notify('Separation of duties: payer must differ from creator and approver.', 'error');
      return;
    }
    setBusy(true);
    try {
      const paidDate = new Date().toISOString().slice(0, 10);
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'salary_runs',
        docId: payModal.id,
        status: 'PAID',
        payloadPatch: {
          approvedByEmail: payModal.payload?.approvedByEmail || session.memberEmail,
          approvedByName: payModal.payload?.approvedByName || session.name,
          utr: utr.trim(),
          paidAt: paidDate,
          paidByEmail: session.memberEmail,
          paidByName: session.name,
        },
        authUser,
        auditAction: 'PAYROLL_PAID',
        actorName: session.name,
      });
      for (const it of items.filter((i) => i.payload?.runId === payModal.id)) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'payroll_items',
          docId: it.id,
          status: 'PAID',
          payloadPatch: { utr: utr.trim(), paidAt: paidDate },
          authUser,
        });
      }
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'ledger_entries',
        recordType: 'ledger',
        status: 'POSTED',
        payload: {
          entryType: 'EXPENSE',
          category: 'Staff Payroll',
          reference: utr.trim(),
          amount: Number(payModal.payload?.totalNet || 0),
          description: `Payroll disbursement for ${payModal.payload?.monthLabel}`,
          entryDate: paidDate,
        },
        authUser,
      });
      setPayModal(null);
      setUtr('');
      await load();
      notify('Payroll disbursed and posted to ledger.');
    } catch (err: any) {
      notify(err?.message || 'Unable to disburse payroll.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const totalEstimatedPayroll = useMemo(
    () => computedRows.reduce((sum, r) => sum + r.effective.netSalary, 0),
    [computedRows],
  );

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-white">HR Salary Setup, Attendance Auto-Calc &amp; Payslips</h3>
              {isTopAuthority && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-500/35 bg-emerald-500/15 text-[11px] font-semibold text-emerald-300">
                  <ShieldCheck className="w-3 h-3" /> School Admin Direct Authority
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Auto-calculates monthly net pay from Attendance Calendar, Employee Attendance (Present, Half-Day 0.5x cut, Absent / Unpaid Leave 1x cut), and Overtime — with full manual override &amp; individual payslip generation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-300">
              <span>Month</span>
              <input type="month" value={monthLabel} onChange={(e) => setMonthLabel(e.target.value)} className="erp-input !w-auto" />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-300">
              <span>Working Days</span>
              <input
                type="number"
                min={1}
                max={31}
                value={workingDays}
                onChange={(e) => {
                  setManualWorkingDaysOverride(true);
                  setWorkingDays(Math.max(1, Math.min(31, Number(e.target.value) || 26)));
                }}
                className="erp-input !w-16 text-center tabular-nums"
                aria-label="Working days in month"
              />
            </label>
            {manualWorkingDaysOverride && workingDays !== monthCalendarInfo.recommendedSalaryDivisorDays && (
              <button
                type="button"
                onClick={() => {
                  setManualWorkingDaysOverride(false);
                  setWorkingDays(monthCalendarInfo.recommendedSalaryDivisorDays);
                }}
                className="erp-btn-secondary text-[11px] !py-1.5 !px-2.5"
                title="Reset Working Days from Attendance Calendar"
              >
                <RotateCcw className="w-3 h-3" /> Use Calendar ({monthCalendarInfo.recommendedSalaryDivisorDays}d)
              </button>
            )}
            <button type="button" disabled={busy} onClick={requestGenerateRun} className="erp-btn-primary">
              <Plus className="w-4 h-4" /> Generate Monthly Run
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1d3b6b]/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-2 text-slate-300">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-200 font-medium">
              <CalendarCheck className="w-3.5 h-3.5" />
              Calendar Synced: {monthCalendarInfo.workingDaysCount} Working · {monthCalendarInfo.holidayDaysCount + monthCalendarInfo.vacationDaysCount} Holidays · {monthCalendarInfo.weeklyOffDaysCount} W.Off
            </span>
            {monthAttendanceStats.locked > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-emerald-300 font-semibold">
                <LockKeyhole className="w-3 h-3" /> {monthAttendanceStats.locked} Locked Day(s)
              </span>
            )}
            {monthAttendanceStats.unapprovedCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-200 font-semibold">
                <AlertTriangle className="w-3 h-3" /> {monthAttendanceStats.unapprovedCount} Pending/Unapproved Day(s)
              </span>
            )}
          </div>
          {monthFinalization?.finalized ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 font-semibold">
              <LockKeyhole className="w-3.5 h-3.5" /> Attendance Finalized ({monthFinalization.finalizedByName || 'Super Admin'})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-200 font-medium">
              Monthly Attendance Open (Draft / Live Sync)
            </span>
          )}
        </div>
        {(unlockedRecomputeRuns.length > 0 || unlockedRecomputeItems.length > 0) && (
          <div className="rounded-xl border border-rose-500/45 bg-rose-500/15 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-rose-100">
              <p className="font-bold flex items-center gap-1.5 text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                Final Locked Attendance Was Unlocked for {monthLabel}
              </p>
              <p className="text-[11px] text-rose-200/90 mt-0.5">
                Payroll figures were NOT silently altered. Review attendance corrections and trigger an explicit recalculation before approval/disbursement.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleRecalculateUnlockedPayroll}
              className="erp-btn-primary !bg-rose-600 hover:!bg-rose-500 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Recalculate Affected Payroll
            </button>
          </div>
        )}
        {paidVarianceItems.length > 0 && (
          <div className="rounded-xl border border-amber-500/45 bg-amber-500/15 p-3 text-xs text-amber-100">
            <p className="font-bold flex items-center gap-1.5 text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              {paidVarianceItems.length} Disbursed (PAID) Payslip(s) Flagged for Attendance Variance Adjustment
            </p>
            <p className="text-[11px] text-amber-200/85 mt-0.5">
              Paid payslips are preserved for ledger integrity. Review net salary differences in the Saved Employee Payslips table below for next-cycle recovery or arrears.
            </p>
          </div>
        )}
      </div>

      {/* Interactive HR Teacher & Staff Salary + Payslip Worksheet Table */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect
              label="Filter worksheet by role"
              value={roleFilter}
              onChange={(v) => setRoleFilter(v as any)}
              options={[
                { value: 'all', label: 'All Staff Roles' },
                { value: 'teachers', label: 'Teachers Only' },
                { value: 'non_teaching', label: 'Non-Teaching' },
              ]}
            />
            {payrollDepartments.length > 0 && (
              <FilterSelect
                label="Filter worksheet by department"
                value={deptFilter}
                onChange={setDeptFilter}
                options={[
                  { value: '', label: 'All Departments' },
                  ...payrollDepartments.map((d) => ({ value: d, label: d })),
                ]}
              />
            )}
            <FilterSelect
              label="Filter worksheet by payslip status"
              value={payslipStatusFilter}
              onChange={setPayslipStatusFilter}
              options={[
                { value: '', label: 'All Payslip States' },
                { value: 'NOT_GENERATED', label: 'Not Generated' },
                { value: 'DRAFT', label: 'Draft' },
                { value: 'APPROVED', label: 'Approved' },
                { value: 'PAID', label: 'Paid' },
              ]}
            />
            <ClearFiltersButton
              activeCount={
                (roleFilter !== 'all' ? 1 : 0) +
                (deptFilter ? 1 : 0) +
                (payslipStatusFilter ? 1 : 0) +
                (tableSearch.trim() ? 1 : 0)
              }
              onClick={() => {
                setRoleFilter('all');
                setDeptFilter('');
                setPayslipStatusFilter('');
                setTableSearch('');
              }}
            />
            <span className="text-xs text-slate-300 px-2.5 py-1 rounded-xl border border-[#204277] bg-[#081530]">
              Showing <b>{computedRows.length}</b> member(s) · Est. Net Payout:{' '}
              <b className="text-emerald-300 tabular-nums">{formatMoney(totalEstimatedPayroll)}</b>
            </span>
          </div>
          <input
            type="search"
            value={tableSearch}
            onChange={(e) => setTableSearch(e.target.value)}
            placeholder="Search teacher, code, department…"
            className="erp-input w-full sm:!w-64 !h-9 text-xs"
          />
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#1f3e6e]">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#0c2047] border-b border-[#1f3e6e] text-slate-300">
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Teacher / Staff</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Salary &amp; Allowances</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Attendance ({monthLabel})</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Half / Absent</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Overtime</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Cuts &amp; Deductions</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Net Salary</th>
                <th className="px-3 py-3 font-semibold uppercase tracking-wider whitespace-nowrap">Payslip Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#173059] bg-[#07132b]/70">
              {computedRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No active teachers or staff match your current filter.
                  </td>
                </tr>
              ) : (
                computedRows.map((row) => {
                  const eff = row.effective;
                  const att = row.calc.attendance;
                  return (
                    <tr key={eff.staffId} className="hover:bg-[#0e2349]/65 align-top">
                      <td className="px-3 py-3 min-w-[170px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <b className="text-white text-xs">{eff.staffName}</b>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              eff.isTeacher ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30' : 'bg-slate-700/60 text-slate-300'
                            }`}
                          >
                            {eff.isTeacher ? 'Teacher' : eff.roleKey}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {eff.designation || 'Staff'} · {eff.departmentName}
                        </p>
                        <p className="text-[10px] text-cyan-300/80 mt-0.5 tabular-nums">
                          Per Day: {formatMoney(Math.round(eff.perDaySalary))} · OT: ₹{eff.overtimeHourlyRate}/hr
                        </p>
                      </td>

                      <td className="px-3 py-3 min-w-[230px] space-y-1.5">
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="text-[10px] text-slate-400">
                            Basic
                            <input
                              type="number"
                              min={0}
                              value={eff.basicSalary}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, { basicSalary: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="erp-input !h-7 !px-2 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                          <label className="text-[10px] text-slate-400">
                            Allowances
                            <input
                              type="number"
                              min={0}
                              value={eff.allowances}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, { allowances: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="erp-input !h-7 !px-2 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                        </div>
                        {eff.allowanceItems.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {eff.allowanceItems.map((a) => (
                              <span
                                key={a.id || a.name}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 tabular-nums"
                              >
                                <span>{a.name}:</span>
                                <b>{formatMoney(a.amount)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                        {(overrides[eff.staffId]?.allowances !== undefined ||
                          (eff.allowances > 0 &&
                            (eff.allowanceItems.length === 0 ||
                              eff.allowanceItems.every((a) => a.name === 'Allowances')))) && (
                          <select
                            aria-label={`Allowance type for ${eff.staffName}`}
                            value={eff.allowanceReason || ''}
                            onChange={(e) =>
                              updateRowOverride(eff.staffId, { allowanceReason: e.target.value })
                            }
                            className="erp-input !h-7 !px-2 text-[11px]"
                          >
                            <option value="">Allowance Purpose / Name…</option>
                            {DEFAULT_ALLOWANCE_PRESETS.map((preset) => (
                              <option key={preset} value={preset}>
                                {preset}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          onClick={() => openSalarySetup(row.staffDoc)}
                          className="text-[11px] text-cyan-300 hover:text-cyan-200 underline flex items-center gap-1"
                        >
                          Manage Allowances &amp; Deductions
                        </button>
                      </td>

                      <td className="px-3 py-3 min-w-[165px]">
                        {(() => {
                          const mSum = monthlySummaryByStaff.get(eff.staffId);
                          return (
                            <>
                              <div className="flex flex-wrap gap-1 text-[10px] font-semibold">
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">P: {att.presentDays}</span>
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">L: {att.lateDays}</span>
                                <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300">HD: {eff.halfDays}</span>
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">A: {eff.absentDays}</span>
                                {eff.extendedAttendance.paidLeaveDays > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                                    PL: {eff.extendedAttendance.paidLeaveDays}
                                  </span>
                                )}
                                {eff.extendedAttendance.unpaidLeaveDays > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/30 text-rose-200">
                                    UL: {eff.extendedAttendance.unpaidLeaveDays}
                                  </span>
                                )}
                                {eff.extendedAttendance.holidayDays > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-200">
                                    H: {eff.extendedAttendance.holidayDays}
                                  </span>
                                )}
                                {eff.extendedAttendance.weeklyOffDays > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-600/40 text-slate-300">
                                    WO: {eff.extendedAttendance.weeklyOffDays}
                                  </span>
                                )}
                              </div>
                              <p className="text-[10px] text-slate-400 mt-1">
                                {mSum ? `Payable ${mSum.payableDays}d` : `${att.loggedDays}/${workingDays} days logged`}
                                {mSum && mSum.totalLateMinutes > 0 ? ` · Late ${mSum.totalLateMinutes}m` : ''}
                              </p>
                            </>
                          );
                        })()}
                      </td>

                      <td className="px-3 py-3 min-w-[125px]">
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="text-[10px] text-violet-300">
                            Half Day
                            <input
                              type="number"
                              min={0}
                              max={31}
                              value={eff.halfDays}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, {
                                  halfDays: Math.max(0, Number(e.target.value) || 0),
                                  attendanceCutManual: false,
                                })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 text-center tabular-nums"
                            />
                          </label>
                          <label className="text-[10px] text-rose-300">
                            Absent
                            <input
                              type="number"
                              min={0}
                              max={31}
                              value={eff.absentDays}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, {
                                  absentDays: Math.max(0, Number(e.target.value) || 0),
                                  attendanceCutManual: false,
                                })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 text-center tabular-nums"
                            />
                          </label>
                        </div>
                      </td>

                      <td className="px-3 py-3 min-w-[140px] space-y-1">
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="text-[10px] text-slate-400">
                            Hrs
                            <input
                              type="number"
                              step="0.5"
                              min={0}
                              value={eff.overtimeHours}
                              onChange={(e) => {
                                const hrs = Math.max(0, Number(e.target.value) || 0);
                                updateRowOverride(eff.staffId, {
                                  overtimeHours: hrs,
                                  overtimePay: Math.round(hrs * eff.overtimeHourlyRate),
                                });
                              }}
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                          <label className="text-[10px] text-cyan-300">
                            OT Pay ₹
                            <input
                              type="number"
                              min={0}
                              value={eff.overtimePay}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, { overtimePay: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setQuickOtTarget(row.staffDoc);
                            setQuickOtForm({
                              date: new Date().toISOString().slice(0, 10),
                              hours: '2',
                              amount: String(Math.round(2 * eff.overtimeHourlyRate)),
                              reason: 'Extra Class / Duty',
                            });
                          }}
                          className="text-[11px] text-emerald-300 hover:text-emerald-200 underline"
                        >
                          + Log Approved OT
                        </button>
                      </td>

                      <td className="px-3 py-3 min-w-[185px] space-y-1.5">
                        <div className="grid grid-cols-3 gap-1">
                          <label className="text-[10px] text-rose-300">
                            Att. Cut ₹
                            <input
                              type="number"
                              min={0}
                              value={eff.attendanceDeduction}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, {
                                  attendanceDeduction: Math.max(0, Number(e.target.value) || 0),
                                  attendanceCutManual: true,
                                })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                          <label className="text-[10px] text-amber-300">
                            Fixed ₹
                            <input
                              type="number"
                              min={0}
                              value={eff.fixedDeductions}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, { fixedDeductions: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                          <label className="text-[10px] text-slate-400">
                            Other ₹
                            <input
                              type="number"
                              min={0}
                              value={eff.extraDeductions}
                              onChange={(e) =>
                                updateRowOverride(eff.staffId, { extraDeductions: Math.max(0, Number(e.target.value) || 0) })
                              }
                              className="erp-input !h-7 !px-1.5 text-xs mt-0.5 tabular-nums"
                            />
                          </label>
                        </div>
                        {eff.deductionItems.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {eff.deductionItems.map((d) => (
                              <span
                                key={d.id || d.name}
                                className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300 tabular-nums"
                              >
                                <span>{d.name}:</span>
                                <b>{formatMoney(d.amount)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                        {eff.extraDeductions > 0 && (
                          <select
                            aria-label={`Other deduction reason for ${eff.staffName}`}
                            value={eff.extraDeductionReason || ''}
                            onChange={(e) =>
                              updateRowOverride(eff.staffId, { extraDeductionReason: e.target.value })
                            }
                            className="erp-input !h-7 !px-2 text-[11px]"
                          >
                            <option value="">Deduction Reason…</option>
                            {DEFAULT_DEDUCTION_PRESETS.map((preset) => (
                              <option key={preset} value={preset}>
                                {preset}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>

                      <td className="px-3 py-3 min-w-[125px] space-y-1">
                        <input
                          type="number"
                          min={0}
                          value={eff.netSalary}
                          onChange={(e) =>
                            updateRowOverride(eff.staffId, {
                              netSalary: Math.max(0, Number(e.target.value) || 0),
                              netManual: true,
                            })
                          }
                          aria-label={`Net salary for ${eff.staffName}`}
                          className="erp-input !h-8 !px-2 text-xs font-bold text-emerald-300 tabular-nums"
                        />
                        {eff.isManuallyAdjusted && (
                          <button
                            type="button"
                            onClick={() => resetRowOverride(eff.staffId)}
                            className="inline-flex items-center gap-1 text-[10px] text-amber-300 hover:underline"
                          >
                            <RotateCcw className="w-2.5 h-2.5" /> Reset Auto
                          </button>
                        )}
                      </td>

                      <td className="px-3 py-3 min-w-[140px] space-y-1.5">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={busy || row.savedDoc?.status === 'PAID'}
                            onClick={() => saveSinglePayslip(row)}
                            className="erp-btn-primary text-[11px] !py-1 !px-2.5"
                          >
                            {row.savedDoc ? 'Update Slip' : 'Make Payslip'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              generatePayslipPdf({
                                schoolName: session.schoolName,
                                monthLabel,
                                employeeName: eff.staffName,
                                employeeCode: eff.employeeCode,
                                designation: eff.designation,
                                department: eff.departmentName,
                                basicSalary: eff.basicSalary,
                                allowances: eff.allowances,
                                allowanceItems: eff.allowanceItems,
                                deductionItems: eff.deductionItems,
                                fixedDeductions: eff.fixedDeductions,
                                overtimePay: eff.overtimePay,
                                overtimeHours: eff.overtimeHours,
                                attendanceDeduction: eff.attendanceDeduction,
                                deductions: eff.totalDeductions,
                                netSalary: eff.netSalary,
                                status: row.savedDoc?.status || 'PREVIEW',
                                utr: row.savedDoc?.payload?.utr,
                                paidAt: row.savedDoc?.payload?.paidAt,
                                workingDays,
                                presentDays: row.calc.attendance.presentDays,
                                halfDays: eff.halfDays,
                                absentDays: eff.absentDays,
                                leaveDays: row.calc.attendance.leaveDays,
                                paidLeaveDays: eff.extendedAttendance.paidLeaveDays,
                                unpaidLeaveDays: eff.extendedAttendance.unpaidLeaveDays,
                              })
                            }
                            className="erp-btn-secondary text-[11px] !py-1 !px-2"
                            title="Download Payslip PDF"
                          >
                            <FileText className="w-3.5 h-3.5" /> PDF
                          </button>
                        </div>
                        {row.savedDoc && <StatusBadge status={row.savedDoc.status || 'DRAFT'} />}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Monthly Batch Salary Runs */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5">
        <h3 className="text-base font-bold text-white mb-3">Monthly Salary Runs (Approval &amp; UTR Disbursement)</h3>
        <DataTable
          data={filteredRuns}
          rowKey={(r) => r.id}
          searchPlaceholder="Search month or UTR…"
          filters={
            <>
              <FilterSelect
                label="Filter salary runs by status"
                value={runStatusFilter}
                onChange={setRunStatusFilter}
                options={[
                  { value: '', label: 'All Run Statuses' },
                  { value: 'DRAFT', label: 'Draft' },
                  { value: 'APPROVED', label: 'Approved' },
                  { value: 'PAID', label: 'Paid' },
                ]}
              />
              <ClearFiltersButton
                activeCount={runStatusFilter ? 1 : 0}
                onClick={() => setRunStatusFilter('')}
              />
            </>
          }
          columns={[
            { key: 'month', header: 'Month', render: (r) => <b>{r.payload?.monthLabel}</b> },
            { key: 'cnt', header: 'Staff Count', render: (r) => r.payload?.staffCount },
            { key: 'tot', header: 'Total Net Pay', render: (r) => <b className="tabular-nums text-cyan-300">{formatMoney(r.payload?.totalNet)}</b> },
            { key: 'utr', header: 'UTR / Ref', render: (r) => r.payload?.utr || 'Pending' },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <div className="space-y-1">
                  <StatusBadge status={r.status || 'DRAFT'} />
                  {r.payload?.attendanceUnlockedRecomputeRequired && (
                    <span className="block text-[10px] font-semibold text-rose-300">
                      Recalculation Required
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'act',
              header: 'Workflow',
              render: (r) => (
                <KebabActionMenu
                  ariaLabel={`Actions for payroll run ${r.payload?.month || ''}`}
                  items={[
                    {
                      key: 'approve',
                      label: 'Approve Payroll Run',
                      variant: 'accent',
                      disabled: busy,
                      hidden: r.status !== 'DRAFT',
                      onClick: () => approveRun(r),
                    },
                    {
                      key: 'pay',
                      label: 'Pay & Post UTR',
                      variant: 'success',
                      disabled: busy,
                      hidden: !(r.status === 'APPROVED' || (r.status === 'DRAFT' && isTopAuthority)),
                      onClick: () => setPayModal(r),
                    },
                    {
                      key: 'delete',
                      label: 'Delete Draft Run',
                      variant: 'danger',
                      disabled: busy,
                      hidden: r.status !== 'DRAFT',
                      onClick: () => setDeleteRunTarget(r),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </div>

      {/* Saved Employee Payslips */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5">
        <h3 className="text-base font-bold text-white mb-3">Saved Employee Payslips</h3>
        <DataTable
          data={filteredSavedSlips}
          rowKey={(r) => r.id}
          searchPlaceholder="Search employee or month…"
          filters={
            <>
              {savedSlipMonths.length > 0 && (
                <FilterSelect
                  label="Filter saved payslips by month"
                  value={savedSlipMonthFilter}
                  onChange={setSavedSlipMonthFilter}
                  options={[
                    { value: '', label: 'All Months' },
                    ...savedSlipMonths.map((m) => ({ value: m, label: m })),
                  ]}
                />
              )}
              <FilterSelect
                label="Filter saved payslips by status"
                value={savedSlipStatusFilter}
                onChange={setSavedSlipStatusFilter}
                options={[
                  { value: '', label: 'All Statuses' },
                  { value: 'DRAFT', label: 'Draft' },
                  { value: 'APPROVED', label: 'Approved' },
                  { value: 'PAID', label: 'Paid' },
                ]}
              />
              <ClearFiltersButton
                activeCount={(savedSlipMonthFilter ? 1 : 0) + (savedSlipStatusFilter ? 1 : 0)}
                onClick={() => {
                  setSavedSlipMonthFilter('');
                  setSavedSlipStatusFilter('');
                }}
              />
            </>
          }
          columns={[
            { key: 'month', header: 'Month', render: (r) => r.payload?.monthLabel },
            { key: 'emp', header: 'Employee', render: (r) => <b>{r.payload?.staffName}</b> },
            {
              key: 'att',
              header: 'Attendance',
              render: (r) =>
                r.payload?.workingDays !== undefined ? (
                  <span className="text-[11px] text-slate-300">
                    P:{r.payload?.presentDays ?? 0} · HD:{r.payload?.halfDays ?? 0} · A:{r.payload?.absentDays ?? 0}
                  </span>
                ) : (
                  '—'
                ),
            },
            {
              key: 'basic',
              header: 'Basic + Allowances',
              render: (r) => {
                const allowList: Array<{ name: string; amount: number }> = Array.isArray(r.payload?.allowanceItems)
                  ? r.payload.allowanceItems.filter((a: any) => Number(a.amount || 0) > 0 || a.name)
                  : [];
                return (
                  <div className="tabular-nums space-y-0.5">
                    <div className="font-semibold text-white">
                      {formatMoney(Number(r.payload?.basicSalary || 0) + Number(r.payload?.allowances || 0))}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Basic: {formatMoney(r.payload?.basicSalary || 0)}
                      {allowList.length > 0
                        ? ` · ${allowList.map((a) => `${a.name}: ${formatMoney(a.amount)}`).join(' · ')}`
                        : Number(r.payload?.allowances || 0) > 0
                        ? ` · Allowances: ${formatMoney(r.payload?.allowances)}`
                        : ''}
                    </div>
                  </div>
                );
              },
            },
            { key: 'ot', header: 'Overtime', render: (r) => <span className="text-cyan-300 tabular-nums">{formatMoney(r.payload?.overtimePay)}</span> },
            {
              key: 'ded',
              header: 'Deductions',
              render: (r) => {
                const dedList: Array<{ name: string; amount: number }> = Array.isArray(r.payload?.deductionItems)
                  ? r.payload.deductionItems.filter((d: any) => Number(d.amount || 0) > 0 || d.name)
                  : [];
                const attCut = Number(r.payload?.attendanceDeduction || 0);
                return (
                  <div className="tabular-nums space-y-0.5">
                    <span className="text-rose-300 font-medium">{formatMoney(r.payload?.deductions || 0)}</span>
                    {(dedList.length > 0 || attCut > 0) && (
                      <div className="text-[11px] text-rose-300/80">
                        {[
                          ...dedList.map((d) => `${d.name}: ${formatMoney(d.amount)}`),
                          ...(attCut > 0 ? [`Attendance Cut: ${formatMoney(attCut)}`] : []),
                        ].join(' · ')}
                      </div>
                    )}
                  </div>
                );
              },
            },
            { key: 'net', header: 'Net Salary', render: (r) => <b className="text-emerald-300 tabular-nums">{formatMoney(r.payload?.netSalary)}</b> },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <div className="space-y-1">
                  <StatusBadge status={r.status || 'DRAFT'} />
                  {r.payload?.attendanceUnlockedRecomputeRequired && (
                    <span className="block text-[10px] font-semibold text-rose-300">
                      Recompute Pending
                    </span>
                  )}
                  {r.payload?.postPaidVarianceReviewRequired && r.payload?.postPaidAttendanceVariance && (
                    <span className="block text-[10px] font-semibold text-amber-300">
                      Post-Pay Variance: {formatMoney(r.payload.postPaidAttendanceVariance.netVariance)}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'pdf',
              header: 'Payslip',
              render: (r) => (
                <button
                  type="button"
                  onClick={() =>
                    generatePayslipPdf({
                      schoolName: session.schoolName,
                      monthLabel: r.payload?.monthLabel,
                      employeeName: r.payload?.staffName,
                      employeeCode: r.payload?.employeeCode,
                      designation: r.payload?.designation,
                      department: r.payload?.departmentName,
                      basicSalary: r.payload?.basicSalary,
                      allowances: r.payload?.allowances,
                      allowanceItems: r.payload?.allowanceItems,
                      deductionItems: r.payload?.deductionItems,
                      fixedDeductions: r.payload?.fixedDeductions,
                      overtimePay: r.payload?.overtimePay,
                      overtimeHours: r.payload?.overtimeHours,
                      attendanceDeduction: r.payload?.attendanceDeduction,
                      deductions: r.payload?.deductions || 0,
                      netSalary: r.payload?.netSalary,
                      status: r.status || 'DRAFT',
                      utr: r.payload?.utr,
                      paidAt: r.payload?.paidAt,
                      workingDays: r.payload?.workingDays,
                      presentDays: r.payload?.presentDays,
                      halfDays: r.payload?.halfDays,
                      absentDays: r.payload?.absentDays,
                      leaveDays: r.payload?.leaveDays,
                      paidLeaveDays: r.payload?.paidLeaveDays,
                      unpaidLeaveDays: r.payload?.unpaidLeaveDays,
                    })
                  }
                  className="erp-btn-secondary text-[11px] !py-1 !px-2.5"
                >
                  <FileText className="w-3.5 h-3.5" /> PDF
                </button>
              ),
            },
          ]}
        />
      </div>

      {/* Dynamic Salary, Allowances & Deductions Revision Modal */}
      <Modal
        open={Boolean(salarySetupTarget)}
        title={`Salary Structure — ${salarySetupTarget?.payload?.name}`}
        subtitle="Creates a versioned salary structure for Payroll without altering historical payslips"
        onClose={() => setSalarySetupTarget(null)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={saveSalarySetup} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs text-slate-300 space-y-1">
              <span>Basic Monthly Salary (₹) *</span>
              <input
                type="number"
                min="0"
                required
                className="erp-input"
                value={salaryForm.basicSalary}
                onChange={(e) => setSalaryForm({ ...salaryForm, basicSalary: e.target.value })}
              />
            </label>
            <label className="text-xs text-slate-300 space-y-1">
              <span>Overtime Rate / Hour (₹)</span>
              <input
                type="number"
                min="0"
                className="erp-input"
                value={salaryForm.overtimeHourlyRate}
                onChange={(e) => setSalaryForm({ ...salaryForm, overtimeHourlyRate: e.target.value })}
              />
            </label>
            <label className="text-xs text-slate-300 space-y-1">
              <span>Effective From</span>
              <IndianDateInput
                value={salaryForm.effectiveFrom}
                onChange={(val) => setSalaryForm({ ...salaryForm, effectiveFrom: val })}
                ariaLabel="Salary effective from date"
              />
            </label>
            <label className="text-xs text-slate-300 space-y-1">
              <span>Revision Reason</span>
              <input
                className="erp-input"
                placeholder="e.g. Annual Increment / Allowance Adjustment"
                value={salaryForm.reason}
                onChange={(e) => setSalaryForm({ ...salaryForm, reason: e.target.value })}
              />
            </label>
          </div>

          <SalaryComponentsEditor
            kind="allowance"
            schoolId={session.schoolId}
            title="Allowances (Unlimited Custom Components)"
            subtitle="Pick from dropdown or click + inside to save new custom allowance types."
            emptyText="No allowances configured. Click '+ Add Allowance' to select HRA, DA, Transport, etc."
            compact
            rows={salaryForm.allowances}
            onChange={(nextRows) =>
              setSalaryForm((prev) => ({
                ...prev,
                allowances: nextRows.map((r) => ({
                  id: r.id,
                  name: String(r.name || ''),
                  amount: Math.max(0, Number(r.amount) || 0),
                })),
              }))
            }
          />

          <SalaryComponentsEditor
            kind="deduction"
            schoolId={session.schoolId}
            title="Deductions (Optional — 0, 1, or Any)"
            subtitle="Pick PF, ESI, TDS, Loan EMI or click + inside to add custom deductions."
            emptyText="No fixed deductions added. Leave empty if none apply."
            compact
            rows={salaryForm.deductions}
            onChange={(nextRows) =>
              setSalaryForm((prev) => ({
                ...prev,
                deductions: nextRows.map((r) => ({
                  id: r.id,
                  name: String(r.name || ''),
                  amount: Math.max(0, Number(r.amount) || 0),
                })),
              }))
            }
          />

          {(() => {
            const basic = Math.max(0, Number(salaryForm.basicSalary || 0));
            const totalAllow = salaryForm.allowances.reduce((s, a) => s + Math.max(0, Number(a.amount || 0)), 0);
            const totalDed = salaryForm.deductions.reduce((s, d) => s + Math.max(0, Number(d.amount || 0)), 0);
            const gross = basic + totalAllow;
            const net = Math.max(0, gross - totalDed);
            return (
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-cyan-500/35 bg-[#081530] p-3 text-xs">
                <div>
                  <span className="text-slate-400">Gross Salary</span>
                  <p className="font-bold text-white tabular-nums mt-0.5">{formatMoney(gross)}</p>
                </div>
                <div>
                  <span className="text-slate-400">Fixed Deductions</span>
                  <p className="font-bold text-rose-300 tabular-nums mt-0.5">{formatMoney(totalDed)}</p>
                </div>
                <div>
                  <span className="text-slate-400">Net Package</span>
                  <p className="font-bold text-emerald-300 tabular-nums mt-0.5">{formatMoney(net)}</p>
                </div>
              </div>
            );
          })()}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSalarySetupTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Save Salary Revision</button>
          </div>
        </form>
      </Modal>

      {/* Quick Overtime Entry Modal */}
      <Modal
        open={Boolean(quickOtTarget)}
        title={`Log Approved Overtime — ${quickOtTarget?.payload?.name}`}
        onClose={() => setQuickOtTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={saveQuickOvertime} className="space-y-3">
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Date *</span>
            <IndianDateInput
              required
              value={quickOtForm.date}
              onChange={(val) => setQuickOtForm({ ...quickOtForm, date: val })}
              ariaLabel="Overtime date"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-slate-300 space-y-1">
              <span>Hours *</span>
              <input
                type="number"
                step="0.5"
                min="0.5"
                required
                className="erp-input"
                value={quickOtForm.hours}
                onChange={(e) => {
                  const hrs = Number(e.target.value || 0);
                  const rate = Number(quickOtTarget?.payload?.overtimeHourlyRate || 250);
                  setQuickOtForm({
                    ...quickOtForm,
                    hours: e.target.value,
                    amount: String(Math.round(hrs * rate)),
                  });
                }}
              />
            </label>
            <label className="text-xs text-slate-300 space-y-1">
              <span>Overtime Pay (₹) *</span>
              <input
                type="number"
                min="0"
                required
                className="erp-input"
                value={quickOtForm.amount}
                onChange={(e) => setQuickOtForm({ ...quickOtForm, amount: e.target.value })}
              />
            </label>
          </div>
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Work Description *</span>
            <input
              required
              className="erp-input"
              value={quickOtForm.reason}
              onChange={(e) => setQuickOtForm({ ...quickOtForm, reason: e.target.value })}
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setQuickOtTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Approve &amp; Add OT</button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(payModal)} title={`Disburse Payroll — ${payModal?.payload?.monthLabel}`} onClose={() => setPayModal(null)} maxWidth="max-w-md">
        <form onSubmit={payRun} className="space-y-4">
          <p className="text-xs text-slate-300">Total Net Disbursement: <b className="text-white">{formatMoney(payModal?.payload?.totalNet)}</b></p>
          <input className="erp-input" required placeholder="Bank UTR / Batch Reference" value={utr} onChange={(e) => setUtr(e.target.value)} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPayModal(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Confirm Disbursement</button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteRunTarget)}
        title={`Delete Draft Payroll (${deleteRunTarget?.payload?.monthLabel})?`}
        message="This removes the draft payroll run and its employee payslip drafts so you can regenerate it."
        confirmLabel="Delete Draft"
        danger
        busy={busy}
        onConfirm={deleteDraftRun}
        onCancel={() => setDeleteRunTarget(null)}
      />

      <ConfirmDialog
        open={unapprovedRunConfirmOpen}
        title={`Generate Draft Payroll with Unapproved Attendance (${monthLabel})?`}
        message={`${monthAttendanceStats.unapprovedCount} day(s) in ${monthLabel} are still in Draft, Submitted, Returned, or Unlocked state (${monthAttendanceStats.locked} day(s) Final Locked). Generate a DRAFT payroll run now and lock remaining days before approval?`}
        confirmLabel="Generate Draft Run"
        busy={busy}
        onConfirm={generateRun}
        onCancel={() => setUnapprovedRunConfirmOpen(false)}
      />
    </div>
  );
}

const DEFAULT_EXPENSE_CATEGORIES = [
  'Utilities & Electricity',
  'Stationery & Printing',
  'Transport & Fuel',
  'Lab & Library Supplies',
  'Campus Maintenance & Repairs',
  'Events & Functions',
  'IT & Equipment',
  'Staff Welfare & Hospitality',
  'Misc Operating Expense',
];

function resolveFiscalYearLabel(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(String(dateStr || '').trim());
  if (!m) {
    const now = new Date();
    const yr = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    return `FY ${yr}-${String((yr + 1) % 100).padStart(2, '0')}`;
  }
  const year = Number(m[1]);
  const month = Number(m[2]); // 1..12
  const fyStart = month >= 4 ? year : year - 1;
  return `FY ${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;
}

type ExpenseScreenKey = 'request' | 'approval' | 'entry' | 'reports';

export function ExpensesFundsView({
  session,
  authUser,
  notify,
  departmentScopeOnly = false,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  departmentScopeOnly?: boolean;
}) {
  const { enabledModules, isModuleEnabled } = useSchoolModules();
  const fundRequestsEnabled = isModuleEnabled('fund_requests');
  const expensesEnabled = isModuleEnabled('expenses');
  const isTopSchoolAdmin =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.permissions.includes('*');
  const canApproveFunds =
    (isTopSchoolAdmin || hasModulePermission(session, 'expenses', 'approve')) && !departmentScopeOnly;
  const showRequestScreen = !isTopSchoolAdmin || departmentScopeOnly;

  const myDeptIds = useMemo(
    () =>
      Array.from(
        new Set(
          [session.departmentId, ...(session.departmentIds || [])].filter((x): x is string => Boolean(x)),
        ),
      ),
    [session.departmentId, session.departmentIds],
  );

  const [activeScreen, setActiveScreen] = useState<ExpenseScreenKey>(() => {
    if (showRequestScreen && fundRequestsEnabled) return 'request';
    if (fundRequestsEnabled) return 'approval';
    return 'entry';
  });

  const [requests, setRequests] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [disbursements, setDisbursements] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [expenses, setExpenses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [settlements, setSettlements] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [departments, setDepartments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [categoryDocs, setCategoryDocs] = useState<Array<SchoolEntityDoc<any>>>([]);

  const availableDepartments = useMemo(
    () => filterDepartmentsByEnabledModules(departments, enabledModules),
    [departments, enabledModules],
  );

  const activeCategoryNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const def of DEFAULT_EXPENSE_CATEGORIES) {
      map.set(def.toLowerCase(), def);
    }
    for (const doc of categoryDocs) {
      const name = String(doc.payload?.name || '').trim();
      if (!name) continue;
      if ((doc.status || 'ACTIVE') === 'INACTIVE') {
        map.delete(name.toLowerCase());
      } else {
        map.set(name.toLowerCase(), name);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [categoryDocs]);

  // Screen 1: Expense / Fund Request form
  const [reqForm, setReqForm] = useState({
    departmentId: session.departmentId || '',
    category: DEFAULT_EXPENSE_CATEGORIES[0],
    neededDate: new Date().toISOString().slice(0, 10),
    purpose: '',
    requestedAmount: '10000',
  });

  // Screen 2: Request Approval & Disbursement state
  const [reqStatusFilter, setReqStatusFilter] = useState('');
  const [reqDeptFilter, setReqDeptFilter] = useState('');
  const [approveTarget, setApproveTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [approveAmount, setApproveAmount] = useState('');
  const [rejectTarget, setRejectTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [disbTarget, setDisbTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [disbForm, setDisbForm] = useState({ amount: '', utr: '' });
  const [settleTarget, setSettleTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [returnedCash, setReturnedCash] = useState('0');
  const [deleteFundTarget, setDeleteFundTarget] = useState<SchoolEntityDoc<any> | null>(null);

  // Screen 3: Actual Expense & Bill Entry state
  const todayIso = new Date().toISOString().slice(0, 10);
  const [entryForm, setEntryForm] = useState<{
    requestId: string;
    category: string;
    departmentId: string;
    expenseDate: string;
    title: string;
    vendor: string;
    billRef: string;
    paymentMode: string;
    amount: string;
    notes: string;
    attachments: AttachmentItem[];
  }>({
    requestId: '',
    category: DEFAULT_EXPENSE_CATEGORIES[0],
    departmentId: session.departmentId || '',
    expenseDate: todayIso,
    title: '',
    vendor: '',
    billRef: '',
    paymentMode: 'Bank Transfer / NEFT',
    amount: '',
    notes: '',
    attachments: [],
  });
  const [entryCatFilter, setEntryCatFilter] = useState('');
  const [entryDeptFilter, setEntryDeptFilter] = useState('');
  const [deleteExpenseTarget, setDeleteExpenseTarget] = useState<SchoolEntityDoc<any> | null>(null);

  // Screen 4: Annual Expense Reports state
  const currentFy = resolveFiscalYearLabel(todayIso);
  const [reportFyFilter, setReportFyFilter] = useState(currentFy);
  const [reportMonthFilter, setReportMonthFilter] = useState('');
  const [reportCatFilter, setReportCatFilter] = useState('');
  const [reportDeptFilter, setReportDeptFilter] = useState('');

  // Expense Category Master Modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catForm, setCatForm] = useState({ id: '', name: '', description: '', budgetLimit: '' });

  const [galleryTarget, setGalleryTarget] = useState<{ title: string; items: AttachmentItem[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const reqDeptOptions = useMemo(
    () =>
      Array.from(new Set(requests.map((r) => String(r.payload?.departmentName || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [requests],
  );

  const filteredRequests = useMemo(
    () =>
      requests.filter((r) => {
        if (reqStatusFilter && (r.status || 'PENDING') !== reqStatusFilter) return false;
        if (reqDeptFilter && String(r.payload?.departmentName || '').trim() !== reqDeptFilter) return false;
        return true;
      }),
    [requests, reqStatusFilter, reqDeptFilter],
  );

  const approvedLinkableRequests = useMemo(
    () => requests.filter((r) => r.status === 'APPROVED'),
    [requests],
  );

  const requestBalanceMap = useMemo(() => {
    const map = new Map<string, { confirmed: number; spent: number; available: number }>();
    for (const r of requests) {
      const confirmed = disbursements
        .filter((d) => d.payload?.requestId === r.id && d.status === 'CONFIRMED')
        .reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
      const spent = expenses
        .filter((x) => x.payload?.requestId === r.id)
        .reduce((s, x) => s + Number(x.payload?.amount || 0), 0);
      map.set(r.id, { confirmed, spent, available: Math.max(0, confirmed - spent) });
    }
    return map;
  }, [requests, disbursements, expenses]);

  const normalizedExpenses = useMemo(
    () =>
      expenses.map((ex) => {
        const p = ex.payload || {};
        const expDate = String(p.expenseDate || p.date || tsToIso(ex.createdAt)?.slice(0, 10) || todayIso).slice(0, 10);
        const category = String(p.category || 'Uncategorized').trim() || 'Uncategorized';
        const department = String(p.departmentName || 'General Office').trim() || 'General Office';
        const vendor = String(p.vendor || p.payee || '').trim();
        const paymentMode = String(p.paymentMode || (p.requestId ? 'Department Advance' : 'Direct Payment')).trim();
        return {
          doc: ex,
          expDate,
          monthLabel: expDate.slice(0, 7),
          fiscalYear: resolveFiscalYearLabel(expDate),
          category,
          department,
          title: String(p.title || 'Expense Entry'),
          vendor,
          billRef: String(p.billRef || '').trim(),
          paymentMode,
          amount: Number(p.amount || 0),
          recordedBy: String(p.recordedBy || '—'),
          attachments: (Array.isArray(p.attachments) ? p.attachments : []) as AttachmentItem[],
        };
      }),
    [expenses, todayIso],
  );

  const filteredEntryExpenses = useMemo(
    () =>
      normalizedExpenses.filter((row) => {
        if (entryCatFilter && row.category !== entryCatFilter) return false;
        if (entryDeptFilter && row.department !== entryDeptFilter) return false;
        return true;
      }),
    [normalizedExpenses, entryCatFilter, entryDeptFilter],
  );

  const fiscalYearOptions = useMemo(() => {
    const set = new Set<string>([currentFy]);
    for (const row of normalizedExpenses) {
      if (row.fiscalYear) set.add(row.fiscalYear);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [normalizedExpenses, currentFy]);

  const reportMonthOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of normalizedExpenses) {
      if (reportFyFilter && reportFyFilter !== 'ALL' && row.fiscalYear !== reportFyFilter) continue;
      if (row.monthLabel) set.add(row.monthLabel);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [normalizedExpenses, reportFyFilter]);

  const reportFilteredExpenses = useMemo(
    () =>
      normalizedExpenses.filter((row) => {
        if (reportFyFilter && reportFyFilter !== 'ALL' && row.fiscalYear !== reportFyFilter) return false;
        if (reportMonthFilter && row.monthLabel !== reportMonthFilter) return false;
        if (reportCatFilter && row.category !== reportCatFilter) return false;
        if (reportDeptFilter && row.department !== reportDeptFilter) return false;
        return true;
      }),
    [normalizedExpenses, reportFyFilter, reportMonthFilter, reportCatFilter, reportDeptFilter],
  );

  const reportTotals = useMemo(() => {
    const totalSpent = reportFilteredExpenses.reduce((s, r) => s + r.amount, 0);
    const catMap = new Map<string, { category: string; amount: number; count: number }>();
    for (const row of reportFilteredExpenses) {
      const existing = catMap.get(row.category) || { category: row.category, amount: 0, count: 0 };
      existing.amount += row.amount;
      existing.count += 1;
      catMap.set(row.category, existing);
    }
    const categoryTotals = Array.from(catMap.values()).sort((a, b) => b.amount - a.amount);
    const pendingRequestsCount = requests.filter((r) => (r.status || 'PENDING') === 'PENDING').length;
    const unsettledApprovedAmount = requests
      .filter((r) => r.status === 'APPROVED')
      .reduce((s, r) => s + Number(r.payload?.approvedAmount || r.payload?.requestedAmount || 0), 0);
    return {
      totalSpent,
      categoryTotals,
      topCategory: categoryTotals[0] || null,
      pendingRequestsCount,
      unsettledApprovedAmount,
    };
  }, [reportFilteredExpenses, requests]);

  async function load() {
    try {
      const [rq, db, ex, st, dep, cats] = await Promise.all([
        fundRequestsEnabled ? listSchoolSubcollection(session.schoolId, 'fund_requests', authUser).catch(() => []) : Promise.resolve([]),
        fundRequestsEnabled ? listSchoolSubcollection(session.schoolId, 'fund_disbursements', authUser).catch(() => []) : Promise.resolve([]),
        expensesEnabled ? listSchoolSubcollection(session.schoolId, 'fund_expenses', authUser).catch(() => []) : Promise.resolve([]),
        fundRequestsEnabled ? listSchoolSubcollection(session.schoolId, 'fund_settlements', authUser).catch(() => []) : Promise.resolve([]),
        listSchoolSubcollection(session.schoolId, 'departments', authUser).catch(() => []),
        listSchoolSubcollection(session.schoolId, 'expense_categories', authUser).catch(() => []),
      ]);
      const scopedReqs =
        departmentScopeOnly && myDeptIds.length > 0
          ? rq.filter((r) => myDeptIds.includes(r.payload?.departmentId) || r.payload?.requestedByEmail === session.memberEmail)
          : rq;
      const reqIds = new Set(scopedReqs.map((r) => r.id));
      setRequests(scopedReqs);
      setDisbursements(departmentScopeOnly && myDeptIds.length > 0 ? db.filter((d) => reqIds.has(d.payload?.requestId)) : db);
      setExpenses(
        departmentScopeOnly && myDeptIds.length > 0
          ? ex.filter(
              (x) =>
                reqIds.has(x.payload?.requestId) ||
                myDeptIds.includes(x.payload?.departmentId) ||
                x.payload?.recordedByEmail === session.memberEmail,
            )
          : ex,
      );
      setSettlements(st);
      setDepartments(dep);
      setCategoryDocs(cats);
    } catch (err: any) {
      notify(err?.message || 'Unable to load expense & fund management data.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId]);

  useEffect(() => {
    if (reqForm.departmentId && availableDepartments.length > 0 && !availableDepartments.some((d) => d.id === reqForm.departmentId)) {
      setReqForm((prev) => ({ ...prev, departmentId: '' }));
    }
  }, [reqForm.departmentId, availableDepartments]);

  useEffect(() => {
    if (!showRequestScreen && activeScreen === 'request') {
      setActiveScreen(fundRequestsEnabled ? 'approval' : 'entry');
    }
  }, [showRequestScreen, activeScreen, fundRequestsEnabled]);

  async function submitRequest(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(reqForm.requestedAmount) || 0;
    if (amt <= 0) {
      notify('Requested fund amount must be greater than zero.', 'error');
      return;
    }
    setBusy(true);
    try {
      const dept = availableDepartments.find((d) => d.id === (reqForm.departmentId || (departmentScopeOnly ? session.departmentId : '')));
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        recordType: 'fund_request',
        status: 'PENDING',
        payload: {
          departmentId: dept?.id || 'general',
          departmentName: dept?.payload?.name || 'General Office',
          category: reqForm.category || 'Misc Operating Expense',
          neededDate: reqForm.neededDate || todayIso,
          purpose: reqForm.purpose.trim(),
          requestedAmount: amt,
          approvedAmount: 0,
          requestedByName: session.name,
          requestedByEmail: session.memberEmail,
        },
        authUser,
        auditAction: 'FUND_REQUEST_CREATED',
        actorName: session.name,
      });
      setReqForm({
        departmentId: availableDepartments.some((d) => d.id === session.departmentId) ? session.departmentId || '' : '',
        category: activeCategoryNames[0] || DEFAULT_EXPENSE_CATEGORIES[0],
        neededDate: todayIso,
        purpose: '',
        requestedAmount: '10000',
      });
      await load();
      notify('Expense & fund request submitted for approval.');
    } catch (err: any) {
      notify(err?.message || 'Unable to submit fund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function deletePendingRequest() {
    if (!deleteFundTarget || deleteFundTarget.status !== 'PENDING') return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        docId: deleteFundTarget.id,
        authUser,
        actorName: session.name,
      });
      setDeleteFundTarget(null);
      await load();
      notify('Pending fund request deleted.');
    } catch (err: any) {
      notify(err?.message || 'Unable to delete fund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmApproveRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!approveTarget) return;
    const amt = Number(approveAmount) || 0;
    if (amt <= 0) {
      notify('Approved amount must be greater than zero.', 'error');
      return;
    }
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        docId: approveTarget.id,
        status: 'APPROVED',
        payloadPatch: {
          approvedAmount: amt,
          approvedBy: session.name,
          approvedByEmail: session.memberEmail,
          approvedAt: new Date().toISOString(),
        },
        authUser,
        auditAction: 'FUND_REQUEST_APPROVED',
        actorName: session.name,
      });
      setApproveTarget(null);
      await load();
      notify('Expense & fund request approved.');
    } catch (err: any) {
      notify(err?.message || 'Unable to approve fund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRejectRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        docId: rejectTarget.id,
        status: 'REJECTED',
        payloadPatch: {
          rejectionReason: rejectReason.trim() || 'Declined by Approving Authority',
          rejectedBy: session.name,
          rejectedAt: new Date().toISOString(),
        },
        authUser,
        auditAction: 'FUND_REQUEST_REJECTED',
        actorName: session.name,
      });
      setRejectTarget(null);
      setRejectReason('');
      await load();
      notify('Fund request rejected.');
    } catch (err: any) {
      notify(err?.message || 'Unable to reject fund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function disburseFunds(e: React.FormEvent) {
    e.preventDefault();
    if (!disbTarget) return;
    const amt = Number(disbForm.amount) || 0;
    const prevDisb = disbursements
      .filter((d) => d.payload?.requestId === disbTarget.id)
      .reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
    const approved = Number(disbTarget.payload?.approvedAmount || 0);
    if (amt <= 0 || prevDisb + amt > approved) {
      notify(`Disbursement exceeds approved amount (Remaining: ${formatMoney(approved - prevDisb)}).`, 'error');
      return;
    }
    if (disbursements.some((d) => d.payload?.utr === disbForm.utr.trim())) {
      notify('Duplicate UTR rejected: each transfer must have a unique UTR.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_disbursements',
        recordType: 'fund_disbursement',
        status: 'TRANSFERRED',
        payload: {
          requestId: disbTarget.id,
          amount: amt,
          utr: disbForm.utr.trim(),
          disbursedBy: session.name,
        },
        authUser,
        auditAction: 'FUND_DISBURSED',
        actorName: session.name,
      });
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'ledger_entries',
        recordType: 'ledger',
        status: 'POSTED',
        payload: {
          entryType: 'EXPENSE',
          category: disbTarget.payload?.category || 'Department Advance',
          reference: disbForm.utr.trim(),
          amount: amt,
          description: `${disbTarget.payload?.departmentName}: ${disbTarget.payload?.purpose}`,
          entryDate: todayIso,
        },
        authUser,
      });
      setDisbTarget(null);
      setDisbForm({ amount: '', utr: '' });
      await load();
      notify('Funds disbursed and posted to ledger.');
    } catch (err: any) {
      notify(err?.message || 'Unable to disburse funds.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmReceipt(disb: SchoolEntityDoc<any>) {
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_disbursements',
        docId: disb.id,
        status: 'CONFIRMED',
        payloadPatch: { confirmedBy: session.name, confirmedAt: new Date().toISOString() },
        authUser,
      });
      await load();
      notify('Transfer receipt confirmed.');
    } catch (err: any) {
      notify(err?.message || 'Unable to confirm receipt.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveExpenseEntry(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(entryForm.amount) || 0;
    if (amt <= 0 || !entryForm.title.trim()) {
      notify('Enter valid expense particulars and amount greater than zero.', 'error');
      return;
    }

    const linkedReq = entryForm.requestId
      ? requests.find((r) => r.id === entryForm.requestId)
      : null;

    if (linkedReq) {
      const bal = requestBalanceMap.get(linkedReq.id) || { confirmed: 0, spent: 0, available: 0 };
      if (amt > bal.available) {
        notify(`Expense exceeds confirmed advance balance (${formatMoney(bal.available)} available).`, 'error');
        return;
      }
    }

    const dept =
      availableDepartments.find((d) => d.id === entryForm.departmentId) ||
      (linkedReq
        ? { id: linkedReq.payload?.departmentId, payload: { name: linkedReq.payload?.departmentName } }
        : null);

    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_expenses',
        recordType: 'fund_expense',
        status: 'RECORDED',
        payload: {
          requestId: linkedReq?.id || '',
          entryMode: linkedReq ? 'REQUEST_ADVANCE' : 'DIRECT_EXPENSE',
          category: entryForm.category || activeCategoryNames[0] || 'Misc Operating Expense',
          departmentId: dept?.id || 'general',
          departmentName: dept?.payload?.name || 'General Office',
          expenseDate: entryForm.expenseDate || todayIso,
          title: entryForm.title.trim(),
          vendor: entryForm.vendor.trim(),
          billRef: entryForm.billRef.trim(),
          paymentMode: entryForm.paymentMode || 'Bank Transfer / NEFT',
          notes: entryForm.notes.trim(),
          amount: amt,
          attachments: entryForm.attachments,
          recordedBy: session.name,
          recordedByEmail: session.memberEmail,
        },
        authUser,
        auditAction: 'EXPENSE_RECORDED',
        actorName: session.name,
      });

      // Direct expenses post immediately to school ledger (advance requests already post upon UTR disbursement)
      if (!linkedReq) {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'ledger_entries',
          recordType: 'ledger',
          status: 'POSTED',
          payload: {
            entryType: 'EXPENSE',
            category: entryForm.category || 'Operating Expense',
            reference: entryForm.billRef.trim() || `BILL-${Date.now().toString().slice(-6)}`,
            amount: amt,
            description: `${dept?.payload?.name || 'General'}: ${entryForm.title.trim()}${entryForm.vendor.trim() ? ` (${entryForm.vendor.trim()})` : ''}`,
            entryDate: entryForm.expenseDate || todayIso,
          },
          authUser,
        });
      }

      setEntryForm({
        requestId: '',
        category: entryForm.category,
        departmentId: availableDepartments.some((d) => d.id === session.departmentId) ? session.departmentId || '' : '',
        expenseDate: todayIso,
        title: '',
        vendor: '',
        billRef: '',
        paymentMode: 'Bank Transfer / NEFT',
        amount: '',
        notes: '',
        attachments: [],
      });
      await load();
      notify('Actual expense & bill entry saved.');
    } catch (err: any) {
      notify(err?.message || 'Unable to save expense entry.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function deleteExpenseRecord() {
    if (!deleteExpenseTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_expenses',
        docId: deleteExpenseTarget.id,
        authUser,
        actorName: session.name,
      });
      setDeleteExpenseTarget(null);
      await load();
      notify('Expense entry deleted.');
    } catch (err: any) {
      notify(err?.message || 'Unable to delete expense entry.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function submitSettlement(e: React.FormEvent) {
    e.preventDefault();
    if (!settleTarget) return;
    const reqDisb = disbursements.filter((d) => d.payload?.requestId === settleTarget.id);
    if (reqDisb.some((d) => d.status !== 'CONFIRMED')) {
      notify('All fund transfers must be confirmed before submitting settlement.', 'error');
      return;
    }
    const confirmed = reqDisb.reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
    const spent = expenses
      .filter((x) => x.payload?.requestId === settleTarget.id)
      .reduce((s, x) => s + Number(x.payload?.amount || 0), 0);
    const ret = Number(returnedCash) || 0;
    if (spent + ret !== confirmed) {
      notify(`Expenses (${formatMoney(spent)}) + Returned (${formatMoney(ret)}) must equal Confirmed Received (${formatMoney(confirmed)}).`, 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_settlements',
        recordType: 'fund_settlement',
        status: 'SUBMITTED',
        payload: {
          requestId: settleTarget.id,
          departmentName: settleTarget.payload?.departmentName,
          confirmedReceived: confirmed,
          expensesTotal: spent,
          returnedAmount: ret,
          submittedBy: session.name,
        },
        authUser,
      });
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        docId: settleTarget.id,
        status: 'SETTLED',
        authUser,
      });
      setSettleTarget(null);
      await load();
      notify('Fund settlement completed!');
    } catch (err: any) {
      notify(err?.message || 'Unable to submit settlement.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveCategoryMaster(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = catForm.name.trim();
    if (!cleanName) return;
    const duplicate = categoryDocs.find(
      (c) =>
        c.id !== catForm.id &&
        String(c.payload?.name || '').trim().toLowerCase() === cleanName.toLowerCase(),
    );
    if (duplicate) {
      notify('An expense category with this name already exists.', 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: cleanName,
        description: catForm.description.trim(),
        budgetLimit: Math.max(0, Number(catForm.budgetLimit || 0)),
        updatedBy: session.name,
      };
      if (catForm.id) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'expense_categories',
          docId: catForm.id,
          fullPayload: payload,
          authUser,
          auditAction: 'EXPENSE_CATEGORY_UPDATED',
          actorName: session.name,
        });
        notify(`Category "${cleanName}" updated.`);
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'expense_categories',
          recordType: 'expense_category',
          status: 'ACTIVE',
          payload,
          authUser,
          auditAction: 'EXPENSE_CATEGORY_CREATED',
          actorName: session.name,
        });
        notify(`Category "${cleanName}" added.`);
      }
      setCatForm({ id: '', name: '', description: '', budgetLimit: '' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save expense category.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function toggleCategoryStatus(catDoc: SchoolEntityDoc<any>) {
    setBusy(true);
    try {
      const nextStatus = catDoc.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'expense_categories',
        docId: catDoc.id,
        status: nextStatus,
        authUser,
      });
      await load();
      notify(`Category "${catDoc.payload?.name}" marked ${nextStatus}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to update category status.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeCategoryDoc(catDoc: SchoolEntityDoc<any>) {
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'expense_categories',
        docId: catDoc.id,
        authUser,
      });
      await load();
      notify(`Category "${catDoc.payload?.name}" deleted.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to delete category.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const screenItems: Array<{ key: ExpenseScreenKey; label: string; icon: React.ReactNode; badge?: number }> = [
    ...(showRequestScreen && fundRequestsEnabled
      ? [
          {
            key: 'request' as ExpenseScreenKey,
            label: '1. Expense Request',
            icon: <Wallet className="w-4 h-4" />,
          },
        ]
      : []),
    ...(fundRequestsEnabled
      ? [
          {
            key: 'approval' as ExpenseScreenKey,
            label: '2. Request Approval',
            icon: <ClipboardCheck className="w-4 h-4" />,
            badge: requests.filter((r) => (r.status || 'PENDING') === 'PENDING').length,
          },
        ]
      : []),
    ...(expensesEnabled
      ? [
          {
            key: 'entry' as ExpenseScreenKey,
            label: '3. Expense Entry',
            icon: <ReceiptText className="w-4 h-4" />,
          },
        ]
      : []),
    {
      key: 'reports' as ExpenseScreenKey,
      label: '4. Expense Reports',
      icon: <BarChart3 className="w-4 h-4" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Top Navigation: 4 Main Screens + Expense Category Master */}
      <div className="erp-glass rounded-2xl p-3 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {screenItems.map((scr) => {
            const active = activeScreen === scr.key;
            return (
              <button
                key={scr.key}
                type="button"
                onClick={() => setActiveScreen(scr.key)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all border ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 shadow-sm'
                    : 'bg-[#091836]/60 border-[#1e3c72]/70 text-slate-300 hover:border-cyan-500/40 hover:text-white'
                }`}
              >
                {scr.icon}
                <span>{scr.label}</span>
                {typeof scr.badge === 'number' && scr.badge > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/25 text-amber-200 border border-amber-400/40 tabular-nums">
                    {scr.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(canApproveFunds || isTopSchoolAdmin) && (
            <button
              type="button"
              onClick={() => setCatModalOpen(true)}
              className="erp-btn-secondary text-xs !py-2 !px-3"
            >
              <Settings2 className="w-3.5 h-3.5 text-cyan-300" />
              Expense Category Master ({activeCategoryNames.length})
            </button>
          )}
        </div>
      </div>

      {/* SCREEN 1: EXPENSE REQUEST (Departments & Staff) */}
      {activeScreen === 'request' && showRequestScreen && fundRequestsEnabled && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={submitRequest} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
            <div>
              <h3 className="text-base font-bold text-white">Submit Expense / Fund Request</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Request advance funds or expense approval from the school manager / admin.
              </p>
            </div>
            {(!departmentScopeOnly || myDeptIds.length > 1) && (
              <div className="space-y-1">
                <label className="text-xs text-slate-300">Department</label>
                <SearchableSelect
                  value={reqForm.departmentId}
                  placeholder={departmentScopeOnly ? 'Select Your Department' : 'General Office'}
                  emptyOptionLabel={departmentScopeOnly ? 'Select Your Department' : 'General Office'}
                  searchPlaceholder="Search department…"
                  options={(departmentScopeOnly ? availableDepartments.filter((d) => myDeptIds.includes(d.id)) : availableDepartments).map((d) => ({
                    value: d.id,
                    label: String(d.payload?.name || d.id),
                  }))}
                  onChange={(val) => setReqForm({ ...reqForm, departmentId: val })}
                />
              </div>
            )}
            <div className="space-y-1">
              <label className="text-xs text-slate-300">Expense Category</label>
              <SearchableSelect
                value={reqForm.category}
                placeholder="Select Expense Category…"
                searchPlaceholder="Search category…"
                options={activeCategoryNames.map((cat) => ({ value: cat, label: cat }))}
                onChange={(val) => setReqForm({ ...reqForm, category: val || DEFAULT_EXPENSE_CATEGORIES[0] })}
              />
            </div>
            <label className="block text-xs text-slate-300 space-y-1">
              <span>Expected Date</span>
              <IndianDateInput
                value={reqForm.neededDate}
                onChange={(val) => setReqForm({ ...reqForm, neededDate: val })}
                ariaLabel="Expected expense date"
              />
            </label>
            <label className="block text-xs text-slate-300 space-y-1">
              <span>Purpose &amp; Breakdown *</span>
              <input
                className="erp-input"
                required
                placeholder="e.g. Science Lab Consumables / Bus Fuel"
                value={reqForm.purpose}
                onChange={(e) => setReqForm({ ...reqForm, purpose: e.target.value })}
              />
            </label>
            <label className="block text-xs text-slate-300 space-y-1">
              <span>Requested Amount (₹) *</span>
              <input
                type="number"
                min="1"
                className="erp-input"
                required
                placeholder="Amount ₹"
                value={reqForm.requestedAmount}
                onChange={(e) => setReqForm({ ...reqForm, requestedAmount: e.target.value })}
              />
            </label>
            <button type="submit" disabled={busy} className="erp-btn-primary w-full">
              Submit Request
            </button>
          </form>

          <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
            <h3 className="text-base font-bold text-white mb-3">Submitted Expense Requests</h3>
            <DataTable
              data={filteredRequests}
              rowKey={(r) => r.id}
              searchPlaceholder="Search department, category, or purpose…"
              columns={[
                { key: 'dept', header: 'Department', render: (r) => <b>{r.payload?.departmentName || 'General'}</b> },
                { key: 'cat', header: 'Category', render: (r) => r.payload?.category || 'General' },
                { key: 'purp', header: 'Purpose', render: (r) => r.payload?.purpose },
                { key: 'req', header: 'Requested', render: (r) => <span className="tabular-nums">{formatMoney(r.payload?.requestedAmount)}</span> },
                {
                  key: 'app',
                  header: 'Approved',
                  render: (r) =>
                    Number(r.payload?.approvedAmount || 0) > 0 ? (
                      <b className="text-emerald-300 tabular-nums">{formatMoney(r.payload?.approvedAmount)}</b>
                    ) : (
                      <span className="text-slate-500">—</span>
                    ),
                },
                { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'PENDING'} /> },
                {
                  key: 'act',
                  header: 'Controls',
                  render: (r) => (
                    <KebabActionMenu
                      ariaLabel={`Actions for expense request ${r.payload?.purpose || ''}`}
                      items={[
                        {
                          key: 'record_bill',
                          label: 'Record Expense Bill',
                          variant: 'accent',
                          hidden: !(r.status === 'APPROVED' && expensesEnabled),
                          onClick: () => {
                            setEntryForm((prev) => ({
                              ...prev,
                              requestId: r.id,
                              departmentId: r.payload?.departmentId || prev.departmentId,
                              category: r.payload?.category || prev.category,
                            }));
                            setActiveScreen('entry');
                          },
                        },
                        {
                          key: 'delete',
                          label: 'Delete Pending Request',
                          variant: 'danger',
                          hidden: r.status !== 'PENDING',
                          onClick: () => setDeleteFundTarget(r),
                        },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}

      {/* SCREEN 2: REQUEST APPROVAL, DISBURSEMENT & SETTLEMENT */}
      {activeScreen === 'approval' && fundRequestsEnabled && (
        <div className="space-y-4">
          <div className="erp-glass rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-base font-bold text-white">Department Fund Requests &amp; Approvals</h3>
                <p className="text-xs text-slate-400">
                  Review department requests, approve budgets, disburse advances with UTR, and settle accounts.
                </p>
              </div>
              {isTopSchoolAdmin && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 text-[11px] font-semibold text-emerald-300">
                  <ShieldCheck className="w-3.5 h-3.5" /> School Admin Approval Authority
                </span>
              )}
            </div>

            <DataTable
              data={filteredRequests}
              rowKey={(r) => r.id}
              searchPlaceholder="Search department, purpose, or requester…"
              filters={
                <>
                  <FilterSelect
                    label="Filter fund requests by status"
                    value={reqStatusFilter}
                    onChange={setReqStatusFilter}
                    options={[
                      { value: '', label: 'All Statuses' },
                      { value: 'PENDING', label: 'Pending' },
                      { value: 'APPROVED', label: 'Approved' },
                      { value: 'SETTLED', label: 'Settled' },
                      { value: 'REJECTED', label: 'Rejected' },
                    ]}
                  />
                  {reqDeptOptions.length > 0 && (
                    <FilterSelect
                      label="Filter fund requests by department"
                      value={reqDeptFilter}
                      onChange={setReqDeptFilter}
                      options={[
                        { value: '', label: 'All Departments' },
                        ...reqDeptOptions.map((d) => ({ value: d, label: d })),
                      ]}
                    />
                  )}
                  <ClearFiltersButton
                    activeCount={(reqStatusFilter ? 1 : 0) + (reqDeptFilter ? 1 : 0)}
                    onClick={() => {
                      setReqStatusFilter('');
                      setReqDeptFilter('');
                    }}
                  />
                </>
              }
              columns={[
                {
                  key: 'dept',
                  header: 'Department & Requester',
                  render: (r) => (
                    <div>
                      <b className="text-white">{r.payload?.departmentName || 'General'}</b>
                      <p className="text-[11px] text-slate-400">By: {r.payload?.requestedByName || 'Staff'}</p>
                    </div>
                  ),
                },
                {
                  key: 'purp',
                  header: 'Category & Purpose',
                  render: (r) => (
                    <div>
                      <span className="text-[11px] font-semibold text-cyan-300">{r.payload?.category || 'General'}</span>
                      <p className="text-xs text-slate-200">{r.payload?.purpose}</p>
                    </div>
                  ),
                },
                { key: 'req', header: 'Requested', render: (r) => <span className="tabular-nums">{formatMoney(r.payload?.requestedAmount)}</span> },
                {
                  key: 'app',
                  header: 'Approved / Disbursed',
                  render: (r) => {
                    const disb = disbursements
                      .filter((d) => d.payload?.requestId === r.id)
                      .reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
                    return (
                      <div className="tabular-nums text-xs">
                        <div className="font-semibold text-emerald-300">{formatMoney(r.payload?.approvedAmount || 0)}</div>
                        {disb > 0 && <div className="text-[11px] text-slate-400">Disbursed: {formatMoney(disb)}</div>}
                      </div>
                    );
                  },
                },
                { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'PENDING'} /> },
                {
                  key: 'act',
                  header: 'Controls',
                  render: (r) => (
                    <KebabActionMenu
                      ariaLabel={`Actions for fund request ${r.payload?.purpose || ''}`}
                      items={[
                        {
                          key: 'approve',
                          label: 'Approve Request',
                          variant: 'success',
                          hidden: !(canApproveFunds && r.status === 'PENDING'),
                          onClick: () => {
                            setApproveTarget(r);
                            setApproveAmount(String(r.payload?.requestedAmount || ''));
                          },
                        },
                        {
                          key: 'reject',
                          label: 'Reject Request',
                          variant: 'warning',
                          hidden: !(canApproveFunds && r.status === 'PENDING'),
                          onClick: () => {
                            setRejectTarget(r);
                            setRejectReason('');
                          },
                        },
                        {
                          key: 'delete',
                          label: 'Delete Pending Request',
                          variant: 'danger',
                          hidden: r.status !== 'PENDING',
                          onClick: () => setDeleteFundTarget(r),
                        },
                        {
                          key: 'disburse',
                          label: 'Disburse Funds',
                          variant: 'accent',
                          hidden: !(canApproveFunds && r.status === 'APPROVED'),
                          onClick: () => {
                            setDisbTarget(r);
                            setDisbForm({ amount: String(r.payload?.approvedAmount || ''), utr: '' });
                          },
                        },
                        {
                          key: 'add_bill',
                          label: 'Add Expense Bill',
                          hidden: !(r.status === 'APPROVED' && expensesEnabled),
                          onClick: () => {
                            setEntryForm((prev) => ({
                              ...prev,
                              requestId: r.id,
                              departmentId: r.payload?.departmentId || prev.departmentId,
                              category: r.payload?.category || prev.category,
                            }));
                            setActiveScreen('entry');
                          },
                        },
                        {
                          key: 'settle',
                          label: 'Settle Account',
                          variant: 'success',
                          hidden: r.status !== 'APPROVED',
                          onClick: () => setSettleTarget(r),
                        },
                      ]}
                    />
                  ),
                },
              ]}
            />
          </div>

          {disbursements.length > 0 && (
            <div className="erp-glass rounded-2xl p-4 sm:p-5">
              <h3 className="text-base font-bold text-white mb-3">Fund Transfers &amp; Confirmations</h3>
              <DataTable
                data={disbursements}
                rowKey={(r) => r.id}
                columns={[
                  { key: 'utr', header: 'UTR', render: (r) => <span className="font-mono text-cyan-300">{r.payload?.utr}</span> },
                  {
                    key: 'req',
                    header: 'Department / Request',
                    render: (r) => {
                      const req = requests.find((q) => q.id === r.payload?.requestId);
                      return req ? `${req.payload?.departmentName} — ${req.payload?.purpose}` : r.payload?.requestId;
                    },
                  },
                  { key: 'amt', header: 'Amount', render: (r) => <b className="tabular-nums">{formatMoney(r.payload?.amount)}</b> },
                  { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'TRANSFERRED'} /> },
                  {
                    key: 'act',
                    header: 'Confirm',
                    render: (r) =>
                      r.status === 'TRANSFERRED' ? (
                        <button type="button" onClick={() => confirmReceipt(r)} className="erp-btn-primary text-[11px] !py-1 !px-2.5">
                          Confirm Receipt
                        </button>
                      ) : (
                        <span className="text-xs text-emerald-300">Confirmed by {r.payload?.confirmedBy}</span>
                      ),
                  },
                ]}
              />
            </div>
          )}

          {settlements.length > 0 && (
            <div className="erp-glass rounded-2xl p-4 sm:p-5">
              <h3 className="text-base font-bold text-white mb-3">Completed Settlements ({settlements.length})</h3>
              <DataTable
                data={settlements}
                rowKey={(r) => r.id}
                columns={[
                  { key: 'dept', header: 'Department', render: (r) => <b>{r.payload?.departmentName || 'General'}</b> },
                  { key: 'rec', header: 'Confirmed Received', render: (r) => formatMoney(r.payload?.confirmedReceived) },
                  { key: 'exp', header: 'Bills Logged', render: (r) => formatMoney(r.payload?.expensesTotal) },
                  { key: 'ret', header: 'Returned Cash', render: (r) => formatMoney(r.payload?.returnedAmount) },
                  { key: 'by', header: 'Settled By', render: (r) => r.payload?.submittedBy || '—' },
                ]}
              />
            </div>
          )}
        </div>
      )}

      {/* SCREEN 3: EXPENSE ENTRY (Actual Expenses & Bills) */}
      {activeScreen === 'entry' && expensesEnabled && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={saveExpenseEntry} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-5 space-y-3 h-fit">
            <div>
              <h3 className="text-base font-bold text-white">Record Actual Expense &amp; Bill</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Log direct institutional expenses or bills against a confirmed advance request.
              </p>
            </div>

            {fundRequestsEnabled && approvedLinkableRequests.length > 0 && (
              <div className="space-y-1">
                <label className="text-xs text-slate-300">Source / Advance Link</label>
                <SearchableSelect
                  value={entryForm.requestId}
                  placeholder="Direct Institutional Expense (No Advance Request)"
                  emptyOptionLabel="Direct Institutional Expense (No Advance Request)"
                  searchPlaceholder="Search approved requests…"
                  options={approvedLinkableRequests.map((r) => {
                    const bal = requestBalanceMap.get(r.id) || { available: 0 };
                    return {
                      value: r.id,
                      label: `${r.payload?.departmentName}: ${r.payload?.purpose} (Avail: ${formatMoney(bal.available)})`,
                    };
                  })}
                  onChange={(val) => {
                    const found = requests.find((r) => r.id === val);
                    setEntryForm((prev) => ({
                      ...prev,
                      requestId: val,
                      departmentId: found?.payload?.departmentId || prev.departmentId,
                      category: found?.payload?.category || prev.category,
                    }));
                  }}
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-slate-300">Expense Category *</label>
                <SearchableSelect
                  value={entryForm.category}
                  placeholder="Select Category…"
                  searchPlaceholder="Search categories…"
                  options={activeCategoryNames.map((cat) => ({ value: cat, label: cat }))}
                  onChange={(val) => setEntryForm({ ...entryForm, category: val || activeCategoryNames[0] || DEFAULT_EXPENSE_CATEGORIES[0] })}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-300">Department</label>
                <SearchableSelect
                  value={entryForm.departmentId}
                  placeholder="General Office"
                  emptyOptionLabel="General Office"
                  searchPlaceholder="Search department…"
                  options={(departmentScopeOnly ? availableDepartments.filter((d) => myDeptIds.includes(d.id)) : availableDepartments).map((d) => ({
                    value: d.id,
                    label: String(d.payload?.name || d.id),
                  }))}
                  onChange={(val) => setEntryForm({ ...entryForm, departmentId: val })}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs text-slate-300 space-y-1">
                <span>Expense Date *</span>
                <IndianDateInput
                  required
                  value={entryForm.expenseDate}
                  onChange={(val) => setEntryForm({ ...entryForm, expenseDate: val })}
                  ariaLabel="Expense date"
                />
              </label>
              <label className="text-xs text-slate-300 space-y-1">
                <span>Amount (₹) *</span>
                <input
                  type="number"
                  min="1"
                  required
                  className="erp-input"
                  placeholder="0.00"
                  value={entryForm.amount}
                  onChange={(e) => setEntryForm({ ...entryForm, amount: e.target.value })}
                />
              </label>
            </div>

            <label className="block text-xs text-slate-300 space-y-1">
              <span>Expense Particulars / Item *</span>
              <input
                required
                className="erp-input"
                placeholder="e.g. Monthly Electricity Bill / Diesel Refill"
                value={entryForm.title}
                onChange={(e) => setEntryForm({ ...entryForm, title: e.target.value })}
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs text-slate-300 space-y-1">
                <span>Vendor / Payee Name</span>
                <input
                  className="erp-input"
                  placeholder="e.g. BSES Power / Apex Stationery"
                  value={entryForm.vendor}
                  onChange={(e) => setEntryForm({ ...entryForm, vendor: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-300 space-y-1">
                <span>Bill / Invoice Reference</span>
                <input
                  className="erp-input"
                  placeholder="e.g. INV-2026-884"
                  value={entryForm.billRef}
                  onChange={(e) => setEntryForm({ ...entryForm, billRef: e.target.value })}
                />
              </label>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-slate-300">Payment Mode</label>
              <SearchableSelect
                value={entryForm.paymentMode}
                placeholder="Payment Mode"
                searchPlaceholder="Filter mode…"
                options={[
                  { value: 'Bank Transfer / NEFT', label: 'Bank Transfer / NEFT' },
                  { value: 'UPI', label: 'UPI' },
                  { value: 'Cash', label: 'Cash' },
                  { value: 'Cheque', label: 'Cheque' },
                  { value: 'Card', label: 'Corporate / Debit Card' },
                ]}
                onChange={(val) => setEntryForm({ ...entryForm, paymentMode: val || 'Bank Transfer / NEFT' })}
              />
            </div>

            <MultiAttachmentInput
              attachments={entryForm.attachments}
              onChange={(attachments) => setEntryForm({ ...entryForm, attachments })}
              presetCategories={['Bill / Invoice', 'Receipt', 'Voucher']}
              title="Upload Bill / Invoice Photos"
            />

            <button type="submit" disabled={busy} className="erp-btn-primary w-full">
              <Plus className="w-4 h-4" /> Save Expense Entry
            </button>
          </form>

          <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-7">
            <h3 className="text-base font-bold text-white mb-3">Recorded Expense Bills &amp; Receipts</h3>
            <DataTable
              data={filteredEntryExpenses}
              rowKey={(r) => r.doc.id}
              searchPlaceholder="Search particulars, vendor, bill ref…"
              filters={
                <>
                  <FilterSelect
                    label="Filter expenses by category"
                    value={entryCatFilter}
                    onChange={setEntryCatFilter}
                    options={[
                      { value: '', label: 'All Categories' },
                      ...activeCategoryNames.map((c) => ({ value: c, label: c })),
                    ]}
                  />
                  {availableDepartments.length > 0 && (
                    <FilterSelect
                      label="Filter expenses by department"
                      value={entryDeptFilter}
                      onChange={setEntryDeptFilter}
                      options={[
                        { value: '', label: 'All Departments' },
                        ...Array.from(new Set(normalizedExpenses.map((e) => e.department))).map((d) => ({ value: d, label: d })),
                      ]}
                    />
                  )}
                  <ClearFiltersButton
                    activeCount={(entryCatFilter ? 1 : 0) + (entryDeptFilter ? 1 : 0)}
                    onClick={() => {
                      setEntryCatFilter('');
                      setEntryDeptFilter('');
                    }}
                  />
                </>
              }
              columns={[
                { key: 'date', header: 'Date', render: (r) => <span className="text-xs tabular-nums">{formatDateIN(r.expDate)}</span> },
                {
                  key: 'title',
                  header: 'Particulars & Category',
                  render: (r) => (
                    <div>
                      <b className="text-white">{r.title}</b>
                      <p className="text-[11px] text-cyan-300">
                        {r.category} · {r.department}
                      </p>
                      {r.vendor && <p className="text-[11px] text-slate-400">Vendor: {r.vendor}</p>}
                    </div>
                  ),
                },
                {
                  key: 'amt',
                  header: 'Amount',
                  render: (r) => <b className="tabular-nums text-amber-300">{formatMoney(r.amount)}</b>,
                },
                {
                  key: 'ref',
                  header: 'Bill / Mode',
                  render: (r) => (
                    <div className="text-xs">
                      <div>{r.billRef || '—'}</div>
                      <div className="text-[11px] text-slate-400">{r.paymentMode}</div>
                    </div>
                  ),
                },
                {
                  key: 'bills',
                  header: 'Photos & Action',
                  render: (r) => (
                    <div className="flex items-center justify-end gap-2">
                      {r.attachments.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setGalleryTarget({ title: `${r.title} — Bills`, items: r.attachments })}
                          className="inline-flex items-center gap-1 text-xs text-cyan-300 underline"
                        >
                          <Paperclip className="w-3 h-3" /> {r.attachments.length}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500">—</span>
                      )}
                      <KebabActionMenu
                        ariaLabel={`Actions for expense ${r.title}`}
                        items={[
                          {
                            key: 'bills',
                            label: 'View Attached Bills',
                            variant: 'accent',
                            hidden: r.attachments.length === 0,
                            onClick: () => setGalleryTarget({ title: `${r.title} — Bills`, items: r.attachments }),
                          },
                          {
                            key: 'delete',
                            label: 'Delete Expense Entry',
                            variant: 'danger',
                            hidden: !canApproveFunds,
                            onClick: () => setDeleteExpenseTarget(r.doc),
                          },
                        ]}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}

      {/* SCREEN 4: ANNUAL EXPENSE REPORTS */}
      {activeScreen === 'reports' && (
        <div className="space-y-4">
          <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white">Annual &amp; Category-Wise Expense Reports</h3>
                <p className="text-xs text-slate-400">
                  Full-year expenditure analytics by fiscal year, month, expense category, and department.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    generateAnnualExpenseReportPdf({
                      schoolName: session.schoolName,
                      fiscalYearLabel: reportFyFilter === 'ALL' ? 'All Fiscal Years' : reportFyFilter,
                      totalSpent: reportTotals.totalSpent,
                      categoryTotals: reportTotals.categoryTotals,
                      rows: reportFilteredExpenses.map((r) => ({
                        date: r.expDate,
                        title: r.title,
                        category: r.category,
                        department: r.department,
                        vendor: r.vendor || r.billRef || '—',
                        paymentMode: r.paymentMode,
                        amount: r.amount,
                      })),
                    })
                  }
                  className="erp-btn-primary text-xs !py-1.5 !px-3"
                >
                  <FileText className="w-3.5 h-3.5" /> Export PDF
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadXlsx(
                      `expense-report-${reportFyFilter.replace(/\s+/g, '_')}`,
                      'Expense Report',
                      ['Date', 'Particulars', 'Category', 'Department', 'Vendor', 'Bill Ref', 'Payment Mode', 'Amount'],
                      reportFilteredExpenses.map((r) => [
                        r.expDate,
                        r.title,
                        r.category,
                        r.department,
                        r.vendor,
                        r.billRef,
                        r.paymentMode,
                        r.amount,
                      ]),
                    )
                  }
                  className="erp-btn-secondary text-xs !py-1.5 !px-3"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `expense-report-${reportFyFilter.replace(/\s+/g, '_')}`,
                      ['Date', 'Particulars', 'Category', 'Department', 'Vendor', 'Bill Ref', 'Payment Mode', 'Amount'],
                      reportFilteredExpenses.map((r) => [
                        r.expDate,
                        r.title,
                        r.category,
                        r.department,
                        r.vendor,
                        r.billRef,
                        r.paymentMode,
                        r.amount,
                      ]),
                    )
                  }
                  className="erp-btn-secondary text-xs !py-1.5 !px-3"
                >
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="erp-btn-secondary text-xs !py-1.5 !px-3"
                >
                  <Printer className="w-3.5 h-3.5" /> Print
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1d3b6b]/70">
              <FilterSelect
                label="Fiscal Year"
                value={reportFyFilter}
                onChange={(v) => {
                  setReportFyFilter(v);
                  setReportMonthFilter('');
                }}
                options={[
                  { value: 'ALL', label: 'All Years' },
                  ...fiscalYearOptions.map((fy) => ({ value: fy, label: fy })),
                ]}
              />
              <FilterSelect
                label="Filter report by month"
                value={reportMonthFilter}
                onChange={setReportMonthFilter}
                options={[
                  { value: '', label: 'All Months' },
                  ...reportMonthOptions.map((m) => ({ value: m, label: m })),
                ]}
              />
              <FilterSelect
                label="Filter report by category"
                value={reportCatFilter}
                onChange={setReportCatFilter}
                options={[
                  { value: '', label: 'All Categories' },
                  ...activeCategoryNames.map((c) => ({ value: c, label: c })),
                ]}
              />
              <FilterSelect
                label="Filter report by department"
                value={reportDeptFilter}
                onChange={setReportDeptFilter}
                options={[
                  { value: '', label: 'All Departments' },
                  ...Array.from(new Set(normalizedExpenses.map((e) => e.department))).map((d) => ({ value: d, label: d })),
                ]}
              />
              <ClearFiltersButton
                activeCount={
                  (reportFyFilter !== currentFy ? 1 : 0) +
                  (reportMonthFilter ? 1 : 0) +
                  (reportCatFilter ? 1 : 0) +
                  (reportDeptFilter ? 1 : 0)
                }
                onClick={() => {
                  setReportFyFilter(currentFy);
                  setReportMonthFilter('');
                  setReportCatFilter('');
                  setReportDeptFilter('');
                }}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="erp-glass-cyan rounded-xl p-3.5">
                <span className="text-[11px] text-cyan-300">Total Filtered Spend</span>
                <p className="text-xl font-bold text-white tabular-nums mt-1">{formatMoney(reportTotals.totalSpent)}</p>
              </div>
              <div className="erp-glass rounded-xl p-3.5">
                <span className="text-[11px] text-slate-400">Expense Vouchers</span>
                <p className="text-xl font-bold text-white tabular-nums mt-1">{reportFilteredExpenses.length}</p>
              </div>
              <div className="erp-glass-emerald rounded-xl p-3.5">
                <span className="text-[11px] text-emerald-300">Top Expense Category</span>
                <p className="text-sm font-bold text-white mt-1 truncate">
                  {reportTotals.topCategory ? `${reportTotals.topCategory.category}` : 'No expenses'}
                </p>
                {reportTotals.topCategory && (
                  <p className="text-xs text-emerald-300 tabular-nums">{formatMoney(reportTotals.topCategory.amount)}</p>
                )}
              </div>
              <div className="erp-glass rounded-xl p-3.5 border-amber-500/30">
                <span className="text-[11px] text-amber-300">Pending Requests / Advances</span>
                <p className="text-sm font-bold text-white mt-1 tabular-nums">
                  {reportTotals.pendingRequestsCount} Pending · {formatMoney(reportTotals.unsettledApprovedAmount)} Open
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
              <h4 className="text-sm font-bold text-white">Category-Wise Spend Summary</h4>
              {reportTotals.categoryTotals.length === 0 ? (
                <p className="text-xs text-slate-400">No expense entries match the current filters.</p>
              ) : (
                <div className="space-y-2.5">
                  {reportTotals.categoryTotals.map((c) => {
                    const pct = reportTotals.totalSpent > 0 ? Math.round((c.amount / reportTotals.totalSpent) * 100) : 0;
                    return (
                      <div key={c.category} className="rounded-xl border border-[#1d3b6b]/70 bg-[#081530]/60 p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-white">{c.category}</span>
                          <b className="tabular-nums text-cyan-300">{formatMoney(c.amount)}</b>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div className="h-full bg-cyan-400 rounded-full" style={{ width: `${Math.min(100, pct)}%` }} />
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span>{c.count} entry(s)</span>
                          <span className="tabular-nums">{pct}% of total</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
              <h4 className="text-sm font-bold text-white mb-3">Annual Expense Ledger</h4>
              <DataTable
                data={reportFilteredExpenses}
                rowKey={(r) => r.doc.id}
                searchPlaceholder="Search particulars, vendor, bill ref…"
                columns={[
                  { key: 'date', header: 'Date', render: (r) => <span className="tabular-nums text-xs">{formatDateIN(r.expDate)}</span> },
                  { key: 'title', header: 'Particulars', render: (r) => <b>{r.title}</b> },
                  { key: 'cat', header: 'Category', render: (r) => <span className="text-xs text-cyan-300">{r.category}</span> },
                  { key: 'dept', header: 'Department', render: (r) => r.department },
                  { key: 'mode', header: 'Mode / Ref', render: (r) => `${r.paymentMode}${r.billRef ? ` · ${r.billRef}` : ''}` },
                  { key: 'amt', header: 'Amount', render: (r) => <b className="tabular-nums text-amber-300">{formatMoney(r.amount)}</b> },
                ]}
              />
            </div>
          </div>
        </div>
      )}

      {/* Approve Request Modal */}
      <Modal
        open={Boolean(approveTarget)}
        title={`Approve Expense Request — ${approveTarget?.payload?.departmentName}`}
        onClose={() => setApproveTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmApproveRequest} className="space-y-3">
          <p className="text-xs text-slate-300">
            Purpose: <b className="text-white">{approveTarget?.payload?.purpose}</b>
          </p>
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Approved Amount (₹) *</span>
            <input
              type="number"
              min="1"
              required
              className="erp-input"
              value={approveAmount}
              onChange={(e) => setApproveAmount(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setApproveTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Approve Request</button>
          </div>
        </form>
      </Modal>

      {/* Reject Request Modal */}
      <Modal
        open={Boolean(rejectTarget)}
        title={`Reject Request — ${rejectTarget?.payload?.departmentName}`}
        onClose={() => setRejectTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmRejectRequest} className="space-y-3">
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Rejection Reason *</span>
            <input
              required
              className="erp-input"
              placeholder="e.g. Budget exceeds quarterly cap"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRejectTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary bg-rose-600 hover:bg-rose-500">Reject Request</button>
          </div>
        </form>
      </Modal>

      {/* Disburse Funds Modal */}
      <Modal open={Boolean(disbTarget)} title={`Disburse Funds — ${disbTarget?.payload?.departmentName}`} onClose={() => setDisbTarget(null)} maxWidth="max-w-md">
        <form onSubmit={disburseFunds} className="space-y-3">
          <input type="number" required className="erp-input" placeholder="Amount ₹" value={disbForm.amount} onChange={(e) => setDisbForm({ ...disbForm, amount: e.target.value })} />
          <input required className="erp-input" placeholder="Unique Bank UTR" value={disbForm.utr} onChange={(e) => setDisbForm({ ...disbForm, utr: e.target.value })} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDisbTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Send Transfer</button>
          </div>
        </form>
      </Modal>

      {/* Settlement Modal */}
      <Modal open={Boolean(settleTarget)} title="Submit Fund Settlement" onClose={() => setSettleTarget(null)} maxWidth="max-w-md">
        <form onSubmit={submitSettlement} className="space-y-3">
          <p className="text-xs text-slate-300">
            Expenses Logged:{' '}
            <b>{formatMoney(expenses.filter((x) => x.payload?.requestId === settleTarget?.id).reduce((s, x) => s + Number(x.payload?.amount || 0), 0))}</b>
          </p>
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Unspent Cash Returned (₹)</span>
            <input type="number" required className="erp-input" value={returnedCash} onChange={(e) => setReturnedCash(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setSettleTarget(null)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Finalize Settlement</button>
          </div>
        </form>
      </Modal>

      {/* Expense Category Master Modal */}
      <Modal
        open={catModalOpen}
        title="Expense Category Master"
        subtitle="Add or manage school-specific expense categories used in Expense Entry and Annual Reports"
        onClose={() => {
          setCatModalOpen(false);
          setCatForm({ id: '', name: '', description: '', budgetLimit: '' });
        }}
        maxWidth="max-w-xl"
      >
        <div className="space-y-4">
          <form onSubmit={saveCategoryMaster} className="rounded-xl border border-[#1d3b6b]/80 bg-[#081530]/60 p-3 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                required
                className="erp-input"
                placeholder="Category Name (e.g. Sports & Kits) *"
                value={catForm.name}
                onChange={(e) => setCatForm({ ...catForm, name: e.target.value })}
              />
              <input
                type="number"
                min="0"
                className="erp-input"
                placeholder="Annual Budget Cap ₹ (Optional)"
                value={catForm.budgetLimit}
                onChange={(e) => setCatForm({ ...catForm, budgetLimit: e.target.value })}
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className="erp-input flex-1"
                placeholder="Short description / notes (optional)"
                value={catForm.description}
                onChange={(e) => setCatForm({ ...catForm, description: e.target.value })}
              />
              <div className="flex gap-2">
                {catForm.id && (
                  <button
                    type="button"
                    onClick={() => setCatForm({ id: '', name: '', description: '', budgetLimit: '' })}
                    className="erp-btn-secondary text-xs"
                  >
                    Cancel Edit
                  </button>
                )}
                <button type="submit" disabled={busy} className="erp-btn-primary text-xs whitespace-nowrap">
                  <Plus className="w-3.5 h-3.5" /> {catForm.id ? 'Update Category' : 'Add Category'}
                </button>
              </div>
            </div>
          </form>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {categoryDocs.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">Custom School Categories</p>
                {categoryDocs.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#1d3b6b]/70 bg-[#081530]/50 px-3 py-2 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <b className="text-white">{c.payload?.name}</b>
                        <StatusBadge status={c.status || 'ACTIVE'} />
                      </div>
                      {(c.payload?.description || Number(c.payload?.budgetLimit || 0) > 0) && (
                        <p className="text-[11px] text-slate-400">
                          {c.payload?.description}
                          {Number(c.payload?.budgetLimit || 0) > 0 ? ` · Cap: ${formatMoney(c.payload?.budgetLimit)}` : ''}
                        </p>
                      )}
                    </div>
                    <KebabActionMenu
                      ariaLabel={`Actions for category ${c.payload?.name || ''}`}
                      items={[
                        {
                          key: 'edit',
                          label: 'Edit Category',
                          variant: 'accent',
                          onClick: () =>
                            setCatForm({
                              id: c.id,
                              name: String(c.payload?.name || ''),
                              description: String(c.payload?.description || ''),
                              budgetLimit: c.payload?.budgetLimit ? String(c.payload.budgetLimit) : '',
                            }),
                        },
                        {
                          key: 'toggle',
                          label: c.status === 'INACTIVE' ? 'Activate Category' : 'Disable Category',
                          disabled: busy,
                          onClick: () => toggleCategoryStatus(c),
                        },
                        {
                          key: 'delete',
                          label: 'Delete Category',
                          variant: 'danger',
                          disabled: busy,
                          onClick: () => removeCategoryDoc(c),
                        },
                      ]}
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5 pt-1">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Built-In Standard Categories</p>
              <div className="flex flex-wrap gap-1.5">
                {DEFAULT_EXPENSE_CATEGORIES.map((name) => (
                  <span key={name} className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/60 text-[11px] text-slate-200">
                    {name}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Modal>

      <AttachmentGalleryModal
        open={Boolean(galleryTarget)}
        title={galleryTarget?.title || 'Expense Bills'}
        attachments={galleryTarget?.items || []}
        onClose={() => setGalleryTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteFundTarget)}
        title="Delete Pending Fund Request?"
        message={`Remove fund request "${deleteFundTarget?.payload?.purpose}"?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={deletePendingRequest}
        onCancel={() => setDeleteFundTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteExpenseTarget)}
        title="Delete Expense Entry?"
        message={`Remove recorded expense "${deleteExpenseTarget?.payload?.title}"?`}
        confirmLabel="Delete Expense"
        danger
        busy={busy}
        onConfirm={deleteExpenseRecord}
        onCancel={() => setDeleteExpenseTarget(null)}
      />
    </div>
  );
}

export function ReconciliationView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [ledger, setLedger] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [batches, setBatches] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [lg, bt] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'ledger_entries', authUser),
        listSchoolSubcollection(session.schoolId, 'reconciliations', authUser),
      ]);
      setLedger(lg);
      setBatches(bt);
    } catch (err: any) {
      notify(err?.message || 'Unable to load reconciliation batches.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId]);

  const income = ledger.filter((l) => l.payload?.entryType === 'INCOME').reduce((s, l) => s + Number(l.payload?.amount || 0), 0);
  const expense = ledger.filter((l) => l.payload?.entryType === 'EXPENSE').reduce((s, l) => s + Number(l.payload?.amount || 0), 0);

  async function createBatch(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'reconciliations',
        recordType: 'reconciliation',
        status: 'OPEN',
        payload: {
          title: title.trim(),
          incomeTotal: income,
          expenseTotal: expense,
          netBalance: income - expense,
          createdByEmail: session.memberEmail,
          createdByName: session.name,
        },
        authUser,
        auditAction: 'RECONCILIATION_OPENED',
        actorName: session.name,
      });
      setTitle('');
      await load();
      notify('Reconciliation batch opened.');
    } catch (err: any) {
      notify(err?.message || 'Unable to open reconciliation batch.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const isTopAuthority =
    session.isPlatformOwner ||
    session.portal === 'school' ||
    session.roleKey === 'school_admin' ||
    session.permissions.includes('*');

  async function closeBatch(b: SchoolEntityDoc<any>) {
    if (b.payload?.createdByEmail === session.memberEmail && !isTopAuthority) {
      notify('Separation of duties: a different reviewer must close this batch.', 'error');
      return;
    }
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'reconciliations',
        docId: b.id,
        status: 'CLOSED',
        payloadPatch: { closedBy: session.name, closedAt: new Date().toISOString() },
        authUser,
        auditAction: 'RECONCILIATION_CLOSED',
        actorName: session.name,
      });
      await load();
      notify('Reconciliation batch closed.');
    } catch (err: any) {
      notify(err?.message || 'Unable to close reconciliation batch.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="erp-glass-emerald rounded-2xl p-4">
          <span className="text-xs text-emerald-300">Ledger Income</span>
          <p className="text-2xl font-bold text-white tabular-nums mt-1">{formatMoney(income)}</p>
        </div>
        <div className="erp-glass rounded-2xl p-4 border-rose-500/30">
          <span className="text-xs text-rose-300">Ledger Expenses</span>
          <p className="text-2xl font-bold text-white tabular-nums mt-1">{formatMoney(expense)}</p>
        </div>
        <div className="erp-glass-cyan rounded-2xl p-4">
          <span className="text-xs text-cyan-300">Net Cash Position</span>
          <p className="text-2xl font-bold text-white tabular-nums mt-1">{formatMoney(income - expense)}</p>
        </div>
      </div>

      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <form onSubmit={createBatch} className="flex flex-wrap gap-3 items-center justify-between">
          <input className="erp-input !max-w-sm" required placeholder="Reconciliation Batch Title (e.g. Nov 2026 Close)" value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="erp-btn-primary">Create Batch</button>
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  'school-ledger',
                  ['Date', 'Type', 'Category', 'Reference', 'Description', 'Amount'],
                  ledger.map((l) => [l.payload?.entryDate, l.payload?.entryType, l.payload?.category, l.payload?.reference, l.payload?.description, l.payload?.amount]),
                )
              }
              className="erp-btn-secondary"
            >
              <Download className="w-4 h-4" /> Export Ledger CSV
            </button>
          </div>
        </form>
        <DataTable
          data={batches}
          rowKey={(r) => r.id}
          columns={[
            { key: 'title', header: 'Batch', render: (r) => <b>{r.payload?.title}</b> },
            { key: 'inc', header: 'Income', render: (r) => formatMoney(r.payload?.incomeTotal) },
            { key: 'exp', header: 'Expense', render: (r) => formatMoney(r.payload?.expenseTotal) },
            { key: 'net', header: 'Net', render: (r) => formatMoney(r.payload?.netBalance) },
            { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'OPEN'} /> },
            {
              key: 'act',
              header: 'Action',
              render: (r) =>
                r.status === 'OPEN' ? (
                  <button type="button" onClick={() => closeBatch(r)} className="erp-btn-primary text-[11px] !py-1 !px-2.5">Close Batch</button>
                ) : (
                  `Closed by ${r.payload?.closedBy}`
                ),
            },
          ]}
        />
      </div>
    </div>
  );
}

export function ExcelImportView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const { isSubcollectionEnabled, isModuleEnabled } = useSchoolModules();
  const allowedTargets = useMemo(() => {
    const list: Array<{ value: 'students' | 'staff'; label: string }> = [];
    if (isSubcollectionEnabled('students')) list.push({ value: 'students', label: 'Students' });
    if (isSubcollectionEnabled('staff')) list.push({ value: 'staff', label: 'Staff' });
    return list;
  }, [isSubcollectionEnabled]);

  const [targetType, setTargetType] = useState<'students' | 'staff'>(allowedTargets[0]?.value || 'students');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Array<Record<string, string>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({
    name: '',
    identifier: '',
    email: '',
    phone: '',
    secondary: '',
  });
  const [imports, setImports] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (allowedTargets.length && !allowedTargets.some((t) => t.value === targetType)) {
      setTargetType(allowedTargets[0].value);
    }
  }, [allowedTargets, targetType]);

  async function loadImports() {
    try {
      setImports(await listSchoolSubcollection(session.schoolId, 'excel_imports', authUser));
    } catch (err: any) {
      notify(err?.message || 'Unable to load import history.', 'error');
    }
  }

  useEffect(() => {
    loadImports();
  }, [session.schoolId]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      const parsed = await parseSpreadsheetFile(file);
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping({
        name: parsed.headers.find((h) => h.toLowerCase().includes('name')) || parsed.headers[0] || '',
        identifier: parsed.headers.find((h) => /adm|roll|code|id/i.test(h)) || parsed.headers[1] || '',
        email: parsed.headers.find((h) => h.toLowerCase().includes('email')) || '',
        phone: parsed.headers.find((h) => /phone|mobile/i.test(h)) || '',
        secondary: parsed.headers.find((h) => /class|dept|role/i.test(h)) || '',
      });
      notify(`Parsed ${parsed.rows.length} rows from ${file.name}. Verify mapping before commit.`);
    } catch (e: any) {
      notify(e?.message || 'Unable to parse spreadsheet.', 'error');
    }
  }

  async function commitImport() {
    if (!rows.length || !mapping.name) return;
    if (!isModuleEnabled(targetType)) {
      notify(`MODULE_NOT_ENABLED: ${targetType} module is disabled for this school.`, 'error');
      return;
    }
    setBusy(true);
    try {
      const mappedRows = rows
        .map((r) => ({
          name: String(r[mapping.name] || '').trim(),
          departmentName: targetType === 'staff' ? r[mapping.secondary] || 'General' : undefined,
        }))
        .filter((r) => Boolean(r.name));
      await authorizeSchoolImport(authUser, session.schoolId, targetType, mappedRows);

      const createdIds: string[] = [];
      for (const r of rows) {
        const name = String(r[mapping.name] || '').trim();
        if (!name) continue;
        const payload =
          targetType === 'students'
            ? {
                name,
                admissionNo: r[mapping.identifier] || `ADM-${Date.now().toString().slice(-5)}`,
                guardianEmail: r[mapping.email] || '',
                guardianPhone: r[mapping.phone] || '',
                className: r[mapping.secondary] || '',
              }
            : {
                name,
                employeeCode: r[mapping.identifier] || `EMP-${Date.now().toString().slice(-4)}`,
                email: r[mapping.email] || '',
                phone: r[mapping.phone] || '',
                departmentName: r[mapping.secondary] || 'General',
                roleKey: 'staff',
                basicSalary: isModuleEnabled('salary') ? 30000 : 0,
                allowances: 0,
              };
        const created = await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: targetType,
          recordType: targetType === 'students' ? 'student' : 'staff',
          payload,
          authUser,
        });
        createdIds.push(created.id);
      }

      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'excel_imports',
        recordType: 'excel_import',
        status: 'COMMITTED',
        payload: {
          targetType,
          rowCount: createdIds.length,
          createdIds,
          importedBy: session.name,
        },
        authUser,
        auditAction: 'EXCEL_IMPORT_COMMITTED',
        actorName: session.name,
      });

      setRows([]);
      setHeaders([]);
      await loadImports();
      notify(`Imported ${createdIds.length} ${targetType} records successfully!`);
    } catch (err: any) {
      notify(err?.message || 'Bulk import failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rollbackImport(job: SchoolEntityDoc<any>) {
    setBusy(true);
    try {
      const sub = job.payload?.targetType || 'students';
      for (const id of job.payload?.createdIds || []) {
        await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: sub, docId: id, authUser }).catch(() => null);
      }
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'excel_imports',
        docId: job.id,
        status: 'ROLLED_BACK',
        authUser,
        auditAction: 'EXCEL_IMPORT_ROLLED_BACK',
        actorName: session.name,
      });
      await loadImports();
      notify('Import batch rolled back.');
    } catch (err: any) {
      notify(err?.message || 'Unable to rollback import batch.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-cyan-400" /> Excel / CSV Bulk Import
            </h3>
            <p className="text-xs text-slate-400">Upload .xlsx or .csv, map columns, preview rows, commit or rollback.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <select className="erp-input !w-auto" value={targetType} onChange={(e) => setTargetType(e.target.value as any)}>
              {allowedTargets.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                downloadXlsx(
                  `${targetType}-template`,
                  targetType,
                  targetType === 'students'
                    ? ['Name', 'AdmissionNo', 'GuardianEmail', 'Phone', 'Class']
                    : ['Name', 'EmployeeCode', 'Email', 'Phone', 'Department'],
                  [],
                )
              }
              className="erp-btn-secondary text-xs"
            >
              <Download className="w-3.5 h-3.5" /> Download Template
            </button>
            <label className="erp-btn-primary text-xs cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> Upload XLSX / CSV
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => handleFile(e.target.files?.[0])} />
            </label>
          </div>
        </div>

        {headers.length > 0 && (
          <div className="space-y-4 pt-3 border-t border-[#1e3d70]">
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              {[
                ['name', 'Full Name *'],
                ['identifier', targetType === 'students' ? 'Admission No' : 'Staff Code'],
                ['email', 'Email'],
                ['phone', 'Phone'],
                ['secondary', targetType === 'students' ? 'Class' : 'Department'],
              ].map(([k, lbl]) => (
                <label key={k} className="text-xs text-slate-300 space-y-1">
                  <span>{lbl}</span>
                  <select className="erp-input" value={mapping[k]} onChange={(e) => setMapping({ ...mapping, [k]: e.target.value })}>
                    <option value="">— Skip —</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <div className="flex items-center justify-between">
              <p className="text-xs text-cyan-300">{rows.length} rows ready for import</p>
              <button type="button" disabled={busy || !mapping.name} onClick={commitImport} className="erp-btn-primary">
                {busy ? 'Importing…' : `Commit ${rows.length} Records`}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="erp-glass rounded-2xl p-4 sm:p-5">
        <h3 className="text-base font-bold text-white mb-3">Import History &amp; Rollback</h3>
        <DataTable
          data={imports}
          rowKey={(r) => r.id}
          columns={[
            { key: 'type', header: 'Target', render: (r) => <b className="capitalize">{r.payload?.targetType}</b> },
            { key: 'cnt', header: 'Imported', render: (r) => `${r.payload?.rowCount} rows` },
            { key: 'by', header: 'By', render: (r) => r.payload?.importedBy },
            { key: 'date', header: 'Date', render: (r) => new Date(tsToIso(r.createdAt)).toLocaleString('en-IN') },
            { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status || 'COMMITTED'} /> },
            {
              key: 'act',
              header: 'Rollback',
              render: (r) =>
                r.status === 'COMMITTED' ? (
                  <button type="button" disabled={busy} onClick={() => rollbackImport(r)} className="px-2.5 py-1 rounded-lg border border-rose-500/40 text-rose-300 text-xs">
                    <RotateCcw className="w-3 h-3 inline mr-1" /> Rollback
                  </button>
                ) : (
                  'Rolled Back'
                ),
            },
          ]}
        />
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  AlertTriangle,
  ArrowRightLeft,
  ArrowUpCircle,
  BedDouble,
  BookOpen,
  Bus,
  CalendarClock,
  Download,
  FileCheck2,
  FileText,
  GraduationCap,
  Plus,
  Printer,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import {
  createNotification,
  createSchoolRecord,
  deleteSchoolRecord,
  issueStudentTransferCertificate,
  listSchoolSubcollection,
  tsToIso,
  updateSchoolRecord,
} from '../../lib/erpDb';
import { formatDateIN } from '../../lib/dateFormat';
import { downloadXlsx } from '../../lib/exports';
import {
  getClassSortOrder,
  getStandardClassSpec,
  getStreamOption,
  normalizeGradeKey,
  STANDARD_CLASS_CATALOG,
} from '../../lib/academicCatalog';
import { AttachmentItem, PortalSession, SchoolEntityDoc } from '../../lib/types';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import {
  AttachmentGalleryModal,
  ClearFiltersButton,
  ConfirmDialog,
  DataTable,
  FilterSelect,
  formatMoney,
  IndianDateInput,
  KebabActionMenu,
  Modal,
  SearchableSelect,
  StatusBadge,
} from '../../components/UiPrimitives';
import { StudentOnboardingModal, StudentOnboardingSubmitData } from './StudentOnboardingModal';

export function StudentsView({
  session,
  authUser,
  notify,
  restrictedClassIds,
  initialStatusFilter = 'ACTIVE',
  onOpenPromotion,
  onOpenTcPage,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  restrictedClassIds?: string[];
  initialStatusFilter?: 'ACTIVE' | 'ALL' | 'ARCHIVED' | 'TRANSFERRED' | 'ALUMNI';
  onOpenPromotion?: () => void;
  onOpenTcPage?: (student?: SchoolEntityDoc<any>) => void;
}) {
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [customFields, setCustomFields] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [attendance, setAttendance] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fees, setFees] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [feeStructures, setFeeStructures] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [hostelRooms, setHostelRooms] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [hostelAllocations, setHostelAllocations] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [transportRoutes, setTransportRoutes] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [buses, setBuses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [transportAssignments, setTransportAssignments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [tcRecords, setTcRecords] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [classFilter, setClassFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'ALL' | 'ARCHIVED' | 'TRANSFERRED' | 'ALUMNI'>(initialStatusFilter);
  const [genderFilter, setGenderFilter] = useState('');
  const [facilityFilter, setFacilityFilter] = useState<'' | 'HOSTEL' | 'TRANSPORT'>('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<SchoolEntityDoc<any> | null>(null);
  const [profileStudent, setProfileStudent] = useState<SchoolEntityDoc<any> | null>(null);
  const [galleryTarget, setGalleryTarget] = useState<{ title: string; items: AttachmentItem[] } | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ student: SchoolEntityDoc<any>; type: 'archive' | 'delete' } | null>(null);

  // Real-World Transfer Certificate (TC) state
  const [tcModalStudent, setTcModalStudent] = useState<SchoolEntityDoc<any> | null>(null);
  const [tcForm, setTcForm] = useState({
    tcNumber: '',
    issueDate: new Date().toISOString().slice(0, 10),
    reason: 'Family Relocation / Parent Transfer',
    conduct: 'Very Good',
    remarks: '',
  });
  const [tcRegistryOpen, setTcRegistryOpen] = useState(false);
  const [previewTc, setPreviewTc] = useState<Record<string, any> | null>(null);

  const [busy, setBusy] = useState(false);

  const { isModuleEnabled, isSubcollectionEnabled, hasAccess, enabledModules } = useSchoolModules();
  const hostelEnabled = isModuleEnabled('hostel');
  const transportEnabled = isModuleEnabled('transport');

  async function load() {
    try {
      const [st, cl, cf, att, fe, fs, hRm, hAl, tRt, tBus, tAsg, tcs] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'students', authUser),
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('custom_fields') ? listSchoolSubcollection(session.schoolId, 'custom_fields', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('attendance') ? listSchoolSubcollection(session.schoolId, 'attendance', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('fees') ? listSchoolSubcollection(session.schoolId, 'fees', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('fees') ? listSchoolSubcollection(session.schoolId, 'fee_structures', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_rooms', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_allocations', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'transport_routes', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'buses', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'transport_assignments', authUser).catch(() => []) : Promise.resolve([]),
        listSchoolSubcollection(session.schoolId, 'tc_records', authUser).catch(() => []),
      ]);
      setStudents(st);
      setClasses(cl);
      setCustomFields(cf);
      setAttendance(att);
      setFees(fe);
      setFeeStructures(fs);
      setHostelRooms(hRm);
      setHostelAllocations(hAl);
      setTransportRoutes(tRt);
      setBuses(tBus);
      setTransportAssignments(tAsg);
      setTcRecords(tcs);
    } catch (err: any) {
      notify(err?.message || 'Unable to load student registry.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  const sortedClasses = useMemo(
    () =>
      [...classes].sort(
        (a, b) =>
          getClassSortOrder(a.payload?.name || '') - getClassSortOrder(b.payload?.name || '') ||
          String(a.payload?.name || '').localeCompare(String(b.payload?.name || '')),
      ),
    [classes],
  );

  const visibleClasses = useMemo(() => {
    if (!restrictedClassIds) return sortedClasses;
    return sortedClasses.filter((c) => restrictedClassIds.includes(c.id));
  }, [sortedClasses, restrictedClassIds]);

  const canCreateStudent = hasAccess('students', 'create');
  const canEditStudent = hasAccess('students', 'edit');
  const canDeleteStudent = hasAccess('students', 'delete');

  const visible = useMemo(() => {
    const allowedGradeKeys = new Set(
      visibleClasses.map((c) => normalizeGradeKey(c.payload?.name || '')).filter(Boolean),
    );
    return students.filter((s) => {
      const st = s.status || 'ACTIVE';
      if (statusFilter === 'ACTIVE' && (st === 'ARCHIVED' || st === 'TRANSFERRED' || st === 'ALUMNI')) return false;
      if (statusFilter === 'ARCHIVED' && st !== 'ARCHIVED') return false;
      if (statusFilter === 'TRANSFERRED' && st !== 'TRANSFERRED') return false;
      if (statusFilter === 'ALUMNI' && st !== 'ALUMNI') return false;
      if (restrictedClassIds) {
        const directMatch = restrictedClassIds.includes(s.payload?.classId || '');
        const fallbackMatch =
          !s.payload?.classId &&
          allowedGradeKeys.has(normalizeGradeKey(s.payload?.gradeKey || s.payload?.className || ''));
        if (!directMatch && !fallbackMatch) return false;
      }
      if (classFilter && s.payload?.classId !== classFilter) return false;
      if (genderFilter && String(s.payload?.gender || '') !== genderFilter) return false;
      if (facilityFilter === 'HOSTEL' && !s.payload?.hostelRequired) return false;
      if (facilityFilter === 'TRANSPORT' && !s.payload?.transportRequired) return false;
      return true;
    });
  }, [students, classFilter, statusFilter, genderFilter, facilityFilter, restrictedClassIds, visibleClasses]);

  const activeStudentFilters =
    (classFilter ? 1 : 0) +
    (statusFilter !== 'ACTIVE' ? 1 : 0) +
    (genderFilter ? 1 : 0) +
    (facilityFilter ? 1 : 0);

  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(st: SchoolEntityDoc<any>) {
    setEditing(st);
    setFormOpen(true);
  }

  async function ensureClassIdForSelection(data: StudentOnboardingSubmitData): Promise<{ classId: string; baseClassName: string; gradeKey: string }> {
    const opt = data.selectedClassOption;
    if (opt?.existingClassId) {
      return {
        classId: opt.existingClassId,
        baseClassName: opt.gradeName,
        gradeKey: opt.gradeKey,
      };
    }
    const gradeName = opt?.gradeName || data.classSelection.replace('catalog:', '');
    const gradeKey = opt?.gradeKey || normalizeGradeKey(gradeName);
    const alreadyCreated = classes.find((c) => normalizeGradeKey(c.payload?.name || '') === gradeKey);
    if (alreadyCreated) {
      return {
        classId: alreadyCreated.id,
        baseClassName: alreadyCreated.payload?.name || gradeName,
        gradeKey,
      };
    }
    const spec = getStandardClassSpec(gradeName);
    const createdClass = await createSchoolRecord({
      schoolId: session.schoolId,
      subcollection: 'classes',
      recordType: 'class',
      payload: {
        name: spec?.name || gradeName,
        section: data.section || 'A',
        roomNo: spec?.defaultRoom || '',
        capacity: 40,
        classTeacherId: '',
        classTeacherName: '',
      },
      authUser,
      auditAction: 'CLASS_AUTO_CREATED',
      actorName: session.name,
    });
    return {
      classId: createdClass.id,
      baseClassName: spec?.name || gradeName,
      gradeKey,
    };
  }

  async function saveStudentOnboarding(data: StudentOnboardingSubmitData) {
    if (!data.name.trim()) return;
    setBusy(true);
    try {
      const resolvedClass = await ensureClassIdForSelection(data);
      const effectiveSection = (data.section || 'A').trim();
      const className = `${resolvedClass.baseClassName} ${effectiveSection}`.trim();
      const hostelRoom = data.hostelRequired ? hostelRooms.find((r) => r.id === data.hostelRoomId) : null;
      const bus = data.transportRequired ? buses.find((b) => b.id === data.transportBusId) : null;
      const route = data.transportRequired ? transportRoutes.find((r) => r.id === (data.transportRouteId || bus?.payload?.routeId)) : null;

      const totalGross =
        data.admissionFee +
        data.tuitionFee +
        data.examLabFee +
        (data.hostelRequired ? data.hostelFee : 0) +
        (data.transportRequired ? data.transportFee : 0);
      const netPayable = Math.max(0, totalGross - data.concession);

      const payload = {
        name: data.name.trim(),
        admissionNo: data.admissionNo.trim() || `ADM-${Date.now().toString().slice(-5)}`,
        rollNo: data.rollNo.trim(),
        admissionType: data.admissionType,
        academicSession: data.academicSession,
        classId: resolvedClass.classId,
        gradeKey: resolvedClass.gradeKey,
        section: effectiveSection,
        className,
        streamKey: data.streamKey,
        streamLabel: data.streamLabel,
        subjects: data.subjects,
        gender: data.gender,
        dob: data.dob,
        bloodGroup: data.bloodGroup,
        phone: data.phone.trim(),
        address: data.address.trim(),
        guardianName: data.guardianName.trim(),
        motherName: data.motherName.trim(),
        guardianPhone: data.guardianPhone.trim(),
        emergencyPhone: data.emergencyPhone.trim(),
        guardianEmail: data.guardianEmail.trim().toLowerCase(),
        hostelRequired: data.hostelRequired,
        hostelRoomId: hostelRoom?.id || data.hostelRoomId || '',
        hostelRoomLabel: hostelRoom ? `${hostelRoom.payload?.buildingName || 'Block'} · Room ${hostelRoom.payload?.roomNo}` : '',
        messIncluded: data.hostelRequired ? data.messIncluded : false,
        hostelFee: data.hostelRequired ? data.hostelFee : 0,
        transportRequired: data.transportRequired,
        transportBusId: bus?.id || data.transportBusId || '',
        transportRouteId: route?.id || data.transportRouteId || '',
        transportRouteLabel: route?.payload?.name || bus?.payload?.routeName || '',
        pickupStop: data.transportRequired ? data.pickupStop : '',
        transportFee: data.transportRequired ? data.transportFee : 0,
        admissionFee: data.admissionFee,
        tuitionFee: data.tuitionFee,
        examLabFee: data.examLabFee,
        concession: data.concession,
        billingFrequency: data.billingFrequency,
        totalOnboardingFee: netPayable,
        attachments: data.attachments,
        custom: data.custom,
      };

      let studentId = editing?.id || '';
      if (editing) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'students',
          docId: editing.id,
          fullPayload: payload,
          userEmail: payload.guardianEmail || null,
          authUser,
          auditAction: 'STUDENT_UPDATED',
          actorName: session.name,
        });
        notify('Student record updated.');
      } else {
        const created = await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'students',
          recordType: 'student',
          userEmail: payload.guardianEmail || null,
          payload,
          authUser,
          auditAction: 'STUDENT_CREATED',
          actorName: session.name,
        });
        studentId = created.id;

        // Allocate Hostel bed if selected
        if (data.hostelRequired && hostelRoom) {
          const occ = hostelAllocations.filter((a) => a.payload?.roomId === hostelRoom.id && a.status === 'ACTIVE').length;
          if (occ < Number(hostelRoom.payload?.capacity || 999)) {
            await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'hostel_allocations',
              recordType: 'hostel_allocation',
              userEmail: payload.guardianEmail || null,
              payload: {
                studentId,
                studentName: payload.name,
                roomId: hostelRoom.id,
                roomNo: hostelRoom.payload?.roomNo,
                buildingName: hostelRoom.payload?.buildingName || 'Main Block',
                monthlyFee: data.hostelFee || Number(hostelRoom.payload?.monthlyFee || 0),
                messIncluded: data.messIncluded,
                guardianEmail: payload.guardianEmail || '',
              },
              authUser,
            });
          }
        }

        // Assign Transport bus/route if selected
        if (data.transportRequired && bus) {
          const used = transportAssignments.filter((a) => a.payload?.busId === bus.id && a.status === 'ACTIVE').length;
          if (used < Number(bus.payload?.capacity || 999)) {
            await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'transport_assignments',
              recordType: 'transport_assignment',
              userEmail: payload.guardianEmail || null,
              payload: {
                studentId,
                studentName: payload.name,
                busId: bus.id,
                busNumber: bus.payload?.busNumber,
                routeName: route?.payload?.name || bus.payload?.routeName || '',
                monthlyFee: data.transportFee || Number(route?.payload?.monthlyFee || 0),
                stopName: data.pickupStop || '',
              },
              authUser,
            });
          }
        }

        // Generate onboarding fee demand (+ optional initial payment & receipt)
        if (data.createFeeDemand && netPayable > 0) {
          const paidNow = data.collectInitialNow ? Math.min(netPayable, Math.max(0, data.initialPaidAmount)) : 0;
          const initialStatus = paidNow >= netPayable ? 'PAID' : paidNow > 0 ? 'PARTIAL' : 'PENDING';
          const feeTitle = `${className} Admission & Onboarding Fee`;

          const createdFee = await createSchoolRecord({
            schoolId: session.schoolId,
            subcollection: 'fees',
            recordType: 'fee',
            status: initialStatus,
            userEmail: payload.guardianEmail || null,
            payload: {
              studentId,
              studentName: payload.name,
              admissionNo: payload.admissionNo,
              className,
              guardianEmail: payload.guardianEmail || '',
              title: feeTitle,
              grossAmount: totalGross,
              discount: data.concession,
              amount: netPayable,
              paidAmount: paidNow,
              dueDate: new Date().toISOString().slice(0, 10),
              feeBreakdown: {
                admissionFee: data.admissionFee,
                tuitionFee: data.tuitionFee,
                examLabFee: data.examLabFee,
                hostelFee: data.hostelRequired ? data.hostelFee : 0,
                transportFee: data.transportRequired ? data.transportFee : 0,
                concession: data.concession,
                billingFrequency: data.billingFrequency,
              },
            },
            authUser,
            auditAction: 'FEE_DEMAND_CREATED',
            actorName: session.name,
          });

          if (paidNow > 0) {
            const receiptNumber = `REC-${Date.now().toString().slice(-6)}`;
            await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'fee_receipts',
              recordType: 'fee_receipt',
              status: 'ISSUED',
              userEmail: payload.guardianEmail || null,
              payload: {
                receiptNumber,
                feeId: createdFee.id,
                studentId,
                studentName: payload.name,
                admissionNo: payload.admissionNo,
                className,
                feeTitle,
                totalAmount: netPayable,
                amountPaid: paidNow,
                balanceRemaining: Math.max(0, netPayable - paidNow),
                paymentMode: data.paymentMode || 'UPI',
                utrOrRef: data.paymentRef || 'Admission Desk',
                paymentDate: new Date().toISOString().slice(0, 10),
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
                category: 'Student Fees',
                reference: receiptNumber,
                amount: paidNow,
                description: `${feeTitle} — ${payload.name}`,
                entryDate: new Date().toISOString().slice(0, 10),
              },
              authUser,
            });
            if (payload.guardianEmail) {
              await createNotification(authUser, {
                schoolId: session.schoolId,
                schoolName: session.schoolName,
                userEmail: payload.guardianEmail,
                title: `Welcome ${payload.name} · Receipt ${receiptNumber}`,
                body: `Admission completed for ${className}. Payment of ${formatMoney(paidNow)} received.`,
                category: 'FEE_RECEIPT',
                accessEmails: [payload.guardianEmail, session.authEmail],
              });
            }
          }
        }

        notify('Student onboarded successfully with class, facility & fee records!');
      }
      setFormOpen(false);
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save student.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function executeArchiveOrDelete() {
    if (!confirmAction) return;
    setBusy(true);
    try {
      if (confirmAction.type === 'archive') {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'students',
          docId: confirmAction.student.id,
          status: 'ARCHIVED',
          authUser,
          auditAction: 'STUDENT_ARCHIVED',
          actorName: session.name,
        });
        notify('Student archived.');
      } else {
        await deleteSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'students',
          docId: confirmAction.student.id,
          authUser,
          actorName: session.name,
        });
        notify('Student deleted permanently.');
      }
      setConfirmAction(null);
      await load();
    } catch (err: any) {
      notify(err?.message || 'Action failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function openTcModal(student: SchoolEntityDoc<any>) {
    setTcModalStudent(student);
    setTcForm({
      tcNumber: '',
      issueDate: new Date().toISOString().slice(0, 10),
      reason: 'Family Relocation / Parent Transfer',
      conduct: 'Very Good',
      remarks: '',
    });
  }

  async function submitIssueTc(e: React.FormEvent) {
    e.preventDefault();
    if (!tcModalStudent) return;
    if (!tcForm.reason.trim()) {
      notify('Please provide a reason for Transfer Certificate.', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await issueStudentTransferCertificate(authUser, session.schoolId, tcModalStudent.id, {
        tcNumber: tcForm.tcNumber.trim() || undefined,
        issueDate: tcForm.issueDate,
        reason: tcForm.reason.trim(),
        conduct: tcForm.conduct,
        remarks: tcForm.remarks.trim(),
      });
      const issuedSummary = {
        studentName: tcModalStudent.payload?.name,
        admissionNo: tcModalStudent.payload?.admissionNo || '',
        guardianName: tcModalStudent.payload?.guardianName || '',
        lastClassName: tcModalStudent.payload?.className || '',
        academicSession: tcModalStudent.payload?.academicSession || '',
        tcNumber: res.tcNumber,
        issueDate: tcForm.issueDate,
        reason: tcForm.reason.trim(),
        conduct: tcForm.conduct,
        remarks: tcForm.remarks.trim(),
        pendingDues: res.pendingDues,
        vacatedHostelCount: res.vacatedHostelCount,
        cancelledTransportCount: res.cancelledTransportCount,
        issuedBy: session.name,
      };
      setTcModalStudent(null);
      setProfileStudent(null);
      await load();
      setPreviewTc(issuedSummary);
      notify(
        `TC ${res.tcNumber} issued! Removed from class roster${
          res.vacatedHostelCount ? `, vacated ${res.vacatedHostelCount} hostel bed` : ''
        }${res.cancelledTransportCount ? `, cancelled ${res.cancelledTransportCount} bus pass` : ''}.`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to issue Transfer Certificate.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {restrictedClassIds !== undefined && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            visibleClasses.length > 0
              ? 'border-cyan-500/35 bg-cyan-950/35 text-cyan-100'
              : 'border-amber-500/40 bg-amber-950/35 text-amber-100'
          }`}
        >
          <span>
            {visibleClasses.length > 0 ? (
              <>
                <b>My Assigned Classes:</b> Showing <b>{visible.length}</b> student(s) in{' '}
                {visibleClasses
                  .map((c) => `${c.payload?.name}${c.payload?.section ? ` (${c.payload.section})` : ''}`)
                  .join(', ')}.
              </>
            ) : (
              <>
                <b>No Class Assigned Yet:</b> Once School Admin or HR Manager assigns classes when creating or editing your Teacher account, your class students will appear here.
              </>
            )}
          </span>
        </div>
      )}
      <div className="erp-glass rounded-2xl p-4 sm:p-5">
        <DataTable
          data={visible}
          rowKey={(r) => r.id}
          onRowClick={(r) => setProfileStudent(r)}
          searchPlaceholder="Search student name, admission no, guardian…"
          searchText={(r) =>
            `${r.payload?.name} ${r.payload?.admissionNo} ${r.payload?.rollNo} ${r.payload?.className} ${r.payload?.guardianName} ${r.payload?.guardianPhone}`
          }
          filters={
            <>
              <FilterSelect
                label="Filter by class"
                value={classFilter}
                onChange={setClassFilter}
                options={[
                  { value: '', label: 'All Classes' },
                  ...visibleClasses.map((c) => ({
                    value: c.id,
                    label: `${c.payload?.name || ''} ${c.payload?.section || ''}`.trim(),
                  })),
                ]}
              />
              <FilterSelect
                label="Filter by student status"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as any)}
                options={[
                  { value: 'ACTIVE', label: 'Active Students' },
                  { value: 'ALL', label: 'All Statuses' },
                  { value: 'TRANSFERRED', label: 'Transferred (TC Issued)' },
                  { value: 'ALUMNI', label: 'Graduated (Alumni)' },
                  { value: 'ARCHIVED', label: 'Archived' },
                ]}
              />
              <FilterSelect
                label="Filter by gender"
                value={genderFilter}
                onChange={setGenderFilter}
                options={[
                  { value: '', label: 'All Genders' },
                  { value: 'Male', label: 'Male' },
                  { value: 'Female', label: 'Female' },
                  { value: 'Other', label: 'Other' },
                ]}
              />
              {(hostelEnabled || transportEnabled) && (
                <FilterSelect
                  label="Filter by facility"
                  value={facilityFilter}
                  onChange={(v) => setFacilityFilter(v as any)}
                  options={[
                    { value: '', label: 'All Facilities' },
                    ...(hostelEnabled ? [{ value: 'HOSTEL', label: 'Hostel Residents' }] : []),
                    ...(transportEnabled ? [{ value: 'TRANSPORT', label: 'Bus Riders' }] : []),
                  ]}
                />
              )}
              <ClearFiltersButton
                activeCount={activeStudentFilters}
                onClick={() => {
                  setClassFilter('');
                  setStatusFilter('ACTIVE');
                  setGenderFilter('');
                  setFacilityFilter('');
                }}
              />
            </>
          }
          actions={
            <>
              <button
                type="button"
                onClick={() => (onOpenTcPage ? onOpenTcPage() : setTcRegistryOpen(true))}
                className="erp-btn-secondary text-xs"
              >
                <FileCheck2 className="w-3.5 h-3.5 text-amber-500" /> TC Registry &amp; Issue ({tcRecords.length})
              </button>
              {canEditStudent && onOpenPromotion && (
                <button
                  type="button"
                  onClick={() => onOpenPromotion()}
                  className="erp-btn-secondary text-xs font-semibold"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5 text-emerald-500" /> Session Promotion
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  downloadXlsx(
                    'students-export',
                    'Students',
                    ['Admission No', 'Roll No', 'Name', 'Class', 'Guardian', 'Phone', 'Email', 'Status'],
                    visible.map((s) => [
                      s.payload?.admissionNo,
                      s.payload?.rollNo,
                      s.payload?.name,
                      s.payload?.className,
                      s.payload?.guardianName,
                      s.payload?.guardianPhone,
                      s.payload?.guardianEmail,
                      s.status,
                    ]),
                  )
                }
                className="erp-btn-secondary text-xs"
              >
                <Download className="w-3.5 h-3.5" /> Export XLSX
              </button>
              {canCreateStudent && (
                <button type="button" onClick={openCreate} className="erp-btn-primary text-xs">
                  <Plus className="w-4 h-4" /> Add Student
                </button>
              )}
            </>
          }
          columns={[
            {
              key: 'name',
              header: 'Student',
              sortValue: (r) => r.payload?.name || '',
              render: (r) => {
                const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
                const photo = atts.find((a) => a.category === 'Passport Photo' || a.mimeType?.startsWith('image/'));
                return (
                  <div className="flex items-center gap-2.5">
                    {photo ? (
                      <img src={photo.dataUrl} alt={r.payload?.name} className="w-9 h-9 rounded-full object-cover border border-cyan-400/40 shrink-0" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-[#102652] border border-[#284e84] flex items-center justify-center text-[10px] font-bold text-cyan-300 shrink-0">
                        {String(r.payload?.name || 'S').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <b className="text-white">{r.payload?.name}</b>
                        {r.payload?.rollNo && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/35 text-[10px] font-semibold text-cyan-200 tabular-nums">
                            Roll #{r.payload.rollNo}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-300 truncate">
                        Father / Guardian: {r.payload?.guardianName || '—'}
                        {r.payload?.guardianPhone ? ` · ${r.payload.guardianPhone}` : ''}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {r.payload?.gender || '—'} · DOB: {formatDateIN(r.payload?.dob)}
                        {atts.length > 0 && (
                          <button
                            type="button"
                            data-no-row-click="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              setGalleryTarget({ title: `${r.payload?.name} — Documents`, items: atts });
                            }}
                            className="ml-2 text-cyan-300 underline font-medium"
                          >
                            {atts.length} doc(s)
                          </button>
                        )}
                      </p>
                    </div>
                  </div>
                );
              },
            },
            {
              key: 'class',
              header: 'Class',
              sortValue: (r) => r.payload?.className || '',
              render: (r) => (
                <div className="space-y-1">
                  <div className="font-semibold text-white">{r.payload?.className || 'Unassigned'}</div>
                  <div className="flex flex-wrap gap-1">
                    {r.payload?.streamLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-400/40 text-[10px] font-semibold text-indigo-200">
                        {r.payload.streamLabel}
                      </span>
                    )}
                    {hostelEnabled && r.payload?.hostelRequired && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/20 border border-violet-400/40 text-[10px] font-semibold text-violet-200">
                        <BedDouble className="w-2.5 h-2.5" /> Hostel
                      </span>
                    )}
                    {transportEnabled && r.payload?.transportRequired && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/40 text-[10px] font-semibold text-sky-200">
                        <Bus className="w-2.5 h-2.5" /> Bus
                      </span>
                    )}
                  </div>
                </div>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              render: (r) => <StatusBadge status={r.status || 'ACTIVE'} />,
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (r) => {
                const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
                return (
                  <div className="flex justify-end md:justify-start">
                    <KebabActionMenu
                      label={`Actions for ${r.payload?.name || 'student'}`}
                      items={[
                        { label: 'View Details', onClick: () => setProfileStudent(r) },
                        ...(canEditStudent && r.status !== 'TRANSFERRED'
                          ? [{ label: 'Edit Student', onClick: () => openEdit(r) }]
                          : []),
                        ...(atts.length > 0
                          ? [
                              {
                                label: `Uploaded Documents (${atts.length})`,
                                onClick: () => setGalleryTarget({ title: `${r.payload?.name} — Documents`, items: atts }),
                              },
                            ]
                          : []),
                        ...(canEditStudent && onOpenPromotion && r.status !== 'TRANSFERRED' && r.status !== 'ALUMNI'
                          ? [{ label: 'Promote Session', onClick: () => onOpenPromotion() }]
                          : []),
                        ...(canEditStudent && r.status !== 'TRANSFERRED'
                          ? [
                              {
                                label: 'Issue TC',
                                onClick: () => (onOpenTcPage ? onOpenTcPage(r) : openTcModal(r)),
                              },
                            ]
                          : []),
                        ...(canDeleteStudent || canEditStudent
                          ? [
                              {
                                label: 'Archive Student',
                                onClick: () => setConfirmAction({ student: r, type: 'archive' }),
                              },
                              {
                                label: 'Delete Permanently',
                                danger: true,
                                onClick: () => setConfirmAction({ student: r, type: 'delete' }),
                              },
                            ]
                          : []),
                      ]}
                    />
                  </div>
                );
              },
            },
          ]}
        />
      </div>

      {/* Complete Student Onboarding Wizard Modal */}
      <StudentOnboardingModal
        open={formOpen}
        editing={editing}
        classes={classes}
        feeStructures={feeStructures}
        hostelRooms={hostelRooms}
        hostelAllocations={hostelAllocations}
        transportRoutes={transportRoutes}
        buses={buses}
        transportAssignments={transportAssignments}
        customFields={customFields}
        restrictedClassIds={restrictedClassIds}
        busy={busy}
        onClose={() => setFormOpen(false)}
        onSubmit={saveStudentOnboarding}
      />

      {/* Student Profile Drawer / Modal */}
      <Modal
        open={Boolean(profileStudent)}
        title={profileStudent?.payload?.name || 'Student Profile'}
        subtitle={`${profileStudent?.payload?.admissionNo || ''} · ${profileStudent?.payload?.className || 'Unassigned'}`}
        onClose={() => setProfileStudent(null)}
        maxWidth="max-w-4xl"
      >
        {profileStudent && (() => {
          const stAtt = attendance.filter((a) => a.payload?.studentId === profileStudent.id);
          const stFees = fees.filter((f) => f.payload?.studentId === profileStudent.id);
          const p = profileStudent.payload || {};
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="erp-glass rounded-xl p-3">
                  <span className="text-slate-400">Attendance Records</span>
                  <p className="text-lg font-bold text-white mt-1 tabular-nums">
                    {stAtt.filter((a) => a.payload?.status === 'present').length} / {stAtt.length} Present
                  </p>
                </div>
                <div className="erp-glass rounded-xl p-3">
                  <span className="text-slate-400">Fee Demands</span>
                  <p className="text-lg font-bold text-emerald-300 mt-1 tabular-nums">
                    Paid {formatMoney(stFees.reduce((s, f) => s + Number(f.payload?.paidAmount || 0), 0))}
                  </p>
                </div>
              </div>

              {(p.streamLabel || (Array.isArray(p.subjects) && p.subjects.length > 0)) && (
                <div className="rounded-xl border border-indigo-400/30 bg-[#081530] p-4 text-xs space-y-2">
                  <p className="font-semibold text-indigo-200">
                    Stream: {p.streamLabel || 'Senior Secondary'}
                  </p>
                  {Array.isArray(p.subjects) && p.subjects.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {p.subjects.map((sub: string) => (
                        <span key={sub} className="px-2 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-400/30 text-slate-200">
                          {sub}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {((hostelEnabled && p.hostelRequired) || (transportEnabled && p.transportRequired) || p.totalOnboardingFee > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {(hostelEnabled || transportEnabled) && (
                    <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-3.5 space-y-1">
                      <p className="font-semibold text-cyan-300">Campus Facilities</p>
                      {hostelEnabled && (
                        <p>
                          <b className="text-slate-400">Hostel:</b>{' '}
                          {p.hostelRequired
                            ? `${p.hostelRoomLabel || 'Allocated'} (${formatMoney(p.hostelFee || 0)}/mo${p.messIncluded ? ' · Mess incl.' : ''})`
                            : 'Not opted'}
                        </p>
                      )}
                      {transportEnabled && (
                        <p>
                          <b className="text-slate-400">Transport:</b>{' '}
                          {p.transportRequired
                            ? `${p.transportRouteLabel || 'Assigned'}${p.pickupStop ? ` · ${p.pickupStop}` : ''} (${formatMoney(p.transportFee || 0)}/mo)`
                            : 'Not opted'}
                        </p>
                      )}
                    </div>
                  )}
                  {p.totalOnboardingFee > 0 && (
                    <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-3.5 space-y-1 tabular-nums">
                      <p className="font-semibold text-emerald-300">Onboarding Fee Profile</p>
                      <p><b className="text-slate-400">Admission:</b> {formatMoney(p.admissionFee || 0)} · <b className="text-slate-400">Tuition:</b> {formatMoney(p.tuitionFee || 0)}</p>
                      <p><b className="text-slate-400">Lab/Activity:</b> {formatMoney(p.examLabFee || 0)} · <b className="text-slate-400">Net Total:</b> {formatMoney(p.totalOnboardingFee || 0)}</p>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-4 text-xs grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <p><b className="text-slate-400">Admission ID:</b> <span className="font-mono">{profileStudent.payload?.admissionNo || 'Auto-assigned'}</span></p>
                <p><b className="text-slate-400">Roll No:</b> {profileStudent.payload?.rollNo || '—'}</p>
                <p><b className="text-slate-400">Date of Birth:</b> {formatDateIN(profileStudent.payload?.dob)}</p>
                <p><b className="text-slate-400">Gender / Blood:</b> {profileStudent.payload?.gender || '—'}{profileStudent.payload?.bloodGroup ? ` · ${profileStudent.payload.bloodGroup}` : ''}</p>
                <p><b className="text-slate-400">Father / Guardian:</b> {profileStudent.payload?.guardianName || '—'} ({profileStudent.payload?.guardianPhone || '—'})</p>
                <p><b className="text-slate-400">Mother Name:</b> {profileStudent.payload?.motherName || '—'}</p>
                <p><b className="text-slate-400">Guardian Email:</b> {profileStudent.payload?.guardianEmail || '—'}</p>
                <p><b className="text-slate-400">Address:</b> {profileStudent.payload?.address || '—'}</p>
              </div>

              {Array.isArray(p.sessionHistory) && p.sessionHistory.length > 0 && (
                <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-4 text-xs space-y-2">
                  <p className="font-semibold text-cyan-300">Session &amp; Promotion History</p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {p.sessionHistory.map((h: any, idx: number) => (
                      <div key={idx} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1c396b] bg-[#061128] px-3 py-1.5">
                        <div>
                          <b className="text-white">{h.fromSession} → {h.toSession}</b>
                          <span className="ml-2 text-slate-300">({h.fromClassName} → {h.toClassName})</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {Number(h.assignedFeeTotal || 0) > 0 && (
                            <span className="text-emerald-300 tabular-nums">Fee {formatMoney(h.assignedFeeTotal)}</span>
                          )}
                          <StatusBadge status={h.outcome || 'PASS'} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {profileStudent.status === 'TRANSFERRED' && p.tcIssued && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 p-3.5 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-amber-200">Transfer Certificate Issued · {p.tcNumber}</p>
                    <p className="text-slate-300">Date: {formatDateIN(p.tcIssueDate)} · Reason: {p.tcReason}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewTc({
                        studentName: p.name,
                        admissionNo: p.admissionNo || '',
                        guardianName: p.guardianName || '',
                        lastClassName: p.previousClassName || p.className || '',
                        academicSession: p.academicSession || '',
                        tcNumber: p.tcNumber,
                        issueDate: p.tcIssueDate,
                        reason: p.tcReason,
                        conduct: p.tcConduct || 'Good',
                        remarks: p.tcRemarks || '',
                        pendingDues: p.tcPendingDuesAtIssue || 0,
                      })
                    }
                    className="erp-btn-secondary text-xs"
                  >
                    <Printer className="w-3.5 h-3.5" /> View / Print TC
                  </button>
                </div>
              )}

              <div className="flex flex-wrap justify-between items-center gap-2">
                <div className="flex flex-wrap gap-2">
                  {Array.isArray(profileStudent.payload?.attachments) && profileStudent.payload.attachments.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setGalleryTarget({ title: `${profileStudent.payload?.name} — Uploaded Files`, items: profileStudent.payload.attachments })}
                      className="erp-btn-secondary text-xs"
                    >
                      <FileText className="w-3.5 h-3.5" /> View Photos &amp; Docs ({profileStudent.payload.attachments.length})
                    </button>
                  )}
                  {canEditStudent && profileStudent.status !== 'TRANSFERRED' && (
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenTcPage) {
                          const target = profileStudent;
                          setProfileStudent(null);
                          onOpenTcPage(target);
                        } else {
                          openTcModal(profileStudent);
                        }
                      }}
                      className="erp-btn-secondary text-xs font-semibold"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-amber-500" /> Issue TC
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmAction({ student: profileStudent, type: 'delete' })}
                  className="px-3 py-2 rounded-xl border border-rose-500/40 text-rose-300 text-xs hover:bg-rose-500/20"
                >
                  Delete Permanently
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      <AttachmentGalleryModal
        open={Boolean(galleryTarget)}
        title={galleryTarget?.title || 'Documents'}
        attachments={galleryTarget?.items || []}
        onClose={() => setGalleryTarget(null)}
      />

      {/* Issue Real-World Transfer Certificate (TC) Modal */}
      <Modal
        open={Boolean(tcModalStudent)}
        title={`Issue Transfer Certificate — ${tcModalStudent?.payload?.name || ''}`}
        subtitle={`${tcModalStudent?.payload?.admissionNo || ''} · ${tcModalStudent?.payload?.className || 'Unassigned'}`}
        onClose={() => setTcModalStudent(null)}
        maxWidth="max-w-lg"
      >
        {tcModalStudent && (() => {
          const pendingDues = fees
            .filter((f) => f.payload?.studentId === tcModalStudent.id && f.status !== 'PAID')
            .reduce((sum, f) => sum + Math.max(0, Number(f.payload?.amount || 0) - Number(f.payload?.paidAmount || 0)), 0);
          return (
            <form onSubmit={submitIssueTc} className="space-y-3.5">
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 p-3 text-xs text-amber-100 space-y-1">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" /> Automatic Offboarding Actions
                </p>
                <p className="text-slate-200">
                  Issuing TC removes the student from class roster, vacates active hostel bed allocation, and cancels transport route assignment automatically.
                </p>
                {pendingDues > 0 && (
                  <p className="text-rose-300 font-semibold pt-1">
                    Pending Fee Dues Detected: {formatMoney(pendingDues)} (recorded on TC)
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-xs text-slate-300 space-y-1">
                  <span>TC Number (Auto if blank)</span>
                  <input
                    className="erp-input"
                    placeholder="e.g. TC-2026-0142"
                    value={tcForm.tcNumber}
                    onChange={(e) => setTcForm({ ...tcForm, tcNumber: e.target.value })}
                  />
                </label>
                <label className="text-xs text-slate-300 space-y-1">
                  <span>Issue Date *</span>
                  <IndianDateInput
                    required
                    value={tcForm.issueDate}
                    onChange={(val) => setTcForm({ ...tcForm, issueDate: val })}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="text-xs text-slate-300 space-y-1">
                  <span>Transfer Reason Preset</span>
                  <SearchableSelect
                    value={tcForm.reason}
                    placeholder="Choose or type below…"
                    options={[
                      { value: 'Family Relocation / Parent Transfer', label: 'Family Relocation / Parent Transfer' },
                      { value: 'Higher Studies / School Change', label: 'Higher Studies / School Change' },
                      { value: 'Course Completion (Class 10/12)', label: 'Course Completion (Class 10/12)' },
                      { value: 'Personal / Health Reasons', label: 'Personal / Health Reasons' },
                    ]}
                    onChange={(val) => setTcForm({ ...tcForm, reason: val })}
                  />
                </div>
                <div className="text-xs text-slate-300 space-y-1">
                  <span>Conduct &amp; Character</span>
                  <SearchableSelect
                    value={tcForm.conduct}
                    options={[
                      { value: 'Excellent', label: 'Excellent' },
                      { value: 'Very Good', label: 'Very Good' },
                      { value: 'Good', label: 'Good' },
                      { value: 'Satisfactory', label: 'Satisfactory' },
                    ]}
                    onChange={(val) => setTcForm({ ...tcForm, conduct: val })}
                  />
                </div>
              </div>

              <label className="block text-xs text-slate-300 space-y-1">
                <span>Reason Details *</span>
                <input
                  required
                  className="erp-input"
                  value={tcForm.reason}
                  onChange={(e) => setTcForm({ ...tcForm, reason: e.target.value })}
                  placeholder="Enter exact reason printed on TC"
                />
              </label>

              <label className="block text-xs text-slate-300 space-y-1">
                <span>Remarks / Dues Clearance Note</span>
                <textarea
                  rows={2}
                  className="erp-input"
                  value={tcForm.remarks}
                  onChange={(e) => setTcForm({ ...tcForm, remarks: e.target.value })}
                  placeholder="Optional remarks…"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setTcModalStudent(null)} className="erp-btn-secondary">
                  Cancel
                </button>
                <button type="submit" disabled={busy} className="erp-btn-primary !bg-amber-600 hover:!bg-amber-500">
                  <FileCheck2 className="w-4 h-4" />
                  {busy ? 'Issuing TC…' : 'Issue TC & Clear Campus'}
                </button>
              </div>
            </form>
          );
        })()}
      </Modal>

      {/* Issued TC Registry Modal */}
      <Modal
        open={tcRegistryOpen}
        title={`Issued Transfer Certificates (${tcRecords.length})`}
        subtitle="Click any issued TC row to preview & print"
        onClose={() => setTcRegistryOpen(false)}
        maxWidth="max-w-4xl"
      >
        <DataTable
          data={tcRecords}
          rowKey={(r) => r.id}
          onRowClick={(r) => setPreviewTc(r.payload || r)}
          searchPlaceholder="Search TC number, student, admission no…"
          columns={[
            { key: 'tcNo', header: 'TC #', render: (r) => <b className="font-mono text-amber-300">{r.payload?.tcNumber}</b> },
            {
              key: 'stu',
              header: 'Student',
              render: (r) => (
                <div>
                  <b>{r.payload?.studentName}</b>
                  <p className="text-[11px] text-slate-400">{r.payload?.admissionNo} · Last Class: {r.payload?.lastClassName || '—'}</p>
                </div>
              ),
            },
            { key: 'date', header: 'Issue Date', render: (r) => formatDateIN(r.payload?.issueDate || tsToIso(r.createdAt).slice(0, 10)) },
            { key: 'reason', header: 'Reason', render: (r) => r.payload?.reason || '—' },
            {
              key: 'dues',
              header: 'Dues At Issue',
              render: (r) =>
                Number(r.payload?.pendingDues || 0) > 0 ? (
                  <span className="text-rose-300 tabular-nums">{formatMoney(r.payload?.pendingDues)}</span>
                ) : (
                  <span className="text-emerald-300">Cleared</span>
                ),
            },
            {
              key: 'print',
              header: 'Actions',
              render: (r) => (
                <KebabActionMenu
                  label={`Actions for ${r.payload?.tcNumber || 'TC'}`}
                  items={[
                    { label: 'Preview & Print TC', onClick: () => setPreviewTc(r.payload || r) },
                  ]}
                />
              ),
            },
          ]}
        />
      </Modal>

      {/* Printable Transfer Certificate Preview Modal */}
      <Modal
        open={Boolean(previewTc)}
        title={`Transfer Certificate · ${previewTc?.tcNumber || ''}`}
        onClose={() => setPreviewTc(null)}
        maxWidth="max-w-2xl"
      >
        {previewTc && (
          <div className="space-y-4">
            <div className="rounded-2xl border-2 border-cyan-400/50 bg-white text-slate-900 p-6 space-y-4">
              <div className="border-b-2 border-slate-200 pb-3 text-center">
                <h2 className="text-xl font-extrabold uppercase tracking-wide text-slate-900">
                  {session.schoolName || 'School Institution'}
                </h2>
                <p className="text-xs font-semibold uppercase tracking-widest text-slate-600 mt-0.5">
                  School Transfer Certificate (TC)
                </p>
              </div>
              <div className="flex flex-wrap justify-between text-xs font-semibold text-slate-700">
                <span>TC No: <b className="font-mono text-slate-900">{previewTc.tcNumber}</b></span>
                <span>Issue Date: <b>{formatDateIN(previewTc.issueDate)}</b></span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs border border-slate-200 rounded-xl p-4 bg-slate-50">
                <p><span className="text-slate-500">Student Name:</span> <b className="text-slate-900">{previewTc.studentName}</b></p>
                <p><span className="text-slate-500">Admission No:</span> <b>{previewTc.admissionNo || '—'}</b></p>
                <p><span className="text-slate-500">Father / Guardian:</span> <b>{previewTc.guardianName || '—'}</b></p>
                <p><span className="text-slate-500">Last Class Studied:</span> <b>{previewTc.lastClassName || '—'}</b></p>
                <p><span className="text-slate-500">Academic Session:</span> <b>{previewTc.academicSession || '—'}</b></p>
                <p><span className="text-slate-500">General Conduct:</span> <b>{previewTc.conduct || 'Good'}</b></p>
                <p className="sm:col-span-2"><span className="text-slate-500">Reason for Leaving:</span> <b>{previewTc.reason}</b></p>
                <p className="sm:col-span-2">
                  <span className="text-slate-500">Fee &amp; Campus Clearance:</span>{' '}
                  <b>
                    {Number(previewTc.pendingDues || 0) > 0
                      ? `Pending Dues: ${formatMoney(previewTc.pendingDues)}`
                      : 'All school, hostel & transport dues cleared'}
                  </b>
                </p>
                {previewTc.remarks && (
                  <p className="sm:col-span-2"><span className="text-slate-500">Remarks:</span> {previewTc.remarks}</p>
                )}
              </div>
              <div className="flex justify-between items-end pt-8 text-xs text-slate-600">
                <span>Issued By: {previewTc.issuedBy || session.name}</span>
                <span className="border-t border-slate-400 pt-1 px-4 font-semibold text-slate-800">Principal / Authorized Signatory</span>
              </div>
            </div>
            <div className="flex justify-end gap-2 print:hidden">
              <button type="button" onClick={() => setPreviewTc(null)} className="erp-btn-secondary">
                Close
              </button>
              <button type="button" onClick={() => window.print()} className="erp-btn-primary">
                <Printer className="w-4 h-4" /> Print Certificate
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.type === 'delete' ? 'Permanently Delete Student?' : 'Archive Student Record?'}
        message={
          confirmAction?.type === 'delete'
            ? `This removes ${confirmAction.student.payload?.name} permanently. Use Archive if you want to retain historical records.`
            : `Archive ${confirmAction?.student.payload?.name}? Archived students are hidden from active class rosters but retain history.`
        }
        confirmLabel={confirmAction?.type === 'delete' ? 'Delete Forever' : 'Archive Student'}
        danger
        busy={busy}
        onConfirm={executeArchiveOrDelete}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}

export function AdmissionsView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [admissions, setAdmissions] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [customFields, setCustomFields] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [feeStructures, setFeeStructures] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [hostelRooms, setHostelRooms] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [hostelAllocations, setHostelAllocations] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [transportRoutes, setTransportRoutes] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [buses, setBuses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [transportAssignments, setTransportAssignments] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingAdmission, setEditingAdmission] = useState<SchoolEntityDoc<any> | null>(null);
  const [viewAdmission, setViewAdmission] = useState<SchoolEntityDoc<any> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [admStatusFilter, setAdmStatusFilter] = useState('');
  const [admClassFilter, setAdmClassFilter] = useState('');
  const [admFacilityFilter, setAdmFacilityFilter] = useState<'' | 'HOSTEL' | 'TRANSPORT'>('');
  const [galleryTarget, setGalleryTarget] = useState<{ title: string; items: AttachmentItem[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const { isModuleEnabled, isSubcollectionEnabled, enabledModules } = useSchoolModules();
  const hostelEnabled = isModuleEnabled('hostel');
  const transportEnabled = isModuleEnabled('transport');

  const admClassOptions = useMemo(() => {
    const names = Array.from(
      new Set(admissions.map((a) => String(a.payload?.baseClassName || a.payload?.className || '').trim()).filter(Boolean)),
    ).sort((a, b) => getClassSortOrder(a) - getClassSortOrder(b));
    return names;
  }, [admissions]);

  const filteredAdmissions = useMemo(
    () =>
      admissions.filter((a) => {
        if (admStatusFilter && (a.status || 'APPLIED') !== admStatusFilter) return false;
        if (admClassFilter) {
          const cName = String(a.payload?.baseClassName || a.payload?.className || '').trim();
          if (cName !== admClassFilter) return false;
        }
        if (admFacilityFilter === 'HOSTEL' && !a.payload?.hostelRequired) return false;
        if (admFacilityFilter === 'TRANSPORT' && !a.payload?.transportRequired) return false;
        return true;
      }),
    [admissions, admStatusFilter, admClassFilter, admFacilityFilter],
  );
  const activeAdmFilters = (admStatusFilter ? 1 : 0) + (admClassFilter ? 1 : 0) + (admFacilityFilter ? 1 : 0);

  async function load() {
    try {
      const [adm, cls, cf, fs, hRm, hAl, tRt, tBus, tAsg] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'admissions', authUser),
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('custom_fields') ? listSchoolSubcollection(session.schoolId, 'custom_fields', authUser).catch(() => []) : Promise.resolve([]),
        isModuleEnabled('fees') ? listSchoolSubcollection(session.schoolId, 'fee_structures', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_rooms', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_allocations', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'transport_routes', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'buses', authUser).catch(() => []) : Promise.resolve([]),
        transportEnabled ? listSchoolSubcollection(session.schoolId, 'transport_assignments', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setAdmissions(adm);
      setClasses(cls);
      setCustomFields(cf);
      setFeeStructures(fs);
      setHostelRooms(hRm);
      setHostelAllocations(hAl);
      setTransportRoutes(tRt);
      setBuses(tBus);
      setTransportAssignments(tAsg);
    } catch (err: any) {
      notify(err?.message || 'Unable to load admissions.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  async function saveAdmissionOnboarding(data: StudentOnboardingSubmitData) {
    if (!data.name.trim()) return;
    setBusy(true);
    try {
      const opt = data.selectedClassOption;
      const baseName = opt?.gradeName || data.classSelection.replace('catalog:', '') || '';
      const gradeKey = opt?.gradeKey || normalizeGradeKey(baseName);
      const effectiveSection = (data.section || opt?.section || 'A').trim();
      const className = baseName ? `${baseName} ${effectiveSection}`.trim() : '';
      const resolvedClassId = opt?.existingClassId || data.classSelection || '';
      const sOpt = opt?.requiresStream ? getStreamOption(data.streamKey) : undefined;
      const hostelRoom = data.hostelRequired ? hostelRooms.find((r) => r.id === data.hostelRoomId) : null;
      const bus = data.transportRequired ? buses.find((b) => b.id === data.transportBusId) : null;
      const route = data.transportRequired
        ? transportRoutes.find((r) => r.id === (data.transportRouteId || bus?.payload?.routeId))
        : null;

      const totalGross =
        data.admissionFee +
        data.tuitionFee +
        data.examLabFee +
        (data.hostelRequired ? data.hostelFee : 0) +
        (data.transportRequired ? data.transportFee : 0);
      const netPayable = Math.max(0, totalGross - data.concession);

      const payload = {
        applicantName: data.name.trim(),
        name: data.name.trim(),
        admissionNo: data.admissionNo.trim(),
        rollNo: data.rollNo.trim(),
        admissionType: data.admissionType,
        academicSession: data.academicSession,
        previousSchool: data.previousSchool.trim(),
        classId: resolvedClassId,
        gradeKey,
        baseClassName: baseName,
        section: effectiveSection,
        className,
        streamKey: data.streamKey,
        streamLabel: sOpt?.label || data.streamLabel,
        subjects: data.subjects.length > 0 ? data.subjects : sOpt?.defaultSubjects || [],
        gender: data.gender,
        dob: data.dob,
        bloodGroup: data.bloodGroup,
        phone: data.phone.trim(),
        address: data.address.trim(),
        guardianName: data.guardianName.trim(),
        motherName: data.motherName.trim(),
        guardianPhone: data.guardianPhone.trim(),
        emergencyPhone: data.emergencyPhone.trim(),
        guardianEmail: data.guardianEmail.trim().toLowerCase(),
        hostelRequired: hostelEnabled && data.hostelRequired,
        hostelRoomId: hostelRoom?.id || data.hostelRoomId || '',
        hostelRoomLabel: hostelRoom ? `${hostelRoom.payload?.buildingName || 'Block'} · Room ${hostelRoom.payload?.roomNo}` : '',
        messIncluded: data.hostelRequired ? data.messIncluded : false,
        hostelFee: data.hostelRequired ? data.hostelFee : 0,
        transportRequired: transportEnabled && data.transportRequired,
        transportBusId: bus?.id || data.transportBusId || '',
        transportRouteId: route?.id || data.transportRouteId || '',
        transportRouteLabel: route?.payload?.name || bus?.payload?.routeName || '',
        pickupStop: data.transportRequired ? data.pickupStop : '',
        transportFee: data.transportRequired ? data.transportFee : 0,
        admissionFee: data.admissionFee,
        tuitionFee: data.tuitionFee,
        examLabFee: data.examLabFee,
        concession: data.concession,
        billingFrequency: data.billingFrequency,
        totalOnboardingFee: netPayable,
        attachments: data.attachments,
        custom: data.custom,
      };

      if (editingAdmission) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'admissions',
          docId: editingAdmission.id,
          fullPayload: payload,
          authUser,
          auditAction: 'ADMISSION_UPDATED',
          actorName: session.name,
        });
        notify('Admission application updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'admissions',
          recordType: 'admission',
          status: 'APPLIED',
          payload,
          authUser,
          auditAction: 'ADMISSION_APPLIED',
          actorName: session.name,
        });
        notify('Admission application submitted.');
      }

      setFormOpen(false);
      setEditingAdmission(null);
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to submit application.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function updateStage(adm: SchoolEntityDoc<any>, nextStatus: string) {
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'admissions',
        docId: adm.id,
        status: nextStatus,
        authUser,
        auditAction: `ADMISSION_${nextStatus}`,
        actorName: session.name,
      });
      if (nextStatus === 'ENROLLED') {
        const p = adm.payload || {};
        let resolvedClassId = String(p.classId || '');
        if (resolvedClassId.startsWith('catalog:') || !resolvedClassId) {
          const baseName = p.baseClassName || p.className || '';
          const gKey = p.gradeKey || normalizeGradeKey(baseName);
          const matchCls = classes.find((c) => normalizeGradeKey(c.payload?.name || '') === gKey);
          if (matchCls) {
            resolvedClassId = matchCls.id;
          } else if (baseName) {
            const spec = getStandardClassSpec(baseName);
            const createdCls = await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'classes',
              recordType: 'class',
              payload: {
                name: spec?.name || baseName,
                section: p.section || 'A',
                roomNo: spec?.defaultRoom || '',
                capacity: 40,
              },
              authUser,
            });
            resolvedClassId = createdCls.id;
          }
        }
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'students',
          recordType: 'student',
          userEmail: p.guardianEmail || null,
          payload: {
            name: p.applicantName || p.name,
            admissionNo: p.admissionNo || `ADM-${Date.now().toString().slice(-5)}`,
            rollNo: p.rollNo || '',
            admissionType: p.admissionType || 'NEW_ADMISSION',
            academicSession: p.academicSession || '2026-27',
            previousSchool: p.previousSchool || '',
            classId: resolvedClassId,
            gradeKey: p.gradeKey || '',
            section: p.section || 'A',
            className: p.className || '',
            streamKey: p.streamKey || '',
            streamLabel: p.streamLabel || '',
            subjects: Array.isArray(p.subjects) ? p.subjects : [],
            hostelRequired: Boolean(p.hostelRequired),
            hostelRoomId: p.hostelRoomId || '',
            hostelRoomLabel: p.hostelRoomLabel || '',
            messIncluded: Boolean(p.messIncluded),
            hostelFee: Number(p.hostelFee || 0),
            transportRequired: Boolean(p.transportRequired),
            transportBusId: p.transportBusId || '',
            transportRouteId: p.transportRouteId || '',
            transportRouteLabel: p.transportRouteLabel || '',
            pickupStop: p.pickupStop || '',
            transportFee: Number(p.transportFee || 0),
            admissionFee: Number(p.admissionFee || 0),
            tuitionFee: Number(p.tuitionFee || 0),
            examLabFee: Number(p.examLabFee || 0),
            concession: Number(p.concession || 0),
            billingFrequency: p.billingFrequency || 'QUARTERLY',
            totalOnboardingFee: Number(p.totalOnboardingFee || 0),
            gender: p.gender || 'Male',
            dob: p.dob || '',
            bloodGroup: p.bloodGroup || '',
            phone: p.phone || '',
            address: p.address || '',
            guardianName: p.guardianName || '',
            motherName: p.motherName || '',
            guardianPhone: p.guardianPhone || '',
            emergencyPhone: p.emergencyPhone || '',
            guardianEmail: p.guardianEmail || '',
            attachments: Array.isArray(p.attachments) ? p.attachments : [],
            custom: p.custom || {},
          },
          authUser,
          auditAction: 'STUDENT_ENROLLED_FROM_ADMISSION',
          actorName: session.name,
        });
      }
      setViewAdmission(null);
      await load();
      notify(nextStatus === 'ENROLLED' ? 'Applicant enrolled as active student in class roster!' : `Application moved to ${nextStatus}.`);
    } catch (err: any) {
      notify(err?.message || 'Stage update failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteAdmission() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'admissions',
        docId: deleteTarget.id,
        authUser,
        actorName: session.name,
      });
      setDeleteTarget(null);
      setViewAdmission(null);
      await load();
      notify('Admission application deleted.');
    } catch (err: any) {
      notify(err?.message || 'Unable to delete application.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="erp-glass rounded-2xl p-4 sm:p-5">
      <DataTable
        data={filteredAdmissions}
        rowKey={(r) => r.id}
        onRowClick={(r) => setViewAdmission(r)}
        searchPlaceholder="Search applicant or guardian…"
        filters={
          <>
            <FilterSelect
              label="Filter by admission stage"
              value={admStatusFilter}
              onChange={setAdmStatusFilter}
              options={[
                { value: '', label: 'All Stages' },
                { value: 'APPLIED', label: 'Applied' },
                { value: 'UNDER_REVIEW', label: 'Under Review' },
                { value: 'APPROVED', label: 'Approved' },
                { value: 'ENROLLED', label: 'Enrolled' },
                { value: 'REJECTED', label: 'Rejected' },
              ]}
            />
            {admClassOptions.length > 0 && (
              <FilterSelect
                label="Filter by applying class"
                value={admClassFilter}
                onChange={setAdmClassFilter}
                options={[
                  { value: '', label: 'All Classes' },
                  ...admClassOptions.map((c) => ({ value: c, label: c })),
                ]}
              />
            )}
            {(hostelEnabled || transportEnabled) && (
              <FilterSelect
                label="Filter by requested facility"
                value={admFacilityFilter}
                onChange={(v) => setAdmFacilityFilter(v as any)}
                options={[
                  { value: '', label: 'All Facilities' },
                  ...(hostelEnabled ? [{ value: 'HOSTEL', label: 'Needs Hostel' }] : []),
                  ...(transportEnabled ? [{ value: 'TRANSPORT', label: 'Needs Transport' }] : []),
                ]}
              />
            )}
            <ClearFiltersButton
              activeCount={activeAdmFilters}
              onClick={() => {
                setAdmStatusFilter('');
                setAdmClassFilter('');
                setAdmFacilityFilter('');
              }}
            />
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => {
              setEditingAdmission(null);
              setFormOpen(true);
            }}
            className="erp-btn-primary text-xs"
          >
            <UserPlus className="w-4 h-4" /> New Admission Application
          </button>
        }
        columns={[
          {
            key: 'name',
            header: 'Applicant',
            sortValue: (r) => r.payload?.applicantName || '',
            render: (r) => (
              <div>
                <b className="text-white">{r.payload?.applicantName}</b>
                <p className="text-[11px] text-slate-400">
                  {r.payload?.gender || '—'} · DOB: {formatDateIN(r.payload?.dob)}
                  {r.payload?.previousSchool ? ` · Prev: ${r.payload.previousSchool}` : ''}
                </p>
              </div>
            ),
          },
          {
            key: 'cls',
            header: 'Class & Stream',
            sortValue: (r) => r.payload?.className || '',
            render: (r) => (
              <div className="space-y-1">
                <span className="font-semibold text-white">{r.payload?.className || '—'}</span>
                <div className="flex flex-wrap gap-1">
                  {r.payload?.streamLabel && (
                    <span className="px-2 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-400/40 text-[10px] font-semibold text-indigo-200">
                      {r.payload.streamLabel}
                    </span>
                  )}
                  {hostelEnabled && r.payload?.hostelRequired && (
                    <span className="px-2 py-0.5 rounded-md bg-violet-500/20 border border-violet-400/40 text-[10px] font-semibold text-violet-200">
                      Hostel
                    </span>
                  )}
                  {transportEnabled && r.payload?.transportRequired && (
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/40 text-[10px] font-semibold text-sky-200">
                      Bus
                    </span>
                  )}
                </div>
              </div>
            ),
          },
          {
            key: 'guard',
            header: 'Guardian',
            render: (r) => (
              <div>
                <span>{r.payload?.guardianName || '—'}</span>
                <p className="text-[11px] text-slate-400">{r.payload?.guardianPhone || r.payload?.guardianEmail || '—'}</p>
              </div>
            ),
          },
          {
            key: 'docs',
            header: 'Docs',
            render: (r) => {
              const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
              return atts.length > 0 ? (
                <button
                  type="button"
                  data-no-row-click="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    setGalleryTarget({ title: `${r.payload?.applicantName} — Files`, items: atts });
                  }}
                  className="text-xs text-cyan-300 underline font-medium"
                >
                  {atts.length} file(s)
                </button>
              ) : (
                <span className="text-xs text-slate-500">—</span>
              );
            },
          },
          { key: 'status', header: 'Stage', render: (r) => <StatusBadge status={r.status || 'APPLIED'} /> },
          {
            key: 'actions',
            header: 'Actions',
            render: (r) => {
              const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
              return (
                <KebabActionMenu
                  label={`Actions for ${r.payload?.applicantName || 'applicant'}`}
                  items={[
                    { label: 'View Application', onClick: () => setViewAdmission(r) },
                    ...(r.status !== 'ENROLLED'
                      ? [
                          {
                            label: 'Edit Application',
                            onClick: () => {
                              setEditingAdmission(r);
                              setFormOpen(true);
                            },
                          },
                        ]
                      : []),
                    ...(r.status === 'APPLIED'
                      ? [{ label: 'Move to Under Review', onClick: () => updateStage(r, 'UNDER_REVIEW') }]
                      : []),
                    ...(r.status === 'APPLIED' || r.status === 'UNDER_REVIEW'
                      ? [
                          { label: 'Approve Application', onClick: () => updateStage(r, 'APPROVED') },
                          { label: 'Reject Application', danger: true, onClick: () => updateStage(r, 'REJECTED') },
                        ]
                      : []),
                    ...(r.status === 'APPROVED'
                      ? [{ label: 'Enroll as Student', onClick: () => updateStage(r, 'ENROLLED') }]
                      : []),
                    ...(atts.length > 0
                      ? [
                          {
                            label: `View Documents (${atts.length})`,
                            onClick: () => setGalleryTarget({ title: `${r.payload?.applicantName} — Files`, items: atts }),
                          },
                        ]
                      : []),
                    {
                      label: 'Delete Application',
                      danger: true,
                      onClick: () => setDeleteTarget(r),
                    },
                  ]}
                />
              );
            },
          },
        ]}
      />

      {/* Full Multi-Tab Admission Onboarding Modal */}
      <StudentOnboardingModal
        mode="admission"
        open={formOpen}
        editing={
          editingAdmission
            ? {
                ...editingAdmission,
                payload: {
                  ...editingAdmission.payload,
                  name: editingAdmission.payload?.applicantName || editingAdmission.payload?.name || '',
                },
              }
            : null
        }
        classes={classes}
        feeStructures={feeStructures}
        hostelRooms={hostelRooms}
        hostelAllocations={hostelAllocations}
        transportRoutes={transportRoutes}
        buses={buses}
        transportAssignments={transportAssignments}
        customFields={customFields}
        busy={busy}
        onClose={() => {
          setFormOpen(false);
          setEditingAdmission(null);
        }}
        onSubmit={saveAdmissionOnboarding}
      />

      {/* Full Admission Application Details Modal */}
      <Modal
        open={Boolean(viewAdmission)}
        title={viewAdmission?.payload?.applicantName || 'Admission Application'}
        subtitle={`${viewAdmission?.payload?.className || 'Class TBD'} · Stage: ${viewAdmission?.status || 'APPLIED'}`}
        onClose={() => setViewAdmission(null)}
        maxWidth="max-w-3xl"
      >
        {viewAdmission && (() => {
          const p = viewAdmission.payload || {};
          const atts: AttachmentItem[] = Array.isArray(p.attachments) ? p.attachments : [];
          return (
            <div className="space-y-4 text-xs">
              <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <p><b className="text-slate-400">Applicant Name:</b> <span className="text-white font-semibold">{p.applicantName}</span></p>
                <p><b className="text-slate-400">Target Class:</b> {p.className || '—'}</p>
                <p><b className="text-slate-400">Date of Birth:</b> {formatDateIN(p.dob)}</p>
                <p><b className="text-slate-400">Gender / Blood:</b> {p.gender || '—'}{p.bloodGroup ? ` · ${p.bloodGroup}` : ''}</p>
                <p><b className="text-slate-400">Father / Guardian:</b> {p.guardianName || '—'}</p>
                <p><b className="text-slate-400">Mother Name:</b> {p.motherName || '—'}</p>
                <p><b className="text-slate-400">Guardian Phone:</b> {p.guardianPhone || '—'}</p>
                <p><b className="text-slate-400">Guardian Email:</b> {p.guardianEmail || '—'}</p>
                <p><b className="text-slate-400">Previous School:</b> {p.previousSchool || '—'}</p>
                <p><b className="text-slate-400">Session:</b> {p.academicSession || '—'}</p>
                <p className="sm:col-span-2"><b className="text-slate-400">Address:</b> {p.address || '—'}</p>
              </div>

              {(p.hostelRequired || p.transportRequired || p.totalOnboardingFee > 0) && (
                <div className="rounded-xl border border-[#1f3e70] bg-[#081530] p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {hostelEnabled && (
                    <p><b className="text-slate-400">Hostel:</b> {p.hostelRequired ? `${p.hostelRoomLabel || 'Requested'} (${formatMoney(p.hostelFee || 0)}/mo)` : 'Not opted'}</p>
                  )}
                  {transportEnabled && (
                    <p><b className="text-slate-400">Transport:</b> {p.transportRequired ? `${p.transportRouteLabel || 'Requested'} (${formatMoney(p.transportFee || 0)}/mo)` : 'Not opted'}</p>
                  )}
                  {p.totalOnboardingFee > 0 && (
                    <p className="sm:col-span-2 font-semibold text-emerald-300 tabular-nums">
                      Estimated Onboarding Fee Total: {formatMoney(p.totalOnboardingFee)}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1e3d70]">
                <div className="flex flex-wrap gap-2">
                  {atts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setGalleryTarget({ title: `${p.applicantName} — Files`, items: atts })}
                      className="erp-btn-secondary text-xs"
                    >
                      <FileText className="w-3.5 h-3.5" /> View Documents ({atts.length})
                    </button>
                  )}
                  {viewAdmission.status !== 'ENROLLED' && (
                    <button
                      type="button"
                      onClick={() => {
                        setViewAdmission(null);
                        setEditingAdmission(viewAdmission);
                        setFormOpen(true);
                      }}
                      className="erp-btn-secondary text-xs"
                    >
                      Edit Application
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {viewAdmission.status === 'APPLIED' && (
                    <button type="button" disabled={busy} onClick={() => updateStage(viewAdmission, 'UNDER_REVIEW')} className="erp-btn-secondary text-xs">
                      Move to Review
                    </button>
                  )}
                  {(viewAdmission.status === 'APPLIED' || viewAdmission.status === 'UNDER_REVIEW') && (
                    <button type="button" disabled={busy} onClick={() => updateStage(viewAdmission, 'APPROVED')} className="erp-btn-primary text-xs">
                      Approve Application
                    </button>
                  )}
                  {viewAdmission.status === 'APPROVED' && (
                    <button type="button" disabled={busy} onClick={() => updateStage(viewAdmission, 'ENROLLED')} className="erp-btn-primary text-xs">
                      Enroll as Student
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      <AttachmentGalleryModal
        open={Boolean(galleryTarget)}
        title={galleryTarget?.title || 'Admission Documents'}
        attachments={galleryTarget?.items || []}
        onClose={() => setGalleryTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Admission Application?"
        message={`Permanently delete the application for "${deleteTarget?.payload?.applicantName || ''}"?`}
        confirmLabel="Delete Application"
        danger
        busy={busy}
        onConfirm={confirmDeleteAdmission}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export function AcademicsView({
  session,
  authUser,
  notify,
  initialSubTab = 'classes',
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  initialSubTab?: 'classes' | 'subjects' | 'timetable';
}) {
  const [subTab, setSubTab] = useState<'classes' | 'subjects' | 'timetable'>(initialSubTab);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [subjects, setSubjects] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [staff, setStaff] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [timetable, setTimetable] = useState<Array<SchoolEntityDoc<any>>>([]);

  // Forms & Edit targets
  const [editingClass, setEditingClass] = useState<SchoolEntityDoc<any> | null>(null);
  const [editingSubject, setEditingSubject] = useState<SchoolEntityDoc<any> | null>(null);
  const [editingTimetable, setEditingTimetable] = useState<SchoolEntityDoc<any> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ subcollection: string; doc: SchoolEntityDoc<any>; label: string } | null>(null);

  const [clsForm, setClsForm] = useState({ name: '', section: 'A', roomNo: '', classTeacherId: '' });
  const [subForm, setSubForm] = useState({ name: '', code: '', classId: '' });
  const [ttForm, setTtForm] = useState({ classId: '', subjectId: '', teacherId: '', dayOfWeek: 'Monday', startTime: '09:00', endTime: '09:45' });
  const [busy, setBusy] = useState(false);

  const { isSubcollectionEnabled, enabledModules } = useSchoolModules();

  async function load() {
    try {
      const [cl, su, sf, st, tt] = await Promise.all([
        isSubcollectionEnabled('classes') ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('subjects') ? listSchoolSubcollection(session.schoolId, 'subjects', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('staff') ? listSchoolSubcollection(session.schoolId, 'staff', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('timetable') ? listSchoolSubcollection(session.schoolId, 'timetable', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setClasses(cl);
      setSubjects(su);
      setStaff(sf.filter((s) => s.status === 'ACTIVE'));
      setStudents(st.filter((s) => s.status === 'ACTIVE'));
      setTimetable(tt);
    } catch (err: any) {
      notify(err?.message || 'Unable to load academic data.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  async function saveClass(e: React.FormEvent) {
    e.preventDefault();
    if (!clsForm.name.trim()) return;
    setBusy(true);
    try {
      const teacher = staff.find((s) => s.id === clsForm.classTeacherId);
      const payload = {
        name: clsForm.name.trim(),
        section: clsForm.section.trim() || 'A',
        roomNo: clsForm.roomNo.trim(),
        classTeacherId: clsForm.classTeacherId,
        classTeacherName: teacher?.payload?.name || '',
      };
      if (editingClass) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'classes',
          docId: editingClass.id,
          fullPayload: payload,
          authUser,
          auditAction: 'CLASS_UPDATED',
          actorName: session.name,
        });
        notify('Class updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'classes',
          recordType: 'class',
          payload,
          authUser,
          auditAction: 'CLASS_CREATED',
          actorName: session.name,
        });
        notify('Class created.');
      }
      setEditingClass(null);
      setClsForm({ name: '', section: 'A', roomNo: '', classTeacherId: '' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save class.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function initializeStandardClasses() {
    setBusy(true);
    try {
      const existingKeys = new Set(classes.map((c) => normalizeGradeKey(c.payload?.name || '')).filter(Boolean));
      let created = 0;
      for (const spec of STANDARD_CLASS_CATALOG) {
        if (existingKeys.has(spec.key)) continue;
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'classes',
          recordType: 'class',
          payload: {
            name: spec.name,
            section: 'A',
            roomNo: spec.defaultRoom,
            capacity: 40,
            classTeacherId: '',
            classTeacherName: '',
          },
          authUser,
          auditAction: 'CLASS_CREATED',
          actorName: session.name,
        });
        created += 1;
      }
      await load();
      notify(
        created > 0
          ? `Added ${created} standard class(es) from Nursery to Class 12.`
          : 'All classes from Nursery to Class 12 already exist.',
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to initialize Nursery–12 classes.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveSubject(e: React.FormEvent) {
    e.preventDefault();
    if (!subForm.name.trim()) return;
    setBusy(true);
    try {
      const cls = classes.find((c) => c.id === subForm.classId);
      const payload = {
        name: subForm.name.trim(),
        code: subForm.code.trim(),
        classId: subForm.classId,
        className: cls ? `${cls.payload?.name} ${cls.payload?.section || ''}` : 'All',
      };
      if (editingSubject) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'subjects',
          docId: editingSubject.id,
          fullPayload: payload,
          authUser,
          auditAction: 'SUBJECT_UPDATED',
          actorName: session.name,
        });
        notify('Subject updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'subjects',
          recordType: 'subject',
          payload,
          authUser,
          auditAction: 'SUBJECT_CREATED',
          actorName: session.name,
        });
        notify('Subject added.');
      }
      setEditingSubject(null);
      setSubForm({ name: '', code: '', classId: '' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save subject.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveTimetable(e: React.FormEvent) {
    e.preventDefault();
    if (ttForm.endTime <= ttForm.startTime) {
      notify('End time must be after start time.', 'error');
      return;
    }
    setBusy(true);
    try {
      const cls = classes.find((c) => c.id === ttForm.classId);
      const sub = subjects.find((s) => s.id === ttForm.subjectId);
      const tch = staff.find((t) => t.id === ttForm.teacherId);
      const payload = {
        ...ttForm,
        className: cls ? `${cls.payload?.name} ${cls.payload?.section || ''}` : '—',
        subjectName: sub?.payload?.name || '—',
        teacherName: tch?.payload?.name || '—',
      };
      if (editingTimetable) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'timetable',
          docId: editingTimetable.id,
          fullPayload: payload,
          userEmail: tch?.payload?.email || null,
          authUser,
          auditAction: 'TIMETABLE_SLOT_UPDATED',
          actorName: session.name,
        });
        notify('Timetable slot updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'timetable',
          recordType: 'timetable',
          userEmail: tch?.payload?.email || null,
          payload,
          authUser,
          auditAction: 'TIMETABLE_SLOT_CREATED',
          actorName: session.name,
        });
        notify('Timetable slot added.');
      }
      setEditingTimetable(null);
      setTtForm({ classId: '', subjectId: '', teacherId: '', dayOfWeek: 'Monday', startTime: '09:00', endTime: '09:45' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save timetable slot.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteAcademic() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: deleteTarget.subcollection,
        docId: deleteTarget.doc.id,
        authUser,
        actorName: session.name,
      });
      setDeleteTarget(null);
      await load();
      notify(`${deleteTarget.label} deleted.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to delete record.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[
          ['classes', 'Classes & Sections', GraduationCap],
          ['subjects', 'Subjects', BookOpen],
          ['timetable', 'Timetable', CalendarClock],
        ].map(([k, label, Icon]: any) => (
          <button
            key={k}
            type="button"
            onClick={() => setSubTab(k)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
              subTab === k
                ? 'bg-gradient-to-r from-[#0ba7ff] to-[#6f46f5] text-white'
                : 'border border-[#274d83] bg-[#081530] text-slate-300 hover:border-cyan-400'
            }`}
          >
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {subTab === 'classes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={saveClass} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
            <h3 className="text-base font-bold text-white">{editingClass ? 'Edit Class / Section' : 'Create Class / Section'}</h3>
            <input className="erp-input" required placeholder="Class Name (e.g. Grade 10)" value={clsForm.name} onChange={(e) => setClsForm({ ...clsForm, name: e.target.value })} />
            <input className="erp-input" placeholder="Section (e.g. A)" value={clsForm.section} onChange={(e) => setClsForm({ ...clsForm, section: e.target.value })} />
            <input className="erp-input" placeholder="Room Number" value={clsForm.roomNo} onChange={(e) => setClsForm({ ...clsForm, roomNo: e.target.value })} />
            <SearchableSelect
              value={clsForm.classTeacherId}
              placeholder="Assign Class Teacher (Optional)"
              emptyOptionLabel="Assign Class Teacher (Optional)"
              searchPlaceholder="Search teacher…"
              options={staff.map((s) => ({
                value: s.id,
                label: String(s.payload?.name || s.id),
                subLabel: String(s.payload?.designation || s.payload?.roleKey || ''),
              }))}
              onChange={(val) => setClsForm({ ...clsForm, classTeacherId: val })}
            />
            <div className="flex gap-2">
              {editingClass && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingClass(null);
                    setClsForm({ name: '', section: 'A', roomNo: '', classTeacherId: '' });
                  }}
                  className="erp-btn-secondary flex-1"
                >
                  Cancel
                </button>
              )}
              <button type="submit" disabled={busy} className="erp-btn-primary flex-1">
                {editingClass ? 'Update Class' : 'Add Class'}
              </button>
            </div>
          </form>
          <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
            <DataTable
              data={[...classes].sort((a, b) => getClassSortOrder(a.payload?.name || '') - getClassSortOrder(b.payload?.name || ''))}
              rowKey={(r) => r.id}
              onRowClick={(r) => {
                setEditingClass(r);
                setClsForm({
                  name: r.payload?.name || '',
                  section: r.payload?.section || 'A',
                  roomNo: r.payload?.roomNo || '',
                  classTeacherId: r.payload?.classTeacherId || '',
                });
              }}
              actions={
                <button type="button" disabled={busy} onClick={initializeStandardClasses} className="erp-btn-secondary text-xs">
                  <Sparkles className="w-3.5 h-3.5" /> Initialize Nursery–12 Classes
                </button>
              }
              columns={[
                { key: 'name', header: 'Class', render: (r) => <b>{r.payload?.name} {r.payload?.section}</b> },
                { key: 'room', header: 'Room', render: (r) => r.payload?.roomNo || '—' },
                { key: 'teacher', header: 'Class Teacher', render: (r) => r.payload?.classTeacherName || 'Unassigned' },
                {
                  key: 'count',
                  header: 'Students',
                  render: (r) => students.filter((s) => s.payload?.classId === r.id).length,
                },
                {
                  key: 'act',
                  header: 'Actions',
                  render: (r) => (
                    <KebabActionMenu
                      label={`Actions for ${r.payload?.name || 'class'}`}
                      items={[
                        {
                          label: 'Edit Class',
                          onClick: () => {
                            setEditingClass(r);
                            setClsForm({
                              name: r.payload?.name || '',
                              section: r.payload?.section || 'A',
                              roomNo: r.payload?.roomNo || '',
                              classTeacherId: r.payload?.classTeacherId || '',
                            });
                          },
                        },
                        {
                          label: 'Delete Class',
                          danger: true,
                          onClick: () => setDeleteTarget({ subcollection: 'classes', doc: r, label: `Class ${r.payload?.name}` }),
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

      {subTab === 'subjects' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={saveSubject} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
            <h3 className="text-base font-bold text-white">{editingSubject ? 'Edit Subject' : 'Add Subject'}</h3>
            <input className="erp-input" required placeholder="Subject Name (e.g. Mathematics)" value={subForm.name} onChange={(e) => setSubForm({ ...subForm, name: e.target.value })} />
            <input className="erp-input" placeholder="Subject Code (e.g. MATH101)" value={subForm.code} onChange={(e) => setSubForm({ ...subForm, code: e.target.value })} />
            <SearchableSelect
              value={subForm.classId}
              placeholder="All Classes"
              emptyOptionLabel="All Classes"
              searchPlaceholder="Search class…"
              options={classes.map((c) => ({
                value: c.id,
                label: `${c.payload?.name || ''} ${c.payload?.section || ''}`.trim(),
              }))}
              onChange={(val) => setSubForm({ ...subForm, classId: val })}
            />
            <div className="flex gap-2">
              {editingSubject && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingSubject(null);
                    setSubForm({ name: '', code: '', classId: '' });
                  }}
                  className="erp-btn-secondary flex-1"
                >
                  Cancel
                </button>
              )}
              <button type="submit" disabled={busy} className="erp-btn-primary flex-1">
                {editingSubject ? 'Update Subject' : 'Add Subject'}
              </button>
            </div>
          </form>
          <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
            <DataTable
              data={subjects}
              rowKey={(r) => r.id}
              onRowClick={(r) => {
                setEditingSubject(r);
                setSubForm({ name: r.payload?.name || '', code: r.payload?.code || '', classId: r.payload?.classId || '' });
              }}
              columns={[
                { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-cyan-300">{r.payload?.code || '—'}</span> },
                { key: 'name', header: 'Subject', render: (r) => <b>{r.payload?.name}</b> },
                { key: 'cls', header: 'Class', render: (r) => r.payload?.className || 'All' },
                {
                  key: 'act',
                  header: 'Actions',
                  render: (r) => (
                    <KebabActionMenu
                      label={`Actions for ${r.payload?.name || 'subject'}`}
                      items={[
                        {
                          label: 'Edit Subject',
                          onClick: () => {
                            setEditingSubject(r);
                            setSubForm({ name: r.payload?.name || '', code: r.payload?.code || '', classId: r.payload?.classId || '' });
                          },
                        },
                        {
                          label: 'Delete Subject',
                          danger: true,
                          onClick: () => setDeleteTarget({ subcollection: 'subjects', doc: r, label: `Subject ${r.payload?.name}` }),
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

      {subTab === 'timetable' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={saveTimetable} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
            <h3 className="text-base font-bold text-white">{editingTimetable ? 'Edit Timetable Slot' : 'Add Timetable Slot'}</h3>
            <SearchableSelect
              required
              value={ttForm.classId}
              placeholder="Select Class *"
              emptyOptionLabel="Select Class *"
              searchPlaceholder="Search class…"
              options={classes.map((c) => ({
                value: c.id,
                label: `${c.payload?.name || ''} ${c.payload?.section || ''}`.trim(),
              }))}
              onChange={(val) => setTtForm({ ...ttForm, classId: val })}
            />
            <SearchableSelect
              required
              value={ttForm.subjectId}
              placeholder="Select Subject *"
              emptyOptionLabel="Select Subject *"
              searchPlaceholder="Search subject…"
              options={subjects.map((s) => ({
                value: s.id,
                label: String(s.payload?.name || s.id),
                subLabel: s.payload?.code ? String(s.payload.code) : undefined,
              }))}
              onChange={(val) => setTtForm({ ...ttForm, subjectId: val })}
            />
            <SearchableSelect
              required
              value={ttForm.teacherId}
              placeholder="Assign Teacher *"
              emptyOptionLabel="Assign Teacher *"
              searchPlaceholder="Search teacher…"
              options={staff.map((s) => ({
                value: s.id,
                label: String(s.payload?.name || s.id),
                subLabel: String(s.payload?.designation || s.payload?.roleKey || ''),
              }))}
              onChange={(val) => setTtForm({ ...ttForm, teacherId: val })}
            />
            <select className="erp-input" value={ttForm.dayOfWeek} onChange={(e) => setTtForm({ ...ttForm, dayOfWeek: e.target.value })}>
              {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input type="time" className="erp-input" value={ttForm.startTime} onChange={(e) => setTtForm({ ...ttForm, startTime: e.target.value })} />
              <input type="time" className="erp-input" value={ttForm.endTime} onChange={(e) => setTtForm({ ...ttForm, endTime: e.target.value })} />
            </div>
            <div className="flex gap-2">
              {editingTimetable && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingTimetable(null);
                    setTtForm({ classId: '', subjectId: '', teacherId: '', dayOfWeek: 'Monday', startTime: '09:00', endTime: '09:45' });
                  }}
                  className="erp-btn-secondary flex-1"
                >
                  Cancel
                </button>
              )}
              <button type="submit" disabled={busy} className="erp-btn-primary flex-1">
                {editingTimetable ? 'Update Slot' : 'Save Slot'}
              </button>
            </div>
          </form>
          <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
            <DataTable
              data={timetable}
              rowKey={(r) => r.id}
              onRowClick={(r) => {
                setEditingTimetable(r);
                setTtForm({
                  classId: r.payload?.classId || '',
                  subjectId: r.payload?.subjectId || '',
                  teacherId: r.payload?.teacherId || '',
                  dayOfWeek: r.payload?.dayOfWeek || 'Monday',
                  startTime: r.payload?.startTime || '09:00',
                  endTime: r.payload?.endTime || '09:45',
                });
              }}
              columns={[
                { key: 'day', header: 'Day', render: (r) => <b>{r.payload?.dayOfWeek}</b> },
                { key: 'time', header: 'Time', render: (r) => `${r.payload?.startTime} – ${r.payload?.endTime}` },
                { key: 'cls', header: 'Class', render: (r) => r.payload?.className },
                { key: 'sub', header: 'Subject', render: (r) => r.payload?.subjectName },
                { key: 'tch', header: 'Teacher', render: (r) => r.payload?.teacherName },
                {
                  key: 'act',
                  header: 'Actions',
                  render: (r) => (
                    <KebabActionMenu
                      label={`Actions for timetable slot`}
                      items={[
                        {
                          label: 'Edit Slot',
                          onClick: () => {
                            setEditingTimetable(r);
                            setTtForm({
                              classId: r.payload?.classId || '',
                              subjectId: r.payload?.subjectId || '',
                              teacherId: r.payload?.teacherId || '',
                              dayOfWeek: r.payload?.dayOfWeek || 'Monday',
                              startTime: r.payload?.startTime || '09:00',
                              endTime: r.payload?.endTime || '09:45',
                            });
                          },
                        },
                        {
                          label: 'Delete Slot',
                          danger: true,
                          onClick: () => setDeleteTarget({ subcollection: 'timetable', doc: r, label: 'Timetable slot' }),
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

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.label}?`}
        message={`Are you sure you want to permanently remove "${deleteTarget?.label}"? This action cannot be undone.`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={confirmDeleteAcademic}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

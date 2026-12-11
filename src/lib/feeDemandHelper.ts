import { SchoolEntityDoc } from './types';
import { normalizeGradeKey, resolveClassOnboardingFees } from './academicCatalog';

export const DEFAULT_FEE_TYPES = [
  'Tuition Fee',
  'Admission Fee',
  'Exam & Lab Fee',
  'Transport Fee',
  'Hostel Fee',
  'Annual Charges',
  'Sports & Activity Fee',
  'Computer Lab Fee',
  'Library Fee',
] as const;

export type StudentDemandMatchStatus = 'PAID' | 'PARTIAL' | 'PENDING' | 'NOT_ASSIGNED';

export interface StudentDemandStatusRow {
  student: SchoolEntityDoc<any>;
  studentId: string;
  studentName: string;
  admissionNo: string;
  className: string;
  gradeLabel: string;
  sectionLabel: string;
  status: StudentDemandMatchStatus;
  matchedFeeDoc: SchoolEntityDoc<any> | null;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
}

export function splitClassAndSection(studentPayload?: Record<string, any>): {
  gradeLabel: string;
  sectionLabel: string;
  fullClassName: string;
} {
  const rawClass = String(studentPayload?.className || '').trim();
  const explicitSection = String(studentPayload?.section || '').trim();
  if (explicitSection) {
    // Strip trailing section if already duplicated in className (e.g., "Class 5 A" -> grade "Class 5", section "A")
    const escaped = explicitSection.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = rawClass.replace(new RegExp(`(?:\\s|-)+${escaped}$`, 'i'), '').trim();
    return {
      gradeLabel: stripped || rawClass || 'Unassigned',
      sectionLabel: explicitSection.toUpperCase(),
      fullClassName: rawClass || `${stripped || 'Class'} ${explicitSection}`.trim(),
    };
  }
  const match = rawClass.match(/^(.*?)\s+([A-Z])$/i);
  if (match && match[1]) {
    return {
      gradeLabel: match[1].trim(),
      sectionLabel: match[2].toUpperCase(),
      fullClassName: rawClass,
    };
  }
  return {
    gradeLabel: rawClass || 'Unassigned',
    sectionLabel: '',
    fullClassName: rawClass || 'Unassigned',
  };
}

export function resolveFeeAmountForType(params: {
  feeType: string;
  gradeName: string;
  classId?: string | null;
  feeStructures: Array<SchoolEntityDoc<any>>;
  hostelEnabled?: boolean;
  transportEnabled?: boolean;
}): number {
  const ft = params.feeType.trim().toLowerCase();
  // First check explicit single-head structures matching category/title & class
  const gKey = normalizeGradeKey(params.gradeName || '');
  const singleHead = params.feeStructures.find((s) => {
    if (s.payload?.isClassPackage) return false;
    const cat = String(s.payload?.category || '').trim().toLowerCase();
    const ttl = String(s.payload?.title || '').trim().toLowerCase();
    const typeMatches = cat === ft || ttl === ft || cat.includes(ft) || ft.includes(cat);
    if (!typeMatches) return false;
    if (params.classId && s.payload?.classId === params.classId) return true;
    if (gKey && normalizeGradeKey(s.payload?.gradeKey || s.payload?.className || '') === gKey) return true;
    return !s.payload?.classId && !s.payload?.gradeKey;
  });
  if (singleHead && Number(singleHead.payload?.amount || 0) > 0) {
    return Number(singleHead.payload.amount);
  }

  const pkg = resolveClassOnboardingFees({
    classId: params.classId || null,
    gradeName: params.gradeName || '',
    feeStructures: params.feeStructures,
    hostelRequired: Boolean(params.hostelEnabled),
    transportRequired: Boolean(params.transportEnabled),
  });
  if (ft.includes('tuition')) return pkg.tuitionFee;
  if (ft.includes('admission')) return pkg.admissionFee;
  if (ft.includes('exam') || ft.includes('lab')) return pkg.examLabFee;
  if (ft.includes('hostel')) return pkg.hostelFee;
  if (ft.includes('transport') || ft.includes('bus')) return pkg.transportFee;
  return pkg.tuitionFee;
}

export function computeStudentFeeStatusesForDemand(params: {
  students: Array<SchoolEntityDoc<any>>;
  fees: Array<SchoolEntityDoc<any>>;
  feeType: string;
  demandTitle: string;
  classFilter?: string;
  sectionFilter?: string;
}): StudentDemandStatusRow[] {
  const normType = params.feeType.trim().toLowerCase();
  const normTitle = params.demandTitle.trim().toLowerCase();
  const normClass = String(params.classFilter || '').trim().toLowerCase();
  const normSection = String(params.sectionFilter || '').trim().toUpperCase();

  const filteredStudents = params.students.filter((stu) => {
    const meta = splitClassAndSection(stu.payload);
    if (normClass) {
      const gKeyFilter = normalizeGradeKey(normClass);
      const gKeyStu = normalizeGradeKey(meta.gradeLabel);
      const exactMatch = meta.gradeLabel.toLowerCase() === normClass || meta.fullClassName.toLowerCase() === normClass;
      const gradeMatch = Boolean(gKeyFilter && gKeyStu && gKeyFilter === gKeyStu);
      if (!exactMatch && !gradeMatch) return false;
    }
    if (normSection && meta.sectionLabel !== normSection) {
      return false;
    }
    return true;
  });

  return filteredStudents.map((stu) => {
    const meta = splitClassAndSection(stu.payload);
    const studentFees = params.fees.filter((f) => f.payload?.studentId === stu.id);

    // Match most specific demand first (exact title, then feeType match)
    const matched =
      studentFees.find((f) => {
        const fTitle = String(f.payload?.title || '').trim().toLowerCase();
        return Boolean(normTitle && fTitle === normTitle);
      }) ||
      studentFees.find((f) => {
        const fType = String(f.payload?.feeType || '').trim().toLowerCase();
        const fTitle = String(f.payload?.title || '').trim().toLowerCase();
        if (normType && fType && fType === normType) return true;
        if (normType && fTitle.includes(normType.replace(/\s+fee$/i, ''))) return true;
        return false;
      }) ||
      null;

    if (!matched) {
      return {
        student: stu,
        studentId: stu.id,
        studentName: String(stu.payload?.name || stu.id),
        admissionNo: String(stu.payload?.admissionNo || ''),
        className: meta.fullClassName,
        gradeLabel: meta.gradeLabel,
        sectionLabel: meta.sectionLabel,
        status: 'NOT_ASSIGNED',
        matchedFeeDoc: null,
        totalAmount: 0,
        paidAmount: 0,
        remainingAmount: 0,
      };
    }

    const total = Math.max(0, Number(matched.payload?.amount || 0));
    const paid = Math.max(0, Number(matched.payload?.paidAmount || 0));
    const rem = Math.max(0, total - paid);
    let status: StudentDemandMatchStatus = 'PENDING';
    if (matched.status === 'PAID' || (total > 0 && rem === 0)) {
      status = 'PAID';
    } else if (paid > 0 && rem > 0) {
      status = 'PARTIAL';
    }

    return {
      student: stu,
      studentId: stu.id,
      studentName: String(stu.payload?.name || stu.id),
      admissionNo: String(stu.payload?.admissionNo || ''),
      className: meta.fullClassName,
      gradeLabel: meta.gradeLabel,
      sectionLabel: meta.sectionLabel,
      status,
      matchedFeeDoc: matched,
      totalAmount: total,
      paidAmount: paid,
      remainingAmount: rem,
    };
  });
}

export function getDefaultSelectedStudentIds(rows: StudentDemandStatusRow[]): string[] {
  return rows.filter((r) => r.status !== 'PAID').map((r) => r.studentId);
}

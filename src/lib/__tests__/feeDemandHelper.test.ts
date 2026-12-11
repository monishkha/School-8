import { describe, expect, it } from 'vitest';
import {
  computeStudentFeeStatusesForDemand,
  DEFAULT_FEE_TYPES,
  getDefaultSelectedStudentIds,
  resolveFeeAmountForType,
  splitClassAndSection,
} from '../feeDemandHelper';
import { SchoolEntityDoc } from '../types';

function makeStudent(id: string, name: string, className: string, section = ''): SchoolEntityDoc<any> {
  return {
    id,
    schoolId: 'school-1',
    recordType: 'student',
    status: 'ACTIVE',
    accessEmails: [],
    createdByUid: 'admin-1',
    payload: {
      name,
      className,
      section,
      admissionNo: `ADM-${id}`,
    },
  };
}

function makeFee(id: string, studentId: string, title: string, amount: number, paidAmount: number, feeType = 'Tuition Fee'): SchoolEntityDoc<any> {
  const status = paidAmount >= amount ? 'PAID' : paidAmount > 0 ? 'PARTIAL' : 'PENDING';
  return {
    id,
    schoolId: 'school-1',
    recordType: 'fee',
    status,
    accessEmails: [],
    createdByUid: 'admin-1',
    payload: {
      studentId,
      feeType,
      title,
      amount,
      paidAmount,
    },
  };
}

describe('feeDemandHelper', () => {
  it('places Tuition Fee first in default fee types', () => {
    expect(DEFAULT_FEE_TYPES[0]).toBe('Tuition Fee');
  });

  it('parses class and section from explicit or combined strings', () => {
    expect(splitClassAndSection({ className: 'Class 5 A' })).toEqual({
      gradeLabel: 'Class 5',
      sectionLabel: 'A',
      fullClassName: 'Class 5 A',
    });
    expect(splitClassAndSection({ className: 'Class 5 A', section: 'A' })).toEqual({
      gradeLabel: 'Class 5',
      sectionLabel: 'A',
      fullClassName: 'Class 5 A',
    });
  });

  it('filters by class + section, marks paid vs unpaid, and selects only unpaid students by default', () => {
    const students = [
      makeStudent('s1', 'Aarav', 'Class 5 A', 'A'),
      makeStudent('s2', 'Diya', 'Class 5 A', 'A'),
      makeStudent('s3', 'Kabir', 'Class 5 A', 'A'),
      makeStudent('s4', 'Meera', 'Class 5 B', 'B'),
      makeStudent('s5', 'Rohan', 'Class 6 A', 'A'),
    ];
    const fees = [
      makeFee('f1', 's1', 'December 2026 — Tuition Fee', 3500, 3500),
      makeFee('f2', 's2', 'December 2026 — Tuition Fee', 3500, 1500),
    ];

    const roster = computeStudentFeeStatusesForDemand({
      students,
      fees,
      feeType: 'Tuition Fee',
      demandTitle: 'December 2026 — Tuition Fee',
      classFilter: 'Class 5',
      sectionFilter: 'A',
    });

    expect(roster.map((r) => r.studentId)).toEqual(['s1', 's2', 's3']);
    expect(roster[0].status).toBe('PAID');
    expect(roster[0].remainingAmount).toBe(0);
    expect(roster[1].status).toBe('PARTIAL');
    expect(roster[1].remainingAmount).toBe(2000);
    expect(roster[2].status).toBe('NOT_ASSIGNED');

    // Paid student s1 is deselected by default; partial s2 & unassigned s3 remain selected
    const defaultSelected = getDefaultSelectedStudentIds(roster);
    expect(defaultSelected).toEqual(['s2', 's3']);
  });

  it('resolves class fee amounts for Tuition Fee and custom single-head structures', () => {
    const structures: Array<SchoolEntityDoc<any>> = [
      {
        id: 'st1',
        schoolId: 'school-1',
        recordType: 'fee_structure',
        accessEmails: [],
        createdByUid: 'admin-1',
        payload: {
          isClassPackage: true,
          gradeKey: 'class_5',
          className: 'Class 5',
          tuitionFee: 4200,
          admissionFee: 7000,
          examLabFee: 900,
        },
      },
      {
        id: 'st2',
        schoolId: 'school-1',
        recordType: 'fee_structure',
        accessEmails: [],
        createdByUid: 'admin-1',
        payload: {
          isClassPackage: false,
          category: 'Smart Class Fee',
          gradeKey: 'class_5',
          className: 'Class 5',
          amount: 650,
        },
      },
    ];

    expect(
      resolveFeeAmountForType({
        feeType: 'Tuition Fee',
        gradeName: 'Class 5',
        feeStructures: structures,
      }),
    ).toBe(4200);

    expect(
      resolveFeeAmountForType({
        feeType: 'Smart Class Fee',
        gradeName: 'Class 5',
        feeStructures: structures,
      }),
    ).toBe(650);
  });
});

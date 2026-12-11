import http from 'http';
import express, { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_MODULE_KEYS } from '../moduleCatalog';

const mockStore = new Map<string, Record<string, any>>();

vi.mock('../../../server/firestoreRest.ts', () => {
  const listByPrefix = (colPath: string) => {
    const cleanCol = colPath.replace(/^\/+|\/+$/g, '');
    const prefix = `${cleanCol}/`;
    const docs: any[] = [];
    for (const [path, val] of mockStore.entries()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (!rest.includes('/')) {
        docs.push(JSON.parse(JSON.stringify(val)));
      }
    }
    return docs;
  };

  return {
    fsGetDoc: vi.fn(async (_idToken: string, docPath: string) => {
      const clean = docPath.replace(/^\/+|\/+$/g, '');
      const found = mockStore.get(clean);
      return found ? JSON.parse(JSON.stringify(found)) : null;
    }),
    fsListCollection: vi.fn(async (_idToken: string, colPath: string) => {
      return listByPrefix(colPath);
    }),
    fsCommit: vi.fn(async (_idToken: string, ops: Array<any>) => {
      const now = new Date().toISOString();
      for (const op of ops) {
        const clean = String(op.docPath).replace(/^\/+|\/+$/g, '');
        if (op.mode === 'delete') {
          mockStore.delete(clean);
        } else if (op.mode === 'update') {
          const prev = mockStore.get(clean) || {};
          mockStore.set(clean, {
            ...prev,
            ...(op.data || {}),
            updatedAt: now,
          });
        } else {
          const id = clean.split('/').pop() || '';
          mockStore.set(clean, {
            id,
            ...(op.data || {}),
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      return { writeResults: [] };
    }),
  };
});

import { createSchoolRouter } from '../../../server/schoolRoutes';

function seedSchoolBase(schoolId = 'sch_test') {
  mockStore.set(`schools/${schoolId}`, {
    id: schoolId,
    name: 'Apex Public School',
    code: 'APEX01',
    primaryAdminEmail: 'admin@apex.edu',
    enabledModules: [...ALL_MODULE_KEYS],
    accessEmails: [
      'admin@apex.edu',
      'hr@apex.edu',
      'teacher1@apex.edu',
      'teacher2@apex.edu',
      'transport@apex.edu',
    ],
  });

  mockStore.set(`schools/${schoolId}/departments/dept_transport`, {
    id: 'dept_transport',
    schoolId,
    recordType: 'department',
    status: 'ACTIVE',
    payload: { name: 'Transport Department' },
  });
  mockStore.set(`schools/${schoolId}/departments/dept_teaching`, {
    id: 'dept_teaching',
    schoolId,
    recordType: 'department',
    status: 'ACTIVE',
    payload: { name: 'Teaching Department' },
  });

  mockStore.set(`schools/${schoolId}/classes/cls_5a`, {
    id: 'cls_5a',
    schoolId,
    recordType: 'class',
    status: 'ACTIVE',
    payload: { name: 'Class 5 - A', classTeacherId: 'mem_teacher1' },
  });
  mockStore.set(`schools/${schoolId}/classes/cls_6b`, {
    id: 'cls_6b',
    schoolId,
    recordType: 'class',
    status: 'ACTIVE',
    payload: { name: 'Class 6 - B', classTeacherId: 'mem_other' },
  });

  mockStore.set(`schools/${schoolId}/students/stu_1`, {
    id: 'stu_1',
    schoolId,
    recordType: 'student',
    status: 'ACTIVE',
    payload: { name: 'Aarav Sharma', classId: 'cls_5a', className: 'Class 5 - A', rollNo: '1' },
  });
  mockStore.set(`schools/${schoolId}/students/stu_2`, {
    id: 'stu_2',
    schoolId,
    recordType: 'student',
    status: 'ACTIVE',
    payload: { name: 'Riya Verma', classId: 'cls_6b', className: 'Class 6 - B', rollNo: '2' },
  });

  // Members
  mockStore.set(`schools/${schoolId}/members/mem_hr`, {
    id: 'mem_hr',
    schoolId,
    recordType: 'member',
    status: 'ACTIVE',
    userEmail: 'hr@apex.edu',
    payload: {
      name: 'HR Lead',
      userEmail: 'hr@apex.edu',
      roleKey: 'hr_manager',
      roleName: 'HR Manager',
      permissionMatrix: {
        hr: { view: true, mark: true, edit: true, approve: true, finalize: true, reopen: true, export: true },
        attendance: { view: true, mark: true, edit: true },
      },
    },
  });

  mockStore.set(`schools/${schoolId}/members/mem_teacher1`, {
    id: 'mem_teacher1',
    schoolId,
    recordType: 'member',
    status: 'ACTIVE',
    userEmail: 'teacher1@apex.edu',
    payload: {
      name: 'Priya Teacher',
      userEmail: 'teacher1@apex.edu',
      roleKey: 'teacher',
      roleName: 'Class Teacher',
      isTeacher: true,
      assignedClassIds: ['cls_5a'],
      permissionMatrix: {
        attendance: { view: true, create: true, mark: true, edit: true },
        students: { view: true },
      },
    },
  });

  mockStore.set(`schools/${schoolId}/members/mem_teacher2`, {
    id: 'mem_teacher2',
    schoolId,
    recordType: 'member',
    status: 'ACTIVE',
    userEmail: 'teacher2@apex.edu',
    payload: {
      name: 'Sub Teacher',
      userEmail: 'teacher2@apex.edu',
      roleKey: 'teacher',
      roleName: 'Subject Teacher',
      isTeacher: true,
      assignedClassIds: [],
      permissionMatrix: {
        attendance: { view: true, create: true, mark: true, edit: true },
        students: { view: true },
      },
    },
  });

  mockStore.set(`schools/${schoolId}/members/mem_transport`, {
    id: 'mem_transport',
    schoolId,
    recordType: 'member',
    status: 'ACTIVE',
    userEmail: 'transport@apex.edu',
    payload: {
      name: 'Transport Incharge',
      userEmail: 'transport@apex.edu',
      roleKey: 'transport_incharge',
      roleName: 'Transport Incharge',
      departmentId: 'dept_transport',
      departmentIds: ['dept_transport'],
      permissionMatrix: {
        hr: { view: true, mark: true, edit: true },
      },
    },
  });

  // Active staff employees
  mockStore.set(`schools/${schoolId}/staff/emp_driver`, {
    id: 'emp_driver',
    schoolId,
    recordType: 'staff',
    status: 'ACTIVE',
    userEmail: 'driver1@apex.edu',
    payload: {
      name: 'Ramesh Driver',
      employeeCode: 'EMP-D01',
      departmentId: 'dept_transport',
      departmentName: 'Transport Department',
      designation: 'Driver',
      roleKey: 'driver',
      employeeStatus: 'ACTIVE',
    },
  });

  mockStore.set(`schools/${schoolId}/staff/emp_teacher`, {
    id: 'emp_teacher',
    schoolId,
    recordType: 'staff',
    status: 'ACTIVE',
    userEmail: 'teacher1@apex.edu',
    payload: {
      name: 'Priya Teacher',
      employeeCode: 'EMP-T01',
      departmentId: 'dept_teaching',
      departmentName: 'Teaching Department',
      designation: 'Teacher',
      roleKey: 'teacher',
      employeeStatus: 'ACTIVE',
    },
  });
}

async function startSchoolTestServer() {
  const app = express();
  app.use(express.json());
  const router = createSchoolRouter({
    requireFirebaseAuth: (req: any, _res: Response, next: NextFunction) => {
      const email = String(req.headers['x-test-email'] || 'admin@apex.edu').toLowerCase();
      req.firebaseUser = {
        uid: `uid_${email.split('@')[0]}`,
        email,
        email_verified: true,
        name: email,
      };
      req.headers.authorization = 'Bearer test-token';
      next();
    },
    hashScrypt: (password: string) => ({ salt: 'salt', hash: password, algorithm: 'scrypt' }),
    sessionSigningKey: 'test-signing-key',
    activeSessions: new Map(),
    platformOwnerEmails: ['owner@platform.test'],
    recordServerError: () => {},
  });
  app.use('/api/schools', router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}/api/schools` };
}

describe('Attendance Routes, Teacher-Only Student Attendance & Department RBAC', () => {
  const servers: http.Server[] = [];

  beforeEach(() => {
    mockStore.clear();
    seedSchoolBase('sch_test');
  });

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('allows School Admin, assigned/substitute teachers, and attendance-permitted staff roles while blocking HR and unassigned teachers from marking Student Attendance', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    const payload = {
      recordType: 'student_attendance',
      status: 'PRESENT',
      payload: { studentId: 'stu_1', classId: 'cls_5a', date: '2026-10-12', status: 'Present' },
    };

    // 1. School Admin allowed across all classes
    const adminRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(adminRes.status).toBe(201);

    // 2. HR Manager blocked from marking Student Attendance
    const hrRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(hrRes.status).toBe(403);
    const hrJson: any = await hrRes.json();
    expect(hrJson.error).toBe('STUDENT_ATTENDANCE_TEACHER_ONLY');

    // 3. Unassigned Teacher blocked from cls_5a
    const unassignedRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'teacher2@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(unassignedRes.status).toBe(403);

    // 4. Assigned Class Teacher allowed for cls_5a
    const teacherRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'teacher1@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(teacherRes.status).toBe(201);

    // 5. Substitute teacher assigned cover on 2026-10-12 for cls_5a is allowed
    mockStore.set('schools/sch_test/substitutions/sub_1', {
      id: 'sub_1',
      schoolId: 'sch_test',
      recordType: 'substitution',
      status: 'APPROVED',
      payload: {
        classId: 'cls_5a',
        date: '2026-10-12',
        substituteEmail: 'teacher2@apex.edu',
        substituteStaffId: 'mem_teacher2',
      },
    });
    const subRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'teacher2@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(subRes.status).toBe(201);

    // 6. Custom Coordinator role granted attendance.create/edit permission can mark Student Attendance
    mockStore.set('schools/sch_test/members/mem_coord', {
      id: 'mem_coord',
      schoolId: 'sch_test',
      recordType: 'member',
      status: 'ACTIVE',
      userEmail: 'coord@apex.edu',
      payload: {
        name: 'Academic Coordinator',
        userEmail: 'coord@apex.edu',
        roleKey: 'academic_coordinator',
        roleName: 'Academic Coordinator',
        permissionMatrix: {
          attendance: { view: true, create: true, edit: true },
        },
        permissions: ['attendance.view', 'attendance.create', 'attendance.edit'],
      },
    });
    const coordRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'coord@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(coordRes.status).toBe(201);
  });

  it('protects school_admin role from edits/deletion and atomically syncs custom role updates to member accounts', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    mockStore.set('schools/sch_test/custom_roles/role_school_admin', {
      id: 'role_school_admin',
      schoolId: 'sch_test',
      recordType: 'custom_role',
      status: 'ACTIVE',
      payload: {
        key: 'school_admin',
        name: 'School Admin',
        isSystem: true,
        permissions: ['*'],
      },
    });
    mockStore.set('schools/sch_test/custom_roles/role_coord', {
      id: 'role_coord',
      schoolId: 'sch_test',
      recordType: 'custom_role',
      status: 'ACTIVE',
      payload: {
        key: 'academic_coordinator',
        name: 'Academic Coordinator',
        isSystem: false,
        matrix: { students: { view: true } },
        permissions: ['students.view'],
      },
    });
    mockStore.set('schools/sch_test/members/mem_coord', {
      id: 'mem_coord',
      schoolId: 'sch_test',
      recordType: 'member',
      status: 'ACTIVE',
      userEmail: 'coord@apex.edu',
      payload: {
        name: 'Coordinator One',
        userEmail: 'coord@apex.edu',
        roleKey: 'academic_coordinator',
        roleName: 'Academic Coordinator',
        permissionMatrix: { students: { view: true } },
        permissions: ['students.view'],
      },
    });

    const editAdminRes = await fetch(`${baseUrl}/sch_test/records/custom_roles/role_school_admin`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        payloadPatch: { name: 'Restricted Admin', permissions: ['students.view'], matrix: { students: { view: true } } },
      }),
    });
    expect(editAdminRes.status).toBe(403);

    const delAdminRes = await fetch(`${baseUrl}/sch_test/records/custom_roles/role_school_admin`, {
      method: 'DELETE',
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(delAdminRes.status).toBe(403);

    const editCoordRes = await fetch(`${baseUrl}/sch_test/records/custom_roles/role_coord`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        payloadPatch: {
          name: 'Senior Coordinator',
          matrix: { students: { view: true }, attendance: { view: true, create: true, edit: true } },
          permissions: ['students.view', 'attendance.view', 'attendance.create', 'attendance.edit'],
        },
      }),
    });
    expect(editCoordRes.status).toBe(200);

    const updatedMember = mockStore.get('schools/sch_test/members/mem_coord');
    expect(updatedMember?.payload?.roleName).toBe('Senior Coordinator');
    expect(updatedMember?.payload?.permissions).toContain('attendance.create');
  });

  it('enforces Department Incharge scope strictly on both read and write employee attendance endpoints', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // Transport incharge reading daily list only sees Transport employees
    const listRes = await fetch(`${baseUrl}/sch_test/attendance/daily?date=2026-10-12`, {
      headers: { 'x-test-email': 'transport@apex.edu' },
    });
    expect(listRes.status).toBe(200);
    const listJson: any = await listRes.json();
    expect(listJson.rows).toHaveLength(1);
    expect(listJson.rows[0].staffId).toBe('emp_driver');

    // Transport incharge tampering with teacher's staffId must return 403
    const tamperRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'transport@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-12',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_teacher', status: 'present', inTime: '08:30', outTime: '15:30' }],
      }),
    });
    expect(tamperRes.status).toBe(403);
    const tamperJson: any = await tamperRes.json();
    expect(tamperJson.error).toBe('DEPARTMENT_SCOPE_FORBIDDEN');

    // Transport incharge marking own Driver succeeds
    const validRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'transport@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-12',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_driver', status: 'present', inTime: '07:15', outTime: '15:15' }],
      }),
    });
    expect(validRes.status).toBe(200);
  });

  it('1–6. Enforces HR Staff Draft/Submit lifecycle while strictly blocking Edit-after-Submit, Delete, Approve, Final Lock, and PIN Management', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // 1. HR marks & saves Draft
    const draftRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'DRAFT',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_teacher', status: 'absent' },
        ],
      }),
    });
    expect(draftRes.status).toBe(200);
    const draftJson: any = await draftRes.json();
    expect(draftJson.workflowState).toBe('DRAFT');

    // 2. HR edits Draft before submission (marks teacher present + explicit Late)
    const editDraftRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_teacher', status: 'present', inTime: '09:15', outTime: '15:30', isLate: true }],
      }),
    });
    expect(editDraftRes.status).toBe(200);

    // 3. HR submits Draft -> SUBMITTED + creates notification for Super Admin
    const submitRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'SUBMITTED',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_teacher', status: 'present', inTime: '09:15', outTime: '15:30', isLate: true },
        ],
      }),
    });
    expect(submitRes.status).toBe(200);
    const submitJson: any = await submitRes.json();
    expect(submitJson.workflowState).toBe('SUBMITTED');
    const notifs = Array.from(mockStore.entries()).filter(([k]) => k.startsWith('notifications/'));
    expect(notifs.some(([, v]) => v.category === 'ATTENDANCE_PENDING_APPROVAL')).toBe(true);

    // 4. HR tries to edit SUBMITTED attendance -> 403 ATTENDANCE_LOCKED_FOR_HR
    const hrEditAfterSubmit = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'DRAFT',
        editReason: 'Trying to edit after submit',
        entries: [{ staffId: 'emp_teacher', status: 'half_day', inTime: '09:00', outTime: '13:00' }],
      }),
    });
    expect(hrEditAfterSubmit.status).toBe(403);
    expect(((await hrEditAfterSubmit.json()) as any).error).toBe('ATTENDANCE_LOCKED_FOR_HR');

    // 5. HR tries to delete an attendance record -> 403 ATTENDANCE_DELETE_FORBIDDEN
    const savedRecEntry = Array.from(mockStore.entries()).find(
      ([k, v]) => k.startsWith('schools/sch_test/staff_attendance/') && v.recordType === 'staff_attendance',
    );
    expect(savedRecEntry).toBeDefined();
    const hrDeleteRes = await fetch(`${baseUrl}/sch_test/records/staff_attendance/${savedRecEntry![1].id}`, {
      method: 'DELETE',
      headers: { 'x-test-email': 'hr@apex.edu' },
    });
    expect(hrDeleteRes.status).toBe(403);
    expect(((await hrDeleteRes.json()) as any).error).toBe('ATTENDANCE_DELETE_FORBIDDEN');

    // 6. HR tries Approve / Return / Lock / Self-Approve-Lock / PIN Setup -> all 403
    const hrApprove = await fetch(`${baseUrl}/sch_test/attendance/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ date: '2026-10-13' }),
    });
    expect(hrApprove.status).toBe(403);

    const hrReturn = await fetch(`${baseUrl}/sch_test/attendance/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ date: '2026-10-13', reason: 'Attempt return' }),
    });
    expect(hrReturn.status).toBe(403);

    const hrLock = await fetch(`${baseUrl}/sch_test/attendance/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ date: '2026-10-13' }),
    });
    expect(hrLock.status).toBe(403);

    const hrSelfLock = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-14',
        mode: 'APPROVE_AND_LOCK',
        entries: [{ staffId: 'emp_driver', status: 'present', inTime: '08:00', outTime: '16:00' }],
      }),
    });
    expect(hrSelfLock.status).toBe(403);

    const hrPin = await fetch(`${baseUrl}/sch_test/attendance/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ pin: '9988' }),
    });
    expect(hrPin.status).toBe(403);
  });

  it('7–12. Super Admin Pending Queue, Return w/ Mandatory Reason, HR Resubmission, Approval, Final Lock, and Post-Lock Edit Block', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // HR submits 2026-10-14
    const sub = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-14',
        mode: 'SUBMITTED',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_teacher', status: 'absent' },
        ],
      }),
    });
    expect(sub.status).toBe(200);

    // 7. Super Admin views pending-approvals & day-details
    const queueRes = await fetch(`${baseUrl}/sch_test/attendance/pending-approvals`, {
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(queueRes.status).toBe(200);
    const queueJson: any = await queueRes.json();
    expect(queueJson.pendingCount).toBe(1);
    expect(queueJson.pending[0].date).toBe('2026-10-14');

    const detailsRes = await fetch(`${baseUrl}/sch_test/attendance/day-details?date=2026-10-14`, {
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(detailsRes.status).toBe(200);
    const detailsJson: any = await detailsRes.json();
    expect(detailsJson.workflowState).toBe('SUBMITTED');
    expect(detailsJson.rows.length).toBe(2);

    // 8. Return requires mandatory reason; valid return creates snapshot + RETURNED_FOR_CORRECTION
    const badReturn = await fetch(`${baseUrl}/sch_test/attendance/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-14', reason: '' }),
    });
    expect(badReturn.status).toBe(400);

    const goodReturn = await fetch(`${baseUrl}/sch_test/attendance/return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-14', reason: 'Teacher biometric punch was delayed; update Leave/Present.' }),
    });
    expect(goodReturn.status).toBe(200);
    const retJson: any = await goodReturn.json();
    expect(retJson.workflowState).toBe('RETURNED_FOR_CORRECTION');
    expect(retJson.version).toBe(2);
    const snapshots = Array.from(mockStore.entries()).filter(([k]) =>
      k.startsWith('schools/sch_test/attendance_snapshots/'),
    );
    expect(snapshots.length).toBe(1);

    // 9. HR can now edit RETURNED_FOR_CORRECTION and resubmit
    const hrResubmit = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-14',
        mode: 'SUBMITTED',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_teacher', status: 'paid_leave', remarks: 'Medical leave approved' },
        ],
      }),
    });
    expect(hrResubmit.status).toBe(200);
    expect(((await hrResubmit.json()) as any).workflowState).toBe('SUBMITTED');

    // 10. Super Admin approves HR submission -> APPROVED
    const approveRes = await fetch(`${baseUrl}/sch_test/attendance/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-14', remarks: 'Verified with leave register' }),
    });
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as any).workflowState).toBe('APPROVED');

    // 11. Super Admin Final Locks -> LOCKED
    const lockRes = await fetch(`${baseUrl}/sch_test/attendance/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-14' }),
    });
    expect(lockRes.status).toBe(200);
    expect(((await lockRes.json()) as any).workflowState).toBe('LOCKED');

    // 12. Both HR & Super Admin cannot edit LOCKED day without unlocking
    for (const email of ['hr@apex.edu', 'admin@apex.edu']) {
      const blockedMark = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-email': email },
        body: JSON.stringify({
          date: '2026-10-14',
          mode: 'DRAFT',
          entries: [{ staffId: 'emp_teacher', status: 'absent' }],
        }),
      });
      expect(blockedMark.status).toBe(409);
      expect(((await blockedMark.json()) as any).error).toBe('ATTENDANCE_FINALIZED_LOCKED');
    }

    const teacherRec = Array.from(mockStore.entries()).find(
      ([k, v]) =>
        k.startsWith('schools/sch_test/staff_attendance/') &&
        v.recordType === 'staff_attendance' &&
        v.payload?.date === '2026-10-14',
    );
    const patchLocked = await fetch(`${baseUrl}/sch_test/records/staff_attendance/${teacherRec![1].id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ payloadPatch: { status: 'absent' } }),
    });
    expect(patchLocked.status).toBe(409);
  });

  it('13–16. Super Admin Self-Approve & Direct Final Lock (No 2nd Admin), PIN Setup, Unlock Validation & Correction Cycle', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // 13. Super Admin personally takes attendance & chooses Approve & Final Lock directly
    const directLockRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-15',
        mode: 'APPROVE_AND_LOCK',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:05', outTime: '15:05' },
          { staffId: 'emp_teacher', status: 'present', inTime: '08:45', outTime: '15:30' },
        ],
      }),
    });
    expect(directLockRes.status).toBe(200);
    expect(((await directLockRes.json()) as any).workflowState).toBe('LOCKED');

    const wfDoc = mockStore.get('schools/sch_test/staff_attendance/wf_day_2026-10-15');
    expect(wfDoc?.payload?.submissionType).toBe('SUPER_ADMIN_DIRECT');
    expect(wfDoc?.payload?.createdBy).toBeTruthy();
    expect(wfDoc?.payload?.submittedBy).toBeTruthy();
    expect(wfDoc?.payload?.approvedBy).toBeTruthy();
    expect(wfDoc?.payload?.lockedBy).toBeTruthy();

    // 14. HR tries unlocking LOCKED day -> 403
    const hrUnlock = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ date: '2026-10-15', reason: 'Fix mistake', pin: '4321' }),
    });
    expect(hrUnlock.status).toBe(403);

    // 15a. Unlock before PIN is configured -> 400 UNLOCK_PIN_NOT_CONFIGURED
    const noPinConfiguredRes = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-15', reason: 'Emergency correction', pin: '4321' }),
    });
    expect(noPinConfiguredRes.status).toBe(400);
    expect(((await noPinConfiguredRes.json()) as any).error).toBe('UNLOCK_PIN_NOT_CONFIGURED');

    // 16a. Super Admin sets Unlock PIN & verifies security-status
    const setPinRes = await fetch(`${baseUrl}/sch_test/attendance/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ pin: '8492' }),
    });
    expect(setPinRes.status).toBe(200);

    const secStatusRes = await fetch(`${baseUrl}/sch_test/attendance/security-status`, {
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(secStatusRes.status).toBe(200);
    expect(((await secStatusRes.json()) as any).pinConfigured).toBe(true);

    // 15b. Missing reason -> 400; Wrong PIN -> 403
    const missingReasonUnlock = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-15', reason: 'ok', pin: '8492' }),
    });
    expect(missingReasonUnlock.status).toBe(400);

    const wrongPinUnlock = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-15', reason: 'Driver overtime correction', pin: '0000' }),
    });
    expect(wrongPinUnlock.status).toBe(403);
    expect(((await wrongPinUnlock.json()) as any).error).toBe('INVALID_UNLOCK_PIN');

    // 16b. Valid PIN + Reason unlocks to UNLOCKED_FOR_CORRECTION, saves snapshot, allows edit & re-lock
    const validUnlock = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-15', reason: 'Driver emergency duty extended till 17:00', pin: '8492' }),
    });
    expect(validUnlock.status).toBe(200);
    const unlockJson: any = await validUnlock.json();
    expect(unlockJson.workflowState).toBe('UNLOCKED_FOR_CORRECTION');

    const editAfterUnlock = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-15',
        mode: 'APPROVE_AND_LOCK',
        entries: [{ staffId: 'emp_driver', status: 'present', inTime: '07:05', outTime: '17:00' }],
      }),
    });
    expect(editAfterUnlock.status).toBe(200);
    expect(((await editAfterUnlock.json()) as any).workflowState).toBe('LOCKED');

    // 12-Report check: locked & pending_approvals reports work cleanly
    const lockedRepRes = await fetch(`${baseUrl}/sch_test/attendance/reports?type=locked&month=2026-10`, {
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(lockedRepRes.status).toBe(200);
    expect(((await lockedRepRes.json()) as any).rows.length).toBeGreaterThanOrEqual(1);
  });

  it('17–18. Enforces Duplicate Attendance Prevention and Concurrent Double-Lock Protection', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // 17a. Duplicate staffId inside same /attendance/mark batch -> 400 DUPLICATE_EMPLOYEE_ENTRY
    const dupBatch = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-16',
        mode: 'DRAFT',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_driver', status: 'half_day', inTime: '07:00', outTime: '11:00' },
        ],
      }),
    });
    expect(dupBatch.status).toBe(400);
    expect(((await dupBatch.json()) as any).error).toBe('DUPLICATE_EMPLOYEE_ENTRY');

    // 17b. Single valid mark then duplicate POST /records/staff_attendance -> 409 DUPLICATE_ATTENDANCE_RECORD
    const firstMark = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-16',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' }],
      }),
    });
    expect(firstMark.status).toBe(200);

    const dupCrud = await fetch(`${baseUrl}/sch_test/records/staff_attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        recordType: 'staff_attendance',
        status: 'PRESENT',
        payload: { staffId: 'emp_driver', date: '2026-10-16', status: 'present' },
      }),
    });
    expect(dupCrud.status).toBe(409);
    expect(((await dupCrud.json()) as any).error).toBe('DUPLICATE_ATTENDANCE_RECORD');

    // 18. Concurrent double-lock on same day serialized via withDayLock -> one 200, second 409
    const [lock1, lock2] = await Promise.all([
      fetch(`${baseUrl}/sch_test/attendance/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
        body: JSON.stringify({ date: '2026-10-16', selfApprove: true }),
      }),
      fetch(`${baseUrl}/sch_test/attendance/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
        body: JSON.stringify({ date: '2026-10-16', selfApprove: true }),
      }),
    ]);
    const statuses = [lock1.status, lock2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it('19–20. Enforces Payroll Duplicate Guard, Unlock Recomputation & Post-Paid Variance Flags, Immutable Audit Logs, and Multi-Tenant Isolation', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // Seed salary structures & locked attendance day for 2026-10
    mockStore.set('schools/sch_test/employee_salary_structures/sal_driver', {
      id: 'sal_driver',
      schoolId: 'sch_test',
      recordType: 'employee_salary_structure',
      status: 'ACTIVE',
      payload: { staffId: 'emp_driver', basicSalary: 26000, allowances: [], deductions: [], overtimeHourlyRate: 200 },
    });
    mockStore.set('schools/sch_test/employee_salary_structures/sal_teacher', {
      id: 'sal_teacher',
      schoolId: 'sch_test',
      recordType: 'employee_salary_structure',
      status: 'ACTIVE',
      payload: { staffId: 'emp_teacher', basicSalary: 52000, allowances: [], deductions: [], overtimeHourlyRate: 300 },
    });

    await fetch(`${baseUrl}/sch_test/attendance/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ pin: '7744' }),
    });
    await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-19',
        mode: 'APPROVE_AND_LOCK',
        entries: [
          { staffId: 'emp_driver', status: 'absent' },
          { staffId: 'emp_teacher', status: 'present', inTime: '08:45', outTime: '15:30' },
        ],
      }),
    });

    // 19a. Create payroll run & verify duplicate run for same month blocked (409 DUPLICATE_PAYROLL_RUN)
    const runCreate = await fetch(`${baseUrl}/sch_test/records/salary_runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        recordType: 'salary_run',
        customId: 'run_2026_10',
        status: 'DRAFT',
        payload: { monthLabel: '2026-10', totalNet: 75000, employeeCount: 2 },
      }),
    });
    expect(runCreate.status).toBe(201);

    const dupRunCreate = await fetch(`${baseUrl}/sch_test/records/salary_runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        recordType: 'salary_run',
        status: 'DRAFT',
        payload: { monthLabel: '2026-10', totalNet: 75000 },
      }),
    });
    expect(dupRunCreate.status).toBe(409);
    expect(((await dupRunCreate.json()) as any).error).toBe('DUPLICATE_PAYROLL_RUN');

    // Seed one DRAFT payroll item (driver) & one PAID payroll item (teacher)
    mockStore.set('schools/sch_test/payroll_items/pay_driver', {
      id: 'pay_driver',
      schoolId: 'sch_test',
      recordType: 'payroll_item',
      status: 'DRAFT',
      payload: { runId: 'run_2026_10', monthLabel: '2026-10', staffId: 'emp_driver', workingDays: 26, netSalary: 25000 },
    });
    mockStore.set('schools/sch_test/payroll_items/pay_teacher', {
      id: 'pay_teacher',
      schoolId: 'sch_test',
      recordType: 'payroll_item',
      status: 'PAID',
      payload: { runId: 'run_2026_10', monthLabel: '2026-10', staffId: 'emp_teacher', workingDays: 26, netSalary: 52000 },
    });

    // 19b. Unlocking LOCKED day flags salary_runs & payroll_items without mutating netSalary
    const unlockPayrollRes = await fetch(`${baseUrl}/sch_test/attendance/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ date: '2026-10-19', reason: 'Correction to attendance before finalize', pin: '7744' }),
    });
    expect(unlockPayrollRes.status).toBe(200);
    expect(((await unlockPayrollRes.json()) as any).payrollAffected).toBe(true);
    expect(mockStore.get('schools/sch_test/salary_runs/run_2026_10')?.payload?.attendanceUnlockedRecomputeRequired).toBe(true);
    expect(mockStore.get('schools/sch_test/payroll_items/pay_driver')?.payload?.netSalary).toBe(25000);

    // Fix attendance (mark driver present, teacher absent on 2026-10-19) & run controlled recalculation
    await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-19',
        mode: 'APPROVE_AND_LOCK',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '08:30', outTime: '15:30' },
          { staffId: 'emp_teacher', status: 'absent' },
        ],
      }),
    });

    const recalcRes = await fetch(`${baseUrl}/sch_test/payroll/recalculate-unlocked`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ monthLabel: '2026-10', reason: 'Recomputed after 2026-10-19 correction' }),
    });
    expect(recalcRes.status).toBe(200);
    const recalcJson: any = await recalcRes.json();
    expect(recalcJson.updatedItemsCount).toBe(1);
    expect(recalcJson.paidVarianceFlaggedCount).toBe(1);
    // DRAFT item updated to full 26000; PAID item preserved at 52000 with variance flagged!
    expect(mockStore.get('schools/sch_test/payroll_items/pay_driver')?.payload?.netSalary).toBe(26000);
    const paidItemAfter = mockStore.get('schools/sch_test/payroll_items/pay_teacher');
    expect(paidItemAfter?.payload?.netSalary).toBe(52000);
    expect(paidItemAfter?.payload?.postPaidVarianceReviewRequired).toBe(true);

    // 20a. Audit logs & Snapshots are immutable (403 on PATCH & DELETE) + attendance_security protected
    const auditLogEntry = Array.from(mockStore.entries()).find(([k]) =>
      k.startsWith('schools/sch_test/attendance_audit_logs/'),
    );
    expect(auditLogEntry).toBeDefined();
    const auditPatch = await fetch(`${baseUrl}/sch_test/records/attendance_audit_logs/${auditLogEntry![1].id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ payloadPatch: { reason: 'Tampered' } }),
    });
    expect(auditPatch.status).toBe(403);

    const auditDelete = await fetch(`${baseUrl}/sch_test/records/attendance_audit_logs/${auditLogEntry![1].id}`, {
      method: 'DELETE',
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(auditDelete.status).toBe(403);

    const secTamper = await fetch(`${baseUrl}/sch_test/records/school_settings/attendance_security`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ payloadPatch: { pinHash: 'fake' } }),
    });
    expect(secTamper.status).toBe(403);

    // 20b. Cross-school multi-tenant isolation enforced (403)
    const crossRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        schoolId: 'other_school',
        date: '2026-10-19',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_teacher', status: 'present' }],
      }),
    });
    expect(crossRes.status).toBe(403);
  });
});

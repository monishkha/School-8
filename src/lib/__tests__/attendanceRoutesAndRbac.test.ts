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

  it('blocks School Admin, HR, and unassigned teachers from marking Student Attendance while allowing Assigned & Substitute teachers', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    const payload = {
      recordType: 'student_attendance',
      status: 'PRESENT',
      payload: { studentId: 'stu_1', classId: 'cls_5a', date: '2026-10-12', status: 'Present' },
    };

    // 1. School Admin blocked
    const adminRes = await fetch(`${baseUrl}/sch_test/records/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify(payload),
    });
    expect(adminRes.status).toBe(403);
    const adminJson: any = await adminRes.json();
    expect(adminJson.error).toBe('STUDENT_ATTENDANCE_TEACHER_ONLY');

    // 2. HR Manager blocked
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

  it('enforces attendance day workflow states (SUBMITTED edit reason, FINALIZED lock, REOPEN) and school isolation', async () => {
    const { server, baseUrl } = await startSchoolTestServer();
    servers.push(server);

    // Save as SUBMITTED by HR
    const submitRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'SUBMITTED',
        entries: [
          { staffId: 'emp_driver', status: 'present', inTime: '07:00', outTime: '15:00' },
          { staffId: 'emp_teacher', status: 'present', inTime: '09:00', outTime: '15:30' },
        ],
      }),
    });
    expect(submitRes.status).toBe(200);

    // Modifying SUBMITTED attendance without editReason -> 400 EDIT_REASON_REQUIRED
    const noReasonRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'SUBMITTED',
        entries: [{ staffId: 'emp_teacher', status: 'half_day', inTime: '09:00', outTime: '13:00' }],
      }),
    });
    expect(noReasonRes.status).toBe(400);
    const noReasonJson: any = await noReasonRes.json();
    expect(noReasonJson.error).toBe('EDIT_REASON_REQUIRED');

    // Finalize Day
    const finRes = await fetch(`${baseUrl}/sch_test/attendance/workflow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'hr@apex.edu' },
      body: JSON.stringify({ scope: 'DAY', date: '2026-10-13', action: 'FINALIZE' }),
    });
    expect(finRes.status).toBe(200);

    // Editing FINALIZED day -> 409 ATTENDANCE_FINALIZED_LOCKED
    const lockedRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        date: '2026-10-13',
        mode: 'DRAFT',
        editReason: 'Attempt edit while locked',
        entries: [{ staffId: 'emp_teacher', status: 'absent' }],
      }),
    });
    expect(lockedRes.status).toBe(409);

    // Reopen Day -> unlocks cleanly
    const reopenRes = await fetch(`${baseUrl}/sch_test/attendance/workflow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({ scope: 'DAY', date: '2026-10-13', action: 'REOPEN', reason: 'Medical certificate verified' }),
    });
    expect(reopenRes.status).toBe(200);

    // Audit logs recorded both actions
    const auditRes = await fetch(`${baseUrl}/sch_test/attendance/audit-logs?date=2026-10-13`, {
      headers: { 'x-test-email': 'admin@apex.edu' },
    });
    expect(auditRes.status).toBe(200);
    const auditJson: any = await auditRes.json();
    expect(auditJson.records.length).toBeGreaterThanOrEqual(2);

    // Cross-school payload tampering rejected
    const crossRes = await fetch(`${baseUrl}/sch_test/attendance/mark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-email': 'admin@apex.edu' },
      body: JSON.stringify({
        schoolId: 'other_school',
        date: '2026-10-13',
        mode: 'DRAFT',
        entries: [{ staffId: 'emp_teacher', status: 'present' }],
      }),
    });
    expect(crossRes.status).toBe(403);
  });
});

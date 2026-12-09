import { afterEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, Record<string, any>>();
const duplicateWrites: string[] = [];

vi.mock('../../../server/firestoreRest.ts', () => ({
  fsGetDoc: vi.fn(async (_idToken: string, docPath: string) => {
    const clean = docPath.replace(/^\/+|\/+$/g, '');
    const found = store.get(clean);
    return found ? JSON.parse(JSON.stringify(found)) : null;
  }),
  fsListCollection: vi.fn(async (_idToken: string, colPath: string) => {
    const cleanCol = colPath.replace(/^\/+|\/+$/g, '');
    const prefix = `${cleanCol}/`;
    const docs: any[] = [];
    for (const [k, v] of store.entries()) {
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
        docs.push(JSON.parse(JSON.stringify(v)));
      }
    }
    return docs;
  }),
  fsCommit: vi.fn(async (_idToken: string, ops: Array<any>) => {
    const now = new Date().toISOString();
    for (const op of ops) {
      const clean = String(op.docPath).replace(/^\/+|\/+$/g, '');
      if (op.mode === 'create' && store.has(clean)) {
        duplicateWrites.push(clean);
        const err: any = new Error(`ALREADY_EXISTS: ${clean}`);
        err.statusCode = 409;
        throw err;
      }
      if (op.mode === 'delete') {
        store.delete(clean);
      } else if (op.mode === 'update') {
        const prev = store.get(clean) || {};
        store.set(clean, { ...prev, ...(op.data || {}), updatedAt: now });
      } else {
        const id = clean.split('/').pop() || '';
        store.set(clean, { id, ...(op.data || {}), createdAt: now, updatedAt: now });
      }
    }
  }),
}));

import { DEMO_SCHOOL_COUNT, seedPlatformDemoData } from '../../../server/seedDemoData';

describe('server/seedDemoData incremental & idempotent behavior', () => {
  afterEach(() => {
    store.clear();
    duplicateWrites.length = 0;
  });

  it('seeds 1 school with 120 students (Nursery–12), 14 staff, payroll_items, fee_structures, and repairs partial retries without duplicate creates', async () => {
    expect(DEMO_SCHOOL_COUNT).toBe(10);

    const run1 = await seedPlatformDemoData({
      idToken: 'fake-id-token',
      uid: 'owner_uid_1',
      ownerEmail: 'Admin@gmail.com',
      actorName: 'Platform Owner',
      demoPassword: 'StrongTestPassword@2026',
      hashScrypt: () => ({ salt: 's1', hash: 'h1', algorithm: 'scrypt' }),
      schoolIndexes: [1],
      includeTail: true,
    });

    expect(duplicateWrites).toEqual([]);
    expect(run1.schoolsCreated).toBe(1);
    expect(run1.schoolsSkipped).toBe(0);
    expect(run1.studentsCreated).toBe(120);
    expect(run1.staffCreated).toBe(14);
    expect(run1.paymentsCreated).toBe(1);
    expect(run1.ticketsCreated).toBe(1);
    expect(run1.totalDocumentsWritten).toBeGreaterThan(450);

    const keys = Array.from(store.keys());
    expect(keys.some((k) => k.includes('/mem_par_'))).toBe(false);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/payroll_items/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/fee_structures/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/substitutions/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/documents/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/vendors/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('schools/sch_demo_01/reconciliations/'))).toBe(true);

    // Re-running on already complete school must skip cleanly with zero writes
    const run2 = await seedPlatformDemoData({
      idToken: 'fake-id-token',
      uid: 'owner_uid_1',
      ownerEmail: 'Admin@gmail.com',
      actorName: 'Platform Owner',
      demoPassword: 'StrongTestPassword@2026',
      hashScrypt: () => ({ salt: 's1', hash: 'h1', algorithm: 'scrypt' }),
      schoolIndexes: [1],
      includeTail: true,
    });
    expect(run2.schoolsCreated).toBe(0);
    expect(run2.schoolsSkipped).toBe(1);
    expect(run2.totalDocumentsWritten).toBe(0);

    // Simulate interrupted prior run: remove 10 students from school 1 while keeping root, sub_history, and notifications
    for (let i = 111; i <= 120; i++) {
      store.delete(`schools/sch_demo_01/students/stu_demo_01_${String(i).padStart(3, '0')}`);
    }

    const run3 = await seedPlatformDemoData({
      idToken: 'fake-id-token',
      uid: 'owner_uid_1',
      ownerEmail: 'Admin@gmail.com',
      actorName: 'Platform Owner',
      demoPassword: 'StrongTestPassword@2026',
      hashScrypt: () => ({ salt: 's1', hash: 'h1', algorithm: 'scrypt' }),
      schoolIndexes: [1],
      includeTail: true,
    });
    expect(duplicateWrites).toEqual([]);
    expect(run3.schoolsSkipped).toBe(0);
    expect(run3.studentsCreated).toBe(10);
    expect(run3.totalDocumentsWritten).toBeGreaterThanOrEqual(10);
  });
});

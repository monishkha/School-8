import { describe, expect, it } from 'vitest';
import { cleanPayload, makeId, tsToIso } from '../erpDb';

class MockSentinelFieldValue {
  readonly _methodName = 'serverTimestamp';
}

class MockTimestamp {
  constructor(private readonly d: Date) {}
  toDate() {
    return this.d;
  }
}

describe('erpDb serialization & helpers', () => {
  it('preserves sentinel objects, Date, and Timestamp-like instances in cleanPayload', () => {
    const sentinel = { _methodName: 'serverTimestamp' };
    const mockSentinel = new MockSentinelFieldValue();
    const nowDate = new Date('2026-06-15T10:30:00.000Z');
    const tsLike = new MockTimestamp(nowDate);

    const input = {
      name: 'Greenwood Public School',
      optionalNote: undefined,
      nested: {
        createdAt: sentinel,
        customTs: tsLike,
        jsDate: nowDate,
        mockSentinel,
        missingField: undefined,
      },
      tags: ['cbse', undefined, 'active'],
    };

    const cleaned = cleanPayload(input);

    expect(cleaned.name).toBe('Greenwood Public School');
    expect('optionalNote' in cleaned).toBe(false);
    expect(cleaned.nested.createdAt).toEqual(sentinel);
    expect(cleaned.nested.customTs).toBe(tsLike);
    expect(cleaned.nested.jsDate).toBe(nowDate);
    expect(cleaned.nested.mockSentinel).toBe(mockSentinel);
    expect('missingField' in cleaned.nested).toBe(false);
    expect(cleaned.tags).toEqual(['cbse', 'active']);
  });

  it('generates distinct alphanumeric-safe IDs via makeId', () => {
    const ids = new Set(Array.from({ length: 50 }, () => makeId('aud')));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^aud_[a-zA-Z0-9_-]+$/);
    }
  });

  it('normalizes Date objects, timestamp-like records, and ISO strings consistently via tsToIso', () => {
    expect(tsToIso('2026-01-02T03:04:05.000Z')).toBe('2026-01-02T03:04:05.000Z');
    const ts = { toDate: () => new Date('2026-03-04T05:06:07.000Z') };
    expect(tsToIso(ts)).toBe('2026-03-04T05:06:07.000Z');
    expect(tsToIso(new Date('2026-03-04T05:06:07.000Z'))).toBe('2026-03-04T05:06:07.000Z');
    expect(tsToIso({ seconds: 1700000000 })).toBe(new Date(1700000000 * 1000).toISOString());
  });
});

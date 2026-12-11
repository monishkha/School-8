import { describe, expect, it } from 'vitest';
import {
  formatDateIN,
  formatDateLongIN,
  formatMonthShortIN,
  isValidCalendarDate,
  isoToIndianDisplay,
  parseIndianDateToIso,
} from '../dateFormat';

describe('Indian DD/MM/YYYY date formatting and validation helpers', () => {
  it('validates calendar dates accurately including leap years', () => {
    expect(isValidCalendarDate(2024, 2, 29)).toBe(true);
    expect(isValidCalendarDate(2025, 2, 29)).toBe(false);
    expect(isValidCalendarDate(2026, 4, 31)).toBe(false);
    expect(isValidCalendarDate(2026, 12, 31)).toBe(true);
    expect(isValidCalendarDate(1899, 1, 1)).toBe(false);
  });

  it('formats ISO dates, timestamps, and Date objects into DD/MM/YYYY', () => {
    expect(formatDateIN('2026-12-09')).toBe('09/12/2026');
    expect(formatDateIN('2026-01-05T14:30:00.000Z')).toBe('05/01/2026');
    expect(formatDateIN(new Date(2026, 3, 7))).toBe('07/04/2026');
    expect(formatDateIN('')).toBe('—');
    expect(formatDateIN(null, 'N/A')).toBe('N/A');
  });

  it('parses DD/MM/YYYY and DD-MM-YYYY into ISO YYYY-MM-DD while rejecting impossible dates', () => {
    expect(parseIndianDateToIso('09/12/2026')).toBe('2026-12-09');
    expect(parseIndianDateToIso('5-1-2026')).toBe('2026-01-05');
    expect(parseIndianDateToIso('2026-12-09')).toBe('2026-12-09');
    expect(parseIndianDateToIso('29/02/2024')).toBe('2024-02-29');
    expect(parseIndianDateToIso('29/02/2025')).toBe('');
    expect(parseIndianDateToIso('31/04/2026')).toBe('');
    expect(parseIndianDateToIso('99/99/2026')).toBe('');
    expect(parseIndianDateToIso('')).toBe('');
  });

  it('converts ISO values cleanly for editable DD/MM/YYYY inputs and long/short display labels', () => {
    expect(isoToIndianDisplay('2026-08-15')).toBe('15/08/2026');
    expect(isoToIndianDisplay('')).toBe('');
    expect(formatDateLongIN('2026-08-15')).toContain('2026');
    expect(formatMonthShortIN(new Date(2026, 0, 15))).toBeTruthy();
    expect(formatMonthShortIN(null)).toBe('');
  });
});

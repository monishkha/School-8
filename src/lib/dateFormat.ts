/**
 * Indian standard date formatting and parsing helpers (DD/MM/YYYY).
 * Internal database and API payloads continue storing ISO YYYY-MM-DD strings.
 */

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const IN_DATE_RE = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/;

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Formats an ISO date (`YYYY-MM-DD`, ISO timestamp, or `Date`) into `DD/MM/YYYY`.
 * Returns `fallback` (default `'—'`) if empty or invalid.
 */
export function formatDateIN(value?: string | Date | number | null, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const isoMatch = ISO_DATE_RE.exec(trimmed);
    if (isoMatch) {
      const y = Number(isoMatch[1]);
      const m = Number(isoMatch[2]);
      const d = Number(isoMatch[3]);
      if (isValidCalendarDate(y, m, d)) {
        return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
      }
    }
    const inMatch = IN_DATE_RE.exec(trimmed);
    if (inMatch) {
      const d = Number(inMatch[1]);
      const m = Number(inMatch[2]);
      const y = Number(inMatch[3]);
      if (isValidCalendarDate(y, m, d)) {
        return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
      }
    }
  }

  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) {
    return typeof value === 'string' ? value : fallback;
  }
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function isoToIndianDisplay(iso?: string | null): string {
  return formatDateIN(iso, '');
}

/**
 * Parses `DD/MM/YYYY` (or `DD-MM-YYYY`, or ISO `YYYY-MM-DD`) into ISO `YYYY-MM-DD`.
 * Returns `''` if incomplete or invalid.
 */
export function parseIndianDateToIso(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    return isValidCalendarDate(y, m, d) ? s : '';
  }
  const inMatch = IN_DATE_RE.exec(s);
  if (!inMatch) return '';
  const d = Number(inMatch[1]);
  const m = Number(inMatch[2]);
  const y = Number(inMatch[3]);
  if (!isValidCalendarDate(y, m, d)) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function formatDateLongIN(value?: string | Date | number | null, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const iso = typeof value === 'string' ? parseIndianDateToIso(value) || value : value;
  const dt = iso instanceof Date ? iso : new Date(typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(dt.getTime())) return formatDateIN(value as any, fallback);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTimeIN(value?: string | Date | number | null, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return formatDateIN(value as any, fallback);
  return `${formatDateIN(dt)} ${dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
}

export function formatMonthShortIN(value?: string | Date | number | null): string {
  if (!value) return '';
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('en-IN', { month: 'short' });
}

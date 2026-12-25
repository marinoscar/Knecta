/**
 * The earliest and latest value of a time field, as the drivers return them,
 * in one spelling (#854). Pure; no I/O.
 *
 * - A date: `2024-01-31`.
 * - A timestamp without a time zone: `2024-01-31T08:30:00`, as stored.
 * - A timestamp with one: the same instant in UTC, `2024-01-31T14:30:00Z`.
 *
 * Only ISO spellings are read. Anything else (`31/01/2024`, `infinity`, a time
 * of day, a number, a text such as `n/a`) is not a date here: its order in the
 * column is not known to be the order of the dates, so it is never guessed.
 */

export interface TimeRange {
  /** Null, both, when the column holds no value. */
  min: string | null;
  max: string | null;
}

const ISO_VALUE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?: ?(Z|UTC|[+-]\d{2}(?::?\d{2}(?::?\d{2})?)?))?)?$/i;

/** One value as ISO text, or null when it is not a date or timestamp. */
export function normalizeTimeValue(value: unknown): string | null {
  // DuckDB gives dates and timestamps as `Date`, a date at midnight UTC
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const iso = value.toISOString();
    return normalizeTimeValue(iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso);
  }
  const m = typeof value === 'string' ? ISO_VALUE.exec(value.trim()) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((part) => Number(part ?? 0));
  if (hour > 23 || minute > 59 || second > 59) return null;
  // `Date.UTC` reads the years 0 to 99 as 1900 to 1999
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, second);
  // A day the calendar does not have (30 February) rolls over to another one
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  if (m[4] === undefined) return m[0].slice(0, 10);

  const zone = m[8];
  if (zone) at.setTime(at.getTime() - offsetSeconds(zone) * 1000);
  const iso = at.toISOString();
  // A zone can move the first or last day of the four-digit years out of them
  if (!/^\d{4}-/.test(iso)) return null;
  const fraction = (m[7] ?? '').replace(/0+$/, '');
  return `${iso.slice(0, 19)}${fraction ? `.${fraction}` : ''}${zone ? 'Z' : ''}`;
}

/** Seconds east of UTC: `+05:30`, `-0800`, `+00`, `Z`. */
function offsetSeconds(zone: string): number {
  if (!/^[+-]/.test(zone)) return 0;
  const digits = zone.slice(1).replace(/:/g, '');
  const [h, m, s] = [0, 2, 4].map((i) => Number(digits.slice(i, i + 2) || 0));
  return (zone.startsWith('-') ? -1 : 1) * (h * 3600 + m * 60 + s);
}

/** ISO text sorts by time once the `Z` is off: it would sort `08:30:00Z` after `08:30:00.5Z`. */
const inOrder = (from: string, to: string): boolean => from.replace('Z', '') <= to.replace('Z', '');

/**
 * The range of a column from its `MIN` and `MAX`. Null when either is not a
 * date, or when they are not in order: then the range is not known.
 */
export function toTimeRange(min: unknown, max: unknown): TimeRange | null {
  if (min == null && max == null) return { min: null, max: null };
  const from = normalizeTimeValue(min);
  const to = normalizeTimeValue(max);
  return from && to && inOrder(from, to) ? { min: from, max: to } : null;
}

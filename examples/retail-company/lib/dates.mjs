// Days are whole numbers (days since 1970-01-01, UTC) and moments are seconds
// since then. Every time in the data is UTC.

export const DAY = 86400;
export const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000 / DAY;
export const ymd = (year, month, date) => Date.UTC(year, month - 1, date) / 1000 / DAY;
export const isoDay = (n) => new Date(n * DAY * 1000).toISOString().slice(0, 10);
export const isoTime = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', '+00');

/** { year, month: 1-12, date, weekday: 0 = Sunday } */
export function parts(n) {
  const d = new Date(n * DAY * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, date: d.getUTCDate(), weekday: d.getUTCDay() };
}
export const monthEnd = (year, month) => ymd(year, month + 1, 1) - 1;

/** The first day of the simulated history. Changing it changes all the data. */
export const START = day('2023-01-01');
/** Before this there is less than a year of data and no answer key to speak of. */
export const EARLIEST_AS_OF = day('2024-01-01');

/**
 * The last moment of the data, in seconds. A date means the end of that day;
 * without one it is this moment, so the current day is a partial one.
 */
export function asOfMoment(text, now = Date.now()) {
  if (!text) return Math.floor(now / 1000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(day(text)) || isoDay(day(text)) !== text) {
    throw new Error('--as-of must be a date, YYYY-MM-DD');
  }
  if (day(text) < EARLIEST_AS_OF) throw new Error(`--as-of must be ${isoDay(EARLIEST_AS_OF)} or later`);
  return (day(text) + 1) * DAY - 1;
}

// The formatters of the web app (docs/specs/TIME-ZONES.md, "The shared time
// module"): en-US words, 24-hour clock, the display zone unless one is given.
// They never throw; an empty or invalid value gives NO_DATE. Every date the app
// shows goes through here (src/__tests__/architecture/date-formatting.test.ts).
import {
  addDays,
  dayKeyMs,
  getDisplayTimeZone,
  knownZone,
  toValidDate,
  wallClock,
  zonedDateKey,
  zoneOffsetMinutes,
  type DateInput,
  type WallClock,
} from './timeZone';

export type { DateInput };

export const NO_DATE = 'n/a';

export interface FormatOptions {
  timeZone?: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const pad = (n: number) => String(n).padStart(2, '0');
const zoneOf = (o?: FormatOptions) => knownZone(o?.timeZone ?? getDisplayTimeZone());
const clockText = (w: WallClock) => `${pad(w.hour)}:${pad(w.minute)}`;
const monthDay = (w: WallClock) => `${MONTHS[w.month - 1]} ${w.day}`;
const fullDay = (w: WallClock) => `${monthDay(w)}, ${w.year}`;
/** The given moment, or the current one when it is absent or unreadable. */
const nowOr = (now: DateInput) => toValidDate(now) ?? new Date();

function read(value: DateInput, o?: FormatOptions): { date: Date; zone: string; wall: WallClock } | null {
  const date = toValidDate(value);
  if (!date) return null;
  const zone = zoneOf(o);
  return { date, zone, wall: wallClock(date, zone) };
}

/** "Dec 26, 2026, 09:14" */
export function formatDateTime(value: DateInput, o?: FormatOptions): string {
  const at = read(value, o);
  return at ? `${fullDay(at.wall)}, ${clockText(at.wall)}` : NO_DATE;
}

/** "Dec 26, 2026" */
export function formatDate(value: DateInput, o?: FormatOptions): string {
  const at = read(value, o);
  return at ? fullDay(at.wall) : NO_DATE;
}

/** "November", or "November 2025" with the year: a heading over the days of one month. */
export function formatMonth(dayKey: string, o?: { year?: boolean }): string {
  const ms = typeof dayKey === 'string' ? dayKeyMs(dayKey) : Number.NaN;
  if (Number.isNaN(ms)) return NO_DATE;
  const wall = wallClock(new Date(ms), 'UTC');
  const month = MONTH_NAMES[wall.month - 1];
  return o?.year ? `${month} ${wall.year}` : month;
}

/** "Dec 26", with the year when it is not the year of `now`. */
export function formatDayMonth(value: DateInput, now?: DateInput, o?: FormatOptions): string {
  const at = read(value, o);
  if (!at) return NO_DATE;
  return at.wall.year === wallClock(nowOr(now), at.zone).year ? monthDay(at.wall) : fullDay(at.wall);
}

/** "09:14", or "09:14:07" with seconds. */
export function formatTime(value: DateInput, o?: FormatOptions & { seconds?: boolean }): string {
  const at = read(value, o);
  if (!at) return NO_DATE;
  return o?.seconds ? `${clockText(at.wall)}:${pad(at.wall.second)}` : clockText(at.wall);
}

/** "Dec 26, 2026, 15:14 UTC" */
export function formatUtc(value: DateInput): string {
  const text = formatDateTime(value, { timeZone: 'UTC' });
  return text === NO_DATE ? NO_DATE : `${text} UTC`;
}

/** "Dec 22, 16:20", with the year when it is not the year of `now`. */
function dayAndTime(date: Date, wall: WallClock, now: Date, zone: string): string {
  return `${formatDayMonth(date, now, { timeZone: zone })}, ${clockText(wall)}`;
}

/** "just now", "5 min ago", "in 3 h", "yesterday 17:40", "Dec 22, 16:20". */
export function formatRelative(value: DateInput, now?: DateInput, o?: FormatOptions): string {
  const at = read(value, o);
  if (!at) return NO_DATE;
  const current = nowOr(now);
  const diff = at.date.getTime() - current.getTime();
  const away = Math.abs(diff);
  const past = diff < 0;
  const phrase = (amount: string) => (past ? `${amount} ago` : `in ${amount}`);

  if (away < MINUTE_MS) return 'just now';
  if (away < HOUR_MS) return phrase(`${Math.floor(away / MINUTE_MS)} min`);
  const day = zonedDateKey(at.date, at.zone);
  const today = zonedDateKey(current, at.zone)!;
  if (day === today) return phrase(`${Math.floor(away / HOUR_MS)} h`);
  if (past && day === addDays(today, -1)) return `yesterday ${clockText(at.wall)}`;
  if (!past && day === addDays(today, 1)) return `tomorrow ${clockText(at.wall)}`;
  return dayAndTime(at.date, at.wall, current, at.zone);
}

/** For a moment where the clock time matters: "today 19:00", "tomorrow 06:00", "Dec 22, 16:20". */
export function formatDayTime(value: DateInput, now?: DateInput, o?: FormatOptions): string {
  const at = read(value, o);
  if (!at) return NO_DATE;
  const current = nowOr(now);
  const day = zonedDateKey(at.date, at.zone);
  const today = zonedDateKey(current, at.zone)!;
  if (day === today) return `today ${clockText(at.wall)}`;
  if (day === addDays(today, -1)) return `yesterday ${clockText(at.wall)}`;
  if (day === addDays(today, 1)) return `tomorrow ${clockText(at.wall)}`;
  return dayAndTime(at.date, at.wall, current, at.zone);
}

/** "UTC−6" (U+2212), "UTC+5:30", "UTC+0". Without `at`: now. */
export function formatOffset(zone: string, at?: DateInput): string {
  const date = at === undefined ? new Date() : toValidDate(at);
  if (!date) return NO_DATE;
  const minutes = zoneOffsetMinutes(knownZone(zone), date);
  const hours = Math.floor(Math.abs(minutes) / 60);
  const rest = Math.abs(minutes) % 60;
  return `UTC${minutes < 0 ? '\u2212' : '+'}${hours}${rest ? `:${pad(rest)}` : ''}`;
}

/** "America/Mexico_City (UTC−6)" */
export function formatZoneLabel(zone: string, at?: DateInput): string {
  const offset = formatOffset(zone, at);
  return offset === NO_DATE ? NO_DATE : `${knownZone(zone)} (${offset})`;
}

/** A `YYYY-MM-DD` day as "Dec 25, 2026" ("Dec 25" without the year), never converted. */
export function formatCalendarDay(dayKey: string, o?: { year?: boolean }): string {
  const ms = typeof dayKey === 'string' ? dayKeyMs(dayKey) : Number.NaN;
  if (Number.isNaN(ms)) return NO_DATE;
  const wall = wallClock(new Date(ms), 'UTC');
  return o?.year === false ? monthDay(wall) : fullDay(wall);
}

/** "2026-12-26", for a file name. */
export function formatFileDay(value: DateInput, o?: FormatOptions): string {
  return zonedDateKey(value, zoneOf(o)) ?? NO_DATE;
}

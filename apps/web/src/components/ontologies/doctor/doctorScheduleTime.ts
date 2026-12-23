/**
 * The schedule's times are system settings in UTC. People read them in their
 * own time zone, with the UTC time beside it because that is what an
 * administrator typed.
 */
const DAY_MS = 86_400_000;

/** The next moment a daily `HH:mm` (UTC) comes; its date decides the summer or winter time of the reader. */
export function nextDailyUtc(timeUtc: string, now: Date = new Date()): Date {
  const [h, m] = timeUtc.split(':').map(Number);
  const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m);
  return new Date(at > now.getTime() ? at : at + DAY_MS);
}

/** The next moment a weekly day (0 is Sunday) and `HH:mm` (UTC) come. */
export function nextWeeklyUtc(weekday: number, timeUtc: string, now: Date = new Date()): Date {
  const at = nextDailyUtc(timeUtc, now);
  return new Date(at.getTime() + ((weekday - at.getUTCDay() + 7) % 7) * DAY_MS);
}

const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const weekday = (d: Date, timeZone?: string) => d.toLocaleDateString(undefined, { weekday: 'long', timeZone });
const isUtc = (d: Date) => d.getTimezoneOffset() === 0;

/** "00:00 (06:00 UTC)", or "06:00 UTC" for a reader whose clock shows UTC. */
export function localAndUtc(timeUtc: string, now: Date = new Date()): string {
  const at = nextDailyUtc(timeUtc, now);
  return isUtc(at) ? `${timeUtc} UTC` : `${clock(at)} (${timeUtc} UTC)`;
}

/** "every day at 00:00 (06:00 UTC)". */
export function dailyText(timeUtc: string, now: Date = new Date()): string {
  return `every day at ${localAndUtc(timeUtc, now)}`;
}

/** "every Saturday at 20:00 (Sunday 02:00 UTC)": the day can differ in the reader's time zone. */
export function weeklyText(day: number, timeUtc: string, now: Date = new Date()): string {
  const at = nextWeeklyUtc(day, timeUtc, now);
  const local = weekday(at);
  const utc = weekday(at, 'UTC');
  if (isUtc(at)) return `every ${utc} at ${timeUtc} UTC`;
  return `every ${local} at ${clock(at)} (${local === utc ? '' : `${utc} `}${timeUtc} UTC)`;
}

/** "06:15 UTC" of a moment. */
export const utcClock = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

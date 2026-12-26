import { z } from 'zod';

/**
 * Every time zone calculation of the API (TZ.1, `docs/specs/TIME-ZONES.md`).
 * Pure, Node `Intl` only. A day is `YYYY-MM-DD`, a clock time `HH:mm`.
 * The calculations throw a `RangeError` on an unknown zone or a malformed
 * day or time: validate input with `isValidTimeZone` first.
 */

const MAX_ZONE_LENGTH = 64;
const AREA_PLACE = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Does not list `UTC`, and lists only one of an old and a new name. */
const LISTED_ZONES: ReadonlySet<string> = new Set(Intl.supportedValuesOf('timeZone'));

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClock(at: Date, zone: string): WallClock {
  const wall: WallClock = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of formatterFor(zone).formatToParts(at)) {
    if (part.type in wall) wall[part.type as keyof WallClock] = Number(part.value);
  }
  return wall;
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

function dayStartUtc(dayKey: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(dayKey) ? Date.parse(`${dayKey}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dayKey) {
    throw new RangeError('Invalid day: expected YYYY-MM-DD');
  }
  return ms;
}

/** `UTC`, a listed IANA name, or another `Area/Place` name of one of those. */
export function isValidTimeZone(zone: string): boolean {
  if (typeof zone !== 'string' || zone.length > MAX_ZONE_LENGTH) return false;
  if (zone === 'UTC' || LISTED_ZONES.has(zone)) return true;
  if (!AREA_PLACE.test(zone)) return false;
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
    return resolved === 'UTC' || LISTED_ZONES.has(resolved);
  } catch {
    return false;
  }
}

/** The calendar day of an instant in a zone. */
export function zonedDateKey(at: Date, zone: string): string {
  const { year, month, day } = wallClock(at, zone);
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

export function addDays(dayKey: string, days: number): string {
  return new Date(dayStartUtc(dayKey) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday. */
export function weekdayOf(dayKey: string): number {
  return new Date(dayStartUtc(dayKey)).getUTCDay();
}

/** Minutes the zone is ahead of UTC at an instant (west of UTC is negative). */
export function zoneOffsetMinutes(zone: string, at: Date): number {
  const { year, month, day, hour, minute, second } = wallClock(at, zone);
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / MINUTE_MS);
}

/**
 * The instant of a clock time on a day in a zone. A time that does not exist
 * (clocks go forward) moves on by the length of the gap (`skipped`); a time
 * that occurs twice (clocks go back) is its first occurrence (`repeated`).
 */
export function zonedTimeToInstant(
  dayKey: string,
  time: string,
  zone: string,
): { instant: Date; adjusted: 'none' | 'skipped' | 'repeated' } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError('Invalid time: expected HH:mm');
  // The clock time read as if the zone were UTC
  const local = dayStartUtc(dayKey) + (Number(match[1]) * 60 + Number(match[2])) * MINUTE_MS;

  // The offsets on both sides of any clock change near that time
  const before = zoneOffsetMinutes(zone, new Date(local - 2 * DAY_MS));
  const after = zoneOffsetMinutes(zone, new Date(local + 2 * DAY_MS));
  const matches = [...new Set([before, after])]
    .map((offset) => ({ offset, instant: local - offset * MINUTE_MS }))
    .filter(({ offset, instant }) => zoneOffsetMinutes(zone, new Date(instant)) === offset)
    .map(({ instant }) => instant)
    .sort((a, b) => a - b);

  if (matches.length === 0) {
    return { instant: new Date(local - before * MINUTE_MS), adjusted: 'skipped' };
  }
  return { instant: new Date(matches[0]), adjusted: matches.length > 1 ? 'repeated' : 'none' };
}

/** `Dec 26, 2026, 09:14`: English, 24-hour clock. */
export function formatZonedDateTime(at: Date, zone: string): string {
  const { year, month, day, hour, minute } = wallClock(at, zone);
  return `${MONTHS[month - 1]} ${day}, ${year}, ${pad(hour)}:${pad(minute)}`;
}

export const timeZoneSchema: z.ZodType<string> = z
  .string()
  .refine(isValidTimeZone, { message: 'Unknown time zone' });

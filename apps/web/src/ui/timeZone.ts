// The display zone and the zone math (docs/specs/TIME-ZONES.md, "The shared time
// module"). The display zone is the profile time zone, else the browser's.
import { useSyncExternalStore } from 'react';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** The API refuses a longer name. */
const MAX_ZONE_LENGTH = 64;

let preferred: string | null = null;
const listeners = new Set<() => void>();

/** One formatter per zone; `null` for a zone `Intl` refuses. */
const clocks = new Map<string, Intl.DateTimeFormat | null>();

function clockFor(zone: string): Intl.DateTimeFormat | null {
  let clock = clocks.get(zone);
  if (clock === undefined) {
    try {
      clock = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      clock = null;
    }
    clocks.set(zone, clock);
  }
  return clock;
}

/** The zone itself, or "UTC" when `Intl` does not know it. */
export function knownZone(zone: string): string {
  return zone && clockFor(zone) ? zone : 'UTC';
}

/** "UTC" when the browser gives none. */
export function browserTimeZone(): string {
  try {
    return knownZone(new Intl.DateTimeFormat().resolvedOptions().timeZone ?? '');
  } catch {
    return 'UTC';
  }
}

/** `null` or an invalid zone: the browser's zone. */
export function setPreferredTimeZone(zone: string | null): void {
  const next = zone && isValidTimeZone(zone) ? zone : null;
  if (next === preferred) return;
  preferred = next;
  listeners.forEach((listener) => listener());
}

export function getDisplayTimeZone(): string {
  return preferred ?? browserTimeZone();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The display zone; the component renders again when it changes. */
export function useDisplayTimeZone(): string {
  return useSyncExternalStore(subscribe, getDisplayTimeZone);
}

/** The zone saved in the profile, or `null` while the browser's zone is used. */
export function useSavedTimeZone(): string | null {
  return useSyncExternalStore(subscribe, () => preferred);
}

let supported: string[] | undefined;

/** `Intl.supportedValuesOf` is newer than this project's `lib`, and than some browsers. */
function supportedZones(): string[] {
  if (!supported) {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] };
    supported = intl.supportedValuesOf?.('timeZone') ?? [];
  }
  return supported;
}

/** The same rule as `apps/api/src/common/time/time-zone.ts`. */
export function isValidTimeZone(zone: string): boolean {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > MAX_ZONE_LENGTH) return false;
  if (zone === 'UTC' || supportedZones().includes(zone)) return true;
  // Another name of the form Area/Place, such as Asia/Kolkata where the list has Asia/Calcutta.
  if (!/^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/.test(zone)) return false;
  const clock = clockFor(zone);
  if (!clock) return false;
  const resolved = clock.resolvedOptions().timeZone;
  return resolved === 'UTC' || supportedZones().includes(resolved);
}

/** `Intl.supportedValuesOf`, then "UTC". */
export function listTimeZones(): string[] {
  return [...supportedZones().filter((zone) => zone !== 'UTC'), 'UTC'];
}

export type DateInput = string | number | Date | null | undefined;

export function toValidDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value instanceof Date ? value.getTime() : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** What a clock in `zone` shows at `date`. An unknown zone is read as UTC. */
export function wallClock(date: Date, zone: string): WallClock {
  const clock = clockFor(knownZone(zone))!;
  const wall: WallClock = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of clock.formatToParts(date)) {
    if (part.type in wall) wall[part.type as keyof WallClock] = Number(part.value);
  }
  return wall;
}

const pad = (n: number, length = 2) => String(n).padStart(length, '0');

/** The wall clock read as if it were UTC, in milliseconds. */
const wallMs = (w: WallClock) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);

/** The calendar day of `value` in `zone`, "2026-12-26". */
export function zonedDateKey(value: DateInput, zone: string = getDisplayTimeZone()): string | null {
  const date = toValidDate(value);
  if (!date) return null;
  const { year, month, day } = wallClock(date, zone);
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Midnight UTC of a `YYYY-MM-DD` day that exists, else `NaN`. */
export function dayKeyMs(dayKey: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return Number.NaN;
  const ms = Date.parse(`${dayKey}T00:00:00Z`);
  // "2026-02-30" rolls over to March in some engines: not a day.
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(dayKey) ? ms : Number.NaN;
}

/** Calendar arithmetic on a day; a text that is not a day is returned unchanged. */
export function addDays(dayKey: string, days: number): string {
  const ms = dayKeyMs(dayKey);
  if (Number.isNaN(ms)) return dayKey;
  return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

/** Minutes `zone` is ahead of UTC at `at` (Madrid in December: 60); 0 for an invalid instant. */
export function zoneOffsetMinutes(zone: string, at: DateInput): number {
  const date = toValidDate(at);
  if (!date) return 0;
  const toSecond = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((wallMs(wallClock(date, zone)) - toSecond) / MINUTE_MS);
}

/**
 * The instant a clock in `zone` shows `time` ("HH:mm") on `dayKey`. A time that
 * does not exist (clocks go forward) is moved by the length of the gap; a time
 * that occurs twice (clocks go back) is its first occurrence. An unreadable day
 * or time gives an invalid `Date`.
 */
export function zonedTimeToInstant(dayKey: string, time: string, zone: string): Date {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  const day = dayKeyMs(dayKey);
  if (!match || Number.isNaN(day)) return new Date(Number.NaN);
  const local = day + (Number(match[1]) * 60 + Number(match[2])) * MINUTE_MS;
  // The offsets on both sides of any clock change near this time.
  const before = zoneOffsetMinutes(zone, local - 2 * DAY_MS);
  const after = zoneOffsetMinutes(zone, local + 2 * DAY_MS);
  const matches = [before, after]
    .map((offset) => local - offset * MINUTE_MS)
    .filter((instant) => wallMs(wallClock(new Date(instant), zone)) === local);
  return new Date(matches.length > 0 ? Math.min(...matches) : local - before * MINUTE_MS);
}

/** Midnight of the day in `zone`, or the first instant after it where midnight is skipped. */
export function startOfZonedDay(dayKey: string, zone: string): Date {
  return zonedTimeToInstant(dayKey, '00:00', zone);
}

/** `from`: start of the first day (included); `to`: start of the day after the last (excluded). */
export function dayRangeInstants(
  range: { from?: string | null; to?: string | null },
  zone: string,
): { from?: string; to?: string } {
  const result: { from?: string; to?: string } = {};
  const from = range.from ? toValidDate(startOfZonedDay(range.from, zone)) : null;
  const to = range.to ? toValidDate(startOfZonedDay(addDays(range.to, 1), zone)) : null;
  if (from) result.from = from.toISOString();
  if (to) result.to = to.toISOString();
  return result;
}

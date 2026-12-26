import { addDays, weekdayOf, zonedDateKey, zonedTimeToInstant } from './time-zone';

/**
 * The slots of a schedule given as a clock time in a time zone
 * (`docs/specs/TIME-ZONES.md`, "Schedules"): one per calendar day of the zone,
 * or one per matching weekday. Pure.
 */
export interface ClockSchedule {
  /** `HH:mm` in `timeZone`. */
  time: string;
  timeZone: string;
  /** 0 = Sunday, a weekday in `timeZone`; absent: every day. */
  weekday?: number;
}

export interface ScheduleSlot {
  /** The latest slot that has passed (`now` counts). */
  since: Date;
  /** The first slot after `now`. */
  next: Date;
  /** Whether a clock change moves `next` (`skipped`) or its clock time occurs twice (`repeated`). */
  adjusted: 'none' | 'skipped' | 'repeated';
}

export function scheduleSlot({ time, timeZone, weekday }: ClockSchedule, now: Date): ScheduleSlot {
  const period = weekday === undefined ? 1 : 7;
  const at = (day: string) => zonedTimeToInstant(day, time, timeZone);
  const today = zonedDateKey(now, timeZone);
  let day = weekday === undefined ? today : addDays(today, -((weekdayOf(today) - weekday + 7) % 7));
  // The period is added to the calendar day, not as hours, so the clock time holds across a clock change
  while (at(day).instant > now) day = addDays(day, -period);
  while (at(addDays(day, period)).instant <= now) day = addDays(day, period);
  const next = at(addDays(day, period));
  return { since: at(day).instant, next: next.instant, adjusted: next.adjusted };
}

/** The `HH:mm` of an instant in UTC. */
export function utcClock(at: Date): string {
  return at.toISOString().slice(11, 16);
}

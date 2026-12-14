// The expiry preview of the Create token dialog (issue #153): what the server
// will compute for a token created now. Minutes are elapsed time; days and
// months are calendar steps on the local wall clock (the time of day is
// kept), and a month step clamps to a shorter month's last day (Jan 31 + 1
// month = Feb 28 or 29).
import type { PatDurationUnit } from '../../types/pat';

export const PAT_NAME_MAX = 100;
export const PAT_DURATION_MIN = 1;
export const PAT_DURATION_MAX = 999;

export function computePatExpiresAt(durationValue: number, durationUnit: PatDurationUnit, now: Date = new Date()): Date {
  switch (durationUnit) {
    case 'minutes':
      return new Date(now.getTime() + durationValue * 60_000);
    case 'days': {
      const d = new Date(now.getTime());
      d.setDate(d.getDate() + durationValue);
      return d;
    }
    case 'months': {
      const d = new Date(now.getTime());
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + durationValue);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(day, lastDay));
      return d;
    }
  }
}

/** "Mar 4, 2027, 9:30 AM" in the viewer's locale. */
export function formatPatDateTime(date: Date | string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date));
}

/** "Mar 4, 2027" in the viewer's locale. */
export function formatPatDate(date: Date | string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(date));
}

/** A whole number from 1 to 999, or null. */
export function parsePatDuration(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= PAT_DURATION_MIN && n <= PAT_DURATION_MAX ? n : null;
}

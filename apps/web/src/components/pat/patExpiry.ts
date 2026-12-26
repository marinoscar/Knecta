// The expiry preview of the Create token dialog (issue #153): what the server
// will compute for a token created now, with the arithmetic of
// `apps/api/src/pat/pat-expiry.ts`. Minutes are elapsed time; days and months
// are calendar steps in UTC (the UTC time of day is kept), and a month step
// clamps to a shorter month's last day (Jan 31 + 1 month = Feb 28 or 29).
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
      d.setUTCDate(d.getUTCDate() + durationValue);
      return d;
    }
    case 'months': {
      const d = new Date(now.getTime());
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + durationValue);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
      return d;
    }
  }
}

/** A whole number from 1 to 999, or null. */
export function parsePatDuration(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= PAT_DURATION_MIN && n <= PAT_DURATION_MAX ? n : null;
}

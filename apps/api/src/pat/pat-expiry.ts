import { PatDurationUnitValue } from './dto/create-pat.dto';

/**
 * Expiry of a new PAT, in plain UTC calendar arithmetic.
 *
 * - minutes: `from` + n minutes
 * - days: same UTC time of day, n calendar days later
 * - months: same UTC day and time n months later; a day the target month
 *   lacks clamps to its last day (Jan 31 + 1 month = Feb 28/29)
 */
export function computePatExpiry(from: Date, unit: PatDurationUnitValue, value: number): Date {
  switch (unit) {
    case 'minutes':
      return new Date(from.getTime() + value * 60_000);
    case 'days': {
      const d = new Date(from.getTime());
      d.setUTCDate(d.getUTCDate() + value);
      return d;
    }
    case 'months': {
      const year = from.getUTCFullYear();
      const month = from.getUTCMonth() + value;
      const day = from.getUTCDate();
      // Day 0 of the following month is the last day of the target month.
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      return new Date(
        Date.UTC(
          year,
          month,
          Math.min(day, lastDay),
          from.getUTCHours(),
          from.getUTCMinutes(),
          from.getUTCSeconds(),
          from.getUTCMilliseconds(),
        ),
      );
    }
    default: {
      const never: never = unit;
      throw new Error(`Unknown duration unit: ${String(never)}`);
    }
  }
}

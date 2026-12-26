/** UTC days as the API writes them: `YYYY-MM-DD`, so they compare as text. */

const DAY_MS = 86_400_000;

/** The UTC day of a time, or of `ai_usage_events.usage_date`. */
export function usageDayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return usageDayOf(new Date(Date.parse(day) + days * DAY_MS));
}

/** The number of days of a period, both ends included. */
export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
}

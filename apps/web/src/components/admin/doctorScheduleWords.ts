// Words shared by the two places that show the check-up schedule.

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Madrid" for "Europe/Madrid", "Buenos Aires" for "America/Argentina/Buenos_Aires". */
export function placeName(zone: string): string {
  return zone.slice(zone.lastIndexOf('/') + 1).replace(/_/g, ' ');
}

/** The weekday (0 is Sunday) of a `YYYY-MM-DD` day. */
export function weekdayOfKey(dayKey: string): number {
  return new Date(`${dayKey}T00:00:00Z`).getUTCDay();
}

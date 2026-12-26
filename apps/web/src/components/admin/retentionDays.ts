// How long a technical record is kept, as the settings store it in days:
// `dataAgent.diagnostics.retentionDays` and `semanticModel.traces.retentionDays`,
// and question usage (`dataAgent.usage.retentionDays`). The ranges follow `settings.schema.ts` in apps/api/src/common/schemas, which also checks it on save.

/** The error for the retention days, or null: 0 (keep everything) or 7-3650. */
export function retentionDaysError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 7 && n <= 3650));
  return ok ? null : '0 to keep everything, or a whole number from 7 to 3650';
}

/** The error for the days question usage is kept, or null: 30-3650. "Always" (0) is a choice of its own there. */
export function usageDaysError(text: string): string | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= 30 && n <= 3650 ? null : 'A whole number from 30 to 3650';
}

/** Whether `next` days keep less than `current` days do; 0 keeps everything. */
export function shortensHistory(current: number, next: number): boolean {
  const kept = (days: number) => (days === 0 ? Infinity : days);
  return kept(next) < kept(current);
}

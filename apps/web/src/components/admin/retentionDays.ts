// How long a technical record is kept, as the settings store it in days:
// `dataAgent.diagnostics.retentionDays` and `semanticModel.traces.retentionDays`.
// The range follows `settings.schema.ts` in apps/api/src/common/schemas, which also checks it on save.

/** The error for the retention days, or null: 0 (keep everything) or 7-3650. */
export function retentionDaysError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 7 && n <= 3650));
  return ok ? null : '0 to keep everything, or a whole number from 7 to 3650';
}

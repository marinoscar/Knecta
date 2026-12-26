// The limits and defaults of change history (epic #1146), once for the web. They
// follow the `changeHistory` block of apps/api/src/common/schemas/settings.schema.ts,
// which also checks them on save.
import type { ChangeHistorySystemSettings } from '../types';
import { parseWholeNumber } from './aiUsageLimits';

export const CHANGE_HISTORY_DEFAULTS: ChangeHistorySystemSettings = { retentionDays: 365, fullCopyEvery: 25 };

/** Or 0, which keeps everything. */
export const HISTORY_RETENTION_RANGE = { min: 30, max: 3650 };
export const FULL_COPY_RANGE = { min: 5, max: 200 };

const within = (n: number | null, { min, max }: { min: number; max: number }) => n !== null && n >= min && n <= max;

/** The error for the days history is kept, or null. */
export function historyRetentionError(text: string): string | null {
  const n = parseWholeNumber(text);
  const { min, max } = HISTORY_RETENTION_RANGE;
  return n === 0 || within(n, HISTORY_RETENTION_RANGE) ? null : `0 to keep everything, or a whole number from ${min} to ${max.toLocaleString()}`;
}

export function fullCopyError(text: string): string | null {
  return within(parseWholeNumber(text), FULL_COPY_RANGE) ? null : `A whole number from ${FULL_COPY_RANGE.min} to ${FULL_COPY_RANGE.max}`;
}

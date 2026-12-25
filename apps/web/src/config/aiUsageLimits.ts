// The limits and defaults of token budgets and usage retention (epic #984), once for
// the web. They follow the `aiUsage` constants and `traceRetentionDaysSchema` of
// apps/api/src/common/schemas/settings.schema.ts, and the cap of a person in
// apps/api/src/users/dto/update-user.dto.ts; the API also checks them on save.
import type { AiUsageSystemSettings } from '../types';

export const AI_USAGE_DEFAULTS: AiUsageSystemSettings = { defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 };

/** The default cap and the cap of one person. */
export const DAILY_TOKEN_CAP_RANGE = { min: 1_000, max: 2_000_000_000 };
export const WARN_AT_PERCENT_RANGE = { min: 50, max: 95 };
/** Or 0, which keeps everything. */
export const RETENTION_DAYS_RANGE = { min: 7, max: 3650 };

/** A token count with thousands separators: "2,000,000". */
export const formatTokens = (n: number): string => n.toLocaleString('en-US');

/** The whole number in `text`, typed plain or pasted with thousands separators; null when it is not one. */
export function parseWholeNumber(text: string): number | null {
  const t = text.trim();
  return /^\d+$/.test(t) || /^\d{1,3}(,\d{3})+$/.test(t) ? Number(t.replace(/,/g, '')) : null;
}

const within = (n: number | null, { min, max }: { min: number; max: number }) => n !== null && n >= min && n <= max;

/** The error for a daily cap, or null; empty means no limit. */
export function dailyTokenCapError(text: string): string | null {
  if (text.trim() === '' || within(parseWholeNumber(text), DAILY_TOKEN_CAP_RANGE)) return null;
  return `Empty for no limit, or a whole number from ${formatTokens(DAILY_TOKEN_CAP_RANGE.min)} to ${formatTokens(DAILY_TOKEN_CAP_RANGE.max)}`;
}

export function warnAtPercentError(text: string): string | null {
  return within(parseWholeNumber(text), WARN_AT_PERCENT_RANGE) ? null : `A whole number from ${WARN_AT_PERCENT_RANGE.min} to ${WARN_AT_PERCENT_RANGE.max}`;
}

export function usageRetentionError(text: string): string | null {
  const n = parseWholeNumber(text);
  return n === 0 || within(n, RETENTION_DAYS_RANGE) ? null : `0 to keep everything, or a whole number from ${RETENTION_DAYS_RANGE.min} to ${RETENTION_DAYS_RANGE.max}`;
}

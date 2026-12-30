// AI usage and token budgets (epic #984): the shapes of `/api/ai-usage/*`.
// Tokens only: nothing here is money.

/** `none`: no cap applies to the person. */
export type TokenBudgetState = 'none' | 'ok' | 'warning' | 'reached';

/** `GET /ai-usage/me/budget` and `GET /ai-usage/users/:userId/budget`. */
export interface TokenBudget {
  /** The effective cap: the person's own, else the default; null without one. */
  limit: number | null;
  source: 'user' | 'default' | 'none';
  /** Tokens counted today (UTC). */
  used: number;
  /** Null without a limit. */
  remaining: number | null;
  /** The next 00:00:00 UTC, ISO. */
  resetsAt: string;
  warnAtPercent: number;
  state: TokenBudgetState;
}

/** The five token types never overlap; their sum is `totalTokens`. */
export interface UsageTokens {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  embeddingTokens: number;
  totalTokens: number;
}

export interface UsageTotals extends UsageTokens {
  calls: number;
}

/** A UTC day (`YYYY-MM-DD`). */
export interface UsageDay extends UsageTotals {
  date: string;
}

export interface UsageFeatureRow {
  /** A code of the spec's "Features". */
  feature: string;
  calls: number;
  totalTokens: number;
  countsTowardCap: boolean;
}

export interface UsageModelRow {
  provider: string;
  /** The name at the provider, as recorded with each call. */
  model: string;
  /** The display name of the one registered model these calls match (MDL.9, #1395); null when none or several match. */
  displayName?: string | null;
  /** The name of its provider; null with `displayName`. */
  providerName?: string | null;
  kind: 'chat' | 'embedding';
  calls: number;
  totalTokens: number;
}

/** What the administrator's and the person's own summary share. */
export interface UsageFigures {
  from: string;
  to: string;
  /** The day of the oldest usage row in the ledger when `from` is before it, else null. The same for everyone. */
  historyStartsOn: string | null;
  totals: UsageTotals;
  /** The period of the same length right before `from`. */
  previousTotalTokens: number;
  /** Every day of the period, days without usage included. */
  byDay: UsageDay[];
  /** Largest first. */
  byFeature: UsageFeatureRow[];
  /** Largest first. */
  byModel: UsageModelRow[];
}

export interface UsagePerson {
  userId: string;
  email: string;
  displayName: string | null;
  budget: TokenBudget;
  daysAtCap: number;
}

/** `GET /ai-usage/summary`. */
export interface UsageSummary extends UsageFigures {
  activeUsers: number;
  totalUsers: number;
  capsToday: { reached: number; warning: number };
  /** Set only with `userId`. */
  person: UsagePerson | null;
}

/** `GET /ai-usage/me`: the caller only. */
export interface MyUsage extends UsageFigures {
  budget: TokenBudget;
}

/** One row of `GET /ai-usage/users`; all three ids null for calls without a person. */
export interface UsageUserRow extends UsageTotals {
  userId: string | null;
  email: string | null;
  displayName: string | null;
  today: { used: number; limit: number | null; state: TokenBudgetState };
}

export interface UsageUsersPage {
  items: UsageUserRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UsageFilters {
  /** UTC days (`YYYY-MM-DD`), both included. */
  from?: string;
  to?: string;
  userId?: string;
  feature?: string;
  model?: string;
}

export type UsageExportDetail = 'daily' | 'daily_feature_model' | 'calls';
export type UsageExportFormat = 'csv' | 'json';

export interface UsageExportFile {
  blob: Blob;
  filename: string;
  truncated: boolean;
  /** Rows in the file; null when the header is missing. */
  count: number | null;
  /** Rows that matched; null when the header is missing. */
  total: number | null;
}

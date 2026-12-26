/** Daily token caps as pure functions, for one person or for many at once (#991). A day is a UTC day. */

export type TokenBudgetState = 'none' | 'ok' | 'warning' | 'reached';

export interface EffectiveCap {
  limit: number | null;
  source: 'user' | 'default' | 'none';
}

export interface TokenBudget extends EffectiveCap {
  /** Tokens counted toward the cap today. */
  used: number;
  /** Null without a limit. */
  remaining: number | null;
  /** The next 00:00:00 UTC, ISO. */
  resetsAt: string;
  warnAtPercent: number;
  state: TokenBudgetState;
}

/** The person's own cap; without one, the default; without that, no limit. */
export function effectiveCap(own: number | null | undefined, defaultCap: number | null | undefined): EffectiveCap {
  if (own != null) return { limit: own, source: 'user' };
  if (defaultCap != null) return { limit: defaultCap, source: 'default' };
  return { limit: null, source: 'none' };
}

export function budgetState(used: number, limit: number | null, warnAtPercent: number): TokenBudgetState {
  if (limit === null) return 'none';
  if (used >= limit) return 'reached';
  return used * 100 >= limit * warnAtPercent ? 'warning' : 'ok';
}

/** The current UTC day as `ai_usage_events.usage_date` holds it. */
export function utcToday(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** When the count starts again. */
export function nextUtcMidnight(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export function tokenBudget(cap: EffectiveCap, used: number, warnAtPercent: number, now = new Date()): TokenBudget {
  return {
    limit: cap.limit,
    source: cap.source,
    used,
    remaining: cap.limit === null ? null : Math.max(0, cap.limit - used),
    resetsAt: nextUtcMidnight(now).toISOString(),
    warnAtPercent,
    state: budgetState(used, cap.limit, warnAtPercent),
  };
}

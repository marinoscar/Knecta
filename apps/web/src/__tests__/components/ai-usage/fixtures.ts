// Shared figures of the AI usage tests. Invented people.
import type { TokenBudget, UsageSummary, UsageTotals } from '../../../types/aiUsage';

export const totalsOf = (inputTokens: number, cachedInputTokens: number, outputTokens: number, reasoningTokens: number, embeddingTokens: number, calls: number): UsageTotals => ({
  inputTokens,
  cachedInputTokens,
  outputTokens,
  reasoningTokens,
  embeddingTokens,
  totalTokens: inputTokens + cachedInputTokens + outputTokens + reasoningTokens + embeddingTokens,
  calls,
});

export const budgetOf = (over: Partial<TokenBudget> = {}): TokenBudget => ({
  limit: null,
  source: 'none',
  used: 0,
  remaining: null,
  resetsAt: '2026-12-26T00:00:00.000Z',
  warnAtPercent: 80,
  state: 'none',
  ...over,
});

const totals = totalsOf(4_000_000, 3_000_000, 2_000_000, 500_000, 500_000, 2000);

export const summaryOf = (over: Partial<UsageSummary> = {}): UsageSummary => ({
  from: '2026-12-24',
  to: '2026-12-25',
  historyStartsOn: null,
  totals,
  previousTotalTokens: 8_000_000,
  byDay: [
    { date: '2026-12-24', ...totalsOf(1_000_000, 1_000_000, 1_000_000, 250_000, 250_000, 900) },
    { date: '2026-12-25', ...totalsOf(3_000_000, 2_000_000, 1_000_000, 250_000, 250_000, 1100) },
  ],
  byFeature: [
    { feature: 'data_agent', calls: 1500, totalTokens: 8_000_000, countsTowardCap: true },
    { feature: 'benchmarks', calls: 500, totalTokens: 2_000_000, countsTowardCap: false },
  ],
  byModel: [
    { provider: 'anthropic', model: 'claude-sonnet-5-6', kind: 'chat', calls: 1200, totalTokens: 9_500_000 },
    { provider: 'openai', model: 'text-embedding-3-large', kind: 'embedding', calls: 800, totalTokens: 500_000 },
  ],
  activeUsers: 2,
  totalUsers: 5,
  capsToday: { reached: 1, warning: 3 },
  person: null,
  ...over,
});

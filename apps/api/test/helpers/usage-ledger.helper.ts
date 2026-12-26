import { usageDayOf } from '../../src/ai-usage/usage-day';

export interface LedgerRow {
  usageDate: Date;
  userId: string | null;
  feature: string;
  kind: string;
  provider: string;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  embeddingTokens: number;
  totalTokens: number;
  countsTowardCap: boolean;
}

type Tokens = Partial<Pick<LedgerRow, 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningTokens' | 'embeddingTokens'>>;

/** One usage row; its total is the sum of its token types. */
export function usageRow(day: string, userId: string | null, tokens: Tokens, rest: Partial<LedgerRow> = {}): LedgerRow {
  const types = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, embeddingTokens: 0, ...tokens };
  return {
    usageDate: new Date(day), userId, feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'gpt-5-mini', ...types,
    totalTokens: Object.values(types).reduce((a, b) => a + b, 0), countsTowardCap: userId !== null, ...rest,
  };
}

/** Whether a row fits a Prisma `where` of the kinds the statistics use. An unknown condition throws. */
function fits(row: any, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'AND') return condition.every((part: any) => fits(row, part));
    const plain = (v: any) => (v instanceof Date ? usageDayOf(v) : v);
    const value = plain(row[key]);
    if (condition === null || condition instanceof Date || typeof condition !== 'object') return value === plain(condition);
    return Object.entries<any>(condition).every(([operator, operand]) => {
      if (operator === 'gte') return value >= plain(operand);
      if (operator === 'lte') return value <= plain(operand);
      if (operator === 'in') return operand.includes(value);
      if (operator === 'not') return value !== operand;
      throw new Error(`The test ledger does not know ${key}.${operator}`);
    });
  });
}

const summed = (rows: LedgerRow[], fields: object = {}) =>
  Object.fromEntries(Object.keys(fields).map((field) => [field, rows.length ? rows.reduce((sum, row: any) => sum + row[field], 0) : null]));

/** Lets the mocked `prisma.aiUsageEvent` answer from `rows` as PostgreSQL does. */
export function mockUsageLedger(aiUsageEvent: any, rows: LedgerRow[]): void {
  aiUsageEvent.aggregate.mockImplementation(async ({ where, _sum }: any) => ({ _sum: summed(rows.filter((row) => fits(row, where)), _sum) }));
  aiUsageEvent.findFirst.mockImplementation(async () => [...rows].sort((a, b) => +a.usageDate - +b.usageDate)[0] ?? null);
  aiUsageEvent.groupBy.mockImplementation(async ({ by, where, _sum }: any) => {
    const groups = new Map<string, LedgerRow[]>();
    for (const row of rows.filter((r) => fits(r, where))) {
      const key = JSON.stringify(by.map((field: string) => (row as any)[field]));
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.values()].map((group) => ({
      ...Object.fromEntries(by.map((field: string) => [field, (group[0] as any)[field]])),
      _count: { _all: group.length },
      _sum: summed(group, _sum),
    }));
  });
}

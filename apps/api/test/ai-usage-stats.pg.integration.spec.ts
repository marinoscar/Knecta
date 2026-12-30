/**
 * #992 against a real PostgreSQL: the usage statistics over 10,000 rows,
 * compared with sums made in the test, the indexes the queries use and how
 * long they take.
 *
 * Opt-in: runs with SEMANTIC_AUTHORING_IT=1. The connection comes from the
 * AUTH_E2E_PG_* variables; the user needs CREATEDB: the spec creates, migrates
 * and drops a database of its own.
 *
 *   SEMANTIC_AUTHORING_IT=1 npx jest --config ./test/jest.config.js ai-usage-stats.pg -w 1
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { AI_FEATURES, featureCountsTowardCap } from '../src/ai-usage/ai-usage-features';
import { AiUsageStatsService } from '../src/ai-usage/ai-usage-stats.service';
import { aiUsageSummaryQuerySchema } from '../src/ai-usage/dto/ai-usage-query.dto';
import { TokenBudgetService } from '../src/ai-usage/token-budget.service';
import { addDays, usageDayOf } from '../src/ai-usage/usage-day';
import { ModelNamesService } from '../src/llm/model-names.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, pgSettings } from './helpers/auth-pg.helper';
import { usageRow, type LedgerRow } from './helpers/usage-ledger.helper';

const describeIfDb = process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DB = 'knecta_992_usage_statistics';
const ROWS = 10_000;
const DAYS = 400;
const PEOPLE = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const MODELS = [
  { provider: 'openai', model: 'gpt-5', kind: 'chat' },
  { provider: 'openai', model: 'gpt-5-mini', kind: 'chat' },
  { provider: 'anthropic', model: 'claude-sonnet-4-5', kind: 'chat' },
  { provider: 'openai', model: 'text-embedding-3-small', kind: 'embedding' },
];

describeIfDb('AI usage statistics on PostgreSQL (#992)', () => {
  jest.setTimeout(180_000);
  const today = usageDayOf(new Date());
  let prisma: PrismaClient;
  let budgets: TokenBudgetService;
  let stats: AiUsageStatsService;
  let rows: LedgerRow[];

  const insert = (added: LedgerRow[]) =>
    prisma.aiUsageEvent.createMany({ data: added.map((row) => ({ ...row, occurredAt: new Date(+row.usageDate + 43_200_000) })) });
  const between = (from: string, to: string) => rows.filter((row) => usageDayOf(row.usageDate) >= from && usageDayOf(row.usageDate) <= to);
  const total = (some: LedgerRow[]) => some.reduce((sum, row) => sum + row.totalTokens, 0);

  /** The reads of the ledger by a full scan and by an index while `work` runs. */
  const scansOf = async (work: () => Promise<unknown>) => {
    const read = async () => {
      await prisma.$executeRaw`SELECT pg_stat_force_next_flush()`;
      const [scans] = await prisma.$queryRaw<{ full: number; index: number }[]>`
        SELECT seq_scan::int AS full, idx_scan::int AS index FROM pg_stat_user_tables WHERE relname = 'ai_usage_events'`;
      return scans;
    };
    const before = await read();
    await work();
    const after = await read();
    return { full: after.full - before.full, index: after.index - before.index };
  };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    const { host, port, user, password } = pgSettings;
    // One connection, so its own scans are counted before the next read of them
    prisma = new PrismaClient({ datasources: { db: { url: `postgresql://${user}:${password}@${host}:${port}/${DB}?connection_limit=1` } } });
    const settings = new SystemSettingsService(prisma as unknown as PrismaService);
    budgets = new TokenBudgetService(prisma as unknown as PrismaService, settings);
    stats = new AiUsageStatsService(prisma as unknown as PrismaService, settings, budgets, new ModelNamesService(prisma as unknown as PrismaService));

    await prisma.user.createMany({
      data: PEOPLE.map((id, i) => ({ id, email: `persona${i}@example.com`, dailyTokenCap: i % 2 === 0 ? 1_000 + 250 * i : null, isActive: i !== 1 })),
    });
    // The same rows in every run
    let seed = 992;
    const below = (n: number) => Math.floor(((seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647) * n);
    rows = Array.from({ length: ROWS }, () => {
      const feature = AI_FEATURES[below(AI_FEATURES.length)];
      const model = MODELS[below(MODELS.length)];
      const userId = below(50) === 0 ? null : PEOPLE[below(PEOPLE.length)];
      const tokens =
        model.kind === 'embedding'
          ? { embeddingTokens: below(900) }
          : { inputTokens: below(5_000), cachedInputTokens: below(700), outputTokens: below(1_100), reasoningTokens: below(300) };
      const countsTowardCap = userId !== null && featureCountsTowardCap(feature);
      return usageRow(addDays(today, -below(DAYS)), userId, tokens, { ...model, feature, countsTowardCap });
    });
    await insert(rows);
    await prisma.$executeRaw`VACUUM ANALYZE ai_usage_events`;
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  it('adds up 10,000 rows as the rows themselves do', async () => {
    const from = addDays(today, -365);
    const summary = await stats.getSummary({ from, to: today });
    const period = between(from, today);
    expect(summary.totals).toMatchObject({ calls: period.length, totalTokens: total(period) });
    expect(summary.previousTotalTokens).toBe(total(between(addDays(from, -366), addDays(from, -1))));
    expect(summary.historyStartsOn).toBeNull();
    expect((await stats.getSummary({ from: addDays(today, -500), to: addDays(today, -300) })).historyStartsOn).toBe(addDays(today, 1 - DAYS));
    expect([summary.activeUsers, summary.totalUsers]).toEqual([PEOPLE.length, PEOPLE.length - 1]);
    expect(summary.byDay).toHaveLength(366);
    for (const day of summary.byDay) expect(day.totalTokens).toBe(total(between(day.date, day.date)));
    for (const { feature, totalTokens } of summary.byFeature) expect(totalTokens).toBe(total(period.filter((row) => row.feature === feature)));
    for (const { model, totalTokens } of summary.byModel) expect(totalTokens).toBe(total(period.filter((row) => row.model === model)));

    const { items, ...page } = await stats.getUsers({ from, to: today, page: 1, pageSize: 100 });
    expect(page).toEqual({ total: 41, page: 1, pageSize: 100, totalPages: 1 });
    for (const { userId, totalTokens } of items) expect(totalTokens).toBe(total(period.filter((row) => row.userId === userId)));
    expect(items[40].userId).toBeNull();
    const sorted = items.slice(0, 40).map((item) => item.totalTokens);
    expect(sorted).toEqual([...sorted].sort((a, b) => b - a));
  });

  it('counts the caps of today as TokenBudgetService does', async () => {
    const all = await Promise.all(PEOPLE.map((id) => budgets.getBudget(id)));
    const count = (state: string) => all.filter((budget) => budget.state === state).length;
    expect(count('reached')).toBeGreaterThan(0);
    const { capsToday } = await stats.getSummary({ from: today, to: today });
    expect(capsToday).toEqual({ reached: count('reached'), warning: count('warning') });
    for (const { userId, today: now } of (await stats.getUsers({ from: today, to: today, page: 1, pageSize: 100 })).items) {
      if (!userId) continue;
      const { used, limit, state } = all[PEOPLE.indexOf(userId)];
      expect(now).toEqual({ used, limit, state });
    }
  });

  it('reads the usage of 30 days by an index, never the whole table, and is quick', async () => {
    const period = { from: addDays(today, -29), to: today };
    const times: Record<string, number> = {};
    for (const [name, work] of Object.entries({
      summary: () => stats.getSummary(period),
      'summary of one person': () => stats.getSummary({ ...period, userId: PEOPLE[4] }),
      users: () => stats.getUsers({ ...period, page: 1, pageSize: 25 }),
      me: () => stats.getOwnUsage(PEOPLE[4], period),
    })) {
      const scans = await scansOf(async () => {
        const start = performance.now();
        await work();
        times[name] = Math.round((performance.now() - start) * 10) / 10;
      });
      expect([name, scans.full]).toEqual([name, 0]);
      expect(scans.index).toBeGreaterThan(0);
    }
    const start = performance.now();
    await stats.getSummary({ from: addDays(today, -365), to: today });
    times['summary of 366 days'] = Math.round((performance.now() - start) * 10) / 10;
    process.stdout.write(`AI usage statistics over ${ROWS} rows, ms: ${JSON.stringify(times)}\n`);
    for (const time of Object.values(times)) expect(time).toBeLessThan(2_000);
  });

  it('answers sums larger than an integer column holds as plain numbers', async () => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, email: `${id}@example.com` } });
    await insert([1, 2, 3].map(() => usageRow(today, id, { inputTokens: 2_000_000_000 })));
    const own = await stats.getOwnUsage(id, { from: today, to: today });
    expect(own.totals).toMatchObject({ calls: 3, inputTokens: 6_000_000_000, totalTokens: 6_000_000_000 });
    expect(own.budget.used).toBe(6_000_000_000);
    expect((await stats.getUsers({ from: today, to: today, page: 1, pageSize: 1 })).items[0]).toMatchObject({ userId: id, totalTokens: 6_000_000_000 });
    expect(JSON.parse(JSON.stringify(own))).toEqual(own);
  });

  it('answers the first and the last period a query takes', async () => {
    for (const day of ['2000-01-01', '9999-12-31']) {
      const { from, to } = aiUsageSummaryQuerySchema.parse({ from: day, to: day });
      expect(await stats.getSummary({ from, to })).toMatchObject({ totals: { calls: 0 }, previousTotalTokens: 0 });
    }
  });
});

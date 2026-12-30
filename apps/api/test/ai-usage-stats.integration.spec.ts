import request from 'supertest';
import { AiUsageStatsService } from '../src/ai-usage/ai-usage-stats.service';
import { addDays, usageDayOf } from '../src/ai-usage/usage-day';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockViewerUser } from './helpers/auth-mock.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { mockUsageLedger, usageRow, type LedgerRow } from './helpers/usage-ledger.helper';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';

const db = prismaMock as any;
const UNKNOWN = '123e4567-e89b-42d3-a456-426614174999';
const LUCIA = '123e4567-e89b-42d3-a456-426614174001';
const MATEO = '123e4567-e89b-42d3-a456-426614174002';
const XIMENA = '123e4567-e89b-42d3-a456-426614174003';

const TOKEN_TYPES = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'embeddingTokens'];

/** Every object with `totalTokens` and token types anywhere in a response. */
function totalsIn(value: any): any[] {
  if (!value || typeof value !== 'object') return [];
  return [...('inputTokens' in value ? [value] : []), ...Object.values(value).flatMap(totalsIn)];
}

function expectTypesAddUp(value: unknown, atLeast: number) {
  const found = totalsIn(value);
  expect(found.length).toBeGreaterThanOrEqual(atLeast);
  for (const totals of found) expect(TOKEN_TYPES.reduce((sum, type) => sum + totals[type], 0)).toBe(totals.totalTokens);
}

/** The usage statistics through the HTTP API (#992). */
describe('AI usage statistics (integration)', () => {
  let context: TestContext;
  let today: string;
  let admin: string;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  }, 60_000);
  afterAll(() => closeTestApp(context));

  const get = (path: string, token: string, status = 200) =>
    request(context.app.getHttpServer()).get(`/api/ai-usage/${path}`).set(authHeader(token)).expect(status);
  const data = async (path: string, token = admin) => (await get(path, token)).body.data;

  /** People, what they used and the stored settings. */
  const given = (rows: LedgerRow[], caps: Record<string, number | null> = {}, aiUsage: object = {}) => {
    const person = (id: string, name: string, email: string) =>
      prismaRow('User', { id, email, displayName: null, providerDisplayName: name, dailyTokenCap: caps[id] ?? null });
    const people = [
      person(LUCIA, 'Lucía Fernández', 'lucia.fernandez@example.com'),
      person(MATEO, 'Mateo Vargas', 'mateo.vargas@example.com'),
      person(XIMENA, 'Ximena Rojas', 'ximena.rojas@example.com'),
    ];
    const signedIn = db.user.findUnique.getMockImplementation();
    const byId = async (args: any) => people.find(({ id }) => id === args.where.id) ?? signedIn?.(args) ?? null;
    db.user.findUnique.mockImplementation(byId);
    db.user.findUniqueOrThrow.mockImplementation(byId);
    db.user.findMany.mockImplementation(async ({ where }: any) => people.filter(({ id }) => where.id.in.includes(id)));
    db.user.count.mockResolvedValue(people.length);
    db.systemSettings.findUnique.mockResolvedValue(prismaRow('SystemSettings', { value: { ...DEFAULT_SYSTEM_SETTINGS, aiUsage } }));
    mockUsageLedger(db.aiUsageEvent, rows);
  };

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    today = usageDayOf(new Date());
    admin = (await createMockAdminUser(context)).accessToken;
  });

  it('summary: totals, the period before, each day, features, models, people and history', async () => {
    const claude = { provider: 'anthropic', model: 'claude-sonnet-4-5' };
    db.llmProvider.findMany.mockResolvedValue([
      { type: 'openai', name: 'Main account', encryptedConfig: '', models: [
        { id: UNKNOWN, model: 'gpt-5-mini', name: 'Fast model', steps: null },
        // An embedding model is not a registered model, whatever its name
        { id: LUCIA, model: 'text-embedding-3-small', name: 'Odd one', steps: null },
      ] },
    ]);
    given([
      usageRow(addDays(today, -40), LUCIA, { inputTokens: 70 }),
      usageRow(addDays(today, -7), MATEO, { inputTokens: 5 }),
      usageRow(addDays(today, -6), LUCIA, { inputTokens: 100, cachedInputTokens: 50, outputTokens: 30, reasoningTokens: 20 }, claude),
      usageRow(today, LUCIA, { inputTokens: 10 }),
      usageRow(today, MATEO, { embeddingTokens: 7 }, { feature: 'business_search', kind: 'embedding', model: 'text-embedding-3-small' }),
      usageRow(today, MATEO, { outputTokens: 500 }, { feature: 'benchmarks', countsTowardCap: false }),
      usageRow(today, null, { inputTokens: 1 }, { feature: 'unattributed' }),
    ]);
    const from = addDays(today, -6);
    const summary = await data(`summary?from=${from}&to=${today}`);
    expect(summary).toMatchObject({
      from,
      to: today,
      historyStartsOn: null,
      totals: { calls: 5, inputTokens: 111, cachedInputTokens: 50, outputTokens: 530, reasoningTokens: 20, embeddingTokens: 7, totalTokens: 718 },
      previousTotalTokens: 5,
      activeUsers: 2,
      totalUsers: 3,
      capsToday: { reached: 0, warning: 0 },
      person: null,
    });
    expect(db.user.count).toHaveBeenCalledWith({ where: { isActive: true } });
    expect(summary.byDay.map((day: any) => [day.date, day.calls, day.totalTokens])).toEqual([
      [from, 1, 200],
      ...[-5, -4, -3, -2, -1].map((n) => [addDays(today, n), 0, 0]),
      [today, 4, 518],
    ]);
    expect(summary.byFeature).toEqual([
      { feature: 'benchmarks', calls: 1, totalTokens: 500, countsTowardCap: false },
      { feature: 'data_agent', calls: 2, totalTokens: 210, countsTowardCap: true },
      { feature: 'business_search', calls: 1, totalTokens: 7, countsTowardCap: true },
      { feature: 'unattributed', calls: 1, totalTokens: 1, countsTowardCap: false },
    ]);
    expect(summary.byModel).toEqual([
      { provider: 'openai', model: 'gpt-5-mini', kind: 'chat', calls: 3, totalTokens: 511, displayName: 'Fast model', providerName: 'Main account' },
      { ...claude, kind: 'chat', calls: 1, totalTokens: 200, displayName: null, providerName: null },
      { provider: 'openai', model: 'text-embedding-3-small', kind: 'embedding', calls: 1, totalTokens: 7, displayName: null, providerName: null },
    ]);
    expectTypesAddUp(summary, 2);
    // Lucía, Mateo and the calls of nobody
    expectTypesAddUp((await data(`users?from=${from}&to=${today}`)).items, 3);

    expect((await data('summary')).byDay).toHaveLength(30);
    expect((await data(`summary?from=${addDays(today, -41)}`)).historyStartsOn).toBe(addDays(today, -40));
    expect((await data(`summary?from=${addDays(today, -40)}`)).historyStartsOn).toBeNull();
  });

  it('an empty ledger has zeros and no history', async () => {
    given([]);
    expect(await data('summary')).toMatchObject({ historyStartsOn: null, totals: { calls: 0, totalTokens: 0 }, previousTotalTokens: 0, activeUsers: 0, byFeature: [], byModel: [] });
    expect(await data('users')).toEqual({ items: [], total: 0, page: 1, pageSize: 25, totalPages: 0 });
  });

  it('filters by person, feature and model, alone and together, in the period before too', async () => {
    const rows: LedgerRow[] = [];
    let tokens = 1;
    for (const day of [today, addDays(today, -1)]) {
      for (const userId of [LUCIA, MATEO]) {
        for (const feature of ['data_agent', 'deep_research']) {
          for (const model of ['gpt-5', 'gpt-5-mini']) rows.push(usageRow(day, userId, { inputTokens: (tokens *= 2) }, { feature, model }));
        }
      }
    }
    given(rows);
    for (const filter of [
      { userId: LUCIA },
      { feature: 'deep_research' },
      { model: 'gpt-5' },
      { userId: MATEO, feature: 'data_agent' },
      { userId: MATEO, feature: 'data_agent', model: 'gpt-5-mini' },
      { model: 'gpt' },
    ]) {
      const total = (day: string) =>
        rows
          .filter((row: any) => usageDayOf(row.usageDate) === day && Object.entries(filter).every(([key, value]) => row[key] === value))
          .reduce((sum, row) => sum + row.totalTokens, 0);
      const summary = await data(`summary?${new URLSearchParams({ from: today, to: today, ...filter })}`);
      expect([filter, summary.totals.totalTokens, summary.previousTotalTokens]).toEqual([filter, total(today), total(addDays(today, -1))]);
    }
    const { items } = await data(`users?from=${today}&feature=deep_research&model=gpt-5&userId=${LUCIA}`);
    expect(items.map((item: any) => [item.userId, item.calls])).toEqual([[MATEO, 1], [LUCIA, 1]]);
  });

  it('one person: their budget and the days at their cap, whatever feature is asked for', async () => {
    const yesterday = addDays(today, -1);
    given(
      [
        usageRow(addDays(today, -2), LUCIA, { inputTokens: 999 }),
        usageRow(yesterday, LUCIA, { inputTokens: 600 }),
        usageRow(yesterday, LUCIA, { inputTokens: 400 }, { feature: 'deep_research' }),
        usageRow(today, LUCIA, { inputTokens: 5_000 }, { feature: 'benchmarks', countsTowardCap: false }),
      ],
      { [LUCIA]: 1_000 },
    );
    const { person, activeUsers } = await data(`summary?userId=${LUCIA}&feature=deep_research`);
    expect(person).toMatchObject({ userId: LUCIA, email: 'lucia.fernandez@example.com', displayName: 'Lucía Fernández', daysAtCap: 1 });
    expect(person.budget).toEqual((await data(`users/${LUCIA}/budget`)));
    expect(activeUsers).toBe(1);
    given([usageRow(today, LUCIA, { inputTokens: 5_000 })]);
    expect((await data(`summary?userId=${LUCIA}`)).person).toMatchObject({ daysAtCap: 0, budget: { state: 'none' } });
    await get(`summary?userId=${UNKNOWN}`, admin, 404);
  });

  it("today's state is the one of the budget, with an own cap, the default cap and none", async () => {
    const rows = [
      usageRow(today, LUCIA, { inputTokens: 1_000 }),
      usageRow(today, MATEO, { inputTokens: 1_700 }),
      usageRow(today, MATEO, { inputTokens: 9_000 }, { feature: 'benchmarks', countsTowardCap: false }),
      usageRow(today, null, { inputTokens: 50_000 }, { feature: 'unattributed' }),
    ];
    for (const { caps, settings, expected } of [
      { caps: { [LUCIA]: 1_000 }, settings: { defaultDailyTokenCap: 2_000 }, expected: { reached: 1, warning: 1 } },
      { caps: {}, settings: { defaultDailyTokenCap: 2_000 }, expected: { reached: 0, warning: 1 } },
      { caps: { [LUCIA]: 1_000 }, settings: {}, expected: { reached: 1, warning: 0 } },
      { caps: {}, settings: {}, expected: { reached: 0, warning: 0 } },
    ]) {
      given(rows, caps, settings);
      // No filter narrows the caps
      expect((await data('summary?feature=deep_research')).capsToday).toEqual(expected);
      const { items } = await data('users');
      expect(items.map((item: any) => item.userId)).toEqual([MATEO, LUCIA, null]);
      for (const { userId, today: now } of items.slice(0, 2)) {
        const { used, limit, state } = await data(`users/${userId}/budget`);
        expect(now).toEqual({ used, limit, state });
      }
      expect(items[2]).toMatchObject({ email: null, displayName: null, totalTokens: 50_000, today: { used: 0, limit: null, state: 'none' } });
    }
  });

  it('users: pages, with the calls of nobody last', async () => {
    given([
      usageRow(today, null, { inputTokens: 900 }),
      usageRow(today, LUCIA, { inputTokens: 1 }),
      usageRow(today, MATEO, { inputTokens: 3 }),
      usageRow(today, XIMENA, { inputTokens: 2 }),
    ]);
    const first = await data('users?pageSize=2');
    expect(first).toMatchObject({ total: 4, page: 1, pageSize: 2, totalPages: 2 });
    const second = await data('users?pageSize=2&page=2');
    expect([...first.items, ...second.items].map((item: any) => item.displayName)).toEqual(['Mateo Vargas', 'Ximena Rojas', 'Lucía Fernández', null]);
    expect((await data('users?page=3')).items).toEqual([]);
  });

  it('me: a Viewer reads their own rows only, whatever person they ask for', async () => {
    const viewer = await createMockViewerUser(context);
    given([
      usageRow(today, viewer.id, { inputTokens: 20, cachedInputTokens: 10, outputTokens: 2, reasoningTokens: 7, embeddingTokens: 3 }),
      usageRow(today, LUCIA, { inputTokens: 9_000 }, { feature: 'deep_research', model: 'gpt-5' }),
      usageRow(addDays(today, -30), LUCIA, { inputTokens: 9_000 }),
      usageRow(today, null, { inputTokens: 9_000 }),
    ]);
    const me = await data(`me?userId=${LUCIA}`, viewer.accessToken);
    expect(me).toMatchObject({ totals: { calls: 1, totalTokens: 42 }, previousTotalTokens: 0, budget: { used: 42, limit: null, state: 'none' } });
    expect(me.byFeature.map((row: any) => [row.feature, row.totalTokens])).toEqual([['data_agent', 42]]);
    expect(me.byModel).toHaveLength(1);
    expectTypesAddUp(me, 2);
    for (const key of ['activeUsers', 'totalUsers', 'capsToday', 'person']) expect(me).not.toHaveProperty(key);
    await get('summary', viewer.accessToken, 403);
    await get(`summary?userId=${viewer.id}`, viewer.accessToken, 403);
    await get('users', viewer.accessToken, 403);
    await request(context.app.getHttpServer()).get('/api/ai-usage/me').expect(401);
  });

  it('your own usage is never read without an id: that would be everyone', async () => {
    const stats = context.module.get(AiUsageStatsService, { strict: false });
    for (const id of [undefined, null, '']) {
      await expect(stats.getOwnUsage(id as any, { from: '2026-12-01', to: '2026-12-25' })).rejects.toThrow('without the person');
    }
    expect(db.aiUsageEvent.groupBy).not.toHaveBeenCalled();
    expect(db.aiUsageEvent.aggregate).not.toHaveBeenCalled();
  });

  it.each(['from=2026-02-30', 'to=today', 'from=2026-12-10&to=2026-12-09', 'from=2024-01-01&to=2025-01-01', 'feature=chat'])('400 for %s', async (query) => {
    given([]);
    for (const route of ['summary', 'users', 'me']) await get(`${route}?${query}`, admin, 400);
    expect(db.aiUsageEvent.groupBy).not.toHaveBeenCalled();
  });
});

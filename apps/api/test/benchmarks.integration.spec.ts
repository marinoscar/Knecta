import request from 'supertest';
import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { BenchmarksService } from '../src/benchmarks/runner/benchmarks.service';
import { BenchmarksApiService } from '../src/benchmarks/api/benchmarks-api.service';
import { BenchmarksController } from '../src/benchmarks/benchmarks.controller';
import { scorecardToCsv, SCORECARD_CSV_COLUMNS } from '../src/benchmarks/api/scorecard-csv';
import { DEFAULT_TRIAL_PROFILE } from '../src/benchmarks/api/estimate';
import { KNECTA_FIXTURE_PACK } from '../src/benchmarks/packs/knecta-fixture/pack';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { LlmService } from '../src/llm/llm.service';
import { GeneratedSemanticsService } from '../src/benchmarks/generated/generated-semantics.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';

/**
 * BM.11 (#248): the Benchmarks API with a mocked database (runs in CI).
 * Benchmarks and trials live in a small in-memory store wired to the Prisma
 * mock, so the runner's cancel and scorecard run for real.
 */

type Row = Record<string, any>;

function matchValue(value: unknown, cond: unknown): boolean {
  if (cond === Prisma.AnyNull || cond === Prisma.DbNull || cond === Prisma.JsonNull) return value == null;
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    const c = cond as Row;
    if ('in' in c) return (c.in as unknown[]).includes(value);
    if ('not' in c) return c.not === null ? value != null : value !== c.not;
    if ('equals' in c) return matchValue(value, c.equals);
  }
  return value === cond;
}
const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, cond]) => matchValue(row[k], cond));
function sortRows(rows: Row[], orderBy?: Row | Row[]): Row[] {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o));
  return [...rows].sort((a, b) => {
    for (const [k, dir] of keys) {
      const cmp = a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0;
      if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

/** Wires one Prisma model of the mock to an array. */
function wireTable(model: any, rows: Row[]) {
  model.findUnique.mockImplementation(async ({ where }: Row) => {
    const r = rows.find((x) => matches(x, where));
    return r ? { ...r } : null;
  });
  model.findFirst.mockImplementation(async ({ where, orderBy }: Row = {}) => {
    const r = sortRows(rows.filter((x) => matches(x, where)), orderBy)[0];
    return r ? { ...r } : null;
  });
  model.findMany.mockImplementation(async ({ where, orderBy, skip, take }: Row = {}) => {
    const sorted = sortRows(rows.filter((x) => matches(x, where)), orderBy).slice(skip ?? 0);
    return (take ? sorted.slice(0, take) : sorted).map((r) => ({ ...r }));
  });
  model.count.mockImplementation(async ({ where }: Row = {}) => rows.filter((x) => matches(x, where)).length);
  model.updateMany.mockImplementation(async ({ where, data }: Row) => {
    const hit = rows.filter((x) => matches(x, where));
    for (const r of hit) Object.assign(r, data);
    return { count: hit.length };
  });
  model.deleteMany.mockImplementation(async ({ where }: Row) => {
    let count = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (matches(rows[i], where)) {
        rows.splice(i, 1);
        count++;
      }
    }
    return { count };
  });
}

describe('Benchmarks API (Integration)', () => {
  let context: TestContext;
  const base = '/api/benchmarks';
  const KEY = 'knecta-fixture';
  const VERSION = String(KNECTA_FIXTURE_PACK.version);
  let benchmarks: Row[];
  let trials: Row[];
  let chats: Row[];
  let questionIds: string[];
  let categoryOf: Map<string, string>;

  const arms = [
    { ref: 'a1', label: 'GPT', provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
    { ref: 'a2', label: 'Claude', provider: 'anthropic', mode: 'ontology' },
  ];

  const benchmarkRow = (over: Row = {}): Row => ({
    id: randomUUID(),
    userId: randomUUID(),
    name: 'Nightly',
    suiteKey: KEY,
    suiteVersion: VERSION,
    status: 'completed',
    config: {
      questionIds: questionIds.slice(0, 4),
      arms,
      trialsPerQuestion: 2,
      budgetUsd: 20,
      trialTimeoutSeconds: 180,
      orderSeed: 7,
    },
    semanticsState: 'factory',
    semanticsFingerprint: 'sha256:abc',
    settingsSnapshot: {
      dataAgent: {},
      agentConfigs: { dataAgent: { anthropic: { model: 'claude-sonnet-4-5' } } },
      benchmarks: { prices: [], healthMaxErrorRate: 0.05 },
    },
    commit: 'abc1234',
    spentUsd: new Prisma.Decimal('1.25'),
    summary: null,
    baselineId: null,
    errorMessage: null,
    startedAt: new Date('2026-12-20T10:00:00Z'),
    completedAt: new Date('2026-12-20T11:00:00Z'),
    createdAt: new Date('2026-12-20T09:59:00Z'),
    updatedAt: new Date('2026-12-20T11:00:00Z'),
    ...over,
  });

  /** 4 questions x 2 arms x 2 trials; a1 passes everything but one, a2 fails half; one error. */
  const addTrials = (benchmarkId: string, status = 'completed') => {
    let slot = 0;
    for (const qid of questionIds.slice(0, 4)) {
      for (const arm of arms) {
        for (const trialIndex of [1, 2]) {
          const i = slot++;
          const verdict =
            status !== 'completed'
              ? null
              : arm.ref === 'a1'
                ? i === 0
                  ? 'fail'
                  : 'pass'
                : i % 4 === 2
                  ? 'pass'
                  : i === 15
                    ? 'error'
                    : 'fail';
          trials.push({
            id: randomUUID(),
            benchmarkId,
            questionId: qid,
            category: categoryOf.get(qid),
            armRef: arm.ref,
            armLabel: arm.label,
            trialIndex,
            slot: i,
            status,
            verdict,
            failureReason: verdict === 'fail' ? 'wrong_result' : verdict === 'error' ? 'timeout' : null,
            expectedOutcome: 'answer',
            outcome: verdict ? 'answer' : null,
            checks: [{ name: 'rows', pass: verdict === 'pass', detail: null }],
            finalSql: 'SELECT 1',
            resultSummary: { expectedRowCount: 3, actualRowCount: 3, mismatchKind: null, rows: [['secret']] },
            chatId: randomUUID(),
            messageId: randomUUID(),
            durationMs: 1000 + i * 100,
            timeToFirstTextMs: 500,
            llmCalls: 4,
            promptTokens: 10000,
            completionTokens: 2000,
            costUsd: verdict ? new Prisma.Decimal('0.05') : null,
            costKnown: true,
            phaseDurationsMs: { planner: 100 },
            revisionsUsed: 0,
            retrievalRecall: 1,
            guards: null,
            caveatCount: 0,
            fallbackOccurred: false,
            models: ['gpt-5.5'],
            startedAt: verdict ? new Date() : null,
            completedAt: verdict ? new Date() : null,
            createdAt: new Date(),
          });
        }
      }
    }
  };

  const seed = (over: Row = {}, trialStatus = 'completed') => {
    const row = benchmarkRow(over);
    benchmarks.push(row);
    addTrials(row.id, trialStatus);
    return row;
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
    const suite = context.app.get(SuiteRegistry).load(KEY);
    questionIds = suite.questions.filter((q) => !q.followUpOf).map((q) => q.id);
    categoryOf = new Map(suite.questions.map((q) => [q.id, q.category]));
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    benchmarks = [];
    trials = [];
    chats = [];
    wireTable(context.prismaMock.benchmark, benchmarks);
    wireTable(context.prismaMock.benchmarkTrial, trials);
    wireTable(context.prismaMock.dataChat, chats);
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
    await context.app.get(BenchmarksController).exportLimiter.reset();
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const audits = (action: string) =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any) => c[0].data).filter((d: any) => d.action === action);

  // ─── Permissions ──────────────────────────────────────────────────────────

  describe('permissions', () => {
    const routes = (id: string, trialId: string): Array<[string, string, Row?]> => [
      ['post', `${base}/estimate`, { suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5' }] }],
      ['get', base],
      ['post', base, { name: 'x', suite: KEY, arms: [{ provider: 'openai' }] }],
      ['get', `${base}/${id}`],
      ['get', `${base}/${id}/trials`],
      ['get', `${base}/${id}/trials/${trialId}`],
      ['get', `${base}/${id}/scorecard`],
      ['get', `${base}/${id}/export?format=csv`],
      ['post', `${base}/${id}/cancel`],
      ['delete', `${base}/${id}`],
    ];

    it('401 without a token on every route', async () => {
      const b = seed();
      for (const [method, url, body] of routes(b.id, trials[0].id)) {
        const req = (request(server()) as any)[method](url);
        await (body ? req.send(body) : req).expect(401);
      }
    });

    it('403 for a viewer (no benchmarks permission) on every route; nothing changes', async () => {
      const b = seed();
      const viewer = await createMockViewerUser(context);
      for (const [method, url, body] of routes(b.id, trials[0].id)) {
        const req = (request(server()) as any)[method](url).set(authHeader(viewer.accessToken));
        await (body ? req.send(body) : req).expect(403);
      }
      expect(benchmarks).toHaveLength(1);
      expect(audits('benchmark.exported')).toHaveLength(0);
    });
  });

  // ─── 404 and 400 ──────────────────────────────────────────────────────────

  it('404 for an unknown benchmark or trial on every id route; 400 for a malformed id', async () => {
    const admin = await createMockAdminUser(context);
    const h = authHeader(admin.accessToken);
    const id = randomUUID();
    await request(server()).get(`${base}/${id}`).set(h).expect(404);
    await request(server()).get(`${base}/${id}/trials`).set(h).expect(404);
    await request(server()).get(`${base}/${id}/trials/${randomUUID()}`).set(h).expect(404);
    await request(server()).get(`${base}/${id}/scorecard`).set(h).expect(404);
    await request(server()).get(`${base}/${id}/export`).set(h).expect(404);
    await request(server()).post(`${base}/${id}/cancel`).set(h).expect(404);
    await request(server()).delete(`${base}/${id}`).set(h).expect(404);
    const b = seed();
    await request(server()).get(`${base}/${b.id}/trials/${randomUUID()}`).set(h).expect(404);
    await request(server()).get(`${base}/not-a-uuid`).set(h).expect(400);
    await request(server()).get(`${base}/${b.id}/export?format=xml`).set(h).expect(400);
    await request(server()).get(`${base}?pageSize=1000`).set(h).expect(400);
  });

  // ─── List and detail ──────────────────────────────────────────────────────

  it('GET /api/benchmarks: newest first, paginated, in the web shape', async () => {
    const admin = await createMockAdminUser(context);
    const older = seed({ name: 'Older', createdAt: new Date('2026-12-01T00:00:00Z') });
    const newer = seed({ name: 'Newer', createdAt: new Date('2026-12-10T00:00:00Z') });
    const res = await request(server()).get(`${base}?page=1&pageSize=1`).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data).toMatchObject({ total: 2, page: 1, pageSize: 1, totalPages: 2 });
    const item = res.body.data.items[0];
    expect(item.id).toBe(newer.id);
    expect(item).toMatchObject({
      name: 'Newer',
      status: 'completed',
      suiteKey: KEY,
      suiteVersion: VERSION,
      semanticsState: 'factory',
      budgetUsd: 20,
      spentUsd: 1.25,
      costKnown: true,
      headlineWithheld: expect.any(Boolean),
      ontologyLift: null,
      progress: { total: 16, done: 16, byVerdict: { pass: expect.any(Number), fail: expect.any(Number), error: 1, skipped: 0 } },
    });
    expect(item.arms).toEqual([
      { ref: 'a1', label: 'GPT', provider: 'openai', model: 'gpt-5.5', modelId: null, modelName: null, mode: 'ontology', semantics: 'gold' },
      // No arm model: the provider model of the settings snapshot
      { ref: 'a2', label: 'Claude', provider: 'anthropic', model: 'claude-sonnet-4-5', modelId: null, modelName: null, mode: 'ontology', semantics: 'gold' },
    ]);
    expect(item.topArm.ref).toBe('a1');
    expect(item.topArm.accuracy).toBeCloseTo(7 / 8);
    expect(item.topArm.interval).toHaveLength(2);
    expect(item.topArm.interval[0]).toBeLessThan(item.topArm.interval[1]);
    expect(item.topArm.provisional).toBe(true);

    const page2 = await request(server()).get(`${base}?page=2&pageSize=1`).set(authHeader(admin.accessToken)).expect(200);
    expect(page2.body.data.items[0].id).toBe(older.id);
  });

  it('GET /api/benchmarks/:id: settings, progress, spend', async () => {
    const admin = await createMockAdminUser(context);
    const b = seed({ status: 'cancelled' });
    const res = await request(server()).get(`${base}/${b.id}`).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data).toMatchObject({
      id: b.id,
      status: 'cancelled',
      trialsPerQuestion: 2,
      questionFilter: { questionIds: questionIds.slice(0, 4) },
      errorMessage: null,
      cancelledAt: b.completedAt.toISOString(),
      trialTimeoutSeconds: 180,
      orderSeed: 7,
      hints: null,
      commit: 'abc1234',
      semanticsFingerprint: 'sha256:abc',
    });
  });

  it('GET /api/benchmarks/:id: hints as the config records them (BM.29, #300)', async () => {
    const admin = await createMockAdminUser(context);
    const row = benchmarkRow();
    const b = seed({ config: { ...row.config, hints: true, gradingRule: 'bird_ex' } });
    const res = await request(server()).get(`${base}/${b.id}`).set(authHeader(admin.accessToken)).expect(200);
    expect(res.body.data.hints).toBe(true);
  });

  // ─── Start ────────────────────────────────────────────────────────────────

  describe('POST /api/benchmarks', () => {
    it('201 queued: the web body is turned into the runner input (suite alias, default label, providerId)', async () => {
      const admin = await createMockAdminUser(context);
      const providerId = randomUUID();
      jest.spyOn(context.app.get(LlmService), 'getEnabledProviders').mockResolvedValue([
        { id: providerId, name: 'Anthropic', type: 'anthropic', enabled: true, model: 'claude-sonnet-4-5', isDefault: false },
      ] as any);
      const created = benchmarkRow({ status: 'queued', completedAt: null, startedAt: null });
      const start = jest.spyOn(context.app.get(BenchmarksService), 'start').mockImplementation(async () => {
        benchmarks.push(created);
        return created as any;
      });
      const res = await request(server())
        .post(base)
        .set(authHeader(admin.accessToken))
        .send({
          name: 'Run',
          suite: KEY,
          categories: ['simple'],
          arms: [
            { provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
            { providerId, model: 'claude-sonnet-4-5', mode: 'schema_only', label: '' },
          ],
          trialsPerQuestion: 1,
          budgetUsd: 5,
        })
        .expect(201);
      expect(res.body.data).toMatchObject({ id: created.id, status: 'queued' });
      expect(start).toHaveBeenCalledWith(
        {
          name: 'Run',
          suiteKey: KEY,
          categories: ['simple'],
          arms: [
            { label: 'openai · gpt-5.5', provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
            { label: 'anthropic · claude-sonnet-4-5 (control)', provider: 'anthropic', model: 'claude-sonnet-4-5', mode: 'schema_only' },
          ],
          trialsPerQuestion: 1,
          budgetUsd: 5,
        },
        { id: admin.id },
      );
    });

    it('passes hints through to the runner; the estimate accepts them (BM.29, #300)', async () => {
      const admin = await createMockAdminUser(context);
      const created = benchmarkRow({ status: 'queued', completedAt: null, startedAt: null });
      const start = jest.spyOn(context.app.get(BenchmarksService), 'start').mockImplementation(async () => {
        benchmarks.push(created);
        return created as any;
      });
      const h = authHeader(admin.accessToken);
      await request(server()).post(base).set(h).send({ name: 'Hinted', suite: KEY, arms: [{ provider: 'openai' }], hints: true }).expect(201);
      expect(start.mock.calls[0][0]).toMatchObject({ hints: true });
      await request(server()).post(base).set(h).send({ name: 'Plain', suite: KEY, arms: [{ provider: 'openai' }] }).expect(201);
      expect(start.mock.calls[1][0]).not.toHaveProperty('hints');
      await request(server()).post(`${base}/estimate`).set(h).send({ suite: KEY, arms: [{ provider: 'openai' }], hints: false }).expect(200);
      await request(server()).post(base).set(h).send({ name: 'x', suite: KEY, arms: [{ provider: 'openai' }], hints: 'yes' }).expect(400);
    });

    it('409 BENCHMARK_RUNNING while one is live', async () => {
      const admin = await createMockAdminUser(context);
      jest.spyOn(context.app.get(BenchmarksService), 'start').mockRejectedValue(
        new ConflictException({ code: 'BENCHMARK_RUNNING', message: 'A benchmark is already queued or running' }),
      );
      const res = await request(server())
        .post(base)
        .set(authHeader(admin.accessToken))
        .send({ name: 'Run', suite: KEY, arms: [{ provider: 'openai' }] })
        .expect(409);
      expect(res.body.code).toBe('BENCHMARK_RUNNING');
    });

    it('400 for an invalid body: no suite, no arms, no provider, unknown field, unknown providerId', async () => {
      const admin = await createMockAdminUser(context);
      const start = jest.spyOn(context.app.get(BenchmarksService), 'start');
      const h = authHeader(admin.accessToken);
      await request(server()).post(base).set(h).send({ name: 'x', arms: [{ provider: 'openai' }] }).expect(400);
      await request(server()).post(base).set(h).send({ name: 'x', suite: KEY, arms: [] }).expect(400);
      await request(server()).post(base).set(h).send({ name: 'x', suite: KEY, arms: [{ model: 'm' }] }).expect(400);
      await request(server()).post(base).set(h).send({ name: 'x', suite: KEY, arms: [{ provider: 'openai' }], extra: 1 }).expect(400);
      const res = await request(server())
        .post(base)
        .set(h)
        .send({ name: 'x', suite: KEY, arms: [{ providerId: randomUUID() }] })
        .expect(400);
      expect(res.body.code).toBe('PROVIDER_NOT_CONFIGURED');
      expect(start).not.toHaveBeenCalled();
    });
  });

  // ─── Generated semantics (BM.19) ──────────────────────────────────────────

  describe('generated semantics arms (BM.19)', () => {
    const readySuite = () =>
      jest.spyOn(context.app.get(SuiteInstallService), 'get').mockResolvedValue({
        install: { status: 'ready', suiteVersion: VERSION },
        semantics: {},
        ontology: { outOfDate: null },
        versionMismatch: false,
        state: 'factory',
      } as any);

    it('start passes semantics through to the runner, with a "(generated)" default label', async () => {
      const admin = await createMockAdminUser(context);
      const created = benchmarkRow({ status: 'queued', completedAt: null, startedAt: null });
      const start = jest.spyOn(context.app.get(BenchmarksService), 'start').mockImplementation(async () => {
        benchmarks.push(created);
        return created as any;
      });
      await request(server())
        .post(base)
        .set(authHeader(admin.accessToken))
        .send({
          name: 'Gen',
          suite: KEY,
          arms: [
            { provider: 'openai', model: 'gpt-5.5' },
            { provider: 'openai', model: 'gpt-5.5', semantics: 'generated' },
            { provider: 'openai', model: 'gpt-5.5', semantics: 'gold', label: 'Gold' },
          ],
        })
        .expect(201);
      expect(start.mock.calls[0][0].arms).toEqual([
        { label: 'openai · gpt-5.5', provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
        { label: 'openai · gpt-5.5 (generated)', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'generated' },
        { label: 'Gold', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'gold' },
      ]);
    });

    it('400 for a schema_only arm with generated semantics or an unknown semantics value', async () => {
      const admin = await createMockAdminUser(context);
      const start = jest.spyOn(context.app.get(BenchmarksService), 'start');
      const h = authHeader(admin.accessToken);
      for (const arm of [
        { provider: 'openai', mode: 'schema_only', semantics: 'generated' },
        { provider: 'openai', semantics: 'invented' },
      ]) {
        await request(server()).post(base).set(h).send({ name: 'x', suite: KEY, arms: [arm] }).expect(400);
        await request(server()).post(`${base}/estimate`).set(h).send({ suite: KEY, arms: [arm] }).expect(400);
      }
      expect(start).not.toHaveBeenCalled();
    });

    it.each(['GENERATED_SEMANTICS_NOT_READY', 'GENERATED_SEMANTICS_STALE'])(
      '409 %s from the runner when the generated variant is not current; nothing created',
      async (code) => {
        const admin = await createMockAdminUser(context);
        readySuite();
        const requireCurrent = jest
          .spyOn(context.app.get(GeneratedSemanticsService), 'requireCurrent')
          .mockRejectedValue(new ConflictException({ code, message: 'regenerate it first' }));
        const res = await request(server())
          .post(base)
          .set(authHeader(admin.accessToken))
          .send({ name: 'Gen', suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5', semantics: 'generated' }] })
          .expect(409);
        expect(res.body.code).toBe(code);
        expect(requireCurrent).toHaveBeenCalledWith(KEY);
        expect(benchmarks).toHaveLength(0);
      },
    );

    it('a gold-only start never asks for the generated variant', async () => {
      const admin = await createMockAdminUser(context);
      readySuite();
      const requireCurrent = jest.spyOn(context.app.get(GeneratedSemanticsService), 'requireCurrent');
      // Stops later at the provider check: no LLM provider is enabled in the mock
      jest.spyOn(context.app.get(LlmService), 'getEnabledProviders').mockResolvedValue([]);
      await request(server())
        .post(base)
        .set(authHeader(admin.accessToken))
        .send({ name: 'Gold', suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5' }] })
        .expect(400);
      expect(requireCurrent).not.toHaveBeenCalled();
    });

    it('estimate: a separate generation line when an arm is generated, priced with benchmarks.prices', async () => {
      const admin = await createMockAdminUser(context);
      const line = { cached: false, needsGeneration: true, usd: 0.42, known: true, basis: 'last_generation', lastCost: { usd: 0.42, known: true } };
      const estimate = jest.spyOn(context.app.get(GeneratedSemanticsService), 'estimate').mockResolvedValue(line as any);
      const h = authHeader(admin.accessToken);
      const gen = await request(server())
        .post(`${base}/estimate`)
        .set(h)
        .send({ suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5' }, { provider: 'openai', model: 'gpt-5.5', ref: 'g', semantics: 'generated' }] })
        .expect(200);
      expect(estimate).toHaveBeenCalledWith(KEY, expect.any(Array));
      expect(gen.body.data.generation).toEqual({ ...line, arms: ['g'] });
      expect(gen.body.data.perArm.map((a: any) => [a.semantics, a.label])).toEqual([
        ['gold', 'openai · gpt-5.5'],
        ['generated', 'openai · gpt-5.5 (generated)'],
      ]);

      estimate.mockClear();
      const gold = await request(server()).post(`${base}/estimate`).set(h).send({ suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5' }] }).expect(200);
      expect(gold.body.data.generation).toBeNull();
      expect(estimate).not.toHaveBeenCalled();
    });

    it('arm views carry semantics', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed({
        config: {
          questionIds: questionIds.slice(0, 4),
          arms: [
            { ...arms[0], semantics: 'generated' },
            { ...arms[1], mode: 'schema_only' },
          ],
          trialsPerQuestion: 2,
          budgetUsd: 20,
          trialTimeoutSeconds: 180,
          orderSeed: 7,
        },
        semanticsState: 'generated',
      });
      const res = await request(server()).get(`${base}/${b.id}`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.semanticsState).toBe('generated');
      expect(res.body.data.arms.map((a: any) => a.semantics)).toEqual(['generated', null]);
    });
  });

  // ─── Trials ───────────────────────────────────────────────────────────────

  describe('trials', () => {
    it('paginates in run order and filters by status, verdict, arm, category and question', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const b = seed();
      const page1 = await request(server()).get(`${base}/${b.id}/trials?pageSize=5`).set(h).expect(200);
      expect(page1.body.data).toMatchObject({ total: 16, page: 1, pageSize: 5, totalPages: 4 });
      expect(page1.body.data.items.map((t: any) => t.slot)).toEqual([0, 1, 2, 3, 4]);
      const page4 = await request(server()).get(`${base}/${b.id}/trials?pageSize=5&page=4`).set(h).expect(200);
      expect(page4.body.data.items.map((t: any) => t.slot)).toEqual([15]);

      const byArm = await request(server()).get(`${base}/${b.id}/trials?arm=a2&pageSize=100`).set(h).expect(200);
      expect(byArm.body.data.total).toBe(8);
      expect(byArm.body.data.items.every((t: any) => t.armRef === 'a2')).toBe(true);

      const fails = await request(server()).get(`${base}/${b.id}/trials?verdict=fail&arm=a1`).set(h).expect(200);
      expect(fails.body.data.items.map((t: any) => t.slot)).toEqual([0]);

      const errors = await request(server()).get(`${base}/${b.id}/trials?verdict=error`).set(h).expect(200);
      expect(errors.body.data.items).toHaveLength(1);
      expect(errors.body.data.items[0].failureReason).toBe('timeout');

      const q = questionIds[1];
      const byQuestion = await request(server()).get(`${base}/${b.id}/trials?question=${q}`).set(h).expect(200);
      expect(byQuestion.body.data.total).toBe(4);

      const cat = categoryOf.get(questionIds[0])!;
      const byCategory = await request(server()).get(`${base}/${b.id}/trials?category=${cat}&pageSize=100`).set(h).expect(200);
      expect(byCategory.body.data.total).toBe(trials.filter((t) => t.category === cat).length);

      const pending = await request(server()).get(`${base}/${b.id}/trials?status=pending`).set(h).expect(200);
      expect(pending.body.data.total).toBe(0);
      await request(server()).get(`${base}/${b.id}/trials?verdict=maybe`).set(h).expect(400);
      // The list never carries SQL or result summaries
      expect(page1.body.data.items[0].finalSql).toBeUndefined();
      expect(page1.body.data.items[0].resultSummary).toBeUndefined();
    });

    it('one trial: final SQL and row counts, never result rows; the trace link for data_agent:read only', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const t = trials[3];
      const res = await request(server()).get(`${base}/${b.id}/trials/${t.id}`).set(authHeader(admin.accessToken)).expect(200);
      const data = res.body.data;
      expect(data).toMatchObject({
        id: t.id,
        questionId: t.questionId,
        finalSql: 'SELECT 1',
        resultSummary: { expectedRowCount: 3, actualRowCount: 3, mismatchKind: null },
        checks: [{ name: 'rows', pass: t.verdict === 'pass', detail: null }],
        traceAvailable: true,
        trace: { chatId: t.chatId, messageId: t.messageId },
      });
      expect(data.resultSummary.rows).toBeUndefined();
      expect(JSON.stringify(data)).not.toContain('secret');
      expect(data.question.text).toEqual(expect.any(String));
      expect(data.siblings).toHaveLength(4);
      expect(data.metrics).toMatchObject({ llmCalls: 4, promptTokens: 10000, costUsd: 0.05 });

      // Without data_agent:read the trace link is withheld
      const noTrace = await context.app
        .get(BenchmarksApiService)
        .getTrial(b.id, t.id, { id: admin.id, permissions: ['benchmarks:read'] });
      expect(noTrace.trace).toBeNull();
      expect(noTrace.traceAvailable).toBe(true);
      expect(noTrace.finalSql).toBe('SELECT 1');
    });

    it('one trial: grounding from the stored message metadata (BM.27), null when not recorded', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const b = seed();
      const suite = context.app.get(SuiteRegistry).load(KEY);
      const t = trials[0];
      const refSql = suite.questions.find((q) => q.id === t.questionId)!.referenceSql!;
      const neededTable = /\bfrom\s+(?:\w+\.)?(\w+)/i.exec(refSql)![1];

      // Not recorded: no message metadata
      context.prismaMock.dataChatMessage.findUnique.mockResolvedValue(null);
      const missing = await request(server()).get(`${base}/${b.id}/trials/${t.id}`).set(h).expect(200);
      expect(missing.body.data.grounding).toBeNull();

      context.prismaMock.dataChatMessage.findUnique.mockResolvedValue({
        metadata: {
          datasetsUsed: [neededTable, 'unrelated_dataset'],
          stepResults: [{ rows: [['secret']] }],
          joinPlan: {
            version: 2,
            relevantDatasets: [],
            joinPaths: [],
            notes: '',
            steps: [
              {
                stepId: 1,
                status: 'ok',
                tree: {
                  datasets: [neededTable, 'unrelated_dataset'],
                  bridgeDatasets: [],
                  edges: [{ relationshipName: 'rel_1', fromDataset: neededTable, toDataset: 'unrelated_dataset', fromColumns: ['a'], toColumns: ['b'] }],
                },
                alternatives: [],
              },
            ],
          },
        },
      });
      const res = await request(server()).get(`${base}/${b.id}/trials/${t.id}`).set(h).expect(200);
      expect(res.body.data.grounding).toEqual({
        datasets: [
          { name: neededTable, needed: true },
          { name: 'unrelated_dataset', needed: false },
        ],
        neededKnown: true,
        joinPath: [{ from: neededTable, to: 'unrelated_dataset', relationship: 'rel_1' }],
      });
      expect(context.prismaMock.dataChatMessage.findUnique).toHaveBeenCalledWith({
        where: { id: t.messageId },
        select: { metadata: true },
      });
      expect(JSON.stringify(res.body.data)).not.toContain('secret');

      // A trial without a message: null, and the message is not read
      context.prismaMock.dataChatMessage.findUnique.mockClear();
      const noMsg = trials[1];
      noMsg.messageId = null;
      const none = await request(server()).get(`${base}/${b.id}/trials/${noMsg.id}`).set(h).expect(200);
      expect(none.body.data.grounding).toBeNull();
      expect(context.prismaMock.dataChatMessage.findUnique).not.toHaveBeenCalled();
    });
  });

  // ─── Scorecard and export ─────────────────────────────────────────────────

  describe('scorecard and export', () => {
    it('scorecard: computed and cached for an ended benchmark, live for a running one', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const res = await request(server()).get(`${base}/${b.id}/scorecard`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.format).toBe('benchmark-scorecard');
      expect(res.body.data.arms.map((a: any) => a.ref)).toEqual(['a1', 'a2']);
      expect(benchmarks[0].summary).toBeTruthy(); // cached

      const live = seed({ status: 'running', completedAt: null }, 'pending');
      const liveRes = await request(server()).get(`${base}/${live.id}/scorecard`).set(authHeader(admin.accessToken)).expect(200);
      expect(liveRes.body.data.progress.byStatus.pending).toBe(16);
      expect(benchmarks[1].summary).toBeNull();
    });

    it('export JSON: the scorecard unchanged, as an attachment; audited benchmark.exported', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const scorecard = (await request(server()).get(`${base}/${b.id}/scorecard`).set(authHeader(admin.accessToken))).body.data;
      const res = await request(server()).get(`${base}/${b.id}/export?format=json`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.headers['content-type']).toContain('application/json');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="benchmark-${b.id}.json"`);
      const doc = JSON.parse(res.text);
      expect(doc.format).toBe('benchmark-export');
      expect(doc.scorecard).toEqual(scorecard);
      expect(doc.benchmark).toMatchObject({ id: b.id, status: 'completed' });
      expect(audits('benchmark.exported')).toEqual([
        expect.objectContaining({ targetType: 'benchmark', targetId: b.id, meta: { format: 'json', status: 'completed', arms: 2, trials: 16 } }),
      ]);
    });

    it('export CSV: one row per arm and per arm x category, matching the scorecard', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const scorecard = (await request(server()).get(`${base}/${b.id}/scorecard`).set(authHeader(admin.accessToken))).body.data;
      const res = await request(server()).get(`${base}/${b.id}/export?format=csv`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="benchmark-${b.id}.csv"`);
      expect(res.text).toBe(scorecardToCsv(scorecard));
      const lines = res.text.trim().split('\r\n');
      const header = lines[0].split(',');
      expect(header).toEqual([...SCORECARD_CSV_COLUMNS]);
      const categoryRows = scorecard.arms.reduce((n: number, a: any) => n + a.categories.length, 0);
      expect(lines).toHaveLength(1 + scorecard.arms.length + categoryRows);
      const a1 = lines[1].split(',');
      const col = (name: string) => a1[header.indexOf(name)];
      expect(col('arm_ref')).toBe('a1');
      expect(Number(col('accuracy'))).toBe(scorecard.arms[0].accuracy.rate);
      expect(Number(col('accuracy_low'))).toBe(scorecard.arms[0].accuracy.interval.low);
      expect(Number(col('cost_total_usd'))).toBe(scorecard.arms[0].cost.totalUsd);
      expect(audits('benchmark.exported')[0].meta.format).toBe('csv');
    });

    it('export is rate limited per user (429 with Retry-After)', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const limiter = context.app.get(BenchmarksController).exportLimiter;
      for (let i = 0; i < 20; i++) limiter.hit(admin.id);
      const res = await request(server()).get(`${base}/${b.id}/export?format=csv`).set(authHeader(admin.accessToken)).expect(429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(res.headers['retry-after']).toBeDefined();
      expect(audits('benchmark.exported')).toHaveLength(0);
    });
  });

  // ─── Cancel and delete ────────────────────────────────────────────────────

  describe('cancel and delete', () => {
    it('cancel: a running benchmark becomes cancelled; an ended one is 409 BENCHMARK_NOT_LIVE', async () => {
      const admin = await createMockAdminUser(context);
      const live = seed({ status: 'running', completedAt: null }, 'pending');
      const res = await request(server()).post(`${base}/${live.id}/cancel`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data).toMatchObject({ id: live.id, status: 'cancelled', progress: { total: 16, done: 16 } });
      expect(trials.every((t) => t.status === 'skipped' && t.failureReason === 'cancelled')).toBe(true);
      expect(audits('benchmark.cancelled')).toHaveLength(1);

      const ended = seed();
      const conflict = await request(server()).post(`${base}/${ended.id}/cancel`).set(authHeader(admin.accessToken)).expect(409);
      expect(conflict.body.code).toBe('BENCHMARK_NOT_LIVE');
    });

    it('delete: 409 BENCHMARK_LIVE while queued or running; nothing removed', async () => {
      const admin = await createMockAdminUser(context);
      for (const status of ['queued', 'running']) {
        const b = seed({ status, completedAt: null }, 'pending');
        const res = await request(server()).delete(`${base}/${b.id}`).set(authHeader(admin.accessToken)).expect(409);
        expect(res.body.code).toBe('BENCHMARK_LIVE');
      }
      expect(benchmarks).toHaveLength(2);
      expect(audits('benchmark.deleted')).toHaveLength(0);
    });

    it('delete: 204, chats kept by default and deleted with deleteChats=true; audited', async () => {
      const admin = await createMockAdminUser(context);
      const keep = seed();
      const drop = seed({ status: 'failed' });
      chats.push({ id: randomUUID(), benchmarkId: keep.id }, { id: randomUUID(), benchmarkId: drop.id }, { id: randomUUID(), benchmarkId: null });

      await request(server()).delete(`${base}/${keep.id}`).set(authHeader(admin.accessToken)).expect(204);
      expect(benchmarks.map((b) => b.id)).toEqual([drop.id]);
      expect(chats).toHaveLength(3);

      await request(server()).delete(`${base}/${drop.id}?deleteChats=true`).set(authHeader(admin.accessToken)).expect(204);
      expect(benchmarks).toHaveLength(0);
      expect(chats.map((c) => c.benchmarkId)).toEqual([keep.id, null]);

      expect(audits('benchmark.deleted').map((a: any) => a.meta)).toEqual([
        expect.objectContaining({ deleteChats: false, deletedChats: 0, trials: 16, status: 'completed' }),
        expect.objectContaining({ deleteChats: true, deletedChats: 1, trials: 16, status: 'failed' }),
      ]);
    });
  });

  // ─── Estimate ─────────────────────────────────────────────────────────────

  describe('POST /api/benchmarks/estimate', () => {
    it('pack defaults when the suite has no completed benchmark; trials, spend range and time', async () => {
      const admin = await createMockAdminUser(context);
      const res = await request(server())
        .post(`${base}/estimate`)
        .set(authHeader(admin.accessToken))
        .send({ suite: KEY, questionIds: questionIds.slice(0, 3), trialsPerQuestion: 2, arms: [{ provider: 'openai', model: 'gpt-5.5' }, { provider: 'anthropic', model: 'no-such-model' }] })
        .expect(200);
      const e = res.body.data;
      expect(e.trials).toBe(3 * 2 * 2);
      expect(e.basis.source).toBe('pack_defaults');
      expect(e.basis.profile).toEqual(DEFAULT_TRIAL_PROFILE);
      expect(e.costKnown).toBe(false); // the second model has no price
      expect(e.spendUsd.low).toBeGreaterThan(0);
      expect(e.spendUsd.high).toBeGreaterThanOrEqual(e.spendUsd.low);
      expect(e.durationSeconds.low).toBe(Math.round((DEFAULT_TRIAL_PROFILE.median.durationMs / 1000) * 12));
      expect(e.perArm.map((a: any) => a.priced)).toEqual([true, false]);
      expect(e.budgetUsd).toBe(20);
    });

    it('the last completed benchmark on the suite is the basis when there is one', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed();
      const res = await request(server())
        .post(`${base}/estimate`)
        .set(authHeader(admin.accessToken))
        .send({ suite: KEY, arms: [{ provider: 'openai', model: 'gpt-5.5' }], trialsPerQuestion: 1 })
        .expect(200);
      const e = res.body.data;
      expect(e.basis).toMatchObject({ source: 'last_benchmark', benchmarkId: b.id, profile: { sampleTrials: 16 } });
      expect(e.basis.profile.median).toMatchObject({ promptTokens: 10000, completionTokens: 2000, llmCalls: 4 });
      expect(e.costKnown).toBe(true);
    });

    it('400 for an unknown category, 404 for an unknown suite', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const bad = await request(server()).post(`${base}/estimate`).set(h).send({ suite: KEY, categories: ['nope'], arms: [{ provider: 'openai' }] }).expect(400);
      expect(bad.body.code).toBe('INVALID_BENCHMARK');
      await request(server()).post(`${base}/estimate`).set(h).send({ suite: 'no-such-suite', arms: [{ provider: 'openai' }] }).expect(404);
    });

    it('accepts an ontology suite key (BM.20): its active verified queries are the questions', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const ontologyId = '33333333-3333-4333-8333-333333333333';
      context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ontologyId, name: 'Sales', status: 'ready', semanticModel: null } as any);
      context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue(
        [1, 2, 3, 4, 5, 6].map((n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, question: `q${n}`, sql: 'SELECT 1' })) as any,
      );
      const res = await request(server())
        .post(`${base}/estimate`)
        .set(h)
        .send({ suite: `ontology:${ontologyId}`, trialsPerQuestion: 1, arms: [{ provider: 'openai', model: 'gpt-5.5' }] })
        .expect(200);
      expect(res.body.data.trials).toBe(6);
      expect(res.body.data.basis.source).toBe('pack_defaults');

      context.prismaMock.ontology.findUnique.mockResolvedValue(null);
      await request(server()).post(`${base}/estimate`).set(h).send({ suite: `ontology:${ontologyId}`, arms: [{ provider: 'openai' }] }).expect(404);
      await request(server()).post(`${base}/estimate`).set(h).send({ suite: 'ontology:not-an-id', arms: [{ provider: 'openai' }] }).expect(400);
    });
  });
});


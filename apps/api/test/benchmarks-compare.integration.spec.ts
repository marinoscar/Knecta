import request from 'supertest';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { KNECTA_FIXTURE_PACK } from '../src/benchmarks/packs/knecta-fixture/pack';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';

/**
 * BM.12 (#249): GET /api/benchmarks/:id/compare and PATCH /api/benchmarks/:id
 * { baselineId }, with a mocked database (runs in CI). The scorecards are
 * computed for real by the runner from in-memory trial rows.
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

describe('Benchmarks compare (Integration)', () => {
  let context: TestContext;
  const base = '/api/benchmarks';
  const KEY = 'knecta-fixture';
  const VERSION = String(KNECTA_FIXTURE_PACK.version);
  let benchmarks: Row[];
  let trials: Row[];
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
      questionIds: questionIds.slice(0, 3),
      arms: over.arms ?? arms,
      trialsPerQuestion: 2,
      budgetUsd: 20,
      trialTimeoutSeconds: 180,
      orderSeed: 7,
    },
    semanticsState: 'factory',
    semanticsFingerprint: 'sha256:abc',
    settingsSnapshot: {
      dataAgent: { fastPath: { enabled: true } },
      agentConfigs: { dataAgent: {} },
      benchmarks: { prices: [], healthMaxErrorRate: 0.5 },
    },
    commit: 'abc1234',
    spentUsd: new Prisma.Decimal('1'),
    summary: null,
    baselineId: null,
    errorMessage: null,
    startedAt: new Date('2026-12-20T10:00:00Z'),
    completedAt: new Date('2026-12-20T11:00:00Z'),
    createdAt: new Date('2026-12-20T09:59:00Z'),
    updatedAt: new Date('2026-12-20T11:00:00Z'),
    ...over,
  });

  /** verdicts[arm ref][question index] = the verdicts of trials 1 and 2. */
  const seed = (verdicts: Record<string, Array<[string, string]>>, over: Row = {}) => {
    const row = benchmarkRow(over);
    benchmarks.push(row);
    let slot = 0;
    for (const [armRef, perQuestion] of Object.entries(verdicts)) {
      const arm = (row.config.arms as Row[]).find((a) => a.ref === armRef)!;
      perQuestion.forEach((pair, qi) => {
        pair.forEach((verdict, ti) => {
          trials.push({
            id: randomUUID(),
            benchmarkId: row.id,
            questionId: questionIds[qi],
            category: categoryOf.get(questionIds[qi]),
            armRef,
            armLabel: arm.label,
            trialIndex: ti + 1,
            slot: slot++,
            status: 'completed',
            verdict,
            failureReason: verdict === 'fail' ? 'wrong_result' : null,
            expectedOutcome: 'answer',
            outcome: 'answer',
            durationMs: 1000,
            timeToFirstTextMs: 500,
            llmCalls: 4,
            promptTokens: 1000,
            completionTokens: 100,
            costUsd: new Prisma.Decimal('0.01'),
            costKnown: true,
            retrievalRecall: 1,
            guards: null,
            createdAt: new Date(),
          });
        });
      });
    }
    return row;
  };

  const baselineVerdicts = {
    a1: [['fail', 'pass'], ['pass', 'pass'], ['pass', 'pass']] as Array<[string, string]>,
    a2: [['pass', 'pass'], ['pass', 'pass'], ['fail', 'fail']] as Array<[string, string]>,
  };
  const currentVerdicts = {
    a1: [['pass', 'pass'], ['pass', 'pass'], ['pass', 'pass']] as Array<[string, string]>,
    a2: [['pass', 'fail'], ['pass', 'pass'], ['fail', 'fail']] as Array<[string, string]>,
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

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    benchmarks = [];
    trials = [];
    wireTable(context.prismaMock.benchmark, benchmarks);
    wireTable(context.prismaMock.benchmarkTrial, trials);
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
  });

  afterEach(() => jest.restoreAllMocks());

  const server = () => context.app.getHttpServer();
  const audits = (action: string) =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any) => c[0].data).filter((d: any) => d.action === action);

  describe('permissions', () => {
    it('401 without a token', async () => {
      const b = seed(baselineVerdicts);
      const c = seed(currentVerdicts);
      await request(server()).get(`${base}/${c.id}/compare?baseline=${b.id}`).expect(401);
      await request(server()).patch(`${base}/${c.id}`).send({ baselineId: b.id }).expect(401);
    });

    it('403 for a viewer; nothing changes', async () => {
      const b = seed(baselineVerdicts);
      const c = seed(currentVerdicts);
      const viewer = await createMockViewerUser(context);
      const h = authHeader(viewer.accessToken);
      await request(server()).get(`${base}/${c.id}/compare?baseline=${b.id}`).set(h).expect(403);
      await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: b.id }).expect(403);
      expect(benchmarks.find((x) => x.id === c.id)!.baselineId).toBeNull();
      expect(audits('benchmark.baseline_set')).toHaveLength(0);
    });
  });

  describe('GET /api/benchmarks/:id/compare', () => {
    it('404 for an unknown benchmark or baseline; 400 for a malformed id, no baseline, or itself', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const c = seed(currentVerdicts);
      await request(server()).get(`${base}/${randomUUID()}/compare?baseline=${c.id}`).set(h).expect(404);
      await request(server()).get(`${base}/${c.id}/compare?baseline=${randomUUID()}`).set(h).expect(404);
      await request(server()).get(`${base}/${c.id}/compare?baseline=nope`).set(h).expect(400);
      const none = await request(server()).get(`${base}/${c.id}/compare`).set(h).expect(400);
      expect(none.body.code).toBe('NO_BASELINE');
      const self = await request(server()).get(`${base}/${c.id}/compare?baseline=${c.id}`).set(h).expect(400);
      expect(self.body.code).toBe('INVALID_BASELINE');
    });

    it('409 BENCHMARK_SUITE_MISMATCH for another suite version or key', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const c = seed(currentVerdicts);
      const otherVersion = seed(baselineVerdicts, { suiteVersion: `${VERSION}-old` });
      const otherKey = seed(baselineVerdicts, { suiteKey: 'another-suite' });
      const r1 = await request(server()).get(`${base}/${c.id}/compare?baseline=${otherVersion.id}`).set(h).expect(409);
      expect(r1.body.code).toBe('BENCHMARK_SUITE_MISMATCH');
      const r2 = await request(server()).get(`${base}/${c.id}/compare?baseline=${otherKey.id}`).set(h).expect(409);
      expect(r2.body.code).toBe('BENCHMARK_SUITE_MISMATCH');
    });

    it('200: deltas, flipped questions with trial ids, commit, semantics and settings differences', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const b = seed(baselineVerdicts, { name: 'Base', commit: 'old0001' });
      const c = seed(currentVerdicts, {
        commit: 'new0002',
        semanticsState: 'modified',
        semanticsFingerprint: 'sha256:def',
        settingsSnapshot: {
          dataAgent: { fastPath: { enabled: false } },
          agentConfigs: { dataAgent: {} },
          benchmarks: { prices: [], healthMaxErrorRate: 0.5 },
        },
      });
      const res = await request(server()).get(`${base}/${c.id}/compare?baseline=${b.id}`).set(h).expect(200);
      const data = res.body.data;
      expect(data.format).toBe('benchmark-compare');
      expect(data.current).toMatchObject({ id: c.id, commit: 'new0002', semanticsState: 'modified', suiteKey: KEY });
      expect(data.baseline).toMatchObject({ id: b.id, name: 'Base', commit: 'old0001', semanticsState: 'factory' });
      expect(data.current.settingsSnapshot).toBeUndefined();
      expect(data.sameCommit).toBe(false);
      expect(data.sameSemantics).toBe(false);
      expect(data.settingsDifferences).toEqual(['dataAgent.fastPath.enabled']);
      expect(data.unmatchedArms).toEqual({ current: [], baseline: [] });
      expect(data.arms).toHaveLength(2);

      const a1 = data.arms.find((a: any) => a.current.ref === 'a1');
      expect(a1.matchedBy).toBe('ref');
      expect(a1.deltas.accuracy).toMatchObject({ direction: 'better', withinNoise: true, kind: 'rate' });
      expect(a1.deltas.latencyMedianMs).toMatchObject({ direction: 'same', withinNoise: true });
      expect(a1.flipped.fixed).toHaveLength(1);
      const fixed = a1.flipped.fixed[0];
      expect(fixed.questionId).toBe(questionIds[0]);
      const currentTrial = trials.find((t) => t.id === fixed.currentTrialId)!;
      const baselineTrial = trials.find((t) => t.id === fixed.baselineTrialId)!;
      expect(currentTrial).toMatchObject({ benchmarkId: c.id, armRef: 'a1', verdict: 'pass' });
      expect(baselineTrial).toMatchObject({ benchmarkId: b.id, armRef: 'a1', verdict: 'fail' });
      expect(a1.categories.length).toBeGreaterThan(0);

      const a2 = data.arms.find((a: any) => a.current.ref === 'a2');
      expect(a2.flipped.broken.map((f: any) => f.questionId)).toEqual([questionIds[0]]);
      expect(a2.flipped.fixed).toEqual([]);
      expect(a2.deltas.accuracy.direction).toBe('worse');
    });

    it('arms are matched by label when refs differ; unmatched arms are listed', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const b = seed(baselineVerdicts);
      const c = seed(
        { x1: currentVerdicts.a1, z9: currentVerdicts.a2 },
        {
          arms: [
            { ref: 'x1', label: 'gpt', provider: 'openai', mode: 'ontology' },
            { ref: 'z9', label: 'Gemini', provider: 'google', mode: 'ontology' },
          ],
        },
      );
      const res = await request(server()).get(`${base}/${c.id}/compare?baseline=${b.id}`).set(h).expect(200);
      const data = res.body.data;
      expect(data.arms.map((a: any) => [a.current.ref, a.baseline.ref, a.matchedBy])).toEqual([['x1', 'a1', 'label']]);
      expect(data.unmatchedArms.current.map((a: any) => a.ref)).toEqual(['z9']);
      expect(data.unmatchedArms.baseline.map((a: any) => a.ref)).toEqual(['a2']);
    });

    it('uses the stored baseline when ?baseline is omitted', async () => {
      const admin = await createMockAdminUser(context);
      const b = seed(baselineVerdicts);
      const c = seed(currentVerdicts, { baselineId: b.id });
      const res = await request(server()).get(`${base}/${c.id}/compare`).set(authHeader(admin.accessToken)).expect(200);
      expect(res.body.data.baseline.id).toBe(b.id);
    });
  });

  describe('PATCH /api/benchmarks/:id { baselineId }', () => {
    it('200: stores the baseline, audited with ids only; null clears it', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const b = seed(baselineVerdicts);
      const c = seed(currentVerdicts);
      const res = await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: b.id }).expect(200);
      expect(res.body.data).toMatchObject({ id: c.id, baselineId: b.id });
      expect(benchmarks.find((x) => x.id === c.id)!.baselineId).toBe(b.id);
      const [event] = audits('benchmark.baseline_set');
      expect(event).toMatchObject({
        actorUserId: admin.id,
        targetType: 'benchmark',
        targetId: c.id,
        meta: { baselineId: b.id, previousBaselineId: null },
      });

      const cleared = await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: null }).expect(200);
      expect(cleared.body.data.baselineId).toBeNull();
      expect(audits('benchmark.baseline_set')[1].meta).toEqual({ baselineId: null, previousBaselineId: b.id });
    });

    it('400 for an unknown baseline, itself, or a bad body; 404 for an unknown benchmark; 409 across suites', async () => {
      const admin = await createMockAdminUser(context);
      const h = authHeader(admin.accessToken);
      const c = seed(currentVerdicts);
      const other = seed(baselineVerdicts, { suiteVersion: `${VERSION}-old` });
      const unknown = await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: randomUUID() }).expect(400);
      expect(unknown.body.code).toBe('INVALID_BASELINE');
      const self = await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: c.id }).expect(400);
      expect(self.body.code).toBe('INVALID_BASELINE');
      await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: 'nope' }).expect(400);
      await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: c.id, name: 'x' }).expect(400);
      await request(server()).patch(`${base}/${c.id}`).set(h).send({}).expect(400);
      await request(server()).patch(`${base}/${randomUUID()}`).set(h).send({ baselineId: c.id }).expect(404);
      const mismatch = await request(server()).patch(`${base}/${c.id}`).set(h).send({ baselineId: other.id }).expect(409);
      expect(mismatch.body.code).toBe('BENCHMARK_SUITE_MISMATCH');
      expect(benchmarks.find((x) => x.id === c.id)!.baselineId).toBeNull();
      expect(audits('benchmark.baseline_set')).toHaveLength(0);
    });
  });
});

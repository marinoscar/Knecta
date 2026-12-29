/**
 * BM.20 (#257): ontology suites — the key, the version, the listing, the
 * start checks and the per-trial lookup, plus the runner and API wiring
 * (hold-out passed to the trial, `ontologies:read`, audit without text).
 */
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { hashSemanticModel } from '../../../semantic-models/utils/semantic-model-hash';
import {
  BENCHMARK_SUITE_KEY_PATTERN,
  MIN_VERIFIED_QUERIES,
  isOntologySuiteKey,
  ontologySuiteKey,
  ontologySuiteVersion,
  parseOntologySuiteKey,
  redactExecutionError,
  toSuiteQuestion,
} from '../ontology-suite';
import { OwnOntologySuiteService } from '../own-ontology-suite.service';
import { BenchmarksService } from '../../runner/benchmarks.service';
import { BenchmarksApiService } from '../../api/benchmarks-api.service';
import { FakePrisma } from '../../runner/__tests__/fake-prisma';

jest.spyOn(metrics, 'getMeter').mockReturnValue({ createCounter: () => ({ add: () => undefined }) } as any);
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';

const ONTOLOGY = '22222222-2222-4222-8222-222222222222';
const KEY = `ontology:${ONTOLOGY}`;
const MODEL = { semantic_model: [{ name: 'shop', datasets: [] }] };

const vq = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  ontologyId: ONTOLOGY,
  question: `Private question number ${n}?`,
  sql: `SELECT ${n} AS n FROM private_table`,
  notes: null,
  status: 'active',
  createdAt: new Date(2026, 0, n),
  ...over,
});

function fakeDb(opts: { queries?: any[]; ontology?: Record<string, unknown> | null; installs?: any[] } = {}) {
  const queries = opts.queries ?? [1, 2, 3, 4, 5].map((n) => vq(n));
  const ontology =
    opts.ontology === null
      ? null
      : {
          id: ONTOLOGY,
          name: 'Sales',
          description: 'Sales ontology',
          status: 'ready',
          // Switched off for the Data Agent: still a valid suite
          dataAgentEnabled: false,
          sourceModelHash: hashSemanticModel(MODEL),
          semanticModel: { sources: [{ key: 'main', connectionId: 'conn-1', databaseName: 'wh', connection: { name: 'Main', dbType: 'postgresql' } }], model: MODEL },
          ...(opts.ontology ?? {}),
        };
  const filterQ = (where: any) =>
    queries.filter(
      (q) =>
        (!where?.ontologyId || (typeof where.ontologyId === 'string' ? q.ontologyId === where.ontologyId : where.ontologyId.in.includes(q.ontologyId))) &&
        (!where?.status || q.status === where.status) &&
        (!where?.id?.in || where.id.in.includes(q.id)),
    );
  return {
    benchmarkSuiteInstall: { findMany: jest.fn().mockResolvedValue(opts.installs ?? []) },
    ontology: {
      findUnique: jest.fn().mockImplementation(async ({ where }: any) => (ontology && where.id === ontology.id ? ontology : null)),
      findMany: jest.fn().mockImplementation(async ({ where }: any) =>
        ontology && ontology.status === where.status && !(where.id?.notIn ?? []).includes(ontology.id) ? [ontology] : [],
      ),
    },
    dataAgentVerifiedQuery: {
      findMany: jest.fn().mockImplementation(async ({ where }: any) => filterQ(where)),
    },
  };
}

describe('ontology suite helpers', () => {
  it('parses and builds the key', () => {
    expect(ontologySuiteKey(ONTOLOGY)).toBe(KEY);
    expect(isOntologySuiteKey(KEY)).toBe(true);
    expect(isOntologySuiteKey('knecta-fixture')).toBe(false);
    expect(parseOntologySuiteKey(KEY)).toBe(ONTOLOGY);
    expect(parseOntologySuiteKey('ontology:not-a-uuid')).toBeNull();
    expect(BENCHMARK_SUITE_KEY_PATTERN.test(KEY)).toBe(true);
    expect(BENCHMARK_SUITE_KEY_PATTERN.test('knecta-fixture')).toBe(true);
    expect(BENCHMARK_SUITE_KEY_PATTERN.test('ontology:x')).toBe(false);
  });

  it('the version hashes the selected queries: order-free, changed by any edit', () => {
    const a = [vq(1), vq(2)];
    expect(ontologySuiteVersion(a)).toBe(ontologySuiteVersion([...a].reverse()));
    expect(ontologySuiteVersion(a)).toMatch(/^vq:[0-9a-f]{32}$/);
    expect(ontologySuiteVersion([vq(1), vq(2, { sql: 'SELECT 3' })])).not.toBe(ontologySuiteVersion(a));
    expect(ontologySuiteVersion([vq(1)])).not.toBe(ontologySuiteVersion(a));
  });

  it('a verified query becomes a `verified` question whose reference is its SQL', () => {
    expect(toSuiteQuestion(vq(1))).toEqual({ id: vq(1).id, question: vq(1).question, category: 'verified', referenceSql: vq(1).sql });
  });

  it('redacts quoted values of execution errors', () => {
    expect(redactExecutionError('invalid input syntax for type integer: "abc123"')).toBe('invalid input syntax for type integer: "…"');
    expect(redactExecutionError("value 'Acme' and Key (id)=(42)")).toBe("value '…' and Key (id)=(…)");
  });
});

describe('OwnOntologySuiteService', () => {
  it('lists ready ontologies with their active query count; available from 5 up', async () => {
    const service = new OwnOntologySuiteService(fakeDb() as any);
    const [suite] = await service.list();
    expect(suite).toMatchObject({
      key: KEY,
      kind: 'ontology',
      title: 'Sales',
      verifiedQueries: 5,
      minVerifiedQueries: MIN_VERIFIED_QUERIES,
      available: true,
      state: 'available',
      dataAgentEnabled: false,
    });
    // Counts and a hash: never a question or SQL
    expect(JSON.stringify(suite)).not.toContain('Private question');
    expect(JSON.stringify(suite)).not.toContain('private_table');
  });

  it('marks an ontology with fewer than 5 active queries; a disabled query does not count', async () => {
    const queries = [vq(1), vq(2), vq(3), vq(4), vq(5, { status: 'disabled' })];
    const [suite] = await new OwnOntologySuiteService(fakeDb({ queries }) as any).list();
    expect(suite).toMatchObject({ verifiedQueries: 4, available: false, state: 'too_few_verified_queries' });
  });

  it('leaves out a built-in suite ontology', async () => {
    const service = new OwnOntologySuiteService(fakeDb({ installs: [{ ontologyId: ONTOLOGY }] }) as any);
    expect(await service.list()).toEqual([]);
  });

  it('prepares a start on a switched-off ontology: selection, version and fingerprint', async () => {
    const service = new OwnOntologySuiteService(fakeDb() as any);
    const start = await service.prepareStart(KEY, [vq(2).id, vq(4).id]);
    expect(start.suiteKey).toBe(KEY);
    expect(start.questions.map((q) => q.id)).toEqual([vq(2).id, vq(4).id]);
    expect(start.suiteVersion).toBe(ontologySuiteVersion([vq(2), vq(4)]));
    expect(start.semanticsState).toBe('own');
    expect(start.semanticsFingerprint).toMatch(/^sha256:/);
  });

  it('refuses fewer than 5 active queries, an out-of-date ontology and an unknown one', async () => {
    await expect(new OwnOntologySuiteService(fakeDb({ queries: [vq(1)] }) as any).prepareStart(KEY)).rejects.toBeInstanceOf(ConflictException);
    await expect(
      new OwnOntologySuiteService(fakeDb({ ontology: { sourceModelHash: 'sha256:old' } }) as any).prepareStart(KEY),
    ).rejects.toMatchObject({ response: { code: 'ONTOLOGY_OUT_OF_DATE' } });
    await expect(new OwnOntologySuiteService(fakeDb({ ontology: null }) as any).prepareStart(KEY)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives a trial its question and the ontology connection; an edit after the start makes it an error', async () => {
    const ids = [1, 2, 3, 4, 5].map((n) => vq(n).id);
    const version = ontologySuiteVersion([1, 2, 3, 4, 5].map((n) => vq(n)));
    const ok = await new OwnOntologySuiteService(fakeDb() as any).trial({ suiteKey: KEY, suiteVersion: version }, ids, vq(3).id);
    expect(ok).toEqual({
      ok: true,
      question: toSuiteQuestion(vq(3)),
      target: { connectionId: 'conn-1', ontologyId: ONTOLOGY, databaseName: 'wh' },
    });

    const edited = [1, 2, 3, 4, 5].map((n) => vq(n, n === 3 ? { sql: 'SELECT 99' } : {}));
    const changed = await new OwnOntologySuiteService(fakeDb({ queries: edited }) as any).trial({ suiteKey: KEY, suiteVersion: version }, ids, vq(3).id);
    expect(changed).toEqual({ ok: false, reason: 'the verified queries changed since the benchmark started' });
  });

  it('runs each reference on the connection of its tables; one it cannot tell is an error, not a run elsewhere (#649)', async () => {
    const source = (key: string, databaseName: string) => ({ key, connectionId: `conn-${key}`, databaseName, connection: { name: key, dbType: 'postgresql' } });
    const queries = [
      vq(1, { sql: 'SELECT COUNT(*) FROM erp.public.orders' }),
      vq(2, { sql: 'SELECT COUNT(*) FROM ops.public.orders' }),
      vq(3, { sql: 'SELECT COUNT(*) FROM public.orders', sourceKey: 'ops' }),
      vq(4, { sql: 'SELECT COUNT(*) FROM public.orders' }),
      vq(5, { sql: 'SELECT COUNT(*) FROM erp.public.orders a JOIN ops.public.customers b ON a.customer_id = b.id' }),
    ];
    const service = new OwnOntologySuiteService(
      fakeDb({ queries, ontology: { semanticModel: { model: twoSourceModel(), sources: [source('ventas', 'erp'), source('ops', 'ops')] } } }) as any,
    );
    const at = (n: number) => service.trial({ suiteKey: KEY, suiteVersion: ontologySuiteVersion(queries) }, queries.map((q) => q.id), vq(n).id);
    expect(await at(1)).toMatchObject({ ok: true, target: { connectionId: 'conn-ventas', databaseName: 'erp' } });
    expect(await at(2)).toMatchObject({ ok: true, target: { connectionId: 'conn-ops', databaseName: 'ops' } });
    expect(await at(3)).toMatchObject({ ok: true, target: { connectionId: 'conn-ops', databaseName: 'ops' } });
    for (const n of [4, 5]) expect(await at(n)).toEqual({ ok: false, reason: expect.stringContaining('ventas') });
  });
});

describe('the runner on an ontology suite', () => {
  const settings = {
    getSettings: jest.fn().mockResolvedValue({
      dataAgent: {},
      agentConfigs: { dataAgent: {} },
      benchmarks: { enabled: true, defaultTrials: 1, defaultBudgetUsd: 5, trialTimeoutSeconds: 60, healthMaxErrorRate: 0.05, maxArms: 6 },
    }),
  };
  const llm = { modelFacts: jest.fn().mockResolvedValue([]), getEnabledProviders: jest.fn().mockResolvedValue([{ type: 'openai', name: 'OpenAI' }]) };

  function make(prisma: FakePrisma, executorCtx: any[]) {
    const db = fakeDb();
    const own = new OwnOntologySuiteService(db as any);
    const executor = {
      run: jest.fn().mockImplementation(async (trial: any, ctx: any) => {
        executorCtx.push(ctx);
        await prisma.benchmarkTrial.updateMany({ where: { id: trial.id, status: 'running' }, data: { status: 'completed', verdict: 'pass', costUsd: 0 } });
        return { trialId: trial.id, grade: { verdict: 'pass', failureReason: null, checks: [] }, costUsd: 0, costKnown: true };
      }),
    };
    const registry = { load: jest.fn(() => { throw new NotFoundException('no pack'); }) };
    const service = new BenchmarksService(prisma as any, registry as any, {} as any, executor as any, settings as any, llm as any, undefined, own);
    service.retryDelayMs = 1;
    return { service, registry };
  }

  it('starts, holds each query out of its own trial and audits ids and counts only', async () => {
    const prisma = new FakePrisma();
    const ctxs: any[] = [];
    const { service, registry } = make(prisma, ctxs);

    const b = await service.start({ name: 'Own', suiteKey: KEY, arms: [{ label: 'GPT', provider: 'openai' }], orderSeed: 1 }, { id: 'u-1' });
    await service.waitForIdle(b.id);

    expect(registry.load).not.toHaveBeenCalled();
    const row = prisma.benchmark.rows[0];
    expect(row).toMatchObject({ suiteKey: KEY, semanticsState: 'own', status: 'completed' });
    expect(row.suiteVersion).toBe(ontologySuiteVersion([1, 2, 3, 4, 5].map((n) => vq(n))));
    expect(prisma.benchmarkTrial.rows.map((t) => t.category)).toEqual(Array(5).fill('verified'));

    expect(ctxs).toHaveLength(5);
    for (const ctx of ctxs) {
      expect(ctx.ownOntology).toEqual({ heldOutVerifiedQueryIds: [ctx.question.id] });
      expect(ctx.suite).toEqual({ connectionId: 'conn-1', ontologyId: ONTOLOGY, databaseName: 'wh' });
    }

    const audit = JSON.stringify(prisma.auditEvent.rows);
    expect(audit).toContain('benchmark.started');
    expect(audit).not.toContain('Private question');
    expect(audit).not.toContain('private_table');
  });

  it('refuses a schema_only arm', async () => {
    const { service } = make(new FakePrisma(), []);
    await expect(
      service.start({ name: 'Own', suiteKey: KEY, arms: [{ label: 'Control', provider: 'openai', mode: 'schema_only' }] }, { id: 'u-1' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_BENCHMARK' } });
  });

  it('refuses a generated-semantics arm', async () => {
    const prisma = new FakePrisma();
    const { service } = make(prisma, []);
    await expect(
      service.start({ name: 'Own', suiteKey: KEY, arms: [{ label: 'Gen', provider: 'openai', semantics: 'generated' }] } as any, { id: 'u-1' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_BENCHMARK' } });
    expect(prisma.benchmark.rows).toHaveLength(0);
  });
});

describe('the API on an ontology suite', () => {
  it('starting or estimating needs ontologies:read as well', async () => {
    const runner = { start: jest.fn() };
    const api = new BenchmarksApiService({} as any, {} as any, runner as any, {} as any, {} as any, {} as any, {} as any);
    const body = { name: 'Own', suite: KEY, arms: [{ provider: 'openai', mode: 'ontology' as const }] } as any;
    await expect(api.start(body, { id: 'u-1', permissions: ['benchmarks:run'] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(api.estimate(body, { id: 'u-1', permissions: ['benchmarks:read'] })).rejects.toBeInstanceOf(ForbiddenException);
    expect(runner.start).not.toHaveBeenCalled();
  });

  it('estimating refuses a generated-semantics arm on an ontology suite', async () => {
    const own = { questions: jest.fn().mockResolvedValue([1, 2, 3, 4, 5].map((n) => toSuiteQuestion(vq(n)))) };
    const settings = { getSettings: jest.fn().mockResolvedValue({ benchmarks: { defaultTrials: 1, defaultBudgetUsd: 5 }, agentConfigs: {} }) };
    const llm = { modelFacts: jest.fn().mockResolvedValue([]), getEnabledProviders: jest.fn().mockResolvedValue([{ type: 'openai', name: 'OpenAI' }]) };
    const generated = { estimate: jest.fn() };
    const api = new BenchmarksApiService({} as any, {} as any, {} as any, settings as any, llm as any, generated as any, own as any);
    const body = { name: 'Own', suite: KEY, arms: [{ provider: 'openai', mode: 'ontology', semantics: 'generated' }] } as any;
    await expect(api.estimate(body, { id: 'u-1', permissions: ['benchmarks:read', 'ontologies:read'] })).rejects.toMatchObject({
      response: { code: 'INVALID_BENCHMARK' },
    });
    expect(generated.estimate).not.toHaveBeenCalled();
  });
});

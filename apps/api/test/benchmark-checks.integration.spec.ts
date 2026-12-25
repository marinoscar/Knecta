import request from 'supertest';
import { randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { JobRunner } from '../src/common/jobs/job-runner';
import { mockPrismaTransaction, resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { ComponentChecksService, INTERRUPTED_MESSAGE } from '../src/benchmarks/checks/component-checks.service';
import { KNECTA_FIXTURE_PACK } from '../src/benchmarks/packs/knecta-fixture/pack';
import { computeSemanticsFingerprint } from '../src/benchmarks/suites/semantics-fingerprint';
import { hashSemanticModel, hashVerifiedExamples } from '../src/semantic-models/utils/semantic-model-hash';

/**
 * BM.7 (#244): component-check routes with a mocked database (runs in CI).
 * The checks on a real installed suite are
 * benchmark-checks.pg.integration.spec.ts (opt-in).
 */
describe('Benchmark component checks API (Integration)', () => {
  let context: TestContext;
  const base = '/api/benchmarks/checks';
  const KEY = 'knecta-fixture';
  const VERSION = String(KNECTA_FIXTURE_PACK.version);

  const runRow = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    suiteKey: KEY,
    suiteVersion: VERSION,
    semanticsFingerprint: null,
    status: 'running',
    results: null,
    commit: null,
    startedAt: new Date(),
    completedAt: null,
    ...over,
  });
  const installRow = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    suiteKey: KEY,
    suiteVersion: VERSION,
    status: 'ready',
    connectionId: randomUUID(),
    semanticModelId: randomUUID(),
    ontologyId: randomUUID(),
    databaseName: 'knecta_benchmark',
    factoryModelHash: 'sha256:a',
    factoryExamplesHash: 'sha256:b',
    dataFingerprint: 'sha256:c',
    errorMessage: null,
    installedAt: new Date(),
    restoredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  });

  /** The results the background run stored (last update of the run row). */
  const storedResults = () => {
    const calls = context.prismaMock.benchmarkCheckRun.update.mock.calls;
    return calls[calls.length - 1]?.[0]?.data as any;
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    mockPrismaTransaction();
    context.prismaMock.benchmarkCheckRun.updateMany.mockResolvedValue({ count: 1 });
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
    context.prismaMock.benchmarkCheckRun.create.mockImplementation((async (args: any) => runRow(args.data)) as any);
    context.prismaMock.benchmarkCheckRun.update.mockResolvedValue({} as any);
  });

  afterEach(async () => {
    await context.app.get(ComponentChecksService).waitForIdle(KEY);
  });

  it('401 without a token; 403 for a viewer on start and read', async () => {
    await request(context.app.getHttpServer()).post(base).send({ suite: KEY }).expect(401);
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer()).post(base).set(authHeader(viewer.accessToken)).send({ suite: KEY }).expect(403);
    await request(context.app.getHttpServer())
      .get(`${base}/latest?suite=${KEY}`)
      .set(authHeader(viewer.accessToken))
      .expect(403);
    expect(context.prismaMock.benchmarkCheckRun.create).not.toHaveBeenCalled();
  });

  it('400 for a missing or malformed suite, 404 for an unknown suite', async () => {
    const admin = await createMockAdminUser(context);
    await request(context.app.getHttpServer()).post(base).set(authHeader(admin.accessToken)).send({}).expect(400);
    await request(context.app.getHttpServer()).post(base).set(authHeader(admin.accessToken)).send({ suite: 'Bad_Key' }).expect(400);
    await request(context.app.getHttpServer()).post(base).set(authHeader(admin.accessToken)).send({ suite: 'no-such-suite' }).expect(404);
    await request(context.app.getHttpServer()).get(`${base}/latest`).set(authHeader(admin.accessToken)).expect(400);
    await request(context.app.getHttpServer()).get(`${base}/not-a-uuid`).set(authHeader(admin.accessToken)).expect(400);
  });

  it('a suite that is not installed: 202, and every check is inconclusive with the reason', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
    const res = await request(context.app.getHttpServer())
      .post(base)
      .set(authHeader(admin.accessToken))
      .send({ suite: KEY })
      .expect(202);
    expect(res.body.data).toMatchObject({ suiteKey: KEY, suiteVersion: VERSION, status: 'running', semanticsFingerprint: null });
    await context.app.get(ComponentChecksService).waitForIdle(KEY);

    const data = storedResults();
    expect(data.status).toBe('completed');
    expect(data.results.checks.map((c: any) => [c.name, c.outcome])).toEqual([
      ['context_pack_recall', 'inconclusive'],
      ['join_paths', 'inconclusive'],
      ['value_index_matches', 'inconclusive'],
      ['semantic_model_vs_gold', 'inconclusive'],
    ]);
    expect(data.results.checks[0].reason).toContain('suite_not_installed');
    expect(res.body.data.progress).toMatchObject({ kind: 'component_checks', status: 'running', stepCount: 4 });
    expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'benchmark.checks_run',
        targetType: 'benchmark_check_run',
        meta: expect.objectContaining({ suiteKey: KEY, status: 'completed' }),
      }),
    });
  });

  it('an unready ontology gives inconclusive, never passed', async () => {
    const admin = await createMockAdminUser(context);
    const install = installRow();
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(install as any);
    context.prismaMock.semanticModel.findUnique.mockResolvedValue({ model: { semantic_model: [] } } as any);
    context.prismaMock.ontology.findUnique.mockResolvedValue({
      status: 'creating',
      sourceModelHash: 'sha256:a',
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    } as any);
    context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
    const res = await request(context.app.getHttpServer())
      .post(base)
      .set(authHeader(admin.accessToken))
      .send({ suite: KEY })
      .expect(202);
    expect(res.body.data.semanticsFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The same fingerprint the runner records on a benchmark (BM.11)
    expect(res.body.data.semanticsFingerprint).toBe(
      computeSemanticsFingerprint({
        suiteKey: KEY,
        suiteVersion: VERSION,
        modelHash: hashSemanticModel({ semantic_model: [] } as any),
        examplesHash: hashVerifiedExamples([]),
        dataFingerprint: install.dataFingerprint,
      }),
    );
    await context.app.get(ComponentChecksService).waitForIdle(KEY);

    const data = storedResults();
    expect(data.results.ontologyId).toBe(install.ontologyId);
    for (const check of data.results.checks) {
      expect(check.outcome).toBe('inconclusive');
      expect(check.reason).toContain('ontology_not_ready');
    }
  });

  it('GET latest and GET :id return the run; 404 when there is none', async () => {
    const admin = await createMockAdminUser(context);
    const row = runRow({
      status: 'completed',
      completedAt: new Date(),
      results: { checks: [{ name: 'join_paths', outcome: 'passed', total: 1, passed: 1, perQuestion: [] }] },
    });
    context.prismaMock.benchmarkCheckRun.findFirst.mockResolvedValue(row as any);
    const latest = await request(context.app.getHttpServer())
      .get(`${base}/latest?suite=${KEY}`)
      .set(authHeader(admin.accessToken))
      .expect(200);
    expect(latest.body.data).toMatchObject({ id: row.id, status: 'completed', results: { checks: [{ name: 'join_paths' }] } });
    expect(context.prismaMock.benchmarkCheckRun.findFirst).toHaveBeenCalledWith({
      where: { suiteKey: KEY },
      orderBy: { startedAt: 'desc' },
      include: { startedByUser: expect.anything() },
    });

    context.prismaMock.benchmarkCheckRun.findUnique.mockResolvedValue(row as any);
    const one = await request(context.app.getHttpServer()).get(`${base}/${row.id}`).set(authHeader(admin.accessToken)).expect(200);
    expect(one.body.data.id).toBe(row.id);

    context.prismaMock.benchmarkCheckRun.findFirst.mockResolvedValue(null);
    await request(context.app.getHttpServer()).get(`${base}/latest?suite=${KEY}`).set(authHeader(admin.accessToken)).expect(404);
    context.prismaMock.benchmarkCheckRun.findUnique.mockResolvedValue(null);
    await request(context.app.getHttpServer()).get(`${base}/${randomUUID()}`).set(authHeader(admin.accessToken)).expect(404);
  });

  it('409 CHECKS_RUNNING while a run of the suite is going', async () => {
    const admin = await createMockAdminUser(context);
    let release!: () => void;
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockReturnValue(
      new Promise((resolve) => (release = () => resolve(null))) as any,
    );
    const first = request(context.app.getHttpServer()).post(base).set(authHeader(admin.accessToken)).send({ suite: KEY });
    const firstDone = first.then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    const second = await request(context.app.getHttpServer())
      .post(base)
      .set(authHeader(admin.accessToken))
      .send({ suite: KEY })
      .expect(409);
    expect(second.body.code).toBe('CHECKS_RUNNING');
    release();
    expect((await firstDone).status).toBe(202);
  });

  it('marks runs interrupted by a restart failed', async () => {
    context.prismaMock.benchmarkCheckRun.findMany.mockResolvedValue([{ id: 'r1' }] as any);
    context.prismaMock.benchmarkCheckRun.findFirst.mockResolvedValue({ steps: null } as any);
    await context.app.get(JobRunner).sweep('benchmark_checks');
    expect(context.prismaMock.benchmarkCheckRun.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'r1', status: 'running' }),
      data: expect.objectContaining({ status: 'failed', results: { checks: [], error: INTERRUPTED_MESSAGE } }),
    });
  });
});

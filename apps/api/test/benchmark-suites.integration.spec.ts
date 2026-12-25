import request from 'supertest';
import { randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { mockPrismaTransaction, resetPrismaMock } from './mocks/prisma.mock';
import { fakeSuiteJobs } from './helpers/suite-jobs.fake';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';

/**
 * BM.6 (#243): benchmark suite routes with a mocked database (runs in CI).
 * The real install against PostgreSQL and Neo4j is
 * benchmark-suites.pg.integration.spec.ts (opt-in).
 */
describe('Benchmark suites API (Integration)', () => {
  let context: TestContext;
  const base = '/api/benchmarks/suites';

  const readyRow = () => ({
    id: randomUUID(),
    suiteKey: 'knecta-fixture',
    suiteVersion: '1',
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
  });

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
    Object.entries(fakeSuiteJobs().table).forEach(([method, fake]) => (context.prismaMock.benchmarkSuiteJob as any)[method].mockImplementation(fake));
    context.prismaMock.auditEvent.create.mockResolvedValue({} as any);
  });

  afterEach(async () => {
    await context.app.get(SuiteInstallService).waitForIdle('knecta-fixture');
  });

  it('401 without a token', async () => {
    await request(context.app.getHttpServer()).get(base).expect(401);
  });

  it('403 without benchmarks:read (viewer)', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer()).get(base).set(authHeader(viewer.accessToken)).expect(403);
  });

  it('403 on install without benchmarks:run (viewer), nothing written', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer())
      .post(`${base}/knecta-fixture/install`)
      .set(authHeader(viewer.accessToken))
      .expect(403);
    expect(context.prismaMock.benchmarkSuiteInstall.create).not.toHaveBeenCalled();
  });

  it('lists the built-in suites as not installed', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findMany.mockResolvedValue([]);
    context.prismaMock.ontology.findMany.mockResolvedValue([]);
    const res = await request(context.app.getHttpServer()).get(base).set(authHeader(admin.accessToken)).expect(200);
    const list = res.body.data;
    expect(list.map((s: any) => s.key)).toEqual(['knecta-fixture', 'knecta-scale', 'knecta-two-sources']);
    expect(list[0]).toMatchObject({ key: 'knecta-fixture', kind: 'built_in', state: 'not_installed', install: null });
    expect(list[1]).toMatchObject({ key: 'knecta-scale', kind: 'built_in', state: 'not_installed', install: null });
  });

  it('lists ready ontologies as ontology suites, available from 5 active verified queries (BM.20)', async () => {
    const admin = await createMockAdminUser(context);
    const ready = randomUUID();
    const small = randomUUID();
    context.prismaMock.benchmarkSuiteInstall.findMany.mockResolvedValue([]);
    context.prismaMock.ontology.findMany.mockResolvedValue([
      { id: ready, name: 'Sales', description: null, dataAgentEnabled: false, sourceModelHash: null, semanticModel: { model: {} } },
      { id: small, name: 'Support', description: 'Tickets', dataAgentEnabled: true, sourceModelHash: null, semanticModel: { model: {} } },
    ] as any);
    context.prismaMock.dataAgentVerifiedQuery.findMany.mockResolvedValue([
      ...[1, 2, 3, 4, 5].map((n) => ({ id: randomUUID(), ontologyId: ready, question: `Secret question ${n}`, sql: 'SELECT 1' })),
      { id: randomUUID(), ontologyId: small, question: 'Secret question 6', sql: 'SELECT 1' },
    ] as any);

    const res = await request(context.app.getHttpServer()).get(base).set(authHeader(admin.accessToken)).expect(200);
    const all = res.body.data;
    // Built-in packs come first, then the ontology suites
    const builtInKeys = all.filter((s: any) => s.kind !== 'ontology').map((s: any) => s.key);
    expect(builtInKeys).toContain('knecta-fixture');
    expect(all.map((s: any) => s.key)).toEqual([...builtInKeys, `ontology:${ready}`, `ontology:${small}`]);
    const list = [null, ...all.filter((s: any) => s.kind === 'ontology')];
    expect(list[1]).toMatchObject({ kind: 'ontology', title: 'Sales', verifiedQueries: 5, available: true, state: 'available', dataAgentEnabled: false });
    expect(list[2]).toMatchObject({ kind: 'ontology', verifiedQueries: 1, minVerifiedQueries: 5, available: false, state: 'too_few_verified_queries' });
    expect(JSON.stringify(all)).not.toContain('Secret question');

    const builtIn = await request(context.app.getHttpServer()).get(`${base}?kind=built_in`).set(authHeader(admin.accessToken)).expect(200);
    expect(builtIn.body.data.map((s: any) => s.key)).toEqual(builtInKeys);
    const own = await request(context.app.getHttpServer()).get(`${base}?kind=ontology`).set(authHeader(admin.accessToken)).expect(200);
    expect(own.body.data).toHaveLength(2);
    await request(context.app.getHttpServer()).get(`${base}?kind=other`).set(authHeader(admin.accessToken)).expect(400);
  });

  it('400 for a malformed key, 404 for an unknown suite', async () => {
    const admin = await createMockAdminUser(context);
    await request(context.app.getHttpServer()).get(`${base}/Bad_Key`).set(authHeader(admin.accessToken)).expect(400);
    await request(context.app.getHttpServer()).get(`${base}/no-such-suite`).set(authHeader(admin.accessToken)).expect(404);
  });

  it('returns the questions with reference SQL', async () => {
    const admin = await createMockAdminUser(context);
    const res = await request(context.app.getHttpServer())
      .get(`${base}/knecta-fixture/questions`)
      .set(authHeader(admin.accessToken))
      .expect(200);
    expect(res.body.data.total).toBe(101);
    expect(res.body.data.questions.find((q: any) => q.referenceSql)).toBeDefined();
  });

  it('install answers 202 and starts in the background; failure is recorded, never silent', async () => {
    const admin = await createMockAdminUser(context);
    const row = { ...readyRow(), status: 'installing', connectionId: null, semanticModelId: null, ontologyId: null };
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
    context.prismaMock.benchmarkSuiteInstall.create.mockResolvedValue(row);
    context.prismaMock.benchmarkSuiteInstall.updateMany.mockResolvedValue({ count: 1 });
    const res = await request(context.app.getHttpServer())
      .post(`${base}/knecta-fixture/install`)
      .set(authHeader(admin.accessToken))
      .expect(202);
    expect(res.body.data).toMatchObject({
      key: 'knecta-fixture',
      status: 'installing',
      progress: { kind: 'install', status: 'running', stepIndex: 1, stepCount: 6 },
    });
    await context.app.get(SuiteInstallService).waitForIdle('knecta-fixture');
    // No embedding key in the test environment: the install stops failed with the reason
    expect(context.prismaMock.benchmarkSuiteInstall.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed', errorMessage: expect.stringContaining('Embeddings are unavailable') }),
      }),
    );
  });

  it('install on a ready suite changes nothing', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(readyRow());
    const res = await request(context.app.getHttpServer())
      .post(`${base}/knecta-fixture/install`)
      .set(authHeader(admin.accessToken))
      .expect(202);
    expect(res.body.data.status).toBe('ready');
    expect(context.prismaMock.benchmarkSuiteInstall.create).not.toHaveBeenCalled();
    expect(context.prismaMock.benchmarkSuiteInstall.updateMany).not.toHaveBeenCalled();
  });

  it('restore is refused with 409 BENCHMARK_RUNNING while a benchmark is queued or running', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(readyRow());
    context.prismaMock.benchmark.count.mockResolvedValue(1);
    const res = await request(context.app.getHttpServer())
      .post(`${base}/knecta-fixture/restore`)
      .set(authHeader(admin.accessToken))
      .expect(409);
    expect(res.body.code).toBe('BENCHMARK_RUNNING');
    expect(context.prismaMock.benchmark.count).toHaveBeenCalledWith({
      where: { suiteKey: 'knecta-fixture', status: { in: ['queued', 'running'] } },
    });
    expect(context.prismaMock.benchmarkSuiteInstall.updateMany).not.toHaveBeenCalled();
  });

  it('uninstall and changes answer 404 when the suite is not installed', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue(null);
    await request(context.app.getHttpServer()).delete(`${base}/knecta-fixture`).set(authHeader(admin.accessToken)).expect(404);
    await request(context.app.getHttpServer())
      .get(`${base}/knecta-fixture/changes`)
      .set(authHeader(admin.accessToken))
      .expect(404);
  });

  it('a failed install shows the administrator SQL apart from the message', async () => {
    const admin = await createMockAdminUser(context);
    context.prismaMock.benchmarkSuiteInstall.findUnique.mockResolvedValue({
      ...readyRow(),
      status: 'failed',
      connectionId: null,
      semanticModelId: null,
      ontologyId: null,
      errorMessage: 'No privilege.\n\n-- SQL for a PostgreSQL administrator --\nALTER ROLE "knecta" CREATEROLE;',
    });
    const res = await request(context.app.getHttpServer())
      .get(`${base}/knecta-fixture`)
      .set(authHeader(admin.accessToken))
      .expect(200);
    expect(res.body.data.state).toBe('failed');
    expect(res.body.data.install).toMatchObject({
      errorMessage: 'No privilege.',
      adminSql: 'ALTER ROLE "knecta" CREATEROLE;',
      retryable: true,
    });
  });
});

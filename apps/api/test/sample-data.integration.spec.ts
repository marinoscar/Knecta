/**
 * #1007 over HTTP: who may call the three routes of the sample data, and what
 * each refusal says. Mocked Prisma and a stand-in for the server check; no job
 * runs. The install and the removal themselves run in
 * `sample-data.pg.integration.spec.ts`.
 */
import { randomBytes } from 'crypto';
import request from 'supertest';
import { DEFAULT_SYSTEM_SETTINGS } from '../src/common/types/settings.types';
import { PERMISSIONS } from '../src/common/constants/roles.constants';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { JobRunner } from '../src/common/jobs/job-runner';
import { sampleQuestions } from '../src/sample-data/adventure-works/kit';
import { SampleDatabase } from '../src/sample-data/sample-database';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser, createMockViewerUser, type TestUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

type Method = 'get' | 'post' | 'delete';
const ROUTES: [Method, string][] = [
  ['get', '/api/sample-data'],
  ['post', '/api/sample-data/install'],
  ['delete', '/api/sample-data'],
];
const NEEDS: [Method, string, string[]][] = [
  ['get', '/api/sample-data', [PERMISSIONS.SYSTEM_SETTINGS_READ]],
  [
    'post',
    '/api/sample-data/install',
    [PERMISSIONS.SYSTEM_SETTINGS_WRITE, PERMISSIONS.CONNECTIONS_WRITE, PERMISSIONS.SEMANTIC_MODELS_WRITE, PERMISSIONS.ONTOLOGIES_WRITE],
  ],
  [
    'delete',
    '/api/sample-data',
    [PERMISSIONS.SYSTEM_SETTINGS_WRITE, PERMISSIONS.CONNECTIONS_DELETE, PERMISSIONS.SEMANTIC_MODELS_DELETE, PERMISSIONS.ONTOLOGIES_DELETE],
  ],
];

describe('Sample data routes (#1007)', () => {
  let context: TestContext;
  let admin: TestUser;
  let db: any;
  let started: jest.SpyInstance;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  }, 60_000);
  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    admin = await createMockAdminUser(context);
    db = context.prismaMock;
    db.sampleDataInstall.findUnique.mockResolvedValue(null);
    db.dataAgentVerifiedQuery.findMany.mockResolvedValue([]);
    started = jest.spyOn(context.module.get(JobRunner, { strict: false }), 'start').mockImplementation(() => undefined as any);
    server({});
  });
  afterEach(() => jest.restoreAllMocks());

  /** What the PostgreSQL server says. */
  const server = ({ database = 'absent', role = 'absent', missing = [] as string[] }) =>
    jest.spyOn(SampleDatabase.prototype, 'inspect').mockResolvedValue({
      check: { databaseExists: false, roleExists: false, databaseComment: null, roleComment: null, adminSql: missing.length ? ['ALTER ROLE "knecta" CREATEDB;'] : [], missing },
      database: database as any,
      role: role as any,
    });

  const call = (method: Method, path: string, user: TestUser = admin) =>
    request(context.app.getHttpServer())[method](path).set(authHeader(user.accessToken));

  const installed = (values: Record<string, unknown> = {}) => ({
    id: '6f1c2a34-9b8e-4d51-a7c3-2e5f0b9d1a11',
    sampleKey: 'adventure-works',
    status: 'ready',
    kind: 'install',
    jobStatus: 'completed',
    steps: [],
    errorCode: null,
    databaseOwned: true,
    dataLoadedAt: new Date(),
    connectionId: 'c1',
    semanticModelId: 'm1',
    ontologyId: 'o1',
    connection: { id: 'c1', name: 'Adventure Works (sample)' },
    semanticModel: { id: 'm1', name: 'Adventure Works (sample)', status: 'ready' },
    ontology: { id: 'o1', name: 'Adventure Works (sample)', status: 'ready' },
    startedByUserId: admin.id,
    startedByUser: null,
    startedAt: new Date(),
    finishedAt: new Date(),
    installedAt: new Date(),
    updatedAt: new Date(),
    ...values,
  });

  /** The daily cap of everyone, used up (#1043). */
  const atCap = () => {
    const embeddings = context.module.get(EmbeddingService, { strict: false });
    jest.spyOn(embeddings, 'getEnabledProviders').mockReturnValue([{ name: embeddings.getDefaultProvider() }] as any);
    db.systemSettings.findUnique.mockResolvedValue(
      prismaRow('SystemSettings', { value: { ...DEFAULT_SYSTEM_SETTINGS, aiUsage: { defaultDailyTokenCap: 10_000 } }, updatedByUser: null }),
    );
    db.aiUsageEvent.aggregate.mockResolvedValue({ _sum: { totalTokens: 10_000 } });
  };

  /** A refused request: nothing was written and no job started. */
  async function refused(method: Method, path: string, status: number, body: Record<string, unknown>) {
    const response = await call(method, path).expect(status);
    expect(response.body).toMatchObject(body);
    for (const write of ['create', 'update', 'updateMany', 'delete']) expect(db.sampleDataInstall[write]).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
    return response.body;
  }

  describe('who may call them', () => {
    it.each(ROUTES)('401 without a session: %s %s', async (method, path) => {
      await request(context.app.getHttpServer())[method](path).expect(401);
    });

    it.each(ROUTES)('403 for a Contributor and a Viewer: %s %s', async (method, path) => {
      for (const user of [await createMockContributorUser(context), await createMockViewerUser(context)]) {
        await call(method, path, user).expect(403);
      }
      expect(db.sampleDataInstall.findUnique).not.toHaveBeenCalled();
      expect(started).not.toHaveBeenCalled();
    });

    it.each(NEEDS)('403 for %s %s without any one of its permissions', async (method, path, permissions) => {
      const account = await db.user.findUnique({ where: { id: admin.id } });
      const role = account.userRoles[0].role;
      const all = role.rolePermissions;
      for (const permission of permissions) {
        expect(all.map((rp: any) => rp.permission.name)).toContain(permission);
        role.rolePermissions = all.filter((rp: any) => rp.permission.name !== permission);
        await call(method, path).expect(403);
      }
      expect(started).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/sample-data/install', () => {
    const install = '/api/sample-data/install';

    it('202 with the install under way', async () => {
      db.sampleDataInstall.create.mockImplementation(async ({ data }: any) => ({ id: installed().id, ...data }));
      await call('post', install).expect(202);
      expect(db.sampleDataInstall.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'install', status: 'installing' }) });
      expect(started).toHaveBeenCalledTimes(1);
    });

    it('409 INSUFFICIENT_PRIVILEGE with what is missing and the SQL', async () => {
      server({ missing: ['create the sample database (CREATEDB)'] });
      await refused('post', install, 409, {
        code: 'INSUFFICIENT_PRIVILEGE',
        details: { missing: ['create the sample database (CREATEDB)'], adminSql: 'ALTER ROLE "knecta" CREATEDB;' },
      });
    });

    it.each(['database', 'role'])('409 DATABASE_EXISTS for a foreign %s', async (what) => {
      server({ [what]: 'foreign' });
      await refused('post', install, 409, { code: 'DATABASE_EXISTS' });
    });

    it('409 SEMANTIC_MODEL_NAME_TAKEN', async () => {
      db.semanticModel.findMany.mockResolvedValue([{ id: 'm9', name: 'adventure works (sample) ' }]);
      await refused('post', install, 409, { code: 'SEMANTIC_MODEL_NAME_TAKEN' });
    });

    it('409 SAMPLE_DATA_BUSY while a job runs', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(installed({ status: 'installing', jobStatus: 'running' }));
      await refused('post', install, 409, { code: 'SAMPLE_DATA_BUSY' });
    });
  });

  describe('at the daily token cap (#1043)', () => {
    beforeEach(() => atCap());

    it('429 TOKEN_BUDGET_EXCEEDED for an install, with nothing created', async () => {
      await refused('post', '/api/sample-data/install', 429, { code: 'TOKEN_BUDGET_EXCEEDED', details: { limit: 10_000, used: 10_000 } });
    });

    it('202 for an install that is complete, and for a removal', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(installed());
      db.dataAgentVerifiedQuery.findMany.mockResolvedValue(sampleQuestions());
      await call('post', '/api/sample-data/install').expect(202);
      expect(started).not.toHaveBeenCalled();

      db.semanticModel.findMany.mockResolvedValue([]);
      db.semanticModelRun.count.mockResolvedValue(0);
      db.ontology.findMany.mockResolvedValue([]);
      db.benchmark.count.mockResolvedValue(0);
      db.sampleDataInstall.updateMany.mockResolvedValue({ count: 1 });
      await call('delete', '/api/sample-data').expect(202);
      expect(started).toHaveBeenCalledTimes(1);
    });
  });

  describe('DELETE /api/sample-data', () => {
    const path = '/api/sample-data';

    beforeEach(() => {
      db.sampleDataInstall.findUnique.mockResolvedValue(installed());
      db.dataAgentVerifiedQuery.findMany.mockResolvedValue(sampleQuestions());
      db.semanticModel.findMany.mockResolvedValue([]);
      db.semanticModelRun.count.mockResolvedValue(0);
      db.ontology.findMany.mockResolvedValue([]);
      db.benchmark.count.mockResolvedValue(0);
    });

    it('202 with the removal under way', async () => {
      db.sampleDataInstall.updateMany.mockResolvedValue({ count: 1 });
      await call('delete', path).expect(202);
      expect(db.sampleDataInstall.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ kind: 'remove', status: 'removing' }) }));
      expect(started).toHaveBeenCalledTimes(1);
    });

    it('404 SAMPLE_DATA_NOT_INSTALLED', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(null);
      await refused('delete', path, 404, { code: 'SAMPLE_DATA_NOT_INSTALLED' });
    });

    it('409 SAMPLE_DATA_IN_USE with the models and ontologies in the way', async () => {
      const others = { semanticModels: [{ id: 'm2', name: 'Compras' }], ontologies: [{ id: 'o2', name: 'Ventas' }] };
      db.semanticModel.findMany.mockResolvedValue(others.semanticModels);
      db.ontology.findMany.mockResolvedValue(others.ontologies);
      await refused('delete', path, 409, { code: 'SAMPLE_DATA_IN_USE', details: others });
    });

    it('409 RUN_IN_PROGRESS while a generation run is live', async () => {
      db.semanticModelRun.count.mockResolvedValue(1);
      await refused('delete', path, 409, { code: 'RUN_IN_PROGRESS' });
    });

    it('409 BENCHMARK_RUNNING while a benchmark on its ontology is live', async () => {
      db.benchmark.count.mockResolvedValue(1);
      await refused('delete', path, 409, { code: 'BENCHMARK_RUNNING' });
      expect(db.benchmark.count).toHaveBeenCalledWith({ where: { suiteKey: 'ontology:o1', status: { in: ['queued', 'running'] } } });
    });

    it('409 SAMPLE_DATA_BUSY while its ontology is being built', async () => {
      db.sampleDataInstall.findUnique.mockResolvedValue(installed({ ontology: { id: 'o1', name: 'x', status: 'creating' } }));
      await refused('delete', path, 409, { code: 'SAMPLE_DATA_BUSY' });
    });
  });
});

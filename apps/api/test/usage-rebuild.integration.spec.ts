import { randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import { Prisma } from '@prisma/client';
import { JobRunner } from '../src/common/jobs/job-runner';
import { AnswerUsageJobsController, USAGE_REBUILD_RATE_LIMIT } from '../src/data-agent/usage/usage-rebuild.controller';
import { USAGE_REBUILD } from '../src/data-agent/usage/usage-rebuild.job';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockSystemSettings } from './fixtures/test-data.factory';
import { authHeader, createMockAdminUser, createMockContributorUser, type TestUser } from './helpers/auth-mock.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

/** #1055: the routes of a usage rebuild over HTTP with a mocked database. The work runs in `usage-rebuild.pg.integration.spec.ts`. */
describe('Usage rebuild routes (#1055)', () => {
  let context: TestContext;
  let admin: TestUser;
  let db: any;
  const ontologyId = randomUUID();
  const jobId = randomUUID();
  const base = `/api/ontologies/${ontologyId}/answers/usage/rebuild`;
  const ROUTES = [['post', base], ['get', `${base}/latest`], ['get', `${base}/${jobId}`], ['post', `${base}/${jobId}/cancel`]] as const;

  const row = (over: object = {}) => ({
    id: jobId,
    status: 'running',
    steps: [{ key: 'read_answers', state: 'running', done: 800, total: 1240, errorCode: null }],
    counts: { answersRead: 800, recordsWritten: 512, skipped: 288 },
    errorCode: null,
    cancelRequestedAt: null,
    startedAt: new Date(),
    finishedAt: null,
    updatedAt: new Date(),
    startedBy: { id: admin.id, displayName: 'Lucía Herrera', providerDisplayName: null },
    ...over,
  });
  const switches = (dataAgent: object) => {
    const settings: any = createMockSystemSettings();
    db.systemSettings.findUnique.mockResolvedValue({ ...settings, value: { ...settings.value, dataAgent } });
  };
  const send = (method: 'get' | 'post', url: string, user: TestUser = admin) =>
    request(context.app.getHttpServer())[method](url).set(authHeader(user.accessToken));

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  }, 60_000);
  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    await context.app.get(AnswerUsageJobsController).startLimiter.reset();
    db = context.prismaMock;
    db.$transaction.mockImplementation((work: any) => (typeof work === 'function' ? work(db) : Promise.all(work)));
    db.$queryRaw.mockImplementation(async (sql: any) => ((sql.strings ?? sql).join('').includes('FOR SHARE') ? [{ status: 'ready' }] : [{ total: 0 }]));
    db.dataAgentUsageRebuild.updateMany.mockResolvedValue({ count: 1 });
    admin = await createMockAdminUser(context);
    db.dataAgentUsageRebuild.create.mockResolvedValue(row({ steps: [], counts: {} }));
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(row());
    // The routes are under test, not the work
    jest.spyOn(JobRunner.prototype, 'start').mockImplementation((_type, job) => {
      job.close();
      return { id: job.id, done: Promise.resolve(undefined) };
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('starts one: 202 with the job, and an audit entry of ids only', async () => {
    const { body } = await send('post', base).expect(202);
    expect(body.data).toMatchObject({ jobId, progress: { kind: 'usage_rebuild', status: 'running', percent: 0, canCancel: true, counts: { answersRead: 0, recordsWritten: 0, skipped: 0 } } });
    expect(JobRunner.prototype.start).toHaveBeenCalledWith(USAGE_REBUILD, expect.anything(), expect.any(Function));
    expect(db.auditEvent.create.mock.calls.map(([{ data }]: any) => data)).toEqual([
      { actorUserId: admin.id, action: 'data_agent.usage_rebuild_started', targetType: 'ontology', targetId: ontologyId, meta: { ontologyId, jobId } },
    ]);
  });

  it('refuses a second one, an ontology that is being deleted and one that is not there', async () => {
    db.dataAgentUsageRebuild.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2002', clientVersion: 'x' }));
    expect((await send('post', base).expect(409)).body).toMatchObject({ code: 'USAGE_REBUILD_RUNNING', details: { jobId } });
    db.$queryRaw.mockResolvedValue([{ status: 'deleting' }]);
    expect((await send('post', base).expect(409)).body.code).toBe('ONTOLOGY_DELETING');
    db.$queryRaw.mockResolvedValue([]);
    await send('post', base).expect(404);
    expect(JobRunner.prototype.start).not.toHaveBeenCalled();
  });

  it(`allows ${USAGE_REBUILD_RATE_LIMIT} per minute`, async () => {
    for (let i = 0; i < USAGE_REBUILD_RATE_LIMIT; i++) await send('post', base).expect(202);
    const { body, headers } = await send('post', base).expect(429);
    expect(body.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(headers['retry-after'])).toBeGreaterThan(0);
  });

  it('reads one by its id, and the latest', async () => {
    for (const url of [`${base}/${jobId}`, `${base}/latest`]) {
      const { body } = await send('get', url).expect(200);
      expect(body.data).toMatchObject({ jobId, progress: { percent: 64, startedBy: { name: 'Lucía Herrera' }, counts: { answersRead: 800, recordsWritten: 512, skipped: 288 } } });
    }
    expect(db.dataAgentUsageRebuild.findFirst.mock.calls.map(([{ where }]: any) => where)).toEqual([{ id: jobId, ontologyId }, { ontologyId }]);
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(null);
    for (const url of [`${base}/${jobId}`, `${base}/latest`]) expect((await send('get', url).expect(404)).body.code).toBe('USAGE_REBUILD_NOT_FOUND');
    await send('get', `${base}/not-an-id`).expect(400);
  });

  it('cancels one that runs, and none that ended or is unknown', async () => {
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(row({ cancelRequestedAt: new Date() }));
    expect((await send('post', `${base}/${jobId}/cancel`).expect(202)).body.data.progress.canCancel).toBe(false);
    db.dataAgentUsageRebuild.updateMany.mockResolvedValue({ count: 0 });
    expect((await send('post', `${base}/${jobId}/cancel`).expect(409)).body.code).toBe('USAGE_REBUILD_NOT_RUNNING');
    db.dataAgentUsageRebuild.findFirst.mockResolvedValue(null);
    expect((await send('post', `${base}/${jobId}/cancel`).expect(404)).body.code).toBe('USAGE_REBUILD_NOT_FOUND');
  });

  it('needs data_agent:diagnostics, before the switches', async () => {
    switches({ usage: { enabled: false } });
    const contributor = await createMockContributorUser(context, 'c@example.com');
    for (const [method, url] of ROUTES) {
      await request(context.app.getHttpServer())[method](url).expect(401);
      await send(method, url, contributor).expect(403);
    }
  });

  it.each([{ usage: { enabled: false } }, { diagnostics: { enabled: false } }])('answers 404 while a switch is off: %j', async (off) => {
    switches(off);
    for (const [method, url] of ROUTES) await send(method, url).expect(404);
    expect(db.dataAgentUsageRebuild.findFirst).not.toHaveBeenCalled();
    expect(db.dataAgentUsageRebuild.create).not.toHaveBeenCalled();
  });
});

/**
 * #1261: the HTTP contract of the semantic model workbook: permissions, the
 * template download, refusals of an export, the rate limit and the job routes.
 * Prisma is mocked; a whole export against a real database is in
 * `semantic-model-excel.pg.integration.spec.ts`.
 */
import { Prisma } from '@prisma/client';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockContributorUser, type TestUser } from './helpers/auth-mock.helper';
import { prismaRow } from './helpers/prisma-row.helper';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { mockPrismaTransaction, resetPrismaMock } from './mocks/prisma.mock';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const JOB = '123e4567-e89b-42d3-a456-426614174999';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCUMENT = { version: '0.1.1', semantic_model: [{ name: 'shop', datasets: [] }] };

const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('Semantic model workbook (Integration, #1261)', () => {
  let context: TestContext;
  let db: any;
  let user: TestUser;

  const server = () => context.app.getHttpServer();
  const get = (path: string) => request(server()).get(`/api/semantic-models${path}`).set(authHeader(user.accessToken));
  const post = (path: string) => request(server()).post(`/api/semantic-models${path}`).set(authHeader(user.accessToken));

  const jobRow = (values: Record<string, unknown> = {}) =>
    prismaRow('ExcelJob', {
      id: JOB,
      kind: 'export',
      status: 'completed',
      semanticModelId: ID,
      ontologyId: null,
      newModelName: null,
      userId: user.id,
      steps: [],
      counts: { fileBytes: 3 },
      cancelRequestedAt: null,
      finishedAt: new Date(),
      ...values,
    });

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  }, 60000);

  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    db = context.prismaMock;
    mockPrismaTransaction();
    db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
    db.semanticModel.findUnique.mockResolvedValue({ status: 'ready', model: DOCUMENT });
    // A person of their own per test: the rate limit counts per person
    user = await createMockContributorUser(context);
  });

  const routes: Array<['get' | 'post', string]> = [
    ['get', '/excel/template'],
    ['post', `/${ID}/excel/export`],
    ['get', `/${ID}/excel/jobs/latest`],
    ['get', `/${ID}/excel/jobs/${JOB}`],
    ['post', `/${ID}/excel/jobs/${JOB}/cancel`],
    ['get', `/${ID}/excel/jobs/${JOB}/file`],
  ];

  it.each(routes)('%s %s is 401 without a token and 403 without semantic_models:read', async (method, path) => {
    await request(server())[method](`/api/semantic-models${path}`).expect(401);

    const stored: any = await db.user.findUnique({ where: { id: user.id } });
    for (const { role } of stored.userRoles) {
      role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== 'semantic_models:read');
    }
    await request(server())[method](`/api/semantic-models${path}`).set(authHeader(user.accessToken)).expect(403);
  });

  it('sends the blank template as a workbook attachment, with no job', async () => {
    const response = await get('/excel/template').buffer(true).parse(binary).expect(200);

    expect(response.headers['content-type']).toBe(XLSX_TYPE);
    expect(response.headers['content-disposition']).toBe('attachment; filename="knecta-semantic-model-template.xlsx"');
    expect(XLSX.read(response.body, { type: 'buffer' }).SheetNames).toEqual([
      'Start here',
      'Datasets',
      'Fields',
      'Relationships',
      'Metrics',
      'Domains',
      '_lists',
      '_knecta',
    ]);
    expect(db.excelJob.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown model', null, 404, undefined],
    ['a model without a document', { status: 'draft', model: null }, 409, 'MODEL_EMPTY'],
    ['a model being deleted', { status: 'deleting', model: DOCUMENT }, 409, 'SEMANTIC_MODEL_DELETING'],
  ])('refuses the export of %s', async (_name, model, status, code) => {
    db.semanticModel.findUnique.mockResolvedValue(model);

    const response = await post(`/${ID}/excel/export`).expect(status);

    if (code) expect(response.body.code).toBe(code);
    expect(db.excelJob.create).not.toHaveBeenCalled();
  });

  it('answers 409 EXCEL_JOB_RUNNING with the job that runs', async () => {
    db.excelJob.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('live', { code: 'P2002', clientVersion: 'test' }));
    db.excelJob.findMany.mockResolvedValue([]);
    db.excelJob.findFirst.mockResolvedValue({ id: JOB });

    const response = await post(`/${ID}/excel/export`).expect(409);

    expect(response.body).toMatchObject({ code: 'EXCEL_JOB_RUNNING', details: { jobId: JOB } });
  });

  it('refuses the eleventh export of one person in a minute', async () => {
    db.semanticModel.findUnique.mockResolvedValue(null);
    for (let i = 0; i < 10; i++) await post(`/${ID}/excel/export`).expect(404);

    const response = await post(`/${ID}/excel/export`).expect(429);

    expect(response.body.code).toBe('RATE_LIMITED');
    expect(response.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('answers 404 EXCEL_JOB_NOT_FOUND for a job that is not the caller’s, and asks only for theirs', async () => {
    db.excelJob.findFirst.mockResolvedValue(null);

    for (const path of [`/${ID}/excel/jobs/latest?kind=export`, `/${ID}/excel/jobs/${JOB}`, `/${ID}/excel/jobs/${JOB}/file`]) {
      expect((await get(path).expect(404)).body.code).toBe('EXCEL_JOB_NOT_FOUND');
    }
    expect((await post(`/${ID}/excel/jobs/${JOB}/cancel`).expect(404)).body.code).toBe('EXCEL_JOB_NOT_FOUND');
    for (const [{ where }] of db.excelJob.findFirst.mock.calls) expect(where).toMatchObject({ userId: user.id, semanticModelId: ID });
  });

  it('refuses another kind and an id that is no UUID', async () => {
    await get(`/${ID}/excel/jobs/latest?kind=template`).expect(400);
    await get(`/${ID}/excel/jobs/nope`).expect(400);
    await post('/nope/excel/export').expect(400);
  });

  it('downloads the file of a completed export', async () => {
    db.excelJob.findFirst.mockResolvedValue(jobRow());
    db.excelJobContent.findUnique.mockResolvedValue({ file: Buffer.from('abc'), fileName: 'shop.xlsx', report: null });

    const response = await get(`/${ID}/excel/jobs/${JOB}/file`).buffer(true).parse(binary).expect(200);

    expect(response.headers['content-type']).toBe(XLSX_TYPE);
    expect(response.headers['content-disposition']).toBe('attachment; filename="shop.xlsx"');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.toString()).toBe('abc');
  });

  it('has no file for a job that runs, and cannot stop one that ended', async () => {
    db.excelJob.findFirst.mockResolvedValue(jobRow({ status: 'running', finishedAt: null }));
    expect((await get(`/${ID}/excel/jobs/${JOB}/file`).expect(409)).body.code).toBe('EXCEL_FILE_NOT_READY');

    db.excelJob.updateMany.mockResolvedValue({ count: 0 });
    expect((await post(`/${ID}/excel/jobs/${JOB}/cancel`).expect(409)).body.code).toBe('EXCEL_JOB_NOT_RUNNING');
  });
});

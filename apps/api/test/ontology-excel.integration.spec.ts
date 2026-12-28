/**
 * #1264: the HTTP contract of the ontology workbook: permissions, the template
 * download, refusals of an export, the rate limit and the job routes. Prisma is
 * mocked; a whole export against a real database is in
 * `ontology-excel.pg.integration.spec.ts`.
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

const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe('Ontology workbook (Integration, #1264)', () => {
  let context: TestContext;
  let db: any;
  let user: TestUser;

  const server = () => context.app.getHttpServer();
  const get = (path: string) => request(server()).get(`/api/ontologies${path}`).set(authHeader(user.accessToken));
  const post = (path: string) => request(server()).post(`/api/ontologies${path}`).set(authHeader(user.accessToken));
  const excel = (path = '') => `/${ID}/business/excel${path}`;

  const jobRow = (values: Record<string, unknown> = {}) =>
    prismaRow('ExcelJob', {
      id: JOB,
      kind: 'export',
      status: 'completed',
      semanticModelId: null,
      ontologyId: ID,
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
    db.ontology.findUnique.mockResolvedValue({ status: 'ready' });
    db.ontologyConcept.count.mockResolvedValue(3);
    // A person of their own per test: the rate limit counts per person
    user = await createMockContributorUser(context);
  });

  const routes: Array<['get' | 'post', string]> = [
    ['get', '/excel/template'],
    ['get', '/business/template'],
    ['post', excel('/export')],
    ['get', excel('/jobs/latest')],
    ['get', excel(`/jobs/${JOB}`)],
    ['post', excel(`/jobs/${JOB}/cancel`)],
    ['get', excel(`/jobs/${JOB}/file`)],
  ];

  it.each(routes)('%s %s is 401 without a token and 403 without ontologies:read', async (method, path) => {
    await request(server())[method](`/api/ontologies${path}`).expect(401);

    const stored: any = await db.user.findUnique({ where: { id: user.id } });
    for (const { role } of stored.userRoles) {
      role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== 'ontologies:read');
    }
    await request(server())[method](`/api/ontologies${path}`).set(authHeader(user.accessToken)).expect(403);
  });

  it('sends the starter files as attachments, YAML by default, and refuses another format (#1294)', async () => {
    db.ontology.findUnique.mockClear();
    for (const [query, extension, type] of [
      ['', 'yaml', 'application/yaml'],
      ['?format=yaml', 'yaml', 'application/yaml'],
      ['?format=json', 'json', 'application/json'],
    ]) {
      const response = await get(`/business/template${query}`).expect(200);
      expect(response.headers['content-type']).toContain(type);
      expect(response.headers['content-disposition']).toBe(`attachment; filename="knecta-ontology-starter.${extension}"`);
    }
    await get('/business/template?format=xml').expect(400);
    expect(db.ontology.findUnique).not.toHaveBeenCalled();
  });

  it('sends the blank template as a workbook attachment, with no job and no ontology', async () => {
    db.ontology.findUnique.mockClear();

    const response = await get('/excel/template').buffer(true).parse(binary).expect(200);

    expect(response.headers['content-type']).toBe(XLSX_TYPE);
    expect(response.headers['content-disposition']).toBe('attachment; filename="knecta-ontology-template.xlsx"');
    expect(XLSX.read(response.body, { type: 'buffer' }).SheetNames).toEqual([
      'Start here',
      'Domains',
      'Concepts',
      'Attributes',
      'Relationships',
      '_lists',
      '_knecta',
    ]);
    expect(db.ontology.findUnique).not.toHaveBeenCalled();
    expect(db.excelJob.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown ontology', null, 3, 404, undefined],
    ['an ontology without concepts', { status: 'ready' }, 0, 409, 'BUSINESS_MODEL_EMPTY'],
    ['an ontology being deleted', { status: 'deleting' }, 3, 409, 'ONTOLOGY_DELETING'],
  ])('refuses the export of %s', async (_name, ontology, concepts, status, code) => {
    db.ontology.findUnique.mockResolvedValue(ontology);
    db.ontologyConcept.count.mockResolvedValue(concepts);

    const response = await post(excel('/export')).expect(status);

    if (code) expect(response.body.code).toBe(code);
    expect(db.excelJob.create).not.toHaveBeenCalled();
  });

  it('answers 409 EXCEL_JOB_RUNNING with the job that runs', async () => {
    db.excelJob.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('live', { code: 'P2002', clientVersion: 'test' }));
    db.excelJob.findMany.mockResolvedValue([]);
    db.excelJob.findFirst.mockResolvedValue({ id: JOB });

    const response = await post(excel('/export')).expect(409);

    expect(response.body).toMatchObject({ code: 'EXCEL_JOB_RUNNING', details: { jobId: JOB } });
  });

  it('refuses the eleventh export of one person in a minute', async () => {
    db.ontology.findUnique.mockResolvedValue(null);
    for (let i = 0; i < 10; i++) await post(excel('/export')).expect(404);

    const response = await post(excel('/export')).expect(429);

    expect(response.body.code).toBe('RATE_LIMITED');
    expect(response.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('answers 404 EXCEL_JOB_NOT_FOUND for a job that is not the caller’s, and asks only for theirs', async () => {
    db.excelJob.findFirst.mockResolvedValue(null);

    for (const path of [excel('/jobs/latest?kind=export'), excel(`/jobs/${JOB}`), excel(`/jobs/${JOB}/file`)]) {
      expect((await get(path).expect(404)).body.code).toBe('EXCEL_JOB_NOT_FOUND');
    }
    expect((await post(excel(`/jobs/${JOB}/cancel`)).expect(404)).body.code).toBe('EXCEL_JOB_NOT_FOUND');
    for (const [{ where }] of db.excelJob.findFirst.mock.calls) expect(where).toMatchObject({ userId: user.id, ontologyId: ID });
  });

  it('refuses another kind and an id that is no UUID', async () => {
    await get(excel('/jobs/latest?kind=template')).expect(400);
    await get(excel('/jobs/nope')).expect(400);
    await post('/nope/business/excel/export').expect(400);
  });

  it('downloads the file of a completed export', async () => {
    db.excelJob.findFirst.mockResolvedValue(jobRow());
    db.excelJobContent.findUnique.mockResolvedValue({ file: Buffer.from('abc'), fileName: 'ventas.xlsx', report: null });

    const response = await get(excel(`/jobs/${JOB}/file`)).buffer(true).parse(binary).expect(200);

    expect(response.headers['content-type']).toBe(XLSX_TYPE);
    expect(response.headers['content-disposition']).toBe('attachment; filename="ventas.xlsx"');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.toString()).toBe('abc');
  });

  it('has no file for a job that runs, and cannot stop one that ended', async () => {
    db.excelJob.findFirst.mockResolvedValue(jobRow({ status: 'running', finishedAt: null }));
    expect((await get(excel(`/jobs/${JOB}/file`)).expect(409)).body.code).toBe('EXCEL_FILE_NOT_READY');

    db.excelJob.updateMany.mockResolvedValue({ count: 0 });
    expect((await post(excel(`/jobs/${JOB}/cancel`)).expect(409)).body.code).toBe('EXCEL_JOB_NOT_RUNNING');
  });
});

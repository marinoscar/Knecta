/**
 * #1263: a new semantic model from a workbook, through the real API and a real
 * PostgreSQL: the blank template is checked, its source is chosen, the same
 * file is checked again and the model is created. The connection is a real one:
 * its tables are listed, nothing else is read.
 *
 * Opt-in, as `semantic-model-excel-import.pg`: EXCEL_IMPORT_IT_DATABASE names a
 * database; this spec may drop and create `<name>_new` and `<name>_new_wh`.
 *   EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js 'semantic-model-excel-new-model\.pg'
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import * as XLSX from 'xlsx';
import {
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
  seedDatabase,
  useEnvironment,
  type RealApp,
} from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const base = process.env.EXCEL_IMPORT_IT_DATABASE;
const describeIfDb = base ? describe : describe.skip;
const database = `${base}_new`;
const warehouse = `${base}_new_wh`;

jest.setTimeout(180_000);

const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

/** The header row of every sheet of the workbook. */
const HEADER = 4;

/** The workbook with one cell of the row whose `key` column holds `value` set ('' empties it). */
function edited(bytes: Buffer, sheet: string, key: string, value: string, column: string, text: string): Buffer {
  const book = XLSX.read(bytes, { type: 'buffer', cellStyles: true });
  const page = book.Sheets[sheet];
  const headers = XLSX.utils.sheet_to_json<string[]>(page, { header: 1, range: HEADER, blankrows: true })[0];
  const at = (name: string, row: number) => XLSX.utils.encode_cell({ r: row, c: headers.indexOf(name) });
  let row = HEADER + 1;
  while (page[at(key, row)]?.v !== value) {
    if (++row > 1000) throw new Error(`No ${value} in ${sheet}.${key}`);
  }
  if (text === '') delete page[at(column, row)];
  else page[at(column, row)] = { t: 's', v: text };
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}

describeIfDb('A new semantic model from a workbook (PostgreSQL, #1263)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let connectionId: string;
  let template: Buffer;

  const http = () => request(real.app.getHttpServer());
  const api = (method: 'get' | 'post', path: string, as = token) => http()[method](`/api/semantic-models${path}`).set('Authorization', `Bearer ${as}`);
  const mapping = () => ({ adventureworks: { connectionId, database: warehouse } });
  const counts = async () => ({
    models: await db.semanticModel.count(),
    elements: await db.semanticModelElement.count(),
    sources: await db.semanticModelSource.count(),
    versions: await db.changeVersion.count(),
  });

  async function ended(jobId: string) {
    let job: any;
    for (let i = 0; i < 900; i++) {
      job = (await api('get', `/excel/jobs/${jobId}`).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return job;
  }

  const startCheck = (input: { bytes?: Buffer; checkJobId?: string; name: string; sourceMap?: unknown }) => {
    const req = api('post', '/excel/check').field('name', input.name);
    if (input.sourceMap) req.field('sourceMap', JSON.stringify(input.sourceMap));
    if (input.checkJobId) req.field('checkJobId', input.checkJobId);
    return input.bytes ? req.attach('file', input.bytes, 'New_model.xlsx') : req;
  };

  async function checked(input: Parameters<typeof startCheck>[0]) {
    const started = (await startCheck(input).expect(202)).body.data;
    const job = await ended(started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return { jobId: started.jobId as string, job, report: job.report };
  }

  beforeAll(async () => {
    useEnvironment(database, {});
    await createFreshDatabase(database);
    await createFreshDatabase(warehouse);
    migrateDatabase(database);
    seedDatabase(database);
    const wh = await openClient(warehouse);
    await wh.query(
      'CREATE SCHEMA main; CREATE TABLE main.salesorderheader (salesorderid int PRIMARY KEY); CREATE TABLE main.salesorderdetail (salesorderid int, salesorderdetailid int PRIMARY KEY)',
    );
    await wh.end();
    real = await bootRealApp({ multipart: true });
    db = prismaFor(database);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    userId = (
      await db.user.create({ data: { email: 'ana.morales@example.test', displayName: 'Ana Morales', userRoles: { create: { roleId: role.id } } } })
    ).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['contributor'] });
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = randomUUID();
    await db.dataConnection.create({
      data: {
        id: connectionId,
        name: 'Ventas',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: warehouse,
        username: pgSettings.user,
        encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
        useSsl: false,
        lastTestResult: true,
        ownerUserId: userId,
      },
    });
    template = (await api('get', '/excel/template').buffer(true).parse(binary).expect(200)).body as Buffer;
  });

  // Checks and imports are each limited to ten per person and minute: every test starts anew
  beforeEach(() => {
    const { SemanticModelExcelNewModelService } = require('../src/semantic-models/excel/semantic-model-excel-new-model.service');
    const { ExcelRateLimit } = require('../src/excel-jobs/excel-rate-limit');
    Object.assign(real.module.get(SemanticModelExcelNewModelService, { strict: false }), { checks: new ExcelRateLimit(), imports: new ExcelRateLimit() });
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (base) {
      await dropDatabase(database);
      await dropDatabase(warehouse);
    }
  });

  it('asks for the source, checks the same file again with it, and creates the model with one version', async () => {
    const before = await counts();
    const first = await checked({ bytes: template, name: 'Sales from Excel' });
    expect(first.report).toMatchObject({
      valid: false,
      problemsTotal: 0,
      unmapped: [{ key: 'adventureworks', datasets: ['salesorderheader', 'salesorderdetail'], databases: ['adventureworks'] }],
      sources: { status: 'skipped' },
      choices: { name: 'Sales from Excel' },
    });
    expect(first.report.counts.dataset).toMatchObject({ added: 2, unchanged: 0 });
    await api('post', '/excel/import').send({ checkJobId: first.jobId }).expect(409).expect((res) => expect(res.body.code).toBe('CHECK_HAS_PROBLEMS'));

    const second = await checked({ checkJobId: first.jobId, name: 'Sales from Excel', sourceMap: mapping() });
    expect(second.report).toMatchObject({
      valid: true,
      problems: [],
      file: { name: 'New_model.xlsx', sameSubject: false },
      sources: { status: 'checked', missing: [], unchecked: [] },
      modelSources: [{ connectionId, databaseName: warehouse }],
      databasesChanged: [{ from: 'adventureworks', to: warehouse, datasets: 2 }],
    });
    expect(second.report.unmapped).toBeUndefined();
    expect(await counts()).toEqual(before);

    const started = (await api('post', '/excel/import').send({ checkJobId: second.jobId }).expect(202)).body.data;
    const job = await ended(started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    expect(job.report).toMatchObject({ modelVersion: 1, needsReview: second.report.changesTotal - second.report.counts.domain.added });

    const id = job.semanticModelId as string;
    const model = await db.semanticModel.findUniqueOrThrow({ where: { id }, include: { sources: true } });
    expect(model).toMatchObject({ name: 'Sales from Excel', status: 'ready', specValid: true, createdByUserId: userId, tableCount: 2, metricCount: 1 });
    expect(model.sources).toEqual([expect.objectContaining({ connectionId, databaseName: warehouse })]);
    expect((model.model as any).semantic_model[0].datasets.map((d: any) => d.source)).toEqual([
      `${warehouse}.main.salesorderheader`,
      `${warehouse}.main.salesorderdetail`,
    ]);
    const elements = await db.semanticModelElement.findMany({ where: { semanticModelId: id } });
    expect(elements.every((e) => e.origin === 'imported' && e.reviewStatus === 'needs_review' && e.inModel)).toBe(true);
    expect(await db.changeVersion.count({ where: { semanticModelId: id } })).toBe(1);
    const audit = await db.auditEvent.findMany({ where: { targetId: id } });
    expect(audit.map((a) => a.action)).toEqual(['semantic_model.created_from_file']);
    expect(audit[0].meta).toMatchObject({ format: 'xlsx', perKind: { dataset: 2, field: 8, relationship: 1, metric: 1 } });
    expect(JSON.stringify(audit[0].meta)).not.toMatch(/salesorder|New_model|Sales from Excel/i);
    expect(real.output.text).not.toMatch(/salesorderheader|New_model\.xlsx|Sales from Excel/);
    // The person's latest job of a new model is this one, and the model lists it too
    expect((await api('get', '/excel/jobs/latest?kind=import').expect(200)).body.data.jobId).toBe(started.jobId);
    expect((await api('get', `/${id}/excel/jobs/${started.jobId}`).expect(200)).body.data.kind).toBe('import');

    // The name is taken now: at the check, and at the import of a check made before
    await startCheck({ bytes: template, name: ' sales FROM excel ', sourceMap: mapping() })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('SEMANTIC_MODEL_NAME_TAKEN'));
    await api('post', '/excel/import').send({ checkJobId: second.jobId }).expect(409).expect((res) => expect(res.body.code).toBe('SEMANTIC_MODEL_NAME_TAKEN'));
  });

  it('a file with a row that needs fixing is not imported', async () => {
    const bytes = edited(template, 'Datasets', 'Name', 'salesorderdetail', 'Source', '');
    const { jobId, report } = await checked({ bytes, name: 'With a problem', sourceMap: mapping() });
    expect(report.valid).toBe(false);
    expect(report.problems).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'CELL_REQUIRED', sheet: 'Datasets', column: 'Source' })]));
    await api('post', '/excel/import').send({ checkJobId: jobId }).expect(409).expect((res) => expect(res.body.code).toBe('CHECK_HAS_PROBLEMS'));
  });

  it('refuses a request with both or neither of a file and a check, and a job of another person', async () => {
    await startCheck({ name: 'Nothing' }).expect(400);
    await startCheck({ bytes: template, checkJobId: randomUUID(), name: 'Both' }).expect(400);
    await startCheck({ checkJobId: randomUUID(), name: 'Unknown check' }).expect(404);
    await startCheck({ bytes: template, name: 'Unknown connection', sourceMap: { adventureworks: { connectionId: randomUUID(), database: null } } }).expect(404);
    const { jobId } = await checked({ bytes: template, name: 'Mine' });
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    const other = await db.user.create({ data: { email: 'bo@example.test', userRoles: { create: { roleId: role.id } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    const theirs = real.module.get(JwtService, { strict: false }).sign({ sub: other.id, email: other.email, roles: ['contributor'] });
    await api('get', `/excel/jobs/${jobId}`, theirs).expect(404);
    await api('post', '/excel/import', theirs).send({ checkJobId: jobId }).expect(404);
  });

  it('an import that fails at the write leaves no model', async () => {
    const { jobId } = await checked({ bytes: template, name: 'Refused write', sourceMap: mapping() });
    const before = await counts();
    await db.$executeRawUnsafe(`CREATE FUNCTION refuse_element() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse_element BEFORE INSERT ON semantic_model_elements FOR EACH ROW EXECUTE FUNCTION refuse_element()`);
    let job: any;
    try {
      const started = (await api('post', '/excel/import').send({ checkJobId: jobId }).expect(202)).body.data;
      job = await ended(started.jobId);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER refuse_element ON semantic_model_elements`);
      await db.$executeRawUnsafe(`DROP FUNCTION refuse_element()`);
    }
    expect([job.progress.status, job.progress.errorCode]).toEqual(['failed', 'internal']);
    expect(job.semanticModelId).toBeUndefined();
    expect(await counts()).toEqual(before);
  });

  it('a cancelled import leaves no model', async () => {
    const { jobId } = await checked({ bytes: template, name: 'Stopped', sourceMap: mapping() });
    const before = await counts();
    const { SemanticModelInterchangeService } = require('../src/semantic-models/interchange/semantic-model-interchange.service');
    const interchange = real.module.get(SemanticModelInterchangeService, { strict: false });
    const lookUp = interchange.checkSources.bind(interchange);
    let reached!: () => void;
    let release!: () => void;
    const atLookUp = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const spy = jest.spyOn(interchange, 'checkSources').mockImplementationOnce(async (...args: unknown[]) => {
      reached();
      await released;
      return lookUp(...args);
    });
    const started = (await api('post', '/excel/import').send({ checkJobId: jobId }).expect(202)).body.data;
    await atLookUp;
    await api('post', `/excel/jobs/${started.jobId}/cancel`).expect(202);
    release();
    const job = await ended(started.jobId);
    spy.mockRestore();
    expect(job.progress.status).toBe('cancelled');
    expect(job.semanticModelId).toBeUndefined();
    expect(await counts()).toEqual(before);
  });

  it('takes the Source keys of an exported file as the names to map', async () => {
    const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
    const table = (name: string, source: string) => ({ name, source, fields: [{ name: 'salesorderid', expression: expr('salesorderid') }] });
    const id = randomUUID();
    await db.semanticModel.create({
      data: {
        id,
        name: 'Two sources',
        status: 'ready',
        connectionId,
        databaseName: 'shop',
        ownerUserId: userId,
        sources: { create: ['shop', 'support'].map((key, position) => ({ connectionId, databaseName: key, key, position })) },
        model: {
          version: '0.1.1',
          semantic_model: [{ name: 'Two sources', datasets: [table('salesorderheader', 'shop.main.salesorderheader'), table('salesorderdetail', 'support.main.salesorderdetail')] }],
        } as any,
      },
    });
    const started = (await api('post', `/${id}/excel/export`).expect(202)).body.data;
    for (let i = 0; i < 600; i++) {
      if ((await api('get', `/${id}/excel/jobs/${started.jobId}`).expect(200)).body.data.progress.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const bytes = (await api('get', `/${id}/excel/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200)).body as Buffer;
    const first = await checked({ bytes, name: 'A copy' });
    expect(first.report.unmapped.map((u: any) => [u.key, u.datasets])).toEqual([
      ['shop', ['salesorderheader']],
      ['support', ['salesorderdetail']],
    ]);
    const target = { connectionId, database: warehouse };
    const second = await checked({ checkJobId: first.jobId, name: 'A copy', sourceMap: { shop: target, support: target } });
    expect(second.report).toMatchObject({ valid: true, sources: { status: 'checked', missing: [] } });
  });
});

/**
 * #1261: the export of a semantic model as a workbook, through the real API and
 * a real PostgreSQL: the job, the downloaded file cell by cell, what is written
 * and audited, two sources, and the time for 5,000 fields.
 *
 * Opt-in: runs only when EXCEL_EXPORT_IT_DATABASE names a database this spec
 * may drop, create, migrate and drop again, on the server of the AUTH_E2E_PG_*
 * variables (default postgres/postgres on 127.0.0.1:5432, CREATEDB needed).
 *   EXCEL_EXPORT_IT_DATABASE=excel_export npx jest --config ./test/jest.config.js 'semantic-model-excel\.pg'
 * EXCEL_EXPORT_IT_EVIDENCE=<file> keeps the exported Adventure Works workbook.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import request from 'supertest';
import { readCellText, textForCell } from '../src/common/excel/cell-text';
import { readWorkbook } from '../src/common/excel/workbook-reader';
import { MODEL_FORMAT, MODEL_SHEET_KEYS, modelRows, modelSheetSpecs } from '../src/semantic-models/excel/model-workbook';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const database = process.env.EXCEL_EXPORT_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

const SPECS = Object.values(modelSheetSpecs());
const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describeIfDb('Semantic model workbook export (PostgreSQL, #1261)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let connectionId: string;

  const adventureWorks = () =>
    load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;

  const api = (method: 'get' | 'post', path: string) =>
    request(real.app.getHttpServer())[method](`/api/semantic-models${path}`).set('Authorization', `Bearer ${token}`);

  async function makeModel(name: string, document: unknown, sources = ['adventureworks']): Promise<string> {
    const id = randomUUID();
    await db.semanticModel.create({
      data: {
        id,
        name,
        status: 'ready',
        connectionId,
        databaseName: sources[0],
        ownerUserId: userId,
        sources: { create: sources.map((key, position) => ({ connectionId, databaseName: key, key, position })) },
        model: document as any,
      },
    });
    return id;
  }

  /** Starts an export, waits for its end and downloads the workbook. */
  async function exported(modelId: string) {
    const started = (await api('post', `/${modelId}/excel/export`).expect(202)).body.data;
    let job = started;
    for (let i = 0; i < 900 && job.progress.status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      job = (await api('get', `/${modelId}/excel/jobs/${started.jobId}`).expect(200)).body.data;
    }
    expect(job.progress.status).toBe('completed');
    const download = await api('get', `/${modelId}/excel/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    return { job, download, bytes: download.body as Buffer, read: readWorkbook(download.body as Buffer, SPECS) };
  }

  const rowCounts = (read: ReturnType<typeof readWorkbook>) => MODEL_SHEET_KEYS.map((key) => read.sheets[key].rows.length);
  const stateOf = async (modelId: string) => ({
    model: await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } }),
    elements: await db.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } }),
    versions: await db.changeVersion.count({ where: { semanticModelId: modelId } }),
  });

  beforeAll(async () => {
    useEnvironment(database!, {});
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp();
    db = prismaFor(database!);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    userId = (await db.user.create({ data: { email: 'ana.morales@example.test', userRoles: { create: { roleId: role.id } } } })).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['contributor'] });
    connectionId = randomUUID();
    await db.dataConnection.create({ data: { id: connectionId, name: 'xl4', dbType: 'postgresql', host: 'localhost', port: 5432 } });
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) await dropDatabase(database);
  });

  it('exports the Adventure Works example, with an id on every row, and changes nothing but the first element rows', async () => {
    const id = await makeModel('Adventure Works sales', adventureWorks());
    const before = await stateOf(id);
    expect(before.elements).toEqual([]);

    const { job, download, bytes, read } = await exported(id);
    if (process.env.EXCEL_EXPORT_IT_EVIDENCE) writeFileSync(process.env.EXCEL_EXPORT_IT_EVIDENCE, bytes);

    expect(download.headers['content-disposition']).toBe('attachment; filename="Adventure_Works_sales.xlsx"');
    expect(job.file).toMatchObject({ name: 'Adventure_Works_sales.xlsx', size: bytes.length, version: before.model.modelVersion });
    expect(job.progress.steps.map((step: any) => [step.key, step.state])).toEqual([
      ['read_content', 'done'],
      ['write_workbook', 'done'],
      ['store_file', 'done'],
    ]);
    expect(rowCounts(read)).toEqual([14, 127, 12, 12, 2]);
    expect(read.meta).toMatchObject({ format: MODEL_FORMAT, semantic_model_id: id, model_version: String(before.model.modelVersion) });

    const after = await stateOf(id);
    expect(after.model).toEqual(before.model);
    expect(after.versions).toBe(before.versions);
    expect(after.elements).toHaveLength(14 + 127 + 12 + 12);
    const ids = new Map(after.elements.map((row) => [`${row.kind}:${row.key}`, row.id]));
    const expected = modelRows(before.model.model, ids, [{ key: 'adventureworks', connectionId, databaseName: 'adventureworks' }]);
    for (const [sheet, name, column] of [
      ['datasets', 'countryregioncurrency', 'name'],
      ['fields', 'currencyratedate', 'field'],
      ['metrics', 'net_sales_revenue', 'name'],
    ] as const) {
      const row = read.sheets[sheet].rows.find((r) => r.cells[column] === name)!;
      const source = expected[sheet].find((r) => r.cells[column] === name)!;
      expect(row.id).toBe(source.id);
      expect(row.id).toBeTruthy();
      // Every cell, as a reader of the file gets the stored text
      expect(row.cells).toEqual(Object.fromEntries(Object.entries(source.cells).map(([key, value]) => [key, readCellText(textForCell(value ?? ''))])));
    }

    const audit = await db.auditEvent.findMany({ where: { action: 'semantic_model.exported', targetId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorUserId).toBe(userId);
    expect(audit[0].meta).toEqual({ semanticModelId: id, format: 'xlsx', datasets: 14, fields: 127, relationships: 12, metrics: 12, domains: 2 });

    const again = await exported(id);
    expect(MODEL_SHEET_KEYS.map((key) => again.read.sheets[key].rows)).toEqual(MODEL_SHEET_KEYS.map((key) => read.sheets[key].rows));
    expect(await stateOf(id)).toEqual(after);
    // The log of the process holds no element name
    expect(real.output.text).not.toContain('currencyratedate');
    expect(real.output.text).not.toContain('net_sales_revenue');
  });

  it('has the Source key column for a model with two sources, and none for one', async () => {
    const two = await makeModel(
      'two sources',
      { version: '0.1.1', semantic_model: [{ name: 's', datasets: [{ name: 'orders', source: 'shop.public.orders', fields: [] }] }] },
      ['shop', 'support'],
    );
    const { bytes, read } = await exported(two);
    const XLSX = require('xlsx') as typeof import('xlsx');
    const headers = (workbook: Buffer) => XLSX.utils.sheet_to_json<string[]>(XLSX.read(workbook, { type: 'buffer' }).Sheets.Datasets, { header: 1 })[4];

    expect(headers(bytes)).toContain('Source key');
    expect(read.sheets.datasets.rows[0].cells.sourceKey).toBe('shop');
    const one = await exported(await makeModel('one source', adventureWorks()));
    expect(headers(one.bytes)).not.toContain('Source key');
  });

  it('exports 5,000 fields in under 30 s', async () => {
    const description = 'What one value of this column means to the people who ask about it. '.repeat(3);
    const id = await makeModel('large', {
      version: '0.1.1',
      semantic_model: [
        {
          name: 'large',
          datasets: Array.from({ length: 100 }, (_, d) => ({
            name: `table_${d}`,
            source: `shop.public.table_${d}`,
            fields: Array.from({ length: 50 }, (_, f) => ({
              name: `column_${f}`,
              description,
              ai_context: { synonyms: ['one', 'two', 'three'] },
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `column_${f}` }] },
            })),
          })),
        },
      ],
    });
    const began = Date.now();

    const { read, bytes } = await exported(id);

    const elapsed = Date.now() - began;
    process.stdout.write(`5,000 fields exported through the API in ${elapsed} ms (first element rows included), ${bytes.length} bytes\n`);
    expect(read.sheets.fields.rows).toHaveLength(5000);
    expect(elapsed).toBeLessThan(30_000);
    const second = Date.now();
    await exported(id);
    process.stdout.write(`5,000 fields exported again in ${Date.now() - second} ms\n`);
  });
});

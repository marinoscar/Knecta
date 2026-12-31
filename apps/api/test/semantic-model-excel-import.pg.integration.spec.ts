/**
 * #1262: the check and the import of a semantic model workbook, through the
 * real API and a real PostgreSQL: export, edit the file, check, import, and
 * what is written, versioned and audited.
 *
 * Opt-in: runs only when EXCEL_IMPORT_IT_DATABASE names a database this spec
 * may drop, create, migrate and drop again, on the server of the AUTH_E2E_PG_*
 * variables (default postgres/postgres on 127.0.0.1:5432, CREATEDB needed).
 *   EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js 'semantic-model-excel-import\.pg'
 * EXCEL_IMPORT_IT_EVIDENCE=<file> keeps the report of the Adventure Works check.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { ResponseSchemas } from './helpers/response-schema.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';
import { binary, Book } from './helpers/workbook-pg.helper';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';

const database = process.env.EXCEL_IMPORT_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

describeIfDb('Semantic model workbook import (PostgreSQL, #1262)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let connectionId: string;

  const adventureWorks = () =>
    load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;
  const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });

  const api = (method: 'get' | 'post' | 'put' | 'patch', path: string) =>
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

  async function ended(modelId: string, jobId: string) {
    let job: any;
    for (let i = 0; i < 900; i++) {
      job = (await api('get', `/${modelId}/excel/jobs/${jobId}`).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return job;
  }

  async function exported(modelId: string): Promise<Buffer> {
    const started = (await api('post', `/${modelId}/excel/export`).expect(202)).body.data;
    await ended(modelId, started.jobId);
    const file = await api('get', `/${modelId}/excel/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    return file.body as Buffer;
  }

  const upload = (modelId: string, bytes: Buffer, mode?: string, name = 'Quarterly_review.xlsx') => {
    const req = api('post', `/${modelId}/excel/check`);
    if (mode) req.field('mode', mode);
    return req.attach('file', bytes, name);
  };

  async function checked(modelId: string, bytes: Buffer, mode?: string) {
    const started = (await upload(modelId, bytes, mode).expect(202)).body.data;
    const job = await ended(modelId, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return { jobId: started.jobId as string, job, report: job.report };
  }

  async function imported(modelId: string, checkJobId: string, acceptOutdated?: boolean) {
    const started = (await api('post', `/${modelId}/excel/import`).send({ checkJobId, acceptOutdated }).expect(202)).body.data;
    const job = await ended(modelId, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return job.report;
  }

  const stateOf = async (modelId: string) => ({
    model: await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } }),
    elements: await db.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } }),
    versions: await db.changeVersion.count({ where: { semanticModelId: modelId } }),
  });
  const documentOf = async (modelId: string) => (await stateOf(modelId)).model.model as any;
  const rowOf = (modelId: string, kind: string, key: string) =>
    db.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: modelId, kind, key } });

  beforeAll(async () => {
    useEnvironment(database!, {});
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ multipart: true });
    db = prismaFor(database!);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    userId = (
      await db.user.create({ data: { email: 'ana.morales@example.test', displayName: 'Ana Morales', userRoles: { create: { roleId: role.id } } } })
    ).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['contributor'] });
    connectionId = randomUUID();
    await db.dataConnection.create({ data: { id: connectionId, name: 'xl5', ownerUserId: userId, dbType: 'postgresql', host: 'localhost', port: 5432 } });
  });

  // Exports, checks and imports are each limited to ten per person and minute: every test starts anew
  beforeEach(async () => {
    await db.rateLimitWindow.deleteMany();
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) await dropDatabase(database);
  });

  /** Export, check and import with no edit: the model, its rows and its history stay as they are. */
  async function roundTrip(modelId: string) {
    const bytes = await exported(modelId);
    const before = await stateOf(modelId);
    const { jobId, report } = await checked(modelId, bytes);
    expect(report).toMatchObject({ valid: true, changesTotal: 0, changes: [], outdated: null });
    expect(report.problems.filter((p: any) => p.severity === 'error')).toEqual([]);
    await imported(modelId, jobId);
    expect(await stateOf(modelId)).toEqual(before);
    return report;
  }

  const numberFormat = (format: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: format } }) }];

  const rich = () => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'rich',
        description: 'With everything a workbook does not show.',
        custom_extensions: [{ vendor_name: 'DBT', data: '{"team":"finance"}' }],
        datasets: [
          {
            name: 'orders',
            source: 'shop.public.orders',
            primary_key: ['id'],
            unique_keys: [['number', 'year']],
            custom_extensions: [{ vendor_name: 'DBT', data: 'kept' }],
            fields: [
              { name: 'id', expression: expr('id') },
              { name: 'number', expression: expr('number'), description: 'x'.repeat(40_000) },
              { name: 'year', expression: expr('year'), custom_extensions: numberFormat({ kind: 'year' }) },
              { name: 'amount', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'amount' }, { dialect: 'SNOWFLAKE', expression: '"AMOUNT"' }] } },
            ],
          },
          {
            name: 'open_orders',
            source: 'SELECT id FROM public.orders WHERE amount > 0',
            primary_key: ['id'],
            fields: [{ name: 'id', expression: expr('id') }],
          },
          { name: 'tickets', source: 'support.public.tickets', fields: [{ name: 'id', expression: expr('id') }] },
        ],
        metrics: [{ name: 'revenue', expression: expr('SUM(orders.amount)'), custom_extensions: numberFormat({ kind: 'unit', unit: 'a;b' }) }],
      },
    ],
  });

  it('writes nothing for a file without an edit: Adventure Works', async () => {
    const report = await roundTrip(await makeModel('Adventure Works sales', adventureWorks()));
    expect(report.counts.dataset).toEqual({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 14 });
    expect(report.counts.field.unchanged).toBe(127);
    expect(report.counts.domain.unchanged).toBe(2);
    expect(report.file).toMatchObject({ name: 'Quarterly_review.xlsx', sameSubject: true, rows: 167 });
  });

  it('writes nothing for two sources, a query dataset, several dialects, unknown extensions, unique keys and a 40,000-character text', async () => {
    await roundTrip(await makeModel('rich', rich(), ['shop', 'support']));
  });

  it('writes nothing for a model with a metric of a dataset, which its schema does not take', async () => {
    const document = rich() as any;
    document.semantic_model[0].datasets[0].metrics = [{ name: 'order_count', expression: expr('COUNT(orders.id)') }];
    await roundTrip(await makeModel('scoped', document, ['shop', 'support']));
  });

  it('changes exactly the edited description; an accepted field stays accepted', async () => {
    const id = await makeModel('one edit', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    const row = await rowOf(id, 'field', 'orders.year');
    await db.semanticModelElement.update({ where: { id: row.id }, data: { reviewStatus: 'accepted' } });
    // The first read of a history stores its first version
    await api('get', `/${id}/history`).expect(200);
    const before = await stateOf(id);

    const { jobId, report } = await checked(id, new Book(bytes).edit('Fields', 'Field', 'year', 'Description', 'The year of the order.').bytes());
    expect(report.changes).toHaveLength(1);
    expect(report.counts.field).toMatchObject({ changed: 1, unchanged: 5 });
    const result = await imported(id, jobId);

    const expected = before.model.model as any;
    expected.semantic_model[0].datasets[0].fields[2].description = 'The year of the order.';
    expect(await documentOf(id)).toEqual(expected);
    expect(await rowOf(id, 'field', 'orders.year')).toMatchObject({ id: row.id, reviewStatus: 'accepted', editedByUser: true });
    const after = await stateOf(id);
    expect(after.versions).toBe(before.versions + 1);
    expect(result).toMatchObject({ modelVersion: before.model.modelVersion + 1, needsReview: 0 });
  });

  it('changes and empties a number format, as one version', async () => {
    const id = await makeModel('number formats', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    await api('get', `/${id}/history`).expect(200);
    const before = await stateOf(id);
    const book = new Book(bytes)
      .edit('Fields', 'Field', 'year', 'Number format', '')
      .edit('Metrics', 'Name', 'revenue', 'Number format', 'Amount; 2 decimals; USD');

    const { jobId, report } = await checked(id, book.bytes());
    expect(report.changes.map((c: any) => [c.kind, c.fields])).toEqual([
      ['field', ['Number format']],
      ['metric', ['Number format']],
    ]);
    await imported(id, jobId);

    const [model] = (await documentOf(id)).semantic_model;
    expect(model.datasets[0].fields[2].custom_extensions).toBeUndefined();
    expect(model.metrics[0].custom_extensions).toEqual(numberFormat({ kind: 'amount', decimals: 2, currency: 'USD' }));
    expect((await stateOf(id)).versions).toBe(before.versions + 1);
  });

  it('renames an accepted field: the same element row, still accepted, and its history', async () => {
    const id = await makeModel('field rename', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    const row = await rowOf(id, 'field', 'orders.amount');
    await db.semanticModelElement.update({ where: { id: row.id }, data: { reviewStatus: 'accepted' } });
    await api('get', `/${id}/history`).expect(200);
    const before = await stateOf(id);

    const { jobId, report } = await checked(id, new Book(bytes).edit('Fields', 'Field', 'amount', 'Field', 'total_amount').bytes());
    expect(report.valid).toBe(true);
    expect(report.counts.field).toMatchObject({ renamed: 1, added: 0, removed: 0 });
    await imported(id, jobId);

    expect(await rowOf(id, 'field', 'orders.total_amount')).toMatchObject({ id: row.id, reviewStatus: 'accepted', editedByUser: true });
    const after = await stateOf(id);
    expect(after.elements).toHaveLength(before.elements.length);
    expect(after.versions).toBe(before.versions + 1);
    const history = (await api('get', `/${id}/elements/${row.id}/history`).expect(200)).body.data;
    expect(JSON.stringify(history)).toContain('orders.amount');
    expect(JSON.stringify(history)).toContain('orders.total_amount');
  });

  it('keeps the element rows, reviews and history of a rename, and follows it', async () => {
    const id = await makeModel('Adventure Works renamed', adventureWorks());
    const bytes = await exported(id);
    const relationship = (await documentOf(id)).semantic_model[0].relationships[0];
    const dataset = await rowOf(id, 'dataset', relationship.to);
    const column = relationship.to_columns[0];
    const field = await rowOf(id, 'field', `${relationship.to}.${column}`);
    await db.semanticModelElement.updateMany({ where: { id: { in: [dataset.id, field.id] } }, data: { reviewStatus: 'accepted' } });
    const join = await rowOf(id, 'relationship', relationship.name);
    await db.semanticModelElement.update({ where: { id: join.id }, data: { checkStatus: 'passed', reviewStatus: 'accepted' } });
    const described = (await documentOf(id)).semantic_model[0].datasets.find((d: any) => d.name === relationship.from);
    await api('get', `/${id}/history`).expect(200);
    const before = await stateOf(id);

    const book = new Book(bytes).edit('Datasets', 'Name', relationship.to, 'Name', 'renamed_table').edit(
      'Datasets',
      'Name',
      described.name,
      'Description',
      'An edited description.',
    );
    const { jobId, report } = await checked(id, book.bytes());
    if (process.env.EXCEL_IMPORT_IT_EVIDENCE) writeFileSync(process.env.EXCEL_IMPORT_IT_EVIDENCE, JSON.stringify(report, null, 2));
    expect(report.valid).toBe(true);
    expect(report.counts.dataset).toMatchObject({ renamed: 1, changed: 1, added: 0, removed: 0 });
    const renamed = report.changes.find((c: any) => c.change === 'renamed');
    expect(renamed).toMatchObject({ kind: 'dataset', key: 'renamed_table', previousKey: relationship.to, sheet: 'Datasets', changedSince: false });
    expect(renamed.followed.relationships).toBeGreaterThan(0);
    await imported(id, jobId);

    expect(await rowOf(id, 'dataset', 'renamed_table')).toMatchObject({ id: dataset.id, reviewStatus: 'accepted', editedByUser: true });
    expect(await rowOf(id, 'field', `renamed_table.${column}`)).toMatchObject({ id: field.id, reviewStatus: 'accepted' });
    // Only the name of its end changed: the check still holds
    expect(await rowOf(id, 'relationship', relationship.name)).toMatchObject({ id: join.id, reviewStatus: 'accepted', checkStatus: 'passed' });
    const after = await stateOf(id);
    expect(after.versions).toBe(before.versions + 1);
    expect(after.elements).toHaveLength(before.elements.length);
    const history = (await api('get', `/${id}/elements/${dataset.id}/history`).expect(200)).body.data;
    expect(JSON.stringify(history)).toContain(relationship.to);
    expect(JSON.stringify(history)).toContain('renamed_table');
    // No name of an element or of the file, and no cell, in the log or the audit
    const audit = await db.auditEvent.findMany({ where: { action: 'semantic_model.imported', targetId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toMatchObject({ format: 'xlsx', mode: 'merge', renamed: expect.any(Number) });
    for (const secret of ['renamed_table', 'Quarterly_review', 'An edited description.']) {
      expect(JSON.stringify(audit)).not.toContain(secret);
      expect(real.output.text).not.toContain(secret);
    }
  });

  it('swaps the names of two datasets, each keeping its row', async () => {
    const id = await makeModel('swap', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    const orders = await rowOf(id, 'dataset', 'orders');
    const tickets = await rowOf(id, 'dataset', 'tickets');
    const book = new Book(bytes);
    const [a, b] = [book.find('Datasets', 'Name', 'orders'), book.find('Datasets', 'Name', 'tickets')];
    book.set('Datasets', a, 'Name', 'tickets').set('Datasets', b, 'Name', 'orders');
    // A field row names its dataset: it follows by its id
    const { jobId, report } = await checked(id, book.bytes());
    expect(report.problems.filter((p: any) => p.severity === 'error')).toEqual([]);
    await imported(id, jobId);

    expect((await rowOf(id, 'dataset', 'tickets')).id).toBe(orders.id);
    expect((await rowOf(id, 'dataset', 'orders')).id).toBe(tickets.id);
    expect((await documentOf(id)).semantic_model[0].metrics[0].expression.dialects[0].expression).toBe('SUM(tickets.amount)');
  });

  it('imports an edit into a model that already fails the schema, and says so as a warning', async () => {
    const document = rich() as any;
    document.semantic_model[0].datasets[0].metrics = [{ name: 'order_count', expression: expr('COUNT(orders.id)') }];
    const id = await makeModel('scoped edit', document, ['shop', 'support']);
    const bytes = await exported(id);

    const { jobId, report } = await checked(id, new Book(bytes).edit('Fields', 'Field', 'year', 'Description', 'Edited.').bytes());
    expect(report.valid).toBe(true);
    expect(report.problems.map((p: any) => [p.severity, p.code])).toContainEqual(['warning', 'ALREADY_IN_MODEL']);
    await imported(id, jobId);
    const expected = document;
    expected.semantic_model[0].datasets[0].fields[2].description = 'Edited.';
    expect(await documentOf(id)).toEqual(expected);
  });

  it('refuses a new expression the schema does not take, at its row', async () => {
    const id = await makeModel('new dataset', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    const { report } = await checked(id, new Book(bytes).edit('Datasets', 'Name', 'tickets', 'Source', '').bytes());
    expect(report.valid).toBe(false);
    expect(report.problems[0]).toMatchObject({ severity: 'error', sheet: 'Datasets', row: expect.any(Number) });
  });

  it('removes in replace mode only, with a rename into the name it frees and a changed join', async () => {
    const id = await makeModel('Adventure Works replaced', adventureWorks());
    const bytes = await exported(id);
    const relationships = (await documentOf(id)).semantic_model[0].relationships as any[];
    const [gone, edited] = relationships;
    const removedRow = await rowOf(id, 'relationship', gone.name);
    const editedRow = await rowOf(id, 'relationship', edited.name);
    await db.semanticModelElement.update({ where: { id: editedRow.id }, data: { checkStatus: 'passed', reviewStatus: 'accepted' } });
    const before = await stateOf(id);
    const file = () => new Book(bytes).remove('Relationships', 'Name', gone.name).edit('Relationships', 'Name', edited.name, 'Name', gone.name);

    // Merge removes nothing: the name is still taken
    const merged = await checked(id, file().bytes(), 'merge');
    expect(merged.report.counts.relationship.removed).toBe(0);
    expect(merged.report.valid).toBe(false);

    const { jobId, report } = await checked(id, file().bytes(), 'replace');
    expect(report.problems.filter((p: any) => p.severity === 'error')).toEqual([]);
    expect(report.counts.relationship).toMatchObject({ removed: 1, renamed: 1, unchanged: relationships.length - 2 });
    expect(report.changes[0]).toMatchObject({ change: 'removed', key: gone.name, row: null });
    await imported(id, jobId);

    expect((await rowOf(id, 'relationship', gone.name)).id).toBe(editedRow.id);
    expect(await db.semanticModelElement.findUnique({ where: { id: removedRow.id } })).toBeNull();
    const after = await stateOf(id);
    expect(after.elements).toHaveLength(before.elements.length - 1);
    expect((await documentOf(id)).semantic_model[0].relationships).toHaveLength(relationships.length - 1);
  });

  it('keeps what a changed join or formula was checked for from counting', async () => {
    const id = await makeModel('joins', adventureWorks());
    const bytes = await exported(id);
    const model = (await documentOf(id)).semantic_model[0];
    const relationship = model.relationships[0];
    const row = await rowOf(id, 'relationship', relationship.name);
    await db.semanticModelElement.update({ where: { id: row.id }, data: { checkStatus: 'passed', reviewStatus: 'accepted' } });
    const from = model.datasets.find((d: any) => d.name === relationship.from);
    const column = from.fields.find((f: any) => !relationship.from_columns.includes(f.name)).name;

    const { jobId, report } = await checked(id, new Book(bytes).edit('Relationships', 'Name', relationship.name, 'From columns', column).bytes());
    expect(report.valid).toBe(true);
    await imported(id, jobId);

    expect(await rowOf(id, 'relationship', relationship.name)).toMatchObject({
      id: row.id,
      reviewStatus: 'accepted',
      checkStatus: 'not_checked',
      editedByUser: true,
    });
  });

  it('moves a rejected element with its renamed dataset', async () => {
    const id = await makeModel('rejected', rich(), ['shop', 'support']);
    await api('get', `/${id}/elements`).expect(200);
    const field = await rowOf(id, 'field', 'tickets.id');
    const row = await db.semanticModelElement.create({
      data: {
        semanticModelId: id,
        kind: 'field',
        key: 'tickets.old',
        origin: field.origin,
        reviewStatus: 'rejected',
        checkStatus: 'not_checked',
        inModel: false,
        proposal: { kind: 'field', key: 'tickets.old', dataset: 'tickets', fragment: { name: 'old', expression: expr('old') } },
      },
    });
    const bytes = await exported(id);

    const { jobId } = await checked(id, new Book(bytes).edit('Datasets', 'Name', 'tickets', 'Name', 'cases').bytes());
    await imported(id, jobId);

    const moved = await db.semanticModelElement.findUniqueOrThrow({ where: { id: row.id } });
    expect(moved).toMatchObject({ key: 'cases.old', reviewStatus: 'rejected', inModel: false });
    expect(moved.proposal).toMatchObject({ key: 'cases.old', dataset: 'cases' });
    expect((await rowOf(id, 'field', 'cases.id')).id).toBe(field.id);
  });

  it('reports rows that need fixing, completes the check and refuses its import', async () => {
    const id = await makeModel('problems', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    const { jobId, report } = await checked(id, new Book(bytes).edit('Fields', 'Field', 'year', 'Expression', '').bytes());
    expect(report.valid).toBe(false);
    expect(report.problems[0]).toMatchObject({ severity: 'error', sheet: 'Fields', row: expect.any(Number) });
    const res = await api('post', `/${id}/excel/import`).send({ checkJobId: jobId }).expect(409);
    expect(res.body.code).toBe('CHECK_HAS_PROBLEMS');
  });

  it('takes no notice of the Check column: a wrong formula, a deleted column or "OK" on a bad row', async () => {
    const id = await makeModel('check column', rich(), ['shop', 'support']);
    const bytes = await exported(id);
    // One good edit and one bad row, so that there is something for Check to be wrong about
    const file = () =>
      new Book(bytes)
        .edit('Fields', 'Field', 'number', 'Description', 'Edited.')
        .edit('Fields', 'Field', 'year', 'Expression', '');
    const result = async (book: Book) => {
      const { report } = await checked(id, book.bytes());
      const { valid, counts, changes, changesTotal, problems } = report;
      return { valid, counts, changes, changesTotal, problems };
    };
    const bad = file().find('Fields', 'Field', 'year');
    const expected = await result(file());
    expect(expected.valid).toBe(false);
    expect(expected.problems[0]).toMatchObject({ severity: 'error', sheet: 'Fields' });

    const good = file().find('Fields', 'Field', 'number');
    expect(await result(file().formula('Fields', good, 'Check', '"Fix: wrong"', 'Fix: wrong'))).toEqual(expected);
    expect(await result(file().drop('Fields', 'Check'))).toEqual(expected);
    expect(await result(file().set('Fields', bad, 'Check', 'OK'))).toEqual(expected);
  });

  describe('a file of an older version', () => {
    /** Changes one description through the API, after the export. */
    async function editInKnecta(id: string, key: string, description: string) {
      const row = await rowOf(id, 'field', key);
      const version = (await stateOf(id)).model.modelVersion;
      const element = (await api('get', `/${id}/elements/${row.id}`).expect(200)).body.data;
      const res = await api('put', `/${id}/elements/${row.id}`)
        .set('If-Match', String(version))
        .send({ fragment: { ...element.fragment, description } });
      expect([res.status, res.status === 200 ? '' : JSON.stringify(res.body)]).toEqual([200, '']);
    }

    it('names who changed what, marks what both changed and needs acceptOutdated', async () => {
      const id = await makeModel('outdated', rich(), ['shop', 'support']);
      const bytes = await exported(id);
      await editInKnecta(id, 'orders.year', 'Changed in Knecta.');
      await editInKnecta(id, 'orders.id', 'Only in Knecta.');

      const file = new Book(bytes).edit('Fields', 'Field', 'year', 'Description', 'Changed in the file.').bytes();
      const { jobId, report } = await checked(id, file);
      expect(report.outdated).toMatchObject({ changedByTotal: 1, marked: true, changedBy: [{ displayName: 'Ana Morales' }] });
      // The file still has the old text of orders.id too: importing it would undo that change
      expect(report.changes.map((c: any) => [c.key, c.changedSince])).toEqual([
        ['orders.id', true],
        ['orders.year', true],
      ]);

      const refused = await api('post', `/${id}/excel/import`).send({ checkJobId: jobId }).expect(409);
      expect(refused.body.code).toBe('WORKBOOK_OUTDATED');
      await imported(id, jobId, true);
      expect((await documentOf(id)).semantic_model[0].datasets[0].fields[2].description).toBe('Changed in the file.');
    });

    it('marks an element renamed in Knecta since the file', async () => {
      const id = await makeModel('renamed there', rich(), ['shop', 'support']);
      const bytes = await exported(id);
      const row = await rowOf(id, 'field', 'orders.year');
      const element = (await api('get', `/${id}/elements/${row.id}`).expect(200)).body.data;
      await api('put', `/${id}/elements/${row.id}`)
        .set('If-Match', String((await stateOf(id)).model.modelVersion))
        .send({ fragment: { ...element.fragment, name: 'order_year' } })
        .expect(200);

      const { report } = await checked(id, bytes);
      // The file still says the old name: importing it would rename the field back
      expect(report.changes).toHaveLength(1);
      expect(report.changes[0]).toMatchObject({ kind: 'field', change: 'renamed', changedSince: true });
    });

    it('refuses a model that changed after the check', async () => {
      const id = await makeModel('stale', rich(), ['shop', 'support']);
      const bytes = await exported(id);
      const { jobId } = await checked(id, new Book(bytes).edit('Fields', 'Field', 'year', 'Description', 'In the file.').bytes());
      await editInKnecta(id, 'orders.id', 'After the check.');
      const res = await api('post', `/${id}/excel/import`).send({ checkJobId: jobId }).expect(409);
      expect(res.body.code).toBe('MODEL_VERSION_STALE');
    });

    it('marks no row when the history of the file version is gone', async () => {
      const id = await makeModel('history gone', rich(), ['shop', 'support']);
      const bytes = await exported(id);
      await editInKnecta(id, 'orders.id', 'Changed in Knecta.');
      await db.changeVersion.deleteMany({ where: { semanticModelId: id } });

      const { report } = await checked(id, bytes);
      expect(report.outdated).toMatchObject({ marked: false, changedByTotal: 0 });
      expect(report.changes.every((c: any) => c.changedSince === false)).toBe(true);
    });
  });

  it('matches a file of another model by name, with a warning', async () => {
    const one = await makeModel('source model', rich(), ['shop', 'support']);
    const two = await makeModel('other model', rich(), ['shop', 'support']);
    const { report } = await checked(two, await exported(one));
    expect(report).toMatchObject({ valid: true, changesTotal: 0, outdated: null, file: { sameSubject: false } });
    expect(report.problems.map((p: any) => p.code)).toContain('FROM_ANOTHER_MODEL');
  });

  it('fails a check of a workbook that is not one of a semantic model', async () => {
    const id = await makeModel('not knecta', rich(), ['shop', 'support']);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a']]), 'Sheet1');
    const started = (await upload(id, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })).expect(202)).body.data;
    const job = await ended(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['failed', 'workbook_not_knecta']);
  });

  // ─── What the file takes from the ontologies (OSL.9, #1512) ──────────────

  describe('impact on the ontologies of the model', () => {
    const column = (name: string) => ({ name, expression: expr(name) });
    const suppliers = (): any => ({
      version: '0.1.1',
      semantic_model: [
        {
          name: 'suppliers',
          datasets: [
            { name: 'suppliers', source: 'shop.public.suppliers', fields: [column('id'), column('legal_name')] },
            { name: 'contracts', source: 'shop.public.contracts', fields: [column('contract_no'), column('amount')] },
            { name: 'supplier_sites', source: 'shop.public.supplier_sites', fields: [column('site_id'), column('city')] },
            { name: 'open_contracts', source: 'SELECT contract_no FROM public.contracts', primary_key: ['contract_no'], fields: [column('contract_no')] },
          ],
        },
      ],
    });
    const datasetsOf = (document: any) => document.semantic_model[0].datasets as any[];
    const NOTHING = { concepts: [], verifiedQueries: 0, ontologiesToRebuild: [], hidden: { concepts: 0, verifiedQueries: 0, ontologies: 0 } };

    async function ontology(modelId: string, name: string, owner: string, concepts: [string, string][], sql: string[] = []) {
      const model = await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
      const { id } = await db.ontology.create({
        data: {
          name,
          semanticModelId: modelId,
          status: 'ready',
          ownerUserId: owner,
          createdByUserId: owner,
          sourceModelHash: hashSemanticModel(model.model as any),
          sourceModelVersion: model.modelVersion,
        },
      });
      await db.ontologyBusinessModel.create({ data: { ontologyId: id, name } });
      for (const [concept, expression] of concepts) {
        const row = await db.ontologyConcept.create({ data: { ontologyId: id, name: concept.replace(' ', ''), displayName: concept, type: 'entity' } });
        await db.ontologyConceptMapping.create({ data: { ontologyId: id, conceptId: row.id, objectMappings: [{ expression }] } });
      }
      for (const statement of sql) {
        await db.dataAgentVerifiedQuery.create({
          data: { ontologyId: id, question: `${name}: ${statement}`, sql: statement, status: 'active', createdByUserId: owner } as any,
        });
      }
      return id;
    }

    /** Two ontologies of Ana and one of another person that she cannot reach, all on one model. */
    async function withOntologies(name: string) {
      const modelId = await makeModel(name, suppliers(), ['shop']);
      // Stored as an import stores it, so that the same file again changes nothing
      await importFile(modelId, suppliers(), 'replace', false);
      const other = await db.user.create({ data: { email: `${randomUUID()}@example.test`, displayName: 'Mateo Solano' } });
      const management = await ontology(
        modelId,
        'Supplier management',
        userId,
        [
          ['Contract', 'contracts.contract_no'],
          ['Open contract', 'open_contracts.contract_no'],
          ['Site', 'supplier_sites.city'],
          ['Supplier', 'suppliers.legal_name'],
        ],
        ['SELECT COUNT(*) FROM public.contracts'],
      );
      const finance = await ontology(modelId, 'Finance', userId, [['Payment', 'contracts.amount']]);
      await ontology(modelId, 'Private ontology', other.id, [['Secret contract', 'contracts.amount']], ['SELECT SUM(amount) FROM public.contracts']);
      return { modelId, management, finance };
    }

    const ontologyState = async (modelId: string) =>
      JSON.stringify([
        await db.ontology.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } }),
        await db.ontologyConceptMapping.findMany({ where: { ontology: { semanticModelId: modelId } }, orderBy: { id: 'asc' } }),
        await db.dataAgentVerifiedQuery.findMany({ where: { ontology: { semanticModelId: modelId } }, orderBy: { id: 'asc' } }),
      ]);

    async function importFile(modelId: string, document: unknown, mode: 'replace' | 'merge', dryRun: boolean) {
      const { modelVersion } = (await stateOf(modelId)).model;
      const res = await api('post', `/${modelId}/import`)
        .set('If-Match', `"${modelVersion}"`)
        .send({ document: JSON.stringify(document), format: 'json', mode, dryRun })
        .expect(200);
      const { buildOpenApiDocument } = require('../src/openapi/openapi-document');
      expect(new ResponseSchemas(buildOpenApiDocument(real.app)).problems('post', '/api/semantic-models/{id}/import', 200, res.body)).toEqual([]);
      return res.body.data;
    }

    const concept = (ontologyId: string, ontologyName: string, displayName: string, reason: string, table: string, renamedTo?: string) => ({
      ontologyId,
      ontologyName,
      name: displayName.replace(' ', ''),
      displayName,
      reason,
      table,
      ...(renamedTo ? { renamedTo } : {}),
    });

    it('a removed table, field and query dataset: two ontologies, numbers only for the unreachable one, the same applied', async () => {
      const { modelId, management, finance } = await withOntologies('impact of a file');
      const next = suppliers();
      next.semantic_model[0].datasets = datasetsOf(next).filter((d) => !['contracts', 'open_contracts'].includes(d.name));
      datasetsOf(next)[0].fields.pop();
      const before = await ontologyState(modelId);

      const dry = await importFile(modelId, next, 'replace', true);
      expect(dry.impact).toEqual({
        concepts: [
          concept(finance, 'Finance', 'Payment', 'table_removed', 'contracts'),
          concept(management, 'Supplier management', 'Contract', 'table_removed', 'contracts'),
          concept(management, 'Supplier management', 'Open contract', 'table_removed', 'open_contracts'),
          concept(management, 'Supplier management', 'Supplier', 'field_removed', 'suppliers'),
        ],
        verifiedQueries: 1,
        ontologiesToRebuild: expect.arrayContaining([
          { id: management, name: 'Supplier management' },
          { id: finance, name: 'Finance' },
        ]),
        hidden: { concepts: 1, verifiedQueries: 1, ontologies: 1 },
      });
      expect(dry.impact.ontologiesToRebuild).toHaveLength(2);
      expect(JSON.stringify(dry)).not.toContain('Secret');
      expect(JSON.stringify(dry)).not.toContain('Private ontology');

      const applied = await importFile(modelId, next, 'replace', false);
      expect(applied.impact).toEqual(dry.impact);
      expect(await ontologyState(modelId)).toEqual(before);
      const audit = await db.auditEvent.findMany({ where: { targetId: modelId } });
      expect(audit).not.toHaveLength(0);
      for (const name of ['Payment', 'Open contract', 'Supplier management']) {
        expect(JSON.stringify(audit)).not.toContain(name);
        expect(real.output.text).not.toContain(name);
      }
    });

    it('takes nothing in merge mode, and nothing for a file without a change', async () => {
      const { modelId } = await withOntologies('impact of a merge');
      const next = suppliers();
      next.semantic_model[0].datasets = datasetsOf(next).slice(0, 1);
      datasetsOf(next)[0].description = 'Who we buy from.';

      expect((await importFile(modelId, suppliers(), 'replace', true)).impact).toEqual(NOTHING);
      const merged = await importFile(modelId, next, 'merge', true);
      expect(merged.impact).toMatchObject({ concepts: [], verifiedQueries: 0, hidden: { concepts: 0, verifiedQueries: 0 } });
    });

    it('reads a new name in a YAML or JSON file as a removal: nothing is guessed', async () => {
      const { modelId, management } = await withOntologies('impact of a new name');
      const next = suppliers();
      datasetsOf(next)[2].name = 'vendor_sites';

      const { impact } = await importFile(modelId, next, 'replace', true);
      expect(impact.concepts).toEqual([concept(management, 'Supplier management', 'Site', 'table_removed', 'supplier_sites')]);
    });

    it('a workbook: a renamed table and a renamed field, in the report of the check and of the import', async () => {
      const { modelId, management } = await withOntologies('impact of a workbook');
      const bytes = await exported(modelId);
      const book = new Book(bytes)
        .edit('Datasets', 'Name', 'supplier_sites', 'Name', 'vendor_sites')
        .edit('Fields', 'Field', 'legal_name', 'Field', 'registered_name');
      const before = await ontologyState(modelId);

      const { jobId, report } = await checked(modelId, book.bytes());
      expect(report.impact).toEqual({
        concepts: [
          concept(management, 'Supplier management', 'Site', 'table_renamed', 'supplier_sites', 'vendor_sites'),
          concept(management, 'Supplier management', 'Supplier', 'field_renamed', 'suppliers', 'registered_name'),
        ],
        verifiedQueries: 0,
        ontologiesToRebuild: expect.any(Array),
        hidden: { concepts: 0, verifiedQueries: 0, ontologies: 1 },
      });
      const result = await imported(modelId, jobId);
      expect(result.impact).toEqual(report.impact);
      expect(await ontologyState(modelId)).toEqual(before);
      const job = await db.excelJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(JSON.stringify(job)).not.toContain('Supplier management');
    });

    it('a workbook: a removed field, and nothing when the file is as exported', async () => {
      const { modelId, management } = await withOntologies('impact of a workbook removal');
      const bytes = await exported(modelId);
      expect((await checked(modelId, bytes)).report.impact).toEqual(NOTHING);

      const without = new Book(bytes).remove('Fields', 'Field', 'city').bytes();
      expect((await checked(modelId, without, 'merge')).report.impact).toEqual(NOTHING);
      const { report } = await checked(modelId, without, 'replace');
      expect(report.impact.concepts).toEqual([concept(management, 'Supplier management', 'Site', 'field_removed', 'supplier_sites')]);
    });
  });

  it('refuses what is no .xlsx file, a file over 10 MB, a wrong mode and the eleventh check of a minute', async () => {
    const id = await makeModel('limits', rich(), ['shop', 'support']);
    await upload(id, Buffer.from('a,b'), undefined, 'data.csv').expect(400);
    await upload(id, Buffer.from('a,b'), undefined, 'data.xlsx').expect(400);
    await upload(id, Buffer.from('PK\x03\x04'), 'overwrite').expect(400);
    await upload(id, Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(10 * 1024 * 1024)])).expect(413);
    for (let i = 0; i < 6; i++) await upload(id, Buffer.from('x'), undefined, 'x.csv').expect(400);
    expect((await upload(id, Buffer.from('x')).expect(429)).body.code).toBe('RATE_LIMITED');
  });
});

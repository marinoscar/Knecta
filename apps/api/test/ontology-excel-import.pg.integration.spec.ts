/**
 * #1265: the check and the import of an ontology workbook, through the real API
 * and a real PostgreSQL: export, edit the file, check, import, and what is
 * written, versioned and audited. No Neo4j: the graph is stubbed.
 *
 * Opt-in, with EXCEL_IMPORT_IT_DATABASE as `semantic-model-excel-import.pg...`
 * has it: this spec drops, creates, migrates and drops `<that name>_ontology`,
 * on the server of the AUTH_E2E_PG_* variables.
 *   EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js -w 1 'ontology-excel-import\.pg'
 * EXCEL_IMPORT_IT_ONTOLOGY_EVIDENCE=<file> keeps the report of the check of a
 * file with a rename, a new concept and a row that needs fixing.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { readWorkbook } from '../src/common/excel/workbook-reader';
import { ontologySheetSpecs } from '../src/ontologies/business/excel/ontology-workbook';
import { composeNew, type ComposeBody } from '../src/ontologies/business/business-compose';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type BootOptions, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';
import { binary, Book } from './helpers/workbook-pg.helper';

const database = process.env.EXCEL_IMPORT_IT_DATABASE ? `${process.env.EXCEL_IMPORT_IT_DATABASE}_ontology` : undefined;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(600_000);

const adventureWorks = () =>
  load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;

/** A graph in which nothing is stored. */
function emptyGraph(): BootOptions['providers'] {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { NeoGraphService } = require('../src/neo-graph/neo-graph.service');
  const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const tx = { run: async () => ({ records: [], summary: { counters: { updates: () => ({}) } } }) };
  const work = async (fn: (t: typeof tx) => unknown) => fn(tx);
  const graph = {
    onModuleInit: async () => undefined,
    onModuleDestroy: async () => undefined,
    verifyConnectivity: async () => undefined,
    readTransaction: work,
    writeTransaction: work,
    getSession: () => ({ executeRead: work, executeWrite: work, run: tx.run, close: async () => undefined }),
  };
  return [
    { provide: NeoGraphService, useValue: graph },
    { provide: NeoOntologyService, useValue: new NeoOntologyService(graph, {}, {}) },
  ];
}

const attribute = (displayName: string, more: object = {}) => ({ displayName, valueKind: 'text' as const, identifier: false, ...more });
const relationship = (verb: string, concept: string) => ({ verb, concept });

/** A layer with what a workbook does not show: rules, a calculated concept, three roles, custom types, unknown annotations. */
function richDocument() {
  let docs: { ontology: any; mappings: any[] } = { ontology: { name: 'Ventas', concepts: [] }, mappings: [] };
  const add = (body: Partial<ComposeBody> & { displayName: string }) => {
    const next = composeNew(docs, { synonyms: [], attributes: [], relationships: [], ...body });
    docs = { ontology: next.ontology, mappings: next.mappings };
    return next.name;
  };
  add({ displayName: 'Store', attributes: [attribute('Code', { identifier: true })] });
  add({ displayName: 'Product', domain: 'Catalog', synonyms: ['Item'], description: 'What we sell.', attributes: [attribute('Code', { identifier: true }), attribute('Weight')] });
  add({ displayName: 'Order', attributes: [attribute('Number', { identifier: true })], relationships: [relationship('contains', 'Product')] });
  const concept = (name: string) => docs.ontology.concepts.find((c: any) => c.name === name);
  concept('Product').annotations = { ...concept('Product').annotations, 'other:tool': 'kept' };
  concept('Product').requires = ['count(Order) >= 0'];
  docs.ontology.concepts.push(
    { name: 'BigOrder', type: 'EntityType', extends: ['Order'], derived_by: ['count(Order) > 10'], annotations: { 'knecta:display_name': 'Order' } },
    { name: 'Sku', type: 'ValueType', extends: ['String'], description: 'A code of our own.' },
  );
  concept('Product').relationships.push({ name: 'has_sku', roles: [{ concept: 'Sku' }], verbalizes: ['{Product} has {Sku}'] });
  // A flag: a relationship of the concept alone
  concept('Product').relationships.push({ name: 'is_discontinued', roles: [], verbalizes: ['{Product} is discontinued'] });
  concept('Order').relationships.push({
    name: 'ships_from_with',
    roles: [{ concept: 'Store' }, { concept: 'Product' }],
    verbalizes: ['{Order} ships from {Store} with {Product}'],
  });
  return { version: '0.3.0.dev0', name: 'Ventas', concepts: docs.ontology.concepts };
}

describeIfDb('Ontology workbook import (PostgreSQL, #1265)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;

  const send = (method: 'get' | 'post', path: string, body?: object) => {
    const sent = request(real.app.getHttpServer())[method](`/api/ontologies${path}`).set('Authorization', `Bearer ${token}`);
    return body ? sent.send(body) : sent;
  };

  async function makeOntology(name: string, semanticModel?: unknown): Promise<string> {
    let semanticModelId: string | null = null;
    if (semanticModel) {
      const connectionId = randomUUID();
      await db.dataConnection.create({ data: { id: connectionId, name: `c-${connectionId}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
      const model = await db.semanticModel.create({
        data: { name: `model-${connectionId}`, status: 'ready', connectionId, databaseName: 'adventureworks', model: semanticModel as Prisma.InputJsonValue },
      });
      semanticModelId = model.id;
    }
    return (await db.ontology.create({ data: { name, status: 'ready', semanticModelId, createdByUserId: userId } })).id;
  }

  async function makeRich(name: string): Promise<string> {
    const id = await makeOntology(name);
    await send('post', `/${id}/business/import`, { mode: 'replace', ontology: richDocument() }).expect((res) =>
      expect([res.status, res.status < 300 ? '' : JSON.stringify(res.body)]).toEqual([expect.any(Number), '']),
    );
    return id;
  }

  async function seeded(name: string, model: unknown): Promise<string> {
    const id = await makeOntology(name, model);
    await send('post', `/${id}/business/seed`, {}).expect((res) => expect([200, 201]).toContain(res.status));
    return id;
  }

  async function ended(ontologyId: string, jobId: string) {
    let job: any;
    for (let i = 0; i < 6000; i++) {
      job = (await send('get', `/${ontologyId}/business/excel/jobs/${jobId}`).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return job;
  }

  async function exported(id: string): Promise<Buffer> {
    const started = (await send('post', `/${id}/business/excel/export`).expect(202)).body.data;
    await ended(id, started.jobId);
    const file = await send('get', `/${id}/business/excel/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    return file.body as Buffer;
  }

  const template = async () => (await send('get', '/excel/template').buffer(true).parse(binary).expect(200)).body as Buffer;

  /** The blank template with its example rows taken out. */
  const filledTemplate = async () => new Book(await template()).clear('Concepts', 'Attributes', 'Relationships');

  const upload = (id: string, bytes: Buffer, mode?: string) => {
    const req = send('post', `/${id}/business/excel/check`);
    if (mode) req.field('mode', mode);
    return req.attach('file', bytes, 'Quarterly_review.xlsx');
  };

  async function checked(id: string, bytes: Buffer, mode?: string) {
    const started = (await upload(id, bytes, mode).expect(202)).body.data;
    const job = await ended(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return { jobId: started.jobId as string, job, report: job.report };
  }

  async function imported(id: string, checkJobId: string, acceptOutdated?: boolean) {
    const started = (await send('post', `/${id}/business/excel/import`, { checkJobId, acceptOutdated }).expect(202)).body.data;
    const job = await ended(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return job;
  }

  const stateOf = async (ontologyId: string) => ({
    model: await db.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
    concepts: await db.ontologyConcept.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    relationships: await db.ontologyConceptRelationship.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    mappings: await db.ontologyConceptMapping.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    versions: await db.changeVersion.count({ where: { ontologyId } }),
  });
  /** The relationships without row ids and times: a write stores those of a changed concept anew. */
  const stable = (rows: any[]) =>
    rows.map(({ id, createdAt, updatedAt, createdByUserId, updatedByUserId, ...rest }) => rest).sort((a, b) => `${a.conceptId}/${a.name}`.localeCompare(`${b.conceptId}/${b.name}`));
  const conceptOf = (ontologyId: string, name: string) => db.ontologyConcept.findFirstOrThrow({ where: { ontologyId, name } });
  const errorsOf = (report: any) => report.problems.filter((p: any) => p.severity === 'error');

  beforeAll(async () => {
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ providers: emptyGraph(), multipart: true });
    db = prismaFor(database!);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    userId = (
      await db.user.create({ data: { email: 'ana.morales@example.test', displayName: 'Ana Morales', userRoles: { create: { roleId: role.id } } } })
    ).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['admin'] });
  });

  // Checks, imports and exports are limited to ten per person and minute: every test starts anew
  beforeEach(async () => {
    await db.rateLimitWindow.deleteMany();
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) await dropDatabase(database);
  });

  /** Export, check and import with no edit: the layer and its history stay as they are. */
  async function roundTrip(id: string) {
    const bytes = await exported(id);
    const before = await stateOf(id);
    const { jobId, report } = await checked(id, bytes);
    expect(errorsOf(report)).toEqual([]);
    expect(report).toMatchObject({ kind: 'ontology', valid: true, changesTotal: 0, changes: [], outdated: null, file: { sameSubject: true } });
    const job = await imported(id, jobId);
    expect(job.progress.steps.map((s: any) => [s.key, s.state])).toEqual([
      ['read_file', 'done'],
      ['check_document', 'done'],
      ['save', 'skipped'],
      ['update_graph', 'skipped'],
    ]);
    expect(await stateOf(id)).toEqual(before);
    return report;
  }

  it('writes nothing for a file without an edit: the seeded Adventure Works ontology, and in replace mode', async () => {
    const id = await seeded('Adventure Works', adventureWorks());
    const report = await roundTrip(id);
    expect(report.counts.concept).toEqual({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 14 });
    expect(report.counts.attribute.unchanged).toBe(127);
    expect(report.counts.relationship.unchanged).toBe(12);
    const replaced = await checked(id, await exported(id), 'replace');
    expect(replaced.report).toMatchObject({ valid: true, changesTotal: 0 });
  });

  it('writes nothing for rules, a calculated concept, three roles, a flag, custom value types, two concepts of one name and no data', async () => {
    await roundTrip(await makeRich('rich'));
  });

  const layerVersion = async (id: string) => (await send('get', `/${id}/business`).expect(200)).body.data.version as number;
  const addDomain = async (id: string, name: string, description?: string) =>
    send('post', `/${id}/business/domains`, { name, description }).set('If-Match', String(await layerVersion(id))).expect(201);
  const domainsOf = async (id: string) =>
    (await send('get', `/${id}/business/domains`).expect(200)).body.data.domains.map((d: any) => [d.name, d.description, d.concepts]);

  it('writes nothing for an empty domain, a described one and one only named by concepts', async () => {
    const id = await makeRich('domains round trip');
    await addDomain(id, 'Sales', 'What we sell, and to whom.');
    await addDomain(id, 'Nothing yet');
    const report = await roundTrip(id);
    expect(report.counts.domain).toEqual({ added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 3 });
    expect((await checked(id, await exported(id), 'replace')).report).toMatchObject({ valid: true, changesTotal: 0 });
  });

  it('renames a domain from its sheet alone, on every concept, in one version that says renamed', async () => {
    const id = await seeded('domain rename', adventureWorks());
    // Described, so that it is listed: the root record changes with the concepts
    await send('post', `/${id}/business/domains/describe`, { domain: 'Sales', description: 'What we sell.' })
      .set('If-Match', String(await layerVersion(id)))
      .expect((res) => expect([200, 201]).toContain(res.status));
    const bytes = await exported(id);
    const before = await stateOf(id);
    const inSales = before.concepts.filter((c) => c.domain === 'Sales').length;
    expect(inSales).toBeGreaterThan(1);

    const { jobId, report } = await checked(id, new Book(bytes).edit('Domains', 'Domain', 'Sales', 'Domain', 'Selling').bytes());
    expect(errorsOf(report)).toEqual([]);
    expect(report.changes).toEqual([expect.objectContaining({ kind: 'domain', change: 'renamed', previousTitle: 'Sales', title: 'Selling' })]);
    await imported(id, jobId);

    const after = await stateOf(id);
    expect(after.versions).toBe(before.versions + 1);
    expect(after.concepts.filter((c) => c.domain === 'Selling')).toHaveLength(inSales);
    expect(after.concepts.filter((c) => c.domain === 'Sales')).toEqual([]);
    expect(await domainsOf(id)).toContainEqual(['Selling', 'What we sell.', inSales]);
    const version = await db.changeVersion.findFirstOrThrow({ where: { ontologyId: id }, orderBy: { version: 'desc' } });
    const renamedDomains = { total: 1, domains: [{ from: 'Sales', to: 'Selling' }] };
    expect(version.summary).toMatchObject({ renamedDomains });
    const history = (await send('get', `/${id}/business/history`).expect(200)).body.data.items;
    expect(history[0]).toMatchObject({ version: version.version, action: 'imported', renamedDomains });
    expect(history[1].renamedDomains).toBeNull();
    const items = await db.changeItem.findMany({ where: { versionId: version.id } });
    expect(items.length).toBeGreaterThan(inSales - 1);
    // A change of the concepts and of the root record, never a removal and an addition
    expect([...new Set(items.map((i) => i.change))]).toEqual(['changed']);
    expect([...new Set(items.map((i) => i.kind))].sort()).toEqual(['concept', 'root']);
  });

  it('imports a workbook without the Domains sheet as before, keeping the listed domains', async () => {
    const id = await makeRich('old file');
    await addDomain(id, 'Sales', 'What we sell.');
    const book = XLSX.read(await exported(id), { type: 'buffer', cellStyles: true });
    delete book.Sheets.Domains;
    book.SheetNames = book.SheetNames.filter((name) => name !== 'Domains');
    const old = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const before = await stateOf(id);
    for (const mode of ['merge', 'replace']) {
      const { report } = await checked(id, old, mode);
      expect(report).toMatchObject({ valid: true, changesTotal: 0 });
    }
    expect(await stateOf(id)).toEqual(before);
  });

  it('changes exactly the edited description', async () => {
    const id = await makeRich('one edit');
    const bytes = await exported(id);
    const before = await stateOf(id);
    const file = new Book(bytes).edit('Concepts', 'Concept', 'Store', 'Description', 'Where we sell.');

    const { jobId, report } = await checked(id, file.bytes());
    expect(report.changes).toHaveLength(1);
    expect(report.changes[0]).toMatchObject({ kind: 'concept', change: 'changed', concept: 'Store', changedSince: false });
    const job = await imported(id, jobId);

    const after = await stateOf(id);
    const changed = after.concepts.filter((c, i) => c.description !== before.concepts[i].description);
    expect(changed.map((c) => [c.name, c.description])).toEqual([['Store', 'Where we sell.']]);
    const content = (rows: any[]) => rows.map(({ description, updatedAt, version, reviewStatus, origin, ...rest }) => rest);
    expect(content(after.concepts)).toEqual(content(before.concepts));
    expect(stable(after.relationships)).toEqual(stable(before.relationships));
    expect(after.versions).toBe(before.versions + 1);
    expect(job.report).toMatchObject({ modelVersion: before.model!.version + 1, needsReview: 0 });
    // No domain was renamed: the version does not speak of one
    const version = await db.changeVersion.findFirstOrThrow({ where: { ontologyId: id }, orderBy: { version: 'desc' } });
    expect(version.action).toBe('imported');
    expect(version.summary).not.toHaveProperty('renamedDomains');
  });

  it('keeps the row, history, mapping and every reference of a renamed concept', async () => {
    const id = await seeded('renamed', adventureWorks());
    const bytes = await exported(id);
    const before = await stateOf(id);
    // A concept that others name
    const label = readWorkbook(bytes, Object.values(ontologySheetSpecs())).sheets.relationships.rows[0].cells.related!;
    const concept = before.concepts.find((c) => c.displayName === label || c.name === label)!;
    const mapping = before.mappings.find((m) => m.conceptId === concept.id)!;

    const { jobId, report } = await checked(id, new Book(bytes).edit('Concepts', 'Concept', label, 'Concept', 'Renamed thing').bytes());
    expect(errorsOf(report)).toEqual([]);
    expect(report.counts.concept).toMatchObject({ renamed: 1, added: 0, removed: 0 });
    const renamed = report.changes.find((c: any) => c.change === 'renamed');
    expect(renamed).toMatchObject({ kind: 'concept', previousTitle: label, concept: 'Renamed thing' });
    expect(renamed.followed.relationships).toBeGreaterThan(0);
    await imported(id, jobId);

    const after = await stateOf(id);
    const row = after.concepts.find((c) => c.id === concept.id)!;
    expect(row.name).toBe('RenamedThing');
    const connected = after.mappings.find((m) => m.conceptId === concept.id)!;
    // The same data, under the new name of the concept and its relationships
    expect(JSON.stringify(connected.objectMappings)).toBe(JSON.stringify(mapping.objectMappings).split(concept.name).join('RenamedThing'));
    expect(after.concepts).toHaveLength(before.concepts.length);
    expect(after.relationships).toHaveLength(before.relationships.length);
    expect(JSON.stringify([after.relationships, after.mappings])).not.toContain(`"${concept.name}"`);
    // Nothing of a cell or of the file in the audit or the log
    const audit = await db.auditEvent.findMany({ where: { action: 'ontology.business_imported', targetId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toMatchObject({ format: 'xlsx', mode: 'merge' });
    for (const secret of ['Renamed thing', 'RenamedThing', 'Quarterly_review']) {
      expect(JSON.stringify(audit)).not.toContain(secret);
      expect(real.output.text).not.toContain(secret);
    }
    const history = (await send('get', `/${id}/business/concepts/RenamedThing/history`).expect(200)).body.data;
    expect(JSON.stringify(history)).toContain(concept.name);
  });

  it('creates two new concepts that relate to each other and connects one to data, in one version', async () => {
    const id = await seeded('new concepts', adventureWorks());
    const bytes = await exported(id);
    const before = await stateOf(id);
    const dataField = readWorkbook(bytes, Object.values(ontologySheetSpecs())).sheets.attributes.rows[0].cells.dataField!;
    const book = new Book(bytes)
      .append('Concepts', 'Concept', [{ Concept: 'Carrier' }, { Concept: 'Route', Description: 'A way goods take.' }])
      .append('Attributes', 'Concept', [
        { Concept: 'Carrier', Attribute: 'Code', 'Kind of value': 'Text', Identifier: 'Yes', 'Data field': dataField },
      ])
      .append('Relationships', 'Concept', [
        { Concept: 'Carrier', Verb: 'drives', 'Related concept': 'Route' },
        { Concept: 'Route', Verb: 'is driven by', 'Related concept': 'Carrier' },
      ]);

    const { jobId, report } = await checked(id, book.bytes());
    expect(errorsOf(report)).toEqual([]);
    expect(report.counts.concept.added).toBe(2);
    await imported(id, jobId);

    const after = await stateOf(id);
    expect(after.concepts.filter((c) => c.type === 'entity')).toHaveLength(16);
    expect(after.versions).toBe(before.versions + 1);
    const carrier = await conceptOf(id, 'Carrier');
    expect(carrier.reviewStatus).toBe('reviewed');
    expect(after.mappings.map((m) => m.conceptId)).toContain(carrier.id);
    // The connections that were there are as they were
    for (const mapping of before.mappings) expect(after.mappings).toContainEqual(mapping);
    expect(after.mappings).toHaveLength(before.mappings.length + 1);
  });

  it('takes a filled template on an empty ontology, in one version', async () => {
    const id = await makeOntology('empty');
    const book = (await filledTemplate())
      .append('Concepts', 'Concept', [{ Concept: 'Customer' }, { Concept: 'Order', 'Kind of': '', Domain: 'Sales' }])
      .append('Attributes', 'Concept', [{ Concept: 'Customer', Attribute: 'Name', 'Kind of value': 'Text', Identifier: 'No' }])
      .append('Relationships', 'Concept', [{ Concept: 'Order', Verb: 'belongs to', 'Related concept': 'Customer' }]);

    const { jobId, report } = await checked(id, book.bytes());
    expect(errorsOf(report)).toEqual([]);
    expect(report.counts.domain.added).toBe(1);
    await imported(id, jobId);

    const after = await stateOf(id);
    expect(after.concepts.filter((c) => c.type === 'entity').map((c) => c.name).sort()).toEqual(['Customer', 'Order']);
    expect(after.versions).toBe(1);
    expect(await domainsOf(id)).toEqual([['Sales', 'What we sell, and to whom.', 1]]);
  });

  it('leaves out a data link without a semantic model as a warning, and reports rows instead of failing', async () => {
    const id = await makeOntology('no model');
    const book = (await filledTemplate())
      .append('Concepts', 'Concept', [{ Concept: 'Customer', Description: 'x'.repeat(30_000) }, { Concept: 'N'.repeat(600) }])
      .append('Attributes', 'Concept', [
        { Concept: 'Customer', Attribute: 'Name', 'Kind of value': 'Text', Identifier: 'No', 'Data field': 'customer.name' },
        { Concept: 'Nobody', Attribute: 'Name', 'Kind of value': 'Text', Identifier: 'No' },
      ]);

    const { jobId, report } = await checked(id, book.bytes());
    expect(report.valid).toBe(false);
    const codes = errorsOf(report).map((p: any) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['UNKNOWN_CONCEPT', 'TEXT_TOO_LONG', 'NAME_TOO_LONG']));
    expect(codes).not.toContain('NO_SEMANTIC_MODEL');
    expect(report.problems).toContainEqual(expect.objectContaining({ code: 'NO_SEMANTIC_MODEL', severity: 'warning' }));
    expect(report.dataLinks).toMatchObject({ state: 'no_model', fit: 0, notFitting: [expect.objectContaining({ value: 'customer.name', reason: 'no_model' })] });
    const res = await send('post', `/${id}/business/excel/import`, { checkJobId: jobId }).expect(409);
    expect(res.body.code).toBe('CHECK_HAS_PROBLEMS');
    expect((await stateOf(id)).versions).toBe(0);
  });

  it('removes nothing in merge mode with two concept rows and no attribute rows', async () => {
    const id = await makeRich('merge removes nothing');
    const before = await stateOf(id);
    const book = (await filledTemplate()).append('Concepts', 'Concept', [{ Concept: 'Store' }, { Concept: 'Product' }]);
    const { jobId, report } = await checked(id, book.bytes());
    expect(errorsOf(report)).toEqual([]);
    expect(Object.values<any>(report.counts).map((c) => c.removed)).toEqual([0, 0, 0, 0]);
    await imported(id, jobId);
    const after = await stateOf(id);
    expect(after.concepts.map((c) => c.id)).toEqual(before.concepts.map((c) => c.id));
    expect(stable(after.relationships)).toEqual(stable(before.relationships));
  });

  it('reports a rename, a new concept and a row that needs fixing together', async () => {
    const id = await seeded('report', adventureWorks());
    const bytes = await exported(id);
    const label = readWorkbook(bytes, Object.values(ontologySheetSpecs())).sheets.relationships.rows[0].cells.related!;
    const book = new Book(bytes)
      .edit('Concepts', 'Concept', label, 'Concept', 'Renamed thing')
      .append('Concepts', 'Concept', [{ Concept: 'Carrier', Description: 'Who brings the goods.' }])
      .append('Attributes', 'Concept', [{ Concept: 'Nobody', Attribute: 'Code', 'Kind of value': 'Text', Identifier: 'No' }]);

    const { report } = await checked(id, book.bytes());
    const evidence = process.env.EXCEL_IMPORT_IT_ONTOLOGY_EVIDENCE;
    if (evidence) writeFileSync(evidence, JSON.stringify(report, null, 2));
    expect(report.valid).toBe(false);
    expect(report.counts.concept).toMatchObject({ added: 1, renamed: 1 });
    expect(errorsOf(report)).toMatchObject([{ code: 'UNKNOWN_CONCEPT', sheet: 'Attributes', row: expect.any(Number) }]);
  });

  describe('a file of an older version', () => {
    /** Changes the description of a concept through the API, after the export. */
    async function editInKnecta(id: string, name: string, description: string) {
      const res = await send('get', `/${id}/business/concepts/${name}/compose`).expect(200);
      const layer = (await send('get', `/${id}/business`).expect(200)).body.data.version;
      const form = res.body.data;
      const put = await request(real.app.getHttpServer())
        .put(`/api/ontologies/${id}/business/concepts/${name}/compose`)
        .set('Authorization', `Bearer ${token}`)
        .set('If-Match', String(layer))
        .send({
          displayName: form.displayName,
          domain: form.domain ?? undefined,
          description,
          synonyms: form.synonyms,
          attributes: form.attributes.map((a: any) => ({ name: a.name, displayName: a.displayName, valueKind: a.valueKind, description: a.description ?? undefined, identifier: a.identifier })),
          relationships: form.relationships.map((r: any) => ({ name: r.name, verb: r.verb, concept: r.concept, description: r.description ?? undefined })),
        });
      expect([put.status, put.status === 200 ? '' : JSON.stringify(put.body)]).toEqual([200, '']);
    }

    it('names who changed what, marks what both changed and needs acceptOutdated', async () => {
      const id = await makeRich('outdated');
      const bytes = await exported(id);
      await editInKnecta(id, 'Store', 'Changed in Knecta.');

      const file = new Book(bytes).edit('Concepts', 'Concept', 'Store', 'Description', 'Changed in the file.').bytes();
      const { jobId, report } = await checked(id, file);
      expect(report.outdated).toMatchObject({ changedByTotal: 1, marked: true, changedBy: [{ displayName: 'Ana Morales' }] });
      expect(report.changes.map((c: any) => [c.concept, c.changedSince])).toEqual([['Store', true]]);

      const refused = await send('post', `/${id}/business/excel/import`, { checkJobId: jobId }).expect(409);
      expect(refused.body.code).toBe('WORKBOOK_OUTDATED');
      await imported(id, jobId, true);
      expect((await conceptOf(id, 'Store')).description).toBe('Changed in the file.');
    });

    it('marks no row when the history of the file version is gone', async () => {
      const id = await makeRich('history gone');
      const bytes = await exported(id);
      await editInKnecta(id, 'Store', 'Changed in Knecta.');
      await db.changeVersion.deleteMany({ where: { ontologyId: id } });
      const { report } = await checked(id, bytes);
      expect(report.outdated).toMatchObject({ marked: false, changedByTotal: 0 });
      expect(report.changes.every((c: any) => c.changedSince === false)).toBe(true);
    });

    it('refuses an ontology that changed after the check', async () => {
      const id = await makeRich('stale');
      const bytes = await exported(id);
      const { jobId } = await checked(id, new Book(bytes).edit('Concepts', 'Concept', 'Store', 'Description', 'In the file.').bytes());
      await editInKnecta(id, 'Product', 'After the check.');
      const res = await send('post', `/${id}/business/excel/import`, { checkJobId: jobId }).expect(409);
      expect(res.body.code).toBe('LAYER_VERSION_STALE');
    });
  });

  it('refuses a workbook that is not one of an ontology, and an ontology that is being built', async () => {
    const id = await makeRich('refusals');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['a']]), 'Sheet1');
    const started = (await upload(id, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })).expect(202)).body.data;
    expect((await ended(id, started.jobId)).progress.errorCode).toBe('workbook_not_knecta');
    await db.ontology.update({ where: { id }, data: { status: 'creating' } });
    expect((await upload(id, Buffer.from('PK\x03\x04')).expect(409)).body.code).toBe('ONTOLOGY_BUILDING');
  });

  it('imports 3,000 new and then 3,000 changed and renamed concepts, each in under 120 s', async () => {
    const id = await makeOntology('large');
    const names = Array.from({ length: 3000 }, (_, i) => `Thing ${i}`);
    const filled = (await filledTemplate())
      .append('Concepts', 'Concept', names.map((name) => ({ Concept: name })))
      .append('Attributes', 'Concept', names.map((name) => ({ Concept: name, Attribute: 'Code', 'Kind of value': 'Text', Identifier: 'Yes' })))
      .append('Relationships', 'Concept', names.map((name, i) => ({ Concept: name, Verb: 'follows', 'Related concept': names[(i + 1) % 3000] })))
      .bytes();

    const timed = async (label: string, bytes: Buffer) => {
      let began = Date.now();
      const { jobId, report } = await checked(id, bytes);
      const check = Date.now() - began;
      expect(errorsOf(report)).toEqual([]);
      began = Date.now();
      await imported(id, jobId);
      const elapsed = Date.now() - began;
      process.stdout.write(`${label}: check ${check} ms, import ${elapsed} ms, ${report.changesTotal} changes\n`);
      expect(elapsed).toBeLessThan(120_000);
    };

    await timed('3,000 new concepts', filled);
    const created = await exported(id);
    const described = new Book(created);
    for (let row = 5; row < 3005; row++) described.set('Concepts', row, 'Description', 'Edited in the file.');
    await timed('3,000 changed concepts', described.bytes());

    const renamed = new Book(await exported(id));
    for (let row = 5; row < 3005; row++) renamed.set('Concepts', row, 'Concept', `Item ${row - 5}`);
    // The other sheets name a concept: they follow by their ids
    await timed('3,000 renamed concepts', renamed.bytes());
    expect(await db.ontologyConcept.count({ where: { ontologyId: id, name: { startsWith: 'Item' } } })).toBe(3000);
  });

  // ─── OSL.8 (#1511): data links, and YAML and JSON documents ────────────────

  const doc = async (id: string, part: 'ontology' | 'mapping', format: 'yaml' | 'json' = 'yaml') =>
    (await send('get', `/${id}/business/export?part=${part}&format=${format}`).buffer(true).parse(binary).expect(200)).body as Buffer;

  const files = async (id: string, format: 'yaml' | 'json' = 'yaml') => ({
    ontology: await doc(id, 'ontology', format),
    mapping: await doc(id, 'mapping', format),
    format,
  });
  type Files = { ontology: Buffer; mapping?: Buffer; format: 'yaml' | 'json' };

  async function documentEnded(id: string, jobId: string) {
    let job: any;
    for (let i = 0; i < 6000; i++) {
      job = (await send('get', `/${id}/business/document/jobs/${jobId}`).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return job;
  }

  async function documentCheck(id: string, given: Files, mode = 'merge') {
    const req = send('post', `/${id}/business/document/check`).field('mode', mode).attach('file', given.ontology, `ventas.${given.format}`);
    if (given.mapping) req.attach('mappingFile', given.mapping, `ventas.mapping.${given.format}`);
    const started = (await req.expect(202)).body.data;
    const job = await documentEnded(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return { jobId: started.jobId as string, job, report: job.report };
  }

  async function documentImport(id: string, body: { checkJobId: string; dataLinks?: string; acceptOutdated?: boolean }) {
    const started = (await send('post', `/${id}/business/document/import`, body).expect(202)).body.data;
    const job = await documentEnded(id, started.jobId);
    expect([job.progress.status, job.progress.errorCode]).toEqual(['completed', null]);
    return job;
  }

  const byRoute = (id: string, given: Files, more: object = {}) =>
    send('post', `/${id}/business/import`, {
      mode: 'merge',
      ontology: given.ontology.toString('utf8'),
      ...(given.mapping ? { mapping: given.mapping.toString('utf8') } : {}),
      ...more,
    });

  const mappingsOf = async (id: string) => (await stateOf(id)).mappings.length;
  const modelOf = async (id: string) =>
    db.semanticModel.findUniqueOrThrow({ where: { id: (await db.ontology.findUniqueOrThrow({ where: { id } })).semanticModelId! } });

  describe.each(['yaml', 'json'] as const)('%s documents', (format) => {
    it('an export imported unchanged makes no change and no version, in a job and by the route', async () => {
      const id = await seeded(`${format} unchanged`, adventureWorks());
      const given = await files(id, format);
      expect(given.ontology.toString()).toContain('knecta:export');
      const before = await stateOf(id);

      const { jobId, report, job } = await documentCheck(id, given);
      expect(job.progress.kind).toBe('document_check');
      expect(job.progress.steps.map((s: any) => s.key)).toEqual(['read_file', 'check_document', 'check_links', 'compare']);
      expect(report).toMatchObject({ kind: 'ontology', valid: true, changesTotal: 0, outdated: null, file: { sameSubject: true } });
      expect(report.dataLinks).toMatchObject({ state: 'same', links: 0, notFitting: [] });
      const applied = await documentImport(id, { checkJobId: jobId });
      expect(applied.progress.steps.map((s: any) => [s.key, s.state])).toEqual([
        ['read_file', 'done'],
        ['check_document', 'done'],
        // The write itself finds that nothing differs, and stores no version
        ['save', 'done'],
        ['update_graph', 'skipped'],
      ]);
      await byRoute(id, given).expect((res) => expect([200, 201]).toContain(res.status));
      expect(await stateOf(id)).toEqual(before);
      expect(JSON.stringify(before)).not.toContain('knecta:export');

      // A job of one format is not found by the routes of the other
      await send('get', `/${id}/business/excel/jobs/${jobId}`).expect(404);
      await send('get', `/${id}/business/excel/jobs/latest`).expect(404);
      expect((await send('get', `/${id}/business/document/jobs/latest?kind=check`).expect(200)).body.data.jobId).toBe(jobId);
    });

    it('changes exactly the edited description, and keeps data, rules and calculated concepts', async () => {
      const id = await seeded(`${format} one edit`, adventureWorks());
      const given = await files(id, format);
      const before = await stateOf(id);
      const document = load(given.ontology.toString()) as any;
      // A value type is reported as the attribute it is: edit an entity concept
      const name = document.concepts.find((c: any) => c.type === 'EntityType' && c.description) as { name: string };
      document.concepts.find((c: any) => c.name === name.name).description = 'Edited in a file.';
      const { jobId, report } = await documentCheck(id, { ...given, ontology: Buffer.from(JSON.stringify(document)) });
      expect(report.changes).toEqual([expect.objectContaining({ kind: 'concept', change: 'changed', key: name.name, fields: ['Description'] })]);
      await documentImport(id, { checkJobId: jobId });
      const after = await stateOf(id);
      expect(after.concepts.filter((c, i) => c.description !== before.concepts[i].description).map((c) => c.name)).toEqual([name.name]);
      // A write stores the mapping of a changed concept anew: compare what the rows say
      const said = (rows: any[]) =>
        rows.map(({ id, createdAt, updatedAt, createdByUserId, updatedByUserId, ...rest }) => rest).sort((x, y) => x.conceptId.localeCompare(y.conceptId));
      expect(said(after.mappings)).toEqual(said(before.mappings));
      expect(after.versions).toBe(before.versions + 1);
    });

    it('takes every concept into an ontology without a semantic model, and lists the links', async () => {
      const from = await seeded(`${format} to no model`, adventureWorks());
      const id = await makeOntology(`${format} no model`);
      const { jobId, report } = await documentCheck(id, await files(from, format));
      expect(report).toMatchObject({ valid: true, dataLinks: { state: 'no_model', here: null, fit: 0 } });
      expect(report.dataLinks.notFitting.length).toBeGreaterThan(14);
      await documentImport(id, { checkJobId: jobId, dataLinks: 'use_fitting' });
      expect((await stateOf(id)).concepts.length).toBe((await stateOf(from)).concepts.length);
      expect(await mappingsOf(id)).toBe(0);
    });

    it('leaves the links out on another model unless asked for, and concepts with data keep it', async () => {
      const from = await seeded(`${format} from`, adventureWorks());
      const given = await files(from, format);
      const linked = await mappingsOf(from);

      const left = await makeOntology(`${format} other left`, adventureWorks());
      const first = await documentCheck(left, given);
      expect(first.report.dataLinks).toMatchObject({ state: 'other', concepts: linked });
      expect(first.report.dataLinks.fit).toBe(first.report.dataLinks.links);
      await documentImport(left, { checkJobId: first.jobId });
      expect(await mappingsOf(left)).toBe(0);

      const used = await makeOntology(`${format} other used`, adventureWorks());
      const second = await documentCheck(used, given);
      await documentImport(used, { checkJobId: second.jobId, dataLinks: 'use_fitting' });
      expect(await mappingsOf(used)).toBe(linked);

      // A concept that has data keeps it, and the file's other data is told
      const changed = load(given.mapping!.toString()) as any;
      changed.concept_mappings[0].object_mappings = changed.concept_mappings[1].object_mappings;
      const before = await stateOf(used);
      const third = await documentCheck(used, { ...given, mapping: Buffer.from(JSON.stringify(changed)) });
      expect(third.report.problems).toContainEqual(expect.objectContaining({ code: 'ALREADY_CONNECTED', severity: 'warning' }));
      await documentImport(used, { checkJobId: third.jobId, dataLinks: 'use_fitting' });
      expect(await stateOf(used)).toEqual(before);
    });

    it('tells first that the ontology changed since the export, and undoes nothing without a yes', async () => {
      const id = await seeded(`${format} outdated`, adventureWorks());
      const given = await files(id, format);
      await addDomain(id, 'Added afterwards', 'Later.');
      const before = await stateOf(id);
      const { jobId, report } = await documentCheck(id, given, 'replace');
      expect(report.outdated).toMatchObject({ changedBy: [expect.objectContaining({ displayName: 'Ana Morales' })] });
      expect((await send('post', `/${id}/business/document/import`, { checkJobId: jobId }).expect(409)).body.code).toBe('WORKBOOK_OUTDATED');
      const dry = await byRoute(id, given, { mode: 'replace', dryRun: true }).expect((res) => expect([200, 201]).toContain(res.status));
      expect(dry.body.data.outdated).toMatchObject({ currentVersion: before.model!.version });
      expect((await byRoute(id, given, { mode: 'replace' }).expect(409)).body.code).toBe('FILE_OUTDATED');
      expect(await stateOf(id)).toEqual(before);
    });

    it('takes a file without the facts of its export as of an unknown model', async () => {
      const from = await seeded(`${format} older`, adventureWorks());
      const given = await files(from, format);
      const ontology = load(given.ontology.toString()) as any;
      delete ontology.annotations['knecta:export'];
      const mapping = load(given.mapping!.toString()) as any;
      delete mapping.nonportable_extensions;
      const id = await makeOntology(`${format} older into`, adventureWorks());
      const { jobId, report } = await documentCheck(id, {
        format,
        ontology: Buffer.from(JSON.stringify(ontology)),
        mapping: Buffer.from(JSON.stringify(mapping)),
      });
      expect(report).toMatchObject({ outdated: null, dataLinks: { state: 'unknown', file: null } });
      await documentImport(id, { checkJobId: jobId });
      expect(await mappingsOf(id)).toBe(await mappingsOf(from));
    });

    it('lists what a Replace removes, with the concepts that lose data', async () => {
      const id = await seeded(`${format} replace`, adventureWorks());
      const given = await files(id, format);
      const ontology = load(given.ontology.toString()) as any;
      const referenced = new Set(ontology.concepts.flatMap((c: any) => (c.relationships ?? []).flatMap((r: any) => r.roles.map((x: any) => x.concept))));
      const gone = ontology.concepts.find((c: any) => c.type === 'EntityType' && !referenced.has(c.name)).name;
      ontology.concepts = ontology.concepts.filter((c: any) => c.name !== gone);
      const mapping = load(given.mapping!.toString()) as any;
      mapping.concept_mappings = mapping.concept_mappings.filter((m: any) => m.concept !== gone);
      const { jobId, report } = await documentCheck(
        id,
        { format, ontology: Buffer.from(JSON.stringify(ontology)), mapping: Buffer.from(JSON.stringify(mapping)) },
        'replace',
      );
      expect(report.losingData).toEqual([gone]);
      expect(report.changes).toContainEqual(expect.objectContaining({ kind: 'concept', change: 'removed', key: gone }));
      await documentImport(id, { checkJobId: jobId });
      await expect(conceptOf(id, gone)).rejects.toThrow();
    });
  });

  describe('a workbook and the semantic model of its links', () => {
    it('lists the links for an ontology without a model, and stores none', async () => {
      const from = await seeded('book to no model', adventureWorks());
      const id = await makeOntology('book no model');
      const { jobId, report } = await checked(id, await exported(from));
      expect(report).toMatchObject({ valid: true, dataLinks: { state: 'no_model', fit: 0 } });
      await imported(id, jobId);
      expect(await mappingsOf(id)).toBe(0);
      expect((await stateOf(id)).concepts.length).toBeGreaterThan(13);
    });

    it('leaves the links out on another model, or takes those that fit when asked', async () => {
      const bytes = await exported(await seeded('book from', adventureWorks()));
      for (const [dataLinks, expected] of [[undefined, 0], ['use_fitting', 14]] as const) {
        const id = await makeOntology(`book other ${dataLinks}`, adventureWorks());
        const { jobId, report } = await checked(id, bytes);
        expect(report.dataLinks).toMatchObject({ state: 'other', concepts: 14 });
        const started = (await send('post', `/${id}/business/excel/import`, { checkJobId: jobId, dataLinks }).expect(202)).body.data;
        expect((await ended(id, started.jobId)).progress.status).toBe('completed');
        expect(await mappingsOf(id)).toBe(expected);
      }
    });
  });

  it('gives a person without access to the model nothing of it, in a file or a report', async () => {
    const id = await seeded('hidden model', adventureWorks());
    const semantic = await modelOf(id);
    const connection = await db.dataConnection.findFirstOrThrow({ where: { id: semantic.connectionId! } });
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    const other = await db.user.create({ data: { email: 'luis.ortega@example.test', displayName: 'Luis Ortega', userRoles: { create: { roleId: role.id } } } });
    await db.ontology.update({ where: { id }, data: { ownerUserId: other.id } });
    const mine = token;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: other.id, email: other.email, roles: ['contributor'] });
    try {
      const given = await files(id);
      const book = await exported(id);
      const checkedBook = await checked(id, book);
      const checkedDocument = await documentCheck(id, given);
      const workbook = XLSX.read(book, { type: 'buffer' });
      const cells = workbook.SheetNames.map((n) => XLSX.utils.sheet_to_csv(workbook.Sheets[n])).join('\n');
      const all = [given.ontology.toString(), given.mapping!.toString(), cells, JSON.stringify(checkedBook.report), JSON.stringify(checkedDocument.report)].join('\n');
      for (const secret of [semantic.id, semantic.name, connection.name, connection.id]) expect(all).not.toContain(secret);
      expect(cells).toContain('A semantic model you have no access to');
      expect((load(given.mapping!.toString()) as any).concept_mappings).toEqual([]);
    } finally {
      token = mine;
    }
  });

  it('takes a 5 MB document by the route, and a 10 MB one in a job while the API goes on answering', async () => {
    const big = (bytes: number) => {
      const concepts = Array.from({ length: 1000 }, (_, i) => ({
        name: `Concept${i}`,
        type: 'EntityType',
        description: 'x'.repeat(Math.floor(bytes / 1000) - 120),
        annotations: { 'knecta:display_name': `Concept ${i}` },
      }));
      return Buffer.from(JSON.stringify({ version: '0.3.0.dev0', name: 'Big', concepts }));
    };
    const route = await makeOntology('big by the route');
    await byRoute(route, { format: 'json', ontology: big(5_000_000) }, { dryRun: true }).expect((res) => expect([200, 201]).toContain(res.status));

    const id = await makeOntology('big in a job');
    const file = big(10_000_000);
    let longest = 0;
    let running = true;
    const health = (async () => {
      while (running) {
        const at = Date.now();
        await request(real.app.getHttpServer()).get('/api/health/live').expect(200);
        longest = Math.max(longest, Date.now() - at);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const { jobId } = await documentCheck(id, { format: 'json', ontology: file });
    await documentImport(id, { checkJobId: jobId });
    delay.disable();
    running = false;
    await health;
    process.stdout.write(`10 MB document (${file.length} bytes): health at most ${longest} ms, event loop held at most ${Math.round(delay.max / 1e6)} ms\n`);
    expect(longest).toBeLessThan(1000);
    expect(await db.ontologyConcept.count({ where: { ontologyId: id } })).toBe(1000);
  });
});

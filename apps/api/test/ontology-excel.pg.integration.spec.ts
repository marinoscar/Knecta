/**
 * #1264: the export of an ontology's business concepts as a workbook, through
 * the real API and a real PostgreSQL: the job, the downloaded file, what is
 * written and audited, an ontology without a semantic model, and the time for
 * 3,000 concepts while the API keeps answering.
 *
 * Opt-in, with EXCEL_EXPORT_IT_DATABASE as `semantic-model-excel.pg...` has it:
 * this spec drops, creates, migrates and drops `<that name>_ontology`, on the
 * server of the AUTH_E2E_PG_* variables. No Neo4j: the graph is stubbed.
 *   EXCEL_EXPORT_IT_DATABASE=excel_export npx jest --config ./test/jest.config.js -w 1 'ontology-excel\.pg'
 * EXCEL_EXPORT_IT_ONTOLOGY_EVIDENCE=<file> keeps the exported Adventure Works workbook.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import request from 'supertest';
import { CUT_MARK, readCellText, textForCell } from '../src/common/excel/cell-text';
import { readWorkbook } from '../src/common/excel/workbook-reader';
import { conceptMappingToRow, conceptToRow } from '../src/ontologies/business/business-rows';
import { seedBusinessModel } from '../src/ontologies/business/business-seed';
import { ONTOLOGY_FORMAT, ONTOLOGY_SHEET_KEYS, ontologyRows, ontologySheetSpecs } from '../src/ontologies/business/excel/ontology-workbook';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type BootOptions, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const database = process.env.EXCEL_EXPORT_IT_DATABASE ? `${process.env.EXCEL_EXPORT_IT_DATABASE}_ontology` : undefined;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(240_000);

const SPECS = Object.values(ontologySheetSpecs());
const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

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

/**
 * Asks GET /api/health/live over and over from a process of its own, so that
 * a blocked event loop of the API shows as a slow answer. `stop` ends it.
 */
function watchHealth(url: string) {
  const script = `
    let going = true, count = 0, failed = 0, slowest = 0;
    process.stdin.on('end', () => { going = false; }).resume();
    (async () => {
      while (going) {
        const began = Date.now();
        try { const res = await fetch(process.argv[1]); await res.text(); if (res.status !== 200) failed++; } catch { failed++; }
        slowest = Math.max(slowest, Date.now() - began);
        count++;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      process.stdout.write(JSON.stringify({ count, failed, slowest }));
    })();`;
  const child = spawn(process.execPath, ['-e', script, url], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  return {
    stop: () =>
      new Promise<{ count: number; failed: number; slowest: number }>((resolve, reject) => {
        child.on('close', () => {
          try {
            resolve(JSON.parse(out));
          } catch (error) {
            reject(error);
          }
        });
        child.stdin.end();
      }),
  };
}

describeIfDb('Ontology workbook export (PostgreSQL, #1264)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let base: string;

  const send = (method: 'get' | 'post', path: string, body?: object) => {
    const sent = request(real.app.getHttpServer())[method](`/api/ontologies${path}`).set('Authorization', `Bearer ${token}`);
    return body ? sent.send(body) : sent;
  };

  /** Starts an export, waits for its end and downloads the workbook. */
  async function exported(ontologyId: string) {
    const excel = `/${ontologyId}/business/excel`;
    const started = (await send('post', `${excel}/export`).expect(202)).body.data;
    let job = started;
    for (let i = 0; i < 1200 && job.progress.status === 'running'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      job = (await send('get', `${excel}/jobs/${started.jobId}`).expect(200)).body.data;
    }
    expect(job.progress.status).toBe('completed');
    const download = await send('get', `${excel}/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    return { job, download, bytes: download.body as Buffer, read: readWorkbook(download.body as Buffer, SPECS) };
  }

  const rowCounts = (read: ReturnType<typeof readWorkbook>) => ONTOLOGY_SHEET_KEYS.map((key) => read.sheets[key].rows.length);
  const rowsOf = (read: ReturnType<typeof readWorkbook>) => ONTOLOGY_SHEET_KEYS.map((key) => read.sheets[key].rows);

  /** Everything the database holds of a business layer. */
  const stateOf = async (ontologyId: string) => ({
    ontology: await db.ontology.findUniqueOrThrow({ where: { id: ontologyId } }),
    model: await db.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
    concepts: await db.ontologyConcept.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    relationships: await db.ontologyConceptRelationship.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    mappings: await db.ontologyConceptMapping.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
    versions: await db.changeVersion.count({ where: { ontologyId } }),
  });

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

  beforeAll(async () => {
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ providers: emptyGraph() });
    await real.app.listen(0, '127.0.0.1');
    base = (await real.app.getUrl()).replace('[::1]', '127.0.0.1');
    db = prismaFor(database!);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    userId = (await db.user.create({ data: { email: 'ana.morales@example.test', userRoles: { create: { roleId: role.id } } } })).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['admin'] });
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) await dropDatabase(database);
  });

  it('exports the seeded Adventure Works ontology, the same rows twice, and writes nothing to the layer', async () => {
    const model = adventureWorks();
    const id = await makeOntology('Adventure Works', model);
    await send('post', `/${id}/business/seed`, {}).expect((res) => expect([200, 201]).toContain(res.status));
    const before = await stateOf(id);
    expect(before.concepts.length).toBeGreaterThanOrEqual(14);

    const { job, download, bytes, read } = await exported(id);
    if (process.env.EXCEL_EXPORT_IT_ONTOLOGY_EVIDENCE) writeFileSync(process.env.EXCEL_EXPORT_IT_ONTOLOGY_EVIDENCE, bytes);

    expect(download.headers['content-disposition']).toBe('attachment; filename="Adventure_Works.xlsx"');
    expect(job.file).toMatchObject({ name: 'Adventure_Works.xlsx', size: bytes.length, version: before.model!.version });
    expect(job.progress.steps.map((step: any) => [step.key, step.state])).toEqual([
      ['read_content', 'done'],
      ['write_workbook', 'done'],
      ['store_file', 'done'],
    ]);
    expect(rowCounts(read)).toEqual([2, 14, 127, 12]);
    expect(read.meta).toMatchObject({ format: ONTOLOGY_FORMAT, ontology_id: id, layer_version: String(before.model!.version) });
    // The data columns, which need the semantic model
    expect(read.sheets.attributes.rows.filter((row) => !row.cells.dataField)).toEqual([]);
    expect(read.sheets.relationships.rows.filter((row) => !row.cells.dataRelationship)).toEqual([]);

    // Every cell, as a reader of the file gets the stored layer
    const { BusinessOntologyReadService } = require('../src/ontologies/business/business-ontology-read.service');
    const layer = await real.module.get<any>(BusinessOntologyReadService, { strict: false }).loadLayer(id, { withSemanticModel: true });
    const expected = ontologyRows(layer);
    for (const sheet of ONTOLOGY_SHEET_KEYS) {
      expect(read.sheets[sheet].rows.map(({ id: rowId, cells }) => ({ id: rowId, cells }))).toEqual(
        expected[sheet].map(({ id: rowId, cells }) => ({
          id: rowId,
          cells: Object.fromEntries(
            Object.entries(cells).flatMap(([key, value]) => (key === 'data' || (sheet === 'domains' && key === 'concepts') ? [] : [[key, readCellText(textForCell(value ?? ''))]])),
          ),
        })),
      );
    }

    const audit = await db.auditEvent.findMany({ where: { action: 'ontology.business_exported', targetId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: userId, targetType: 'ontology' });
    expect(audit[0].meta).toEqual({ ontologyId: id, format: 'xlsx', domains: 2, concepts: 14, attributes: 127, relationships: 12 });

    const again = await exported(id);
    expect(rowsOf(again.read)).toEqual(rowsOf(read));
    expect(await stateOf(id)).toEqual(before);
    // The log of the process holds no name and no description
    expect(real.output.text).not.toContain('Currency Rate');
    expect(real.output.text).not.toContain('currencyratedate');
  });

  it('exports an ontology without a semantic model: two concepts with one name, none related, a calculated one, a long description', async () => {
    const id = await makeOntology('Ventas');
    await send('post', `/${id}/business/excel/export`).expect(409).expect((res) => expect(res.body.code).toBe('BUSINESS_MODEL_EMPTY'));
    for (const name of ['Producto', 'ProductoVariante', 'PedidoGrande']) {
      const displayName = name === 'PedidoGrande' ? 'Pedido grande' : 'Producto';
      await send('post', `/${id}/business/concepts`, {
        name,
        type: 'EntityType',
        annotations: { 'knecta:display_name': displayName },
      }).expect(201);
    }
    await db.ontologyConcept.updateMany({ where: { ontologyId: id, name: 'PedidoGrande' }, data: { derivedBy: ['count(Producto) > 10'] } });
    await db.ontologyConcept.updateMany({ where: { ontologyId: id, name: 'Producto' }, data: { description: 'a'.repeat(40_000) } });

    const { read } = await exported(id);

    const rows = read.sheets.concepts.rows.map((row) => row.cells);
    expect(rows.map((cells) => cells.concept)).toEqual(['Producto (Producto)', 'Producto (ProductoVariante)', 'Pedido grande']);
    expect(rowCounts(read)).toEqual([0, 3, 0, 0]);
    expect(rows[0].description!.endsWith(CUT_MARK)).toBe(true);
    expect(rows[0].description!.length).toBeLessThanOrEqual(32_767);
  });

  it('exports 3,000 concepts with 10,000 attributes in under 60 s while the API answers', async () => {
    const description = 'What one value of this column means to the people who ask about it. '.repeat(3);
    const datasets = Array.from({ length: 3000 }, (_, d) => ({
      name: `table_${d}`,
      description,
      source: `shop.public.table_${d}`,
      primary_key: ['column_0'],
      // 1,000 tables of four columns and 2,000 of three
      fields: Array.from({ length: d < 1000 ? 4 : 3 }, (_, f) => ({
        name: `column_${f}`,
        description,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `column_${f}` }] },
      })),
    }));
    const relationships = datasets.slice(1).map(({ name }, at) => ({
      name: `${name}_to_table_${at}`,
      from: name,
      from_columns: ['column_1'],
      to: `table_${at}`,
      to_columns: ['column_0'],
    }));
    const model = { version: '0.1.1', semantic_model: [{ name: 'shop', datasets, relationships }] };
    const id = await makeOntology('Large', model);
    const { ontology, mapping } = seedBusinessModel({ ontologyName: 'Large', semanticModel: model, semanticModelName: 'shop' } as any);
    const rows = ontology.concepts.map((document, position) => ({ conceptId: randomUUID(), position, document, ...conceptToRow(document) }));
    const json = (value: object) => value as unknown as Prisma.InputJsonValue;
    await db.ontologyConcept.createMany({
      data: rows.map(({ conceptId, position, concept }) => ({ ...concept, id: conceptId, ontologyId: id, position }) as Prisma.OntologyConceptCreateManyInput),
    });
    await db.ontologyConceptRelationship.createMany({
      data: rows.flatMap(({ conceptId, relationships: own }) =>
        own.map((row) => ({ ...row, conceptId, ontologyId: id }) as Prisma.OntologyConceptRelationshipCreateManyInput),
      ),
    });
    const idOf = new Map(rows.map((row) => [row.document.name, row.conceptId]));
    await db.ontologyConceptMapping.createMany({
      data: mapping.concept_mappings.map((cm) => {
        const row = conceptMappingToRow(cm);
        return { ontologyId: id, conceptId: idOf.get(cm.concept)!, objectMappings: json(row.objectMappings as object), linkMappings: json(row.linkMappings as object) };
      }),
    });

    const health = watchHealth(`${base}/api/health/live`);
    const began = Date.now();
    const { read, bytes } = await exported(id);
    const elapsed = Date.now() - began;
    const answered = await health.stop();

    process.stdout.write(
      `3,000 concepts exported through the API in ${elapsed} ms, ${bytes.length} bytes; ` +
        `GET /api/health/live answered ${answered.count} times, ${answered.failed} failed, slowest ${answered.slowest} ms\n`,
    );
    expect(rowCounts(read)).toEqual([0, 3000, 10000, 2999]);
    expect(elapsed).toBeLessThan(60_000);
    expect(answered.failed).toBe(0);
    expect(answered.count).toBeGreaterThan(10);
    expect(answered.slowest).toBeLessThan(5_000);
  });
});

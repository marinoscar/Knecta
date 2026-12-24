/**
 * OD.20 (#588, epic #565): the whole capability on one scripted source change,
 * through the real application over HTTP, on a real PostgreSQL warehouse and a
 * real Neo4j. No model call: the semantic model is written by the spec and no
 * embedding provider is configured.
 *
 * The warehouse is read by a login that only reads. The steps follow each
 * other and tell one story: a healthy ontology, a change of the source, the
 * diagnosis, the full examination, the treatment of the renamed column, and
 * the export.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1. PostgreSQL comes from the
 * AUTH_E2E_PG_* variables (CREATEDB and CREATEROLE), Neo4j from NEO4J_HOST,
 * NEO4J_PORT, NEO4J_USER and NEO4J_PASSWORD. It makes and drops databases and
 * a role of its own and deletes only the graph of its own ontology.
 *
 *   ONTOLOGY_DOCTOR_IT=1 NEO4J_PASSWORD=... npx jest --config ./test/jest.config.js 'ontology-doctor\.e2e' -w 1
 */
import Ajv2020 from 'ajv/dist/2020';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { ConfigService } from '@nestjs/config';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_588_scenario_${process.pid}`;
const WAREHOUSE_DB = `${DB}_wh`;
const ROLE = `od_588_reader_${process.pid}`;
const PASSWORD = 'od-588-reader';
const SCHEMA_FILE = join(__dirname, '../../../docs/specs/schemas/doctor-report-v1.schema.json');
/** The labels of the physical graph and of the business projection. */
const GRAPH_LABELS = ['Dataset', 'Field', 'Metric', 'OntologyMeta', 'Concept', 'ConceptRelationship'];

/** Every value of every row of step 1: none may appear in an export. */
const CUSTOMERS = [
  [918273001, 'Mariana Fernández Quesada', 'zz-region-norte'],
  [918273002, 'Alejandro Villalobos Mora', 'zz-region-sur'],
  [918273003, 'Gabriela Jiménez Salas', 'zz-region-sur'],
] as const;
const REGIONS = [
  ['zz-region-norte', 'Territorio Guanacaste Alto'],
  ['zz-region-sur', 'Territorio Osa Profunda'],
] as const;
const ORDERS = [
  [827364001, 918273001, '7351.918273', '2019-03-17'],
  [827364002, 918273002, '6248.827364', '2019-04-29'],
] as const;
const SHIPMENTS = [
  [736455001, 827364001, 'ZZTRACK-ALAJUELA'],
  [736455002, 827364002, 'ZZTRACK-LIMON'],
] as const;
const INVOICES = [
  [645546001, 827364001, '5139.736455'],
  [645546002, 827364002, '4027.645546'],
] as const;
const ROW_VALUES = [...CUSTOMERS, ...REGIONS, ...ORDERS, ...SHIPMENTS, ...INVOICES].flatMap((row) => row.map(String));

const QUESTIONS = ['Revenue by region last quarter', 'Top 10 customers by region'];
const QUERIES = [
  `SELECT c.region_code, SUM(o.total_amount) AS revenue FROM sales.orders o
     JOIN sales.customers c ON c.customer_id = o.customer_id GROUP BY c.region_code`,
  `SELECT c.region_code, c.name, COUNT(*) AS orders FROM sales.customers c
     JOIN sales.orders o ON o.customer_id = c.customer_id GROUP BY c.region_code, c.name ORDER BY orders DESC LIMIT 10`,
];
/** Parts of those statements. Not `SELECT` alone: the report suggests a `GRANT SELECT` statement. */
const SQL_FRAGMENTS = ['SELECT c.', 'JOIN sales.', 'GROUP BY'];

const expression = (text: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: text }] });

/** The semantic model a generation would have written for the schema, with the column type of every field. */
function commercialModel(): any {
  // Loaded late: the modules of src read the environment when they are loaded
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
  const field = (name: string, dataType: string, primaryKey = false) => {
    const out: Record<string, unknown> = { name, expression: expression(name), label: name, description: `The ${name}` };
    setKnectaValues(out, { data_type: dataType, is_primary_key: primaryKey });
    return out;
  };
  const dataset = (name: string, key: string, fields: unknown[]) => ({
    name,
    source: `${WAREHOUSE_DB}.sales.${name}`,
    description: `The ${name}`,
    primary_key: [key],
    fields,
  });
  const relationship = (from: string, column: string, to: string, toColumn: string) => ({
    name: `${from}_to_${to}`,
    from,
    from_columns: [column],
    to,
    to_columns: [toColumn],
  });
  const metric = (name: string, sql: string) => ({ name, description: `The ${name}`, expression: expression(sql) });
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'commercial_operations',
        datasets: [
          dataset('customers', 'customer_id', [field('customer_id', 'integer', true), field('name', 'text'), field('region_code', 'text')]),
          dataset('sales_regions', 'code', [field('code', 'text', true), field('label', 'text')]),
          dataset('orders', 'order_id', [
            field('order_id', 'integer', true),
            field('customer_id', 'integer'),
            field('total_amount', 'numeric'),
            field('order_date', 'date'),
          ]),
          dataset('shipments_legacy', 'shipment_id', [
            field('shipment_id', 'integer', true),
            field('order_id', 'integer'),
            field('tracking_code', 'text'),
          ]),
          dataset('invoices', 'invoice_id', [field('invoice_id', 'integer', true), field('order_id', 'integer'), field('amount', 'numeric')]),
        ],
        relationships: [
          relationship('customers', 'region_code', 'sales_regions', 'code'),
          relationship('orders', 'customer_id', 'customers', 'customer_id'),
          relationship('shipments_legacy', 'order_id', 'orders', 'order_id'),
          relationship('invoices', 'order_id', 'orders', 'order_id'),
        ],
        metrics: [
          metric('active_regions', 'COUNT(DISTINCT customers.region_code)'),
          metric('customers_per_region', 'COUNT(DISTINCT customers.customer_id) / NULLIF(COUNT(DISTINCT customers.region_code), 0)'),
          metric('total_revenue', 'SUM(orders.total_amount)'),
          metric('shipment_count', 'COUNT(shipments_legacy.shipment_id)'),
        ],
      },
    ],
  };
}

describeDoctorPg('Ontology Doctor end to end (OD.20, #588)', () => {
  jest.setTimeout(300_000);

  let real: RealApp;
  let prisma: any;
  let runs: any;
  let discovery: any;
  let admin: string;
  let userId: string;
  let modelId: string;
  let ontologyId: string;
  /** What the quick check-up of step 4 found, for the steps after it. */
  let changed: { runId: string; codes: string[] };
  let fullRunId: string;

  // ─── Warehouse ────────────────────────────────────────────────────────────

  async function sql(database: string, ...statements: string[]): Promise<void> {
    const client = await openClient(database);
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  }

  const rows = (table: string, values: readonly (readonly unknown[])[]) =>
    `INSERT INTO sales.${table} VALUES ${values.map((row) => `(${row.map((v) => (typeof v === 'number' ? v : `'${v}'`)).join(', ')})`).join(', ')}`;

  const createWarehouse = () =>
    sql(
      WAREHOUSE_DB,
      'CREATE SCHEMA sales',
      `GRANT USAGE ON SCHEMA sales TO ${ROLE}`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT SELECT ON TABLES TO ${ROLE}`,
      'CREATE TABLE sales.customers (customer_id integer PRIMARY KEY, name text, region_code text)',
      'CREATE TABLE sales.sales_regions (code text PRIMARY KEY, label text)',
      'CREATE TABLE sales.orders (order_id integer PRIMARY KEY, customer_id integer, total_amount numeric, order_date date)',
      'CREATE TABLE sales.shipments_legacy (shipment_id integer PRIMARY KEY, order_id integer, tracking_code text)',
      'CREATE TABLE sales.invoices (invoice_id integer PRIMARY KEY, order_id integer, amount numeric)',
      rows('customers', CUSTOMERS),
      rows('sales_regions', REGIONS),
      rows('orders', ORDERS),
      rows('shipments_legacy', SHIPMENTS),
      rows('invoices', INVOICES),
    );

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  const http = () => request(real.app.getHttpServer());
  const authorized = (call: request.Test) => call.set('Authorization', `Bearer ${admin}`);

  async function get(path: string) {
    const res = await authorized(http().get(`/api${path}`));
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    return res.body.data;
  }

  const doctor = (path: string) => get(`/ontologies/${ontologyId}/doctor${path}`);

  /** Runs a check-up to its end, through the API. */
  async function checkUp(tier: 'quick' | 'full') {
    const res = await authorized(http().post(`/api/ontologies/${ontologyId}/doctor/runs`)).send({ tier });
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    const runId: string = res.body.data.runId;
    await runs.waitForIdle(runId);
    const run = await doctor(`/runs/${runId}`);
    expect([run.status, run.errorCode, run.tier]).toEqual(['completed', null, tier]);
    const listed = await doctor(`/runs/${runId}/findings?pageSize=100`);
    const stored: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId } });
    return {
      runId,
      run,
      /** Every finding, folded ones included. */
      stored,
      /** The findings listed on their own. */
      listed: listed.items as any[],
      counts: listed.counts,
      codes: (listed.items as any[]).map((f) => `${f.code} ${f.severity} ${f.subject.key}`).sort(),
      one: (code: string, key?: string) => {
        const found = (listed.items as any[]).filter((f) => f.code === code && (!key || f.subject.key === key));
        expect({ code, key, found: found.length }).toEqual({ code, key, found: 1 });
        return found[0];
      },
    };
  }

  /** Everything of the ontology a check-up must not change. */
  const state = async () =>
    JSON.parse(
      JSON.stringify({
        model: await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } }),
        elements: await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } }),
        ontology: await prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId } }),
        business: await prisma.ontologyBusinessModel.findUnique({ where: { ontologyId } }),
        concepts: await prisma.ontologyConcept.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
        relationships: await prisma.ontologyConceptRelationship.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
        mappings: await prisma.ontologyConceptMapping.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
        verifiedQueries: await prisma.dataAgentVerifiedQuery.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
      }),
    );

  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

  /**
   * The value index is built in the background after a create or a rebuild; it
   * must not run into the next step. `since`: the refresh before the rebuild.
   */
  async function valueIndexBuilt(since = ''): Promise<string> {
    for (let i = 0; i < 600; i += 1) {
      const status = await get(`/ontologies/${ontologyId}/values`);
      if (status.state === 'idle' && (status.lastRefreshedAt ?? '') > since) return status.lastRefreshedAt;
      await pause();
    }
    throw new Error('The value index did not finish');
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(WAREHOUSE_DB);
    await sql('postgres', `DROP ROLE IF EXISTS ${ROLE}`, `CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {
      // No provider of any kind: neither a chat nor an embedding call can be made
      OPENAI_API_KEY: undefined,
      ANTHROPIC_API_KEY: undefined,
      AZURE_OPENAI_API_KEY: undefined,
    });
    await createWarehouse();

    // The shared boot helper has no graph: the real services, on the real Neo4j
    const env: Record<string, unknown> = {
      'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
      'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
      'neo4j.user': process.env.NEO4J_USER || 'neo4j',
      'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
    };
    const graph = new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    const noEmbeddings = {
      getProvider: () => {
        throw new Error('No embedding provider in this test');
      },
    };
    real = await bootRealApp({
      graphCounts: 'neo4j',
      providers: [
        { provide: NeoGraphService, useValue: graph },
        { provide: NeoOntologyService, useValue: new NeoOntologyService(graph, noEmbeddings, {}) },
      ],
    });
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    // The instance the check-ups call
    discovery = provider('../src/ontologies/doctor/doctor-pipeline.service', 'DoctorPipeline').discovery;

    const role = await prisma.role.findUnique({ where: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: 'maria.lopez@example.com', displayName: 'María López', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    admin = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
  });

  afterAll(async () => {
    try {
      if (real && ontologyId) {
        await runs.onModuleDestroy();
        await provider<NeoGraphService>('../src/neo-graph/neo-graph.service', 'NeoGraphService').writeTransaction(async (tx) => {
          // By label: only a labelled node is found through its ontologyId index
          for (const label of GRAPH_LABELS) {
            await tx.run(`MATCH (n:${label}) WHERE n.ontologyId = $ontologyId DETACH DELETE n`, { ontologyId });
          }
        });
      }
    } finally {
      await real?.close();
      await dropDatabase(DB);
      await dropDatabase(WAREHOUSE_DB);
      // The role can go once the database that holds its grants is gone
      await sql('postgres', `DROP ROLE IF EXISTS ${ROLE}`);
    }
  });

  // ─── The scenario ─────────────────────────────────────────────────────────

  it('1. builds an ontology over the schema, with mapped concepts and two verified queries', async () => {
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const { checkOssieDocument } = require('../src/semantic-models/agent/osi/ossie-document');
    const { validateAndFixModel } = require('../src/semantic-models/agent/validation/structural-validator');
    const connection = await prisma.dataConnection.create({
      data: {
        name: 'commercial warehouse',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: WAREHOUSE_DB,
        username: ROLE,
        encryptedCredential: encrypt(PASSWORD, getEncryptionKey()),
        createdByUserId: userId,
      },
    });
    const model = commercialModel();
    expect(validateAndFixModel(structuredClone(model)).fatalIssues).toEqual([]);
    expect(checkOssieDocument(model).schema.valid).toBe(true);
    modelId = (
      await prisma.semanticModel.create({
        data: { name: 'commercial', connectionId: connection.id, databaseName: WAREHOUSE_DB, sources: { create: { key: 'main', connectionId: connection.id, databaseName: WAREHOUSE_DB, position: 0 } }, status: 'ready', model, createdByUserId: userId },
      })
    ).id;
    await provider('../src/semantic-models/elements/semantic-model-elements.service', 'SemanticModelElementsService').ensureRows(modelId);

    const created = await authorized(http().post('/api/ontologies')).send({ name: 'Commercial operations', semanticModelId: modelId });
    expect([created.status, created.body.data?.status]).toEqual([201, 'creating']);
    ontologyId = created.body.data.id;
    // Before anything changes: no check-up of its own may run into the steps below
    const schedule = await authorized(http().put(`/api/ontologies/${ontologyId}/doctor/schedule`)).send({
      quickEnabled: false,
      fullEnabled: false,
      onChangeEnabled: false,
      emailEnabled: false,
    });
    expect(schedule.status).toBe(200);
    for (let i = 0; i < 600; i += 1) {
      if ((await prisma.ontology.findUniqueOrThrow({ where: { id: ontologyId } })).status !== 'creating') break;
      await pause();
    }
    expect((await get(`/ontologies/${ontologyId}`)).status).toBe('ready');
    await valueIndexBuilt();

    // The seed made a concept per dataset; the source's table name says "legacy", the business does not
    const concepts = `/ontologies/${ontologyId}/business/concepts`;
    const names = async () => (await get(`${concepts}?pageSize=100`)).items.map((c: any) => c.name).sort();
    const seeded: string[] = await names();
    const legacy = seeded.find((n) => /shipment/i.test(n))!;
    if (legacy !== 'Shipment') {
      const current = await authorized(http().get(`/api${concepts}/${legacy}`));
      const renamed = await authorized(http().put(`/api${concepts}/${legacy}`))
        .set('If-Match', current.headers.etag)
        .send({ ...current.body.data.document, name: 'Shipment' });
      expect({ status: renamed.status, body: renamed.status === 200 ? null : renamed.body }).toEqual({ status: 200, body: null });
    }
    expect(await names()).toEqual(expect.arrayContaining(['Customer', 'Order', 'Shipment']));
    for (const [concept, dataset] of [
      ['Customer', 'customers'],
      ['Order', 'orders'],
      ['Shipment', 'shipments_legacy'],
    ]) {
      expect({ concept, mapping: JSON.stringify(await get(`${concepts}/${concept}/mapping`)).includes(`${dataset}.`) }).toEqual({
        concept,
        mapping: true,
      });
    }

    // The verified-query route embeds the question, and there is no provider: the rows it would store
    for (const [i, query] of QUERIES.entries()) {
      await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: QUESTIONS[i], sql: query, lastValidatedAt: new Date('2026-12-20T06:00:00.000Z'), createdByUserId: userId },
      });
    }
  });

  it('2. a quick check-up of the unchanged source is healthy', async () => {
    const healthy = await checkUp('quick');

    expect(healthy.codes).toEqual([]);
    expect(healthy.stored).toEqual([]);
    expect(healthy.run.layers.map((l: any) => [l.layer, l.status])).toEqual([
      ['warehouse', 'ok'],
      ['semantic_model', 'ok'],
      ['business_ontology', 'ok'],
      ['verified_queries', 'ok'],
    ]);
    expect(healthy.run.verdict).toBe('healthy');
  });

  it('3. the source changes', async () => {
    await sql(
      WAREHOUSE_DB,
      'ALTER TABLE sales.customers RENAME COLUMN region_code TO sales_region',
      'ALTER TABLE sales.orders ALTER COLUMN total_amount TYPE text',
      'DROP TABLE sales.shipments_legacy',
      `REVOKE SELECT ON sales.invoices FROM ${ROLE}`,
      'CREATE TABLE sales.returns (return_id integer PRIMARY KEY, order_id integer)',
    );
  });

  it('4. the quick check-up says what broke and how to treat it, and changes nothing', async () => {
    const before = await state();

    const found = await checkUp('quick');

    expect(await state()).toEqual(before);
    expect(found.run.verdict).toBe('needs_treatment');

    const column = found.one('column_removed', 'customers.region_code');
    expect(column.severity).toBe('breaking');
    expect(column.evidence.renameCandidates).toEqual(['sales_region']);
    expect(column.treatment).toMatchObject({ action: 'remap_field', params: { toColumn: 'sales_region' } });
    const keys = Object.fromEntries(Object.entries(column.affects).map(([list, refs]) => [list, (refs as any[]).map((r) => r.key)]));
    expect(keys).toMatchObject({
      fields: ['customers.region_code'],
      relationships: ['customers_to_sales_regions'],
      metrics: ['active_regions', 'customers_per_region'],
      concepts: ['Customer'],
    });
    expect(keys.verifiedQueries).toHaveLength(2);

    expect(found.one('column_type_changed', 'orders.total_amount')).toMatchObject({
      severity: 'breaking',
      evidence: { storedType: 'numeric', liveType: 'text', change: 'breaking' },
    });
    const table = found.one('table_removed');
    expect(table).toMatchObject({ severity: 'breaking', subject: { dataset: 'shipments_legacy' } });
    expect(table.affects.concepts.map((r: any) => r.key)).toContain('Shipment');
    expect(table.concepts).toContain('Shipment');
    expect(found.one('table_unreadable')).toMatchObject({ severity: 'inconclusive', subject: { dataset: 'invoices' } });
    expect(found.one('new_table')).toMatchObject({ severity: 'info', evidence: { count: 1, tables: ['sales.returns'] } });

    // Folding: both queries that will fail are explained by the column, listed under it and not counted
    const folded = found.stored.filter((f) => f.causedBy === column.fingerprint);
    expect(folded.filter((f) => f.code === 'verified_query_will_fail')).toHaveLength(2);
    expect(column.foldedCount).toBe(folded.length);
    expect(found.listed.filter((f) => f.code === 'verified_query_will_fail')).toEqual([]);
    const detail = await doctor(`/runs/${found.runId}/findings/${column.id}`);
    expect(detail.folded.map((f: any) => f.id).sort()).toEqual(folded.map((f) => f.id).sort());

    changed = { runId: found.runId, codes: found.codes };
  });

  it('5. the full examination folds the broken relationship without proving it, and disables no verified query', async () => {
    const queries = (await state()).verifiedQueries;
    const proofs = jest.spyOn(discovery, 'runRelationshipProof');
    const before = await state();
    try {
      const full = await checkUp('full');
      fullRunId = full.runId;

      expect(await state()).toEqual(before);
      const column = full.one('column_removed', 'customers.region_code');
      expect(column.affects.relationships.map((r: any) => r.key)).toEqual(['customers_to_sales_regions']);
      // Not proved: no query of a proof names the lost column, and nothing is reported on the relationship
      expect(proofs.mock.calls.length).toBeGreaterThan(0);
      expect(JSON.stringify(proofs.mock.calls)).not.toContain('region_code');
      expect(full.stored.filter((f) => f.subject.key === 'customers_to_sales_regions')).toEqual([]);
      // The others were: and the one on the table the login lost is reported as not proved, not as fine
      expect(JSON.stringify(proofs.mock.calls)).toContain('customer_id');
      expect(full.one('relationship_proof_inconclusive', 'invoices_to_orders')).toMatchObject({
        severity: 'inconclusive',
        evidence: { reason: 'permission_denied' },
      });

      expect((await state()).verifiedQueries).toEqual(queries);
      expect(queries.map((q: any) => q.status)).toEqual(['active', 'active']);
    } finally {
      proofs.mockRestore();
    }
  });

  it('6. after the remap and a rebuild, the removed column is gone from the diagnosis and the rest remains', async () => {
    const elements = await get(`/semantic-models/${modelId}/elements?kind=field&dataset=customers&pageSize=100`);
    const element = elements.items.find((e: any) => e.key === 'customers.region_code');
    const { modelVersion } = await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });

    const remap = await authorized(http().post(`/api/semantic-models/${modelId}/elements/${element.id}/remap`))
      .set('If-Match', String(modelVersion))
      .send({ toColumn: 'sales_region' });
    expect({ status: remap.status, body: remap.status === 200 ? null : remap.body }).toEqual({ status: 200, body: null });
    expect(remap.body.data).toMatchObject({ from: 'region_code', to: 'sales_region', modelVersion: modelVersion + 1 });

    const refreshed = await valueIndexBuilt();
    const rebuilt = await authorized(http().post(`/api/ontologies/${ontologyId}/rebuild`)).send();
    expect([rebuilt.status, rebuilt.body.data?.status]).toEqual([202, 'creating']);
    await valueIndexBuilt(refreshed);

    const after = await checkUp('quick');

    expect(after.stored.filter((f) => f.code === 'column_removed')).toEqual([]);
    const remaining = changed.codes.filter((line) => !line.startsWith('column_removed '));
    // The rebuild validated the verified queries, which still name the old column, and disabled them:
    // that is reported too, and nothing else is new
    expect((await state()).verifiedQueries.map((q: any) => q.status)).toEqual(['disabled', 'disabled']);
    expect(after.codes.filter((line) => !line.startsWith('verified_query_disabled '))).toEqual(remaining);
    expect(after.stored.filter((f) => f.code === 'verified_query_disabled')).toHaveLength(2);
    expect(after.run.verdict).toBe('needs_treatment');
  });

  it('7. the export of each diagnosis fits the v1 schema and holds no row value, question or SQL', async () => {
    const validate = new Ajv2020({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));
    const latest = (await doctor('')).latest.id;

    for (const runId of [changed.runId, fullRunId, latest]) {
      for (const format of ['json', 'md'] as const) {
        const res = await authorized(http().get(`/api/ontologies/${ontologyId}/doctor/runs/${runId}/export?format=${format}`));
        expect(res.status).toBe(200);
        if (format === 'json') {
          const report = JSON.parse(res.text);
          expect({ valid: validate(report), errors: validate.errors }).toEqual({ valid: true, errors: null });
          expect(report.findings.length).toBeGreaterThan(0);
        } else if (runId === changed.runId) {
          expect(res.text).toContain('sales_region');
        }
        expect({ format, leaked: [...ROW_VALUES, ...QUESTIONS, ...SQL_FRAGMENTS].filter((value) => res.text.includes(value)) }).toEqual({
          format,
          leaked: [],
        });
      }
    }
  });
});

/**
 * #677 (epic #666): datasets from a query, from the query to an answer and an
 * Ontology Doctor finding, through the HTTP API, on a real PostgreSQL and Neo4j.
 *
 * Scenario 1, one connection: a dataset whose query joins two tables is
 * refused when it writes, then tested, created and checked; a relationship to
 * another dataset and a metric over it are added, checked and accepted; the
 * ontology is built; the Data Agent answers a question whose SQL names the
 * dataset; a quick check-up and a full examination are healthy; a column the
 * query reads is dropped; both find it, and the source changes guard refuses
 * the question with `source_changed`.
 *
 * Scenario 2, two connections (two databases of the same server): the same over
 * a dataset whose query reads both, run in DuckDB, with the row cap and a
 * removed table of the second connection.
 *
 * STUBBED, and only this:
 * - the chat model of the Data Agent (`FakeAgentLlm`): the plan, the SQL and
 *   the combine statement are written here;
 * - embeddings (a fake provider), so vector search ranks arbitrarily.
 * The semantic model starts as one table dataset written by the spec. No
 * provider key is used and no accuracy of any model is measured.
 *
 * REAL: the application and its HTTP routes, the warehouses and their logins
 * that only read, the read-only rules, the query test, check and proofs, the
 * metric dry run, the ontology build, the Neo4j graph, the Doctor, the checks
 * of the agent and every SQL statement it sends, and DuckDB.
 *
 * Opt-in: runs only when BENCHMARK_E2E_IT=1; the CI job "Benchmarks End to End
 * (fake model)" names it. A Neo4j that is not there fails it: the application
 * does not start. For a local run without Neo4j only, E2E_MEMORY_GRAPH=1 holds
 * the graph in memory (`helpers/memory-graph.ts`; refused when CI is set).
 *
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_677 \
 *   NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js 'dataset-query-e2e\.pg' -w 1
 *
 * POSTGRES_DB is a migrated, throwaway Knecta database; its user can create
 * databases and roles. The spec switches `dataAgent.guards.sourceChanges` on
 * and lowers `dataAgent.research.intermediateRowCap` for a step, and puts both
 * back.
 */
import { createHash, randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { LlmService } from '../src/llm/llm.service';
import { DoctorRunService } from '../src/ontologies/doctor/doctor-run.service';
import { DatasetQueryTestService } from '../src/semantic-models/dataset-queries/dataset-query-test.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { validateOssieDocument } from '../src/semantic-models/agent/osi/ossie-schema-validator';
import { parseDatasetSource, setQuerySources, setSourceKey } from '../src/semantic-models/sources/dataset-source';
import { useMemoryGraph } from './helpers/memory-graph';

const describeIf = process.env.BENCHMARK_E2E_IT === '1' ? describe : describe.skip;

const SUFFIX = `${process.pid}_${randomBytes(3).toString('hex')}`;
/** Scenario 1. */
const ONE_DB = `knecta_e2e677_one_${SUFFIX}`;
/** Scenario 2: the first and the second connection. */
const SHOP_DB = `knecta_e2e677_shop_${SUFFIX}`;
const CRM_DB = `knecta_e2e677_crm_${SUFFIX}`;
const roleOf = (database: string) => `${database}_ro`;
const PASSWORD = randomBytes(18).toString('hex');
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'appdb',
};
const PERMISSIONS = [
  'connections:read',
  'connections:write',
  'connections:delete',
  'connections:test',
  'semantic_models:read',
  'semantic_models:write',
  'semantic_models:delete',
  'ontologies:read',
  'ontologies:write',
  'ontologies:delete',
  'data_agent:read',
  'data_agent:write',
  'system_settings:read',
  'system_settings:write',
];

// ---------------------------------------------------------------------------
// The fixture: orders, customers and regions. The expected answer is computed
// from these arrays, apart from any SQL.
// ---------------------------------------------------------------------------

/**
 * A literal of every dataset query and a value of `orders.status`: the query
 * excludes the cancelled orders. It may be in the stored model and in the
 * warehouse, and nowhere else.
 */
const MARKER = 'zzcancelled677';

/** Enough regions that a proof between two connections has a sample to judge (4 would be `sample_too_small`). */
const REGIONS = Array.from({ length: 30 }, (_, i) => [`RG-${(i + 1) * 17}`, `Zona ${String(i + 1).padStart(2, '0')}`] as [string, string]);
const CUSTOMERS = Array.from({ length: 60 }, (_, i) => ({
  code: `C-${(i + 1) * 13}`,
  name: `Cliente ${i + 1}`,
  region: REGIONS[(i * 7) % REGIONS.length][0],
}));
/** 240 orders, one in nine cancelled; amounts in cents. */
const ORDERS = Array.from({ length: 240 }, (_, i) => ({
  orderNo: (i + 1) * 101,
  code: CUSTOMERS[(i * 11) % CUSTOMERS.length].code,
  cents: 1000 + ((i * 3779) % 9000),
  status: i % 9 === 0 ? MARKER : 'paid',
}));
const PAID = ORDERS.filter((o) => o.status !== MARKER);

function expectedByRegion(): Array<[string, number]> {
  const regionName = new Map(REGIONS);
  const regionOfCustomer = new Map(CUSTOMERS.map((c) => [c.code, regionName.get(c.region)!]));
  const cents = new Map<string, number>();
  for (const order of PAID) {
    const region = regionOfCustomer.get(order.code)!;
    cents.set(region, (cents.get(region) ?? 0) + order.cents);
  }
  return [...cents].map(([k, v]) => [k, v / 100] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
}

const DATASET = 'customer_orders';
const METRIC = 'total_customer_order_amount';
const QUESTION = 'What is the total order amount of the customer orders of each sales region?';
const RESULT_COLUMNS = ['order_id', 'customer_code', 'region_code', 'amount'];

/** Scenario 1: one statement of PostgreSQL over two tables. */
const ONE_QUERY = `SELECT o.order_id, c.customer_code, c.region_code, o.amount
FROM shop.orders o
JOIN shop.customers c ON c.customer_code = o.customer_code
WHERE o.status <> '${MARKER}'`;
/** Scenario 2: DuckDB SQL, each table with its source in front. */
const CROSS_QUERY = `SELECT o.order_id, c.customer_code, c.region_code, o.amount
FROM shop.sales.orders o
JOIN crm.people.customers c ON c.customer_code = o.customer_code
WHERE o.status <> '${MARKER}'`;

/** What the model writes: it names the dataset, never its query or the tables behind it. */
const ONE_SQL = `SELECT r.region_name, SUM(co.amount) AS total_amount FROM ${DATASET} co JOIN shop.regions r ON r.region_code = co.region_code GROUP BY r.region_name`;
const CROSS_SQL = `SELECT region_code, SUM(amount) AS total_amount FROM ${DATASET} GROUP BY region_code`;
/** A question that needs the dataset and a table of one connection: one read each, then a DuckDB join on the relationship. */
const SPLIT_DATASET_SQL = `SELECT co.region_code AS link_1_k1, SUM(co.amount) AS total_amount FROM ${DATASET} co GROUP BY co.region_code`;
const SPLIT_TABLE_SQL = 'SELECT r.region_code AS link_1_k1, r.region_name FROM people.regions r';

const RELATIONSHIP = {
  name: 'customer_orders_to_regions',
  from: DATASET,
  to: 'regions',
  from_columns: ['region_code'],
  to_columns: ['region_code'],
};
const METRIC_FRAGMENT = {
  name: METRIC,
  description: 'Total order amount of the customer orders',
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `SUM(${DATASET}.amount)` }] },
};

const textOf = (m: BaseMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
const USAGE = { input_tokens: 500, output_tokens: 100, total_tokens: 600 };

/** What the stubbed model of the Data Agent writes for the next answers. */
interface Script {
  /** The statement over the query dataset. */
  sql: string;
  datasets: string[];
  relationships: string[];
}

/** One statement of the SQL builder. */
function querySpec(sql: string, datasets: string[], relationshipsUsed: string[], measureDatasets: string[]) {
  return {
    sql,
    fullSql: sql,
    description: 'Read what the question needs',
    notes: '',
    datasetsUsed: datasets,
    relationshipsUsed,
    measureDatasets,
    groupByColumns: [],
    expectedColumns: [],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  };
}

/** The stubbed model of the Data Agent. Keeps every prompt it was sent. */
class FakeAgentLlm extends BaseChatModel {
  readonly prompts: string[] = [];
  script: Script = { sql: ONE_SQL, datasets: [DATASET], relationships: [] };

  constructor() {
    super({});
  }

  _llmType(): string {
    return 'fake-dataset-query';
  }

  private keep(messages: BaseMessage[]) {
    this.prompts.push(messages.map(textOf).join('\n'));
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.keep(messages);
    const system = messages.find((m) => m._getType() === 'system');
    let text = 'Done.';
    if (system && textOf(system).startsWith('You combine the results')) {
      // The product names the tables; the one with `region_name` is the table dataset's
      const tables = [...textOf(system).matchAll(/### (step_\d+) [^\n]*\n[^\n]*\nColumns: ([^\n]*)/g)];
      const names = tables.find((t) => /\bregion_name\b/.test(t[2]))?.[1];
      const totals = tables.find((t) => t[1] !== names)?.[1];
      text =
        names && totals
          ? `\`\`\`sql\nSELECT n.region_name, SUM(t.total_amount) AS total_amount FROM ${totals} t JOIN ${names} n ON t.link_1 = n.link_1 GROUP BY n.region_name\n\`\`\``
          : 'CANNOT_COMBINE: no script';
    }
    const message = new AIMessage({ content: text, usage_metadata: USAGE });
    return { generations: [{ text, message }], llmOutput: {} };
  }

  bindTools(_tools: unknown): any {
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.keep(Array.isArray(messages) ? messages : []);
      return new AIMessage({ content: 'Done.', tool_calls: [], usage_metadata: USAGE });
    });
  }

  withStructuredOutput(schema: any): any {
    const shape = schema?.shape ?? {};
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.keep(messages);
      const raw = new AIMessage({ content: '', usage_metadata: USAGE });
      const reply = (parsed: unknown) => ({ raw, parsed });
      const { sql, datasets, relationships } = this.script;

      if ('route' in shape) {
        return reply({
          route: 'analytical',
          intent: 'Answer the question',
          ambiguities: [],
          confidenceLevel: 'high',
          clarificationQuestions: [],
          followUpOf: null,
          query: null,
          requiredConcepts: [],
          requirements: [],
        });
      }
      if ('steps' in shape) {
        return reply({
          complexity: 'analytical',
          intent: 'Answer the question',
          metrics: [],
          dimensions: [],
          timeWindow: null,
          filters: [],
          grain: 'per region',
          ambiguities: [],
          acceptanceChecks: [],
          shouldClarify: false,
          clarificationQuestions: [],
          confidenceLevel: 'high',
          followUpOf: null,
          requiredConcepts: [],
          requirements: [],
          steps: [
            {
              id: 1,
              description: 'Total the order amount per sales region',
              strategy: 'sql',
              dependsOn: [],
              datasets,
              expectedOutput: 'One row per region',
              chartType: null,
              measureDatasets: [DATASET],
              groupByDatasets: [datasets[datasets.length - 1]],
            },
          ],
        });
      }
      if ('queries' in shape) {
        const prompt = textOf(messages[0]);
        // Over several connections code asks for one statement per part of the step
        const parts = [...prompt.matchAll(/- Step (\d+): Read from connection [^\n]*? what step \d+ needs of ([a-z_, ]+)\./g)];
        if (parts.length === 0) return reply({ queries: [{ stepId: 1, ...querySpec(sql, datasets, relationships, [DATASET]) }] });
        return reply({
          queries: parts.map(([, step, needed]) => ({
            stepId: Number(step),
            ...(needed.includes(DATASET)
              ? querySpec(SPLIT_DATASET_SQL, [DATASET], [], [DATASET])
              : querySpec(SPLIT_TABLE_SQL, ['regions'], [], [])),
          })),
        });
      }
      return reply(null);
    });
  }
}

const fakeEmbeddings = {
  getDimensions: () => 1536,
  getProviderName: () => 'fake',
  generateEmbedding: async (text: string) => vector(text),
  generateEmbeddings: async (texts: string[]) => texts.map(vector),
};
function vector(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
}

const parseSse = (body: string): any[] =>
  body.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice('data: '.length)));

/** Rows as label and number, sorted by label: a warehouse and DuckDB write decimals as text. */
function figures(result: unknown[][] | Array<Record<string, unknown>>): Array<[string, number]> {
  return (result as any[])
    .map((r) => (Array.isArray(r) ? r : Object.values(r)))
    .map((r) => [String(r[0]), Number(r[1])] as [string, number])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/** No query of a dataset: neither its literal nor a part only the query has. */
function expectNoQuery(where: string, value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const found = [MARKER, 'FROM shop.orders o', 'JOIN shop.customers', 'FROM shop.sales.orders o', 'JOIN crm.people.customers'].filter((part) =>
    text.includes(part),
  );
  expect({ where, found }).toEqual({ where, found: [] });
}

describeIf('Datasets from a query, from the query to an answer and a Doctor finding (PostgreSQL + Neo4j, stubbed model)', () => {
  jest.setTimeout(10 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  const llm = new FakeAgentLlm();
  let userId: string;
  let roleId: string;
  let token: string;
  let guardBefore = false;
  let rowCapBefore = 10_000;
  const logged: unknown[] = [];
  /** Statements and connections of pg clients to the warehouses of this spec, by database. */
  const warehouse: Array<{ database: string; what: 'connect' | 'query' }> = [];
  const cleanup: Array<() => Promise<unknown>> = [];

  async function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, ifMatch?: number) {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (ifMatch !== undefined) headers['if-match'] = String(ifMatch);
    return app.inject({ method, url: `/api${url}`, headers, payload: payload === undefined ? undefined : JSON.stringify(payload) });
  }

  async function api(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, ifMatch?: number) {
    const res = await request(method, url, payload, ifMatch);
    let body: any = null;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, text: res.body, data: body && typeof body === 'object' && 'data' in body ? body.data : body };
  }

  /** The call with the status it must have, shown together with the body when it has another. */
  async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, status: number, payload?: unknown, ifMatch?: number) {
    const res = await api(method, url, payload, ifMatch);
    expect({ url, status: res.status, body: res.status === status ? undefined : res.body }).toEqual({ url, status, body: undefined });
    return res.data;
  }

  async function until<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 5 * 60 * 1000): Promise<T> {
    const stop = Date.now() + timeoutMs;
    for (;;) {
      const v = await read();
      if (done(v)) return v;
      if (Date.now() > stop) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(v).slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  async function sql(database: string, ...statements: Array<string | [string, unknown[]]>): Promise<any[]> {
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      let rows: any[] = [];
      for (const statement of statements) {
        const result = typeof statement === 'string' ? await client.query(statement) : await client.query(statement[0], statement[1]);
        rows = result.rows;
      }
      return rows;
    } finally {
      await client.end();
    }
  }

  async function createDatabase(database: string, schema: string, ...statements: Array<string | [string, unknown[]]>) {
    const role = roleOf(database);
    await sql(pg.database, `CREATE DATABASE "${database}"`, `CREATE ROLE "${role}" LOGIN PASSWORD '${PASSWORD}'`);
    await sql(
      database,
      `CREATE SCHEMA ${schema}`,
      ...statements,
      `GRANT USAGE ON SCHEMA ${schema} TO "${role}"`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO "${role}"`,
      'ANALYZE',
    );
  }

  const ordersTable = (table: string): Array<string | [string, unknown[]]> => [
    `CREATE TABLE ${table} (order_id integer PRIMARY KEY, customer_code text NOT NULL, amount numeric(10,2) NOT NULL, status text NOT NULL)`,
    ...ORDERS.map((o): [string, unknown[]] => [`INSERT INTO ${table} VALUES ($1, $2, $3, $4)`, [o.orderNo, o.code, o.cents / 100, o.status]]),
  ];
  const customersTable = (table: string): Array<string | [string, unknown[]]> => [
    `CREATE TABLE ${table} (customer_code text PRIMARY KEY, customer_name text NOT NULL, region_code text NOT NULL)`,
    ...CUSTOMERS.map((c): [string, unknown[]] => [`INSERT INTO ${table} VALUES ($1, $2, $3)`, [c.code, c.name, c.region]]),
  ];
  const regionsTable = (table: string): Array<string | [string, unknown[]]> => [
    `CREATE TABLE ${table} (region_code text PRIMARY KEY, region_name text NOT NULL)`,
    ...REGIONS.map((r): [string, unknown[]] => [`INSERT INTO ${table} VALUES ($1, $2)`, r]),
  ];

  /** Every table of a database with its columns and a digest of its rows. */
  async function snapshot(database: string): Promise<Record<string, unknown>> {
    const tables = await sql(
      database,
      `SELECT table_schema AS s, table_name AS t, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS columns
       FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    const out: Record<string, unknown> = {};
    for (const { s, t, columns } of tables) {
      const [rows] = await sql(database, `SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS digest FROM ${s}."${t}" x`);
      out[`${s}.${t}`] = { columns, ...rows };
    }
    return out;
  }

  async function createConnection(name: string, database: string): Promise<string> {
    const data = await call('POST', '/connections', 201, {
      name,
      dbType: 'postgresql',
      host: pg.host,
      port: pg.port,
      databaseName: database,
      username: roleOf(database),
      password: PASSWORD,
      useSsl: false,
    });
    expect((await api('POST', `/connections/${data.id}/test`)).data).toMatchObject({ success: true });
    cleanup.push(() => api('DELETE', `/connections/${data.id}`));
    return data.id;
  }

  /** The model a person starts from: the `regions` table as its only dataset. */
  async function createModel(name: string, sources: Array<{ key: string; connectionId: string; database: string }>, regions: { source: string; sourceKey?: string }) {
    const field = (column: string) => {
      const out: any = { name: column, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: column }] }, description: column.replace(/_/g, ' ') };
      setKnectaValues(out, { data_type: 'text', is_primary_key: column === 'region_code' });
      return out;
    };
    const dataset: any = { name: 'regions', source: regions.source, description: 'Sales regions', primary_key: ['region_code'], fields: ['region_code', 'region_name'].map(field) };
    if (regions.sourceKey) setSourceKey(dataset, regions.sourceKey);
    const model = { version: '0.1.1', semantic_model: [{ name: 'sales', datasets: [dataset], relationships: [], metrics: [] }] };
    expect(validateOssieDocument(model)).toMatchObject({ valid: true });
    const { id } = await prisma.semanticModel.create({
      data: {
        name,
        connectionId: sources[0].connectionId,
        databaseName: sources[0].database,
        sources: { create: sources.map((s, position) => ({ key: s.key, connectionId: s.connectionId, databaseName: s.database, position })) },
        status: 'ready',
        model: model as object,
        createdByUserId: userId,
      },
    });
    await app.get(SemanticModelElementsService, { strict: false }).ensureRows(id);
    cleanup.push(() => api('DELETE', `/semantic-models/${id}`));
    return id;
  }

  const stored = async (modelId: string) => prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
  const version = async (modelId: string) => (await stored(modelId)).modelVersion;
  const datasetNames = async (modelId: string) => ((await stored(modelId)).model as any).semantic_model[0].datasets.map((d: any) => d.name);
  const element = (modelId: string, kind: 'dataset' | 'relationship' | 'metric', key: string) =>
    prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: modelId, kind, key: { endsWith: key } } });

  /** Adds the relationship and the metric over the query dataset: checked, created, checked again and accepted. */
  async function addRelationshipAndMetric(modelId: string) {
    const base = `/semantic-models/${modelId}/elements`;
    for (const [kind, fragment] of [
      ['relationship', RELATIONSHIP],
      ['metric', METRIC_FRAGMENT],
    ] as const) {
      const candidate = await call('POST', `${base}/check`, 200, { kind, fragment });
      expect({ kind, valid: candidate.valid, problems: candidate.problems, status: candidate.check?.status, check: candidate.check }).toMatchObject({
        kind,
        valid: true,
        problems: [],
        status: 'passed',
      });
      await call('POST', base, 201, { kind, fragment }, await version(modelId));
      const row = await element(modelId, kind, fragment.name);
      await call('POST', `${base}/${row.id}/recheck`, 200, undefined, await version(modelId));
      expect(await element(modelId, kind, fragment.name)).toMatchObject({ checkStatus: 'passed' });
      await call('PATCH', `${base}/${row.id}`, 200, { reviewStatus: 'accepted' }, await version(modelId));
    }
  }

  /** Builds the ontology, with no check-up of its own, and makes it available to the Data Agent. */
  async function buildOntology(name: string, modelId: string): Promise<string> {
    const created = await call('POST', '/ontologies', 201, { name, semanticModelId: modelId });
    const id: string = created.id;
    cleanup.push(async () => {
      const runs = app.get(DoctorRunService, { strict: false });
      for (const run of await prisma.ontologyDoctorRun.findMany({ where: { ontologyId: id, status: { in: ['queued', 'running'] } } })) {
        await runs.waitForIdle(run.id);
      }
      await prisma.dataChat.deleteMany({ where: { ontologyId: id } });
      await api('DELETE', `/ontologies/${id}`);
    });
    await call('PUT', `/ontologies/${id}/doctor/schedule`, 200, { quickEnabled: false, fullEnabled: false, onChangeEnabled: false, emailEnabled: false });
    const built = await until('the ontology build', async () => (await api('GET', `/ontologies/${id}`)).data, (o) => o.status !== 'creating');
    expect(built).toMatchObject({ status: 'ready', errorMessage: null });
    // The audit row is written last, after the business seed
    await until('the business seed', () => prisma.auditEvent.findFirst({ where: { action: 'ontology.created', targetId: id } }), (row) => row !== null);
    await until('the value index', async () => (await api('GET', `/ontologies/${id}/values`)).data, (v) => v.state === 'idle' && !!v.lastRefreshedAt);
    await call('PATCH', `/ontologies/${id}`, 200, { dataAgentEnabled: true });
    return id;
  }

  async function examine(ontologyId: string, tier: 'quick' | 'full') {
    const started = await call('POST', `/ontologies/${ontologyId}/doctor/runs`, 202, { tier });
    const runId: string = started.runId;
    const run = await until(
      `the ${tier} check-up`,
      async () => (await api('GET', `/ontologies/${ontologyId}/doctor/runs/${runId}`)).data,
      (r) => r.status !== 'queued' && r.status !== 'running',
    );
    expect([run.status, run.errorCode]).toEqual(['completed', null]);
    const findings: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId }, orderBy: { fingerprint: 'asc' } });
    const exported = await request('GET', `/ontologies/${ontologyId}/doctor/runs/${runId}/export?format=md`);
    expect(exported.statusCode).toBe(200);
    expectNoQuery(`${tier} check-up`, [run, findings, exported.body]);
    return { run, findings, markdown: exported.body as string, lines: findings.map((f) => `${f.severity} ${f.code} ${f.subject.key}`).sort() };
  }

  async function healthy(ontologyId: string) {
    for (const tier of ['quick', 'full'] as const) {
      const { run, lines } = await examine(ontologyId, tier);
      // Every layer was read, and nothing is left to treat; `info` findings (tables no dataset names) may stay
      expect({ tier, verdict: run.verdict, findings: lines.filter((l) => !l.startsWith('info ')) }).toEqual({ tier, verdict: 'healthy', findings: [] });
      expect(run.layers.map((l: any) => [l.layer, l.status])).toEqual(run.layers.map((l: any) => [l.layer, 'ok']));
      expect(run.layers.map((l: any) => l.layer)).toEqual(expect.arrayContaining(['warehouse', 'semantic_model', 'business_ontology']));
    }
  }

  /** One question in a chat of its own. Nothing streamed, stored, traced or sent to the model may hold a query. */
  async function ask(ontologyId: string) {
    const chat = await call('POST', '/data-agent/chats', 201, { name: 'e2e dataset query', ontologyId });
    const sent = await call('POST', `/data-agent/chats/${chat.id}/messages`, 201, { content: QUESTION });
    llm.prompts.length = 0;
    const res = await request('POST', `/data-agent/chats/${chat.id}/messages/${sent.assistantMessage.id}/stream`);
    expect(res.statusCode).toBe(200);
    const events = parseSse(res.body);
    expect(events.filter((e) => e.type === 'message_error')).toEqual([]);
    const metadata = events.find((e) => e.type === 'message_complete').metadata;
    expectNoQuery('the events', res.body);
    expectNoQuery('the stored chat', (await api('GET', `/data-agent/chats/${chat.id}`)).text);
    expectNoQuery('the prompts', llm.prompts);
    expectNoQuery('the traces', await prisma.llmTrace.findMany({ where: { messageId: sent.assistantMessage.id } }));
    return { events, metadata };
  }

  /** The routes that could store or run a write. None may open a connection to a warehouse of this spec. */
  async function refusesWrites(modelId: string, table: string, sourceKeys?: string[]) {
    const writes = [
      `DELETE FROM ${table}`,
      `UPDATE ${table} SET status = 'x'`,
      `WITH gone AS (DELETE FROM ${table} RETURNING order_id) SELECT order_id FROM gone`,
      `SELECT order_id FROM ${table}; DROP TABLE ${table}`,
    ];
    const datasets = await datasetNames(modelId);
    const at = await version(modelId);
    warehouse.length = 0;
    for (const query of writes) {
      const keys = sourceKeys ? { sourceKeys } : {};
      const tested = await call('POST', `/semantic-models/${modelId}/dataset-queries/test`, 200, { sql: query, ...keys });
      expect({ query, status: tested.status, rows: tested.rows }).toEqual({ query, status: 'blocked', rows: [] });

      const fragment: any = { name: 'refused', source: query, primary_key: ['order_id'], fields: [{ name: 'order_id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'order_id' }] } }] };
      // Marked as a query, as the editor sends it
      setQuerySources(fragment, sourceKeys ?? []);
      const checked = await call('POST', `/semantic-models/${modelId}/elements/check`, 200, { kind: 'dataset', fragment });
      expect({ query, valid: checked.valid }).toEqual({ query, valid: false });

      const created = await api('POST', `/semantic-models/${modelId}/elements/from-query`, { sql: query, name: 'refused', primaryKey: ['order_id'], ...keys }, at);
      expect({ query, status: created.status }).toEqual({ query, status: 422 });
    }
    expect(warehouse).toEqual([]);
    expect(await datasetNames(modelId)).toEqual(datasets);
    expect(await version(modelId)).toBe(at);
  }

  async function setting(patch: unknown) {
    await call('PATCH', '/system-settings', 200, patch);
  }

  beforeAll(async () => {
    if (process.env.E2E_MEMORY_GRAPH === '1') useMemoryGraph(() => prisma);
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    const ours = (client: any) => [ONE_DB, SHOP_DB, CRM_DB].includes(client.database) && client.user === roleOf(client.database);
    for (const what of ['connect', 'query'] as const) {
      const original = (Client.prototype as any)[what];
      jest.spyOn(Client.prototype, what).mockImplementation(function (this: any, ...args: any[]) {
        if (ours(this)) warehouse.push({ database: this.database, what });
        return original.apply(this, args);
      } as any);
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmbeddingService)
      .useValue({
        getProvider: () => fakeEmbeddings,
        getEnabledProviders: () => [{ name: 'fake', enabled: true, dimensions: 1536, isDefault: true }],
        getDefaultProvider: () => 'fake',
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init(); // fails here when Neo4j is not reachable
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);

    const service = app.get(LlmService);
    jest.spyOn(service, 'getEnabledProviders').mockResolvedValue([{ id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true } as any]);
    jest.spyOn(service, 'getChatModel').mockResolvedValue(llm);
    jest.spyOn(service, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(service, 'resolveModelName').mockResolvedValue('fake-model');
    const phases = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart'];
    jest.spyOn(service, 'getPhaseModels').mockImplementation(
      async () =>
        ({
          models: Object.fromEntries(phases.map((p) => [p, llm])),
          info: Object.fromEntries(phases.map((p) => [p, { model: 'fake-model', reasoningEffort: null, temperature: 0 }])),
        }) as any,
    );

    const permissions = [];
    for (const name of PERMISSIONS) permissions.push(await prisma.permission.upsert({ where: { name }, update: {}, create: { name } }));
    const role = await prisma.role.create({
      data: { name: `e2e-dataset-query-${randomUUID()}`, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
    roleId = role.id;
    // As in the product: only an administrator does this, and is owner of everything
    const administrator = await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `dataset-query-e2e-${randomUUID()}@example.com`, isActive: true, userRoles: { create: [{ roleId }, { roleId: administrator.id }] } },
    });
    userId = user.id;
    token = app.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: [role.name] });

    const settings = await call('GET', '/system-settings', 200);
    guardBefore = settings.dataAgent?.guards?.sourceChanges?.enabled ?? false;
    rowCapBefore = settings.dataAgent?.research?.intermediateRowCap ?? rowCapBefore;
  });

  afterAll(async () => {
    try {
      if (app && userId) {
        await setting({ dataAgent: { guards: { sourceChanges: { enabled: guardBefore } }, research: { intermediateRowCap: rowCapBefore } } });
        // Newest first: ontology, semantic model, connections
        for (const undo of cleanup.reverse()) await undo();
        await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.role.deleteMany({ where: { id: roleId } });
      }
    } finally {
      await app?.close();
      for (const database of [ONE_DB, SHOP_DB, CRM_DB]) {
        await sql(pg.database, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`, `DROP ROLE IF EXISTS "${roleOf(database)}"`);
      }
      jest.restoreAllMocks();
    }
  });

  // The story tries more queries in a minute than one person may (20); the limit itself is not what this spec is about
  beforeEach(async () => { await app.get(DatasetQueryTestService, { strict: false }).limiter.reset(); });

  describe('Scenario 1: a dataset from a query over two tables of one connection', () => {
    let modelId: string;
    let ontologyId: string;
    let before: Record<string, unknown>;
    let afterDrop: Record<string, unknown>;

    beforeAll(async () => {
      await createDatabase(ONE_DB, 'shop', ...ordersTable('shop.orders'), ...customersTable('shop.customers'), ...regionsTable('shop.regions'));
      before = await snapshot(ONE_DB);
      const connectionId = await createConnection(`Shop ${SUFFIX}`, ONE_DB);
      modelId = await createModel(`Orders ${SUFFIX}`, [{ key: 'main', connectionId, database: ONE_DB }], { source: `${ONE_DB}.shop.regions` });
    });

    it('1. refuses a query that writes, on test, check and create, without opening a connection', async () => {
      await refusesWrites(modelId, 'shop.orders');
    });

    it('2. tests the query, creates the dataset and checks it', async () => {
      warehouse.length = 0;
      const tested = await call('POST', `/semantic-models/${modelId}/dataset-queries/test`, 200, { sql: ONE_QUERY });
      expect(tested).toMatchObject({ status: 'passed', rowCount: PAID.length, readOnlySession: 'in_place' });
      expect(tested.columns.map((c: any) => c.name)).toEqual(RESULT_COLUMNS);
      // The same watch that saw nothing for a write sees a query that runs
      expect(warehouse.filter((w) => w.what === 'query').length).toBeGreaterThan(0);

      const created = await call(
        'POST',
        `/semantic-models/${modelId}/elements/from-query`,
        201,
        { sql: ONE_QUERY, name: DATASET, primaryKey: ['order_id'] },
        await version(modelId),
      );
      expect(created.check).toMatchObject({ status: 'passed' });

      const model = (await stored(modelId)).model as any;
      expect(validateOssieDocument(model)).toMatchObject({ valid: true });
      const dataset = model.semantic_model[0].datasets.find((d: any) => d.name === DATASET);
      expect(dataset.source).toBe(ONE_QUERY);
      expect(parseDatasetSource(dataset, [{ key: 'main', databaseName: ONE_DB, dbType: 'postgresql' }] as any)).toMatchObject({ kind: 'query' });
      expect(dataset.fields.map((f: any) => f.name)).toEqual(RESULT_COLUMNS);

      const checked = await call('POST', `/semantic-models/${modelId}/elements/check`, 200, {
        kind: 'dataset',
        fragment: dataset,
        elementId: (await element(modelId, 'dataset', DATASET)).id,
      });
      expect({ valid: checked.valid, status: checked.check?.status }).toEqual({ valid: true, status: 'passed' });
    });

    it('3. adds a relationship to another dataset and a metric over it, proven and dry-run on the warehouse', async () => {
      await addRelationshipAndMetric(modelId);
    });

    it('4. builds an ontology whose graph says the dataset is a query, and never which', async () => {
      ontologyId = await buildOntology(`Orders ${SUFFIX}`, modelId);
      const graph = await api('GET', `/ontologies/${ontologyId}/graph`);
      const node = graph.data.nodes.find((n: any) => n.label === 'Dataset' && n.name === DATASET);
      expect(node.properties).toMatchObject({ sourceKind: 'query', source: '' });
      expect([...node.properties.sourceTables].sort()).toEqual([`${ONE_DB}.shop.customers`, `${ONE_DB}.shop.orders`]);
      expectNoQuery('the graph', graph.text);
    });

    it('5. answers a question whose SQL names the dataset, with the right rows and no query anywhere', async () => {
      llm.script = { sql: ONE_SQL, datasets: [DATASET, 'regions'], relationships: [RELATIONSHIP.name] };
      const { metadata } = await ask(ontologyId);

      expect(metadata.cannotAnswer).toBeUndefined();
      expect(metadata.executedQueries.map((q: any) => q.error).filter(Boolean)).toEqual([]);
      const answer = metadata.executedQueries.find((q: any) => q.queryDatasets?.includes(DATASET));
      expect(answer).toMatchObject({ sql: ONE_SQL, queryDatasets: [DATASET], runnableOnSource: false, rowCount: expectedByRegion().length });
      expect(figures(metadata.stepResults[0].sqlResult.rows)).toEqual(expectedByRegion());
    });

    it('6. a quick check-up and a full examination are healthy, and nothing on the warehouse changed', async () => {
      await healthy(ontologyId);
      expect(await snapshot(ONE_DB)).toEqual(before);
    });

    it('7. a column the query reads is dropped: both check-ups find it, on the dataset', async () => {
      await sql(ONE_DB, 'ALTER TABLE shop.orders DROP COLUMN amount');
      afterDrop = await snapshot(ONE_DB);

      for (const tier of ['quick', 'full'] as const) {
        const { run, findings, lines, markdown } = await examine(ontologyId, tier);
        expect({ tier, verdict: run.verdict, lines }).toMatchObject({ verdict: 'needs_treatment' });
        const broken = findings.filter((f) => f.severity === 'breaking' && f.subject.dataset === DATASET);
        expect({ tier, found: broken.map((f) => f.code), lines }).toMatchObject({ found: ['query_dry_run_failed'] });
        expect(broken[0].affects.relationships.map((r: any) => r.key)).toEqual([RELATIONSHIP.name]);
        expect(broken[0].affects.metrics.map((r: any) => r.key)).toEqual([METRIC]);
        expect(markdown).toContain(DATASET);
      }
    });

    it('8. with the source changes guard on, the question is refused with source_changed and nothing is run', async () => {
      await setting({ dataAgent: { guards: { sourceChanges: { enabled: true } } } });
      llm.script = { sql: ONE_SQL, datasets: [DATASET, 'regions'], relationships: [RELATIONSHIP.name] };
      warehouse.length = 0;

      const { metadata } = await ask(ontologyId);

      expect(metadata.cannotAnswer).toMatchObject({ reason: 'source_changed' });
      expect(metadata.cannotAnswer.changedElements).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'dataset', name: DATASET, findingCode: 'query_dry_run_failed' })]),
      );
      expect(metadata.cannotAnswer.detail).toContain(DATASET);
      expect(metadata.guards.sourceChanges).toMatchObject({ checked: true });
      expect(metadata.executedQueries ?? []).toEqual([]);
      expect(warehouse.filter((w) => w.what === 'query')).toEqual([]);
    });

    it('9. a write is still refused, and only the column dropped by hand differs on the warehouse', async () => {
      await refusesWrites(modelId, 'shop.orders');
      expect(await snapshot(ONE_DB)).toEqual(afterDrop);
      expect({ ...afterDrop, 'shop.orders': before['shop.orders'] }).toEqual(before);
      expectNoQuery('the audit', await prisma.auditEvent.findMany({ where: { actorUserId: userId } }));
      expectNoQuery('the log', logged);
    });
  });

  describe('Scenario 2: a dataset from a query over two connections', () => {
    let modelId: string;
    let ontologyId: string;
    let before: Record<string, unknown>[];
    const snapshots = async () => [await snapshot(SHOP_DB), await snapshot(CRM_DB)];
    const SOURCES = ['shop', 'crm'];

    beforeAll(async () => {
      await setting({ dataAgent: { guards: { sourceChanges: { enabled: false } } } });
      await createDatabase(SHOP_DB, 'sales', ...ordersTable('sales.orders'));
      await createDatabase(CRM_DB, 'people', ...customersTable('people.customers'), ...regionsTable('people.regions'));
      before = await snapshots();
      const shop = await createConnection(`Sales orders ${SUFFIX}`, SHOP_DB);
      const crm = await createConnection(`Customer records ${SUFFIX}`, CRM_DB);
      modelId = await createModel(
        `Orders across two ${SUFFIX}`,
        [
          { key: 'shop', connectionId: shop, database: SHOP_DB },
          { key: 'crm', connectionId: crm, database: CRM_DB },
        ],
        { source: `${CRM_DB}.people.regions`, sourceKey: 'crm' },
      );
    });

    it('1. refuses a query that writes without opening either connection', async () => {
      await refusesWrites(modelId, 'shop.sales.orders', SOURCES);
    });

    it('2. tests the query in DuckDB, creates the dataset and checks it', async () => {
      const tested = await call('POST', `/semantic-models/${modelId}/dataset-queries/test`, 200, { sql: CROSS_QUERY, sourceKeys: SOURCES });
      expect(tested).toMatchObject({ status: 'passed', rowCount: PAID.length, readOnlySession: 'in_place' });
      expect(tested.inputs.map((i: any) => [i.sourceKey, i.table, i.rows])).toEqual([
        ['shop', 'sales.orders', ORDERS.length],
        ['crm', 'people.customers', CUSTOMERS.length],
      ]);

      const created = await call(
        'POST',
        `/semantic-models/${modelId}/elements/from-query`,
        201,
        { sql: CROSS_QUERY, name: DATASET, sourceKeys: SOURCES, primaryKey: ['order_id'] },
        await version(modelId),
      );
      expect(created.check).toMatchObject({ status: 'passed' });
      const model = (await stored(modelId)).model as any;
      expect(validateOssieDocument(model)).toMatchObject({ valid: true });
      const dataset = model.semantic_model[0].datasets.find((d: any) => d.name === DATASET);
      expect(dataset.source).toBe(CROSS_QUERY);
      expect(dataset.fields.map((f: any) => f.name)).toEqual(RESULT_COLUMNS);
      const checked = await call('POST', `/semantic-models/${modelId}/elements/check`, 200, {
        kind: 'dataset',
        fragment: dataset,
        elementId: (await element(modelId, 'dataset', DATASET)).id,
      });
      expect({ valid: checked.valid, status: checked.check?.status }).toEqual({ valid: true, status: 'passed' });
    });

    it('3. adds a relationship to a dataset of one connection and a metric over the query dataset', async () => {
      await addRelationshipAndMetric(modelId);
    });

    it('4. builds the ontology', async () => {
      ontologyId = await buildOntology(`Orders across two ${SUFFIX}`, modelId);
      const graph = await api('GET', `/ontologies/${ontologyId}/graph`);
      const node = graph.data.nodes.find((n: any) => n.label === 'Dataset' && n.name === DATASET);
      expect(node.properties).toMatchObject({ sourceKind: 'query', source: '' });
      expectNoQuery('the graph', graph.text);
    });

    it('5. answers a question whose SQL names the dataset, run in DuckDB over both connections', async () => {
      llm.script = { sql: CROSS_SQL, datasets: [DATASET], relationships: [] };
      warehouse.length = 0;
      const { metadata } = await ask(ontologyId);

      expect(metadata.cannotAnswer).toBeUndefined();
      expect(metadata.executedQueries.map((q: any) => q.error).filter(Boolean)).toEqual([]);
      const answer = metadata.executedQueries.find((q: any) => q.queryDatasets?.includes(DATASET));
      expect(answer).toMatchObject({ sql: CROSS_SQL, dialect: 'duckdb', runnableOnSource: false });
      expect(new Set(warehouse.filter((w) => w.what === 'query').map((w) => w.database))).toEqual(new Set([SHOP_DB, CRM_DB]));
      const code = new Map(REGIONS.map(([c, name]) => [name, c]));
      expect(figures(metadata.stepResults[0].sqlResult.rows)).toEqual(
        expectedByRegion()
          .map(([name, total]) => [code.get(name)!, total] as [string, number])
          .sort((a, b) => a[0].localeCompare(b[0])),
      );
    });

    it('6. answers a question that also needs the related table of one connection, joined on the declared relationship', async () => {
      llm.script = { sql: CROSS_SQL, datasets: [DATASET, 'regions'], relationships: [RELATIONSHIP.name] };
      const { metadata } = await ask(ontologyId);

      expect(metadata.cannotAnswer).toBeUndefined();
      expect(metadata.executedQueries.map((q: any) => q.error).filter(Boolean)).toEqual([]);
      expect(metadata.crossSource).toBe(true);
      const combined = metadata.stepResults.find((r: any) => r.combine);
      expect(combined.combine.links.map((l: any) => l.relationship)).toEqual([RELATIONSHIP.name]);
      expect(figures(combined.sqlResult.rows)).toEqual(expectedByRegion());
    });

    it('7. a quick check-up and a full examination are healthy', async () => {
      await healthy(ontologyId);
    });

    it('8. a table over the row cap: the test is inconclusive and the answer is refused, never partial', async () => {
      // `orders` has more rows than this, `customers` fewer
      await setting({ dataAgent: { research: { intermediateRowCap: 100 } } });
      try {
        const tested = await call('POST', `/semantic-models/${modelId}/dataset-queries/test`, 200, { sql: CROSS_QUERY, sourceKeys: SOURCES });
        expect(tested).toMatchObject({ status: 'inconclusive', inputRowCap: 100, rows: [], rowCount: null });
        expect(tested.problems).toEqual([expect.objectContaining({ code: 'input_too_large', table: 'shop.sales.orders' })]);

        llm.script = { sql: CROSS_SQL, datasets: [DATASET], relationships: [] };
        const { metadata } = await ask(ontologyId);
        expect(metadata.cannotAnswer).toMatchObject({ reason: 'input_truncated', missingDatasets: [DATASET] });
        expect(metadata.cannotAnswer.detail).toContain('sales.orders');
        expect(metadata.executedQueries ?? []).toEqual([]);
        expect((metadata.stepResults ?? []).filter((s: any) => s.sqlResult)).toEqual([]);
      } finally {
        await setting({ dataAgent: { research: { intermediateRowCap: rowCapBefore } } });
      }
      expect(await snapshots()).toEqual(before);
    });

    it('9. a table of the second connection is removed: the finding names it with its connection', async () => {
      await sql(CRM_DB, 'DROP TABLE people.customers');
      const dropped = await snapshots();

      for (const tier of ['quick', 'full'] as const) {
        const { run, findings, lines, markdown } = await examine(ontologyId, tier);
        expect({ tier, verdict: run.verdict, lines }).toMatchObject({ verdict: 'needs_treatment' });
        const removed = findings.find((f) => f.code === 'query_table_removed' && f.subject.dataset === DATASET);
        expect({ tier, lines, found: !!removed }).toMatchObject({ found: true });
        expect(removed).toMatchObject({
          severity: 'breaking',
          evidence: { tables: ['people.customers'], tableSources: ['crm'], sourceKey: 'crm', sourceKeys: SOURCES },
        });
        // A finding names a connection of the model by its source key
        expect(markdown).toContain('people.customers (connection crm)');
      }

      await setting({ dataAgent: { guards: { sourceChanges: { enabled: true } } } });
      llm.script = { sql: CROSS_SQL, datasets: [DATASET], relationships: [] };
      warehouse.length = 0;
      const { metadata } = await ask(ontologyId);
      expect(metadata.cannotAnswer).toMatchObject({ reason: 'source_changed' });
      expect(metadata.cannotAnswer.changedElements).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'dataset', name: DATASET })]));
      expect(metadata.executedQueries ?? []).toEqual([]);
      expect(warehouse.filter((w) => w.what === 'query')).toEqual([]);

      await refusesWrites(modelId, 'shop.sales.orders', SOURCES);
      expect(await snapshots()).toEqual(dropped);
      expect(dropped[0]).toEqual(before[0]);
      const { 'people.customers': _gone, ...kept } = before[1];
      expect(dropped[1]).toEqual(kept);
      expectNoQuery('the audit', await prisma.auditEvent.findMany({ where: { actorUserId: userId } }));
      expectNoQuery('the log', logged);
    });
  });
});

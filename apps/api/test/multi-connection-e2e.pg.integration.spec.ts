/**
 * #650 (epic #635): one semantic model across two connections, end to end,
 * through the HTTP API, on a real PostgreSQL and Neo4j.
 *
 * Path: two databases made here, two connections, the wizard's run (tables of
 * both and a context of two parts) and its stream, the Ossie exports, an
 * ontology, a full Ontology Doctor examination, and one question that needs
 * both databases, in Standard mode and in Deep research.
 *
 * STUBBED, and only this:
 * - the chat model of semantic model generation (`FakeGenerationLlm`): it
 *   describes each table from a list here, names the relationship inside one
 *   database, says nothing about the one between the databases (code finds
 *   it), and proposes one metric;
 * - the chat model of the Data Agent (`FakeAgentLlm`): the plan, the SQL of
 *   each connection, the combine statement and the report text are written here;
 * - embeddings (a fake provider), so vector search ranks arbitrarily.
 * No provider key is used and no accuracy of any model is measured.
 *
 * REAL: the application and its HTTP routes, both databases and their
 * read-only logins, discovery and profiling, the relationship proofs (SQL in
 * the database, and DuckDB across the two), the metric dry run, the Ossie
 * validation and export, the ontology build, the Neo4j graph, the Doctor, the
 * join resolution and checks of the agent, every SQL statement it runs and the
 * DuckDB combine.
 *
 * The Sales connection is saved on the CRM database, and the run picks its
 * table in the Sales database (#892): from the profile to the answers, every
 * step has to read the database of the table, not the one saved on the
 * connection. The Sales login may read nothing in the CRM database.
 *
 * A cross-source question that no declared relationship connects is refused in
 * both modes: that is `two-sources-benchmarks-e2e.pg.integration.spec.ts`
 * ("what no declared relationship connects is refused"), in the same CI job.
 *
 * Opt-in: runs only when BENCHMARK_E2E_IT=1; the CI job "Benchmarks End to End
 * (fake model)" names it. A Neo4j that is not there fails it: the application
 * does not start. For a local run without Neo4j only, E2E_MEMORY_GRAPH=1 holds
 * the graph in memory (`helpers/memory-graph.ts`; refused when CI is set).
 *
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_650 \
 *   NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js multi-connection-e2e.pg -w 1
 *
 * POSTGRES_DB is a migrated, throwaway Knecta database; its user can create
 * databases and roles.
 */
import { createHash, randomBytes, randomUUID } from 'crypto';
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
import { validateOssieDocument } from '../src/semantic-models/agent/osi/ossie-schema-validator';
import { validateOssie03Document } from '../src/semantic-models/agent/osi/ossie-03/schema-validator';
import { readKnectaExtension } from '../src/semantic-models/agent/osi/knecta-extensions';
import { statedSourceKey } from '../src/semantic-models/sources/dataset-source';
import {
  CONTEXT_HEADING,
  DOCUMENTS_HEADING,
  DOCUMENTS_NOTE,
  TARGETED_HEADING,
  documentText,
} from '../src/semantic-models/context/context-block';
import { useMemoryGraph } from './helpers/memory-graph';

const describeIf = process.env.BENCHMARK_E2E_IT === '1' ? describe : describe.skip;

const SUFFIX = `${process.pid}_${randomBytes(3).toString('hex')}`;
const CRM_DB = `knecta_e2e650_crm_${SUFFIX}`;
const SALES_DB = `knecta_e2e650_sales_${SUFFIX}`;
const CRM_ROLE = `${CRM_DB}_ro`;
const SALES_ROLE = `${SALES_DB}_ro`;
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
  'semantic_models:generate',
  'ontologies:read',
  'ontologies:write',
  'ontologies:delete',
  'data_agent:read',
  'data_agent:write',
];

// ---------------------------------------------------------------------------
// The fixture: customers and regions in one database, orders in the other. The
// expected answer is computed from these arrays, apart from any SQL.
// ---------------------------------------------------------------------------

const REGIONS: Array<[string, string]> = [
  ['RG-N', 'North'],
  ['RG-S', 'South'],
  ['RG-E', 'East'],
  ['RG-W', 'West'],
];
const CUSTOMERS = Array.from({ length: 60 }, (_, i) => ({
  code: `C-${(i + 1) * 13}`,
  name: `Customer ${i + 1}`,
  region: REGIONS[(i * 7) % REGIONS.length][0],
}));
/** 240 orders of the first 45 customers; amounts in cents. */
const ORDERS = Array.from({ length: 240 }, (_, i) => ({
  orderNo: (i + 1) * 101,
  code: CUSTOMERS[(i * 11) % 45].code,
  cents: 1000 + ((i * 3779) % 9000),
}));

function expectedByRegion(): Array<[string, number]> {
  const regionName = new Map(REGIONS);
  const regionOfCustomer = new Map(CUSTOMERS.map((c) => [c.code, regionName.get(c.region)!]));
  const cents = new Map<string, number>();
  for (const order of ORDERS) {
    const region = regionOfCustomer.get(order.code)!;
    cents.set(region, (cents.get(region) ?? 0) + order.cents);
  }
  return [...cents].map(([k, v]) => [k, v / 100] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
}

const COLUMNS: Record<string, string[]> = {
  regions: ['region_code', 'region_name'],
  customers: ['client_code', 'customer_name', 'region_code'],
  orders: ['order_no', 'client_code', 'order_amount'],
};
const ABOUT: Record<string, string> = {
  regions: 'Sales regions',
  customers: 'Customers, each in one sales region',
  orders: 'Sales orders with their order amount',
};

const QUESTION = 'What is the total order amount of the customers of each sales region?';

// The generation context, in two parts, the second long. Every AI step must get all of it.
const NOTE = 'This model is about sales: customers and their regions are kept by the CRM, orders by the sales system. Context marker alpha.';
const GLOSSARY = `${Array.from({ length: 400 }, (_, i) => `Term ${i}: a line of the glossary that no step may cut off.`).join('\n')}\nContext marker omega.`;
/** A small context goes whole into every call: the notes under their heading, then the file among the documents. */
const CONTEXT = [
  `${CONTEXT_HEADING}\n${NOTE}`,
  `${DOCUMENTS_HEADING}\n${DOCUMENTS_NOTE}\n\n${documentText('glossary.md', GLOSSARY)}`,
  '## Task\n',
].join('\n\n');

const METRIC = {
  name: 'total_order_amount',
  expression: 'SUM(orders.order_amount)',
  datasets: ['orders'],
  description: 'Total order amount',
  question: 'What is the total order amount?',
  synonyms: ['revenue'],
};

const textOf = (m: BaseMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
const USAGE = { input_tokens: 500, output_tokens: 100, total_tokens: 600 };

/** The stubbed model of semantic model generation. Keeps every prompt it was sent. */
class FakeGenerationLlm {
  readonly prompts: Array<{ name: string; prompt: string }> = [];

  async invoke() {
    return { content: 'OK', usage_metadata: USAGE };
  }

  withStructuredOutput(_schema: unknown, options?: { name?: string }) {
    const name = options?.name ?? 'other';
    return {
      invoke: async (messages: Array<{ content: unknown }>) => {
        // Every message of the call: some steps send their text after a system message
        const prompt = messages.map((m) => String(m.content ?? '')).join('\n');
        this.prompts.push({ name, prompt });
        return { parsed: this.answer(name, prompt), raw: { content: '', usage_metadata: USAGE } };
      },
    };
  }

  private answer(name: string, prompt: string): unknown {
    if (name === 'describe_dataset') {
      const table = /Table: (?:\w+\.)?(\w+)/.exec(prompt)![1];
      return {
        dataset: { name: table, label: table, description: ABOUT[table], synonyms: [], instructions: null },
        fields: COLUMNS[table].map((c) => ({ name: c, label: c, description: c.replace(/_/g, ' '), is_time: false, synonyms: [] })),
      };
    }
    if (name === 'cross_source_relationships') return { context_links: [], context_exclusions: [], proposed_relationships: [] };
    if (name === 'suggest_domains') return { domains: [], unassigned: Object.keys(COLUMNS) };
    if (name === 'propose_metrics') return { metrics: [METRIC] };
    if (name === 'verify_model') return { findings: [] };
    if (name === 'repair_model') return { edits: [] };
    return {
      relationships: [
        { name: 'customers_to_regions', from: 'customers', to: 'regions', from_columns: ['region_code'], to_columns: ['region_code'], ai_context: {} },
      ],
      model_metrics: [],
      model_ai_context: { instructions: 'Sales', synonyms: [] },
    };
  }
}

/** The read of each connection for `QUESTION`, keyed by whether its step reads the orders. */
const ORDERS_SQL = 'SELECT o.client_code AS link_1_k1, SUM(o.order_amount) AS order_amount FROM sales.orders o GROUP BY o.client_code';
const CRM_SQL =
  'SELECT c.client_code AS link_1_k1, r.region_name FROM crm.customers c JOIN crm.regions r ON r.region_code = c.region_code';

function querySpec(sql: string, datasets: string[], relationshipsUsed: string[], measureDatasets: string[]) {
  return {
    sql,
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

/** The stubbed model of the Data Agent, both modes. It never chooses a connection. */
class FakeAgentLlm extends BaseChatModel {
  calls = 0;
  /** Business concept names for the Deep research brief. */
  concepts: string[] = [];
  crmRelationship = '';

  constructor() {
    super({});
  }

  _llmType(): string {
    return 'fake-multi-connection';
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls += 1;
    const system = messages.find((m) => m._getType() === 'system');
    const systemText = system ? textOf(system) : '';
    let text = 'Done.';
    if (systemText.startsWith('You combine the results')) {
      // The product names the tables; the one with `region_name` is the CRM one
      const tables = [...systemText.matchAll(/### (step_\d+) [^\n]*\n[^\n]*\nColumns: ([^\n]*)/g)];
      const crm = tables.find((t) => /\bregion_name\b/.test(t[2]))?.[1];
      const orders = tables.find((t) => t[1] !== crm)?.[1];
      text =
        crm && orders
          ? `\`\`\`sql\nSELECT c.region_name, SUM(o.order_amount) AS order_amount FROM ${orders} o JOIN ${crm} c ON o.link_1 = c.link_1 GROUP BY c.region_name\n\`\`\``
          : 'CANNOT_COMBINE: no script';
    } else if (systemText.includes('You write the final report of a research run')) {
      const answered = [...systemText.matchAll(/### \[(f\d+)\][^\n]*\nPurpose:[^\n]*\nStatus: ([^\n]*)/g)]
        .filter((m) => !m[2].startsWith('not answerable'))
        .map((m) => m[1]);
      text = [
        answered.length ? 'Each finding below comes from checked queries.' : 'The research found nothing it could answer.',
        '## What we found',
        answered.map((id) => `[${id}] This finding returned {{${id}.row_count}} row(s).`).join('\n\n') || 'No result.',
        '## What we could not answer',
        'What is listed as not answered was not researched.',
        '## Assumptions',
        '- None beyond the ones listed with each finding.',
      ].join('\n\n');
    }
    const message = new AIMessage({ content: text, usage_metadata: USAGE });
    return { generations: [{ text, message }], llmOutput: {} };
  }

  bindTools(_tools: unknown): any {
    return RunnableLambda.from(async () => {
      this.calls += 1;
      return new AIMessage({ content: 'Concepts known.', tool_calls: [], usage_metadata: USAGE });
    });
  }

  withStructuredOutput(schema: any): any {
    const shape = schema?.shape ?? {};
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.calls += 1;
      const raw = new AIMessage({ content: '', usage_metadata: USAGE });
      const reply = (parsed: unknown) => ({ raw, parsed });

      if ('subQuestions' in shape) {
        return reply({
          interpretation: 'Total the order amount per sales region',
          concepts: this.concepts.map((name) => ({ name, role: 'entity' })),
          population: null,
          timeScope: null,
          subQuestions: [{ id: 'sq1', text: QUESTION, purpose: 'Answer the question', dependsOn: [], concepts: this.concepts }],
          noData: [],
          assumptions: [],
          alternatives: [],
        });
      }
      if ('decision' in shape) return reply({ decision: 'continue', reason: 'The plan answers the question', add: [], drop: [] });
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
              datasets: ['orders', 'customers', 'regions'],
              expectedOutput: 'One row per region',
              chartType: null,
              measureDatasets: ['orders'],
              groupByDatasets: ['regions'],
            },
          ],
        });
      }
      if ('queries' in shape) {
        const prompt = textOf(messages[0]);
        const queries = [...prompt.matchAll(/- Step (\d+): Read from connection [^\n]*? what step \d+ needs of ([a-z_, ]+)\./g)].map(
          ([, step, datasets]) => {
            const spec = datasets.includes('orders')
              ? querySpec(ORDERS_SQL, ['orders'], [], ['orders'])
              : querySpec(CRM_SQL, ['customers', 'regions'], [this.crmRelationship], []);
            return { stepId: Number(step), ...spec, fullSql: spec.sql };
          },
        );
        return reply({ queries });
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
const figures = (rows: unknown[][]) =>
  rows.map((r) => [String(r[0]), Number(r[1])] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));

describeIf('One semantic model across two connections, end to end (PostgreSQL + Neo4j, stubbed models)', () => {
  jest.setTimeout(10 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  const generationLlm = new FakeGenerationLlm();
  const agentLlm = new FakeAgentLlm();
  let userId: string;
  let roleId: string;
  let token: string;

  let crmConnectionId: string;
  let salesConnectionId: string;
  let runId: string;
  let modelId: string;
  let ontologyId: string;
  /** Source key by connection id, as the model stores it. */
  let keys: Record<string, string>;
  /** The names the relationships got. */
  let within: string;
  let across: string;
  const chatIds: string[] = [];

  async function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url: `/api${url}`,
      headers: payload === undefined ? { authorization: `Bearer ${token}` } : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
  }

  async function api(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    const res = await request(method, url, payload);
    let body: any = null;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, data: body && typeof body === 'object' && 'data' in body ? body.data : body };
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

  async function sql(database: string, ...statements: Array<string | [string, unknown[]]>): Promise<void> {
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      for (const statement of statements) {
        if (typeof statement === 'string') await client.query(statement);
        else await client.query(statement[0], statement[1]);
      }
    } finally {
      await client.end();
    }
  }

  async function createWarehouses() {
    await sql(pg.database, `CREATE DATABASE "${CRM_DB}"`, `CREATE DATABASE "${SALES_DB}"`);
    for (const role of [CRM_ROLE, SALES_ROLE]) await sql(pg.database, `CREATE ROLE "${role}" LOGIN PASSWORD '${PASSWORD}'`);
    await sql(
      CRM_DB,
      'CREATE SCHEMA crm',
      'CREATE TABLE crm.regions (region_code text PRIMARY KEY, region_name text NOT NULL)',
      'CREATE TABLE crm.customers (client_code text PRIMARY KEY, customer_name text NOT NULL, region_code text NOT NULL REFERENCES crm.regions)',
      ...REGIONS.map((r): [string, unknown[]] => ['INSERT INTO crm.regions VALUES ($1, $2)', r]),
      ...CUSTOMERS.map((c): [string, unknown[]] => ['INSERT INTO crm.customers VALUES ($1, $2, $3)', [c.code, c.name, c.region]]),
      `GRANT USAGE ON SCHEMA crm TO "${CRM_ROLE}"`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA crm TO "${CRM_ROLE}"`,
      'ANALYZE',
    );
    await sql(
      SALES_DB,
      'CREATE SCHEMA sales',
      'CREATE TABLE sales.orders (order_no integer PRIMARY KEY, client_code text NOT NULL, order_amount numeric(10,2) NOT NULL)',
      ...ORDERS.map((o): [string, unknown[]] => ['INSERT INTO sales.orders VALUES ($1, $2, $3)', [o.orderNo, o.code, o.cents / 100]]),
      `GRANT USAGE ON SCHEMA sales TO "${SALES_ROLE}"`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA sales TO "${SALES_ROLE}"`,
      'ANALYZE',
    );
  }

  async function dropWarehouses() {
    await sql(
      pg.database,
      `DROP DATABASE IF EXISTS "${CRM_DB}" WITH (FORCE)`,
      `DROP DATABASE IF EXISTS "${SALES_DB}" WITH (FORCE)`,
      `DROP ROLE IF EXISTS "${CRM_ROLE}"`,
      `DROP ROLE IF EXISTS "${SALES_ROLE}"`,
    );
  }

  beforeAll(async () => {
    if (process.env.E2E_MEMORY_GRAPH === '1') useMemoryGraph(() => prisma);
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

    const llm = app.get(LlmService);
    jest.spyOn(llm, 'getEnabledProviders').mockResolvedValue([{ id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true } as any]);
    jest.spyOn(llm, 'getChatModel').mockResolvedValue(agentLlm);
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('fake-model');
    const info = (keysOf: string[]) => Object.fromEntries(keysOf.map((k) => [k, { model: 'fake-model', reasoningEffort: null, temperature: 0 }]));
    jest.spyOn(llm, 'getSemanticModelPhaseModels').mockImplementation(async () => {
      const phases = ['describe', 'relationships', 'metrics', 'verifier', 'repair', 'domains'];
      return { models: Object.fromEntries(phases.map((p) => [p, generationLlm])), info: info(phases) } as any;
    });
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => {
      const phases = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'research_scope', 'research_reflect'];
      return { models: Object.fromEntries(phases.map((p) => [p, agentLlm])), info: info(phases) } as any;
    });
    jest.spyOn(llm, 'getToolCallingModel').mockImplementation(async () => ({ model: agentLlm as any, withoutReasoning: null }));

    const permissions = [];
    for (const name of PERMISSIONS) permissions.push(await prisma.permission.upsert({ where: { name }, update: {}, create: { name } }));
    const role = await prisma.role.create({
      data: { name: `e2e-multi-connection-${randomUUID()}`, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
    roleId = role.id;
    // Only an administrator may create a connection (#1378)
    const admin = await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: `multi-connection-e2e-${randomUUID()}@example.com`, isActive: true, userRoles: { create: [{ roleId }, { roleId: admin.id }] } },
    });
    userId = user.id;
    token = app.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: [role.name, admin.name] });

    await createWarehouses();
  });

  afterAll(async () => {
    try {
      if (app && userId) {
        const runs = app.get(DoctorRunService);
        for (const { id } of await prisma.ontologyDoctorRun.findMany({ where: { ontologyId, status: { in: ['queued', 'running'] } } })) {
          await runs.waitForIdle(id);
        }
        await prisma.dataChat.deleteMany({ where: { id: { in: chatIds } } });
        if (ontologyId) await api('DELETE', `/ontologies/${ontologyId}`);
        if (modelId) await api('DELETE', `/semantic-models/${modelId}`);
        for (const id of [crmConnectionId, salesConnectionId]) if (id) await api('DELETE', `/connections/${id}`);
        await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.role.deleteMany({ where: { id: roleId } });
      }
    } finally {
      await app?.close();
      await dropWarehouses();
    }
  });

  it('1. registers each database as a connection', async () => {
    const create = async (name: string, databaseName: string, username: string) => {
      const res = await api('POST', '/connections', {
        name,
        dbType: 'postgresql',
        host: pg.host,
        port: pg.port,
        databaseName,
        username,
        password: PASSWORD,
        useSsl: false,
      });
      expect(res.status).toBe(201);
      const tested = await api('POST', `/connections/${res.data.id}/test`);
      expect(tested.data).toMatchObject({ success: true });
      return res.data.id as string;
    };
    crmConnectionId = await create(`CRM ${SUFFIX}`, CRM_DB, CRM_ROLE);
    // Saved on another database than the one its table is in (#892)
    salesConnectionId = await create(`Sales ${SUFFIX}`, CRM_DB, SALES_ROLE);

    const { data } = await api('GET', `/catalog/connections/${salesConnectionId}/tree`);
    expect(data.listing).toEqual({ status: 'complete' });
    expect(data.databases.filter((d: { name: string }) => d.name.endsWith(SUFFIX))).toEqual([{ name: CRM_DB, default: true }, { name: SALES_DB }]);
    const found = await api('GET', `/catalog/tables?connectionIds=${salesConnectionId}&database=${SALES_DB}&schema=sales`);
    expect(found.data.items.map((t: { database: string; name: string }) => [t.database, t.name])).toContainEqual([SALES_DB, 'orders']);
  });

  it('2. generates one model from tables of both, every AI step reading the whole context', async () => {
    const table = (connectionId: string, database: string, schema: string, name: string) => ({ connectionId, database, schema, table: name });
    const created = await api('POST', '/semantic-models/runs', {
      name: `Sales across two ${SUFFIX}`,
      selection: [
        table(crmConnectionId, CRM_DB, 'crm', 'regions'),
        table(crmConnectionId, CRM_DB, 'crm', 'customers'),
        table(salesConnectionId, SALES_DB, 'sales', 'orders'),
      ],
      contextParts: [
        { kind: 'text', title: '', text: NOTE },
        { kind: 'file', title: 'glossary.md', text: GLOSSARY },
      ],
    });
    expect(created.status).toBe(201);
    runId = created.data.id;

    const stream = await request('POST', `/semantic-models/runs/${runId}/stream`);
    expect(stream.statusCode).toBe(200);
    const events = parseSse(stream.body);
    expect(events.filter((e) => e.type === 'run_error' || e.type === 'table_error')).toEqual([]);
    const done = events.find((e) => e.type === 'run_complete');
    expect(done.failedTables).toEqual([]);
    modelId = done.semanticModelId;
    const run = await api('GET', `/semantic-models/runs/${runId}`);
    expect(run.data).toMatchObject({ status: 'completed', semanticModelId: modelId });

    const steps = generationLlm.prompts.map((p) => p.name);
    expect(steps.filter((s) => s === 'describe_dataset')).toHaveLength(3);
    expect(steps).toEqual(
      expect.arrayContaining(['generate_relationships', 'cross_source_relationships', 'suggest_domains', 'propose_metrics', 'verify_model']),
    );
    expect(CONTEXT.length).toBeGreaterThan(20_000);
    expect(generationLlm.prompts.filter((p) => !p.prompt.includes(CONTEXT)).map((p) => p.name)).toEqual([]);
    // Nothing held back for the calls about some tables only
    expect(generationLlm.prompts.filter((p) => p.prompt.includes(TARGETED_HEADING)).map((p) => p.name)).toEqual([]);
  });

  it('3. stores valid Ossie with two sources and a proven relationship between them, and exports it', async () => {
    const stored = await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId }, include: { sources: true } });
    expect(validateOssieDocument(stored.model)).toMatchObject({ valid: true });
    expect(stored.specValid).toBe(true);
    expect(stored.sources.map((s) => [s.connectionId, s.databaseName]).sort()).toEqual(
      [
        [crmConnectionId, CRM_DB],
        [salesConnectionId, SALES_DB],
      ].sort(),
    );
    keys = Object.fromEntries(stored.sources.map((s) => [s.connectionId!, s.key]));

    const definition = (stored.model as any).semantic_model[0];
    expect(Object.fromEntries(definition.datasets.map((d: any) => [d.name, statedSourceKey(d)]))).toEqual({
      regions: keys[crmConnectionId],
      customers: keys[crmConnectionId],
      orders: keys[salesConnectionId],
    });

    const relationships = definition.relationships as any[];
    expect(relationships.map((r) => [r.from, r.to, r.from_columns, r.to_columns]).sort()).toEqual([
      ['customers', 'regions', ['region_code'], ['region_code']],
      ['orders', 'customers', ['client_code'], ['client_code']],
    ]);
    const crossing = relationships.find((r) => r.from === 'orders');
    const inside = relationships.find((r) => r.from === 'customers');
    across = crossing.name;
    within = inside.name;
    agentLlm.crmRelationship = within;
    expect(readKnectaExtension(crossing).cross_source).toBe(true);
    expect(readKnectaExtension(inside).cross_source).toBeFalsy();

    const elements = await api('GET', `/semantic-models/${modelId}/elements?kind=relationship`);
    expect(elements.status).toBe(200);
    const byKey = Object.fromEntries(elements.data.items.map((e: any) => [e.key, e]));
    expect(byKey[within].checkStatus).toBe('passed');
    // Proven by reading the keys of both databases and comparing them in DuckDB
    expect(byKey[across].checkStatus).toBe('passed');
    const row = await prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: modelId, kind: 'relationship', key: across } });
    expect(row.evidence).toMatchObject({ kind: 'cross_source', engine: 'duckdb', matchRate: 1 });

    const validate = { '0.1.1': validateOssieDocument, '0.3': validateOssie03Document };
    for (const spec of ['0.1.1', '0.3'] as const) {
      const res = await request('GET', `/semantic-models/${modelId}/export?format=json&spec=${spec}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-ossie-schema-valid']).toBe('true');
      expect({ spec, result: validate[spec](JSON.parse(res.body)) }).toMatchObject({ spec, result: { valid: true } });
    }
  });

  it('4. builds an ontology whose graph says the source of each dataset and which relationship crosses', async () => {
    const created = await api('POST', '/ontologies', { name: `Sales across two ${SUFFIX}`, semanticModelId: modelId });
    expect(created.status).toBe(201);
    ontologyId = created.data.id;
    const built = await until(
      'the ontology build',
      async () => (await api('GET', `/ontologies/${ontologyId}`)).data,
      (o) => o.status !== 'creating',
    );
    expect(built).toMatchObject({ status: 'ready', errorMessage: null });
    // The audit row is written last, after the business seed
    await until(
      'the business seed',
      () => prisma.auditEvent.findFirst({ where: { action: 'ontology.created', targetId: ontologyId } }),
      (row) => row !== null,
    );

    const graph = await api('GET', `/ontologies/${ontologyId}/graph`);
    expect(graph.status).toBe(200);
    const datasets = graph.data.nodes.filter((n: any) => n.label === 'Dataset');
    expect(Object.fromEntries(datasets.map((n: any) => [n.name, n.properties.sourceKey]))).toEqual({
      regions: keys[crmConnectionId],
      customers: keys[crmConnectionId],
      orders: keys[salesConnectionId],
    });
    const edges = graph.data.edges.filter((e: any) => e.type === 'RELATES_TO');
    expect(Object.fromEntries(edges.map((e: any) => [e.properties.name, e.properties.crossSource]))).toEqual({
      [within]: false,
      [across]: true,
    });
    expect((await api('PATCH', `/ontologies/${ontologyId}`, { dataAgentEnabled: true })).status).toBe(200);

    // The seeded concepts, by the dataset each maps to
    const concepts = await prisma.ontologyConcept.findMany({ where: { ontologyId, type: 'entity' }, include: { mapping: true } });
    agentLlm.concepts = ['orders', 'customers', 'regions'].map((dataset) => {
      const found = concepts.find((c) => new RegExp(`\\b${dataset}\\.`).test(JSON.stringify(c.mapping ?? {})));
      expect(found?.name).toBeTruthy();
      return found!.name;
    });
  });

  it('5. a full Doctor examination reads both sources and finds nothing to treat', async () => {
    const started = await api('POST', `/ontologies/${ontologyId}/doctor/runs`, { tier: 'full' });
    expect(started.status).toBe(202);
    const id: string = started.data.runId;
    const run = await until(
      'the examination',
      async () => (await api('GET', `/ontologies/${ontologyId}/doctor/runs/${id}`)).data,
      (r) => r.status !== 'queued' && r.status !== 'running',
    );
    const findings = (await api('GET', `/ontologies/${ontologyId}/doctor/runs/${id}/findings?pageSize=100`)).data;
    const brief = (findings.items as any[]).map((f) => `${f.severity} ${f.code}`).sort();
    expect({ status: run.status, verdict: run.verdict, findings: brief }).toEqual({ status: 'completed', verdict: 'healthy', findings: [] });
    // No layer is a gap: a source that cannot be read would be inconclusive here
    for (const layer of run.layers as any[]) {
      expect({ layer: layer.layer, status: layer.status }).toEqual({ layer: layer.layer, status: 'ok' });
    }
    expect(run.layers.map((l: any) => l.layer)).toEqual(expect.arrayContaining(['warehouse', 'semantic_model', 'business_ontology']));
  });

  async function ask(mode: 'standard' | 'deep_research') {
    const chat = await api('POST', '/data-agent/chats', { name: `e2e multi connection ${mode}`, ontologyId });
    expect(chat.status).toBe(201);
    chatIds.push(chat.data.id);
    const sent = await api('POST', `/data-agent/chats/${chat.data.id}/messages`, { content: QUESTION, mode });
    expect(sent.status).toBe(201);
    const res = await request('POST', `/data-agent/chats/${chat.data.id}/messages/${sent.data.assistantMessage.id}/stream`);
    expect(res.statusCode).toBe(200);
    const events = parseSse(res.body);
    expect(events.filter((e) => e.type === 'message_error')).toEqual([]);
    return { events, metadata: events.find((e) => e.type === 'message_complete').metadata };
  }

  /** One read on each connection, then the combine in DuckDB, joined on the declared relationships. */
  function expectSources(metadata: any, evidence: any) {
    const expected = [
      ['duckdb', null],
      ['warehouse', keys[crmConnectionId]],
      ['warehouse', keys[salesConnectionId]],
    ].sort();
    const answers = (metadata.executedQueries ?? []).filter((q: any) => q.kind === 'answer' || q.kind === 'combine');
    expect(answers.map((q: any) => [q.engine, q.sourceKey ?? null]).sort()).toEqual(expected);
    for (const q of answers) expect(q.error).toBeUndefined();
    expect(metadata.crossSource).toBe(true);
    expect(metadata.sourcesUsed.map((s: any) => s.sourceKey).sort()).toEqual(Object.values(keys).sort());
    expect(evidence.queries.map((q: any) => q.sourceKey).filter(Boolean).sort()).toEqual(Object.values(keys).sort());
    expect(evidence.queries.map((q: any) => q.engine)).toContain('duckdb');
    expect(evidence.joins.map((j: any) => j.relationship).sort()).toEqual([across, within].sort());
  }

  it('6. answers a question across both in Standard mode with the right rows', async () => {
    const { metadata } = await ask('standard');
    expect(metadata.cannotAnswer).toBeUndefined();
    expectSources(metadata, metadata.evidence);
    const combined = metadata.stepResults.find((s: any) => s.combine);
    expect(combined.combine.links.map((l: any) => l.relationship)).toEqual([across]);
    expect(figures(combined.sqlResult.rows)).toEqual(expectedByRegion());
  });

  it('7. and in Deep research', async () => {
    const { metadata, events } = await ask('deep_research');
    expect(metadata.mode).toBe('deep_research');
    const report = metadata.research.report;
    expect(report.unanswered).toEqual([]);
    expect(report.findings).toHaveLength(1);
    const [finding] = report.findings;
    expectSources(metadata, finding.evidence);
    expect(finding.rowCount).toBe(expectedByRegion().length);
    const joined = events.filter((e) => e.type === 'step_result');
    expect(joined).toHaveLength(1);
    expect(figures(joined[0].rows)).toEqual(expectedByRegion());
  });
});

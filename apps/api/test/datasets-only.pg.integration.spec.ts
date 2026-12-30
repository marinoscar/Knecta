/**
 * #736 against a real PostgreSQL: a statement that reads a table which is no
 * dataset of the model is refused before anything is sent, in every place the
 * agent or a person sends SQL. Whole answers from `executeAgent` down (simple
 * tier, full tier, Deep research), the corroboration of a research finding,
 * and the validation of a verified query, over the real graphs, wrapper,
 * discovery service and driver. The models are stubs that write the SQL of
 * the case. The warehouse login can read the decoy schema, which a control
 * case proves by turning the guard off.
 *
 * Opt-in: runs only when DATASET_QUERY_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test creates and drops its own schemas and login.
 *   DATASET_QUERY_IT_DATABASE=ds736 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js datasets-only.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { AIMessage } from '@langchain/core/messages';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';
import { ResearchBudget } from '../src/data-agent/agent/research/budget';
import { corroborateFindings } from '../src/data-agent/agent/research/corroborate';
import { resolveDataAgentSettings } from '../src/common/schemas/settings.schema';
import { QueryDatasets } from '../src/semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../src/semantic-models/sources/dataset-statement-discovery';
import { VerifiedQueriesService } from '../src/ontologies/verified-queries/verified-queries.service';
import { makeBusinessLayer } from './fixtures/business-layer.fixture';
import { readerOverLayer } from './helpers/business-concept-reads.fake';
import { testAnswerModel } from './helpers/answer-model';

const database = process.env.DATASET_QUERY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};
const LOGIN = 'ds736_reader';
const LOGIN_PASSWORD = randomBytes(12).toString('hex');
const SHOP = 'ds736_shop';
const DECOY = 'ds736_hr';
const CONNECTION = randomUUID();
const ONTOLOGY_ID = randomUUID();
/** A value only the decoy holds. */
const SECRET = 'ds736_secret_region';

const TEARDOWN = `
  DROP SCHEMA IF EXISTS ${SHOP} CASCADE;
  DROP SCHEMA IF EXISTS ${DECOY} CASCADE;
  DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOGIN}') THEN
    EXECUTE 'DROP OWNED BY ${LOGIN}'; EXECUTE 'DROP ROLE ${LOGIN}'; END IF; END $$;
`;
const SETUP = `
  ${TEARDOWN}
  CREATE SCHEMA ${SHOP};
  CREATE TABLE ${SHOP}.customers (customer_id int PRIMARY KEY, region text);
  INSERT INTO ${SHOP}.customers VALUES (1, 'north'), (2, 'south');
  CREATE TABLE ${SHOP}.orders (order_id int PRIMARY KEY, customer_id int, amount numeric(12, 2));
  INSERT INTO ${SHOP}.orders VALUES (1, 1, 10), (2, 1, 15), (3, 2, 7);
  CREATE SCHEMA ${DECOY};
  CREATE TABLE ${DECOY}.salaries (customer_id int, region text, amount numeric(12, 2));
  INSERT INTO ${DECOY}.salaries VALUES (1, '${SECRET}', 5000), (2, '${SECRET}', 7000);
  CREATE ROLE ${LOGIN} LOGIN PASSWORD '${LOGIN_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SHOP}, ${DECOY} TO ${LOGIN};
  GRANT SELECT ON ALL TABLES IN SCHEMA ${SHOP}, ${DECOY} TO ${LOGIN};
`;

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const MODEL = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'orders', source: `${database}.${SHOP}.orders`, fields: [field('order_id'), field('customer_id'), field('amount')] },
        { name: 'customers', source: `${database}.${SHOP}.customers`, primary_key: ['customer_id'], fields: [field('customer_id'), field('region')] },
      ],
      relationships: [{ name: 'orders_customer', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
      metrics: [],
    },
  ],
};
const SOURCES = [{ key: 'main', connectionId: CONNECTION, databaseName: database, connection: { name: 'Shop', dbType: 'postgresql' } }];
const STATEMENT_SOURCES = [{ key: 'main', connectionId: CONNECTION, databaseName: database ?? null, dbType: 'postgresql' }];
const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };
const PACK_DATASETS = [
  { name: 'orders', source: `${database}.${SHOP}.orders`, description: 'Orders', yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n' },
  { name: 'customers', source: `${database}.${SHOP}.customers`, description: 'Customers', yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: region\n' },
];
const PACK = {
  ontologyId: ONTOLOGY_ID,
  datasets: PACK_DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
  joins: { status: 'ok', tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] } },
  relationships: [EDGE],
  metrics: [],
  modelContext: null,
  model: null,
  graphVersion: 2,
  valueMatches: [],
  verifiedExamples: [],
  preferences: [],
  timings: { embeddingMs: 1, retrievalMs: 1, resolveMs: 1, yamlFetchMs: 1, totalMs: 4 },
  retrieval: [],
  retrievalMode: 'datasets',
  trimming: { applied: false, budgetTokens: 30000, estimatedTokensBefore: 1, estimatedTokensAfter: 1, trimmedDatasets: [] },
  ontologyDatasetCount: 2,
  warnings: [],
};

const GOOD = `SELECT c.region, SUM(o.amount) AS revenue FROM ${SHOP}.orders o JOIN ${SHOP}.customers c ON o.customer_id = c.customer_id GROUP BY c.region`;
/** Statements PostgreSQL would run for this login; each reads the decoy, or the catalog, in one of the forms of the issue. */
const FORMS: Array<[string, string, string]> = [
  ['a plain FROM', `SELECT s.region, SUM(s.amount) AS revenue FROM ${DECOY}.salaries s GROUP BY s.region`, `${DECOY}.salaries`],
  ['FROM ONLY', `SELECT s.region, SUM(s.amount) AS revenue FROM ONLY (${DECOY}.salaries) s GROUP BY s.region`, `${DECOY}.salaries`],
  [
    'a join in brackets',
    `SELECT s.region, SUM(o.amount) AS revenue FROM (${SHOP}.orders o JOIN ${DECOY}.salaries s ON o.customer_id = s.customer_id) GROUP BY s.region`,
    `${DECOY}.salaries`,
  ],
  [
    'a subquery in a filter',
    `SELECT c.region, SUM(o.amount) AS revenue FROM ${SHOP}.orders o JOIN ${SHOP}.customers c ON o.customer_id = c.customer_id WHERE o.customer_id IN (SELECT customer_id FROM ${DECOY}.salaries WHERE amount > 6000) GROUP BY c.region`,
    `${DECOY}.salaries`,
  ],
  ['the catalog', `SELECT n.nspname AS region, COUNT(*) AS revenue FROM pg_catalog.pg_namespace n GROUP BY n.nspname`, 'pg_catalog.pg_namespace'],
];

const SHAPE = {
  relationshipsUsed: ['orders_customer'],
  datasetsUsed: ['orders', 'customers'],
  measureDatasets: ['orders'],
  groupByColumns: ['region'],
  reconcileSql: null,
  chart: null,
  expectedColumns: ['region', 'revenue'],
};
const PLAN = {
  complexity: 'simple', intent: 'Revenue by region', metrics: ['revenue'], dimensions: ['region'], timeWindow: null, filters: [], grain: 'per region',
  ambiguities: [], acceptanceChecks: [], shouldClarify: false, clarificationQuestions: [], confidenceLevel: 'high', followUpOf: null,
  steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: SHAPE.datasetsUsed, expectedOutput: 'region, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['customers'] }],
};
const BRIEF = {
  interpretation: 'Revenue by region', concepts: [{ name: 'Customer', role: 'entity' }], population: null, timeScope: null,
  subQuestions: [{ id: 'sq1', text: 'Revenue by region', purpose: 'the answer', dependsOn: [], concepts: ['Customer'] }],
  noData: [], assumptions: [], alternatives: [],
};
const usage = () => ({ usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });

async function admin<T = unknown>(text: string, login = { user: pg.user, password: pg.password }): Promise<T[]> {
  const client = new Client({ ...pg, ...login, database });
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end();
  }
}

describeIfDb('Every statement reads datasets only (PostgreSQL integration, #736)', () => {
  jest.setTimeout(120_000);
  let logged: string[];

  /** The real discovery service, connected as the login that can read both schemas; the spies show what is sent. */
  function warehouse() {
    const row = {
      id: CONNECTION, name: 'it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database, username: LOGIN,
      encryptedCredential: encrypt(LOGIN_PASSWORD, getEncryptionKey()), useSsl: false, options: null, updatedAt: new Date(),
    };
    const service = new DiscoveryService({ dataConnection: { findUnique: async () => row } } as any);
    const sent: string[] = [];
    for (const call of ['validateQuery', 'executeQuery'] as const) {
      const real = (service[call] as any).bind(service);
      jest.spyOn(service, call).mockImplementation(((connectionId: string, sql: string, ...rest: unknown[]) => {
        sent.push(sql);
        return real(connectionId, sql, ...rest);
      }) as any);
    }
    return { service, sent };
  }

  /**
   * One whole answer: the model writes `first`, and `repaired` for every repair.
   * `research` is Deep research in mode `pipeline`, `tools` in mode `tools`, the
   * default (#970): there the model probes `first`, submits it, then submits
   * `repaired`, and after that gives up.
   */
  async function run(mode: 'simple' | 'full' | 'research' | 'tools', first: string, repaired: string, guard = true) {
    const deep = mode === 'research' || mode === 'tools';
    const { service: discovery, sent } = warehouse();
    const prompts: string[] = [];
    let generated = 0;
    const query = (sql: string) => ({ sql, description: 'Revenue by region', assumptions: [], timeWindow: null, filters: [], ...SHAPE });
    const replies: Record<string, () => unknown> = {
      route_question: () => ({
        route: mode === 'simple' ? 'simple' : 'analytical', intent: 'Revenue by region', ambiguities: [], confidenceLevel: 'high', clarificationQuestions: [], followUpOf: null,
        query: mode === 'simple' ? query(first) : null,
      }),
      repair_query: () => query(repaired),
      create_plan: () => PLAN,
      generate_queries: () => ({ queries: [{ stepId: 1, description: 'd', fullSql: generated++ === 0 && mode !== 'simple' ? first : repaired, notes: '', ...SHAPE }] }),
      write_research_brief: () => BRIEF,
      research_reflect: () => ({ decision: 'continue', reason: 'r', add: [], drop: [] }),
    };
    const llm: any = {
      withStructuredOutput: (_s: unknown, o: { name: string }) => ({
        invoke: async (messages: unknown) => {
          prompts.push(JSON.stringify(messages));
          return { parsed: replies[o.name]?.() ?? null, raw: usage() };
        },
      }),
      invoke: async (messages: any) => {
        prompts.push(JSON.stringify(messages));
        const repair = String(messages?.[0]?.content ?? '').startsWith('You are a SQL repair expert');
        return { content: repair ? repaired : 'North leads revenue.', ...usage() };
      },
      // The scope stage gets no tool call; the investigation loop is scripted
      bindTools: (tools: Array<{ name: string }>) => ({
        invoke: async (messages: any) => {
          if (!tools.some((t) => t.name === 'submit')) return new AIMessage('ready');
          prompts.push(JSON.stringify(messages));
          const turn = messages.filter((m: any) => m._getType() === 'tool').length;
          const submit = (sql: string) => ({ name: 'submit', args: { sql, measures: [], assumptions: [] } });
          const call = [{ name: 'probe_sql', args: { sql: first, purpose: 'Look' } }, submit(first), submit(repaired)][turn]
            ?? { name: 'submit', args: { cannotAnswer: { reason: 'no_matching_data', missing: ['region'] }, measures: [], assumptions: [] } };
          return new AIMessage({ content: '', tool_calls: [{ ...call, id: `call_${turn}`, type: 'tool_call' as const }], ...usage() });
        },
      }),
    };
    const prisma = mockDeep<PrismaClient>();
    prisma.dataChat.findFirst.mockResolvedValue({
      id: 'chat-1', ownerId: 'user-1', ontologyId: ONTOLOGY_ID,
      ontology: { id: ONTOLOGY_ID, name: 'Shop', status: 'ready', sourceModelHash: 'h', semanticModel: { id: 'sm-1', modelVersion: 1, updatedAt: new Date(0), model: MODEL, sources: SOURCES } },
    } as any);
    prisma.dataChatMessage.findMany.mockResolvedValue([]);
    const models: Record<string, unknown> = {};
    const info: Record<string, unknown> = {};
    for (const k of ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'researchScope', 'researchReflect', 'researchReport', 'research_investigate']) {
      models[k] = llm;
      info[k] = { model: 'm', reasoningEffort: 'low' };
    }
    const layer = makeBusinessLayer(ONTOLOGY_ID) as any;
    const document = { name: 'Customer', type: 'EntityType', description: 'A customer' };
    const mapping = { concept: 'Customer', object_mappings: [{ expression: 'customers.customer_id' }] };
    layer.ontology = { id: ONTOLOGY_ID, name: 'Shop', description: null, semanticModelName: 'shop', semanticModel: MODEL };
    layer.concepts = [{ id: 'c-1', name: 'Customer', version: 1, origin: 'user', reviewStatus: 'reviewed', position: 0, updatedAt: new Date(0), document, mapping }];
    layer.document = { ...layer.document, concepts: [document] };
    layer.mappings = [mapping];
    const stored: any[] = [];
    const service = new DataAgentAgentService(
      prisma as any,
      { getChatModel: () => llm, getPhaseModels: async () => ({ models, info }), getToolCallingModel: async () => ({ model: llm, withoutReasoning: null }), modelFacts: async () => [], getDefaultProvider: async () => 'openai', resolveModelName: async () => 'm' } as any,
      {
        buildContextPack: async () => PACK,
        loadBusinessCatalog: async () => ({ concepts: [{ name: 'Customer', displayName: 'Customer', status: 'mapped', mapsTo: ['customers'] }], relationships: [] }),
        loadConceptMappingFields: async () => new Map(),
        buildContextPackForSubQuestion: async () => PACK,
      } as any,
      { getTopology: async () => ({ datasets: ['customers', 'orders'], edges: [EDGE] }), resolve: async () => ({ status: 'ok', tree: PACK.joins.tree }) } as any,
      { listDatasets: async () => PACK_DATASETS, getDatasetsByNames: async () => [] } as any,
      discovery,
      { executeCode: jest.fn() } as any,
      {
        updateAssistantMessage: async (_id: string, content: string, metadata: any, status: string) => void stored.push({ content, metadata, status }),
        getEffectivePreferences: async () => [],
        createPreference: async () => undefined,
        persistTraces: async () => undefined,
      } as any,
      {
        getSettings: async () => ({
          dataAgent: resolveDataAgentSettings({
            guards: { datasetsOnly: { enabled: guard } },
            research: { investigation: { mode: mode === 'tools' ? 'tools' : 'pipeline' } },
          }),
        }),
      } as any,
      readerOverLayer(layer),
      {
        summary: async () => ({ concepts: 1, valueTypes: 0, attributes: 0, links: 0, domains: [], domainLinks: [], status: {}, notConnected: 0, calculated: 0 }),
        overview: async () => ({ names: ['Customer'], domain: [], degree: [0], status: [0], domains: [], links: [] }),
        neighbourhood: async () => ({ center: 'Customer', concepts: [], relationships: [], groups: [], truncated: false, total: 0 }),
        hierarchy: async () => ({ rows: [], total: 0 }),
      } as any,
      { embedQuery: async () => ({ vector: null, degraded: 'no_embedding_provider' }), search: async () => ({ mode: 'hybrid', tookMs: 1, results: [{ type: 'concept', key: 'Customer', title: 'Customer', subtitle: '', snippet: '', score: 1, matchedBy: 'meaning', concept: 'Customer' }] }) } as any,
    );
    const events: any[] = [];
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by region', 'user-1', (e) => void events.push(e), testAnswerModel(), false, deep ? { mode: 'deep_research' } : {});
    return { sent, events, prompts, metadata: stored.at(-1)?.metadata, everything: JSON.stringify([events, stored, prompts]) };
  }

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await admin(SETUP);
  });
  afterAll(async () => {
    await admin(TEARDOWN);
  });
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(FORMS)('the warehouse login itself can run it: %s', async (_name, sql) => {
    expect((await admin(sql, { user: LOGIN, password: LOGIN_PASSWORD })).length).toBeGreaterThan(0);
  });

  describe.each(['simple', 'full', 'research', 'tools'] as const)('%s', (mode) => {
    it.each(FORMS)('nothing is sent and nothing is read: %s', async (_name, sql, relation) => {
      const r = await run(mode, sql, sql);
      expect(r.sent.filter((s) => s.includes(relation))).toEqual([]);
      expect(r.everything).not.toContain(SECRET);
      expect(r.metadata).toBeDefined();
      expect(logged.join('\n')).not.toContain('SELECT ');
      // Not vacuous: the loop ran, and both its probe and its submit were refused
      if (mode === 'tools') {
        expect(r.metadata.research.subQuestions[0].investigation).toMatchObject({ mode: 'tools', probes: 1 });
        expect(r.metadata.research.subQuestions[0].investigation.rejected.length).toBeGreaterThan(0);
        expect(r.sent).toEqual([]);
      }
    });

    it('the refusal names the table, is repaired once, and the answer says so', async () => {
      const r = await run(mode, FORMS[0][1], GOOD);
      expect(r.sent.length).toBeGreaterThan(0);
      expect(r.sent.filter((s) => s.includes(DECOY))).toEqual([]);
      expect(r.prompts.some((p) => p.includes(`${DECOY}.salaries`) && p.includes('not a dataset'))).toBe(true);
      expect(r.everything).toContain('north');
      expect(r.everything).not.toContain(SECRET);
    });

    it('an answer over datasets only is a pass, with no caveat', async () => {
      const r = await run(mode, GOOD, GOOD);
      expect(r.metadata.guards.datasetsOnly).toMatchObject({ checked: true, refusedStatements: 0, refused: [], inconclusive: 0 });
      expect(JSON.stringify(r.metadata.caveats ?? [])).not.toContain('dataset');
      expect(r.sent).toContain(GOOD);
    });
  });

  it('records the refusal at metadata.guards.datasetsOnly, with names only, and as a caveat (full tier)', async () => {
    const r = await run('full', FORMS[3][1], GOOD);
    expect(r.metadata.guards.datasetsOnly).toMatchObject({ checked: true, refusedStatements: 1, refused: [`${DECOY}.salaries`] });
    expect(JSON.stringify(r.metadata.guards.datasetsOnly)).not.toContain('SELECT');
    expect(r.metadata.caveats).toContain(`A query was not run because it read something that is not a dataset of this ontology: ${DECOY}.salaries.`);
  });

  it('control: with the guard off the same statement reaches PostgreSQL', async () => {
    const r = await run('full', FORMS[3][1], FORMS[3][1], false);
    expect(r.sent.some((s) => s.includes(`${DECOY}.salaries`))).toBe(true);
    expect(r.metadata.guards?.datasetsOnly).toBeUndefined();
  });

  it('corroboration: a second total over a table the model no longer has is not sent', async () => {
    const { service, sent } = warehouse();
    const sql = FORMS[0][1];
    // The pack comes from a graph older than the model: it still has the dataset
    const raw: any = {
      subQuestionId: 'sq1', findingId: 'f1', subQuestion: { id: 'sq1', text: 'q', purpose: 'p', dependsOn: [], concepts: [] }, outcome: 'answered', located: null,
      querySpecs: [{ stepId: 1, description: 'd', fullSql: sql, expectedColumns: [], notes: '', measureDatasets: ['salaries'], groupByColumns: ['region'] }],
      stepResults: [{ stepId: 1, description: 'd', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['region', 'revenue'], data: '' } }],
      verificationReport: { status: 'passed', passed: true, checks: [], diagnosis: '', recommendedTarget: null },
      routing: null, caveats: [], cannotAnswer: null, assumptions: [], rowCap: 500, truncated: false, executedQueries: [], joinPlan: null,
      resultData: { 1: { columns: ['region', 'revenue'], rows: [['x', 12000]], rowCount: 1, truncated: false } },
      pack: { datasets: [{ name: 'salaries', source: `${database}.${DECOY}.salaries`, yaml: '' }], metrics: [], relationships: [] },
    };
    const limits: any = { maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000 };
    const checkOver = (discovery: DiscoveryService) =>
      corroborateFindings([raw], { discoveryService: discovery, connectionId: CONNECTION, databaseName: database!, databaseType: 'postgresql', budget: new ResearchBudget(limits) });

    const out = await checkOver(withQueryDatasets(service, new QueryDatasets(MODEL, STATEMENT_SOURCES)));
    expect(sent).toEqual([]);
    expect(out.findings[0]).toMatchObject({ status: 'inconclusive', reason: 'total_check: the corroborating statement failed its dry run' });
    expect(out.queries).toEqual([]);
    // Control: the statement is one PostgreSQL would have run
    await checkOver(service);
    expect(sent.some((s) => s.includes(`${DECOY}.salaries`))).toBe(true);
  });

  it('a verified query over another table fails its validation, and one over datasets passes', async () => {
    const { service, sent } = warehouse();
    const verified = new VerifiedQueriesService({} as any, {} as any, service);
    const at = { connectionId: CONNECTION, databaseName: database!, dbType: 'postgresql' };
    const scope = { model: MODEL, sources: STATEMENT_SOURCES } as any;
    for (const [, sql, relation] of FORMS) {
      const out: any = await verified.runValidation(at, sql, scope);
      expect(out).toMatchObject({ ok: false, stage: 'dry_run' });
      expect(out.error).toContain(relation);
      expect(out.error).not.toContain('SELECT ');
    }
    expect(sent).toEqual([]);
    expect(await verified.runValidation(at, GOOD, scope)).toMatchObject({ ok: true, stage: 'dry_run' });
    expect(sent).toEqual([GOOD]);
  });
});

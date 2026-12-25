/**
 * #674, adversarial: the Data Agent over a query dataset, through the real
 * graph and nodes and through every path that sends a statement. Only the
 * models, the join path resolver, Neo4j and the warehouse are fakes. A marker
 * stands inside the dataset's query: it may reach the warehouse and nothing
 * else.
 */
import { Logger } from '@nestjs/common';
import { VerifiedQueriesService } from '../../../ontologies/verified-queries/verified-queries.service';
import { discoveryOverOntology } from '../../../ontologies/sources/load-query-datasets';
import { runReadOnlyQuery } from '../../../benchmarks/own-ontology/read-only-query';
import { AnswerReviewService } from '../../feedback/answer-review.service';
import { QueryDatasets } from '../../../semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../../../semantic-models/sources/dataset-statement-discovery';
import { corroborateFindings } from '../research/corroborate';
import { ResearchBudget } from '../research/budget';
import type { ResearchFindingRaw } from '../research/types';
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { checkAllQueryJoins } from '../utils/join-check';
import { findInlinedQueryTables } from '../utils/simple-query-check';
import { runEmptyResultProbe } from '../utils/empty-result-probe';
import { runValidatedQuery } from '../utils/validated-query';
import type { GroundedStep, JoinPlanArtifact, QuerySpec, RouterOutput, RouterQuery } from '../types';

const MARKER = 'QDS_MARKER_7f3a';
const QUERY = `SELECT c.customer_id, c.state FROM sales.customers_raw c WHERE c.segment <> '${MARKER}'`;
const WRITING = `${QUERY}; DELETE FROM sales.customers_raw`;

const modelWith = (query: string) => ({
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'orders', source: 'db.public.orders', fields: [{ name: 'order_id' }, { name: 'customer_id' }, { name: 'amount' }] },
        { name: 'big_customers', source: query, primary_key: ['customer_id'], fields: [{ name: 'customer_id' }, { name: 'state' }] },
      ],
    },
  ],
});
const SOURCES = [{ key: 'main', connectionId: 'conn-1', connectionName: 'Shop', databaseName: 'db', dbType: 'postgresql' }];

const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'big_customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };
const DATASETS = [
  {
    name: 'orders',
    source: 'db.public.orders',
    description: 'Orders',
    yaml: 'name: orders\nsource: db.public.orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n',
  },
  {
    name: 'big_customers',
    source: '',
    sourceKind: 'query' as const,
    sourceTables: ['db.sales.customers_raw'],
    description: 'Customers',
    yaml: 'name: big_customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
];

const GOOD_SQL =
  'SELECT b.state, SUM(o.amount) AS revenue FROM public.orders o JOIN big_customers b ON o.customer_id = b.customer_id GROUP BY b.state';
const SENT = `WITH big_customers AS (\n${QUERY}\n)\n${GOOD_SQL}`;

const query = (over: Partial<RouterQuery> = {}): RouterQuery => ({
  sql: GOOD_SQL,
  description: 'Revenue by customer state',
  datasetsUsed: ['orders', 'big_customers'],
  relationshipsUsed: ['orders_customer'],
  measureDatasets: ['orders'],
  groupByColumns: ['state'],
  expectedColumns: ['state', 'revenue'],
  reconcileSql: null,
  chart: null,
  assumptions: [],
  timeWindow: null,
  filters: [],
  ...over,
});

const PLAN = {
  complexity: 'simple',
  intent: 'Revenue by state',
  metrics: ['revenue'],
  dimensions: ['state'],
  timeWindow: null,
  filters: [],
  grain: 'per state',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  steps: [
    {
      id: 1,
      description: 'Revenue by state',
      strategy: 'sql',
      dependsOn: [],
      datasets: ['orders', 'big_customers'],
      expectedOutput: 'state, revenue',
      chartType: null,
      measureDatasets: ['orders'],
      groupByDatasets: ['big_customers'],
    },
  ],
};

const builderQueries = (sql: string) => ({
  queries: [
    {
      stepId: 1,
      description: 'Revenue by state',
      fullSql: sql,
      expectedColumns: ['state', 'revenue'],
      notes: '',
      chart: null,
      relationshipsUsed: ['orders_customer'],
      datasetsUsed: ['orders', 'big_customers'],
      measureDatasets: ['orders'],
      groupByColumns: ['state'],
      reconcileSql: null,
    },
  ],
});

const INPUT = {
  userQuestion: 'Revenue by customer state',
  chatId: 'chat-1',
  messageId: 'msg-1',
  userId: 'user-1',
  ontologyId: 'ont-1',
  connectionId: 'conn-1',
  databaseName: 'db',
  databaseType: 'postgresql',
  conversationContext: '',
  relevantDatasets: ['orders', 'big_customers'],
  relevantDatasetDetails: DATASETS,
  contextPack: {
    datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
    relationships: [EDGE],
    verifiedExamples: [],
  } as any,
  ontologyDatasetNames: ['orders', 'big_customers'],
  userPreferences: [],
  clarificationRound: 0,
};

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
const ROWS = { data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false }, timings };

const fakeWarehouse = (over: { validateQuery?: jest.Mock; executeQuery?: jest.Mock } = {}) => ({
  validateQuery: over.validateQuery ?? jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
  executeQuery: over.executeQuery ?? jest.fn().mockResolvedValue(ROWS),
});

interface Run {
  route: 'simple' | 'analytical';
  sql?: string;
  storedQuery?: string;
  inner?: ReturnType<typeof fakeWarehouse>;
}

async function answer(opts: Run) {
  const events: any[] = [];
  const emit = jest.fn((e: any) => events.push(e));
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const inner = opts.inner ?? fakeWarehouse();
  const sql = opts.sql ?? GOOD_SQL;
  const route: RouterOutput = {
    route: opts.route,
    intent: 'Revenue by state',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: opts.route === 'simple' ? query({ sql }) : null,
  };
  const llm = {
    withStructuredOutput: jest.fn((_schema: unknown, o: { name: string }) => ({
      invoke: jest.fn(async () => {
        if (o.name === 'route_question') return { parsed: route, raw };
        if (o.name === 'repair_query') return { parsed: null, raw };
        if (o.name === 'create_plan') return { parsed: PLAN, raw };
        if (o.name === 'generate_queries') return { parsed: builderQueries(sql), raw };
        throw new Error(`unexpected structured call ${o.name}`);
      }),
    })),
    invoke: jest.fn(async () => ({ content: 'Texas leads revenue.', ...raw })),
    bindTools: jest.fn(),
  };
  const discovery = withQueryDatasets(inner, new QueryDatasets(modelWith(opts.storedQuery ?? QUERY), SOURCES));
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'big_customers'], edges: [EDGE] }),
      resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['orders', 'big_customers'], bridgeDatasets: [], edges: [EDGE] } }),
    },
    discoveryService: discovery,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: true,
  } as any);
  const state: any = await graph.invoke(INPUT);
  return { state, events, tracer, inner, llm };
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});
afterEach(() => jest.restoreAllMocks());

/** Everything of a run that is shown, stored, sent to a model or logged. */
const everything = (run: Awaited<ReturnType<typeof answer>>) =>
  JSON.stringify({ state: run.state, events: run.events, traces: run.tracer.getTraces(), logged });

describe('an answer over a query dataset leaks nothing of its query', () => {
  it.each(['simple', 'analytical'] as const)('%s tier: the query reaches the warehouse and nothing else', async (route) => {
    const run = await answer({ route });
    expect(run.inner.executeQuery).toHaveBeenCalled();
    for (const call of run.inner.executeQuery.mock.calls) expect(call[1]).toContain(MARKER);
    expect(run.tracer.getTraces().length).toBeGreaterThan(0);
    const out = everything(run);
    expect(out).not.toContain(MARKER);
    expect(out).not.toContain('c.segment');
    expect(out).toContain('big_customers');
  });

  it('simple tier sends exactly one statement: the checked query in front of the model SQL', async () => {
    const run = await answer({ route: 'simple' });
    expect(run.inner.executeQuery.mock.calls.map((c) => c[1])).toEqual([SENT]);
  });
});

describe('a stored query that writes: the graph says cannot answer', () => {
  it.each(['simple', 'analytical'] as const)('%s tier: caveat and reason, zero warehouse statements, no repair call', async (route) => {
    const run = await answer({ route, storedQuery: WRITING });

    expect(run.inner.validateQuery).not.toHaveBeenCalled();
    expect(run.inner.executeQuery).not.toHaveBeenCalled();
    expect(run.state.cannotAnswer).toMatchObject({ reason: 'dataset_query_refused', missingDatasets: ['big_customers'] });
    expect(run.tracer.getTraces().map((t) => t.purpose)).not.toContain('simple_query_repair');
    expect(run.tracer.getTraces().map((t) => t.purpose).join(' ')).not.toMatch(/repair/);
    // The explainer's refusal path: a narrative with the reason, the same sentence as a caveat, no model call
    const detail: string = run.state.cannotAnswer.detail;
    expect(run.state.explainerOutput.narrative).toBe(`I cannot answer this question.\n\n${detail}`);
    expect(run.state.explainerOutput.caveats).toContain(detail);
    expect(run.state.explainerOutput.charts).toEqual([]);
    expect(run.llm.invoke).not.toHaveBeenCalled();
    expect(run.events).toContainEqual(expect.objectContaining({ type: 'text', content: expect.stringContaining('big_customers') }));
    const out = everything(run);
    expect(out).not.toContain(MARKER);
    expect(out).not.toContain('DELETE FROM');
  });
});

describe('a stored query that is not read-only, on the other paths that send a statement', () => {
  const stored: Array<[string, string]> = [
    ['writes (a second statement)', WRITING],
    ['calls a denied function', `SELECT c.customer_id, pg_sleep(1) AS state FROM sales.customers_raw c`],
    ['locks rows', `SELECT c.customer_id, c.state FROM sales.customers_raw c FOR UPDATE`],
    ['has a data-modifying CTE', `WITH d AS (DELETE FROM sales.customers_raw RETURNING *) SELECT customer_id, state FROM d`],
  ];

  describe.each(stored)('a query that %s', (_case, sql) => {
    const model = modelWith(sql);
    const statement = 'SELECT COUNT(*) AS n FROM big_customers';
    const wrapped = (inner: ReturnType<typeof fakeWarehouse>) => withQueryDatasets(inner, new QueryDatasets(model, SOURCES));
    const nothingSent = (inner: ReturnType<typeof fakeWarehouse>) => {
      expect(inner.validateQuery).not.toHaveBeenCalled();
      expect(inner.executeQuery).not.toHaveBeenCalled();
    };
    const connection = { connectionId: 'conn-1', databaseName: 'db', dbType: 'postgresql' };

    it('a deep research sub-run (budget wrapper over the wrapped discovery)', async () => {
      const inner = fakeWarehouse();
      const budget = new ResearchBudget({ maxQueries: 20, maxDurationSeconds: 300, budgetUsd: 2, maxLlmCalls: 40 } as any);
      const repair = jest.fn();
      const out = await runValidatedQuery({
        discoveryService: budget.wrapDiscovery(wrapped(inner)),
        connectionId: 'conn-1',
        databaseName: 'db',
        sql: statement,
        repair,
      });
      expect(out).toMatchObject({ ok: false, notRouted: { reason: 'dataset_query_refused' } });
      expect(repair).not.toHaveBeenCalled();
      nothingSent(inner);
    });

    it('verified query create, patch, validate and the re-validation of a rebuild', async () => {
      const inner = fakeWarehouse();
      const service: any = Object.create(VerifiedQueriesService.prototype);
      service.discoveryService = inner;
      const scope = { model, sources: SOURCES };
      // Create and patch
      await expect(service.checkSql(scope, statement)).resolves.toMatchObject({ ok: false });
      // Validate and rebuild
      await expect(service.runValidation(connection, statement, scope)).resolves.toMatchObject({ ok: false });
      nothingSent(inner);
    });

    it('the corrected SQL of an answer review', async () => {
      const inner = fakeWarehouse();
      const service: any = new AnswerReviewService({} as any, inner as any, {} as any);
      const out = await service.checkSql({ model, sources: SOURCES }, statement);
      expect(out).toMatchObject({ problem: { code: 'SQL_CHECK_FAILED' } });
      expect(out.problem.message).toContain('big_customers');
      nothingSent(inner);
    });

    it('the reference SQL and the final SQL of an own-ontology benchmark', async () => {
      const inner = fakeWarehouse();
      const prisma: any = {
        ontology: {
          findUnique: jest.fn(async () => ({
            semanticModel: {
              model,
              sources: [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }],
            },
          })),
        },
      };
      const discovery = await discoveryOverOntology(prisma, inner, 'ont-1');
      const out = await runReadOnlyQuery(discovery, { connectionId: 'conn-1', databaseName: 'db' }, statement, 100);
      expect(out.result).toBeNull();
      expect(out.error).toContain('big_customers');
      nothingSent(inner);
    });

    it('the probes of an empty result', async () => {
      const inner = fakeWarehouse();
      await runEmptyResultProbe({
        discoveryService: wrapped(inner),
        connectionId: 'conn-1',
        databaseName: 'db',
        databaseType: 'postgresql',
        sql: `SELECT b.customer_id FROM big_customers b WHERE b.state = 'XX'`,
        maxFilters: 4,
        denyPatterns: [],
        datasets: DATASETS as any,
        maxRows: 100,
        today: '2026-07-01',
        repair: async () => null,
      });
      nothingSent(inner);
    });
  });

  it('positive control: with a sound query the probes of an empty result read the dataset through it', async () => {
    const inner = fakeWarehouse();
    const out = await runEmptyResultProbe({
      discoveryService: withQueryDatasets(inner, new QueryDatasets(modelWith(QUERY), SOURCES)),
      connectionId: 'conn-1',
      databaseName: 'db',
      databaseType: 'postgresql',
      sql: `SELECT b.customer_id FROM big_customers b WHERE b.state = 'XX'`,
      maxFilters: 4,
      denyPatterns: [],
      datasets: DATASETS as any,
      maxRows: 100,
      today: '2026-07-01',
      repair: async () => null,
    });
    expect(inner.executeQuery).toHaveBeenCalled();
    for (const call of inner.executeQuery.mock.calls) expect(call[1].startsWith('WITH big_customers AS (')).toBe(true);
    expect(JSON.stringify(out)).not.toContain(MARKER);
  });
});

describe('deep research corroboration over a query dataset', () => {
  const sql =
    'SELECT b.state, SUM(o.amount) AS revenue FROM public.orders o JOIN big_customers b ON o.customer_id = b.customer_id GROUP BY b.state';
  const finding = (): ResearchFindingRaw =>
    ({
      subQuestionId: 'sq1',
      findingId: 'f1',
      subQuestion: { id: 'sq1', text: 'Revenue by state', purpose: 'p', dependsOn: [], concepts: [] },
      outcome: 'answered',
      located: null,
      querySpecs: [{ stepId: 1, description: 'd', fullSql: sql, expectedColumns: [], notes: '', measureDatasets: ['orders'], groupByColumns: ['state'] }],
      stepResults: [{ stepId: 1, description: 'd', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['state', 'revenue'], data: '' } }],
      verificationReport: { status: 'passed', passed: true, checks: [], diagnosis: '', recommendedTarget: null },
      routing: null,
      caveats: [],
      cannotAnswer: null,
      assumptions: [],
      resultData: { 1: { columns: ['state', 'revenue'], rows: [['TX', 100]], rowCount: 1, truncated: false } },
      rowCap: 500,
      truncated: false,
      dependencyIssues: [],
      queries: 1,
      llmCalls: 1,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      durationMs: 1,
    }) as unknown as ResearchFindingRaw;

  const corroborate = async (stored: string) => {
    const inner = fakeWarehouse({ executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['corroborate_total_1'], rows: [[100]], rowCount: 1 }, timings }) });
    const out = await corroborateFindings([finding()], {
      discoveryService: withQueryDatasets(inner, new QueryDatasets(modelWith(stored), SOURCES)),
      connectionId: 'conn-1',
      databaseName: 'db',
      databaseType: 'postgresql',
      budget: new ResearchBudget({ maxQueries: 20, maxDurationSeconds: 300, budgetUsd: 2, maxLlmCalls: 40 } as any),
    } as any);
    return { inner, out };
  };

  it('a stored query that writes: nothing is sent and the finding is not confirmed', async () => {
    // The total is taken on the measure table; only statements that name the dataset are refused
    const { inner, out } = await corroborate(WRITING);
    for (const call of inner.executeQuery.mock.calls) expect(call[1]).not.toContain('DELETE');
    for (const call of inner.validateQuery.mock.calls) expect(call[1]).not.toContain('DELETE');
    expect(JSON.stringify(out)).not.toContain('DELETE');
  });

  it('a sound query: what corroboration records holds no query', async () => {
    const { out } = await corroborate(QUERY);
    expect(JSON.stringify(out)).not.toContain(MARKER);
    expect(logged.join('\n')).not.toContain(MARKER);
  });
});

/** A database names what it read: the error of a statement sent with the query in front can quote the query. */
describe('a database error after wrapping never carries the text of the dataset query', () => {
  const DB_ERROR = `invalid input syntax for type integer: "${MARKER}"`;
  const failing = () => fakeWarehouse({ validateQuery: jest.fn().mockResolvedValue({ data: { ok: false, error: DB_ERROR }, timings }) });

  it.each(['simple', 'analytical'] as const)('%s tier keeps it out of prompts, events, stored metadata and logs', async (route) => {
    const run = await answer({ route, inner: failing() });
    const leaked = Object.entries({
      prompts: run.tracer.getTraces().map((t) => t.promptMessages),
      events: run.events,
      state: run.state,
      logs: logged,
    })
      .filter(([, value]) => JSON.stringify(value)?.includes(MARKER))
      .map(([where]) => where);
    expect(leaked).toEqual([]);
  });

  it('verified query validation, answer review and own-ontology benchmark do not return it', async () => {
    const model = modelWith(QUERY);
    const statement = 'SELECT COUNT(*) AS n FROM big_customers';
    const verified: any = Object.create(VerifiedQueriesService.prototype);
    verified.discoveryService = failing();
    const review: any = new AnswerReviewService({} as any, failing() as any, {} as any);
    const benchmark = await runReadOnlyQuery(
      withQueryDatasets(failing(), new QueryDatasets(model, SOURCES)),
      { connectionId: 'conn-1', databaseName: 'db' },
      statement,
      100,
    );
    const returned = {
      verifiedQuery: await verified.runValidation({ connectionId: 'conn-1', databaseName: 'db', dbType: 'postgresql' }, statement, { model, sources: SOURCES }),
      answerReview: await review.checkSql({ model, sources: SOURCES }, statement),
      benchmarkTrial: benchmark,
    };
    expect(Object.entries(returned).filter(([, v]) => JSON.stringify(v).includes(MARKER)).map(([k]) => k)).toEqual([]);
  });
});

describe('joins and tables behind a query dataset', () => {
  const step = {
    stepId: 1,
    strategy: 'sql',
    datasets: ['orders', 'big_customers'],
    bridgeDatasets: [],
    status: 'ok',
    tree: { datasets: ['orders', 'big_customers'], bridgeDatasets: [], edges: [EDGE] },
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
  } as unknown as GroundedStep;
  const joinPlan: JoinPlanArtifact = { version: 2, relevantDatasets: DATASETS as any, joinPaths: [], notes: '', steps: [step] };
  const joins = (sql: string) =>
    checkAllQueryJoins(
      [
        {
          stepId: 1,
          description: 's',
          fullSql: sql,
          expectedColumns: [],
          notes: '',
          relationshipsUsed: ['orders_customer'],
          datasetsUsed: ['orders', 'big_customers'],
          measureDatasets: ['orders'],
          groupByColumns: [],
        } as QuerySpec,
      ],
      joinPlan,
      { dialect: 'postgresql' },
    );

  it('a join of the dataset to a table with no declared relationship for it is refused', () => {
    expect(joins(GOOD_SQL)).toEqual([]);
    expect(joins('SELECT 1 FROM public.orders o JOIN big_customers b ON o.order_id = b.customer_id')).not.toEqual([]);
    expect(joins('SELECT 1 FROM public.orders o CROSS JOIN big_customers b')).not.toEqual([]);
  });

  it.each([
    ['in a subquery', 'SELECT 1 FROM public.orders o WHERE o.customer_id IN (SELECT customer_id FROM sales.customers_raw)'],
    ['in a CTE', 'WITH x AS (SELECT * FROM sales.customers_raw) SELECT * FROM x'],
    ['quoted', 'SELECT * FROM "sales"."customers_raw"'],
    ['with the database', 'SELECT * FROM db.sales.customers_raw'],
  ])('a read of the table behind the dataset %s is a violation, in the join check and the simple tier', (_case, sql) => {
    expect(joins(sql).join('\n')).toContain('which is not a dataset');
    expect(findInlinedQueryTables(sql, DATASETS as any)).toHaveLength(1);
  });

  it('a graph answer that reads the table behind the dataset sends nothing for the simple tier', async () => {
    const sql = 'SELECT c.state FROM sales.customers_raw c';
    const run = await answer({ route: 'simple', sql });
    for (const call of run.inner.executeQuery.mock.calls) expect(call[1]).not.toContain('FROM sales.customers_raw c');
  });

  // The query reads public.customers_raw: with `public` on the search path the bare name is that table
  it('a read of the table behind the dataset written without its schema is a violation', () => {
    const datasets = [DATASETS[0], { ...DATASETS[1], sourceTables: ['db.public.customers_raw'] }];
    const sql = 'SELECT state FROM customers_raw';
    expect(findInlinedQueryTables(sql, datasets as any)).toHaveLength(1);
  });

  describe('the name of a query dataset with a schema in front is a table, not the dataset', () => {
    it.each([
      ['alone', 'SELECT b.state FROM public.big_customers b'],
      ['joined', 'SELECT b.state, SUM(o.amount) FROM public.orders o JOIN public.big_customers b ON o.customer_id = b.customer_id GROUP BY b.state'],
    ])('%s: the join check and the simple tier name it as no dataset', (_case, sql) => {
      expect(joins(sql).join('\n')).toContain('the SQL reads the table public.big_customers, which is not a dataset');
      const simple = findInlinedQueryTables(sql, DATASETS as any);
      expect(simple).toHaveLength(1);
      expect(simple[0]).toContain('The dataset big_customers is read by its own name alone');
    });

    it('the plain name, and a model of tables only, get no such violation', () => {
      expect(findInlinedQueryTables('SELECT b.state FROM big_customers b', DATASETS as any)).toEqual([]);
      const tables = DATASETS.filter((d: any) => d.sourceKind !== 'query');
      expect(findInlinedQueryTables('SELECT b.state FROM public.big_customers b', tables as any)).toEqual([]);
    });
  });
});

describe('a model without a query dataset', () => {
  it('is sent byte for byte, and its errors come back as they are (#736)', async () => {
    const inner = fakeWarehouse();
    const model = { semantic_model: [{ name: 'shop', datasets: [{ name: 'orders', source: 'db.public.orders', fields: [] }] }] };
    const wrapped = withQueryDatasets(inner, new QueryDatasets(model, SOURCES));
    const sql = 'SELECT  o.id -- the id\n FROM public.orders o ;';
    await wrapped.executeQuery(SOURCES[0].connectionId, sql, 5);
    expect((inner.executeQuery as jest.Mock).mock.calls.at(-1)!.slice(0, 2)).toEqual([SOURCES[0].connectionId, sql]);
    const own = new Error('column o.idd does not exist');
    (inner.executeQuery as jest.Mock).mockRejectedValueOnce(own);
    await expect(wrapped.executeQuery(SOURCES[0].connectionId, sql, 5)).rejects.toBe(own);
  });

  it('with a query dataset, a statement that does not name it is sent byte for byte', () => {
    const datasets = new QueryDatasets(modelWith(QUERY), SOURCES);
    for (const sql of ['SELECT 1', '  SELECT * FROM public.orders ;  ', '-- c\nWITH a AS (SELECT 1 AS x) SELECT * FROM a -- end']) {
      expect(datasets.expand(sql, { connectionId: 'conn-1', databaseName: 'db' })).toEqual({ ok: true, sql, datasets: [] });
    }
  });

  // Until the second fix round both were pinned as sent byte for byte; such a model now sends only what it reads as datasets
  it('with a query dataset, its name with a schema in front, a table that is no dataset and a text that is no statement are refused', () => {
    const datasets = new QueryDatasets(modelWith(QUERY), SOURCES);
    const at = { connectionId: 'conn-1', databaseName: 'db' };
    expect(datasets.expand('SELECT * FROM public.big_customers', at)).toMatchObject({ ok: false, code: 'DATASET_REFERENCE_NOT_SUPPORTED', repairable: true });
    expect(datasets.expand('SELECT * FROM public.no_dataset', at)).toMatchObject({ ok: false, code: 'TABLE_NOT_A_DATASET', repairable: true });
    expect(datasets.expand('SELEC nonsense', at)).toMatchObject({ ok: false, code: 'STATEMENT_NOT_READ', repairable: true });
  });
});

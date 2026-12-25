/**
 * DA2.13 (#121) — fast path: router plus simple tier.
 *
 * Runs the real graph with real nodes and the real tracer. Only the LLM, the
 * warehouse (DiscoveryService), the join path resolver and Neo4j are mocked.
 * LLM calls are counted from the tracer's purposes.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import type { RouterOutput, RouterQuery } from '../types';

// ─── Ontology: orders (many) → customers (one) ───

const EDGE = {
  relationshipName: 'orders_customer',
  fromDataset: 'orders',
  toDataset: 'customers',
  fromColumns: ['customer_id'],
  toColumns: ['customer_id'],
};
const DATASETS = [
  {
    name: 'orders',
    source: 'shop.orders',
    description: 'Orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n  - name: shipping_cost\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
];

const GOOD_SQL =
  'SELECT c."state", SUM(o."amount") AS "revenue" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."state"';

function query(overrides: Partial<RouterQuery> = {}): RouterQuery {
  return {
    sql: GOOD_SQL,
    description: 'Revenue by customer state',
    datasetsUsed: ['orders', 'customers'],
    relationshipsUsed: ['orders_customer'],
    measureDatasets: ['orders'],
    groupByColumns: ['state'],
    expectedColumns: ['state', 'revenue'],
    reconcileSql: null,
    chart: { type: 'bar', x: 'state', y: ['revenue'], title: 'Revenue by state' },
    assumptions: ['All order statuses'],
    timeWindow: null,
    filters: [],
    ...overrides,
  };
}

function routerOutput(overrides: Partial<RouterOutput> = {}): RouterOutput {
  return {
    route: 'simple',
    intent: 'Revenue by state',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: query(),
    ...overrides,
  };
}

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
      datasets: ['orders', 'customers'],
      expectedOutput: 'state, revenue',
      chartType: null,
      measureDatasets: ['orders'],
      groupByDatasets: ['customers'],
    },
  ],
};

const SQL_BUILDER_QUERIES = {
  queries: [
    {
      stepId: 1,
      description: 'Revenue by state',
      fullSql: GOOD_SQL,
      expectedColumns: ['state', 'revenue'],
      notes: '',
      chart: null,
      relationshipsUsed: ['orders_customer'],
      datasetsUsed: ['orders', 'customers'],
      measureDatasets: ['orders'],
      groupByColumns: ['state'],
      reconcileSql: null,
    },
  ],
};

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

/**
 * One mock model for every phase. Structured calls answer by schema name;
 * plain calls (Explainer) return a narrative.
 */
function buildLlm(answers: {
  route?: RouterOutput | (() => RouterOutput | null) | null;
  repairs?: Array<RouterQuery | null>;
  /** How many Router replies are cut at the output limit, from the first (DA6.2, #846). */
  cutRoutes?: number;
}) {
  let cutRoutes = answers.cutRoutes ?? 0;
  const repairs = [...(answers.repairs ?? [])];
  const structured = (name: string) => ({
    invoke: jest.fn(async () => {
      switch (name) {
        case 'route_question': {
          const r = typeof answers.route === 'function' ? answers.route() : answers.route;
          if (cutRoutes-- > 0) return { parsed: r ?? null, raw: { ...raw, response_metadata: { finish_reason: 'length' } } };
          return { parsed: r ?? null, raw };
        }
        case 'repair_query':
          return { parsed: repairs.shift() ?? null, raw };
        case 'create_plan':
          return { parsed: PLAN, raw };
        case 'generate_queries':
          return { parsed: SQL_BUILDER_QUERIES, raw };
        default:
          throw new Error(`unexpected structured call ${name}`);
      }
    }),
  });
  return {
    withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => structured(opts.name)),
    invoke: jest.fn(async () => ({ content: 'Texas leads revenue.', ...raw })),
    bindTools: jest.fn(),
  };
}

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function buildDeps(llm: any, discovery: Partial<{ validateQuery: jest.Mock; executeQuery: jest.Mock }> = {}, fastPath = true) {
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = {
    validateQuery: discovery.validateQuery ?? jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery:
      discovery.executeQuery ??
      jest.fn().mockResolvedValue({
        data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false },
        timings,
      }),
  };
  const joinPathResolver = {
    getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'customers'], edges: [EDGE] }),
    resolve: jest.fn().mockResolvedValue({
      status: 'ok',
      tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] },
    }),
  };
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver,
    discoveryService,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath,
  });
  return { graph, tracer, emit, discoveryService, joinPathResolver };
}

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
  relevantDatasets: ['orders', 'customers'],
  relevantDatasetDetails: DATASETS,
  contextPack: {
    datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
    relationships: [EDGE],
    verifiedExamples: [],
  } as any,
  ontologyDatasetNames: ['orders', 'customers'],
  userPreferences: [],
  clarificationRound: 0,
};

const purposes = (tracer: DataAgentTracer) => tracer.getTraces().map((t) => t.purpose);

describe('Fast path (DA2.13)', () => {
  it('answers a simple question with exactly 2 LLM calls: route and explain', async () => {
    const { graph, tracer, discoveryService } = buildDeps(buildLlm({ route: routerOutput() }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing).toMatchObject({ fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 0 });
    // One dry run (validate phase); the Executor does not dry-run again
    expect(discoveryService.validateQuery).toHaveBeenCalledTimes(1);
    expect(discoveryService.executeQuery).toHaveBeenCalledTimes(1);
    expect(state.querySpecs?.[0]).toMatchObject({ fullSql: GOOD_SQL, dryRunPassed: true, groupByColumns: ['state'] });
    // Minimal plan and join plan for lineage, Insights and stored rendering
    expect(state.plan).toMatchObject({ complexity: 'simple', steps: [{ id: 1, strategy: 'sql', datasets: ['orders', 'customers'] }] });
    expect(state.joinPlan?.steps?.[0]).toMatchObject({ status: 'ok', relationshipsUsed: ['orders_customer'] });
    expect(state.explainerOutput?.dataLineage.joins).toEqual([
      { from: 'orders', to: 'customers', on: 'customer_id = customer_id' },
    ]);
    expect(state.stepResults?.[0].chartSpec?.type).toBe('bar');
    // Code checks ran (DA2.8) without an LLM verification call
    expect(state.verificationReport).toMatchObject({ status: 'passed' });
    expect(state.verificationReport?.checks.map((c) => c.name)).toContain('grain');
  });

  it('a join check failure triggers one repair: 3 LLM calls', async () => {
    const { graph, tracer, emit } = buildDeps(
      buildLlm({ route: routerOutput({ query: query({ relationshipsUsed: ['orders_to_customers'] }) }), repairs: [query()] }),
    );
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 1, escalated: false });
    expect(state.routing?.violations?.[0]).toContain('"orders_to_customers" is not declared');
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'simple_check_failed', attempt: 1 }));
    expect(state.explainerOutput?.caveats.join(' ')).toContain('repaired automatically');
  });

  it('a column check failure that the repair does not fix escalates once to the analytical tier', async () => {
    const bad = query({ sql: GOOD_SQL.replace('"amount"', '"total_amount"') });
    const { graph, tracer, emit } = buildDeps(buildLlm({ route: routerOutput({ query: bad }), repairs: [bad] }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'plan_generation', 'query_generation', 'narrative']);
    expect(state.routing).toMatchObject({ route: 'simple', tier: 'analytical', escalated: true, repairs: 1 });
    expect(state.routing?.escalationReason).toContain('"total_amount"');
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'route_escalated', phase: 'validate' }));
    expect(state.explainerOutput?.caveats.join(' ')).toContain('multi-step pipeline');
  });

  it('the Planner receives the diagnosis when the question escalates', async () => {
    const bad = query({ sql: GOOD_SQL.replace('"amount"', '"total_amount"') });
    const llm = buildLlm({ route: routerOutput({ query: bad }), repairs: [null] });
    const { graph, tracer } = buildDeps(llm);
    await graph.invoke(INPUT);
    const planTrace = tracer.getTraces().find((t) => t.purpose === 'plan_generation')!;
    expect(planTrace.promptMessages[0].content).toContain('Escalated from the Fast Path');
    expect(planTrace.promptMessages[0].content).toContain('"total_amount"');
  });

  it('a fan-out without pre-aggregation fails the check; a repair with reconcileSql passes', async () => {
    // Summing a customers column after joining to orders: one-to-many from customers
    const fanOut = query({ measureDatasets: ['customers'], reconcileSql: null });
    const reconcileSql = 'SELECT SUM("amount") AS "revenue" FROM shop.customers';
    const fixed = query({ measureDatasets: ['customers'], reconcileSql });
    // The Executor runs the reconcile query (DA2.8); its total matches the result (100 + 80)
    const executeQuery = jest.fn(async (_conn: string, sql: string) =>
      sql === reconcileSql
        ? { data: { rowCount: 1, columns: ['revenue'], rows: [[180]], truncated: false }, timings }
        : { data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false }, timings },
    );
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput({ query: fanOut }), repairs: [fixed] }), { executeQuery });
    const state = await graph.invoke(INPUT);

    expect(state.routing?.violations?.[0]).toContain('Fan-out (fan_out)');
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 1, fanOut: 'fan_out' });
    expect(state.querySpecs?.[0].reconcileSql).toBe(reconcileSql);
    expect(executeQuery).toHaveBeenCalledWith('conn-1', reconcileSql, 2, 'db');
    expect(state.verificationReport?.checks.find((c) => c.name === 'fan_out_reconcile')).toMatchObject({ outcome: 'ok' });
    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
  });

  it('a failed dry run triggers one repair with the warehouse error', async () => {
    const validateQuery = jest
      .fn()
      .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at or near "GROUP"' }, timings })
      .mockResolvedValue({ data: { ok: true }, timings });
    const llm = buildLlm({ route: routerOutput(), repairs: [query()] });
    const { graph, tracer } = buildDeps(llm, { validateQuery });
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
    expect(state.routing?.violations?.[0]).toContain('dry run failed: syntax error');
    const repairPrompt = tracer.getTraces()[1].promptMessages.map((m) => m.content).join('\n');
    expect(repairPrompt).toContain('syntax error at or near "GROUP"');
  });

  it('a failed code check after execution (grain) is revised once by the SQL Builder', async () => {
    const executeQuery = jest
      .fn()
      .mockResolvedValueOnce({ data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['TX', 80]], truncated: false }, timings })
      .mockResolvedValue({ data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false }, timings });
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput() }), { executeQuery });
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'query_generation', 'narrative']);
    expect(state.revisionCount).toBe(1);
    expect(state.routing?.tier).toBe('simple');
    expect(state.verificationReport?.status).toBe('passed');
  });

  it('analytical questions run the full pipeline', async () => {
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput({ route: 'analytical', query: null }) }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'plan_generation', 'query_generation', 'narrative']);
    expect(state.routing).toMatchObject({ route: 'analytical', tier: 'analytical', escalated: false });
    expect(state.joinPlan?.steps?.[0].stepId).toBe(1);
  });

  it('conversational questions take 2 LLM calls and query nothing', async () => {
    const { graph, tracer, discoveryService } = buildDeps(
      buildLlm({ route: routerOutput({ route: 'conversational', query: null }) }),
    );
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'conversational_narrative']);
    expect(state.plan?.complexity).toBe('conversational');
    expect(discoveryService.executeQuery).not.toHaveBeenCalled();
  });

  it('clarification stops after the router with the questions', async () => {
    const questions = [{ question: 'Gross or net revenue?', assumption: 'Gross' }];
    const { graph, tracer } = buildDeps(
      buildLlm({ route: routerOutput({ route: 'clarify', query: null, clarificationQuestions: questions }) }),
    );
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route']);
    expect(state.plan).toMatchObject({ shouldClarify: true, clarificationQuestions: questions });
    expect(state.routing?.tier).toBe('clarify');
  });

  it('at the clarification round limit the router proceeds with its query', async () => {
    const questions = [{ question: 'Gross or net revenue?', assumption: 'Gross' }];
    const { graph, tracer } = buildDeps(
      buildLlm({ route: routerOutput({ route: 'clarify', clarificationQuestions: questions }) }),
    );
    const state = await graph.invoke({ ...INPUT, clarificationRound: 3 });

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.plan?.shouldClarify).toBe(false);
    expect(state.plan?.ambiguities).toEqual(expect.arrayContaining(questions));
  });

  it('a router failure (after its retry) escalates to the Planner', async () => {
    const { graph, tracer } = buildDeps(buildLlm({ route: null }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer).slice(0, 3)).toEqual(['route', 'route_retry', 'plan_generation']);
    expect(state.routing).toMatchObject({ route: null, tier: 'analytical', escalated: true });
  });

  it('a router reply cut at the output limit is asked for once more, and the second reply is used (DA6.2, #846)', async () => {
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput(), cutRoutes: 1 }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(tracer.getTraces()[0]).toMatchObject({ attempts: 2, promptTokens: 20, completionTokens: 10 });
    expect(state.routing).toMatchObject({ route: 'simple', tier: 'simple', escalated: false });
  });

  it('a router reply cut twice escalates to the Planner, with no third request', async () => {
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput(), cutRoutes: 9 }));
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer).slice(0, 2)).toEqual(['route', 'plan_generation']);
    expect(tracer.getTraces()[0]).toMatchObject({ attempts: 2, outputLimit: true, error: expect.any(String) });
    expect(state.routing).toMatchObject({ route: null, tier: 'analytical', escalated: true });
  });

  it('with the setting off the Planner is the entry point and no router call is made', async () => {
    const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput() }), {}, false);
    const state = await graph.invoke(INPUT);

    expect(purposes(tracer)).toEqual(['plan_generation', 'query_generation', 'narrative']);
    // #853: the Planner records what its date guard found
    expect(state.routing).toMatchObject({ fastPath: false, route: null, tier: 'analytical', ambiguousDate: { checked: true, clarified: false } });
  });
});

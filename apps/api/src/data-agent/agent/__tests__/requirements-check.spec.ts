/**
 * DA3.3 (#170) — the question's explicit requirements against the SQL.
 *
 * Runs the real graph with real nodes and the real tracer. Only the LLM, the
 * warehouse, the join path resolver and Neo4j are mocked. LLM calls are
 * counted from the tracer's purposes.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import {
  RouterOutputSchema,
  RouterOutputWithConceptsAndInformationSchema,
  RouterOutputWithConceptsSchema,
  routerOutputSchemaFor,
} from '../nodes/router.node';
import { planOutputSchemaFor } from '../nodes/planner.node';
import { DEFAULT_GUARD_SETTINGS, GuardSettings } from '../../../common/schemas/settings.schema';
import type { QuestionRequirement, RouterOutput, RouterQuery } from '../types';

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
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n  - name: order_date\n',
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
const YEAR_SQL = GOOD_SQL.replace('GROUP BY', 'WHERE EXTRACT(YEAR FROM o."order_date") = 2024 GROUP BY');
const TOP_SQL = `${GOOD_SQL} ORDER BY "revenue" DESC LIMIT 5`;

const QUESTION = 'Revenue by customer state in 2024';
const YEAR: QuestionRequirement = { kind: 'year', phrase: 'in 2024', value: '2024' };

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
    chart: null,
    assumptions: [],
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

function plan(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

function specs(sql: string, overrides: Record<string, unknown> = {}) {
  return {
    queries: [
      {
        stepId: 1,
        description: 'Revenue by state',
        fullSql: sql,
        expectedColumns: ['state', 'revenue'],
        notes: '',
        chart: null,
        relationshipsUsed: ['orders_customer'],
        datasetsUsed: ['orders', 'customers'],
        measureDatasets: ['orders'],
        groupByColumns: ['state'],
        reconcileSql: null,
        ...overrides,
      },
    ],
  };
}

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

function buildLlm(answers: {
  route: RouterOutput;
  repairs?: Array<RouterQuery | null>;
  plan?: Record<string, unknown>;
  queries?: Array<Record<string, unknown>>;
}) {
  const repairs = [...(answers.repairs ?? [])];
  const queries = [...(answers.queries ?? [specs(GOOD_SQL)])];
  const schemas: Record<string, any> = {};
  const prompts: Record<string, string[]> = {};
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      (prompts[name] ??= []).push(messages.map((m) => String(m.content ?? '')).join('\n'));
      switch (name) {
        case 'route_question':
          return { parsed: answers.route, raw };
        case 'repair_query':
          return { parsed: repairs.shift() ?? null, raw };
        case 'create_plan':
          return { parsed: answers.plan ?? plan(), raw };
        case 'generate_queries':
          return { parsed: queries.length > 1 ? queries.shift() : queries[0], raw };
        default:
          throw new Error(`unexpected structured call ${name}`);
      }
    }),
  });
  return {
    schemas,
    prompts,
    withStructuredOutput: jest.fn((schema: unknown, opts: { name: string }) => {
      schemas[opts.name] = schema;
      return structured(opts.name);
    }),
    invoke: jest.fn(async () => ({ content: 'Texas leads revenue.', ...raw })),
    bindTools: jest.fn(),
  };
}

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function guards(requirementsCheck: boolean | undefined): GuardSettings | undefined {
  if (requirementsCheck === undefined) return undefined;
  return { ...DEFAULT_GUARD_SETTINGS, requirementsCheck: { enabled: requirementsCheck } };
}

function run(llm: any, requirementsCheck: boolean | undefined, question = QUESTION) {
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn().mockResolvedValue({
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
    fastPath: true,
    ...(guards(requirementsCheck) ? { guards: guards(requirementsCheck) } : {}),
  });
  const input = {
    userQuestion: question,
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
      valueMatches: [],
    } as any,
    ontologyDatasetNames: ['orders', 'customers'],
    userPreferences: [],
    clarificationRound: 0,
  };
  return { invoke: () => graph.invoke(input), tracer, emit };
}

const purposes = (tracer: DataAgentTracer) => tracer.getTraces().map((t) => t.purpose);

describe('Requirements check (DA3.3), simple tier', () => {
  it('a simple question whose query meets its requirements makes no additional LLM call', async () => {
    const llm = buildLlm({ route: routerOutput({ query: query({ sql: YEAR_SQL }), requirements: [YEAR] }) });
    const { invoke, tracer } = run(llm, true);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 0 });
    expect(state.requirementsReport).toEqual({
      extracted: 1,
      dropped: 0,
      checked: [{ kind: 'year', phrase: 'in 2024', value: '2024', outcome: 'met' }],
      sentBack: false,
    });
    expect(state.explainerOutput?.caveats.join(' ')).not.toContain('the query does not filter');
    // The extraction rides in the router call: schema and prompt
    expect(Object.keys(llm.schemas.route_question.shape)).toContain('requirements');
    expect(llm.prompts.route_question[0]).toContain('## Explicit Requirements');
  });

  it('a query missing a stated year is repaired once with the unmet requirement', async () => {
    const llm = buildLlm({
      route: routerOutput({ requirements: [YEAR] }),
      repairs: [query({ sql: YEAR_SQL })],
    });
    const { invoke, tracer } = run(llm, true);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
    expect(llm.prompts.repair_query[0]).toContain('The question asks for 2024 ("in 2024"); the query does not filter on that year.');
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 1, escalated: false });
    expect(state.querySpecs?.[0].fullSql).toBe(YEAR_SQL);
    expect(state.requirementsReport).toMatchObject({ sentBack: true, checked: [{ kind: 'year', outcome: 'met' }] });
  });

  it('the same unmet requirement on the repaired query is accepted with a caveat, with no third call', async () => {
    const llm = buildLlm({ route: routerOutput({ requirements: [YEAR] }), repairs: [query()] });
    const { invoke, tracer } = run(llm, true);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 1, escalated: false });
    expect(state.querySpecs?.[0].fullSql).toBe(GOOD_SQL);
    expect(state.requirementsReport).toMatchObject({ sentBack: true, checked: [{ kind: 'year', outcome: 'unmet' }] });
    expect(state.explainerOutput?.caveats).toContain(
      'The question asks for 2024 ("in 2024"); the query does not filter on that year.',
    );
  });

  it('when the repair was spent on another violation, an unmet requirement is a caveat, not an escalation', async () => {
    // The router's query meets the year but uses an undeclared relationship; the repair drops the year.
    const llm = buildLlm({
      route: routerOutput({ query: query({ sql: YEAR_SQL, relationshipsUsed: ['orders_to_customers'] }), requirements: [YEAR] }),
      repairs: [query()],
    });
    const { invoke, tracer } = run(llm, true);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'simple_query_repair', 'narrative']);
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 1, escalated: false });
    expect(state.requirementsReport).toMatchObject({ sentBack: false, checked: [{ outcome: 'unmet' }] });
    expect(state.explainerOutput?.caveats.join(' ')).toContain('the query does not filter on that year');
  });

  it('requirements not grounded in the question are dropped and counted', async () => {
    const llm = buildLlm({
      route: routerOutput({
        requirements: [
          { kind: 'year', phrase: 'in 2023', value: '2023' },
          { kind: 'top_n', phrase: 'Revenue by customer state', value: '5' },
        ],
      }),
    });
    const { invoke, tracer } = run(llm, true);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.requirementsReport).toEqual({ extracted: 2, dropped: 2, checked: [], sentBack: false });
  });
});

describe('Requirements check (DA3.3), analytical tier', () => {
  const TOP_QUESTION = 'Top 5 states by revenue';
  const TOP = { kind: 'top_n', phrase: 'Top 5', value: '5' };

  it('an unmet requirement is the input to the SQL Builder regeneration', async () => {
    const llm = buildLlm({
      route: routerOutput({ route: 'analytical', query: null }),
      plan: plan({ requirements: [TOP] }),
      queries: [specs(GOOD_SQL), specs(TOP_SQL)],
    });
    const { invoke, tracer } = run(llm, true, TOP_QUESTION);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'plan_generation', 'query_generation', 'query_generation_requirements_retry', 'narrative']);
    expect(llm.prompts.generate_queries[1]).toContain('do not do what the question explicitly states');
    expect(llm.prompts.generate_queries[1]).toContain('the query does not limit the result to 5 rows');
    expect(state.querySpecs?.[0].fullSql).toBe(TOP_SQL);
    expect(state.requirementsReport).toMatchObject({ sentBack: true, checked: [{ kind: 'top_n', outcome: 'met' }] });
    expect(Object.keys(llm.schemas.create_plan.shape)).toContain('requirements');
  });

  it('the same query submitted again is accepted with a caveat', async () => {
    const llm = buildLlm({
      route: routerOutput({ route: 'analytical', query: null }),
      plan: plan({ requirements: [TOP] }),
      queries: [specs(GOOD_SQL)],
    });
    const { invoke, tracer } = run(llm, true, TOP_QUESTION);
    const state = await invoke();

    expect(purposes(tracer)).toEqual(['route', 'plan_generation', 'query_generation', 'query_generation_requirements_retry', 'narrative']);
    expect(state.cannotAnswer).toBeNull();
    expect(state.explainerOutput?.caveats).toContain(
      'The question asks for the top 5 ("Top 5"); the query does not limit the result to 5 rows.',
    );
  });

  it('a regeneration for requirements that breaks the join check keeps the original queries', async () => {
    const llm = buildLlm({
      route: routerOutput({ route: 'analytical', query: null }),
      plan: plan({ requirements: [TOP] }),
      queries: [specs(GOOD_SQL), specs(TOP_SQL, { relationshipsUsed: ['made_up'] })],
    });
    const { invoke } = run(llm, true, TOP_QUESTION);
    const state = await invoke();

    expect(state.cannotAnswer).toBeNull();
    expect(state.querySpecs?.[0].fullSql).toBe(GOOD_SQL);
    expect(state.requirementsReport).toMatchObject({ checked: [{ outcome: 'unmet' }] });
  });
});

describe('Requirements check (DA3.3), setting off', () => {
  it('is off by default', () => {
    expect(DEFAULT_GUARD_SETTINGS.requirementsCheck.enabled).toBe(false);
  });

  it('keeps the schemas exactly as before', () => {
    // The information route (DA3.6) also changes the schemas; it stays off here so only this guard varies
    expect(routerOutputSchemaFor({ conceptCoverage: false, requirementsCheck: false, information: false })).toBe(RouterOutputSchema);
    expect(routerOutputSchemaFor({ conceptCoverage: true, requirementsCheck: false, information: false })).toBe(RouterOutputWithConceptsSchema);
    expect(Object.keys(planOutputSchemaFor({ conceptCoverage: true, requirementsCheck: false }).shape)).not.toContain('requirements');
    expect(Object.keys(routerOutputSchemaFor({ conceptCoverage: true, requirementsCheck: true }).shape)).toEqual(expect.arrayContaining(['requiredConcepts', 'requirements']));
  });

  it.each([
    ['explicitly off', false],
    ['absent (defaults)', undefined],
  ])('%s: prompts, outputs and call counts are unchanged', async (_label, setting) => {
    // The router reports a requirement the query does not meet; with the guard off nothing reads it.
    const simple = buildLlm({ route: routerOutput({ requirements: [YEAR] }) });
    const s = run(simple, setting as boolean | undefined);
    const state = await s.invoke();
    expect(purposes(s.tracer)).toEqual(['route', 'narrative']);
    // The other guards keep their defaults: concept coverage (DA3.1) and the information route (DA3.6) on
    expect(simple.schemas.route_question).toBe(RouterOutputWithConceptsAndInformationSchema);
    expect(simple.prompts.route_question[0]).not.toContain('Explicit Requirements');
    expect(state.questionRequirements).toBeNull();
    expect(state.requirementsReport).toBeNull();
    expect(state.routing).toMatchObject({ tier: 'simple', repairs: 0 });
    expect(state.explainerOutput?.caveats.join(' ')).not.toContain('the query does not filter');

    const analytical = buildLlm({
      route: routerOutput({ route: 'analytical', query: null }),
      plan: plan({ requirements: [{ kind: 'top_n', phrase: 'Top 5', value: '5' }] }),
    });
    const a = run(analytical, setting as boolean | undefined, 'Top 5 states by revenue');
    const aState = await a.invoke();
    expect(purposes(a.tracer)).toEqual(['route', 'plan_generation', 'query_generation', 'narrative']);
    expect(Object.keys(analytical.schemas.create_plan.shape)).not.toContain('requirements');
    expect(analytical.prompts.create_plan[0]).not.toContain('Explicit Requirements');
    expect(aState.requirementsReport).toBeNull();
  });
});

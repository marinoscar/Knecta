/**
 * #147 — ask which date field (or join) to use when a question does not say.
 *
 * Unit tests of the guard (`utils/ambiguous-date.ts`) and the real fast-path
 * graph with the router's answer mocked: an ambiguous time question routes to
 * `clarify` with no extra LLM call; a saved preference, the question itself or
 * the previous turn resolves it; with the guard off nothing changes.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { buildResultCaveats } from '../utils/result-caveats';
import { checkAmbiguousDate, hasTimeIntent, stem, AmbiguousDateInput } from '../utils/ambiguous-date';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';
import type { RouterOutput, RouterQuery } from '../types';

// ─── Ontology: orders (two dates) → calendar by order date or by ship date; orders → stores ───

const ORDERS_YAML = `name: orders
label: orders
ai_context:
  synonyms: [purchases]
fields:
  - name: order_id
  - name: store_id
  - name: order_date
    label: order date
    description: Date the order was placed.
    dimension: { is_time: true }
    ai_context: { synonyms: [purchase date] }
  - name: ship_date
    label: ship date
    description: Date the order was shipped; null for cancelled orders.
    dimension: { is_time: true }
  - name: updated_at
    ai_context: { data_type: timestamp with time zone }
  - name: amount
`;
const CALENDAR_YAML = `name: dim_date
fields:
  - name: date_key
    dimension: { is_time: true }
  - name: day_name
  - name: month_number
`;
const STORES_YAML = `name: stores
fields:
  - name: store_id
  - name: store_name
  - name: opened_date
    description: Date the store opened.
    dimension: { is_time: true }
`;
const DATASETS = [
  { name: 'orders', source: 'shop.orders', description: 'Orders', yaml: ORDERS_YAML },
  { name: 'dim_date', source: 'shop.dim_date', description: 'Calendar', yaml: CALENDAR_YAML },
  { name: 'stores', source: 'shop.stores', description: 'Stores', yaml: STORES_YAML },
];
const EDGES = [
  { relationshipName: 'orders_to_order_date', fromDataset: 'orders', toDataset: 'dim_date', fromColumns: ['order_date'], toColumns: ['date_key'], aiContext: 'Joins the order date to the calendar.' },
  { relationshipName: 'orders_to_ship_date', fromDataset: 'orders', toDataset: 'dim_date', fromColumns: ['ship_date'], toColumns: ['date_key'], aiContext: 'Joins the ship date to the calendar.' },
  { relationshipName: 'orders_to_stores', fromDataset: 'orders', toDataset: 'stores', fromColumns: ['store_id'], toColumns: ['store_id'] },
];

const MONTHLY_SQL =
  'SELECT DATE_TRUNC(\'month\', o."order_date") AS "month", COUNT(*) AS "orders" FROM shop.orders o GROUP BY 1 ORDER BY 1';

function query(overrides: Partial<RouterQuery> = {}): RouterQuery {
  return {
    sql: MONTHLY_SQL,
    description: 'Orders per month',
    datasetsUsed: ['orders'],
    relationshipsUsed: [],
    measureDatasets: ['orders'],
    groupByColumns: ['month'],
    expectedColumns: ['month', 'orders'],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
    ...overrides,
  };
}

function input(overrides: Partial<AmbiguousDateInput> = {}): AmbiguousDateInput {
  return {
    question: 'Show me the number of orders per month.',
    query: query(),
    datasets: DATASETS,
    relationships: EDGES,
    preferences: [],
    previousSql: null,
    ...overrides,
  };
}

describe('checkAmbiguousDate (#147)', () => {
  it('a time question over two date fields with nothing naming one is ambiguous', () => {
    const { outcome, clarification } = checkAmbiguousDate(input());
    expect(outcome).toMatchObject({ checked: true, timeIntent: true, resolvedBy: null, assumed: 'orders.order_date' });
    // The technical updated_at column is dropped next to business dates
    expect(outcome.candidates).toEqual(['orders.order_date', 'orders.ship_date']);
    expect(clarification).toEqual({
      question:
        'Which date should the time grouping or filter use: order date (orders.order_date) or ship date (orders.ship_date)?',
      assumption: 'Use order date (orders.order_date).',
    });
  });

  it.each([
    ['the field label', 'Show me the number of orders per month by ship date.', ['orders.ship_date']],
    ['the column name', 'Orders per month using order_date', ['orders.order_date']],
    ['the event the field records', 'How many orders were placed per month?', ['orders.order_date']],
    ['an inflected event word', 'How many orders shipped each month?', ['orders.ship_date']],
    ['a synonym', 'Orders per month by purchase date', ['orders.order_date']],
  ])('a question naming the field by %s does not clarify', (_how, question, resolvedTo) => {
    const { outcome, clarification } = checkAmbiguousDate(input({ question: question as string }));
    expect(clarification).toBeNull();
    expect(outcome).toMatchObject({ resolvedBy: 'question', resolvedTo });
  });

  it('a saved preference resolves it', () => {
    const { outcome, clarification } = checkAmbiguousDate(
      input({ preferences: [{ key: 'Default date for orders', value: 'Use the ship date' }] }),
    );
    expect(clarification).toBeNull();
    expect(outcome).toMatchObject({ resolvedBy: 'preference', resolvedTo: ['orders.ship_date'] });
  });

  it('an auto-captured clarification preference resolves it by its value, not by its key that lists every candidate', () => {
    const { outcome } = checkAmbiguousDate(
      input({
        preferences: [
          {
            key: 'Which date should the time grouping or filter use: order date (orders.order_date) or ship date (orders.ship_date)?',
            value: 'Use ship date (orders.ship_date).',
          },
        ],
      }),
    );
    expect(outcome).toMatchObject({ resolvedBy: 'preference', resolvedTo: ['orders.ship_date'] });
  });

  it('an unrelated preference does not resolve it', () => {
    const { clarification } = checkAmbiguousDate(input({ preferences: [{ key: 'currency', value: 'USD' }] }));
    expect(clarification).not.toBeNull();
  });

  it('a follow-up resolves it from the previous turn\'s SQL', () => {
    const { outcome, clarification } = checkAmbiguousDate(
      input({ question: 'And for 2023?', previousSql: ['SELECT COUNT(*) FROM shop.orders WHERE ship_date >= DATE \'2024-01-01\''] }),
    );
    expect(clarification).toBeNull();
    expect(outcome).toMatchObject({ resolvedBy: 'previous_turn', resolvedTo: ['orders.ship_date'] });
  });

  it('a question without a time grouping or filter is not a date question', () => {
    const { outcome, clarification } = checkAmbiguousDate(input({ question: 'How many orders are there?' }));
    expect(outcome).toMatchObject({ timeIntent: false, candidates: [] });
    expect(clarification).toBeNull();
  });

  it('one date field needs no question', () => {
    const { outcome, clarification } = checkAmbiguousDate(
      input({
        question: 'How many stores opened per year?',
        query: query({ sql: 'SELECT 1', datasetsUsed: ['stores'], measureDatasets: ['stores'] }),
      }),
    );
    expect(outcome.candidates).toEqual(['stores.opened_date']);
    expect(clarification).toBeNull();
  });

  it('a date on a dimension reached from the fact is not a candidate while the fact has its own dates', () => {
    const { outcome } = checkAmbiguousDate(
      input({ query: query({ datasetsUsed: ['orders', 'stores'], relationshipsUsed: ['orders_to_stores'] }) }),
    );
    expect(outcome.candidates).toEqual(['orders.order_date', 'orders.ship_date']);
  });

  it('a calendar joined by one of two parallel relationships is an unresolved join alternative', () => {
    const { outcome, clarification } = checkAmbiguousDate(
      input({
        question: 'Which weekday has the highest sales?',
        query: query({
          sql: 'SELECT d.day_name, SUM(o.amount) FROM shop.orders o JOIN shop.dim_date d ON o.order_date = d.date_key GROUP BY 1',
          datasetsUsed: ['orders', 'dim_date'],
          relationshipsUsed: ['orders_to_order_date'],
        }),
      }),
    );
    // The calendar key is not a candidate: its meaning comes from the column that references it
    expect(outcome.candidates).toEqual(['orders.order_date', 'orders.ship_date']);
    expect(outcome.joinAlternatives).toEqual(['orders_to_order_date', 'orders_to_ship_date']);
    expect(clarification?.question).toContain('ship date (orders.ship_date)');
  });

  it('parallel join alternatives with no preference ask; a saved preference resolves them', () => {
    const yamlA = 'name: stores\nfields:\n  - name: store_id\n  - name: manager_id\n    description: Employee who manages the store.\n';
    const yamlB = 'name: employees\nfields:\n  - name: employee_id\n  - name: store_id\n    description: Store where the employee works.\n';
    const edges = [
      { relationshipName: 'stores_to_manager', fromDataset: 'stores', toDataset: 'employees', fromColumns: ['manager_id'], toColumns: ['employee_id'] },
      { relationshipName: 'employees_to_stores', fromDataset: 'employees', toDataset: 'stores', fromColumns: ['store_id'], toColumns: ['store_id'] },
    ];
    const base = input({
      question: 'List each store with its employee.',
      datasets: [
        { name: 'stores', yaml: yamlA },
        { name: 'employees', yaml: yamlB },
      ],
      relationships: edges,
      query: query({ sql: 'SELECT 1', datasetsUsed: ['stores', 'employees'], relationshipsUsed: ['employees_to_stores'], measureDatasets: [] }),
    });

    const unresolved = checkAmbiguousDate(base);
    expect(unresolved.outcome.joinAlternatives).toEqual(['stores_to_manager', 'employees_to_stores']);
    expect(unresolved.clarification?.question).toContain('more than one way');
    expect(unresolved.clarification?.assumption).toContain('employees.store_id = stores.store_id');

    const byPreference = checkAmbiguousDate({ ...base, preferences: [{ key: 'store employees', value: 'the store where the employee works' }] });
    expect(byPreference.clarification).toBeNull();
    expect(byPreference.outcome).toMatchObject({ resolvedBy: 'preference', resolvedTo: ['employees_to_stores'] });

    const byQuestion = checkAmbiguousDate({ ...base, question: 'Who manages each store?' });
    expect(byQuestion.clarification).toBeNull();
    expect(byQuestion.outcome).toMatchObject({ resolvedBy: 'question', resolvedTo: ['stores_to_manager'] });
  });

  it('only technical timestamps stay candidates when there is nothing else', () => {
    const yaml =
      'name: events\nfields:\n  - name: created_at\n    dimension: { is_time: true }\n  - name: updated_at\n    dimension: { is_time: true }\n';
    const { outcome } = checkAmbiguousDate(
      input({ datasets: [{ name: 'events', yaml }], relationships: [], query: query({ datasetsUsed: ['events'], measureDatasets: ['events'] }) }),
    );
    expect(outcome.candidates).toEqual(['events.created_at', 'events.updated_at']);
  });

  it('time intent and stemming helpers', () => {
    for (const q of ['orders per month', 'monthly revenue', 'sales in 2024', 'which weekday', 'last 30 days', 'revenue in Q3', 'trend of sales'])
      expect([q, hasTimeIntent(q)]).toEqual([q, true]);
    for (const q of ['how many stores are there', 'top 10 products by revenue', 'which store may close'])
      expect([q, hasTimeIntent(q)]).toEqual([q, false]);
    expect(stem('placed')).toBe(stem('place'));
    expect(stem('shipped')).toBe('ship');
    expect(stem('manages')).toBe(stem('manager'));
  });

  it('the round-limit caveat names the candidates and the choice', () => {
    const { outcome } = checkAmbiguousDate(input());
    const caveats = buildResultCaveats([], null, {
      fastPath: true,
      route: 'simple',
      tier: 'simple',
      escalated: false,
      repairs: 0,
      ambiguousDate: { ...outcome, roundLimitReached: true },
    });
    expect(caveats).toContain(
      'The question did not say which date field to use (orders.order_date, orders.ship_date); the answer uses orders.order_date.',
    );
  });
});

// ─── The fast-path graph ───

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

function routerOutput(overrides: Partial<RouterOutput> = {}): RouterOutput {
  return {
    route: 'simple',
    intent: 'Orders per month',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: query(),
    ...overrides,
  };
}

function buildLlm(route: RouterOutput) {
  return {
    withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => ({
      invoke: jest.fn(async () => {
        if (opts.name === 'route_question') return { parsed: route, raw };
        throw new Error(`unexpected structured call ${opts.name}`);
      }),
    })),
    invoke: jest.fn(async () => ({ content: 'Orders peaked in March.', ...raw })),
    bindTools: jest.fn(),
  };
}

function run(options: { question?: string; enabled?: boolean; preferences?: Array<{ key: string; value: string; source: string }>; round?: number }) {
  const llm = buildLlm(routerOutput());
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { rowCount: 2, columns: ['month', 'orders'], rows: [['2024-01-01', 10], ['2024-02-01', 12]], truncated: false },
      timings: {},
    }),
  };
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'dim_date', 'stores'], edges: EDGES }),
      resolve: jest.fn().mockResolvedValue({ status: 'single' }),
    },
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
    guards: { ...DEFAULT_GUARD_SETTINGS, ambiguousDate: { enabled: options.enabled ?? true } },
  });
  const state = graph.invoke({
    userQuestion: options.question ?? 'Show me the number of orders per month.',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: DATASETS.map((d) => d.name),
    relevantDatasetDetails: DATASETS,
    contextPack: {
      datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
      relationships: EDGES,
      verifiedExamples: [],
    } as any,
    ontologyDatasetNames: DATASETS.map((d) => d.name),
    userPreferences: options.preferences ?? [],
    clarificationRound: options.round ?? 0,
  });
  return { state, tracer, discoveryService };
}

const purposes = (tracer: DataAgentTracer) => tracer.getTraces().map((t) => t.purpose);

describe('Router with the ambiguous date guard (#147)', () => {
  it('an ambiguous time question routes to clarify after the one router call, listing the candidate fields', async () => {
    const { state: pending, tracer, discoveryService } = run({});
    const state = await pending;

    expect(purposes(tracer)).toEqual(['route']);
    expect(discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(state.routing).toMatchObject({ route: 'simple', tier: 'clarify' });
    expect(state.routing?.ambiguousDate).toMatchObject({
      checked: true,
      clarified: true,
      candidates: ['orders.order_date', 'orders.ship_date'],
      resolvedBy: null,
    });
    expect(state.plan).toMatchObject({ shouldClarify: true, confidenceLevel: 'low' });
    expect(state.plan?.clarificationQuestions).toHaveLength(1);
    expect(state.plan?.clarificationQuestions[0].question).toContain('ship date (orders.ship_date)');
    expect(state.routerQuery).toBeNull();
  });

  it('a saved preference resolves it: the query runs', async () => {
    const { state: pending, tracer } = run({ preferences: [{ key: 'date field', value: 'order date', source: 'manual' }] });
    const state = await pending;

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing).toMatchObject({ tier: 'simple', ambiguousDate: { resolvedBy: 'preference', clarified: false } });
  });

  it('a question naming the field does not clarify', async () => {
    const { state: pending, tracer } = run({ question: 'How many orders were placed per month?' });
    const state = await pending;

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing?.ambiguousDate).toMatchObject({ resolvedBy: 'question', resolvedTo: ['orders.order_date'] });
  });

  it('at the clarification round limit the query runs with its own choice and a caveat', async () => {
    const { state: pending, tracer } = run({ round: 3 });
    const state = await pending;

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing?.ambiguousDate).toMatchObject({ roundLimitReached: true, clarified: false, assumed: 'orders.order_date' });
    expect(state.plan?.ambiguities.map((a: { assumption: string }) => a.assumption)).toContain('Use order date (orders.order_date).');
    expect(state.explainerOutput?.caveats.join(' ')).toContain('did not say which date field to use');
  });

  it('with the guard off the behaviour is unchanged and nothing is recorded', async () => {
    const { state: pending, tracer } = run({ enabled: false });
    const state = await pending;

    expect(purposes(tracer)).toEqual(['route', 'narrative']);
    expect(state.routing?.tier).toBe('simple');
    expect(state.routing).not.toHaveProperty('ambiguousDate');
  });
});

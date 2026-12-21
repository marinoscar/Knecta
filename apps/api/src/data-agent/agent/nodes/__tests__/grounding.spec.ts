/**
 * DA2.7 (#115) — deterministic grounding replaces the Navigator.
 *
 *  A. No LLM call between the Planner and the SQL Builder (full graph, tracer purposes).
 *  B. A 4-table path yields a join tree with both bridge tables and their schemas
 *     in the SQL Builder prompt.
 *  C. Ambiguous relationships reach the prompt as alternatives.
 *  D. A disconnected pair yields "cannot answer" with the reason and no SQL.
 *  E. A query whose relationshipsUsed is not in the tree is regenerated once, then fails.
 *  F. Dataset validation, the join check and the Planner prompt.
 *  G. Parsed joins (DA4.3, #336): the joins of the statement itself must be the
 *     step's relationships on the same ON columns; an unparsed statement leaves
 *     the check to the declaration, with a caveat.
 */

import { buildDataAgentGraph, routeAfterGrounding } from '../../graph';
import { createGroundingNode, buildDatasetNameResolver } from '../grounding.node';
import { createSqlBuilderNode, JOIN_CHECK_FAILED } from '../sql-builder.node';
import { createExplainerNode } from '../explainer.node';
import { buildPlannerPrompt } from '../../prompts/planner.prompt';
import { checkQueryJoins, checkQueryJoinsDetailed } from '../../utils/join-check';
import { joinCheckCaveats } from '../../utils/result-caveats';
import { DataAgentTracer } from '../../utils/data-agent-tracer';
import { DataAgentStateType } from '../../state';
import { GroundedStep, PlanArtifact, PlanStep, QuerySpec } from '../../types';
import {
  OntologyTopology,
  TopologyEdge,
  resolveJoinTree,
} from '../../../../ontologies/join-paths/join-path-resolver';

// ─── Fixture ontology ───
//
//   customers ← orders ← order_items → products        (4-table path)
//   orders → calendar  (two relationships: order date, ship date)  (ambiguous)
//   warehouses                                           (not connected)

const edge = (
  relationshipName: string,
  fromDataset: string,
  toDataset: string,
  fromColumns: string[],
  toColumns: string[],
  aiContext?: string,
): TopologyEdge => ({ relationshipName, fromDataset, toDataset, fromColumns, toColumns, ...(aiContext ? { aiContext } : {}) });

const TOPOLOGY: OntologyTopology = {
  datasets: ['calendar', 'customers', 'order_items', 'orders', 'products', 'warehouses'],
  edges: [
    edge('orders_customer', 'orders', 'customers', ['customer_id'], ['id']),
    edge('order_items_order', 'order_items', 'orders', ['order_id'], ['id']),
    edge('order_items_product', 'order_items', 'products', ['product_id'], ['id']),
    edge('orders_order_date', 'orders', 'calendar', ['order_date'], ['date'], 'Use for when an order was placed.'),
    edge('orders_ship_date', 'orders', 'calendar', ['ship_date'], ['date'], 'Use for when an order shipped.'),
  ],
};

const YAML: Record<string, string> = {
  customers: 'name: customers\nfields:\n  - name: id\n  - name: segment',
  orders: 'name: orders\nfields:\n  - name: id\n  - name: customer_id\n  - name: order_date\n  - name: ship_date',
  order_items: 'name: order_items\nfields:\n  - name: order_id\n  - name: product_id\n  - name: quantity',
  products: 'name: products\nfields:\n  - name: id\n  - name: category',
  calendar: 'name: calendar\nfields:\n  - name: date\n  - name: month',
  warehouses: 'name: warehouses\nfields:\n  - name: id\n  - name: city',
};

const detail = (name: string) => ({
  name,
  description: `${name} table`,
  source: `public.${name}`,
  yaml: YAML[name],
});

function fakeResolver() {
  return {
    getTopology: jest.fn().mockResolvedValue(TOPOLOGY),
    resolve: jest.fn(async (_id: string, required: string[]) => resolveJoinTree(TOPOLOGY, required)),
  };
}

function fakeDatasetSource() {
  return {
    getDatasetsByNames: jest.fn(async (_id: string, names: string[]) => names.filter((n) => YAML[n]).map(detail)),
  };
}

function buildBaseState(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'units sold by customer segment and product category',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'testdb',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['customers', 'products'],
    // The pack holds only the candidates; bridges are fetched by grounding
    relevantDatasetDetails: [detail('customers'), detail('products')],
    semanticContext: null,
    contextPack: null,
    ontologyDatasetNames: TOPOLOGY.datasets,
    userPreferences: [],
    clarificationRound: 0,
    plan: null,
    joinPlan: null,
    querySpecs: null,
    stepResults: null,
    verificationReport: null,
    explainerOutput: null,
    cannotAnswer: null,
    currentPhase: null,
    revisionCount: 0,
    revisionDiagnosis: null,
    revisionTarget: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    error: null,
    ...overrides,
  } as DataAgentStateType;
}

function step(datasets: string[], overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    id: 1,
    description: 'Units by segment and category',
    strategy: 'sql',
    dependsOn: [],
    datasets,
    expectedOutput: 'segment, category, units',
    ...overrides,
  };
}

function buildPlan(steps: PlanStep[], overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'simple',
    intent: 'units by segment and category',
    metrics: ['units'],
    dimensions: ['segment', 'category'],
    timeWindow: null,
    filters: [],
    grain: 'per segment and category',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps,
    ...overrides,
  };
}

function buildTracer() {
  return {
    trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
  } as any;
}

const FOUR_TABLE_SQL =
  'SELECT c.segment, p.category, SUM(oi.quantity) AS units FROM public.order_items oi ' +
  'JOIN public.orders o ON oi.order_id = o.id JOIN public.customers c ON o.customer_id = c.id ' +
  'JOIN public.products p ON oi.product_id = p.id GROUP BY 1, 2';

function query(overrides: Partial<QuerySpec> = {}): QuerySpec {
  return {
    stepId: 1,
    description: 'Units by segment and category',
    fullSql: FOUR_TABLE_SQL,
    measureDatasets: [],
    groupByColumns: [],
    expectedColumns: ['segment', 'category', 'units'],
    notes: '',
    chart: null,
    relationshipsUsed: ['order_items_order', 'orders_customer', 'order_items_product'],
    datasetsUsed: ['order_items', 'orders', 'customers', 'products'],
    ...overrides,
  };
}

/** A SQL Builder model whose structured calls return the given query lists in order. */
function sqlModel(...answers: QuerySpec[][]) {
  const invoke = jest.fn();
  for (const a of answers) invoke.mockResolvedValueOnce({ parsed: { queries: a }, raw: {} });
  return { invoke, llm: { withStructuredOutput: jest.fn().mockReturnValue({ invoke }) } };
}

function systemPromptOf(invoke: jest.Mock, call = 0): string {
  return invoke.mock.calls[call][0][0].content as string;
}

async function ground(state: DataAgentStateType, resolver = fakeResolver(), source = fakeDatasetSource()) {
  const node = createGroundingNode(resolver, source, 'ont-1', jest.fn());
  return { ...state, ...(await node(state)) } as DataAgentStateType;
}

async function buildSql(state: DataAgentStateType, llm: any) {
  const node = createSqlBuilderNode(llm, fakeDatasetSource() as any, 'ont-1', 'postgresql', jest.fn(), buildTracer(), null);
  return { ...state, ...(await node(state)) } as DataAgentStateType;
}

// ─── A. No LLM call between the Planner and the SQL Builder ───

describe('Grounding — no LLM call between the Planner and the SQL Builder', () => {
  it('the full graph traces planner, then sql_builder, with nothing in between', async () => {
    const plan = buildPlan([step(['customers', 'products'])]);
    const planInvoke = jest.fn().mockResolvedValue({ parsed: plan, raw: {} });
    const sqlInvoke = jest.fn().mockResolvedValue({ parsed: { queries: [query()] }, raw: {} });
    const explainInvoke = jest.fn().mockResolvedValue({ content: 'Units by segment and category.' });
    const model: any = {
      withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => ({
        invoke: opts.name === 'create_plan' ? planInvoke : sqlInvoke,
      })),
      invoke: explainInvoke,
      bindTools: jest.fn(() => model),
    };
    const discoveryService = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: { elapsedMs: 1 } }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { rowCount: 1, columns: ['segment', 'category', 'units'], rows: [['retail', 'toys', 3]] },
      }),
    };
    const events: any[] = [];
    const emit = (e: any) => events.push(e);
    const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
    const resolver = fakeResolver();

    const graph = buildDataAgentGraph({
      llm: model,
      structuredLlm: model,
      neoOntologyService: fakeDatasetSource(),
      joinPathResolver: resolver,
      discoveryService,
      sandboxService: { executeCode: jest.fn() },
      ontologyId: 'ont-1',
      connectionId: 'conn-1',
      databaseName: 'testdb',
      databaseType: 'postgresql',
      emit,
      tracer,
      webSearchTool: null,
    });

    const finalState = await graph.invoke(buildBaseState());

    const traces = tracer.getTraces();
    const phases = traces.map((t) => t.phase);
    const plannerIdx = phases.lastIndexOf('planner');
    const sqlIdx = phases.indexOf('sql_builder');
    expect(plannerIdx).toBeGreaterThanOrEqual(0);
    expect(sqlIdx).toBe(plannerIdx + 1);
    expect(phases).not.toContain('navigator');
    expect(phases).not.toContain('grounding');
    expect(traces.map((t) => t.purpose)).toEqual(['plan_generation', 'query_generation', 'narrative']);

    // The grounding phase ran, with events but no LLM call
    const groundingEvents = events.filter((e) => e.phase === 'grounding').map((e) => e.type);
    expect(groundingEvents).toEqual(['phase_start', 'phase_artifact', 'phase_complete']);
    expect(resolver.resolve).toHaveBeenCalledWith('ont-1', ['customers', 'products']);

    // The query ran, and the stored join plan holds the joins actually used
    expect(discoveryService.executeQuery).toHaveBeenCalled();
    expect(finalState.joinPlan!.version).toBe(2);
    expect(finalState.joinPlan!.steps![0].relationshipsUsed).toEqual([
      'order_items_order',
      'orders_customer',
      'order_items_product',
    ]);
    expect(finalState.joinPlan!.joinPaths).toHaveLength(1);
    expect(finalState.joinPlan!.joinPaths[0].edges.map((e) => e.relationshipName).sort()).toEqual([
      'order_items_order',
      'order_items_product',
      'orders_customer',
    ]);
  });
});

// ─── B. 4-table path ───

describe('Grounding — a 4-table path', () => {
  it('yields a join tree with both bridge tables and their schemas in the SQL Builder prompt', async () => {
    const source = fakeDatasetSource();
    let state = await ground(buildBaseState({ plan: buildPlan([step(['customers', 'products'])]) }), fakeResolver(), source);

    expect(state.cannotAnswer).toBeNull();
    const grounded = state.joinPlan!.steps![0];
    expect(grounded.status).toBe('ok');
    expect(grounded.bridgeDatasets).toEqual(['order_items', 'orders']);
    expect(grounded.tree!.edges.map((e) => e.relationshipName)).toEqual([
      'orders_customer',
      'order_items_order',
      'order_items_product',
    ]);
    // Bridge YAML was fetched (not in the pack); pack datasets were not fetched again
    expect(source.getDatasetsByNames).toHaveBeenCalledWith('ont-1', ['order_items', 'orders']);
    expect(state.joinPlan!.relevantDatasets.map((d) => d.name)).toEqual(['customers', 'products', 'order_items', 'orders']);
    expect(state.joinPlan!.warnings).toEqual([]);
    expect(routeAfterGrounding(state)).toBe('sql_builder');

    const { invoke, llm } = sqlModel([query()]);
    state = await buildSql(state, llm);
    const prompt = systemPromptOf(invoke);

    // Bridge schemas
    expect(prompt).toContain('### orders (bridge table)');
    expect(prompt).toContain('### order_items (bridge table)');
    expect(prompt).toContain(YAML.order_items);
    expect(prompt).toContain(YAML.orders);
    // Ordered edges with columns, relationship names and direction
    const e1 = prompt.indexOf('1. orders JOIN customers ON orders.customer_id = customers.id [relationship "orders_customer"; orders many → customers one]');
    const e2 = prompt.indexOf('2. order_items JOIN orders ON order_items.order_id = orders.id [relationship "order_items_order"');
    const e3 = prompt.indexOf('3. order_items JOIN products ON order_items.product_id = products.id [relationship "order_items_product"');
    expect(e1).toBeGreaterThan(0);
    expect(e2).toBeGreaterThan(e1);
    expect(e3).toBeGreaterThan(e2);
    // Bridge warning and the relationshipsUsed rule
    expect(prompt).toContain('Bridge tables (needed to join the datasets; schemas above): order_items, orders');
    expect(prompt).toContain('Join through the bridge table(s) order_items, orders');
    expect(prompt).toContain('relationshipsUsed');
    expect(prompt).not.toContain('## Join Paths (from ontology)');
    expect(prompt).not.toMatch(/navigator/i);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(state.querySpecs).toHaveLength(1);
    expect(state.cannotAnswer).toBeNull();
  });
});

// ─── C. Ambiguous ───

describe('Grounding — ambiguous relationships', () => {
  it('reach the prompt as alternatives with relationship names and context', async () => {
    const plan = buildPlan([step(['orders', 'calendar'], { description: 'Orders per month' })]);
    let state = await ground(buildBaseState({ plan, relevantDatasetDetails: [detail('orders'), detail('calendar')] }));

    const grounded = state.joinPlan!.steps![0];
    expect(grounded.status).toBe('ambiguous');
    expect(grounded.tree).toBeNull();
    expect(grounded.alternatives.map((a) => a.edges[0].relationshipName)).toEqual(['orders_order_date', 'orders_ship_date']);
    // Both alternatives are in the version 1 join paths for the web panel
    expect(state.joinPlan!.joinPaths).toHaveLength(2);

    const chosen = query({
      fullSql: 'SELECT c.month, COUNT(*) FROM public.orders o JOIN public.calendar c ON o.order_date = c.date GROUP BY 1',
      relationshipsUsed: ['orders_order_date'],
      datasetsUsed: ['orders', 'calendar'],
      notes: 'Chose orders_order_date: the question asks when orders were placed.',
    });
    const { invoke, llm } = sqlModel([chosen]);
    state = await buildSql(state, llm);
    const prompt = systemPromptOf(invoke);

    expect(prompt).toContain('Join alternatives (equally short; choose ONE by relationship name and context');
    expect(prompt).toContain('state the choice in notes');
    expect(prompt).toContain('Alternative A:');
    expect(prompt).toContain('Alternative B:');
    expect(prompt).toContain('[relationship "orders_order_date"; orders many → calendar one]');
    expect(prompt).toContain('[relationship "orders_ship_date"; orders many → calendar one]');
    expect(prompt).toContain('Context: Use for when an order was placed.');
    expect(prompt).toContain('Context: Use for when an order shipped.');
    expect(prompt).toContain('equally short ways');

    expect(state.cannotAnswer).toBeNull();
    // After the check only the chosen edge remains in the join paths
    expect(state.joinPlan!.joinPaths).toHaveLength(1);
    expect(state.joinPlan!.joinPaths[0].edges[0].relationshipName).toBe('orders_order_date');
  });

  it('rejects a query that mixes two alternatives', () => {
    const grounded: GroundedStep = {
      stepId: 1,
      strategy: 'sql',
      datasets: ['orders', 'calendar'],
      bridgeDatasets: [],
      status: 'ambiguous',
      tree: null,
      alternatives: [
        { datasets: ['orders', 'calendar'], bridgeDatasets: [], edges: [TOPOLOGY.edges[3]] },
        { datasets: ['orders', 'calendar'], bridgeDatasets: [], edges: [TOPOLOGY.edges[4]] },
      ],
      droppedDatasets: [],
      warnings: [],
    };
    const violations = checkQueryJoins(
      query({ relationshipsUsed: ['orders_order_date', 'orders_ship_date'], datasetsUsed: ['orders', 'calendar'] }),
      grounded,
    );
    expect(violations.join(' ')).toContain('mixes join alternatives');
  });
});

// ─── D. Disconnected ───

describe('Grounding — a disconnected pair', () => {
  it('yields "cannot answer" with the reason and no SQL', async () => {
    const plan = buildPlan([step(['orders', 'warehouses'], { description: 'Orders per warehouse city' })]);
    let state = await ground(buildBaseState({ plan }));

    expect(state.cannotAnswer).not.toBeNull();
    expect(state.cannotAnswer!.reason).toContain('no relationship path');
    expect(state.cannotAnswer!.reason).toContain('orders and warehouses');
    expect(state.cannotAnswer!.missingJoins).toEqual(['orders <-> warehouses']);
    expect(state.cannotAnswer!.availableDatasets).toEqual(TOPOLOGY.datasets);
    expect(state.joinPlan!.steps![0].status).toBe('not_connected');
    expect(routeAfterGrounding(state)).toBe('explainer');

    const explainerLlm = { invoke: jest.fn() };
    const explainer = createExplainerNode(explainerLlm, {} as any, jest.fn(), buildTracer(), null);
    const out = await explainer(state);
    expect(explainerLlm.invoke).not.toHaveBeenCalled();
    expect(out.explainerOutput!.narrative).toContain('I cannot answer this question');
    expect(out.explainerOutput!.narrative).toContain('orders and warehouses');
  });

  it('yields "cannot answer" when no dataset of a SQL step is in the ontology', async () => {
    const plan = buildPlan([step(['sales_ledger'])]);
    const state = await ground(buildBaseState({ plan }));
    expect(state.cannotAnswer!.reason).toContain('sales_ledger');
    expect(state.cannotAnswer!.missingDatasets).toEqual(['sales_ledger']);
    expect(state.joinPlan!.steps![0].status).toBe('no_datasets');
    expect(routeAfterGrounding(state)).toBe('explainer');
  });

  it('yields "cannot answer" (no silent fallback) when the topology cannot be loaded', async () => {
    const resolver = fakeResolver();
    resolver.getTopology.mockRejectedValue(new Error('Neo4j unavailable'));
    const state = await ground(buildBaseState({ plan: buildPlan([step(['orders'])]) }), resolver);
    expect(state.cannotAnswer!.reason).toContain('Neo4j unavailable');
    expect(routeAfterGrounding(state)).toBe('explainer');
  });
});

// ─── E. Join check ───

describe('SQL Builder — join check', () => {
  async function groundedFourTable() {
    return ground(buildBaseState({ plan: buildPlan([step(['customers', 'products'])]) }));
  }

  it('regenerates once when relationshipsUsed is not in the tree, then fails the step', async () => {
    const invented = query({ relationshipsUsed: ['customers_products_direct'], datasetsUsed: ['customers', 'products'] });
    const { invoke, llm } = sqlModel([invented], [invented]);
    const state = await buildSql(await groundedFourTable(), llm);

    expect(invoke).toHaveBeenCalledTimes(2);
    // The retry states the violation
    const retryMessages = invoke.mock.calls[1][0];
    const retryText = retryMessages[retryMessages.length - 1].content as string;
    expect(retryText).toContain('rejected by the join check');
    expect(retryText).toContain('"customers_products_direct"');

    expect(state.querySpecs).toEqual([]);
    expect(state.cannotAnswer!.detail).toContain(JOIN_CHECK_FAILED);
    expect(state.cannotAnswer!.reason).toContain('does not declare');
    expect(state.cannotAnswer!.reason).toContain('No data was queried');
  });

  it('uses the regenerated queries when the retry fixes the joins', async () => {
    const invented = query({ relationshipsUsed: ['customers_products_direct'], datasetsUsed: ['customers', 'products'] });
    const { invoke, llm } = sqlModel([invented], [query()]);
    const state = await buildSql(await groundedFourTable(), llm);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(state.cannotAnswer).toBeNull();
    expect(state.querySpecs).toHaveLength(1);
    expect(state.querySpecs![0].relationshipsUsed).toContain('orders_customer');
  });

  it('rejects relationships that do not connect the datasets used', () => {
    const grounded: GroundedStep = {
      stepId: 1,
      strategy: 'sql',
      datasets: ['customers', 'products'],
      bridgeDatasets: ['order_items', 'orders'],
      status: 'ok',
      tree: { datasets: ['customers', 'products', 'order_items', 'orders'], bridgeDatasets: ['order_items', 'orders'], edges: TOPOLOGY.edges.slice(0, 3) },
      alternatives: [],
      droppedDatasets: [],
      warnings: [],
    };
    // Skips the bridge orders: customers is not joined
    const skipped = checkQueryJoins(
      query({ relationshipsUsed: ['order_items_product'], datasetsUsed: ['order_items', 'customers', 'products'] }),
      grounded,
    );
    expect(skipped.join(' ')).toContain('do not connect datasetsUsed');

    // A relationship whose endpoints are not both listed
    const unlisted = checkQueryJoins(
      query({ relationshipsUsed: ['orders_customer'], datasetsUsed: ['customers'] }),
      grounded,
    );
    expect(unlisted.join(' ')).toContain('does not list both');

    // A dataset outside the step
    const outside = checkQueryJoins(query({ relationshipsUsed: [], datasetsUsed: ['warehouses'] }), grounded);
    expect(outside.join(' ')).toContain('warehouses');

    // The full tree passes
    expect(checkQueryJoins(query(), grounded)).toEqual([]);
  });

  it('a one-dataset step allows no relationship', () => {
    const grounded: GroundedStep = {
      stepId: 1,
      strategy: 'sql',
      datasets: ['orders'],
      bridgeDatasets: [],
      status: 'single',
      tree: { datasets: ['orders'], bridgeDatasets: [], edges: [] },
      alternatives: [],
      droppedDatasets: [],
      warnings: [],
    };
    expect(checkQueryJoins(query({ relationshipsUsed: [], datasetsUsed: ['orders'] }), grounded)).toEqual([]);
    expect(
      checkQueryJoins(query({ relationshipsUsed: ['orders_customer'], datasetsUsed: ['orders', 'customers'] }), grounded).join(' '),
    ).toContain('allows no join');
  });
});

// ─── F. Validation and the Planner prompt ───

describe('Grounding — dataset validation', () => {
  it('maps names case-insensitively and by source, and drops and records unknown names', async () => {
    const plan = buildPlan([
      step(['Customers', 'public.products', 'imaginary_table']),
      step(['orders'], { id: 2, strategy: 'python', dependsOn: [1] }),
    ]);
    const state = await ground(buildBaseState({ plan }));

    const grounded = state.joinPlan!.steps![0];
    expect(grounded.datasets).toEqual(['customers', 'products']);
    expect(grounded.droppedDatasets).toEqual(['imaginary_table']);
    expect(grounded.warnings[0]).toContain('"imaginary_table" named by the plan is not in the ontology');
    expect(state.joinPlan!.warnings![0]).toContain('imaginary_table');
    expect(state.plan!.steps[0].datasets).toEqual(['customers', 'products']);
    // A python step is not resolved
    expect(state.joinPlan!.steps![1].status).toBe('not_resolved');
    expect(state.cannotAnswer).toBeNull();
  });

  it('a single dataset needs no resolution', async () => {
    const resolver = fakeResolver();
    const state = await ground(buildBaseState({ plan: buildPlan([step(['orders'])]) }), resolver);
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(state.joinPlan!.steps![0].status).toBe('single');
    expect(state.joinPlan!.joinPaths).toEqual([]);
  });

  it('buildDatasetNameResolver returns null for unknown names', () => {
    const resolve = buildDatasetNameResolver(['orders'], [{ name: 'orders', source: 'sales.orders' }]);
    expect(resolve('ORDERS')).toBe('orders');
    expect(resolve('sales.orders')).toBe('orders');
    expect(resolve('"orders"')).toBe('orders');
    expect(resolve('nope')).toBeNull();
  });
});

describe('Planner prompt', () => {
  it('lists the pack datasets, their declared relationships and the other datasets, and no Navigator', () => {
    const prompt = buildPlannerPrompt(
      '',
      ['customers', 'orders'],
      [detail('customers'), detail('orders')],
      [],
      0,
      true,
      null,
      'postgresql',
      [TOPOLOGY.edges[0]],
      ['products', 'warehouses'],
    );
    expect(prompt).toContain('### customers');
    expect(prompt).toContain('## Declared Relationships (from the ontology)');
    expect(prompt).toContain('- orders_customer: orders (many) → customers (one) ON orders.customer_id = customers.id');
    expect(prompt).toContain('Other datasets in the ontology (names only');
    expect(prompt).toContain('products, warehouses');
    expect(prompt).not.toMatch(/navigator/i);
  });
});

// ─── G. Parsed joins (DA4.3) ───

describe('SQL Builder — parsed join check (DA4.3)', () => {
  const DATASETS = ['customers', 'orders', 'order_items', 'products', 'calendar', 'warehouses'].map((n) => ({ name: n, source: `public.${n}` }));
  const PG = { dialect: 'postgresql' as const, datasets: DATASETS };

  const fourTableStep = (): GroundedStep => ({
    stepId: 1,
    strategy: 'sql',
    datasets: ['customers', 'products'],
    bridgeDatasets: ['order_items', 'orders'],
    status: 'ok',
    tree: { datasets: ['customers', 'products', 'order_items', 'orders'], bridgeDatasets: ['order_items', 'orders'], edges: TOPOLOGY.edges.slice(0, 3) },
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
  });

  const calendarStep = (): GroundedStep => ({
    stepId: 1,
    strategy: 'sql',
    datasets: ['orders', 'calendar'],
    bridgeDatasets: [],
    status: 'ambiguous',
    tree: null,
    alternatives: [
      { datasets: ['orders', 'calendar'], bridgeDatasets: [], edges: [TOPOLOGY.edges[3]] },
      { datasets: ['orders', 'calendar'], bridgeDatasets: [], edges: [TOPOLOGY.edges[4]] },
    ],
    droppedDatasets: [],
    warnings: [],
  });

  // Declares the right relationship, joins customers on another column
  const WRONG_ON_SQL =
    'SELECT c.segment, p.category, SUM(oi.quantity) AS units FROM public.order_items oi ' +
    'JOIN public.orders o ON oi.order_id = o.id JOIN public.customers c ON o.customer_id = c.segment ' +
    'JOIN public.products p ON oi.product_id = p.id GROUP BY 1, 2';

  it('passes the full tree with the source parsed_sql', () => {
    expect(checkQueryJoinsDetailed(query(), fourTableStep(), PG)).toEqual({ stepId: 1, violations: [], source: 'parsed_sql' });
  });

  it('fails a query that declares a valid relationship but joins on other columns', () => {
    // The declaration alone passes
    expect(checkQueryJoins(query({ fullSql: WRONG_ON_SQL }), fourTableStep())).toEqual([]);
    const check = checkQueryJoinsDetailed(query({ fullSql: WRONG_ON_SQL }), fourTableStep(), PG);
    expect(check.source).toBe('parsed_sql');
    expect(check.violations).toHaveLength(1);
    expect(check.violations[0]).toContain('the SQL joins orders and customers ON orders.customer_id = customers.segment');
    expect(check.violations[0]).toContain('is not a relationship of the step');
    expect(check.violations[0]).toContain('"orders_customer" ON orders.customer_id = customers.id');
  });

  it('fails a join the statement makes through a relationship relationshipsUsed does not list', () => {
    // The SQL joins on the ship date and declares the order date
    const spec = query({
      fullSql: 'SELECT c.month, COUNT(*) FROM public.orders o JOIN public.calendar c ON o.ship_date = c.date GROUP BY 1',
      relationshipsUsed: ['orders_order_date'],
      datasetsUsed: ['orders', 'calendar'],
    });
    expect(checkQueryJoins(spec, calendarStep())).toEqual([]);
    const violations = checkQueryJoins(spec, calendarStep(), PG);
    expect(violations.join(' ')).toContain('through "orders_ship_date", but relationshipsUsed does not list it');
  });

  it('accepts two CTEs pre-aggregated per key and joined on the shared key (fan-out pattern)', () => {
    // order_items and returns both point at orders on order_id; the query never reads orders itself
    const sharedStep: GroundedStep = {
      ...fourTableStep(),
      datasets: ['order_items', 'returns'],
      bridgeDatasets: ['orders'],
      tree: {
        datasets: ['order_items', 'returns', 'orders'],
        bridgeDatasets: ['orders'],
        edges: [
          edge('order_items_order', 'order_items', 'orders', ['order_id'], ['id']),
          edge('returns_order', 'returns', 'orders', ['order_id'], ['id']),
        ],
      },
    };
    const spec = query({
      fullSql:
        'WITH s AS (SELECT order_id, SUM(quantity) AS qty FROM public.order_items GROUP BY order_id), ' +
        'r AS (SELECT order_id, COUNT(*) AS n FROM public.returns GROUP BY order_id) ' +
        'SELECT s.order_id, s.qty, r.n FROM s JOIN r ON r.order_id = s.order_id',
      relationshipsUsed: ['order_items_order', 'returns_order'],
      datasetsUsed: ['order_items', 'returns', 'orders'],
    });
    const check = checkQueryJoinsDetailed(spec, sharedStep, {
      dialect: 'postgresql',
      datasets: [...DATASETS, { name: 'returns', source: 'public.returns' }],
    });
    expect(check.violations).toEqual([]);
    expect(check.source).toBe('parsed_sql');
  });

  it('a statement that cannot be parsed leaves the check to the declaration, with the reason', () => {
    const spec = query({ fullSql: `${FOUR_TABLE_SQL} QUALIFY ROW_NUMBER() OVER () = 1` });
    const check = checkQueryJoinsDetailed(spec, fourTableStep(), PG);
    expect(check.violations).toEqual([]);
    expect(check.source).toBe('declared');
    expect(check.reason).toMatch(/^parse_error/);
    // Nothing is reported as parsed for a connection type with no parser dialect either
    expect(checkQueryJoinsDetailed(query(), fourTableStep(), { dialect: null, datasets: DATASETS }).source).toBe('declared');
  });

  it('a joined table that matches no dataset leaves the check to the declaration', () => {
    const check = checkQueryJoinsDetailed(query(), fourTableStep(), { dialect: 'postgresql', datasets: [] });
    expect(check.source).toBe('declared');
    expect(check.reason).toMatch(/^table_not_mapped/);
  });

  async function groundedFourTable() {
    return ground(buildBaseState({ plan: buildPlan([step(['customers', 'products'])]) }));
  }

  it('regenerates once when the ON columns differ from the relationship, then fails the step', async () => {
    const wrong = query({ fullSql: WRONG_ON_SQL });
    const { invoke, llm } = sqlModel([wrong], [wrong]);
    const state = await buildSql(await groundedFourTable(), llm);

    expect(invoke).toHaveBeenCalledTimes(2);
    const retryMessages = invoke.mock.calls[1][0];
    const retryText = retryMessages[retryMessages.length - 1].content as string;
    expect(retryText).toContain('rejected by the join check');
    expect(retryText).toContain('orders.customer_id = customers.segment');
    expect(state.querySpecs).toEqual([]);
    expect(state.cannotAnswer!.detail).toContain(JOIN_CHECK_FAILED);
  });

  it('records joinCheckSource parsed_sql after a regeneration fixes the ON columns', async () => {
    const { invoke, llm } = sqlModel([query({ fullSql: WRONG_ON_SQL })], [query()]);
    const state = await buildSql(await groundedFourTable(), llm);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(state.cannotAnswer).toBeNull();
    expect(state.joinPlan!.steps![0].joinCheckSource).toBe('parsed_sql');
    expect(joinCheckCaveats(state.joinPlan)).toEqual([]);
  });

  it('records joinCheckSource declared and a caveat for a statement that cannot be parsed', async () => {
    const { invoke, llm } = sqlModel([query({ fullSql: `${FOUR_TABLE_SQL} QUALIFY ROW_NUMBER() OVER () = 1` })]);
    const state = await buildSql(await groundedFourTable(), llm);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(state.cannotAnswer).toBeNull();
    const grounded = state.joinPlan!.steps![0];
    expect(grounded.joinCheckSource).toBe('declared');
    expect(grounded.joinCheckReason).toMatch(/^parse_error/);
    const caveats = joinCheckCaveats(state.joinPlan);
    expect(caveats).toHaveLength(1);
    expect(caveats[0]).toContain('Step 1: the joins were checked against the relationships the query declared, not against the SQL itself');
    expect(caveats[0]).toContain('the SQL parser could not read the statement');
  });
});

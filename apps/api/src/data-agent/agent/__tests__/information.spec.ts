/**
 * DA3.6 (#173) — metadata questions are answered from the context pack in
 * words, without SQL: the router (or the Planner with the fast path off)
 * chooses `information`, the Explainer writes the answer in one streamed call
 * whose prompt is built in code from the pack, and no warehouse call is made.
 * With `dataAgent.guards.information.enabled` off nothing changes.
 *
 * Runs the real graph with real nodes and the real tracer; only the LLM, the
 * warehouse, the join path resolver and Neo4j are mocked.
 */
import { AIMessageChunk } from '@langchain/core/messages';
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import {
  RouterOutputSchema,
  RouterOutputWithConceptsAndInformationSchema,
  RouterOutputWithConceptsSchema,
  RouterOutputWithInformationSchema,
  routerOutputSchemaFor,
} from '../nodes/router.node';
import { planOutputSchemaFor } from '../nodes/planner.node';
import { DEFAULT_GUARD_SETTINGS, GuardSettings } from '../../../common/schemas/settings.schema';
import type { RequiredConcept, RouterOutput, RouterQuery } from '../types';
import { routingMetadata } from '../utils/routing-metadata';
import { INFORMATION_CAVEAT } from '../utils/information';
import { buildTurnSummary } from '../conversation/turn-summary';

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
    description: 'One row per customer order',
    yaml:
      'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n    description: Customer who placed the order.\n' +
      '  - name: amount\n    label: order amount\n    description: Order amount after discount.\n    ai_context:\n      synonyms: [sales, turnover]\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers who place orders',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: segment\n    description: Consumer or Corporate.\n',
  },
];
const NET_REVENUE = {
  name: 'net_revenue',
  description: 'Net revenue: order amounts of orders that are not cancelled.',
  expressions: { ANSI_SQL: "SUM(CASE WHEN orders.status <> 'Cancelled' THEN orders.amount ELSE 0 END)" },
  expression: "SUM(CASE WHEN orders.status <> 'Cancelled' THEN orders.amount ELSE 0 END)",
  synonyms: ['net sales'],
  aiContext: '',
  datasets: ['orders'],
  unresolved: false,
  matched: true,
};

const SQL = 'SELECT COUNT(*) AS "customers" FROM shop.customers';
const QUERY: RouterQuery = {
  sql: SQL,
  description: 'Number of customers',
  datasetsUsed: ['customers'],
  relationshipsUsed: [],
  measureDatasets: ['customers'],
  groupByColumns: [],
  expectedColumns: ['customers'],
  reconcileSql: null,
  chart: null,
  assumptions: [],
  timeWindow: null,
  filters: [],
};

function routerOutput(overrides: Partial<RouterOutput> = {}): RouterOutput {
  return {
    route: 'information',
    intent: 'Explain a metric',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: null,
    ...overrides,
  };
}

function plan(overrides: Record<string, unknown> = {}) {
  return {
    complexity: 'information',
    intent: 'Explain a metric',
    metrics: [],
    dimensions: [],
    timeWindow: null,
    filters: [],
    grain: '',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    followUpOf: null,
    steps: [],
    ...overrides,
  };
}

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const ANSWER = ['Net revenue is ', 'the sum of order amounts of orders that are not cancelled.'];

async function* streamOf(parts: string[]) {
  for (const p of parts) yield new AIMessageChunk({ content: p });
  yield new AIMessageChunk({ content: '', usage_metadata: { input_tokens: 300, output_tokens: 20, total_tokens: 320 } });
}

function buildLlm(answers: { route?: RouterOutput | null; plan?: Record<string, unknown> }) {
  const schemas: Record<string, unknown> = {};
  const prompts: Record<string, string> = {};
  const streamed: string[] = [];
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      prompts[name] = String(messages[0]?.content ?? '');
      switch (name) {
        case 'route_question':
          return { parsed: answers.route ?? null, raw };
        case 'create_plan':
          return { parsed: answers.plan ?? plan(), raw };
        default:
          throw new Error(`unexpected structured call ${name}`);
      }
    }),
  });
  return {
    schemas,
    prompts,
    streamed,
    withStructuredOutput: jest.fn((schema: unknown, opts: { name: string }) => {
      schemas[opts.name] = schema;
      return structured(opts.name);
    }),
    stream: jest.fn(async (messages: Array<{ content: unknown }>) => {
      streamed.push(String(messages[0]?.content ?? ''));
      return streamOf(ANSWER);
    }),
    invoke: jest.fn(async () => ({ content: 'There are 2 customers.', ...raw })),
    bindTools: jest.fn(),
  };
}

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function guards(information: boolean, conceptCoverage = true): GuardSettings {
  return {
    ...DEFAULT_GUARD_SETTINGS,
    conceptCoverage: { ...DEFAULT_GUARD_SETTINGS.conceptCoverage, enabled: conceptCoverage },
    information: { ...DEFAULT_GUARD_SETTINGS.information, enabled: information },
  };
}

function buildDeps(llm: any, opts: { fastPath?: boolean; information?: boolean; conceptCoverage?: boolean } = {}) {
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { rowCount: 1, columns: ['customers'], rows: [[2]], truncated: false },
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
  const sandboxService = { executeCode: jest.fn() };
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver,
    discoveryService,
    sandboxService,
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: opts.fastPath ?? true,
    guards: guards(opts.information ?? true, opts.conceptCoverage ?? true),
  });
  return { graph, tracer, emit, discoveryService, sandboxService };
}

function pack(overrides: Record<string, unknown> = {}) {
  return {
    datasets: DATASETS.map((d, i) => ({
      ...d,
      role: 'candidate',
      matchedFields: i === 0 ? ['amount'] : ['segment'],
      score: 1 - i / 10,
      reasons: ['retrieved'],
      trimmed: false,
    })),
    joins: { status: 'ok', tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] } },
    relationships: [EDGE],
    metrics: [NET_REVENUE],
    modelContext: 'Invented retail business.',
    retrieval: [],
    valueMatches: [],
    fieldValues: [{ dataset: 'customers', field: 'segment', values: ['Consumer', 'Corporate'], distinctCount: 2 }],
    verifiedExamples: [],
    ...overrides,
  } as any;
}

function input(userQuestion: string, contextPack: any = pack()) {
  return {
    userQuestion,
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: (contextPack?.datasets ?? []).map((d: any) => d.name),
    relevantDatasetDetails: (contextPack?.datasets ?? []).map((d: any) => ({ name: d.name, description: d.description, source: d.source, yaml: d.yaml })),
    contextPack,
    ontologyDatasetNames: ['orders', 'customers'],
    userPreferences: [],
    clarificationRound: 0,
  };
}

const purposes = (tracer: DataAgentTracer) => tracer.getTraces().map((t) => t.purpose);
const NET_REVENUE_CONCEPTS: RequiredConcept[] = [{ phrase: 'net revenue', kind: 'measure', mappedTo: 'net_revenue' }];
const CUSTOMER_CONCEPTS: RequiredConcept[] = [{ phrase: 'customer', kind: 'entity', mappedTo: 'customers' }];

function expectNoWarehouse(state: any, discoveryService: any, sandboxService: any) {
  expect(discoveryService.validateQuery).not.toHaveBeenCalled();
  expect(discoveryService.executeQuery).not.toHaveBeenCalled();
  expect(sandboxService.executeCode).not.toHaveBeenCalled();
  expect(state.querySpecs ?? null).toBeNull();
  expect(state.stepResults ?? null).toBeNull();
  expect(state.verificationReport ?? null).toBeNull();
  expect(state.routerQuery ?? null).toBeNull();
}

describe('Information route (DA3.6)', () => {
  describe('router', () => {
    it.each([
      ['What does net revenue mean?', NET_REVENUE_CONCEPTS],
      ['Which datasets contain customer information?', CUSTOMER_CONCEPTS],
    ])('routes "%s" to information: 2 LLM calls, no warehouse call', async (question, concepts) => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: concepts }) });
      const { graph, tracer, emit, discoveryService, sandboxService } = buildDeps(llm);
      const state = await graph.invoke(input(question));

      // The router and the Explainer's information call: two LLM calls
      expect(purposes(tracer)).toEqual(['route', 'information_narrative']);
      expect(tracer.getTraces().map((t) => t.phase)).toEqual(['router', 'explainer']);
      expectNoWarehouse(state, discoveryService, sandboxService);
      expect(state.cannotAnswer).toBeNull();
      expect(state.routing).toMatchObject({ fastPath: true, route: 'information', tier: 'information', escalated: false });
      expect(state.plan).toMatchObject({ complexity: 'information', steps: [], shouldClarify: false });
      // Streamed: message_chunk deltas, then the full text
      const chunks = emit.mock.calls.map(([e]) => e).filter((e) => e.type === 'message_chunk').map((e) => e.content);
      expect(chunks).toEqual(ANSWER);
      expect(state.explainerOutput?.narrative).toBe(ANSWER.join(''));
      expect(llm.invoke).not.toHaveBeenCalled();
      // Caveat, lineage of the datasets described, no rows
      expect(state.explainerOutput?.caveats).toEqual([INFORMATION_CAVEAT]);
      expect(state.explainerOutput?.dataLineage).toEqual({
        datasets: ['orders', 'customers'],
        joins: [{ from: 'orders', to: 'customers', on: 'customer_id = customer_id' }],
        timeWindow: null,
        filters: [],
        grain: '',
        rowCount: null,
      });
      // The router was offered the route with its rule
      expect(llm.schemas.route_question).toBe(RouterOutputWithConceptsAndInformationSchema);
      expect(llm.prompts.route_question).toContain('## Information Route');
      expect(llm.prompts.route_question).toContain('it does not ask for values from the warehouse');
      expect(llm.prompts.route_question).toContain('When unsure between **information** and a data route');
    });

    it('does not route "How many customers are there?" to information: the simple tier queries the warehouse', async () => {
      const llm = buildLlm({ route: routerOutput({ route: 'simple', query: QUERY, intent: 'Count customers', requiredConcepts: CUSTOMER_CONCEPTS }) });
      const { graph, tracer, discoveryService } = buildDeps(llm);
      const state = await graph.invoke(input('How many customers are there?'));

      expect(purposes(tracer)).toEqual(['route', 'narrative']);
      expect(state.routing?.tier).toBe('simple');
      expect(state.plan?.complexity).toBe('simple');
      expect(discoveryService.executeQuery).toHaveBeenCalledTimes(1);
      expect(state.explainerOutput?.caveats ?? []).not.toContain(INFORMATION_CAVEAT);
    });

    it('the Explainer prompt holds the metric expression and description from the pack, and no SQL is produced', async () => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: NET_REVENUE_CONCEPTS }) });
      const { graph } = buildDeps(llm);
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(llm.streamed).toHaveLength(1);
      const prompt = llm.streamed[0];
      expect(prompt).toContain(NET_REVENUE.expression);
      expect(prompt).toContain(NET_REVENUE.description);
      expect(prompt).toContain('Order amount after discount.');
      expect(prompt).toContain('Synonyms: sales, turnover');
      expect(prompt).toContain('orders_customer');
      expect(prompt).toContain('Invented retail business.');
      expect(prompt).toContain('"Consumer", "Corporate"');
      expect(prompt).toContain('Do not write a SQL query');
      expect(state.querySpecs ?? null).toBeNull();
    });

    it('an empty pack gives the no_matching_data refusal without an Explainer LLM call', async () => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: [] }) });
      const { graph, tracer, discoveryService, sandboxService } = buildDeps(llm);
      const state = await graph.invoke(input('What does churn mean?', pack({ datasets: [], metrics: [], relationships: [], fieldValues: [] })));

      expect(purposes(tracer)).toEqual(['route']);
      expectNoWarehouse(state, discoveryService, sandboxService);
      expect(state.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [] });
      expect(state.routing).toMatchObject({ route: 'information', tier: 'information' });
      expect(state.explainerOutput?.narrative).toContain('I cannot answer this question');
    });

    it('a concept the ontology does not hold gives the no_matching_data refusal (DA3.1) with the information tier', async () => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: [{ phrase: 'suppliers', kind: 'entity', mappedTo: null }] }) });
      const { graph, tracer } = buildDeps(llm);
      const state = await graph.invoke(input('What data do you have about suppliers?'));

      expect(purposes(tracer)).toEqual(['route']);
      expect(state.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['suppliers'] });
      expect(state.routing).toMatchObject({ route: 'information', tier: 'information' });
      expect(state.explainerOutput?.narrative).toContain('"suppliers"');
    });

    it('does not use web search for an information answer', async () => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: NET_REVENUE_CONCEPTS }) });
      const bound = { stream: jest.fn(), invoke: jest.fn() };
      llm.bindTools.mockReturnValue(bound);
      const emit = jest.fn();
      const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
      const graph = buildDataAgentGraph({
        llm,
        structuredLlm: llm,
        neoOntologyService: {},
        joinPathResolver: {},
        discoveryService: {},
        sandboxService: {},
        ontologyId: 'ont-1',
        connectionId: 'conn-1',
        databaseName: 'db',
        databaseType: 'postgresql',
        emit,
        tracer,
        webSearchTool: { type: 'web_search' },
        fastPath: true,
        guards: guards(true),
      });
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(bound.stream).not.toHaveBeenCalled();
      expect(bound.invoke).not.toHaveBeenCalled();
      expect(llm.stream).toHaveBeenCalledTimes(1);
      expect(state.explainerOutput?.narrative).toBe(ANSWER.join(''));
    });

    it('an information answer writes no turn summary for follow-ups', async () => {
      const llm = buildLlm({ route: routerOutput({ requiredConcepts: NET_REVENUE_CONCEPTS }) });
      const { graph } = buildDeps(llm);
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(
        buildTurnSummary({
          question: 'What does net revenue mean?',
          plan: state.plan,
          joinPlan: state.joinPlan,
          querySpecs: state.querySpecs,
          stepResults: state.stepResults,
          dataLineage: state.explainerOutput?.dataLineage,
          metrics: [],
        }),
      ).toBeNull();
    });
  });

  describe('Planner path (fast path off)', () => {
    it('the Planner gets the same outcome: 2 LLM calls, no warehouse call, tier information', async () => {
      const llm = buildLlm({ plan: plan({ requiredConcepts: NET_REVENUE_CONCEPTS, steps: [{ id: 1 }] }) });
      const { graph, tracer, discoveryService, sandboxService } = buildDeps(llm, { fastPath: false });
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(purposes(tracer)).toEqual(['plan_generation', 'information_narrative']);
      expectNoWarehouse(state, discoveryService, sandboxService);
      expect(state.plan).toMatchObject({ complexity: 'information', steps: [] });
      expect(state.joinPlan ?? null).toBeNull();
      expect(state.explainerOutput?.caveats).toEqual([INFORMATION_CAVEAT]);
      expect(state.routing).toMatchObject({ ambiguousDate: { checked: false, skippedReason: 'information' } });
      expect(routingMetadata(state.routing, state.plan, state.conceptCoverage)).toMatchObject({
        fastPath: false,
        route: null,
        tier: 'information',
      });
      expect(llm.prompts.create_plan).toContain('## Information Questions');
      expect(llm.streamed[0]).toContain(NET_REVENUE.expression);
    });

    it('an empty pack gives the no_matching_data refusal after the Planner', async () => {
      const llm = buildLlm({ plan: plan() });
      const { graph, tracer } = buildDeps(llm, { fastPath: false, conceptCoverage: false });
      const state = await graph.invoke(input('What does churn mean?', pack({ datasets: [], metrics: [], relationships: [], fieldValues: [] })));

      expect(purposes(tracer)).toEqual(['plan_generation']);
      expect(state.cannotAnswer).toMatchObject({ reason: 'no_matching_data' });
    });

    it('records the information tier when the router escalated and the Planner chose information', async () => {
      const llm = buildLlm({
        route: routerOutput({ route: 'analytical', requiredConcepts: NET_REVENUE_CONCEPTS }),
        plan: plan({ requiredConcepts: NET_REVENUE_CONCEPTS }),
      });
      const { graph, tracer } = buildDeps(llm);
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(purposes(tracer)).toEqual(['route', 'plan_generation', 'information_narrative']);
      expect(state.routing).toMatchObject({ fastPath: true, route: 'analytical', tier: 'information' });
    });
  });

  describe('setting off', () => {
    it('fast path: the router keeps its four routes, schema and prompt', async () => {
      const llm = buildLlm({ route: routerOutput({ route: 'simple', query: QUERY, requiredConcepts: CUSTOMER_CONCEPTS }) });
      const { graph, tracer } = buildDeps(llm, { information: false });
      await graph.invoke(input('How many customers are there?'));

      expect(purposes(tracer)).toEqual(['route', 'narrative']);
      expect(llm.schemas.route_question).toBe(RouterOutputWithConceptsSchema);
      expect(llm.prompts.route_question).not.toContain('Information Route');
    });

    it('fast path: a stray information route from the model goes to the analytical tier', async () => {
      const llm = buildLlm({
        route: routerOutput({ requiredConcepts: NET_REVENUE_CONCEPTS }),
        plan: plan({ complexity: 'conversational' }),
      });
      const { graph, tracer } = buildDeps(llm, { information: false });
      const state = await graph.invoke(input('What does net revenue mean?'));

      expect(purposes(tracer)).toEqual(['route', 'plan_generation', 'conversational_narrative']);
      expect(state.routing?.tier).toBe('analytical');
      expect(state.explainerOutput?.caveats ?? []).not.toContain(INFORMATION_CAVEAT);
    });

    it('Planner path: the Planner keeps its three complexities', async () => {
      const llm = buildLlm({ plan: plan({ complexity: 'conversational' }) });
      const { graph, tracer } = buildDeps(llm, { fastPath: false, information: false });
      await graph.invoke(input('What does net revenue mean?'));

      expect(purposes(tracer)).toEqual(['plan_generation', 'conversational_narrative']);
      expect(llm.prompts.create_plan).not.toContain('Information Questions');
      const schema = llm.schemas.create_plan as any;
      expect(schema.shape.complexity.options).toEqual(['simple', 'analytical', 'conversational']);
    });

    it('both guards off: the router schema is the one before epic #166', () => {
      expect(routerOutputSchemaFor({})).toBe(RouterOutputSchema);
      expect(routerOutputSchemaFor({ conceptCoverage: false, requirementsCheck: false, information: false })).toBe(RouterOutputSchema);
      expect(routerOutputSchemaFor({ conceptCoverage: true })).toBe(RouterOutputWithConceptsSchema);
      expect(routerOutputSchemaFor({ information: true })).toBe(RouterOutputWithInformationSchema);
      expect(routerOutputSchemaFor({ conceptCoverage: true, information: true })).toBe(RouterOutputWithConceptsAndInformationSchema);
      expect(RouterOutputWithInformationSchema.shape.route.options).toContain('information');
      expect((planOutputSchemaFor({ information: true }) as any).shape.complexity.options).toContain('information');
      expect((planOutputSchemaFor({}) as any).shape.complexity.options).toEqual(['simple', 'analytical', 'conversational']);
    });

    it('works with the requirements check on (DA3.3)', () => {
      const router = routerOutputSchemaFor({ conceptCoverage: true, requirementsCheck: true, information: true }) as any;
      expect(Object.keys(router.shape)).toEqual(expect.arrayContaining(['requiredConcepts', 'requirements']));
      expect(router.shape.route.options).toContain('information');
      const plan = planOutputSchemaFor({ conceptCoverage: true, requirementsCheck: true, information: true }) as any;
      expect(Object.keys(plan.shape)).toEqual(expect.arrayContaining(['requiredConcepts', 'requirements']));
      expect(plan.shape.complexity.options).toContain('information');
    });
  });
});

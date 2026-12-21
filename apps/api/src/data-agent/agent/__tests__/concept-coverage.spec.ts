/**
 * DA3.1 (#168, absorbs #146) — a question whose concept has no ontology term
 * is refused in code: `cannotAnswer` with reason `no_matching_data`, the
 * concept named, no SQL and no clarification, on the fast path and after the
 * Planner. With `dataAgent.guards.conceptCoverage.enabled` off nothing changes.
 *
 * Runs the real graph with real nodes and the real tracer; only the LLM, the
 * warehouse, the join path resolver and Neo4j are mocked.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { RouterOutputSchema, RouterOutputWithConceptsSchema } from '../nodes/router.node';
import { DEFAULT_GUARD_SETTINGS, GuardSettings } from '../../../common/schemas/settings.schema';
import type { RequiredConcept, RouterOutput, RouterQuery } from '../types';
import { routingMetadata } from '../agent.service';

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
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n    label: order amount\n    ai_context:\n      synonyms: [sales, turnover]\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers who place orders',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
];

const GOOD_SQL =
  'SELECT c."state", SUM(o."amount") AS "sales" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."state"';

const QUERY: RouterQuery = {
  sql: GOOD_SQL,
  description: 'Sales by customer state',
  datasetsUsed: ['orders', 'customers'],
  relationshipsUsed: ['orders_customer'],
  measureDatasets: ['orders'],
  groupByColumns: ['state'],
  expectedColumns: ['state', 'sales'],
  reconcileSql: null,
  chart: null,
  assumptions: [],
  timeWindow: null,
  filters: [],
};

const CLARIFY = [{ question: 'What do you mean by loyalty program?', assumption: 'Customers with many orders' }];
const LOYALTY: RequiredConcept[] = [
  { phrase: 'customers', kind: 'entity', mappedTo: 'customers' },
  { phrase: 'loyalty program', kind: 'entity', mappedTo: null },
];

function routerOutput(overrides: Partial<RouterOutput> = {}): RouterOutput {
  return {
    route: 'simple',
    intent: 'Sales by state',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: QUERY,
    ...overrides,
  };
}

function plan(overrides: Record<string, unknown> = {}) {
  return {
    complexity: 'simple',
    intent: 'Sales by state',
    metrics: ['sales'],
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
        description: 'Sales by state',
        strategy: 'sql',
        dependsOn: [],
        datasets: ['orders', 'customers'],
        expectedOutput: 'state, sales',
        chartType: null,
        measureDatasets: ['orders'],
        groupByDatasets: ['customers'],
      },
    ],
    ...overrides,
  };
}

const SQL_BUILDER_QUERIES = {
  queries: [
    {
      stepId: 1,
      description: 'Sales by state',
      fullSql: GOOD_SQL,
      expectedColumns: ['state', 'sales'],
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

function buildLlm(answers: { route?: RouterOutput | null; plan?: Record<string, unknown> }) {
  const schemas: Record<string, unknown> = {};
  const prompts: Record<string, string> = {};
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      prompts[name] = String(messages[0]?.content ?? '');
      switch (name) {
        case 'route_question':
          return { parsed: answers.route ?? null, raw };
        case 'create_plan':
          return { parsed: answers.plan ?? plan(), raw };
        case 'generate_queries':
          return { parsed: SQL_BUILDER_QUERIES, raw };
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
    invoke: jest.fn(async () => ({ content: 'Texas leads sales.', ...raw })),
    bindTools: jest.fn(),
  };
}

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function guardsWith(enabled: boolean): GuardSettings {
  // The information route (DA3.6) also changes the router schema; it is
  // covered by its own spec and kept off here so only this guard varies.
  return {
    ...DEFAULT_GUARD_SETTINGS,
    conceptCoverage: { ...DEFAULT_GUARD_SETTINGS.conceptCoverage, enabled },
    information: { ...DEFAULT_GUARD_SETTINGS.information, enabled: false },
  };
}

function buildDeps(llm: any, opts: { fastPath?: boolean; conceptCoverage?: boolean } = {}) {
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { rowCount: 2, columns: ['state', 'sales'], rows: [['TX', 100], ['CA', 80]], truncated: false },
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
    fastPath: opts.fastPath ?? true,
    guards: guardsWith(opts.conceptCoverage ?? true),
  });
  return { graph, tracer, emit, discoveryService };
}

function input(userQuestion: string) {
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
    relevantDatasets: ['orders', 'customers'],
    relevantDatasetDetails: DATASETS,
    contextPack: {
      datasets: DATASETS.map((d, i) => ({ ...d, role: 'candidate', matchedFields: [], score: 1 - i / 10, reasons: ['retrieved'], trimmed: false })),
      relationships: [EDGE],
      metrics: [],
      retrieval: [],
      valueMatches: [],
      verifiedExamples: [],
    } as any,
    ontologyDatasetNames: ['orders', 'customers'],
    userPreferences: [],
    clarificationRound: 0,
  };
}

const LOYALTY_QUESTION = 'How many customers are enrolled in our loyalty program?';
const purposes = (tracer: DataAgentTracer) => tracer.getTraces().map((t) => t.purpose);

function expectNoMatchingData(state: any, discoveryService: any, concept: string) {
  expect(state.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: [concept] });
  // No SQL and no clarification
  expect(discoveryService.validateQuery).not.toHaveBeenCalled();
  expect(discoveryService.executeQuery).not.toHaveBeenCalled();
  expect(state.querySpecs ?? null).toBeNull();
  expect(state.plan?.shouldClarify ?? false).toBe(false);
  expect(state.plan?.clarificationQuestions ?? []).toEqual([]);
  // The Explainer's refusal names the concept and the related data, without an LLM call
  expect(state.explainerOutput?.narrative).toContain(`"${concept}"`);
  expect(state.explainerOutput?.narrative).toContain('**orders**');
  expect(state.explainerOutput?.caveats.join(' ')).toContain(concept);
  expect(state.conceptCoverage).toEqual({ checked: true, missing: [concept] });
}

describe('Concept coverage guard (DA3.1)', () => {
  describe('fast path', () => {
    it('refuses a question about a concept absent from the ontology instead of asking a clarification', async () => {
      const llm = buildLlm({
        route: routerOutput({ route: 'clarify', query: null, clarificationQuestions: CLARIFY, requiredConcepts: LOYALTY }),
      });
      const { graph, tracer, discoveryService, emit } = buildDeps(llm);
      const state = await graph.invoke(input(LOYALTY_QUESTION));

      // One LLM call: the router. The refusal is written in code.
      expect(purposes(tracer)).toEqual(['route']);
      expectNoMatchingData(state, discoveryService, 'loyalty program');
      expect(state.routing?.conceptCoverage).toEqual({ checked: true, missing: ['loyalty program'] });
      // The routing event carries the check
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'phase_artifact',
          phase: 'router',
          artifact: expect.objectContaining({ routing: expect.objectContaining({ conceptCoverage: { checked: true, missing: ['loyalty program'] } }) }),
        }),
      );
      // The router asked for requiredConcepts and was told the rule
      expect(llm.schemas.route_question).toBe(RouterOutputWithConceptsSchema);
      expect(llm.prompts.route_question).toContain('is **missing data**, not an ambiguity');
    });

    it('refuses even when the router chose the simple tier with a substitute query', async () => {
      const llm = buildLlm({
        route: routerOutput({ requiredConcepts: [{ phrase: 'employee salary cost', kind: 'measure', mappedTo: 'orders.amount_salary' }] }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm);
      const state = await graph.invoke(input('What is the total employee salary cost for each store?'));

      expect(purposes(tracer)).toEqual(['route']);
      expectNoMatchingData(state, discoveryService, 'employee salary cost');
    });

    it('answers a question that uses a synonym of an existing field', async () => {
      const llm = buildLlm({
        route: routerOutput({
          requiredConcepts: [
            { phrase: 'sales', kind: 'measure', mappedTo: null },
            { phrase: 'state', kind: 'attribute', mappedTo: 'customers.state' },
          ],
        }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm);
      const state = await graph.invoke(input('Total sales by customer state'));

      expect(purposes(tracer)).toEqual(['route', 'narrative']);
      expect(state.cannotAnswer).toBeNull();
      expect(discoveryService.executeQuery).toHaveBeenCalledTimes(1);
      expect(state.routing?.conceptCoverage).toEqual({ checked: true, missing: [] });
      expect(state.explainerOutput?.narrative).toBe('Texas leads sales.');
    });

    it('an uncovered attribute alone does not refuse: clarification stays as before', async () => {
      const llm = buildLlm({
        route: routerOutput({
          route: 'clarify',
          query: null,
          clarificationQuestions: CLARIFY,
          requiredConcepts: [
            { phrase: 'customers', kind: 'entity', mappedTo: 'customers' },
            { phrase: 'loyalty program', kind: 'attribute', mappedTo: null },
          ],
        }),
      });
      const { graph, tracer } = buildDeps(llm);
      const state = await graph.invoke(input(LOYALTY_QUESTION));

      expect(purposes(tracer)).toEqual(['route']);
      expect(state.cannotAnswer).toBeNull();
      expect(state.plan).toMatchObject({ shouldClarify: true, clarificationQuestions: CLARIFY });
    });

    it('refuses after the Planner when the router escalated to the analytical tier', async () => {
      const llm = buildLlm({
        route: routerOutput({ route: 'analytical', query: null, requiredConcepts: [{ phrase: 'customers', kind: 'entity', mappedTo: 'customers' }] }),
        plan: plan({ shouldClarify: true, clarificationQuestions: CLARIFY, requiredConcepts: LOYALTY }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm);
      const state = await graph.invoke(input(LOYALTY_QUESTION));

      expect(purposes(tracer)).toEqual(['route', 'plan_generation']);
      expectNoMatchingData(state, discoveryService, 'loyalty program');
      expect(state.routing?.conceptCoverage).toEqual({ checked: true, missing: ['loyalty program'] });
    });

    it('records a check that could not run (no concepts reported) and states it as a caveat', async () => {
      const { graph, tracer } = buildDeps(buildLlm({ route: routerOutput() }));
      const state = await graph.invoke(input('Total sales by customer state'));

      expect(purposes(tracer)).toEqual(['route', 'narrative']);
      expect(state.routing?.conceptCoverage).toEqual({ checked: false, missing: [] });
      expect(state.explainerOutput?.caveats.join(' ')).toContain('did not run');
    });
  });

  describe('Planner path (fast path off)', () => {
    it('refuses a question about a concept absent from the ontology instead of asking a clarification', async () => {
      const llm = buildLlm({
        plan: plan({
          shouldClarify: true,
          clarificationQuestions: CLARIFY,
          requiredConcepts: [{ phrase: 'website visitors', kind: 'measure', mappedTo: null }],
        }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm, { fastPath: false });
      const state = await graph.invoke(input('How many website visitors did we have last month?'));

      expect(purposes(tracer)).toEqual(['plan_generation']);
      expectNoMatchingData(state, discoveryService, 'website visitors');
      expect(state.routing).toBeNull();
      expect(routingMetadata(state.routing, state.plan, state.conceptCoverage)).toMatchObject({
        fastPath: false,
        conceptCoverage: { checked: true, missing: ['website visitors'] },
      });
      expect(llm.prompts.create_plan).toContain('is **missing data**, not an ambiguity');
    });

    it('answers when every measure and entity is covered', async () => {
      const llm = buildLlm({
        plan: plan({ requiredConcepts: [{ phrase: 'sales', kind: 'measure', mappedTo: 'orders.amount' }] }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm, { fastPath: false });
      const state = await graph.invoke(input('Total sales by customer state'));

      expect(purposes(tracer)).toEqual(['plan_generation', 'query_generation', 'narrative']);
      expect(state.cannotAnswer).toBeNull();
      expect(discoveryService.executeQuery).toHaveBeenCalled();
      expect(state.conceptCoverage).toEqual({ checked: true, missing: [] });
    });
  });

  describe('setting off', () => {
    it('fast path: the router asks its clarification as before, with the previous schema and prompt', async () => {
      const llm = buildLlm({
        route: routerOutput({ route: 'clarify', query: null, clarificationQuestions: CLARIFY, requiredConcepts: LOYALTY }),
      });
      const { graph, tracer, discoveryService } = buildDeps(llm, { conceptCoverage: false });
      const state = await graph.invoke(input(LOYALTY_QUESTION));

      expect(purposes(tracer)).toEqual(['route']);
      expect(state.cannotAnswer).toBeNull();
      expect(state.plan).toMatchObject({ shouldClarify: true, clarificationQuestions: CLARIFY });
      expect(state.routing?.conceptCoverage).toBeUndefined();
      expect(state.conceptCoverage).toBeNull();
      expect(discoveryService.executeQuery).not.toHaveBeenCalled();
      expect(llm.schemas.route_question).toBe(RouterOutputSchema);
      expect(llm.prompts.route_question).not.toContain('Required Concepts');
    });

    it('Planner path: the Planner asks its clarification as before', async () => {
      const llm = buildLlm({
        plan: plan({
          shouldClarify: true,
          clarificationQuestions: CLARIFY,
          requiredConcepts: [{ phrase: 'website visitors', kind: 'measure', mappedTo: null }],
        }),
      });
      const { graph, tracer } = buildDeps(llm, { fastPath: false, conceptCoverage: false });
      const state = await graph.invoke(input('How many website visitors did we have last month?'));

      expect(purposes(tracer)).toEqual(['plan_generation']);
      expect(state.cannotAnswer).toBeNull();
      expect(state.plan).toMatchObject({ shouldClarify: true, clarificationQuestions: CLARIFY });
      expect(state.conceptCoverage).toBeNull();
      expect(routingMetadata(state.routing, state.plan, state.conceptCoverage)).toEqual({
        fastPath: false,
        route: null,
        tier: 'clarify',
        escalated: false,
        repairs: 0,
      });
      expect(llm.prompts.create_plan).not.toContain('Required Concepts');
    });
  });
});

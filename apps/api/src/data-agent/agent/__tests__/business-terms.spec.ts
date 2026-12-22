/**
 * BO.13 (#215) — the Data Agent with business concepts in the context pack
 * (grounding always reads the business layer, #538):
 * - a question about a concept the business model defines but no data is
 *   mapped to (status `none`) is refused with `no_data_yet`, the concept's
 *   display name and definition, no SQL and no clarification;
 * - a synonym that exists only on a mapped concept is covered by it;
 * - "what does X mean?" quotes the concept's definition, labelled by source;
 * - a business link with no declared join still ends in `cannotAnswer`;
 * - the "Business terms" prompt block carries the rule sentence.
 *
 * Runs the real graph with real nodes and the real tracer; only the LLM (a
 * stub model), the warehouse, the join path resolver and Neo4j are mocked.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { DEFAULT_GUARD_SETTINGS, GuardSettings } from '../../../common/schemas/settings.schema';
import type { RequiredConcept, RouterOutput, RouterQuery } from '../types';
import type { ContextPackConcept, ContextPackConceptRelationship } from '../../../ontologies/grounding/grounding.types';
import { BUSINESS_TERMS_RULE } from '../prompts/metrics.prompt';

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
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers who place orders',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
  {
    name: 'vendor_master',
    source: 'shop.vendor_master',
    description: 'Vendors',
    yaml: 'name: vendor_master\nfields:\n  - name: vendor_id\n  - name: vendor_name\n',
  },
];

const SUPPLIER_NO_DATA: ContextPackConcept = {
  name: 'Supplier',
  displayName: 'Supplier',
  description: 'A company we buy goods from.',
  synonyms: ['vendor'],
  status: 'none',
  mapsTo: [],
  matchedBy: 'lexical',
  rules: ['Every supplier has a tax id'],
};
const CLIENT: ContextPackConcept = {
  name: 'Customer',
  displayName: 'Customer',
  description: 'A person or company that buys from us.',
  synonyms: ['client'],
  status: 'mapped',
  mapsTo: ['customers'],
  matchedBy: 'lexical',
};
const SUPPLIER_MAPPED: ContextPackConcept = { ...SUPPLIER_NO_DATA, status: 'mapped', mapsTo: ['vendor_master'] };
const BUYS_FROM: ContextPackConceptRelationship = {
  key: 'Customer.buys_from',
  sentences: ['Customer buys from Supplier'],
  concepts: ['Customer', 'Supplier'],
};

const GOOD_SQL =
  'SELECT c."state", SUM(o."amount") AS "sales" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."state"';

const QUERY: RouterQuery = {
  sql: GOOD_SQL,
  description: 'Sales by client state',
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
    intent: 'Suppliers',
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
    steps: [
      {
        id: 1,
        description: 'Orders per vendor',
        strategy: 'sql',
        dependsOn: [],
        datasets: ['customers', 'vendor_master'],
        expectedOutput: 'customer, vendor',
        chartType: null,
        measureDatasets: ['customers'],
        groupByDatasets: ['vendor_master'],
      },
    ],
    ...overrides,
  };
}

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

function buildLlm(answers: { route?: RouterOutput | null; plan?: Record<string, unknown> }) {
  const prompts: Record<string, string> = {};
  const invoked: string[] = [];
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      prompts[name] = String(messages[0]?.content ?? '');
      switch (name) {
        case 'route_question':
          return { parsed: answers.route ?? null, raw };
        case 'create_plan':
          return { parsed: answers.plan ?? plan(), raw };
        case 'generate_queries':
          return {
            parsed: {
              queries: [
                {
                  stepId: 1,
                  description: 'q',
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
            },
            raw,
          };
        default:
          throw new Error(`unexpected structured call ${name}`);
      }
    }),
  });
  return {
    prompts,
    invoked,
    withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => structured(opts.name)),
    invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
      invoked.push(String(messages[0]?.content ?? ''));
      return { content: 'In the business model, a supplier is a company we buy goods from.', ...raw };
    }),
    bindTools: jest.fn(),
  };
}

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function guards(information: boolean): GuardSettings {
  return {
    ...DEFAULT_GUARD_SETTINGS,
    conceptCoverage: { ...DEFAULT_GUARD_SETTINGS.conceptCoverage, enabled: true },
    information: { ...DEFAULT_GUARD_SETTINGS.information, enabled: information },
  };
}

function buildDeps(llm: any, opts: { fastPath?: boolean; information?: boolean; connected?: boolean } = {}) {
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
    getTopology: jest.fn().mockResolvedValue({ datasets: ['customers', 'orders', 'vendor_master'], edges: [EDGE] }),
    resolve: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
      names.includes('vendor_master')
        ? { status: 'not_connected', disconnected: names.filter((n) => n !== 'vendor_master').map((n) => [n, 'vendor_master']) }
        : { status: 'ok', tree: { datasets: names, bridgeDatasets: [], edges: [EDGE] } },
    ),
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
    guards: guards(opts.information ?? false),
  });
  return { graph, tracer, discoveryService, joinPathResolver };
}

function input(
  userQuestion: string,
  concepts: ContextPackConcept[],
  conceptRelationships: ContextPackConceptRelationship[] = [],
  datasetNames = ['orders', 'customers'],
) {
  const datasets = DATASETS.filter((d) => datasetNames.includes(d.name));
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
    relevantDatasets: datasets.map((d) => d.name),
    relevantDatasetDetails: datasets,
    // What DataAgentAgentService.semanticContextFromPack gives for this pack
    semanticContext: { metrics: [], modelContext: null, businessTerms: { concepts, relationships: conceptRelationships } },
    contextPack: {
      datasets: datasets.map((d, i) => ({ ...d, role: 'candidate', matchedFields: [], score: 1 - i / 10, reasons: ['retrieved'], trimmed: false })),
      relationships: [EDGE],
      metrics: [],
      retrieval: [],
      valueMatches: [],
      verifiedExamples: [],
      concepts,
      conceptRelationships,
      warnings: [],
    } as any,
    ontologyDatasetNames: ['orders', 'customers', 'vendor_master'],
    userPreferences: [],
    clarificationRound: 0,
  };
}

const SUPPLIERS: RequiredConcept[] = [{ phrase: 'suppliers', kind: 'entity', mappedTo: null }];
const SENTENCE = 'The business model defines Supplier, but no data is mapped to it yet.';

function expectNoDataYet(state: any, discoveryService: any) {
  expect(state.cannotAnswer).toMatchObject({
    reason: 'no_data_yet',
    missingConcepts: ['suppliers'],
    concepts: [{ name: 'Supplier', displayName: 'Supplier', definition: 'A company we buy goods from.' }],
  });
  // No SQL and no clarification
  expect(discoveryService.validateQuery).not.toHaveBeenCalled();
  expect(discoveryService.executeQuery).not.toHaveBeenCalled();
  expect(state.querySpecs ?? null).toBeNull();
  expect(state.plan?.shouldClarify ?? false).toBe(false);
  expect(state.plan?.clarificationQuestions ?? []).toEqual([]);
  // Written in code: the display name, the definition, the caveat
  expect(state.explainerOutput.narrative).toContain(SENTENCE);
  expect(state.explainerOutput.narrative).toContain('A company we buy goods from.');
  expect(state.explainerOutput.caveats).toEqual([
    'The business model defines Supplier, but no data is mapped to it yet; no query was run.',
  ]);
  expect(state.conceptCoverage).toEqual({ checked: true, missing: ['suppliers'], noDataYet: ['Supplier'] });
}

describe('Business concepts in the Data Agent (BO.13)', () => {
  it('fast path: a concept with status none is refused with no_data_yet, not a clarification', async () => {
    const llm = buildLlm({
      route: routerOutput({
        route: 'clarify',
        query: null,
        clarificationQuestions: [{ question: 'Which suppliers?', assumption: 'All' }],
        requiredConcepts: SUPPLIERS,
      }),
    });
    const { graph, tracer, discoveryService } = buildDeps(llm);
    const state = await graph.invoke(input('How many suppliers do we have?', [SUPPLIER_NO_DATA]));

    expectNoDataYet(state, discoveryService);
    expect(tracer.getTraces().map((t) => t.purpose)).toEqual(['route']);
    // The router saw the Business terms block with its rule
    expect(llm.prompts.route_question).toContain('## Business terms');
    expect(llm.prompts.route_question).toContain(BUSINESS_TERMS_RULE);
    expect(llm.prompts.route_question).toContain('**Supplier**: A company we buy goods from. Also called: vendor. Data: none mapped yet.');
  });

  it('Planner: a concept with status none is refused with no_data_yet before grounding', async () => {
    const llm = buildLlm({ plan: plan({ shouldClarify: true, clarificationQuestions: [{ question: 'Which?', assumption: 'All' }], requiredConcepts: SUPPLIERS }) });
    const { graph, discoveryService, joinPathResolver } = buildDeps(llm, { fastPath: false });
    const state = await graph.invoke(input('How many suppliers do we have?', [SUPPLIER_NO_DATA]));

    expectNoDataYet(state, discoveryService);
    expect(joinPathResolver.resolve).not.toHaveBeenCalled();
    expect(llm.prompts.create_plan).toContain(BUSINESS_TERMS_RULE);
  });

  it('a phrase that matches nothing keeps no_matching_data', async () => {
    const llm = buildLlm({
      route: routerOutput({ route: 'analytical', query: null, requiredConcepts: [{ phrase: 'warehouses', kind: 'entity', mappedTo: null }] }),
    });
    const { graph } = buildDeps(llm);
    const state = await graph.invoke(input('How many warehouses do we have?', [SUPPLIER_NO_DATA]));
    expect(state.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['warehouses'] });
    expect(state.cannotAnswer!.concepts).toBeUndefined();
  });

  it('a synonym that exists only on a mapped concept is covered by it: the query runs', async () => {
    const llm = buildLlm({
      route: routerOutput({ requiredConcepts: [{ phrase: 'clients', kind: 'entity', mappedTo: null }] }),
    });
    const { graph, discoveryService } = buildDeps(llm);
    const state = await graph.invoke(input('Sales by state of our clients', [CLIENT]));
    expect(state.cannotAnswer ?? null).toBeNull();
    expect(state.conceptCoverage).toEqual({ checked: true, missing: [] });
    expect(discoveryService.executeQuery).toHaveBeenCalled();
  });

  it('a business link without a declared join does not produce a join: cannotAnswer, no SQL', async () => {
    const llm = buildLlm({ plan: plan({ requiredConcepts: [{ phrase: 'clients', kind: 'entity', mappedTo: 'customers' }] }) });
    const { graph, discoveryService } = buildDeps(llm, { fastPath: false });
    const state = await graph.invoke(
      input('Which client buys from which vendor?', [CLIENT, SUPPLIER_MAPPED], [BUYS_FROM], ['orders', 'customers', 'vendor_master']),
    );
    expect(state.cannotAnswer).toMatchObject({ missingJoins: ['customers <-> vendor_master'] });
    expect(state.cannotAnswer!.reason).toContain('no relationship path');
    expect(discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(discoveryService.executeQuery).not.toHaveBeenCalled();
    // The Planner saw the link as a sentence, under the rule, never as a join
    expect(llm.prompts.create_plan).toContain('- Customer buys from Supplier');
    expect(llm.prompts.create_plan).not.toContain('buys_from:');
  });

  it('information route: "what does supplier mean?" quotes the concept definition with its source, no SQL', async () => {
    const llm = buildLlm({
      route: routerOutput({ route: 'information', query: null, requiredConcepts: SUPPLIERS }),
    });
    const { graph, discoveryService } = buildDeps(llm, { information: true });
    const state = await graph.invoke(input('What do suppliers mean for us?', [SUPPLIER_NO_DATA], [], []));

    // Defined in the business model: not refused even though no data is mapped yet
    expect(state.cannotAnswer ?? null).toBeNull();
    expect(discoveryService.validateQuery).not.toHaveBeenCalled();
    const prompt = llm.invoked[0];
    expect(prompt).toContain('## Business definitions (source: business model)');
    expect(prompt).toContain('Source: business model, concept Supplier');
    expect(prompt).toContain('Definition: A company we buy goods from.');
    expect(prompt).toContain('Rules (source: business model): Every supplier has a tax id');
    expect(prompt).toContain('Data: no data is mapped to this concept yet.');
    expect(prompt).toContain('8. Say where each definition comes from');
    expect(state.explainerOutput!.narrative).toContain('In the business model');
  });
});

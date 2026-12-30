/**
 * #674: whole answers over a query dataset, from `executeAgent` down, standard
 * and Deep research, and what is made of them: follow-ups, starter questions,
 * the MCP tools and the audit event. The graphs and nodes are the real ones;
 * the models, grounding, the business read services, Neo4j and the warehouse
 * are fakes. A marker stands inside the dataset's query: it may reach the
 * warehouse and nothing else.
 */
import { openAccess } from '../../../../test/helpers/open-access';
import { Logger } from '@nestjs/common';
import { AIMessage } from '@langchain/core/messages';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { currentAiUsage, type AiUsageContext } from '../../../ai-usage/ai-usage-context';
import { DataAgentAgentService } from '../agent.service';
import { answerCompletedAuditMeta } from '../../feedback/answer-feedback.types';
import { McpToolsService } from '../../../mcp/mcp-tools.service';
import { NeoOntologyService } from '../../../ontologies/neo-ontology.service';
import { buildGraphPayload } from '../../../ontologies/utils/graph-payload.util';
import { modelParts, templateQuestions } from '../../../ontologies/suggestions/starter-questions';
import { makeMcpAuth } from '../../../../test/helpers/mcp-test-utils';
import { makeBusinessLayer } from '../../../../test/fixtures/business-layer.fixture';
import { readerOverLayer } from '../../../../test/helpers/business-concept-reads.fake';
import { testAnswerModel } from '../../../../test/helpers/answer-model';
import { ENVIRONMENT_CHOICE, fixedModelChoice } from '../../../../test/helpers/model-choice';

const MARKER = 'QDS_MARKER_run';
const QUERY = `SELECT c.customer_id, c.state FROM sales.customers_raw c WHERE c.segment <> '${MARKER}'`;
const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const MODEL = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'orders', source: 'db.public.orders', fields: [field('order_id'), field('customer_id'), field('amount')] },
        { name: 'big_customers', source: QUERY, primary_key: ['customer_id'], fields: [field('customer_id'), field('state')] },
      ],
      relationships: [{ name: 'orders_customer', from: 'orders', to: 'big_customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
      metrics: [{ name: 'revenue', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount)' }] } }],
    },
  ],
};
const SOURCES = [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }];
const STATEMENT_SOURCES = [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', dbType: 'postgresql' }];
const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'big_customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };

const PACK_DATASETS = [
  { name: 'orders', source: 'db.public.orders', description: 'Orders', yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n' },
  {
    name: 'big_customers',
    source: '',
    sourceKind: 'query' as const,
    sourceTables: ['db.sales.customers_raw'],
    description: 'Customers',
    yaml: 'name: big_customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
];

const PACK = {
  ontologyId: ONTOLOGY_ID,
  datasets: PACK_DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
  joins: { status: 'ok', tree: { datasets: ['orders', 'big_customers'], bridgeDatasets: [], edges: [EDGE] } },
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

const SQL = 'SELECT b.state, SUM(o.amount) AS revenue FROM public.orders o JOIN big_customers b ON o.customer_id = b.customer_id GROUP BY b.state';
const SHAPE = {
  relationshipsUsed: ['orders_customer'],
  datasetsUsed: ['orders', 'big_customers'],
  measureDatasets: ['orders'],
  groupByColumns: ['state'],
  reconcileSql: null,
  chart: null,
  expectedColumns: ['state', 'revenue'],
};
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
  steps: [{ id: 1, description: 'Revenue by state', strategy: 'sql', dependsOn: [], datasets: SHAPE.datasetsUsed, expectedOutput: 'state, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['big_customers'] }],
};
const BRIEF = {
  interpretation: 'Revenue by customer state',
  concepts: [{ name: 'Customer', role: 'entity' }],
  population: null,
  timeScope: null,
  subQuestions: [{ id: 'sq1', text: 'Revenue by customer state', purpose: 'the answer', dependsOn: [], concepts: ['Customer'] }],
  noData: [],
  assumptions: [],
  alternatives: [],
};

/** The probes of the scripted investigation loop: one that runs, and one the warehouse refuses. */
const PROBE = 'SELECT COUNT(*) AS n FROM big_customers';
const BROKEN_PROBE = 'SELECT COUNT(*) AS broken FROM big_customers';
/** The loop's turns, in order: search again, two probes, the submit that answers. */
const TOOL_TURNS = [
  { name: 'retrieve', args: { query: 'customers by state' } },
  { name: 'probe_sql', args: { sql: PROBE, purpose: 'Count the customers' } },
  { name: 'probe_sql', args: { sql: BROKEN_PROBE, purpose: 'Count them again' } },
  { name: 'submit', args: { sql: SQL, measures: ['revenue'], assumptions: [] } },
];

/** `deep_research` pins the investigation mode `pipeline`; `deep_research_tools` runs `tools`, the default (#970). */
type Mode = 'standard' | 'deep_research' | 'deep_research_tools';

const raw = () => ({ usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

async function run(route: 'simple' | 'analytical', mode: Mode = 'standard') {
  const investigation = mode === 'deep_research_tools' ? 'tools' : 'pipeline';
  /** Everything a model was given. */
  const prompts: Array<{ call: string; text: string }> = [];
  /** Who and what each model call is recorded for (#989). */
  const usage: Array<AiUsageContext | undefined> = [];
  const note = (call: string, messages: unknown) => {
    prompts.push({ call, text: JSON.stringify(messages) });
    usage.push(currentAiUsage());
  };
  const routed = {
    route,
    intent: 'Revenue by state',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: route === 'simple' ? { sql: SQL, description: 'Revenue by state', assumptions: [], timeWindow: null, filters: [], ...SHAPE } : null,
  };
  const replies: Record<string, unknown> = {
    route_question: routed,
    create_plan: PLAN,
    generate_queries: { queries: [{ stepId: 1, description: 'd', fullSql: SQL, notes: '', ...SHAPE }] },
    write_research_brief: BRIEF,
    research_reflect: { decision: 'continue', reason: 'r', add: [], drop: [] },
  };
  const llm: any = {
    withStructuredOutput: (_s: unknown, o: { name: string }) => ({
      invoke: async (messages: unknown) => {
        note(o.name, messages);
        return { parsed: replies[o.name] ?? null, raw: raw() };
      },
    }),
    invoke: async (messages: unknown) => {
      note('text', messages);
      return { content: 'Texas leads revenue.', ...raw() };
    },
    bindTools: (tools: Array<{ name: string }>) => ({
      invoke: async (messages: any) => {
        if (!tools.some((t) => t.name === 'submit')) {
          note('scope_tools', messages);
          return new AIMessage('ready');
        }
        // A later turn carries the tool results of the earlier ones
        note('investigate', messages);
        const turn = messages.filter((m: any) => m._getType() === 'tool').length;
        return new AIMessage({ content: '', tool_calls: [{ ...TOOL_TURNS[turn], id: `call_${turn}`, type: 'tool_call' as const }], ...raw() });
      },
    }),
  };

  const statements: string[] = [];
  const discovery: any = {
    validateQuery: jest.fn(async (_c: string, sql: string) => {
      statements.push(sql);
      return { data: { ok: true }, timings };
    }),
    executeQuery: jest.fn(async (_c: string, sql: string) => {
      statements.push(sql);
      // A database error that echoes the whole statement, the dataset's query with it
      if (sql.includes('AS broken')) throw new Error(`column "broken" does not exist in ${sql}`);
      const data = sql.includes('corroborate_total')
        ? { columns: ['corroborate_total_1'], rows: [[180]], rowCount: 1 }
        : { columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], rowCount: 2, truncated: false };
      return { data, timings };
    }),
  };

  const prisma = mockDeep<PrismaClient>();
  prisma.dataChat.findFirst.mockResolvedValue({
    id: 'chat-1',
    ownerId: 'user-1',
    ontologyId: ONTOLOGY_ID,
    ontology: { id: ONTOLOGY_ID, name: 'Shop', status: 'ready', sourceModelHash: 'h', semanticModel: { id: 'sm-1', modelVersion: 1, updatedAt: new Date(0), model: MODEL, sources: SOURCES } },
  } as any);
  prisma.dataChatMessage.findMany.mockResolvedValue([]);

  const models: Record<string, unknown> = {};
  const info: Record<string, unknown> = {};
  for (const k of ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'researchScope', 'researchReflect', 'researchReport', 'research_investigate']) {
    models[k] = llm;
    info[k] = { model: 'm', reasoningEffort: 'low' };
  }

  // The business layer of the run: one concept over the query dataset, with the semantic model that holds the marker
  const layer = makeBusinessLayer(ONTOLOGY_ID) as any;
  const document = { name: 'Customer', type: 'EntityType', description: 'A customer' };
  layer.ontology = { id: ONTOLOGY_ID, name: 'Shop', description: null, semanticModelName: 'shop', semanticModel: MODEL };
  const mapping = { concept: 'Customer', object_mappings: [{ expression: 'big_customers.customer_id' }] };
  layer.concepts = [{ id: 'c-1', name: 'Customer', version: 1, origin: 'user', reviewStatus: 'reviewed', position: 0, updatedAt: new Date(0), document, mapping }];
  layer.document = { ...layer.document, concepts: [document] };
  layer.mappings = [mapping];

  const stored: unknown[] = [];
  const traces: unknown[] = [];
  const service = new DataAgentAgentService(
    prisma as any,
    {
      getChatModel: () => llm,
      getPhaseModels: async () => ({ models, info }),
      getToolCallingModel: async () => ({ model: models.research_scope ?? models.default, withoutReasoning: null }),
      getDefaultProvider: async () => 'openai',
      modelFacts: async () => [],
      resolveModelName: async () => 'm',
    } as any,
    {
      buildContextPack: async () => PACK,
      loadBusinessCatalog: async () => ({ concepts: [{ name: 'Customer', displayName: 'Customer', status: 'mapped', mapsTo: ['big_customers'] }], relationships: [] }),
      loadConceptMappingFields: async () => new Map(),
      buildContextPackForSubQuestion: async () => PACK,
    } as any,
    {
      getTopology: async () => ({ datasets: ['orders', 'big_customers'], edges: [EDGE] }),
      resolve: async () => ({ status: 'ok', tree: PACK.joins.tree }),
    } as any,
    { listDatasets: async () => PACK_DATASETS, getDatasetsByNames: async () => [] } as any,
    discovery,
    { executeCode: jest.fn() } as any,
    {
      updateAssistantMessage: async (_id: string, content: string, metadata: unknown, status: string) => void stored.push({ content, metadata, status }),
      getEffectivePreferences: async () => [],
      createPreference: async () => undefined,
      persistTraces: async (_id: string, t: unknown) => void traces.push(t),
    } as any,
    { getSettings: async () => ({ dataAgent: { research: { investigation: { mode: investigation } } } }) } as any,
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
  await service.executeAgent('chat-1', 'msg-1', 'Revenue by customer state', 'user-1', (e) => void events.push(e), testAnswerModel(), false, mode === 'standard' ? {} : { mode: 'deep_research' });
  return { service, events, stored, traces, prompts, usage, statements };
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});
afterEach(() => jest.restoreAllMocks());

/** Everything of a run that is shown, stored, sent to a model, audited or logged. */
const everything = (r: Awaited<ReturnType<typeof run>>) => ({
  prompts: r.prompts,
  events: r.events,
  stored: r.stored,
  traces: r.traces,
  logged: [...logged],
  audit: r.stored.map((s: any) => answerCompletedAuditMeta({ chatId: 'chat-1', messageId: 'msg-1', ontologyId: ONTOLOGY_ID, status: s.status, metadata: s.metadata })),
});

const leaks = (parts: Record<string, unknown>) =>
  Object.entries(parts)
    .filter(([, v]) => JSON.stringify(v ?? null).includes(MARKER) || JSON.stringify(v ?? null).includes('c.segment'))
    .map(([k]) => k);

describe.each([
  ['standard, simple tier', 'simple', 'standard'],
  ['standard, analytical tier', 'analytical', 'standard'],
  ['deep research, mode pipeline', 'analytical', 'deep_research'],
  ['deep research, mode tools', 'analytical', 'deep_research_tools'],
] as const)('a whole answer over a query dataset: %s', (_case, route, mode) => {
  it('answers through the query, which reaches the warehouse and nothing else', async () => {
    const r = await run(route, mode);
    const complete = r.events.find((e) => e.type === 'message_complete');
    expect(complete).toBeDefined();
    expect(complete.metadata.cannotAnswer ?? null).toBeNull();
    expect(r.statements.some((s) => s.startsWith('WITH big_customers AS (') && s.includes(MARKER))).toBe(true);
    expect(r.stored).toHaveLength(1);
    expect(leaks(everything(r))).toEqual([]);
    const followUps = complete.metadata.followUps ?? [];
    expect(JSON.stringify(followUps)).not.toContain(MARKER);
  });

  it('every model call of every node is recorded for the person and the answer (#989)', async () => {
    const { usage } = await run(route, mode);
    expect(usage.length).toBeGreaterThan(1);
    const feature = mode === 'standard' ? 'data_agent' : 'deep_research';
    expect(usage).toEqual(usage.map(() => ({ userId: 'user-1', feature, sourceType: 'data_chat_message', sourceId: 'msg-1' })));
  });

  it('the audit event holds ids, codes and numbers only', async () => {
    const r = await run(route, mode);
    const [meta] = everything(r).audit;
    expect(Object.keys(meta).sort()).toEqual(['chatId', 'durationMs', 'llmCalls', 'messageId', 'mode', 'ontologyId', 'outcome', 'tier']);
    expect(meta.mode).toBe(mode === 'standard' ? 'standard' : 'deep_research');
    expect(JSON.stringify(meta)).not.toMatch(/big_customers|SELECT|QDS_/);
  });
});

it('the research run gives its models a scope, a plan and a report prompt, none with the query', async () => {
  const r = await run('analytical', 'deep_research');
  const calls = new Set(r.prompts.map((p) => p.call));
  for (const call of ['write_research_brief', 'create_plan', 'generate_queries', 'text']) expect(calls).toContain(call);
  expect(r.events.some((e) => e.type === 'report_ready' || e.type === 'research_brief')).toBe(true);
  // The plan was made about the dataset, so the check above is not empty
  expect(r.prompts.filter((p) => p.call === 'create_plan').map((p) => p.text).join()).toContain('big_customers');
  expect(r.prompts.map((p) => p.text).join()).not.toContain(MARKER);
});

it('mode tools: the loop searches, probes and submits over the dataset, and nothing it is told holds the query (#970)', async () => {
  const r = await run('analytical', 'deep_research_tools');
  const { metadata } = r.events.find((e) => e.type === 'message_complete');

  // The loop answered, not the pipeline: no SQL writer and no plan was asked for
  expect(metadata.research.limits.investigation.mode).toBe('tools');
  expect(metadata.research.subQuestions).toEqual([
    { subQuestionId: 'sq1', investigation: { mode: 'tools', toolCalls: 4, retrieves: 1, probes: 2, submits: 1, rejected: [] } },
  ]);
  const calls = r.prompts.map((p) => p.call);
  expect(calls).not.toContain('create_plan');
  expect(calls).not.toContain('generate_queries');
  for (const call of ['write_research_brief', 'investigate', 'text']) expect(calls).toContain(call);
  expect(r.events.some((e) => e.type === 'report_ready' || e.type === 'research_brief')).toBe(true);

  // The model saw all three tool results, the last turn the database's refusal too
  const last = r.prompts.filter((p) => p.call === 'investigate').at(-1)!.text;
  expect(r.prompts.filter((p) => p.call === 'investigate')).toHaveLength(TOOL_TURNS.length);
  expect(last).toContain('big_customers');
  expect(last).toContain('call_2');

  // The warehouse saw the dataset only behind its checked query
  const overDataset = r.statements.filter((s) => s.includes('big_customers'));
  expect(overDataset.some((s) => s.includes('AS broken'))).toBe(true);
  expect(overDataset.some((s) => s.includes('SUM(o.amount)'))).toBe(true);
  for (const statement of overDataset) {
    expect(statement.startsWith('WITH big_customers AS (')).toBe(true);
    expect(statement).toContain(MARKER);
  }
  expect(leaks(everything(r))).toEqual([]);
});

describe('starter questions over a model with a query dataset', () => {
  it('are built from names and labels, never from the query', () => {
    const questions = templateQuestions(modelParts(MODEL), []);
    expect(JSON.stringify(questions)).not.toContain(MARKER);
    expect(JSON.stringify(questions)).not.toContain('customers_raw');
  });
});

describe('the MCP tools over a query dataset', () => {
  /** The real Neo4j reader over the nodes the graph builder writes, and over those of a graph built before #674. */
  const neoOver = (nodes: Array<Record<string, unknown>>) =>
    new NeoOntologyService(
      {
        readTransaction: async (work: any) =>
          work({
            run: async (cypher: string, params: { names?: string[] }) => ({
              records: (cypher.includes('MATCH (d:Dataset') ? nodes : [])
                .filter((n) => !params.names || params.names.includes(n.name as string))
                .map((n) => ({ get: (k: string) => n[k] ?? null })),
            }),
          }),
      } as any,
      undefined as any,
      undefined as any,
    );

  const tools = (neo: unknown, agent: unknown) => {
    const prisma: any = mockDeep<PrismaClient>();
    prisma.auditEvent.create.mockResolvedValue({});
    prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY_ID, name: 'Shop', description: '', status: 'ready' });
    const service = new McpToolsService(
      prisma,
      neo as any,
      {
        createChat: async () => ({ id: 'chat-1' }),
        createMessagePair: async () => ({ assistantMessage: { id: 'msg-1' } }),
        claimMessage: async () => true,
        modelForAnswer: async () => ENVIRONMENT_CHOICE,
      } as any,
      agent as any,
      fixedModelChoice(),
      { getSettings: async () => ({ agentConfigs: {} }) } as any,
      { get: async () => ({ askQuestionTimeoutSeconds: 30 }) } as any,
      { toolCalled: jest.fn() } as any,
      { get: () => 'https://knecta.example.com' } as any,
      readerOverLayer(makeBusinessLayer(ONTOLOGY_ID)),
      openAccess(prisma),
    );
    const handlers: Record<string, (args: any, extra?: any) => Promise<any>> = {};
    service.register({ registerTool: (name: string, _c: unknown, cb: any) => void (handlers[name] = cb) } as any, makeMcpAuth());
    return { handlers, prisma };
  };

  const written = buildGraphPayload(MODEL, STATEMENT_SOURCES as any).datasetNodes as unknown as Array<Record<string, unknown>>;
  const before674 = written.map((n) => (n.name === 'big_customers' ? { ...n, source: QUERY, sourceKind: null, sourceTables: null, yaml: `name: big_customers\nsource: ${JSON.stringify(QUERY)}\nfields:\n  - name: state\n` } : n));

  it.each([
    ['as the graph is built now', written],
    ['as a graph built before #674 holds it', before674],
  ])('get_ontology and get_dataset_schema show no query, %s', async (_case, nodes) => {
    const { handlers, prisma } = tools(neoOver(nodes), {});
    const ontology = await handlers.get_ontology({ ontologyId: ONTOLOGY_ID });
    const schema = await handlers.get_dataset_schema({ ontologyId: ONTOLOGY_ID, dataset: 'big_customers' });
    expect(ontology.isError).toBeUndefined();
    expect(schema.isError).toBeUndefined();
    expect(schema.structuredContent.sourceKind).toBe('query');
    expect(JSON.stringify([ontology, schema, prisma.auditEvent.create.mock.calls])).not.toContain(MARKER);
  });

  it.each(['standard', 'deep_research', 'deep_research_tools'] as const)('ask_question, %s: the result and the audit entry show no query', async (mode) => {
    const inner = await run('analytical', mode);
    const { handlers, prisma } = tools(neoOver(written), {
      resolveAnswerModel: async () => testAnswerModel(),
      executeAgent: async (_c: string, _m: string, _q: string, _u: string, onEvent: (e: any) => void) => inner.events.forEach(onEvent),
    });
    const result = await handlers.ask_question({ ontologyId: ONTOLOGY_ID, question: 'Revenue by customer state', mode: mode === 'standard' ? mode : 'deep_research' }, {});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.status).toBe('complete');
    expect(prisma.auditEvent.create).toHaveBeenCalled();
    expect(JSON.stringify([result, prisma.auditEvent.create.mock.calls])).not.toContain(MARKER);
  });
});

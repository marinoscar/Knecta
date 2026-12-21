/**
 * DA5.1 (#471): the activity events of one Standard answer (fast path),
 * through the real graph, nodes and tracer, with a chat model that streams.
 */
import { buildDataAgentGraph } from '../../graph';
import { DataAgentTracer } from '../../utils/data-agent-tracer';
import { StubChatModel } from '../../utils/__tests__/stub-chat-model';

const EDGE = { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] };
const DATASETS = [
  { name: 'orders', source: 'shop.orders', description: 'Orders', yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n' },
  { name: 'customers', source: 'shop.customers', description: 'Customers', yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n' },
];
const SQL =
  'SELECT c."state", SUM(o."amount") AS "revenue" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."state"';

const ROUTE = {
  route: 'simple',
  intent: 'Revenue by state',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  query: {
    sql: SQL,
    description: 'Revenue by customer state',
    datasetsUsed: ['orders', 'customers'],
    relationshipsUsed: ['orders_customer'],
    measureDatasets: ['orders'],
    groupByColumns: ['state'],
    expectedColumns: ['state', 'revenue'],
    reconcileSql: null,
    chart: { type: 'bar', x: 'state', y: ['revenue'], title: 'Revenue by state' },
    assumptions: [],
    timeWindow: null,
    filters: [],
  },
};

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function run(activity: boolean) {
  const model = new StubChatModel({ replies: { route_question: ROUTE }, text: 'Texas leads revenue with 100.', pieceSize: 8 });
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const tracer = new DataAgentTracer('msg-1', 'openai', 'stub', undefined, emit, undefined, {
    enabled: activity,
    startedAt: Date.now(),
    slowCallMs: 30_000,
    callTimeoutMs: 120_000,
    maxRetries: 0,
    reasoningSummary: false,
  });
  const graph = buildDataAgentGraph({
    llm: model,
    structuredLlm: model,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'customers'], edges: [EDGE] }),
      resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] } }),
    },
    discoveryService: {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue({ data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false }, timings }),
    },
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
  const input = {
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
  return { graph, input, events, tracer };
}

describe('Activity of a Standard answer (DA5.1)', () => {
  it('emits the activity events in order: router call streamed with its fields, then the explainer call', async () => {
    const { graph, input, events } = run(true);
    const state = await graph.invoke(input);
    expect(state.explainerOutput?.narrative).toContain('Texas leads');

    const activity = events.filter((e) => e.type === 'activity').map((e) => ({ phase: e.phase, kind: e.kind, detail: e.detail }));
    // Captured for the PR: the activity of one Standard answer (fast path)
    const compact = activity.map((a) => `${a.phase}:${a.kind}${a.kind === 'llm_field' ? `:${a.detail.field}` : ''}`);
    expect(compact).toEqual([
      'router:llm_sent',
      'router:llm_first_token',
      'router:llm_field:route',
      'router:llm_field:ambiguities',
      'router:llm_field:confidenceLevel',
      'router:llm_field:clarificationQuestions',
      'router:llm_field:query',
      'explainer:llm_sent',
      'explainer:llm_first_token',
    ]);
    expect(activity.find((a) => a.detail.field === 'query')!.detail.summary).toEqual({
      lines: 1,
      datasets: { count: 2, names: ['orders', 'customers'], more: 0 },
    });
    expect(JSON.stringify(activity)).not.toContain('SELECT');
    // The SSE order: each activity event of a call sits between its llm_call_start and llm_call_end
    const types = events.map((e) => (e.type === 'activity' ? `activity:${e.kind}` : e.type));
    expect(types.indexOf('activity:llm_sent')).toBeGreaterThan(types.indexOf('llm_call_start'));
    expect(types.indexOf('activity:llm_field')).toBeLessThan(types.indexOf('llm_call_end'));
  });

  it('streaming on and off give the same answer state', async () => {
    const on = run(true);
    const off = run(false);
    const a = await on.graph.invoke(on.input);
    const b = await off.graph.invoke(off.input);
    expect(a.routing).toEqual(b.routing);
    expect(a.querySpecs).toEqual(b.querySpecs);
    expect(a.explainerOutput?.narrative).toEqual(b.explainerOutput?.narrative);
    expect(off.events.some((e) => e.type === 'activity')).toBe(false);
    expect(on.tracer.getTraces().map((t) => t.toolCalls)).toEqual(off.tracer.getTraces().map((t) => t.toolCalls));
  });
});

/**
 * A shop read through the real grounding service, resolver, graph and tracer
 * (#649): `orders` and `customers`, and the same tables of a second system,
 * `ops_orders` and `ops_customers`. Only Neo4j, the models and the warehouse
 * are fakes. The graph knows no sources: a test adds them.
 */
import { dump } from 'js-yaml';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import type { ContextPack, GroundingOptions } from '../../../ontologies/grounding/grounding.types';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../../../ontologies/join-paths/join-path-resolver';
import { queryDatasetView } from '../../../semantic-models/sources/dataset-statement';
import { twoSourceDatasets } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { buildDataAgentGraph, type DataAgentGraphDeps } from '../graph';
import type { RouterOutput, RouterQuery } from '../types';
import type { CoverageRetry } from '../utils/coverage-retry';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { semanticContextFromPack } from '../utils/semantic-context-from-pack';

export const ONTOLOGY_ID = 'ont-1';

export const edge = (relationshipName: string, fromDataset: string, toDataset: string) => ({
  relationshipName,
  fromDataset,
  toDataset,
  fromColumns: ['customer_id'],
  toColumns: ['id'],
});

export const OWN_EDGES = [edge('orders_customers', 'orders', 'customers'), edge('ops_orders_customers', 'ops_orders', 'ops_customers')];
export const CROSS_EDGE = edge('ops_orders_erp_customers', 'ops_orders', 'customers');

const metric = (name: string, expression: string, datasets: string[]) => ({
  name,
  description: name.replace(/_/g, ' '),
  expressions: { ANSI_SQL: expression },
  synonyms: [],
  aiContext: '',
  datasets,
  unresolved: false,
});

const VERIFIED = [
  { id: 'vq-erp', question: 'Orders per customer', sql: 'SELECT o.customer_id, COUNT(*) AS n FROM erp.public.orders o GROUP BY 1', notes: null, sourceKey: null, embedding: [1, 0] },
  { id: 'vq-any', question: 'All orders', sql: 'SELECT COUNT(*) AS n FROM public.orders', notes: null, sourceKey: null, embedding: [1, 0] },
];

/** What the graph holds of a dataset's source: for a query dataset (#674) its kind and tables, never the query. */
const GRAPH_SOURCES = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
];
function nodeSource(d: { source?: unknown }): { source: string; sourceKind?: 'query'; sourceTables?: string[] } {
  const view = queryDatasetView(d, GRAPH_SOURCES);
  return view ? { source: '', ...view } : { source: String(d.source ?? '') };
}

export function grounding(edges = OWN_EDGES) {
  const docs = twoSourceDatasets();
  const catalog = docs.map((d) => ({
    name: d.name,
    label: d.name.replace(/_/g, ' '),
    ...nodeSource(d),
    description: `${d.name} table`,
    synonyms: [],
    primaryKey: ['id'],
    embedded: true,
    fields: (d.fields ?? []).map((f) => ({ name: f.name, label: f.name, synonyms: [], isTime: false })),
  }));
  const topology: OntologyTopology = { datasets: docs.map((d) => d.name).sort(), edges };
  const neo: any = {
    getGroundingCatalog: jest.fn(async () => ({ datasets: catalog, fieldCount: 10, embeddedFieldCount: 10 })),
    getModelContext: jest.fn(async () => ({ name: 'Shop', description: 'A shop.', aiContext: 'Amounts are in USD.', graphVersion: 2 })),
    listMetrics: jest.fn(async () => [
      metric('revenue', 'SUM(orders.amount)', ['orders']),
      metric('ops_revenue', 'SUM(ops_orders.amount)', ['ops_orders']),
      metric('all_revenue', 'SUM(orders.amount) + SUM(ops_orders.amount)', ['orders', 'ops_orders']),
    ]),
    getDatasetsByNames: jest.fn(async (_id: string, names: string[]) =>
      names.flatMap((n) => {
        const d = docs.find((x) => x.name === n);
        return d
          ? [{ name: n, description: `${n} table`, ...nodeSource(d), yaml: dump({ name: n, ...(nodeSource(d).sourceKind ? {} : { source: d.source }), fields: (d.fields ?? []).map((f) => ({ name: f.name })) }) }]
          : [];
      }),
    ),
  };
  const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
  jest.spyOn(resolver, 'getTopology').mockResolvedValue(topology);
  const verified: any = {
    findSimilar: jest.fn(async () => VERIFIED.map(({ embedding: _e, sourceKey, ...v }) => ({ ...v, score: 0.9, datasets: [], ...(sourceKey ? { sourceKey } : {}) }))),
  };
  const service = new GroundingService(
    neo,
    { searchScoped: jest.fn(async () => []) } as any,
    { getProvider: () => ({ generateEmbedding: async () => [1, 0] }) } as any,
    resolver,
    { getSettings: jest.fn(async () => ({})) } as any,
    undefined,
    verified,
  );
  return { service, resolver, neo };
}

export const buildPack = (service: GroundingService, question: string, options: GroundingOptions = {}): Promise<ContextPack> =>
  service.buildContextPack(ONTOLOGY_ID, question, [], [], { databaseType: 'postgresql', ...options });

export function routerQuery(over: Partial<RouterQuery> = {}): RouterQuery {
  return {
    sql: 'SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o GROUP BY o.customer_id',
    description: 'Totals',
    datasetsUsed: ['orders'],
    relationshipsUsed: [],
    measureDatasets: ['orders'],
    groupByColumns: ['customer_id'],
    expectedColumns: ['customer_id', 'total'],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
    ...over,
  } as RouterQuery;
}

export const simple = (query: RouterQuery): RouterOutput =>
  ({ route: 'simple', intent: 'Totals', ambiguities: [], confidenceLevel: 'high', clarificationQuestions: [], followUpOf: null, query }) as RouterOutput;
export const analytical = (): RouterOutput => ({ ...simple(routerQuery()), route: 'analytical', query: null }) as RouterOutput;

/** A plan with one SQL step per list of datasets. */
export const planOf = (...steps: string[][]) => ({
  complexity: 'analytical',
  intent: 'Totals',
  metrics: ['total'],
  dimensions: [],
  timeWindow: null,
  filters: [],
  grain: 'per customer',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  steps: steps.map((datasets, i) => ({
    id: i + 1,
    description: `Step ${i + 1}`,
    strategy: 'sql',
    dependsOn: [],
    datasets,
    expectedOutput: 'total',
    chartType: null,
    measureDatasets: [datasets[0]],
    groupByDatasets: [],
  })),
});

export const queriesOf = (...queries: Array<{ sql: string; datasets: string[]; relationships?: string[] }>) => ({
  queries: queries.map((q, i) => ({
    stepId: i + 1,
    description: `Step ${i + 1}`,
    fullSql: q.sql,
    expectedColumns: ['customer_id', 'total'],
    notes: '',
    chart: null,
    relationshipsUsed: q.relationships ?? [],
    datasetsUsed: q.datasets,
    measureDatasets: [q.datasets[0]],
    groupByColumns: ['customer_id'],
    reconcileSql: null,
  })),
});

export interface Replies {
  route?: RouterOutput;
  plan?: unknown;
  queries?: unknown;
  /** Replies of the generation calls in order, in place of `queries`; the last one repeats. */
  queryRounds?: unknown[];
  repair?: RouterQuery | null;
  /** Reply of the plain calls: the SQL repair and the explanation. */
  text?: string;
  /** Replies of the combine calls, in order (write, repair); the last one repeats. */
  combine?: string[];
}

const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

export interface RunInput {
  question: string;
  pack: ContextPack;
  resolver: JoinPathResolverService;
  replies: Replies;
  /** What the run knows of its connection, as `agent.service.ts` gives it. */
  at?: { connectionId: string; databaseName: string; databaseType: string };
  state?: Record<string, unknown>;
  fastPath?: boolean;
  /** Outcome of each dry run, in order; then `ok`. */
  dryRuns?: Array<{ ok: boolean; error?: string }>;
  rows?: unknown[][];
  /** Answers a statement per connection, in place of `rows`; may throw. `cap`: the row cap it was run with. */
  result?: (connectionId: string, sql: string, cap: number) => { columns: string[]; rows: unknown[][]; truncated?: boolean };
  /** `dataAgent.research.intermediateRowCap`, as `agent.service.ts` passes it for several connections. */
  combineInputRowCap?: number;
  /** The second look for a missing concept (#852); none by default. */
  coverageRetry?: CoverageRetry;
  /** The answer-time guards; default: `DEFAULT_GUARD_SETTINGS`. */
  guards?: DataAgentGraphDeps['guards'];
}

export async function answer(input: RunInput) {
  const at = input.at ?? { connectionId: 'conn-ventas', databaseName: 'erp', databaseType: 'postgresql' };
  const events: any[] = [];
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, (e: any) => events.push(e));
  const dryRuns = [...(input.dryRuns ?? [])];
  const statements: Array<{ call: 'dry_run' | 'execute'; connectionId: string; database: unknown; sql: string }> = [];
  const discovery = {
    validateQuery: jest.fn(async (connectionId: string, sql: string, database?: string) => {
      statements.push({ call: 'dry_run', connectionId, database, sql });
      return { data: dryRuns.shift() ?? { ok: true }, timings };
    }),
    executeQuery: jest.fn(async (connectionId: string, sql: string, maxRows: number, database?: string) => {
      statements.push({ call: 'execute', connectionId, database, sql });
      const own = input.result?.(connectionId, sql, maxRows);
      if (own) return { data: { truncated: false, ...own, rowCount: own.rows.length }, timings };
      const rows = input.rows ?? [[1, 100], [2, 80]];
      return { data: { rowCount: rows.length, columns: ['customer_id', 'total'], rows, truncated: false }, timings };
    }),
  };
  const structured: Record<string, () => unknown> = {
    route_question: () => input.replies.route,
    create_plan: () => input.replies.plan,
    generate_queries: () => (rounds.length > 1 ? rounds.shift() : (rounds[0] ?? input.replies.queries)),
    repair_query: () => input.replies.repair ?? null,
  };
  const rounds = [...(input.replies.queryRounds ?? [])];
  const combine = [...(input.replies.combine ?? [])];
  const llm: any = {
    withStructuredOutput: (_schema: unknown, opts: { name: string }) => ({
      invoke: async () => {
        if (!structured[opts.name]) throw new Error(`unexpected structured call ${opts.name}`);
        return { parsed: structured[opts.name](), raw: usage };
      },
    }),
    invoke: async (messages: any) => {
      const combining = Array.isArray(messages) && String(messages[0]?.content).startsWith('You combine the results');
      if (!combining) return { content: input.replies.text ?? 'Customer 1 leads.', ...usage };
      return { content: combine.length > 1 ? combine.shift() : (combine[0] ?? 'CANNOT_COMBINE: no reply'), ...usage };
    },
    bindTools: jest.fn(),
  };
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: input.resolver,
    discoveryService: discovery,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: ONTOLOGY_ID,
    ...at,
    emit: (e: any) => events.push(e),
    tracer,
    webSearchTool: null,
    fastPath: input.fastPath ?? true,
    ...(input.guards ? { guards: input.guards } : {}),
    ...(input.combineInputRowCap ? { combineInputRowCap: input.combineInputRowCap } : {}),
    ...(input.coverageRetry ? { coverageRetry: input.coverageRetry } : {}),
  } as any);
  const { pack } = input;
  const state: any = await graph.invoke({
    userQuestion: input.question,
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: ONTOLOGY_ID,
    ...at,
    conversationContext: '',
    relevantDatasets: pack.datasets.map((d) => d.name),
    relevantDatasetDetails: pack.datasets.map((d) => ({
      name: d.name,
      description: d.description,
      source: d.source,
      yaml: d.yaml,
      ...(d.sourceKind ? { sourceKind: d.sourceKind, sourceTables: d.sourceTables ?? [] } : {}),
    })),
    semanticContext: semanticContextFromPack(pack),
    contextPack: pack,
    ontologyDatasetNames: ['orders', 'customers', 'ops_orders', 'ops_customers'],
    userPreferences: [],
    clarificationRound: 0,
    ...input.state,
  } as any);
  const calls = tracer.getTraces().map((t) => ({ purpose: t.purpose, messages: t.promptMessages.map((m) => String(m.content)) }));
  return { state, calls, purposes: calls.map((c) => c.purpose), statements, events };
}

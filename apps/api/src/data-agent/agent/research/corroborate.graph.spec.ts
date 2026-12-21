/**
 * DA4.13 (#346): corroboration over the fixture warehouse.
 *
 * Real Standard nodes run each sub-question through the investigate loop
 * (`createResearchInvestigateNode`, `runSubQuestion`); the warehouse is the
 * in-memory DuckDB copy of the Knecta fixture and the model a stub that
 * answers by schema name. Corroboration then runs its total check and second
 * route against the same warehouse through `runValidatedQuery`.
 */
import { DuckFixture } from '../../../../test/benchmark/fixture/duckdb-fixture';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { corroborateFindings } from './corroborate';
import { createResearchInvestigateNode } from './investigate.node';
import type { LocateResult, LocateSubQuestionInput } from './locate';
import type { ResearchBrief, ResearchLimits, ResearchSubQuestion } from './types';

const DATASETS = [
  {
    name: 'orders',
    source: 'knecta_benchmark.knecta_bench.orders',
    description: 'Orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: order_date\n  - name: status\n  - name: shipping_cost\n',
  },
  {
    name: 'order_items',
    source: 'knecta_benchmark.knecta_bench.order_items',
    description: 'Order lines',
    yaml: 'name: order_items\nfields:\n  - name: order_item_id\n  - name: order_id\n  - name: line_total\n',
  },
  {
    name: 'customers',
    source: 'knecta_benchmark.knecta_bench.customers',
    description: 'Customers',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: segment\n',
  },
];
const EDGES = [
  { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
  { relationshipName: 'items_order', fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
];

function pack() {
  return {
    datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['concept:Order'], trimmed: false })),
    relationships: EDGES,
    verifiedExamples: [],
    metrics: [],
    valueMatches: [],
    fieldValues: [],
    joins: { status: 'ok' },
    warnings: [],
    model: null,
  } as any;
}

// The SQL the stub Router writes for each sub-question
const SQ: Record<string, { text: string; sql: string; datasets: string[]; relationships: string[]; columns: string[]; measure: string }> = {
  correct: {
    text: 'What is the shipping cost of the orders of each customer segment?',
    sql:
      'SELECT c.segment, SUM(o.shipping_cost) AS shipping FROM knecta_bench.orders o ' +
      'JOIN knecta_bench.customers c ON o.customer_id = c.customer_id GROUP BY c.segment',
    datasets: ['orders', 'customers'],
    relationships: ['orders_customer'],
    columns: ['segment', 'shipping'],
    measure: 'orders',
  },
  // Joins the order lines: each order's shipping cost is counted once per line.
  // The stub declares the lines as the measure dataset, so the fan-out guard
  // sees a safe tree: only corroboration catches it.
  double: {
    text: 'What is the shipping cost of the ordered lines of each customer segment?',
    sql:
      'SELECT c.segment, SUM(o.shipping_cost) AS shipping FROM knecta_bench.orders o ' +
      'JOIN knecta_bench.order_items i ON i.order_id = o.order_id ' +
      'JOIN knecta_bench.customers c ON o.customer_id = c.customer_id GROUP BY c.segment',
    datasets: ['orders', 'order_items', 'customers'],
    relationships: ['items_order', 'orders_customer'],
    columns: ['segment', 'shipping'],
    measure: 'order_items',
  },
  orders: {
    text: 'How many orders does each customer segment have?',
    sql:
      'SELECT c.segment, COUNT(*) AS orders FROM knecta_bench.orders o ' +
      'JOIN knecta_bench.customers c ON o.customer_id = c.customer_id GROUP BY c.segment',
    datasets: ['orders', 'customers'],
    relationships: ['orders_customer'],
    columns: ['segment', 'orders'],
    measure: 'orders',
  },
};

const sub = (id: string, key: keyof typeof SQ, dependsOn: string[] = []): ResearchSubQuestion => ({
  id,
  text: SQ[key].text,
  purpose: key,
  dependsOn,
  concepts: ['Order', 'CustomerSegment'],
});

function brief(subQuestions: ResearchSubQuestion[]): ResearchBrief {
  return {
    interpretation: 'Shipping cost by customer segment',
    concepts: ['Order', 'CustomerSegment'].map((name) => ({
      name,
      displayName: name,
      role: name === 'Order' ? ('measure' as const) : ('attribute' as const),
      status: 'full' as const,
      definition: null,
      source: 'business_model' as const,
    })),
    population: null,
    timeScope: null,
    subQuestions,
    noData: [],
    assumptions: [],
    dropped: { concepts: 0, subQuestions: 0 },
    toolCalls: 0,
  };
}

const raw = { usage_metadata: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 } };

function buildLlm() {
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: any[]) => {
      if (name === 'route_question') {
        const text = String(messages[1].content);
        const entry = Object.values(SQ).find((s) => s.text === text);
        if (!entry) throw new Error('unknown sub-question');
        return {
          parsed: {
            route: 'simple',
            intent: text,
            ambiguities: [],
            confidenceLevel: 'high',
            clarificationQuestions: [],
            followUpOf: null,
            query: {
              sql: entry.sql,
              description: text,
              datasetsUsed: entry.datasets,
              relationshipsUsed: entry.relationships,
              measureDatasets: [entry.measure],
              groupByColumns: [entry.columns[0]],
              expectedColumns: entry.columns,
              reconcileSql: null,
              chart: null,
              assumptions: [],
              timeWindow: null,
              filters: [],
            },
          },
          raw,
        };
      }
      if (name === 'research_reflect') return { parsed: { decision: 'continue', reason: 'stub', add: [], drop: [] }, raw };
      if (name === 'repair_query') return { parsed: null, raw };
      throw new Error(`unexpected structured call ${name}`);
    }),
  });
  return {
    withStructuredOutput: jest.fn((_s: unknown, opts: { name: string }) => structured(opts.name)),
    invoke: jest.fn(async () => ({ content: 'SELECT 1', ...raw })),
    bindTools: jest.fn(),
  };
}

let db: DuckFixture;
beforeAll(async () => {
  db = await DuckFixture.create();
}, 60000);
afterAll(() => db.close());

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
const plain = (v: unknown) => (typeof v === 'bigint' ? Number(v) : v);

function buildDiscovery() {
  return {
    validateQuery: jest.fn(async (_c: string, sql: string) => {
      try {
        await db.query(`EXPLAIN ${sql}`);
        return { data: { ok: true }, timings };
      } catch (err) {
        return { data: { ok: false, error: (err as Error).message }, timings };
      }
    }),
    executeQuery: jest.fn(async (_c: string, sql: string, maxRows: number) => {
      const res = await db.query(`SELECT * FROM (${sql}) AS q LIMIT ${maxRows + 1}`);
      const rows = res.rows.map((r) => r.map(plain));
      return {
        data: { columns: res.columns, rows: rows.slice(0, maxRows), rowCount: Math.min(rows.length, maxRows), truncated: rows.length > maxRows },
        timings,
      };
    }),
  };
}

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 1,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

async function investigateAndCorroborate(subQuestions: ResearchSubQuestion[], limits: Partial<ResearchLimits> = {}) {
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, tagSubQuestionEvents(emit));
  const llm = buildLlm();
  const discovery = buildDiscovery();
  const budget = new ResearchBudget({ ...LIMITS, ...limits });
  const locate = async (input: LocateSubQuestionInput): Promise<LocateResult> => ({
    located: {
      subQuestionId: input.subQuestion.id,
      concepts: input.subQuestion.concepts,
      mappings: [{ concept: 'Order', dataset: 'orders', fields: ['order_id'] }],
      datasets: DATASETS.map((d) => d.name),
      metrics: [],
      joinStatus: 'resolved',
      warnings: [],
    },
    pack: pack(),
  });
  const graph: any = {
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: DATASETS.map((d) => d.name), edges: EDGES }),
      resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: DATASETS.map((d) => d.name), bridgeDatasets: [], edges: EDGES } }),
    },
    discoveryService: discovery,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-fixture',
    connectionId: 'conn-1',
    databaseName: 'knecta_benchmark',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
  };
  const node = createResearchInvestigateNode({ graph, budget, locate });
  const investigated = await node({
    brief: brief(subQuestions),
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    userPreferences: [],
    ontologyDatasetNames: DATASETS.map((d) => d.name),
  });
  const queriesBefore = budget.queries;
  const recorded: any[] = [];
  const out = await corroborateFindings(investigated.research.findingsRaw, {
    discoveryService: discovery as any,
    connectionId: 'conn-1',
    databaseName: 'knecta_benchmark',
    databaseType: 'postgresql',
    budget,
    emit,
    onQuery: (q) => recorded.push(q),
  });
  return { out, events, budget, discovery, queriesBefore, recorded, investigated };
}

describe('research corroboration on the fixture (DA4.13)', () => {
  it('confirms a correct grouped result with a passing total check; no second route is not_applicable', async () => {
    const { out, events, budget, queriesBefore, recorded } = await investigateAndCorroborate([sub('sq1', 'correct'), sub('sq2', 'orders')]);

    const [f1, f2] = out.findings;
    expect(f1).toMatchObject({ id: 'f1', subQuestionId: 'sq1', status: 'confirmed', columns: ['segment', 'shipping'] });
    expect(f1.reason).toBeUndefined();
    const checks = Object.fromEntries(f1.evidence.checks.map((c) => [c.name, c]));
    expect(checks.total_check).toMatchObject({ outcome: 'ok' });
    expect(checks.second_route).toMatchObject({ outcome: 'not_applicable' });
    expect(checks.second_route.detail).toContain('no second route');
    expect(checks.requirements_check).toBeDefined();

    // COUNT(*) is placed on the declared measure dataset (orders) and checked too
    expect(f2.status).toBe('confirmed');
    expect(out.corroboration[1].totalCheck).toMatchObject({ outcome: 'ok', ratio: 1 });

    // One total query per finding, counted against maxQueries and recorded as corroboration statements
    expect(budget.queries).toBe(queriesBefore + 2);
    expect(out.queries).toHaveLength(2);
    expect(recorded).toEqual(out.queries);
    expect(out.queries[0]).toMatchObject({ kind: 'corroboration', origin: 'code', engine: 'warehouse', check: 'total_check', findingId: 'f1', subQuestionId: 'sq1', rowCount: 1 });
    expect(out.queries[0].sql).toBe('SELECT SUM(o.shipping_cost) AS corroborate_total_1 FROM knecta_bench.orders AS o');
    expect(out.queries[1].sql).toBe('SELECT COUNT(*) AS corroborate_total_1 FROM knecta_bench.orders AS o');

    // The primary finding is the last confirmed one; events carry the final status
    expect(out.findings.map((f) => f.primary)).toEqual([false, true]);
    const findingEvents = events.filter((e) => e.type === 'finding');
    expect(findingEvents.map((e) => [e.subQuestionId, e.finding.status])).toEqual([
      ['sq1', 'confirmed'],
      ['sq2', 'confirmed'],
    ]);
    expect(events.filter((e) => e.phase === 'research_corroborate').map((e) => e.type)).toEqual(['phase_start', 'phase_artifact', 'phase_complete']);
  });

  it('makes a query with a double-counting join inconclusive, with the ratio in the reason', async () => {
    const { out, investigated } = await investigateAndCorroborate([sub('sq1', 'double')]);
    // The sub-run's own checks passed: only corroboration catches it
    expect(investigated.research.findingsRaw[0].verificationReport?.status).toBe('passed');

    const [f1] = out.findings;
    expect(f1.status).toBe('inconclusive');
    expect(f1.reason).toMatch(/^total_check: the groups of shipping add up to \d+\.\d{3} times the total computed on orders alone \(ratio \d+\.\d{3}\)/);
    const total = out.corroboration[0].totalCheck;
    expect(total.outcome).toBe('failed');
    expect(total.ratio).toBeGreaterThan(1.005);
    expect(f1.reason).toContain(`ratio ${total.ratio!.toFixed(3)}`);
    expect(f1.evidence.checks.find((c) => c.name === 'total_check')?.outcome).toBe('failed');
    expect(f1.primary).toBe(true);
  });

  it('counts corroboration queries against maxQueries and stops when the budget is spent', async () => {
    // Two sub-runs use two statements; one is left for corroboration
    const { out, budget } = await investigateAndCorroborate([sub('sq1', 'correct'), sub('sq2', 'orders')], { maxQueries: 3 });

    expect(budget.queries).toBe(3);
    expect(out.queries).toHaveLength(1);
    const [f1, f2] = out.findings;
    expect(f1.status).toBe('confirmed');
    expect(out.corroboration[1].totalCheck).toMatchObject({ outcome: 'inconclusive' });
    expect(out.corroboration[1].totalCheck.detail).toMatch(/^budget: no query left under maxQueries \(3\)/);
    expect(f2.status).toBe('inconclusive');
    expect(f2.reason).toMatch(/^total_check: budget/);
    // f1 is the last confirmed finding
    expect(out.findings.find((f) => f.primary)?.id).toBe('f1');
  });
});

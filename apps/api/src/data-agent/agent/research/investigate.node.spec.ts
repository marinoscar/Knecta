/**
 * DA4.11 (#344): the investigate loop over the fixture warehouse.
 *
 * Real Standard nodes (Router, Validate, Executor, Verifier) run each
 * sub-question through `runSubQuestion`; the warehouse is the in-memory
 * DuckDB copy of the Knecta fixture, the model a stub that answers by schema
 * name. The sub-questions decompose the research benchmark question
 * `r_pop_orders_by_segment` (questions.yaml, category research).
 */
import { DuckFixture } from '../../../../test/benchmark/fixture/duckdb-fixture';
import type { ActivityOptions } from '../utils/activity';
import { loadPack } from '../../../benchmarks/suites/suite-registry';
import { KNECTA_FIXTURE_PACK } from '../../../benchmarks/packs/knecta-fixture/pack';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { FULL_QUERY_ROW_CAP } from '../utils/result-caveats';
import { ResearchBudget, tagSubQuestionEvents } from './budget';
import { createResearchInvestigateNode, type ResearchInvestigateDeps } from './investigate.node';
import { SourceChangeGuard } from '../utils/source-changes';
import { buildSubRunGraph } from './sub-run';
import type { LocateResult, LocateSubQuestionInput } from './locate';
import { CHECKS_STOPPED_CAVEAT } from './sub-run';
import type { ResearchBrief, ResearchBriefConcept, ResearchLimits, ResearchSubQuestion } from './types';

const QUESTION = loadPack(KNECTA_FIXTURE_PACK).questions.find((q) => q.id === 'r_pop_orders_by_segment')!;

// ─── The fixture's orders and customers, as a context pack ───

const DATASETS = [
  {
    name: 'orders',
    source: 'knecta_bench.orders',
    description: 'Orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: store_id\n  - name: order_date\n  - name: status\n',
  },
  {
    name: 'customers',
    source: 'knecta_bench.customers',
    description: 'Customers',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: segment\n',
  },
];
const EDGE = {
  relationshipName: 'orders_customer',
  fromDataset: 'orders',
  toDataset: 'customers',
  fromColumns: ['customer_id'],
  toColumns: ['customer_id'],
};

function pack() {
  return {
    datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['concept:Order'], trimmed: false })),
    relationships: [EDGE],
    verifiedExamples: [],
    metrics: [],
    valueMatches: [],
    fieldValues: [],
    joins: { status: 'ok' },
    warnings: [],
    model: null,
  } as any;
}

// ─── Sub-questions and the SQL the stub Router writes for each ───

const SQ: Record<string, { text: string; sql: string; datasets: string[]; columns: string[] }> = {
  orders_2023: {
    text: 'How many orders (all statuses) were placed in 2023 for each customer segment, by order date?',
    sql: "SELECT c.segment, COUNT(*) AS orders_2023 FROM knecta_bench.orders o JOIN knecta_bench.customers c ON o.customer_id = c.customer_id WHERE o.order_date >= DATE '2023-01-01' AND o.order_date < DATE '2024-01-01' GROUP BY c.segment",
    datasets: ['orders', 'customers'],
    columns: ['segment', 'orders_2023'],
  },
  orders_2024: {
    text: 'How many orders (all statuses) were placed in 2024 for each customer segment, by order date?',
    sql: "SELECT c.segment, COUNT(*) AS orders_2024 FROM knecta_bench.orders o JOIN knecta_bench.customers c ON o.customer_id = c.customer_id WHERE o.order_date >= DATE '2024-01-01' AND o.order_date < DATE '2025-01-01' GROUP BY c.segment",
    datasets: ['orders', 'customers'],
    columns: ['segment', 'orders_2024'],
  },
  change: {
    text: 'How did the number of orders change from 2023 to 2024 for each customer segment, by order date?',
    sql: "SELECT c.segment, COUNT(CASE WHEN o.order_date >= DATE '2024-01-01' THEN 1 END) - COUNT(CASE WHEN o.order_date < DATE '2024-01-01' THEN 1 END) AS change FROM knecta_bench.orders o JOIN knecta_bench.customers c ON o.customer_id = c.customer_id GROUP BY c.segment",
    datasets: ['orders', 'customers'],
    columns: ['segment', 'change'],
  },
  total: {
    text: 'How many orders are there in total?',
    sql: 'SELECT COUNT(*) AS orders FROM knecta_bench.orders',
    datasets: ['orders'],
    columns: ['orders'],
  },
  typo: {
    text: 'How many orders have the status Shiped?',
    sql: "SELECT COUNT(*) AS orders FROM knecta_bench.orders WHERE status = 'Shiped'",
    datasets: ['orders'],
    columns: ['orders'],
  },
  // #345: push-down, one statement with the dependency as a CTE
  total_2023: {
    text: 'How many orders were placed in 2023 across all segments?',
    sql: `WITH finding_sq1 AS (${"SELECT c.segment, COUNT(*) AS orders_2023 FROM knecta_bench.orders o JOIN knecta_bench.customers c ON o.customer_id = c.customer_id WHERE o.order_date >= DATE '2023-01-01' AND o.order_date < DATE '2024-01-01' GROUP BY c.segment"}) SELECT SUM(orders_2023) AS total_2023 FROM finding_sq1`,
    datasets: ['orders', 'customers'],
    columns: ['total_2023'],
  },
  // #345: a push-down the warehouse rejects (no CTEs), so the change is combined in DuckDB
  change_combined: {
    text: 'By how many orders did each customer segment change from 2023 to 2024?',
    sql: 'SELECT segment, orders_2024 - orders_2023 AS change FROM finding_sq1 JOIN finding_sq2 USING (segment)',
    datasets: ['orders', 'customers'],
    columns: ['segment', 'change'],
  },
  // #345: depends on a DuckDB result; the Router must never see it
  top_growth: {
    text: 'Which customer segment grew the most from 2023 to 2024?',
    sql: 'unused',
    datasets: ['orders'],
    columns: ['segment'],
  },
  broken: {
    text: 'How many orders per store?',
    sql: 'SELECT store_id, COUNT(*) AS orders FROM knecta_bench.orders GROUP BY store_id',
    datasets: ['orders'],
    columns: ['store_id', 'orders'],
  },
};

function sub(id: string, key: keyof typeof SQ, dependsOn: string[] = []): ResearchSubQuestion {
  return { id, text: SQ[key].text, purpose: key, dependsOn, concepts: ['Order', 'CustomerSegment'] };
}

const CONCEPTS: ResearchBriefConcept[] = ['Order', 'CustomerSegment', 'Customer', 'OrderDate'].map((name) => ({
  name,
  displayName: name,
  role: name === 'Order' ? 'measure' : 'attribute',
  status: 'full',
  definition: null,
  source: 'business_model',
}));

function brief(subQuestions: ResearchSubQuestion[]): ResearchBrief {
  return {
    interpretation: QUESTION.question,
    concepts: CONCEPTS.map((c) => ({ ...c })),
    population: 'Orders of all statuses',
    timeScope: '2023 and 2024',
    subQuestions,
    noData: [],
    assumptions: [],
    dropped: { concepts: 0, subQuestions: 0 },
    toolCalls: 0,
  };
}

// ─── Stub model: answers by schema name; the Router by the sub-question text ───

type Reflection = { decision: 'continue' | 'add' | 'drop' | 'stop'; reason?: string; add?: any[]; drop?: string[] };
const raw = { usage_metadata: { input_tokens: 1000, output_tokens: 200, total_tokens: 1200 } };

/** Combine statements the stub model writes, by sub-question text (#345). */
const COMBINE_SQL: Record<string, string> = {
  [SQ.change_combined.text]:
    'SELECT a.segment, b.orders_2024 - a.orders_2023 AS change FROM finding_sq1 a JOIN finding_sq2 b USING (segment) ORDER BY a.segment',
  [SQ.top_growth.text]: 'SELECT segment FROM finding_sq3 ORDER BY change DESC, segment LIMIT 1',
};

function buildLlm(reflections: Reflection[] = [], hangOn?: string) {
  const queue = [...reflections];
  const reflectCalls: any[] = [];
  const routerCalls: any[] = [];
  const combineCalls: any[] = [];
  const structured = (name: string) => ({
    invoke: jest.fn(async (messages: any[], options?: { signal?: AbortSignal }) => {
      if (name === 'route_question') {
        routerCalls.push(messages);
        const text = String(messages[1].content);
        // DA5.1: a model that never replies for this sub-question (until the attempt is aborted)
        if (hangOn && text === hangOn) {
          await new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('AbortError'))));
        }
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
              relationshipsUsed: entry.datasets.length > 1 ? ['orders_customer'] : [],
              measureDatasets: ['orders'],
              groupByColumns: entry.columns.length > 1 ? [entry.columns[0]] : [],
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
      if (name === 'research_reflect') {
        reflectCalls.push(messages);
        const r = queue.shift() ?? { decision: 'continue' };
        return { parsed: { reason: 'stub', add: [], drop: [], ...r }, raw };
      }
      if (name === 'repair_query') return { parsed: null, raw };
      throw new Error(`unexpected structured call ${name}`);
    }),
  });
  return {
    llm: {
      withStructuredOutput: jest.fn((_s: unknown, opts: { name: string }) => structured(opts.name)),
      invoke: jest.fn(async (messages: any[]) => {
        const step = /^Step: (.*)$/m.exec(String(messages?.[1]?.content ?? ''))?.[1];
        if (step && COMBINE_SQL[step]) {
          combineCalls.push(messages);
          return { content: '```sql\n' + COMBINE_SQL[step] + '\n```', ...raw };
        }
        return { content: 'SELECT 1', ...raw };
      }),
      bindTools: jest.fn(),
    },
    reflectCalls,
    routerCalls,
    combineCalls,
  };
}

// ─── Warehouse: the DuckDB fixture behind the DiscoveryService surface ───

let db: DuckFixture;
beforeAll(async () => {
  db = await DuckFixture.create();
}, 60000);
afterAll(() => db.close());

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

function plain(v: unknown): unknown {
  return typeof v === 'bigint' ? Number(v) : v;
}

function buildDiscovery(opts: { failSql?: string; onExecute?: () => void } = {}) {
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
      opts.onExecute?.();
      if (opts.failSql && sql.includes(opts.failSql)) throw new Error('connection reset by the warehouse');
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
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

function setup(opts: {
  reflections?: Reflection[];
  limits?: Partial<ResearchLimits>;
  discovery?: ReturnType<typeof buildDiscovery>;
  signal?: AbortSignal;
  now?: () => number;
  model?: { provider: string; name: string };
  fetchConcept?: ResearchInvestigateDeps['fetchConcept'];
  locate?: (input: LocateSubQuestionInput) => Promise<LocateResult>;
  /** DA5.1: activity options of the run's tracer. */
  activity?: Partial<ActivityOptions>;
  /** DA5.1: the Router never replies for the sub-question with this text. */
  hangOn?: string;
  /** OD.17 (#585): the source changes guard of the run. */
  sourceChanges?: SourceChangeGuard;
} = {}) {
  const events: any[] = [];
  const emit = (e: any) => events.push(e);
  const model = opts.model ?? { provider: 'openai', name: 'test-model' };
  const tracer = new DataAgentTracer('msg-1', model.provider, model.name, undefined, tagSubQuestionEvents(emit), undefined, opts.activity);
  const { llm, reflectCalls, routerCalls, combineCalls } = buildLlm(opts.reflections, opts.hangOn);
  const discovery = opts.discovery ?? buildDiscovery();
  const budget = new ResearchBudget({ ...LIMITS, ...opts.limits }, { signal: opts.signal, now: opts.now });
  const locateCalls: LocateSubQuestionInput[] = [];
  const locate =
    opts.locate ??
    (async (input: LocateSubQuestionInput): Promise<LocateResult> => {
      locateCalls.push(input);
      return {
        located: {
          subQuestionId: input.subQuestion.id,
          concepts: input.subQuestion.concepts,
          mappings: [{ concept: 'Order', dataset: 'orders', fields: ['order_id'] }],
          datasets: ['orders', 'customers'],
          metrics: [],
          joinStatus: 'resolved',
          warnings: [],
        },
        pack: pack(),
      };
    });
  const node = createResearchInvestigateNode({
    graph: {
      llm,
      structuredLlm: llm,
      neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
      joinPathResolver: {
        getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'customers'], edges: [EDGE] }),
        resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] } }),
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
      ...(opts.sourceChanges ? { sourceChanges: opts.sourceChanges } : {}),
    },
    budget,
    locate,
    fetchConcept: opts.fetchConcept,
  });
  const run = (b: ResearchBrief) =>
    node({ brief: b, chatId: 'chat-1', messageId: 'msg-1', userId: 'user-1', userPreferences: [], ontologyDatasetNames: ['orders', 'customers'] });
  return { run, events, tracer, budget, discovery, reflectCalls, locateCalls, routerCalls, combineCalls };
}

const ofType = (events: any[], type: string) => events.filter((e) => e.type === type);
const sequence = (events: any[]) =>
  events
    .filter((e) => ['sub_question_start', 'sub_question_complete', 'research_stopped'].includes(e.type) || (e.type === 'phase_start' && e.phase === 'research_reflect'))
    .map((e) => (e.type === 'phase_start' ? 'reflect' : `${e.type}${e.subQuestionId ? ` ${e.subQuestionId}` : ''}${e.cap ? ` ${e.cap}` : ''}`));

describe('research investigate loop (DA4.11)', () => {
  it('uses a research benchmark question of the fixture', () => {
    expect(QUESTION.category).toBe('research');
  });

  it('runs three sub-questions in dependency order: the two independent ones in one batch', async () => {
    const { run, events, discovery, reflectCalls } = setup({ reflections: [{ decision: 'continue' }, { decision: 'stop' }] });
    const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024'), sub('sq3', 'change', ['sq1', 'sq2'])]));

    expect(sequence(events)).toEqual([
      'sub_question_start sq1',
      'sub_question_start sq2',
      expect.stringMatching(/^sub_question_complete sq[12]$/),
      expect.stringMatching(/^sub_question_complete sq[12]$/),
      'reflect',
      'sub_question_start sq3',
      'sub_question_complete sq3',
      'reflect',
    ]);
    const findings = out.research.findingsRaw;
    expect(findings.map((f) => f.outcome)).toEqual(['answered', 'answered', 'answered']);
    const sq3 = findings.find((f) => f.subQuestionId === 'sq3')!;
    expect(sq3.findingId).toBe('f3');
    expect(sq3.resultData[1].rows.length).toBe(3);
    // Results others depend on keep up to intermediateRowCap rows; the last one the normal cap
    expect(findings.find((f) => f.subQuestionId === 'sq1')!.rowCap).toBe(10000);
    expect(sq3.rowCap).toBe(FULL_QUERY_ROW_CAP);
    expect(discovery.executeQuery.mock.calls.map((c) => c[2]).sort((a, b) => a - b)).toEqual([500, 10000, 10000]);
    expect(out.research.reflections.map((r) => r.decision)).toEqual(['continue', 'stop']);
    expect(out.research.stoppedBy).toBeNull();
    expect(ofType(events, 'research_stopped')).toHaveLength(0);
    expect(reflectCalls).toHaveLength(2);

    // Reused events carry subQuestionId inside a sub-run, and only there
    const tools = ofType(events, 'tool_start').filter((e) => e.name === 'query_database');
    expect(tools.map((e) => e.subQuestionId).sort()).toEqual(['sq1', 'sq2', 'sq3']);
    expect(ofType(events, 'llm_call_start').filter((e) => e.phase === 'router').every((e) => /^sq\d$/.test(e.subQuestionId))).toBe(true);
    expect(events.filter((e) => e.phase === 'research_reflect').every((e) => e.subQuestionId === undefined)).toBe(true);
    // Stops before the Explainer
    expect(events.some((e) => e.phase === 'explainer')).toBe(false);
    const complete = ofType(events, 'sub_question_complete').find((e) => e.subQuestionId === 'sq3');
    expect(complete).toMatchObject({ findingId: 'f3', queries: 1, budget: { queries: 3, maxQueries: 20, llmCalls: 4, maxLlmCalls: 40, budgetUsd: 2 } });
  });

  it('runs one at a time with maxParallel 1, reflecting after each', async () => {
    const { run, events } = setup({ limits: { maxParallel: 1 } });
    await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024')]));
    expect(sequence(events)).toEqual([
      'sub_question_start sq1',
      'sub_question_complete sq1',
      'reflect',
      'sub_question_start sq2',
      'sub_question_complete sq2',
      'reflect',
    ]);
  });

  it('applies a drop, then an add (located before it runs), then a stop', async () => {
    const { run, events, locateCalls } = setup({
      limits: { maxParallel: 1 },
      reflections: [
        { decision: 'drop', reason: 'the total is enough', drop: ['sq2', 'sq9'] },
        { decision: 'add', reason: 'explain the change', add: [{ text: SQ.change.text, purpose: 'change', dependsOn: ['sq1', 'sq2'], concepts: ['Order', 'Customer'] }] },
        { decision: 'stop', reason: 'answered' },
      ],
    });
    const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024'), sub('sq3', 'total')]));

    expect(out.research.reflections).toEqual([
      expect.objectContaining({ decision: 'drop', dropped: ['sq2'], refused: ['drop:sq9:unknown'] }),
      expect.objectContaining({ decision: 'add', added: ['sq4'] }),
      expect.objectContaining({ decision: 'stop' }),
    ]);
    expect(out.research.droppedSubQuestions).toEqual([{ subQuestionId: 'sq2', reason: 'the total is enough' }]);
    // The added one depends only on what is still in the plan, and went through Locate
    const sq4 = out.research.brief.subQuestions.find((s) => s.id === 'sq4')!;
    expect(sq4.dependsOn).toEqual(['sq1']);
    expect(locateCalls.map((c) => c.subQuestion.id)).toEqual(['sq1', 'sq3', 'sq4']);
    expect(out.research.findingsRaw.map((f) => `${f.subQuestionId}:${f.outcome}`)).toEqual(['sq1:answered', 'sq3:answered', 'sq4:answered']);
    expect(ofType(events, 'sub_question_start').map((e) => e.subQuestionId)).toEqual(['sq1', 'sq3', 'sq4']);
  });

  it('refuses an added concept the brief lacks unless one more scope tool call fetches it', async () => {
    const add: Reflection = { decision: 'add', add: [{ text: SQ.total.text, purpose: 'x', dependsOn: [], concepts: ['Store'] }] };
    const refused = setup({ limits: { maxParallel: 1 }, reflections: [add, { decision: 'stop' }] });
    const a = await refused.run(brief([sub('sq1', 'orders_2023')]));
    expect(a.research.reflections[0]).toMatchObject({ refused: ['concept:Store', 'add:no_known_concept'] });
    expect(a.caveats.join(' ')).toContain('not made');

    const fetchConcept = jest.fn(async (name: string) => ({ ...CONCEPTS[0], name, displayName: name, role: 'entity' as const }));
    const fetched = setup({ limits: { maxParallel: 1 }, reflections: [add, { decision: 'stop' }], fetchConcept });
    const b = await fetched.run(brief([sub('sq1', 'orders_2023')]));
    expect(fetchConcept).toHaveBeenCalledWith('Store');
    expect(b.research.reflections[0]).toMatchObject({ added: ['sq2'] });
    expect(b.research.brief.concepts.map((c) => c.name)).toContain('Store');
  });

  describe('activity (DA5.1)', () => {
    const activity = (overrides: Partial<ActivityOptions> = {}): Partial<ActivityOptions> => ({
      enabled: true,
      startedAt: Date.now(),
      slowCallMs: 30_000,
      callTimeoutMs: 0,
      maxRetries: 0,
      reasoningSummary: false,
      retryBackoffMs: 0,
      ...overrides,
    });

    it('tags data_located and the sub-run model calls with their sub-question', async () => {
      const { run, events } = setup({ activity: activity(), reflections: [{ decision: 'stop' }] });
      await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024')]));
      const located = events.filter((e) => e.type === 'activity' && e.kind === 'data_located');
      expect(located.map((e) => e.subQuestionId).sort()).toEqual(['sq1', 'sq2']);
      expect(located[0].detail).toEqual({ datasets: 2, concepts: expect.any(Number), unmapped: expect.any(Number) });
      const sent = events.filter((e) => e.type === 'activity' && e.kind === 'llm_sent');
      expect(sent.filter((e) => e.phase === 'router').map((e) => e.subQuestionId).sort()).toEqual(['sq1', 'sq2']);
      // The reflection is the run's, not a sub-question's
      expect(sent.filter((e) => e.phase === 'research_reflect').every((e) => e.subQuestionId === undefined)).toBe(true);
      // Counts only: no sub-question text, SQL or concept definition
      expect(JSON.stringify(events.filter((e) => e.type === 'activity'))).not.toContain('SELECT');
    });

    it('a model call that times out ends that sub-question not_answerable (llm_timeout); the run goes on', async () => {
      const { run, events } = setup({ activity: activity({ callTimeoutMs: 40 }), hangOn: SQ.orders_2023.text });
      const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024')]));
      const [a, b] = ['sq1', 'sq2'].map((id) => out.research.findingsRaw.find((f) => f.subQuestionId === id)!);
      expect(a.outcome).toBe('not_answerable');
      expect(a.reason).toBe('llm_timeout');
      expect(a.caveats.join(' ')).toContain('did not reply within');
      expect(b.outcome).toBe('answered');
      expect(events.find((e) => e.type === 'activity' && e.kind === 'llm_timeout')).toMatchObject({ subQuestionId: 'sq1', phase: 'router' });
      expect(out.research.stoppedBy).toBeNull();
    });
  });

  it('carries a failed sub-run as failed with its reason and goes on', async () => {
    const { run } = setup({ discovery: buildDiscovery({ failSql: 'GROUP BY store_id' }) });
    const out = await run(brief([sub('sq1', 'broken'), sub('sq2', 'total')]));
    const [a, b] = ['sq1', 'sq2'].map((id) => out.research.findingsRaw.find((f) => f.subQuestionId === id)!);
    expect(a.outcome).toBe('failed');
    expect(a.reason).toContain('the connection failed');
    expect(b.outcome).toBe('answered');
  });

  it('makes a Locate refusal not_answerable without running it', async () => {
    const { run, events } = setup({
      locate: async (input) => ({
        located: {
          subQuestionId: input.subQuestion.id,
          concepts: input.subQuestion.concepts,
          mappings: [],
          datasets: [],
          metrics: [],
          joinStatus: 'not_checked',
          warnings: [],
          notAnswerable: { reason: 'no_data_yet', detail: 'No data is mapped yet to: CustomerSatisfaction' },
        },
        pack: null,
      }),
    });
    const out = await run(brief([sub('sq1', 'total')]));
    expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'not_answerable', reason: 'no_data_yet', queries: 0 });
    expect(ofType(events, 'sub_question_start')).toHaveLength(0);
    expect(ofType(events, 'sub_question_complete')[0]).toMatchObject({ status: 'not_answerable' });
  });

  it('counts empty-result probes against the query budget', async () => {
    const { run, budget, discovery } = setup();
    const out = await run(brief([sub('sq1', 'typo')]));
    const f = out.research.findingsRaw[0];
    expect(f.stepResults[0].emptyResultProbe).toBeDefined();
    expect(f.queries).toBeGreaterThan(1);
    expect(f.queries).toBe(discovery.executeQuery.mock.calls.length);
    expect(budget.queries).toBe(f.queries);
  });

  describe('each cap stops the loop with research_stopped naming it', () => {
    const three = () => brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024'), sub('sq3', 'total')]);

    it.each([
      ['maxSubQuestions', { maxSubQuestions: 1 }],
      ['maxQueries', { maxQueries: 1 }],
      ['maxLlmCalls', { maxLlmCalls: 2 }],
    ] as const)('%s', async (cap, limits) => {
      const { run, events } = setup({ limits: { ...limits, maxParallel: 1 } });
      const out = await run(three());
      const stopped = ofType(events, 'research_stopped');
      expect(stopped).toHaveLength(1);
      expect(stopped[0]).toMatchObject({ cap, limit: Object.values(limits)[0], used: Object.values(limits)[0] });
      expect(out.research.stoppedBy?.cap).toBe(cap);
      expect(out.research.findingsRaw.map((f) => f.outcome)).toEqual(['answered', 'not_run', 'not_run']);
      expect(out.research.findingsRaw[1].reason).toBe(cap);
    });

    it('maxDurationSeconds', async () => {
      let t = 0;
      const { run, events } = setup({
        limits: { maxParallel: 1, maxDurationSeconds: 30 },
        now: () => t,
        discovery: buildDiscovery({ onExecute: () => (t += 31_000) }),
      });
      const out = await run(three());
      expect(ofType(events, 'research_stopped')[0]).toMatchObject({ cap: 'maxDurationSeconds', limit: 30 });
      expect(out.research.findingsRaw[0].outcome).toBe('answered');
      expect(out.research.findingsRaw.slice(1).every((f) => f.outcome === 'not_run')).toBe(true);
    });

    it('budgetUsd (priced model)', async () => {
      const { run, events, budget } = setup({
        limits: { maxParallel: 1, budgetUsd: 0.001 },
        model: { provider: 'anthropic', name: 'claude-opus-4-6' },
      });
      const out = await run(three());
      expect(ofType(events, 'research_stopped')[0]).toMatchObject({ cap: 'budgetUsd', limit: 0.001 });
      expect(budget.costKnown).toBe(true);
      expect(budget.costUsd).toBeGreaterThanOrEqual(0.001);
      expect(out.research.stoppedBy?.cap).toBe('budgetUsd');
      // The sub-run in flight had no result when the cap refused its next step
      expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'abandoned', reason: 'budgetUsd' });
    });

    it('an unpriced model makes the cost unknown and cannot trip budgetUsd', async () => {
      const { run, budget, events } = setup({ limits: { budgetUsd: 0.001 } });
      await run(brief([sub('sq1', 'total')]));
      expect(budget.costKnown).toBe(false);
      expect(budget.snapshot().costUsd).toBeNull();
      // The spend limit still travels with the snapshot ("of $0.00" on the activity line, #472)
      expect(budget.snapshot().budgetUsd).toBe(0.001);
      expect(ofType(events, 'research_stopped')).toHaveLength(0);
    });
  });

  it('an abort ("Answer now") stops the loop with cap user', async () => {
    const controller = new AbortController();
    const { run, events } = setup({
      limits: { maxParallel: 1 },
      signal: controller.signal,
      discovery: buildDiscovery({ onExecute: () => controller.abort() }),
    });
    const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024')]));
    expect(ofType(events, 'research_stopped')).toEqual([
      expect.objectContaining({ cap: 'user', limit: null, used: null, message: 'Stopped at your request.' }),
    ]);
    expect(out.research.stoppedBy?.cap).toBe('user');
    // The statement in flight is not waited for (#847)
    expect(out.research.findingsRaw.map((f) => `${f.subQuestionId}:${f.outcome}:${f.reason ?? ''}`)).toEqual(['sq1:abandoned:user', 'sq2:not_run:user']);
  });

  describe('what is in flight when the run ends (DA6.3, #847)', () => {
    it('a sub-run whose Router call hangs past the deadline ends abandoned; the findings so far are kept', async () => {
      const { run, tracer, events } = setup({ limits: { maxParallel: 1, maxDurationSeconds: 3 }, hangOn: SQ.orders_2024.text });
      const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024'), sub('sq3', 'total')]));
      expect(out.research.findingsRaw.map((f) => `${f.subQuestionId}:${f.outcome}:${f.reason ?? ''}`)).toEqual([
        'sq1:answered:',
        'sq2:abandoned:maxDurationSeconds',
        'sq3:not_run:maxDurationSeconds',
      ]);
      expect(out.research.findingsRaw[0].resultData[1].rows).toHaveLength(3);
      expect(out.research.stoppedBy?.cap).toBe('maxDurationSeconds');
      expect(tracer.timeoutFailure()).toBeNull();
      expect(JSON.stringify(events)).not.toContain('llm_timeout');
    });

    it('a Locate that hangs past the deadline is abandoned, not failed', async () => {
      const { run } = setup({ limits: { maxDurationSeconds: 1 }, locate: () => new Promise(() => undefined) });
      const out = await run(brief([sub('sq1', 'total')]));
      expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'abandoned', reason: 'maxDurationSeconds' });
    });

    it('rows that were there when the run was stopped are kept, with a caveat that their checks did not finish', async () => {
      const controller = new AbortController();
      const { run, events } = setup({ signal: controller.signal });
      const push = events.push.bind(events);
      events.push = (e: any) => {
        if (e.type === 'phase_start' && e.phase === 'verifier') controller.abort();
        return push(e);
      };
      const out = await run(brief([sub('sq1', 'total')]));
      const [f] = out.research.findingsRaw;
      expect(f.outcome).toBe('answered');
      expect(f.verificationReport).toBeNull();
      expect(f.resultData[1].rows).toHaveLength(1);
      expect(f.caveats).toContain(CHECKS_STOPPED_CAVEAT);
    });

    it('a statement that hangs is not waited for', async () => {
      const discovery = buildDiscovery();
      discovery.executeQuery.mockImplementation(() => new Promise(() => undefined) as any);
      const { run } = setup({ limits: { maxDurationSeconds: 1 }, discovery });
      const out = await run(brief([sub('sq1', 'total')]));
      expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'abandoned', reason: 'maxDurationSeconds' });
    });
  });

  it('abandons a sub-run whose model call the budget refuses mid-run', async () => {
    const controller = new AbortController();
    controller.abort();
    const { run } = setup({ signal: controller.signal });
    // Aborted before the first sub-run: nothing starts
    const out = await run(brief([sub('sq1', 'total')]));
    expect(out.research.findingsRaw[0]).toMatchObject({ outcome: 'not_run', reason: 'user' });
  });

  it('marks a dependent not_answerable (input_truncated) when its dependency was cut at the row cap; nothing is combined', async () => {
    const { run, discovery, combineCalls, events } = setup({ limits: { intermediateRowCap: 1, maxParallel: 1 } });
    const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'change_combined', ['sq1'])]));
    expect(out.research.findingsRaw[0]).toMatchObject({ rowCap: 1, truncated: true });
    expect(out.research.findingsRaw[1]).toMatchObject({ outcome: 'not_answerable', reason: 'input_truncated', queries: 0 });
    expect(out.research.findingsRaw[1].combine).toBeUndefined();
    expect(out.research.findingsRaw[1].caveats.join(' ')).toContain('sq1');
    // Only sq1's statement ran: no push-down, no combine query
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(combineCalls).toHaveLength(0);
    expect(events.some((e) => e.phase === 'research_combine')).toBe(false);
  });

  describe('combining findings (DA4.12, #345)', () => {
    it('pushes a dependent sub-question down as one statement with its dependency as a CTE', async () => {
      const { run, routerCalls, discovery, combineCalls } = setup({ limits: { maxParallel: 1 } });
      const out = await run(brief([sub('sq1', 'orders_2023'), sub('sq2', 'total_2023', ['sq1'])]));
      const [f1, f2] = out.research.findingsRaw;
      expect(f2).toMatchObject({ outcome: 'answered', engine: 'warehouse' });
      expect(f2.combine).toEqual({
        mode: 'push_down',
        inputs: [{ subQuestionId: 'sq1', findingId: 'f1', tableName: 'finding_sq1', sql: SQ.orders_2023.sql, engine: 'warehouse', rowCount: f1.resultData[1].rowCount }],
      });
      // The Router's prompt carried sq1's statement under its CTE name
      const sq2Prompt = String(routerCalls.find((m) => m[1].content === SQ.total_2023.text)![0].content);
      expect(sq2Prompt).toContain('### finding_sq1: ' + SQ.orders_2023.text);
      expect(sq2Prompt).toContain(SQ.orders_2023.sql);
      expect(sq2Prompt).toContain('WITH finding_sq1 AS');
      // sq1's own prompt had no such section
      expect(String(routerCalls.find((m) => m[1].content === SQ.orders_2023.text)![0].content)).not.toContain('finding_sq1');
      // One statement on the warehouse, with the CTE; no DuckDB
      const statements = discovery.executeQuery.mock.calls.map((c) => c[1] as string);
      expect(statements).toHaveLength(2);
      expect(statements[1]).toContain('WITH finding_sq1 AS');
      expect(combineCalls).toHaveLength(0);
      // The pushed-down total equals the sum of sq1's rows
      const sum = f1.resultData[1].rows.reduce((acc, r) => acc + Number(r[1]), 0);
      expect(Number(f2.resultData[1].rows[0][0])).toBe(sum);
    });

    it('combines in DuckDB when the push-down fails validation twice; the result equals the single statement on the fixture', async () => {
      const { run, events, discovery, combineCalls, routerCalls } = setup({ reflections: [{ decision: 'continue' }, { decision: 'continue' }, { decision: 'stop' }] });
      const out = await run(
        brief([sub('sq1', 'orders_2023'), sub('sq2', 'orders_2024'), sub('sq3', 'change_combined', ['sq1', 'sq2']), sub('sq4', 'top_growth', ['sq3'])]),
      );
      const f3 = out.research.findingsRaw.find((f) => f.subQuestionId === 'sq3')!;
      expect(f3).toMatchObject({ outcome: 'answered', engine: 'duckdb' });
      expect(f3.combine).toMatchObject({
        mode: 'duckdb',
        reason: 'push_down_failed_validation',
        inputs: [
          { subQuestionId: 'sq1', tableName: 'finding_sq1', engine: 'warehouse' },
          { subQuestionId: 'sq2', tableName: 'finding_sq2', engine: 'warehouse' },
        ],
        query: { kind: 'combine', engine: 'duckdb', origin: 'model', sql: COMBINE_SQL[SQ.change_combined.text], runnableOnSource: false },
      });
      expect(f3.caveats.join(' ')).toMatch(/failed validation twice/);
      expect(f3.caveats.join(' ')).toMatch(/combine step \(DuckDB\)/);

      // NF.1: the combined step has the formats of its columns
      expect(f3.stepResults[0].columns!.map((c) => [c.name, c.type, c.format?.kind])).toEqual([
        ['segment', 'string', undefined],
        // The difference of two counts stays a count
        ['change', 'number', 'count'],
      ]);

      // The equivalent single statement on the warehouse fixture
      const single = await db.query(
        `WITH a AS (${SQ.orders_2023.sql}), b AS (${SQ.orders_2024.sql}) ` +
          'SELECT a.segment, b.orders_2024 - a.orders_2023 AS change FROM a JOIN b USING (segment) ORDER BY a.segment',
      );
      expect(f3.resultData[1].columns).toEqual(single.columns);
      expect(f3.resultData[1].rows).toEqual(single.rows.map((r) => r.map(plain)));
      expect(f3.resultData[1].rows.length).toBeGreaterThan(0);
      // Its standalone form is the same computation as one warehouse statement (dry-run there)
      const standalone = f3.combine!.query!.standaloneSql!;
      expect(standalone).toMatch(/^WITH finding_sq1 AS \(/);
      const rerun = await db.query(standalone);
      expect(rerun.rows.map((r) => r.map(plain))).toEqual(f3.resultData[1].rows);

      // sq4 depends on a DuckDB result: combined directly, the Router never saw it
      const f4 = out.research.findingsRaw.find((f) => f.subQuestionId === 'sq4')!;
      expect(f4).toMatchObject({ outcome: 'answered', engine: 'duckdb', combine: { mode: 'duckdb', reason: 'dependency_from_duckdb' } });
      expect(f4.combine!.inputs[0]).toMatchObject({ subQuestionId: 'sq3', engine: 'duckdb', sql: COMBINE_SQL[SQ.change_combined.text] });
      expect(f4.combine!.query!.standaloneSql).toBeUndefined();
      expect(f4.combine!.query!.note).toMatch(/cannot run on the database/);
      const top = [...single.rows].sort((x, y) => Number(y[1]) - Number(x[1]) || String(x[0]).localeCompare(String(y[0])))[0][0];
      expect(f4.resultData[1].rows).toEqual([[top]]);
      expect(routerCalls.some((m) => m[1].content === SQ.top_growth.text)).toBe(false);

      // Combine statements never reach the warehouse; each counts as one query
      expect(discovery.executeQuery.mock.calls.every((c) => !String(c[1]).includes('a.segment, b.orders_2024'))).toBe(true);
      expect(combineCalls).toHaveLength(2);
      expect(f4.queries).toBe(1);
      expect(events.filter((e) => e.type === 'tool_end' && e.name === 'combine_findings').map((e) => e.subQuestionId)).toEqual(['sq3', 'sq4']);
      expect(events.filter((e) => e.phase === 'research_combine').every((e) => /^sq[34]$/.test(e.subQuestionId))).toBe(true);
    });
  });
});

describe('sub-run graph (DA4.11)', () => {
  it('has the data path nodes and no Explainer', () => {
    const { llm } = buildLlm();
    const graph = buildSubRunGraph(
      {
        llm,
        structuredLlm: llm,
        neoOntologyService: {},
        joinPathResolver: {},
        discoveryService: {},
        sandboxService: {},
        ontologyId: 'o',
        connectionId: 'c',
        databaseName: 'd',
        databaseType: 'postgresql',
        emit: jest.fn(),
        tracer: new DataAgentTracer('m', 'openai', 'x', undefined, jest.fn()),
        webSearchTool: null,
      },
      500,
    );
    const nodes = Object.keys((graph as any).nodes).filter((n) => !n.startsWith('__'));
    expect(nodes.sort()).toEqual(['executor', 'grounding', 'planner', 'router', 'sql_builder', 'validate', 'verifier']);
  });
});

describe('research investigate loop and the source changes guard (OD.17, #585)', () => {
  const STATUS = {
    kind: 'column' as const,
    name: 'orders.status',
    dataset: 'orders',
    field: 'status',
    findingCode: 'column_removed' as const,
    cause: { kind: 'column' as const, name: 'orders.status', dataset: 'orders', field: 'status' },
  };

  it('a sub-question that needs a broken element is not_answerable; the others are answered and the diagnosis is read once', async () => {
    const read = jest.fn(async () => ({ runId: 'run-1', checkedAt: new Date().toISOString(), subjects: [STATUS] }));
    const guard = new SourceChangeGuard({ ontologyId: 'ont-fixture', maxAgeHours: 48, read });
    const { run, discovery } = setup({ sourceChanges: guard });
    const result = await run(brief([sub('sq1', 'total'), sub('sq2', 'typo')]));

    const [answered, refused] = ['sq1', 'sq2'].map((id) => result.research.findingsRaw.find((f) => f.subQuestionId === id)!);
    expect(answered).toMatchObject({ subQuestionId: 'sq1', outcome: 'answered' });
    expect(refused).toMatchObject({ subQuestionId: 'sq2', outcome: 'not_answerable', reason: 'source_changed', resultData: {}, truncated: false });
    expect(refused.cannotAnswer).toMatchObject({ reason: 'source_changed' });
    // The statement that reads the removed column reached the warehouse in no form
    const sent = [...discovery.validateQuery.mock.calls, ...discovery.executeQuery.mock.calls].map((c) => String(c[1]));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((q) => q.includes('status'))).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(guard.outcome()).toMatchObject({ checked: true, matched: ['orders.status'] });
  });
});

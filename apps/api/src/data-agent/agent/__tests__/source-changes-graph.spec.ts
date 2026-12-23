/**
 * OD.17 (#585): the source changes guard wired into the real graph with the
 * real nodes and tracer. Only the LLM, the warehouse (DiscoveryService), the
 * join path resolver, Neo4j and the diagnosis read are fakes. The diagnosis
 * holds a removed column and a removed table.
 */
import type { BreakingSubject, OpenBreakingSubjects } from '../../../ontologies/doctor/doctor-read.service';
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { sourceChangedText, SourceChangeGuard } from '../utils/source-changes';
import type { RouterOutput, RouterQuery } from '../types';

// ─── Ontology: orders (many) → customers (one) ───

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
    description: 'Orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n  - name: shipping_cost\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    description: 'Customers',
    yaml: 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n',
  },
];

const GOOD_SQL =
  'SELECT c."state", SUM(o."amount") AS "revenue" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."state"';

function query(overrides: Partial<RouterQuery> = {}): RouterQuery {
  return {
    sql: GOOD_SQL,
    description: 'Revenue by customer state',
    datasetsUsed: ['orders', 'customers'],
    relationshipsUsed: ['orders_customer'],
    measureDatasets: ['orders'],
    groupByColumns: ['state'],
    expectedColumns: ['state', 'revenue'],
    reconcileSql: null,
    chart: { type: 'bar', x: 'state', y: ['revenue'], title: 'Revenue by state' },
    assumptions: ['All order statuses'],
    timeWindow: null,
    filters: [],
    ...overrides,
  };
}

function routerOutput(overrides: Partial<RouterOutput> = {}): RouterOutput {
  return {
    route: 'simple',
    intent: 'Revenue by state',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: query(),
    ...overrides,
  };
}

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
  steps: [
    {
      id: 1,
      description: 'Revenue by state',
      strategy: 'sql',
      dependsOn: [],
      datasets: ['orders', 'customers'],
      expectedOutput: 'state, revenue',
      chartType: null,
      measureDatasets: ['orders'],
      groupByDatasets: ['customers'],
    },
  ],
};

const SQL_BUILDER_QUERIES = {
  queries: [
    {
      stepId: 1,
      description: 'Revenue by state',
      fullSql: GOOD_SQL,
      expectedColumns: ['state', 'revenue'],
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

const INPUT = {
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

/** Reads no column that any test removes. */
const SAFE_SQL =
  'SELECT c."customer_id", SUM(o."amount") AS "revenue" FROM shop.orders o JOIN shop.customers c ON o."customer_id" = c."customer_id" GROUP BY c."customer_id"';
const safeQuery = (over: Partial<RouterQuery> = {}) =>
  query({ sql: SAFE_SQL, groupByColumns: ['customer_id'], expectedColumns: ['customer_id', 'revenue'], chart: null, ...over });

function removed(dataset: string, column: string): BreakingSubject {
  return {
    kind: 'column',
    name: `${dataset}.${column}`,
    dataset,
    field: column,
    findingCode: 'column_removed',
    cause: { kind: 'column', name: `${dataset}.${column}`, dataset, field: column },
  };
}
const STATE = removed('customers', 'state');
/** Named by no statement of these tests: only the warehouse's error shows that the query needs it. */
const DISCOUNT = removed('orders', 'discount');
const CUSTOMERS_GONE: BreakingSubject = {
  kind: 'dataset',
  name: 'customers',
  findingCode: 'table_removed',
  cause: { kind: 'table', name: 'shop.customers', dataset: 'customers' },
};

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
const ROWS = { data: { rowCount: 2, columns: ['state', 'revenue'], rows: [['TX', 100], ['CA', 80]], truncated: false }, timings };

interface Answers {
  route?: RouterOutput;
  repair?: RouterQuery | null;
  plan?: unknown;
  queries?: unknown;
  /** Reply of the plain calls (the Executor's SQL repair and the Explainer). */
  text?: string;
}

function buildLlm(answers: Answers) {
  const structured = (name: string) => ({
    invoke: jest.fn(async () => {
      if (name === 'route_question') return { parsed: answers.route ?? routerOutput(), raw };
      if (name === 'repair_query') return { parsed: answers.repair ?? null, raw };
      if (name === 'create_plan') return { parsed: answers.plan ?? PLAN, raw };
      if (name === 'generate_queries') return { parsed: answers.queries ?? SQL_BUILDER_QUERIES, raw };
      throw new Error(`unexpected structured call ${name}`);
    }),
  });
  return {
    withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => structured(opts.name)),
    invoke: jest.fn(async () => ({ content: answers.text ?? 'Texas leads revenue.', ...raw })),
    bindTools: jest.fn(),
  };
}

interface Setup extends Answers {
  subjects?: BreakingSubject[];
  /** `absent`: the deps hold no `sourceChanges` key (the guard is off). */
  guard?: 'on' | 'absent' | 'null';
  read?: () => Promise<OpenBreakingSubjects | null>;
  fastPath?: boolean;
  validateQuery?: jest.Mock;
  executeQuery?: jest.Mock;
}

function setup(opts: Setup = {}) {
  const events: any[] = [];
  const emit = jest.fn((e: any) => events.push(e));
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const read = jest.fn(
    opts.read ?? (async () => ({ runId: 'run-1', checkedAt: new Date().toISOString(), subjects: opts.subjects ?? [STATE] })),
  );
  const guard = new SourceChangeGuard({ ontologyId: 'ont-1', maxAgeHours: 48, read });
  const discovery = {
    validateQuery: opts.validateQuery ?? jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: opts.executeQuery ?? jest.fn().mockResolvedValue(ROWS),
  };
  const llm = buildLlm(opts);
  const mode = opts.guard ?? 'on';
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['orders', 'customers'], edges: [EDGE] }),
      resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [EDGE] } }),
    },
    discoveryService: discovery,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: opts.fastPath ?? true,
    ...(mode === 'on' ? { sourceChanges: guard } : mode === 'null' ? { sourceChanges: null } : {}),
  });
  const purposes = () => tracer.getTraces().map((t) => t.purpose);
  const prompts = () => tracer.getTraces().map((t) => t.promptMessages.map((m) => m.content));
  return { graph, llm, discovery, read, guard, events, tracer, purposes, prompts };
}

function expectRefusal(state: any, subject: BreakingSubject) {
  expect(state.cannotAnswer).toEqual({
    reason: 'source_changed',
    detail: sourceChangedText([subject]),
    changedElements: [{ kind: subject.kind, name: subject.name, findingCode: subject.findingCode }],
  });
  expect(state.explainerOutput?.narrative).toBe(sourceChangedText([subject]));
  expect(state.explainerOutput?.charts).toEqual([]);
  expect(state.explainerOutput?.caveats.join(' ')).toContain(subject.name);
}

const analytical = () => routerOutput({ route: 'analytical', query: null });

describe('source changes guard in the graph (OD.17)', () => {
  describe('refusals', () => {
    it('simple tier: the router query is refused before any dry run; the only model call is the route', async () => {
      const s = setup();
      const state = await s.graph.invoke(INPUT);

      expectRefusal(state, STATE);
      expect(s.purposes()).toEqual(['route']);
      expect(s.llm.invoke).not.toHaveBeenCalled();
      expect(s.discovery.validateQuery).not.toHaveBeenCalled();
      expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      expect(s.guard.outcome()).toMatchObject({ checked: true, matched: ['customers.state'], findingCodes: ['column_removed'], runId: 'run-1' });
      expect(s.events).toContainEqual(expect.objectContaining({ type: 'text', content: sourceChangedText([STATE]) }));
    });

    it('at the grounded plan: no SQL is generated', async () => {
      const s = setup({ route: analytical(), subjects: [CUSTOMERS_GONE] });
      const state = await s.graph.invoke(INPUT);

      expectRefusal(state, CUSTOMERS_GONE);
      expect(s.purposes()).toEqual(['route', 'plan_generation']);
      expect(s.discovery.validateQuery).not.toHaveBeenCalled();
      expect(s.discovery.executeQuery).not.toHaveBeenCalled();
    });

    it('at the generated SQL: nothing is sent to the warehouse', async () => {
      const s = setup({ route: analytical() });
      const state = await s.graph.invoke(INPUT);

      expectRefusal(state, STATE);
      expect(s.purposes()).toEqual(['route', 'plan_generation', 'query_generation']);
      expect(s.discovery.validateQuery).not.toHaveBeenCalled();
      expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      expect(s.llm.invoke).not.toHaveBeenCalled();
    });

    it('without the fast path too', async () => {
      const s = setup({ fastPath: false });
      expectRefusal(await s.graph.invoke(INPUT), STATE);
      expect(s.purposes()).toEqual(['plan_generation', 'query_generation']);
    });

    describe('simple tier repair', () => {
      const missing = 'column "discount" does not exist';

      it('a failed dry run that names a broken column is refused, not repaired', async () => {
        const validateQuery = jest.fn().mockResolvedValue({ data: { ok: false, error: missing }, timings });
        const s = setup({ route: routerOutput({ query: safeQuery() }), subjects: [DISCOUNT], validateQuery });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, DISCOUNT);
        expect(s.purposes()).toEqual(['route']);
        expect(validateQuery).toHaveBeenCalledTimes(1);
        expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      });

      it('a repaired statement that reads a broken column is never sent', async () => {
        const bad = safeQuery({ relationshipsUsed: ['not_declared'] });
        const s = setup({ route: routerOutput({ query: bad }), repair: query() });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, STATE);
        expect(s.purposes()).toEqual(['route', 'simple_query_repair']);
        expect(s.discovery.validateQuery).not.toHaveBeenCalled();
        expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      });

      it('a repaired statement whose dry run names a broken column is refused, not escalated', async () => {
        const validateQuery = jest
          .fn()
          .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at or near "GROUP"' }, timings })
          .mockResolvedValue({ data: { ok: false, error: missing }, timings });
        const s = setup({ route: routerOutput({ query: safeQuery() }), repair: safeQuery(), subjects: [DISCOUNT], validateQuery });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, DISCOUNT);
        expect(s.purposes()).toEqual(['route', 'simple_query_repair']);
        expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      });
    });

    describe('a query that fails in the Executor', () => {
      const SAFE_QUERIES = { queries: [{ ...SQL_BUILDER_QUERIES.queries[0], fullSql: SAFE_SQL, groupByColumns: ['customer_id'] }] };
      const missing = 'column "discount" does not exist';
      const base = { route: analytical(), queries: SAFE_QUERIES, subjects: [DISCOUNT] };

      it('failed dry run: no repair is asked, nothing runs, no verification', async () => {
        const validateQuery = jest.fn().mockResolvedValue({ data: { ok: false, error: missing }, timings });
        const s = setup({ ...base, validateQuery });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, DISCOUNT);
        expect(s.purposes()).toEqual(['route', 'plan_generation', 'query_generation']);
        expect(validateQuery).toHaveBeenCalledTimes(1);
        expect(s.discovery.executeQuery).not.toHaveBeenCalled();
        expect(state.verificationReport).toBeNull();
      });

      it('failed execution: refused with no verification and no revision', async () => {
        const executeQuery = jest.fn().mockRejectedValue(new Error(missing));
        const s = setup({ ...base, executeQuery });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, DISCOUNT);
        expect(executeQuery).toHaveBeenCalledTimes(1);
        expect(s.purposes()).toEqual(['route', 'plan_generation', 'query_generation']);
        expect(state.revisionCount).toBe(0);
      });

      it('a repaired statement that reads a broken column is never sent', async () => {
        const validateQuery = jest.fn().mockResolvedValue({ data: { ok: false, error: 'syntax error at or near "GROUP"' }, timings });
        const s = setup({ ...base, subjects: [STATE], validateQuery, text: GOOD_SQL });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, STATE);
        expect(s.purposes()).toEqual(['route', 'plan_generation', 'query_generation', 'sql_repair_step_1']);
        // The first statement only
        expect(validateQuery).toHaveBeenCalledTimes(1);
        expect(s.discovery.executeQuery).not.toHaveBeenCalled();
      });

      it('the steps after the refused one do not run', async () => {
        const plan = { ...PLAN, steps: [PLAN.steps[0], { ...PLAN.steps[0], id: 2 }] };
        const queries = { queries: [SAFE_QUERIES.queries[0], { ...SAFE_QUERIES.queries[0], stepId: 2 }] };
        const executeQuery = jest.fn().mockRejectedValue(new Error(missing));
        const s = setup({ ...base, plan, queries, executeQuery });
        const state = await s.graph.invoke(INPUT);

        expectRefusal(state, DISCOUNT);
        expect(executeQuery).toHaveBeenCalledTimes(1);
        expect(state.stepResults).toHaveLength(1);
      });

      it('an error that names nothing broken is repaired as before', async () => {
        const validateQuery = jest
          .fn()
          .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at or near "GROUP"' }, timings })
          .mockResolvedValue({ data: { ok: true }, timings });
        const s = setup({ ...base, validateQuery, text: SAFE_SQL });
        const state = await s.graph.invoke(INPUT);

        expect(state.cannotAnswer).toBeFalsy();
        expect(s.purposes()).toContain('sql_repair_step_1');
        expect(s.discovery.executeQuery).toHaveBeenCalled();
      });
    });
  });

  describe('guard off, nothing broken or not checked', () => {
    const routes: Array<[string, Setup]> = [
      ['simple', {}],
      ['analytical', { route: analytical() }],
    ];
    const run = async (opts: Setup) => {
      const s = setup(opts);
      const state = await s.graph.invoke(INPUT);
      return { s, seen: { prompts: s.prompts(), purposes: s.purposes(), sql: s.discovery.executeQuery.mock.calls, cannot: state.cannotAnswer ?? null, narrative: state.explainerOutput?.narrative, caveats: state.explainerOutput?.caveats } };
    };

    it.each(routes)('%s route: off reads nothing; on with nothing broken sends the same prompts and SQL', async (_label, opts) => {
      const off = await run({ ...opts, guard: 'absent' });
      const nulled = await run({ ...opts, guard: 'null' });
      const clean = await run({ ...opts, subjects: [DISCOUNT] });

      expect(off.s.read).not.toHaveBeenCalled();
      expect(off.s.guard.outcome()).toBeNull();
      expect(off.seen.cannot).toBeNull();
      expect(off.seen.sql.length).toBeGreaterThan(0);
      expect(nulled.seen).toEqual(off.seen);
      expect(clean.seen).toEqual(off.seen);
      expect(clean.s.read).toHaveBeenCalledTimes(1);
      expect(clean.s.guard.outcome()).toMatchObject({ checked: true, matched: [] });
    });

    it.each([
      ['no_diagnosis', async () => null],
      ['diagnosis_too_old', async () => ({ runId: 'run-1', checkedAt: '2020-01-01T00:00:00.000Z', subjects: [STATE] })],
      [
        'diagnosis_unavailable',
        async (): Promise<OpenBreakingSubjects> => {
          throw new Error('down');
        },
      ],
    ])('%s answers as with the guard off', async (reason, read) => {
      const off = await run({ guard: 'absent' });
      const unchecked = await run({ read: read as () => Promise<OpenBreakingSubjects | null> });

      expect(unchecked.seen).toEqual(off.seen);
      expect(unchecked.s.guard.outcome()).toMatchObject({ checked: false, reason, matched: [] });
    });

    it('a conversational answer reads no diagnosis', async () => {
      const s = setup({ route: routerOutput({ route: 'conversational', query: null }) });
      await s.graph.invoke(INPUT);
      expect(s.read).not.toHaveBeenCalled();
      expect(s.guard.outcome()).toBeNull();
    });
  });
});

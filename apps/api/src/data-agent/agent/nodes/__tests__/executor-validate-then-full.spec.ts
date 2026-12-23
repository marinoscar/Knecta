import { SqlErrorLog } from '../../../diagnostics/sql-error-log';
import { createExecutorNode } from '../executor.node';
import { buildExplainerPrompt } from '../../prompts/explainer.prompt';
import { buildResultCaveats } from '../../utils/result-caveats';

/** DA2.11: the executor dry-runs each step's SQL, repairs once, and runs it once. */

const timings = { connectMs: 0, elapsedMs: 4, reused: true, pooled: true };

function makeState(fullSql: string) {
  return {
    plan: {
      complexity: 'simple',
      intent: 'Revenue',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'total',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps: [{ id: 1, description: 'Sum revenue', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'x' }],
    },
    querySpecs: [{ stepId: 1, description: 'Sum revenue', fullSql, expectedColumns: [], notes: '' }],
    joinPlan: { relevantDatasets: [], joinPaths: [], notes: '' },
    stepResults: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    databaseType: 'postgresql',
  } as any;
}

function setup(discovery: any, repairText = 'SELECT SUM(total) AS revenue FROM orders') {
  const invoke = jest.fn().mockResolvedValue({ content: repairText, usage_metadata: {} });
  const llm = { invoke, bindTools: jest.fn() };
  const emit = jest.fn();
  const tracer = {
    trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  };
  const node = createExecutorNode(llm, {}, discovery, { executeCode: jest.fn() } as any, 'conn', 'db', emit, tracer as any);
  return { node, emit, invoke };
}

describe('executor: validate then full', () => {
  it('runs one dry run and one execution, and emits warehouse metrics in tool_end', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { columns: ['revenue'], rows: [[10]], rowCount: 1, truncated: false },
        timings: { ...timings, elapsedMs: 9 },
      }),
    };
    const { node, emit, invoke } = setup(discovery);

    const result = await node(makeState('SELECT SUM(total) AS revenue FROM orders'));

    expect(discovery.validateQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery).toHaveBeenCalledWith('conn', 'SELECT SUM(total) AS revenue FROM orders', 500, 'db');
    expect(invoke).not.toHaveBeenCalled();
    const toolEnd = emit.mock.calls.map((c) => c[0]).find((e) => e.type === 'tool_end' && e.name === 'query_database');
    expect(toolEnd.result).toBe('1 rows returned');
    expect(toolEnd.warehouse).toMatchObject({ validateMs: 4, connectMs: 0, executeMs: 9, rows: 1, truncated: false });
    expect(result.stepResults![0].sqlResult).toMatchObject({ rowCount: 1, truncated: false, rowCap: 500 });
  });

  it('repairs once after a failed dry run and runs the repaired SQL once', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'column "totl" does not exist' }, timings })
        .mockResolvedValueOnce({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { columns: ['revenue'], rows: [[10]], rowCount: 1, truncated: false },
        timings,
      }),
    };
    const { node, emit, invoke } = setup(discovery);

    const result = await node(makeState('SELECT SUM(totl) AS revenue FROM orders'));

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery.mock.calls[0][1]).toBe('SELECT SUM(total) AS revenue FROM orders');
    const events = emit.mock.calls.map((c) => c[0]);
    expect(events.some((e) => e.type === 'tool_error' && e.error === 'column "totl" does not exist')).toBe(true);
    // The last tool_start before tool_end carries the SQL that ran
    const starts = events.filter((e) => e.type === 'tool_start' && e.name === 'query_database');
    expect(starts[starts.length - 1].args.sql).toBe('SELECT SUM(total) AS revenue FROM orders');
    expect(result.stepResults![0].error).toBeUndefined();
  });

  it('fails the step without running anything when the repair still does not validate', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: false, error: 'syntax error' }, timings }),
      executeQuery: jest.fn(),
    };
    const { node } = setup(discovery, 'SELECT FROM');

    const result = await node(makeState('SELEC 1'));

    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(result.stepResults![0].error).toBe('SQL Error: syntax error');
  });

  it('passes truncation to the Explainer as a caveat', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { columns: ['id'], rows: Array.from({ length: 500 }, (_, i) => [i]), rowCount: 500, truncated: true },
        timings,
      }),
    };
    const { node } = setup(discovery);
    const result = await node(makeState('SELECT id FROM orders'));

    expect(result.stepResults![0].sqlResult).toMatchObject({ rowCount: 500, truncated: true });
    const caveats = buildResultCaveats(result.stepResults!, null);
    const prompt = buildExplainerPrompt('q', makeState('x').plan, result.stepResults!, null, '', [], false, caveats);
    expect(prompt).toContain('showing the first 500 rows');
  });
});

describe('executor: metric conformance repair (DA4.4)', () => {
  const NET = "SUM(CASE WHEN orders.status <> 'cancelled' THEN orders.total ELSE 0 END)";
  const ADAPTED = 'SELECT SUM(o.total) AS net_revenue FROM public.orders o';
  const FIXED = "SELECT SUM(CASE WHEN o.status <> 'cancelled' THEN o.total ELSE 0 END) AS net_revenue FROM public.orders o";
  const withPack = (sql: string) => ({
    ...makeState(sql),
    contextPack: { datasets: [], metrics: [{ name: 'net_revenue', expression: NET }] },
  });
  const discovery = () => ({
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['net_revenue'], rows: [[10]], rowCount: 1, truncated: false }, timings }),
  });
  const build = (d: any, repair: boolean) => {
    const invoke = jest.fn().mockResolvedValue({ content: FIXED, usage_metadata: {} });
    const llm = { invoke, bindTools: jest.fn() };
    const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
    const node = createExecutorNode(llm, {}, d, { executeCode: jest.fn() } as any, 'conn', 'db', jest.fn(), tracer as any, null, llm, null, repair);
    return { node, invoke };
  };

  it('with repair on: sends the query back once with the definition and runs the repaired SQL', async () => {
    const d = discovery();
    const { node, invoke } = build(d, true);
    const result = await node(withPack(ADAPTED));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(invoke.mock.calls[0][0])).toContain('net_revenue = SUM(CASE WHEN');
    expect(d.executeQuery).toHaveBeenCalledTimes(1);
    expect(d.executeQuery.mock.calls[0][1]).toBe(FIXED);
    const step = result.stepResults![0];
    expect(step.metricRepair).toEqual({ metrics: ['net_revenue'], outcome: 'repaired' });
    // Not a failed query: no "failed and was repaired" caveat
    expect(step.repaired).toBeUndefined();
    expect(step.repairedSql).toBe(FIXED);
    expect(step.executedAt).toEqual(expect.any(String));
  });

  it('with repair off: nothing is sent back and the SQL runs as written', async () => {
    const d = discovery();
    const { node, invoke } = build(d, false);
    const result = await node(withPack(ADAPTED));
    expect(invoke).not.toHaveBeenCalled();
    expect(d.executeQuery.mock.calls[0][1]).toBe(ADAPTED);
    expect(result.stepResults![0].metricRepair).toBeUndefined();
  });
});

describe('executor: recorded SQL errors (DIAG2.2, #544)', () => {
  const PACK = { datasets: [{ name: 'Orders', source: 'public.orders', yaml: 'fields:\n  - name: total\n' }], metrics: [] };
  const run = async (discovery: any, state: Record<string, unknown> = {}, reply = 'SELECT SUM(total) AS revenue FROM orders') => {
    const log = new SqlErrorLog();
    const llm = { invoke: jest.fn().mockResolvedValue({ content: reply, usage_metadata: {} }), bindTools: jest.fn() };
    const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
    const node = createExecutorNode(
      llm, {}, discovery, { executeCode: jest.fn() } as any, 'conn', 'db', jest.fn(), tracer as any, null, llm, null, false, undefined, null, log,
    );
    const result = await node({ ...makeState('SELECT SUM(total) AS revenue FROM orders'), contextPack: PACK, ...state } as any);
    return { result, errors: log.list() };
  };
  const okRow = { data: { columns: ['revenue'], rows: [[10]], rowCount: 1, truncated: false }, timings };

  it('records the first error of a repaired step with the id of the query that ran, and adds nothing to the step result', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'column "TOTAL" does not exist', code: '42703' }, timings })
        .mockResolvedValueOnce({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValue(okRow),
    };
    const { result, errors } = await run(discovery);
    expect(errors).toEqual([
      {
        kind: 'answer', stepId: 1, subQuestionId: null, queryId: 'q1', attempt: 'first', stage: 'validate',
        engine: 'postgresql', category: 'unknown_column', engineCode: '42703', identifiers: ['total'],
      },
    ]);
    expect(result.stepResults![0]).toMatchObject({ repaired: true, queryId: 'q1' });
    // The share view returns step results: nothing of the record may be in them
    expect(JSON.stringify(result.stepResults)).not.toMatch(/unknown_column|42703|engineCode|sqlErrors|firstError/);
  });

  it('records both attempts when the repaired statement fails as well', async () => {
    const discovery = {
      validateQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { ok: false, error: 'column "total" does not exist', code: '42703' }, timings })
        .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at end of input', code: '42601' }, timings }),
      executeQuery: jest.fn(),
    };
    const { errors } = await run(discovery);
    expect(errors.map((e) => [e.attempt, e.category, e.engineCode, e.queryId])).toEqual([
      ['first', 'unknown_column', '42703', null],
      ['final', 'syntax', '42601', null],
    ]);
  });

  it('records a failure at the warehouse with the driver code', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockRejectedValue(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })),
    };
    const { errors } = await run(discovery);
    expect(errors).toEqual([expect.objectContaining({ attempt: 'final', stage: 'execute', category: 'timeout', engineCode: '57014', queryId: 'q1' })]);
  });

  it('records a failed reconcile query', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
      executeQuery: jest.fn().mockResolvedValueOnce(okRow).mockRejectedValueOnce(Object.assign(new Error('permission denied for table orders'), { code: '42501' })),
    };
    const state = makeState('SELECT SUM(total) AS revenue FROM orders') as any;
    state.querySpecs[0].reconcileSql = 'SELECT SUM(total) AS revenue FROM orders';
    const joinPlan = {
      ...state.joinPlan,
      version: 2,
      steps: [{ stepId: 1, fanOut: { classification: 'fan_out', measureDatasets: ['orders'], reasons: [] } }],
    };
    const { errors } = await run(discovery, { querySpecs: state.querySpecs, joinPlan });
    expect(errors).toEqual([
      expect.objectContaining({ kind: 'reconcile', attempt: 'final', category: 'permission', engineCode: '42501', identifiers: ['Orders'] }),
    ]);
  });
});

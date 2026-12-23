/**
 * #558 — the executor fills `{{step<N>.<column>}}` from the steps that ran,
 * never sends a placeholder to the warehouse, gives a repair call the earlier
 * results and logs no value.
 */
import { Logger } from '@nestjs/common';
import { createExecutorNode } from '../executor.node';
import { runStepCodeChecks } from '../verifier.node';

const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
const table = (columns: string[], rows: unknown[][], truncated = false) => ({
  data: { columns, rows, rowCount: rows.length, truncated },
  timings,
});

const CLASSES = ['ValueAlphaTepic', 'ValueBetaColima', 'ValueGammaPuebla'];
const IN_CLASSES = "IN ('ValueAlphaTepic', 'ValueBetaColima', 'ValueGammaPuebla')";
const STEP1 = 'SELECT class, COUNT(*) AS failures FROM failures GROUP BY class';
const dependent = (n: number) => `SELECT COUNT(*) AS n${n} FROM failures WHERE class IN ({{step1.class}})`;

const step = (id: number, dependsOn: number[]) => ({
  id,
  description: `Step ${id}`,
  strategy: 'sql',
  dependsOn,
  datasets: ['failures'],
  expectedOutput: 'x',
});
const spec = (stepId: number, fullSql: string, extra: Record<string, unknown> = {}) => ({
  stepId,
  description: `Step ${stepId}`,
  fullSql,
  expectedColumns: [],
  notes: '',
  measureDatasets: [],
  groupByColumns: [],
  ...extra,
});

function setup(sqls: string[], opts: { step1Rows?: unknown[][]; truncated?: boolean; repairs?: string[] } = {}) {
  const repairs = [...(opts.repairs ?? [])];
  const invoke = jest.fn(async (_messages: unknown) => ({ content: repairs.shift() ?? '', usage_metadata: {} }));
  const discovery = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn(async (_c: string, sql: string) =>
      sql === STEP1
        ? table(['class', 'failures'], opts.step1Rows ?? CLASSES.map((c, i) => [c, 9 - i]), opts.truncated)
        : table(['n'], [[1]]),
    ),
  };
  const tracer = { trace: jest.fn(async (_i: unknown, _m: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })) };
  const emit = jest.fn();
  const node = createExecutorNode({ invoke, bindTools: jest.fn() }, {}, discovery as any, { executeCode: jest.fn() } as any, 'conn', 'db', emit, tracer as any);
  const state = {
    plan: { complexity: 'analytical', steps: sqls.map((_s, i) => step(i + 1, i === 0 ? [] : [1])) },
    querySpecs: sqls.map((s, i) => spec(i + 1, s)),
    joinPlan: { relevantDatasets: [], joinPaths: [], notes: '' },
    stepResults: null,
    databaseType: 'postgresql',
  } as any;
  const sent = () => [...discovery.validateQuery.mock.calls, ...discovery.executeQuery.mock.calls].map((c) => c[1] as string);
  const executed = () => discovery.executeQuery.mock.calls.map((c) => c[1]);
  return { node, state, discovery, invoke, emit, sent, executed };
}

describe('executor: values of earlier steps (#558)', () => {
  let logged: unknown[][];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });
  afterEach(() => {
    // No value is ever logged
    for (const value of CLASSES) expect(JSON.stringify(logged)).not.toContain(value);
    jest.restoreAllMocks();
  });

  it('runs the dependent steps with literals and no repair call', async () => {
    const t = setup([STEP1, dependent(2), dependent(3), dependent(4)]);

    const result = await t.node(t.state);

    expect(t.executed().slice(1)).toEqual([2, 3, 4].map((n) => `SELECT COUNT(*) AS n${n} FROM failures WHERE class ${IN_CLASSES}`));
    expect(t.invoke).not.toHaveBeenCalled();
    expect(result.stepResults!.every((r: any) => !r.error && !r.repaired)).toBe(true);
    for (const r of result.stepResults!.slice(1)) {
      expect(r.stepValues).toEqual([{ stepId: 1, column: 'class', count: 3 }]);
      expect(JSON.stringify(r.stepValues)).not.toContain('Value');
    }
    expect(result.querySpecs!.map((q: any) => q.fullSql)).toEqual(t.executed());
    // The state's own specs are not changed
    expect(t.state.querySpecs[1].fullSql).toBe(dependent(2));
  });

  it('fills the reconcile query, and leaves querySpecs alone when nothing was filled', async () => {
    const t = setup([STEP1, dependent(2)]);
    t.state.querySpecs[1].reconcileSql = 'SELECT COUNT(*) AS n2 FROM failures WHERE class IN ({{step1.class}})';
    const result = await t.node(t.state);
    expect(result.querySpecs![1].reconcileSql).toContain(IN_CLASSES);

    const plain = setup([STEP1]);
    expect('querySpecs' in (await plain.node(plain.state))).toBe(false);
  });

  it('records why a reconcile query could not be filled, without sending it', async () => {
    const t = setup([STEP1, dependent(2)]);
    const reconcileSql = 'SELECT COUNT(*) AS n2 FROM failures WHERE class = {{step1.class}}';
    t.state.querySpecs[1].reconcileSql = reconcileSql;
    t.state.joinPlan.steps = [{ stepId: 2, datasets: ['failures'], bridgeDatasets: [], fanOut: { classification: 'fan_out' } }];

    const result = await t.node(t.state);

    const step2 = result.stepResults![1];
    expect(step2.error).toBeUndefined();
    expect(step2.reconcile).toEqual({ sql: reconcileSql, columns: [], row: null, error: expect.stringMatching(/returned 3 values .* exactly one/) });
    // Only the two main queries: one dry run and one execution each
    expect(t.sent()).toHaveLength(4);
    for (const s of t.sent()) expect(s).not.toContain('{{');

    const check = runStepCodeChecks({ ...t.state, ...result }).find((c) => c.stepId === 2 && c.name === 'fan_out_reconcile')!;
    expect(check.outcome).toBe('not_applicable');
    expect(check.message).toContain(`the reconcile total could not be computed, so totals were not reconciled: ${step2.reconcile!.error}`);
    for (const value of CLASSES) expect(check.message).not.toContain(value);

    // An engine error can quote data: the check says the query failed and does not repeat it
    step2.reconcile!.error = "invalid input: 'ValueAlphaTepic'";
    const engine = runStepCodeChecks({ ...t.state, ...result }).find((c) => c.stepId === 2 && c.name === 'fan_out_reconcile')!;
    expect(engine.message).toMatch(/could not be computed.*the reconcile query failed\.$/);
  });

  it.each([
    ['the earlier step returned nothing', { step1Rows: [] as unknown[][] }, /returned no value/],
    ['the earlier result was truncated', { truncated: true }, /cut at the row limit/],
  ])('fails the step without any warehouse or model call when %s', async (_name, opts, expected) => {
    const t = setup([STEP1, dependent(2)], opts);

    const result = await t.node(t.state);

    expect(result.stepResults![1].error).toMatch(expected);
    for (const value of CLASSES) expect(result.stepResults![1].error).not.toContain(value);
    expect(t.discovery.validateQuery).toHaveBeenCalledTimes(1);
    expect(t.discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(t.invoke).not.toHaveBeenCalled();
    expect(t.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tool_error', stepId: 2, error: result.stepResults![1].error }));
  });

  it('fails a step that needs one value and finds three', async () => {
    const t = setup([STEP1, 'SELECT COUNT(*) AS n FROM failures WHERE class = {{step1.class}}']);
    const result = await t.node(t.state);
    expect(result.stepResults![1].error).toMatch(/returned 3 values .* exactly one/);
    expect(t.discovery.executeQuery).toHaveBeenCalledTimes(1);
  });

  describe.each([
    [':class_1', 'SELECT COUNT(*) AS n FROM failures WHERE class = :class_1'],
    ["'<CLASS_1_FROM_STEP_1>'", "SELECT COUNT(*) AS n FROM failures WHERE class = '<CLASS_1_FROM_STEP_1>'"],
  ])('%s', (placeholder, sql) => {
    const FIXED = "SELECT COUNT(*) AS n FROM failures WHERE class = 'ValueAlphaTepic'";

    it('never reaches the warehouse; the repair gets the earlier results in the human message', async () => {
      const t = setup([STEP1, sql], { repairs: [FIXED] });

      const result = await t.node(t.state);

      for (const s of t.sent()) expect(s).not.toContain(placeholder);
      expect(t.executed()).toEqual([STEP1, FIXED]);
      expect(result.stepResults![1]).toMatchObject({ repaired: true, repairedSql: FIXED });
      const [system, human] = t.invoke.mock.calls[0][0] as Array<{ content: string }>;
      expect(human.content).toContain('## Results of Earlier Steps');
      for (const value of CLASSES) {
        expect(human.content).toContain(value);
        expect(system.content).not.toContain(value);
      }
      expect(human.content).toContain('nothing fills in');
    });

    it('stops the step on a second placeholder', async () => {
      const t = setup([STEP1, sql], { repairs: [sql, FIXED] });

      const result = await t.node(t.state);

      expect(t.invoke).toHaveBeenCalledTimes(1);
      expect(t.executed()).toEqual([STEP1]);
      for (const s of t.sent()) expect(s).not.toContain(placeholder);
      expect(result.stepResults![1].error).toContain(`nothing fills in: ${placeholder}`);
    });
  });

  it('fills a reference that the repair writes', async () => {
    const t = setup([STEP1, 'SELECT COUNT(*) AS n FROM failures WHERE class IN (:classes)'], { repairs: [dependent(2)] });

    const result = await t.node(t.state);

    expect(t.executed()[1]).toContain(IN_CLASSES);
    expect(result.stepResults![1].stepValues).toEqual([{ stepId: 1, column: 'class', count: 3 }]);
  });

  it('runs a filled value that looks like a placeholder: it is data', async () => {
    const t = setup([STEP1, dependent(2)], { step1Rows: [['<CLASS_1_FROM_STEP_1>', 3], ['{{step1.class}}', 2], [':class_1', 1]] });

    const result = await t.node(t.state);

    expect(t.executed()[1]).toContain("IN ('<CLASS_1_FROM_STEP_1>', '{{step1.class}}', ':class_1')");
    expect(t.invoke).not.toHaveBeenCalled();
    expect(result.stepResults![1].error).toBeUndefined();
  });
});

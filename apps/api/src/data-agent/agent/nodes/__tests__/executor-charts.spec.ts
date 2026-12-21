/**
 * Executor charts (DA2.12): charts are built in code from the structured query
 * result. No LLM call is made for a chart.
 */
import { createExecutorNode } from '../executor.node';
import { DataAgentStateType } from '../../state';
import { PlanStep, QuerySpec } from '../../types';

function state(steps: PlanStep[], querySpecs: QuerySpec[]): DataAgentStateType {
  return {
    userQuestion: 'q',
    databaseType: 'postgresql',
    plan: {
      complexity: 'analytical',
      intent: 'i',
      metrics: [],
      dimensions: [],
      timeWindow: null,
      filters: [],
      grain: 'row',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps,
    },
    joinPlan: { relevantDatasets: [], joinPaths: [], notes: '' },
    querySpecs,
  } as unknown as DataAgentStateType;
}

const step = (over: Partial<PlanStep>): PlanStep => ({
  id: 1,
  description: 'Revenue by month',
  strategy: 'sql',
  dependsOn: [],
  datasets: ['orders'],
  expectedOutput: 'table',
  ...over,
});

const spec = (over: Partial<QuerySpec>): QuerySpec => ({
  stepId: 1,
  description: 'd',
  fullSql: 'SELECT 1',
  measureDatasets: [],
  groupByColumns: [],
  expectedColumns: ['month', 'revenue'],
  notes: '',
  ...over,
});

// 150 rows: more than the 100 rows kept in the text table
const monthRows = Array.from({ length: 150 }, (_, i) => [
  new Date(Date.UTC(2010, i, 1)).toISOString(),
  String(1000 + i),
]);

describe('executor charts built in code', () => {
  let discovery: any;
  let sandbox: any;
  let llm: any;
  let structuredLlm: any;
  let tracer: any;
  let emit: jest.Mock;

  function makeNode() {
    return createExecutorNode(llm, structuredLlm, discovery, sandbox, 'conn', 'db', emit, tracer, null);
  }

  beforeEach(() => {
    discovery = {
      validateQuery: jest.fn().mockResolvedValue({
        data: { ok: true },
        timings: { connectMs: 0, elapsedMs: 1, reused: true, pooled: true },
      }),
      executeQuery: jest.fn().mockResolvedValue({
        data: { rowCount: monthRows.length, columns: ['month', 'revenue'], rows: monthRows },
      }),
    };
    sandbox = { executeCode: jest.fn().mockResolvedValue({ stdout: 'ok', stderr: '', returnCode: 0, files: [] }) };
    llm = { bindTools: jest.fn().mockReturnThis(), invoke: jest.fn().mockResolvedValue({ content: 'print(1)' }) };
    structuredLlm = { withStructuredOutput: jest.fn() };
    tracer = {
      trace: jest.fn().mockImplementation(async (_m: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
    };
    emit = jest.fn();
  });

  function purposes(): string[] {
    return tracer.trace.mock.calls.map((c: any[]) => c[0].purpose);
  }

  it('builds the chart from the full structured result with no LLM call', async () => {
    const node = makeNode();
    const result = await node(
      state(
        [step({ chartType: 'line' })],
        [spec({ chart: { type: 'line', x: 'month', y: ['revenue'], title: 'Monthly revenue', yAxisLabel: 'Revenue ($)' } })],
      ),
    );

    const r = result.stepResults![0];
    expect(r.error).toBeUndefined();
    expect(r.chartSpec).toMatchObject({ type: 'line', title: 'Monthly revenue', xAxisLabel: 'month', yAxisLabel: 'Revenue ($)' });
    expect(r.chartSpec!.categories).toHaveLength(150);
    expect(r.chartSpec!.categories![0]).toBe('2010-01-01');
    expect(r.chartSpec!.series![0].data).toEqual(monthRows.map((row) => Number(row[1])));
    expect(r.chartCaveats).toBeUndefined();

    expect(structuredLlm.withStructuredOutput).not.toHaveBeenCalled();
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(purposes().some((p) => p.startsWith('chart_gen_'))).toBe(false);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tool_end', name: 'create_chart' }));
  });

  it('uses the Planner chartType as the chart type', async () => {
    discovery.executeQuery.mockResolvedValue({
      data: { rowCount: 2, columns: ['region', 'revenue'], rows: [['N', 1], ['S', 2]] },
    });
    const node = makeNode();
    const result = await node(
      state(
        [step({ chartType: 'pie' })],
        [spec({ expectedColumns: ['region', 'revenue'], chart: { type: 'bar', x: 'region', y: ['revenue'], title: 'Share' } })],
      ),
    );
    expect(result.stepResults![0].chartSpec).toEqual({
      type: 'pie',
      title: 'Share',
      slices: [
        { label: 'S', value: 2 },
        { label: 'N', value: 1 },
      ],
      alternatives: ['bar', 'pie'],
    });
  });

  it('falls back to columns chosen in code when the intent names a column outside expectedColumns', async () => {
    const node = makeNode();
    const result = await node(
      state(
        [step({ chartType: 'bar' })],
        [spec({ chart: { type: 'bar', x: 'month', y: ['profit'], title: 'Profit' } })],
      ),
    );
    const r = result.stepResults![0];
    // month is time-like → line chart
    expect(r.chartSpec).toMatchObject({ type: 'line', title: 'Profit' });
    expect(r.chartCaveats![0]).toMatch(/^Chart columns chosen automatically \(chart column "profit"/);
    expect(r.error).toBeUndefined();
  });

  it('falls back when the intent is absent', async () => {
    const node = makeNode();
    const result = await node(state([step({ chartType: 'line' })], [spec({ chart: null })]));
    const r = result.stepResults![0];
    expect(r.chartSpec).toMatchObject({ type: 'line', title: 'Revenue by month' });
    expect(r.chartCaveats).toBeUndefined();
  });

  it('turns an unbuildable chart into a caveat, not a failed step', async () => {
    discovery.executeQuery.mockResolvedValue({
      data: { rowCount: 1, columns: ['a', 'b'], rows: [['x', 'y']] },
    });
    const node = makeNode();
    const result = await node(
      state(
        [step({ chartType: 'bar' })],
        [spec({ expectedColumns: ['a', 'b'], chart: { type: 'bar', x: 'a', y: ['b'], title: 't' } })],
      ),
    );
    const r = result.stepResults![0];
    expect(r.chartSpec).toBeUndefined();
    expect(r.error).toBeUndefined();
    expect(r.sqlResult).toBeDefined();
    expect(r.chartCaveats).toEqual(['Chart not shown: Column "b" is not numeric (value "y"), so it cannot be plotted as a measure']);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tool_error', name: 'create_chart' }));
  });

  it('charts a python step with chartType from its dependency result', async () => {
    const node = makeNode();
    const result = await node(
      state(
        [step({ id: 1 }), step({ id: 2, strategy: 'python', dependsOn: [1], chartType: 'bar', description: 'Chart it' })],
        [spec({ stepId: 1 })],
      ),
    );
    const r2 = result.stepResults![1];
    expect(r2.chartSpec).toMatchObject({ type: 'line' }); // time column chosen in code
    expect(r2.chartSpec!.series![0].data).toHaveLength(150);
    expect(sandbox.executeCode).not.toHaveBeenCalled();
    expect(llm.invoke).not.toHaveBeenCalled();
  });

  it('leaves Python charts for sql_then_python steps without chartType unchanged', async () => {
    const node = makeNode();
    const result = await node(state([step({ strategy: 'sql_then_python' })], [spec({})]));
    expect(purposes()).toContain('python_gen_step_1');
    expect(sandbox.executeCode).toHaveBeenCalled();
    expect(result.stepResults![0].chartSpec).toBeUndefined();
  });
});

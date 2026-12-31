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
      valueFormat: { kind: 'number', decimals: 0, source: 'default' },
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
    expect(r.chartCaveats).toEqual([
      'The columns of the chart were chosen automatically, so check that it shows what you asked for.',
    ]);
    // The technical reason is kept with the tracked call, which the diagnostics read
    expect(result.toolCalls!.find((t) => t.name === 'create_chart')!.args).toEqual({
      chartType: 'bar',
      columnsChosenBecause: 'chart column "profit" is not in the query\'s expected columns',
    });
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
    expect(r.chartCaveats).toEqual(['No chart is shown: the result has no columns that suit one.']);
    const error = 'Column "b" is not numeric (value "y"), so it cannot be plotted as a measure';
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'tool_error', name: 'create_chart', error }));
    expect(result.toolCalls).toContainEqual({
      phase: 'executor',
      stepId: 1,
      name: 'create_chart',
      args: { chartType: 'bar', reason: error },
      result: 'no chart',
    });
  });

  describe('a count per numeric id (#953)', () => {
    const perSalesperson = (chart: Partial<QuerySpec>['chart'], chartType: PlanStep['chartType'] = 'bar') => {
      discovery.executeQuery.mockResolvedValue({
        data: { rowCount: 2, columns: ['salesperson_id', 'times_met_quota'], rows: [[280, '5'], [283, '3']] },
      });
      return makeNode()(
        state(
          [step({ chartType })],
          [spec({ expectedColumns: ['salesperson_id', 'times_met_quota'], groupByColumns: ['salesperson_id'], chart })],
        ),
      );
    };
    const good = { type: 'bar' as const, x: 'salesperson_id', y: ['times_met_quota'], title: 'Quota met' };
    const bars = {
      type: 'bar',
      title: 'Quota met',
      categories: ['280', '283'],
      series: [{ label: 'times_met_quota', data: [5, 3] }],
    };

    it.each(['NULL', 'null', ''])('draws the chart asked for when only series is %p, with no caveat', async (series) => {
      const r = (await perSalesperson({ ...good, series })).stepResults![0];
      expect(r.chartSpec).toMatchObject(bars);
      expect(r.chartCaveats).toBeUndefined();
    });

    it.each([
      ['x', { ...good, x: 'NULL' }],
      ['y', { ...good, y: ['NULL'] }],
      ['a real but unknown series', { ...good, series: 'country' }],
    ])('chooses the id as the category when %s cannot be used, and says so', async (_what, chart) => {
      const r = (await perSalesperson(chart)).stepResults![0];
      expect(r.chartSpec).toMatchObject(bars);
      expect(r.chartCaveats).toEqual([
        'The columns of the chart were chosen automatically, so check that it shows what you asked for.',
      ]);
    });

    it('chooses the id as the category when there is no intent', async () => {
      const r = (await perSalesperson(null)).stepResults![0];
      expect(r.chartSpec).toMatchObject({ ...bars, title: 'Revenue by month' });
    });
  });

  it('says in plain words that a chart is missing when the query returned no rows', async () => {
    discovery.executeQuery.mockResolvedValue({ data: { rowCount: 0, columns: ['month', 'revenue'], rows: [] } });
    const result = await makeNode()(
      state([step({ chartType: 'bar' })], [spec({ chart: { type: 'bar', x: 'NULL', y: ['revenue'], title: 't' } })]),
    );
    expect(result.stepResults![0].chartCaveats).toEqual(['No chart is shown: the query returned no rows.']);
  });

  it('says that a chart is missing when the step has no result to draw', async () => {
    const result = await makeNode()(state([step({ strategy: 'python', chartType: 'bar' })], []));
    const r = result.stepResults![0];
    expect(r.error).toBeUndefined();
    expect(r.chartCaveats).toEqual(['No chart is shown: there is no result to draw one from.']);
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

  it('states the number format of the step it draws, also an earlier one (NF.3)', async () => {
    discovery.executeQuery.mockResolvedValue({
      data: { rowCount: 2, columns: ['region', 'revenue'], rows: [['N', '12480350.75'], ['S', '15906120.40']] },
    });
    const result = await makeNode()(
      state(
        [step({ id: 1 }), step({ id: 2, strategy: 'python', dependsOn: [1], chartType: 'bar', description: 'Chart it' })],
        [
          spec({
            fullSql: 'SELECT region, ROUND(SUM(amount), 2) AS revenue FROM orders GROUP BY region',
            expectedColumns: ['region', 'revenue'],
          }),
        ],
      ),
    );
    const [first, second] = result.stepResults!;
    const format = first.columns![1].format;
    expect(format).toMatchObject({ kind: 'number', decimals: 2, source: 'sql' });
    expect(second.columns).toBeUndefined();
    expect(second.chartSpec!.valueFormat).toEqual(format);
    expect(second.chartSpec!.series![0].data).toEqual([12480350.75, 15906120.4]);
  });

  it('leaves Python charts for sql_then_python steps without chartType unchanged', async () => {
    const node = makeNode();
    const result = await node(state([step({ strategy: 'sql_then_python' })], [spec({})]));
    expect(purposes()).toContain('python_gen_step_1');
    expect(sandbox.executeCode).toHaveBeenCalled();
    expect(result.stepResults![0].chartSpec).toBeUndefined();
  });
});

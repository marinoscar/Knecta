/**
 * DA4.21 (#355) — the Executor stores each step's result columns with their
 * business label and type, and the first 100 rows as JSON-safe cells, for the
 * answer card's result table.
 */

import { createExecutorNode } from '../executor.node';
import { DataAgentStateType } from '../../state';
import { buildColumnLabelIndex, describeResultColumns, inferColumnType, storedRows } from '../../utils/result-columns';

const ORDERS_YAML = [
  'name: orders',
  'source: public.orders',
  'fields:',
  '  - name: region',
  '    label: Sales region',
  '    expression: { dialects: [{ dialect: ANSI_SQL, expression: region }] }',
  '  - name: amount',
  '    label: Order amount',
  '    expression: { dialects: [{ dialect: ANSI_SQL, expression: amount }] }',
  '  - name: status',
  '    label: status',
].join('\n');

function state(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'Revenue by region',
    databaseType: 'postgresql',
    plan: {
      complexity: 'simple',
      intent: 'Revenue by region',
      metrics: [], dimensions: [], timeWindow: null, filters: [], grain: 'region',
      ambiguities: [], acceptanceChecks: [], shouldClarify: false, clarificationQuestions: [], confidenceLevel: 'high',
      steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
    },
    joinPlan: null,
    contextPack: { datasets: [{ name: 'orders', source: 'public.orders', yaml: ORDERS_YAML }] },
    querySpecs: [{ stepId: 1, description: 'Revenue by region', fullSql: 'SELECT region, amount FROM t', expectedColumns: [], notes: '' }],
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    ...overrides,
  } as unknown as DataAgentStateType;
}

const tracer = { trace: jest.fn() } as any;

describe('createExecutorNode — result columns (DA4.21)', () => {
  it('stores columns with business labels and types, and at most 100 rows', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => [`region-${i}`, String(i * 10.5), new Date(Date.UTC(2026, 11, 1 + (i % 20)))]);
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockResolvedValueOnce({
        data: { rowCount: 150, columns: ['region', 'avg_amount', 'due_date'], rows, truncated: false },
        timings: {},
      }),
    };
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', () => undefined, tracer);

    const out = await node(state());
    const step = out.stepResults![0];

    expect(step.columns).toEqual([
      { name: 'region', label: 'Sales region', type: 'string' },
      { name: 'avg_amount', label: 'avg_amount', type: 'number', format: { kind: 'number', decimals: 1, source: 'default' } },
      { name: 'due_date', label: 'due_date', type: 'date' },
    ]);
    expect(step.sqlResult!.rows).toHaveLength(100);
    expect(step.sqlResult!.rows![0]).toEqual(['region-0', '0', '2026-12-01T00:00:00.000Z']);
    // The text form for prompts is unchanged
    expect(step.sqlResult!.data.split('\n')[0]).toBe('region | avg_amount | due_date');
  });

  it('falls back to the join plan datasets when there is no context pack', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockResolvedValueOnce({ data: { rowCount: 1, columns: ['amount'], rows: [[5]], truncated: false }, timings: {} }),
    };
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', () => undefined, tracer);

    const out = await node(
      state({
        contextPack: undefined,
        joinPlan: { relevantDatasets: [{ name: 'orders', description: '', source: 'public.orders', yaml: ORDERS_YAML }], joinPaths: [], notes: '' },
      } as any),
    );

    expect(out.stepResults![0].columns).toEqual([{ name: 'amount', label: 'Order amount', type: 'number', format: { kind: 'number', decimals: 0, source: 'default' } }]);
  });

  it('sets no columns when the query fails', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockRejectedValueOnce(new Error('relation does not exist')),
    };
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', () => undefined, tracer);

    const out = await node(state());

    expect(out.stepResults![0].columns).toBeUndefined();
  });
});

describe('result-columns helpers', () => {
  it('indexes field labels by lower-case name, ignoring labels equal to the name and bad YAML', () => {
    const index = buildColumnLabelIndex([{ yaml: ORDERS_YAML }, { yaml: '::: not yaml' }, { yaml: null }]);
    expect(index.get('region')).toBe('Sales region');
    expect(index.get('amount')).toBe('Order amount');
    expect(index.has('status')).toBe(false);
  });

  it('matches a qualified column by its bare field name', () => {
    const cols = describeResultColumns(['orders.region', 'REGION'], [['a', 'b']], new Map([['region', 'Sales region']]));
    expect(cols.map((c) => c.label)).toEqual(['Sales region', 'Sales region']);
  });

  it('infers number, date, boolean and string; leading-zero codes stay text; all null is string', () => {
    expect(inferColumnType([1, '2.5', '1,200', null, 3n])).toBe('number');
    expect(inferColumnType(['2026-12-01', '2026-12-02T10:00:00Z', null])).toBe('date');
    expect(inferColumnType([true, false, null])).toBe('boolean');
    expect(inferColumnType(['02134', '10001'])).toBe('string');
    expect(inferColumnType(['Permian', 3])).toBe('string');
    expect(inferColumnType([null, undefined])).toBe('string');
  });

  it('stores rows as JSON-safe cells up to the limit', () => {
    const rows = storedRows([[1n, new Date(Date.UTC(2026, 0, 1)), Buffer.from('ab'), { a: 1 }, undefined]], 10);
    expect(rows).toEqual([['1', '2026-01-01T00:00:00.000Z', '<2 bytes>', '{"a":1}', null]]);
    expect(storedRows(Array.from({ length: 5 }, () => [1]), 3)).toHaveLength(3);
  });
});

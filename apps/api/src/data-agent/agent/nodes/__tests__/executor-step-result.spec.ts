/**
 * DA2.10 — the Executor emits an early `step_result` after a SQL step.
 */

import { createExecutorNode } from '../executor.node';
import { DataAgentStateType } from '../../state';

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
    querySpecs: [{ stepId: 1, description: 'Revenue by region', fullSql: 'SELECT region, revenue FROM t', expectedColumns: [], notes: '' }],
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    ...overrides,
  } as DataAgentStateType;
}

const tracer = { trace: jest.fn() } as any;

describe('createExecutorNode — early step_result', () => {
  it('emits step_result with columns, the first 50 rows and the row count after the SQL query', async () => {
    const rows = Array.from({ length: 80 }, (_, i) => [`region-${i}`, i * 10]);
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { rowCount: 80, columns: ['region', 'revenue'], rows, truncated: true }, timings: {} }),
    };
    const events: any[] = [];
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', (e) => events.push(e), tracer);

    await node(state());

    const stepResults = events.filter((e) => e.type === 'step_result');
    expect(stepResults).toHaveLength(1);
    expect(stepResults[0]).toMatchObject({ stepId: 1, columns: ['region', 'revenue'], rowCount: 80, truncated: true });
    expect(stepResults[0].rows).toHaveLength(50);
    expect(stepResults[0].rows[0]).toEqual(['region-0', 0]);

    // Sent right after the query returns, before the step completes
    const types = events.map((e) => e.type);
    expect(types.indexOf('step_result')).toBeLessThan(types.indexOf('step_complete'));
    expect(types.indexOf('step_result')).toBeLessThan(types.indexOf('phase_complete'));
  });

  it('sends and stores the number format of each column, over all rows, and leaves the rows unchanged (NF.1)', async () => {
    const rows = [[2023, '10.5'], [2024, '1234.25']];
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockResolvedValueOnce({ data: { rowCount: 2, columns: ['order_year', 'total'], rows, truncated: false }, timings: {} }),
    };
    const events: any[] = [];
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', (e) => events.push(e), tracer);
    const sql = 'SELECT EXTRACT(YEAR FROM d) AS order_year, SUM(net) AS total FROM t GROUP BY 1';

    const out = await node(state({ querySpecs: [{ stepId: 1, description: 'x', fullSql: sql, expectedColumns: [], notes: '' } as never] }));

    const formats = [{ kind: 'year', source: 'sql' }, { kind: 'number', decimals: 2, source: 'default' }];
    expect(events.find((e) => e.type === 'step_result').formats).toEqual(formats);
    expect(events.find((e) => e.type === 'step_result').rows).toEqual(rows);
    expect(out.stepResults![0].columns!.map((c) => c.format)).toEqual(formats);
    expect(out.stepResults![0].sqlResult!.data).toBe('order_year | total\n--- | ---\n2023 | 10.5\n2024 | 1234.25');
  });

  it('leaves formats out when no column is a number', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockResolvedValueOnce({ data: { rowCount: 1, columns: ['region'], rows: [['North']], truncated: false }, timings: {} }),
    };
    const events: any[] = [];
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', (e) => events.push(e), tracer);

    const out = await node(state());

    expect(events.find((e) => e.type === 'step_result')).not.toHaveProperty('formats');
    expect(out.stepResults![0].columns![0]).not.toHaveProperty('format');
  });

  it('does not emit step_result when the SQL query fails', async () => {
    const discovery = {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockRejectedValueOnce(new Error('relation does not exist')),
    };
    const events: any[] = [];
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', (e) => events.push(e), tracer);

    await node(state());

    expect(events.some((e) => e.type === 'step_result')).toBe(false);
  });
});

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
    querySpecs: [{ stepId: 1, description: 'Revenue by region', pilotSql: 'SELECT 1 LIMIT 10', fullSql: 'SELECT region, revenue FROM t', expectedColumns: [], notes: '' }],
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
      executeQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { rowCount: 1, columns: ['x'], rows: [[1]] } })
        .mockResolvedValueOnce({ data: { rowCount: 80, columns: ['region', 'revenue'], rows } }),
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

  it('does not emit step_result when the SQL query fails', async () => {
    const discovery = {
      executeQuery: jest
        .fn()
        .mockResolvedValueOnce({ data: { rowCount: 1, columns: ['x'], rows: [[1]] } })
        .mockRejectedValueOnce(new Error('relation does not exist')),
    };
    const events: any[] = [];
    const node = createExecutorNode({}, {}, discovery as any, {} as any, 'conn-1', 'db', (e) => events.push(e), tracer);

    await node(state());

    expect(events.some((e) => e.type === 'step_result')).toBe(false);
  });
});

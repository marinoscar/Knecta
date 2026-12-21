/**
 * The turn summary of a Deep research message, built from the report so a
 * follow-up keeps its context (DA4.15, #348).
 */
import type { Evidence } from '../evidence/types';
import { buildResearchTurnSummary } from './turn-summary';
import type { Finding } from './types';

function evidence(over: Partial<Evidence> = {}): Evidence {
  return {
    concepts: [],
    path: [],
    mappings: [],
    metrics: [],
    datasets: [],
    columns: [],
    joins: [],
    filters: [],
    timeWindow: null,
    grain: null,
    queries: [],
    checks: [],
    caveats: [],
    source: 'parsed_sql',
    ...over,
  };
}

function finding(over: Partial<Finding>): Finding {
  return {
    id: 'f1',
    subQuestionId: 'sq1',
    statement: 's',
    status: 'confirmed',
    primary: false,
    columns: [],
    rowCount: null,
    truncated: false,
    evidence: evidence(),
    ...over,
  };
}

const query = (id: string, sql: string) => ({
  queryId: id,
  sql,
  engine: 'warehouse' as const,
  rowCount: 3,
  truncated: false,
  executedAt: '2026-01-01T00:00:00Z',
});

describe('buildResearchTurnSummary', () => {
  it('puts the primary finding first and merges names from every finding with data', () => {
    const summary = buildResearchTurnSummary('Why did revenue fall?', {
      assumptions: ['Calendar months', 'Calendar months'],
      findings: [
        finding({
          id: 'f1',
          evidence: evidence({
            datasets: ['orders'],
            metrics: [{ name: 'revenue', expression: 'SUM(amount)', fingerprint: 'x', usage: 'verbatim' }],
            queries: [query('q1', 'SELECT 1')],
          }),
        }),
        finding({
          id: 'f2',
          primary: true,
          columns: ['month', 'revenue'],
          rowCount: 12,
          evidence: evidence({
            datasets: ['orders', 'customers'],
            joins: [{ relationship: 'orders_customer', from: 'orders', to: 'customers', on: 'id' }],
            filters: [{ column: 'region', operator: '=', value: 'EU' }],
            grain: 'month',
            timeWindow: '2025',
            queries: [query('q2', 'SELECT 2')],
          }),
        }),
        finding({ id: 'f3', status: 'not_answerable', evidence: evidence({ datasets: ['ignored'], queries: [query('q3', 'SELECT 3')] }) }),
      ],
    });

    expect(summary).not.toBeNull();
    expect(summary!.question).toBe('Why did revenue fall?');
    expect(summary!.datasets).toEqual(['orders', 'customers']);
    expect(summary!.relationshipsUsed).toEqual(['orders_customer']);
    expect(summary!.metrics).toEqual(['revenue']);
    expect(summary!.filters).toEqual(['region = EU']);
    expect(summary!.sql).toEqual(['SELECT 2', 'SELECT 1']);
    expect(summary!.grain).toBe('month');
    expect(summary!.timeWindow).toBe('2025');
    expect(summary!.resultShape).toEqual({ columns: ['month', 'revenue'], rowCount: 12 });
    expect(summary!.assumptions).toEqual(['Calendar months']);
  });

  it('is null when no finding ran a statement', () => {
    expect(
      buildResearchTurnSummary('q', {
        assumptions: [],
        findings: [finding({ status: 'not_answerable' }), finding({ id: 'f2' })],
      }),
    ).toBeNull();
  });
});

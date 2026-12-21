import { gradeTrial, isWarehouseUnreachable, mismatchKindOf, TrialGradeInput } from '../trial-grade';

const base = (over: Partial<TrialGradeInput> = {}): TrialGradeInput => ({
  question: { id: 'q', referenceSql: 'SELECT 1' },
  armMode: 'ontology',
  outcome: 'answer',
  finalSql: 'SELECT 1 AS n',
  queryCalls: 1,
  reference: { columns: ['n'], rows: [[1]] },
  actual: { columns: ['n'], rows: [[1]] },
  joinViolations: [],
  ...over,
});

const names = (g: ReturnType<typeof gradeTrial>) => g.checks.map((c) => `${c.name}:${c.pass ? 'pass' : 'fail'}`);

describe('gradeTrial (BM.8 named checks)', () => {
  it('passes an answer whose rows match and whose joins are declared', () => {
    const g = gradeTrial(base());
    expect(g.verdict).toBe('pass');
    expect(names(g)).toEqual(['outcome:pass', 'rows:pass', 'declared_joins:pass']);
    expect(g.resultSummary).toEqual({ expectedRowCount: 1, actualRowCount: 1, mismatchKind: null });
  });

  it('does not apply declared_joins to a schema_only arm', () => {
    expect(names(gradeTrial(base({ armMode: 'schema_only', joinViolations: null })))).toEqual(['outcome:pass', 'rows:pass']);
  });

  it('fails a row count mismatch as wrong_result with the kind and counts only', () => {
    const g = gradeTrial(base({ actual: { columns: ['n'], rows: [[1], [2]] } }));
    expect(g).toMatchObject({ verdict: 'fail', failureReason: 'wrong_result' });
    expect(g.resultSummary).toEqual({ expectedRowCount: 1, actualRowCount: 2, mismatchKind: 'row_count' });
  });

  it('never quotes a row in a detail', () => {
    const g = gradeTrial(
      base({
        reference: { columns: ['k', 'v'], rows: [['secret-a', 1], ['secret-b', 2]] },
        actual: { columns: ['k', 'v'], rows: [['secret-a', 1], ['secret-c', 2]] },
      }),
    );
    expect(g.verdict).toBe('fail');
    expect(JSON.stringify(g)).not.toMatch(/secret/);
  });

  it('fails an answer without SQL (rows) and an undeclared join (declared_joins)', () => {
    expect(gradeTrial(base({ finalSql: null })).resultSummary.mismatchKind).toBe('no_sql');
    const g = gradeTrial(base({ joinViolations: ['Step 1: relationships "x" are not in the step join tree.'] }));
    expect(g).toMatchObject({ verdict: 'fail', failureReason: 'wrong_result' });
    expect(names(g)).toContain('declared_joins:fail');
  });

  it('is an error (grader_error) when SQL ran but its join declarations were not recorded', () => {
    expect(gradeTrial(base({ joinViolations: null }))).toMatchObject({ verdict: 'error', failureReason: 'grader_error' });
  });

  it('fails a wrong outcome', () => {
    const g = gradeTrial(base({ outcome: 'clarification', finalSql: null }));
    expect(g).toMatchObject({ verdict: 'fail', failureReason: 'wrong_outcome' });
    expect(names(g)).toEqual(['outcome:fail']);
  });

  it('applies no_sql to information and cannot_answer', () => {
    for (const expect_ of ['information', 'cannot_answer'] as const) {
      const q = { id: 'q', expect: expect_ };
      expect(gradeTrial(base({ question: q, outcome: expect_, finalSql: null, queryCalls: 0 })).verdict).toBe('pass');
      const g = gradeTrial(base({ question: q, outcome: expect_, finalSql: null, queryCalls: 2 }));
      expect(g).toMatchObject({ verdict: 'fail', failureReason: 'wrong_outcome' });
      expect(names(g)).toEqual(['outcome:pass', 'no_sql:fail']);
    }
  });

  it('does not apply no_sql to clarification', () => {
    const q = { id: 'q', expect: 'clarification' as const };
    expect(names(gradeTrial(base({ question: q, outcome: 'clarification', finalSql: null })))).toEqual(['outcome:pass']);
  });

  it('separates an agent error (fail) from infrastructure (error)', () => {
    expect(gradeTrial(base({ outcome: 'error', errorMessage: 'boom' }))).toMatchObject({ verdict: 'fail', failureReason: 'agent_error' });
    expect(gradeTrial(base({ infraError: { reason: 'timeout', message: 'late' } }))).toMatchObject({
      verdict: 'error',
      failureReason: 'timeout',
      checks: [],
    });
  });

  it('turns warehouse outages into warehouse_unreachable and a broken reference into grader_error', () => {
    expect(gradeTrial(base({ actual: null, actualError: 'connect ECONNREFUSED 10.0.0.1:5432' }))).toMatchObject({
      verdict: 'error',
      failureReason: 'warehouse_unreachable',
    });
    expect(gradeTrial(base({ reference: null, referenceError: 'relation "x" does not exist' }))).toMatchObject({
      verdict: 'error',
      failureReason: 'grader_error',
    });
    const sqlFailed = gradeTrial(base({ actual: null, actualError: 'column "y" does not exist' }));
    expect(sqlFailed).toMatchObject({ verdict: 'fail', failureReason: 'wrong_result' });
    expect(sqlFailed.resultSummary.mismatchKind).toBe('sql_failed');
  });
});

describe('helpers', () => {
  it('mismatchKindOf maps compare reasons', () => {
    expect(mismatchKindOf('row count differs: expected 1, got 2')).toBe('row_count');
    expect(mismatchKindOf('too few columns: expected 2, got 1')).toBe('column_count');
    expect(mismatchKindOf('row 1 differs (order matters)')).toBe('row_order');
    expect(mismatchKindOf('expected row not found: ["a"]')).toBe('row_values');
    expect(mismatchKindOf(null)).toBeNull();
  });

  it('isWarehouseUnreachable recognises connection failures only', () => {
    expect(isWarehouseUnreachable('Connection terminated unexpectedly')).toBe(true);
    expect(isWarehouseUnreachable('syntax error at or near "FROM"')).toBe(false);
  });
});

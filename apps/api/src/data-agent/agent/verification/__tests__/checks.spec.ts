import {
  checkFanOutReconcile,
  checkGrain,
  checkNullKeys,
  checkRowCount,
  checkTruncated,
  runCodeChecks,
} from '../checks';

describe('code checks', () => {
  describe('row_count', () => {
    it('zero rows is a finding, not a failure', () => {
      const r = checkRowCount([]);
      expect(r.outcome).toBe('finding');
      expect(r.passed).toBe(true);
    });
    it('rows present is ok', () => {
      expect(checkRowCount([[1]]).outcome).toBe('ok');
    });
  });

  describe('grain', () => {
    const columns = ['store', 'month', 'revenue'];
    it('unique group-by combinations pass', () => {
      const r = checkGrain(columns, [['A', 1, 10], ['A', 2, 11], ['B', 1, 5]], ['store', 'month']);
      expect(r.outcome).toBe('ok');
    });
    it('duplicate combinations fail with a precise diagnosis', () => {
      const r = checkGrain(columns, [['A', 1, 10], ['A', 1, 11], ['B', 1, 5]], ['STORE', 'month']);
      expect(r.outcome).toBe('failed');
      expect(r.passed).toBe(false);
      expect(r.message).toContain('1 combination');
      expect(r.message).toContain('STORE=A');
    });
    it('a declared column missing from the result is a finding', () => {
      expect(checkGrain(columns, [['A', 1, 1]], ['region']).outcome).toBe('finding');
    });
    it('no declared group-by is not applicable', () => {
      expect(checkGrain(columns, [['A', 1, 1]], []).outcome).toBe('not_applicable');
    });
  });

  describe('null_keys', () => {
    it('reports group-by columns above the null threshold', () => {
      const rows = [[null, 1], [null, 2], ['a', 3], ['b', 4]];
      const r = checkNullKeys(['k', 'v'], rows, ['k']);
      expect(r.outcome).toBe('finding');
      expect(r.message).toContain('50% null');
    });
    it('is ok below the threshold', () => {
      const rows = [[null, 1], ['a', 2], ['b', 3], ['c', 4], ['d', 5], ['e', 6]];
      expect(checkNullKeys(['k', 'v'], rows, ['k']).outcome).toBe('ok');
    });
  });

  describe('fan_out_reconcile', () => {
    it('is not applicable for safe joins', () => {
      expect(checkFanOutReconcile('safe', { expected: 1, actual: 2 }, false).outcome).toBe('not_applicable');
    });
    it('fails when the joined total is multiplied', () => {
      const r = checkFanOutReconcile('fan_out', { expected: 100, actual: 250, column: 'shipping_total' }, false);
      expect(r.outcome).toBe('failed');
      expect(r.message).toContain('2.50x');
      expect(r.message).toContain('CTE');
    });
    it('passes within tolerance', () => {
      expect(checkFanOutReconcile('multi_fact', { expected: 100, actual: 100.2 }, false).outcome).toBe('ok');
    });
    it('is not applicable without a reconcile total or when truncated', () => {
      expect(checkFanOutReconcile('fan_out', undefined, false).outcome).toBe('not_applicable');
      expect(checkFanOutReconcile('fan_out', { expected: 1, actual: 3 }, true).outcome).toBe('not_applicable');
    });
  });

  describe('truncated', () => {
    it('a result at the row cap is a finding', () => {
      expect(checkTruncated(true, 500).outcome).toBe('finding');
      expect(checkTruncated(false, 5).outcome).toBe('ok');
    });
  });

  it('runCodeChecks returns the five checks in order', () => {
    const results = runCodeChecks({
      columns: ['k', 'v'],
      rows: [['a', 1]],
      groupByColumns: ['k'],
      truncated: false,
      classification: 'safe',
    });
    expect(results.map((r) => r.name)).toEqual(['row_count', 'grain', 'null_keys', 'fan_out_reconcile', 'truncated']);
    expect(results.every((r) => r.passed)).toBe(true);
  });
});

describe('reconcileTotals', () => {
  const { reconcileTotals } = jest.requireActual('../checks');
  it('compares matching columns and returns the one that differs most', () => {
    const r = reconcileTotals(
      ['store', 'shipping_total', 'revenue_total'],
      [['A', 30, 100], ['B', '20', 50]],
      ['SHIPPING_TOTAL', 'revenue_total'],
      [25, 150],
    );
    expect(r).toEqual({ expected: 25, actual: 50, column: 'shipping_total' });
  });
  it('returns undefined without a row or a matching numeric column', () => {
    expect(reconcileTotals(['a'], [[1]], ['a'], null)).toBeUndefined();
    expect(reconcileTotals(['a'], [['x']], ['a'], [1])).toBeUndefined();
    expect(reconcileTotals(['a'], [[1]], ['b'], [1])).toBeUndefined();
  });
});

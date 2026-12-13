import { compareResultSets, normalizeValue } from '../lib/compare';
import { ResultSet } from '../lib/types';

const rs = (columns: string[], rows: unknown[][]): ResultSet => ({ columns, rows });

describe('compareResultSets', () => {
  describe('row order', () => {
    const expected = rs(['k', 'v'], [['a', 1], ['b', 2], ['c', 3]]);

    it('ignores row order by default', () => {
      const actual = rs(['k', 'v'], [['c', 3], ['a', 1], ['b', 2]]);
      expect(compareResultSets(expected, actual).equal).toBe(true);
    });

    it('requires the same order when orderMatters is set', () => {
      const actual = rs(['k', 'v'], [['c', 3], ['a', 1], ['b', 2]]);
      const result = compareResultSets(expected, actual, { orderMatters: true });
      expect(result.equal).toBe(false);
      expect(result.reason).toMatch(/order/i);
    });

    it('accepts identical order when orderMatters is set', () => {
      expect(compareResultSets(expected, rs(['x', 'y'], [['a', 1], ['b', 2], ['c', 3]]), { orderMatters: true }).equal).toBe(true);
    });

    it('treats duplicate rows as a multiset', () => {
      const exp = rs(['v'], [[1], [1], [2]]);
      expect(compareResultSets(exp, rs(['v'], [[1], [2], [2]])).equal).toBe(false);
      expect(compareResultSets(exp, rs(['v'], [[2], [1], [1]])).equal).toBe(true);
    });
  });

  describe('column order and names', () => {
    it('ignores column names', () => {
      const result = compareResultSets(rs(['store', 'n'], [['A', 5]]), rs(['store_name', 'order_count'], [['A', 5]]));
      expect(result.equal).toBe(true);
    });

    it('ignores column order', () => {
      const result = compareResultSets(rs(['k', 'v'], [['a', 1], ['b', 2]]), rs(['v', 'k'], [[2, 'b'], [1, 'a']]));
      expect(result.equal).toBe(true);
    });

    it('does not mix up columns that share values in different rows', () => {
      // columns hold the same multiset of values but pair differently
      const exp = rs(['x', 'y'], [[1, 2], [2, 1]]);
      const act = rs(['x', 'y'], [[1, 1], [2, 2]]);
      expect(compareResultSets(exp, act).equal).toBe(false);
    });

    it('allows extra columns by default', () => {
      const result = compareResultSets(rs(['n'], [[5], [7]]), rs(['id', 'n'], [[1, 5], [2, 7]]));
      expect(result.equal).toBe(true);
    });

    it('rejects extra columns in strict mode', () => {
      const result = compareResultSets(rs(['n'], [[5]]), rs(['id', 'n'], [[1, 5]]), { allowExtraColumns: false });
      expect(result.equal).toBe(false);
      expect(result.reason).toMatch(/column count/);
    });

    it('rejects a result with too few columns', () => {
      const result = compareResultSets(rs(['a', 'b'], [[1, 2]]), rs(['a'], [[1]]));
      expect(result.equal).toBe(false);
      expect(result.reason).toMatch(/too few columns/);
    });

    it('rejects when a column holds different values', () => {
      const result = compareResultSets(rs(['k', 'v'], [['a', 1]]), rs(['k', 'v'], [['a', 2]]));
      expect(result.equal).toBe(false);
    });
  });

  describe('numeric tolerance', () => {
    it('accepts differences below 1e-6', () => {
      expect(compareResultSets(rs(['v'], [[10.5]]), rs(['v'], [[10.5000004]])).equal).toBe(true);
    });

    it('rejects differences above 1e-6', () => {
      expect(compareResultSets(rs(['v'], [[10.5]]), rs(['v'], [[10.5001]])).equal).toBe(false);
    });

    it('honours a custom tolerance', () => {
      expect(compareResultSets(rs(['v'], [[389.89]]), rs(['v'], [[389.8912]]), { tolerance: 0.01 }).equal).toBe(true);
    });

    it('treats numeric strings (pg numeric), bigint and numbers alike', () => {
      const exp = rs(['n', 'total'], [[BigInt(3), '12.50']]);
      const act = rs(['n', 'total'], [['3', 12.5]]);
      expect(compareResultSets(exp, act).equal).toBe(true);
    });

    it('matches rows whose first column differs within the tolerance', () => {
      const exp = rs(['v', 'w'], [[1, 'a'], [2, 'b']]);
      const act = rs(['v', 'w'], [[2.0000001, 'b'], [1.0000001, 'a']]);
      expect(compareResultSets(exp, act).equal).toBe(true);
    });
  });

  describe('empty results', () => {
    it('two empty results are equal', () => {
      expect(compareResultSets(rs(['a'], []), rs(['a'], [])).equal).toBe(true);
    });

    it('empty versus rows is not equal, both ways', () => {
      expect(compareResultSets(rs(['a'], []), rs(['a'], [[1]])).equal).toBe(false);
      expect(compareResultSets(rs(['a'], [[1]]), rs(['a'], [])).equal).toBe(false);
    });

    it('an empty result needs enough columns', () => {
      expect(compareResultSets(rs(['a', 'b'], []), rs(['a'], [])).equal).toBe(false);
    });
  });

  describe('null and text values', () => {
    it('matches nulls with nulls only', () => {
      expect(compareResultSets(rs(['a'], [[null]]), rs(['a'], [[null]])).equal).toBe(true);
      expect(compareResultSets(rs(['a'], [[null]]), rs(['a'], [[0]])).equal).toBe(false);
    });

    it('compares text exactly after trimming', () => {
      expect(compareResultSets(rs(['a'], [['CA']]), rs(['a'], [['CA ']])).equal).toBe(true);
      expect(compareResultSets(rs(['a'], [['CA']]), rs(['a'], [['ca']])).equal).toBe(false);
    });

    it('treats a midnight timestamp and a plain date as the same day', () => {
      const exp = rs(['d'], [['2024-06-30']]);
      expect(compareResultSets(exp, rs(['d'], [[new Date('2024-06-30T00:00:00.000Z')]])).equal).toBe(true);
      expect(compareResultSets(exp, rs(['d'], [['2024-06-30 00:00:00']])).equal).toBe(true);
    });
  });

  it('reports a row count mismatch', () => {
    const result = compareResultSets(rs(['a'], [[1], [2]]), rs(['a'], [[1]]));
    expect(result).toEqual({ equal: false, reason: expect.stringContaining('row count') });
  });
});

describe('normalizeValue', () => {
  it('keeps leading-zero strings as text', () => {
    expect(normalizeValue('007')).toBe('007');
  });
  it('parses decimals and exponents', () => {
    expect(normalizeValue('-1.5e2')).toBe(-150);
  });
});

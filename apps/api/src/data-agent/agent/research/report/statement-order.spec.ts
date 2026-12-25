/**
 * DA6.19 (#960): whether a statement sorts its rows, read from the parsed SQL.
 */
import { statementIsOrdered } from './statement-order';

const DIALECTS = ['postgresql', 'snowflake', 'duckdb', 'mysql', 'sqlserver', 'databricks'] as const;

describe('statementIsOrdered (#960)', () => {
  describe.each(DIALECTS)('%s', (dialect) => {
    const ordered = (sql: string) => statementIsOrdered(sql, dialect);

    it('is true for an ORDER BY of the outermost statement', () => {
      expect(ordered('SELECT supplier, cost FROM orders ORDER BY cost DESC')).toBe(true);
      expect(ordered('WITH t AS (SELECT supplier FROM orders) SELECT supplier FROM t ORDER BY supplier')).toBe(true);
    });

    it('is false without one', () => {
      expect(ordered('SELECT supplier, cost FROM orders')).toBe(false);
    });

    it('does not count an ORDER BY inside a CTE, a derived table or a window', () => {
      expect(ordered('WITH t AS (SELECT supplier FROM orders ORDER BY cost) SELECT supplier FROM t')).toBe(false);
      expect(ordered('SELECT t.supplier FROM (SELECT supplier FROM orders ORDER BY cost) AS t')).toBe(false);
      expect(ordered('SELECT supplier, ROW_NUMBER() OVER (ORDER BY cost) AS n FROM orders')).toBe(false);
    });

    it('takes only a statement-level ORDER BY of a UNION', () => {
      const union = 'SELECT supplier FROM orders UNION ALL SELECT supplier FROM returns';
      expect(ordered(union)).toBe(false);
      expect(ordered(`${union} ORDER BY supplier`)).toBe(true);
    });
  });

  it('does not take the ORDER BY of a parenthesised UNION branch, and takes one after the branches', () => {
    const a = '(SELECT supplier FROM orders ORDER BY supplier)';
    const b = '(SELECT supplier FROM returns ORDER BY supplier)';
    expect(statementIsOrdered(`${a} UNION ALL ${b}`, 'postgresql')).toBe(false);
    expect(statementIsOrdered(`${a} UNION ALL ${b} ORDER BY 1`, 'postgresql')).toBe(true);
  });

  it('tries every grammar when the dialect is unknown', () => {
    expect(statementIsOrdered('SELECT supplier FROM orders ORDER BY 1', null)).toBe(true);
    expect(statementIsOrdered('SELECT supplier FROM orders', undefined)).toBe(false);
  });

  it('is false for text that cannot be parsed, an empty statement and no statement', () => {
    for (const sql of ['this is not sql ORDER BY x', 'SELECT FROM WHERE ORDER BY', '   ', '', null, undefined]) {
      expect(statementIsOrdered(sql, 'postgresql')).toBe(false);
      expect(statementIsOrdered(sql, null)).toBe(false);
    }
  });
});

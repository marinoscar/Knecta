import type { SqlDialect } from '../../../../common/sql/sql-analysis';
import { findSubtotalRows } from '../subtotal-rows';

const COLUMNS = ['LVL', 'MAKER', 'MODEL', 'N'];
const UNION = `SELECT 'D' AS lvl, maker, model, n FROM t UNION ALL SELECT 'S', maker, CAST(NULL AS VARCHAR), SUM(n) FROM t GROUP BY maker`;

const find = (sql: string, key = 'model', columns = COLUMNS, dialect: SqlDialect = 'snowflake') =>
  findSubtotalRows(sql, dialect, columns, [key]).get(key);
const level = (...values: string[]) => ({ kind: 'level', column: 'LVL', values: new Set(values) });
const UNCLEAR = { kind: 'unclear' };

describe('findSubtotalRows (#616)', () => {
  it('reads a union at the top level, in a CTE and in a subquery', () => {
    expect(find(UNION)).toEqual(level('S'));
    expect(find(`WITH u AS (${UNION}), v AS (SELECT lvl, maker, model AS m, n FROM u) SELECT v.lvl, v.maker, v.m AS model, v.n FROM v JOIN o ON o.k = v.maker`)).toEqual(level('S'));
    expect(find(`SELECT x.lvl, x.maker, x.model, x.n FROM (${UNION}) AS x`)).toEqual(level('S'));
  });

  it('reads a CTE column list, matched by position', () => {
    const u = `SELECT 'D', maker, model, n FROM t UNION ALL SELECT 'S', maker, NULL, n FROM t`;
    expect(find(`WITH u(lvl, maker, model, n) AS (${u}) SELECT lvl, maker, model, n FROM u`, 'model', COLUMNS, 'postgresql')).toEqual(level('S'));
  });

  it.each(['NULL', 'CAST(NULL AS VARCHAR)', 'NULL::VARCHAR'])('reads %s as a NULL literal', (nul) => {
    expect(find(`SELECT 'D' AS lvl, maker, model, n FROM t UNION SELECT 'S', maker, ${nul}, n FROM t`)).toEqual(level('S'));
  });

  it('handles more than two branches, each key with its own levels', () => {
    const sql = `${UNION} UNION ALL SELECT 'T', NULL, NULL, SUM(n) FROM t`;
    expect(find(sql)).toEqual(level('S', 'T'));
    expect(find(sql, 'maker')).toEqual(level('T'));
  });

  it('reads numeric levels', () => {
    expect(find('SELECT 0 AS lvl, maker, model, n FROM t UNION ALL SELECT 1, maker, NULL, n FROM t')).toEqual(level('1'));
  });

  it.each<[string, string]>([
    ['the level is not in the result', `SELECT u.maker, u.model, u.n FROM (${UNION}) u`],
    ['a detail branch has the same level', `${UNION} UNION ALL SELECT 'S', maker, model, n FROM t2`],
    ['numeric levels are equal in value', 'SELECT 1.50 AS lvl, maker, model, n FROM t UNION ALL SELECT 1.5, maker, NULL, n FROM t'],
    ['the level is not a literal in every branch', `SELECT kind AS lvl, maker, model, n FROM t UNION ALL SELECT 'S', maker, NULL, n FROM t`],
    ['the level comes from another reference of the union', `WITH u AS (${UNION}) SELECT a.lvl, b.maker, b.model, b.n FROM u a JOIN u b ON a.maker = b.maker`],
    ['the level is computed after the union', `SELECT UPPER(u.lvl) AS lvl, u.maker, u.model, u.n FROM (${UNION}) u`],
    ['the query uses ROLLUP', 'SELECT lvl, maker, model, SUM(n) AS n FROM t GROUP BY lvl, ROLLUP(maker, model)'],
    ['the query uses CUBE by position', 'SELECT lvl, maker, model, SUM(n) AS n FROM t GROUP BY 1, CUBE(2, 3)'],
  ])('is unclear when %s', (_name, sql) => {
    const columns = sql.startsWith('SELECT u.maker') ? COLUMNS.slice(1) : COLUMNS;
    expect(find(sql, 'model', columns)).toEqual(UNCLEAR);
  });

  it('reads MySQL WITH ROLLUP', () => {
    expect(find('SELECT lvl, maker, model, SUM(n) AS n FROM t GROUP BY lvl, maker, model WITH ROLLUP', 'model', COLUMNS, 'mysql')).toEqual(UNCLEAR);
  });

  it.each<[string, string]>([
    ['a plain left join', 'SELECT a.lvl, a.maker, b.model, a.n FROM a LEFT JOIN b ON a.id = b.id'],
    ['a key of the outer side of a join', `WITH u AS (${UNION}) SELECT u.lvl, u.maker, o.model, u.n FROM u LEFT JOIN o ON o.k = u.maker`],
    ['a union without a NULL literal', `SELECT 'D' AS lvl, maker, model, n FROM t UNION ALL SELECT 'S', maker, model, n FROM t2`],
    ['NULL in every branch', `SELECT 'D' AS lvl, maker, NULL AS model, n FROM t UNION ALL SELECT 'S', maker, NULL, n FROM t`],
    ['an expression over the key', `SELECT u.lvl, u.maker, COALESCE(u.model, o.m) AS model, u.n FROM (${UNION}) u JOIN o ON o.k = u.maker`],
    ['an ambiguous unqualified column', `SELECT lvl, maker, model, n FROM (${UNION}) u JOIN o ON o.k = u.maker`],
    ['SELECT *', `SELECT * FROM (${UNION}) u`],
    ['a group key outside ROLLUP', 'SELECT lvl, maker, model, SUM(n) AS n FROM t GROUP BY model, ROLLUP(lvl, maker)'],
    ['a base table with the name of a CTE', `WITH u AS (${UNION}) SELECT u.lvl, u.maker, u.model, u.n FROM s.u AS u`],
    ['a statement that cannot be parsed', 'SELECT FROM WHERE ('],
  ])('finds nothing in %s', (_name, sql) => {
    expect(find(sql)).toBeUndefined();
  });

  it('finds nothing with EXCEPT, without a statement or without a dialect', () => {
    expect(find(UNION.replace('UNION ALL', 'EXCEPT'), 'model', COLUMNS, 'postgresql')).toBeUndefined();
    expect(findSubtotalRows(undefined, 'snowflake', COLUMNS, ['model']).size).toBe(0);
    expect(findSubtotalRows(UNION, null, COLUMNS, ['model']).size).toBe(0);
  });
});

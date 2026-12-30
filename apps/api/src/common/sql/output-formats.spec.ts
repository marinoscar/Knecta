import type { NumberFormat } from '../format/number-format';
import { outputFormats } from './output-formats';
import type { SqlDialect } from './sql-analysis';

const DIALECTS: SqlDialect[] = ['postgresql', 'snowflake', 'mysql', 'sqlserver', 'databricks', 'duckdb'];
const AMOUNT: NumberFormat = { kind: 'amount', decimals: 2, currency: 'USD', source: 'model' };
const byColumn = (table: string | null, column: string): NumberFormat | null => (column === 'net_amount' ? AMOUNT : null);

/** The hint of the one output of `SELECT <expression> AS x FROM t`. */
const one = (expression: string, dialect: SqlDialect = 'postgresql') => outputFormats(`SELECT ${expression} AS x FROM t`, dialect, ['x'], byColumn)[0];
const computed = (format: unknown) => ({ format, computed: true });

describe('outputFormats: the expressions', () => {
  it.each([
    ['EXTRACT(YEAR FROM d)', { kind: 'year' }],
    ['YEAR(d)', { kind: 'year' }],
    ["DATE_PART('year', d)", { kind: 'year' }],
    ['DATEPART(year, d)', { kind: 'year' }],
    ['DATEPART(yyyy, d)', { kind: 'year' }],
    ...['quarter', 'month', 'week', 'day', 'hour'].flatMap((part): Array<[string, unknown]> => [
      [`EXTRACT(${part.toUpperCase()} FROM d)`, { kind: 'code' }],
      [`${part.toUpperCase()}(d)`, { kind: 'code' }],
      [`DATE_PART('${part}', d)`, { kind: 'code' }],
      [`DATEPART(${part}, d)`, { kind: 'code' }],
    ]),
    ["TO_CHAR(d, 'YYYYMM')", { kind: 'code' }],
    ["DATE_FORMAT(d, '%Y%m')", { kind: 'code' }],
    ["FORMAT(d, 'yyyyMM')", { kind: 'code' }],
    ["STRFTIME(d, '%Y')", { kind: 'code' }],
    ['COUNT(*)', { kind: 'count', decimals: 0 }],
    ['COUNT(DISTINCT id)', { kind: 'count', decimals: 0 }],
    ['COUNT(id) OVER (PARTITION BY d)', { kind: 'count', decimals: 0 }],
    ['SUM(COUNT(*)) OVER ()', { kind: 'count', decimals: 0 }],
    ['SUM(net_amount)', AMOUNT],
    ['AVG(net_amount)', AMOUNT],
    ['MIN(net_amount)', AMOUNT],
    ['MAX(net_amount)', AMOUNT],
    ['MEDIAN(net_amount)', AMOUNT],
    ['AVG(COUNT(*)) OVER ()', null],
    ['MEDIAN(COUNT(*))', null],
    ['SUM(EXTRACT(YEAR FROM d))', null],
    ['AVG(EXTRACT(MONTH FROM d))', null],
    ['MAX(EXTRACT(YEAR FROM d))', { kind: 'year' }],
    ['SUM(quantity)', null],
    ['COALESCE(COUNT(*), 0)', { kind: 'count', decimals: 0 }],
    ['NULLIF(net_amount, 0)', AMOUNT],
    ['ABS(net_amount)', AMOUNT],
    ['ROUND(quantity, 3)', { kind: 'number', decimals: 3 }],
    ['ROUND(SUM(net_amount), 0)', { ...AMOUNT, decimals: 0 }],
    ['ROUND(EXTRACT(YEAR FROM d), 2)', { kind: 'year' }],
    ['ROUND(COUNT(*), 2)', { kind: 'count', decimals: 0 }],
    ['ROUND(quantity, 11)', null],
    ['ROUND(quantity, -2)', null],
    ['ROUND(quantity)', null],
    ['100.0 * a / b', { kind: 'percent', percentScale: 'percent' }],
    ['a / b * 100', { kind: 'percent', percentScale: 'percent' }],
    ['100 * (a / b)', { kind: 'percent', percentScale: 'percent' }],
    ['SUM(a) * 100.0 / NULLIF(SUM(b), 0)', { kind: 'percent', percentScale: 'percent' }],
    ['ROUND(100.0 * a / b, 2)', { kind: 'percent', percentScale: 'percent', decimals: 2 }],
    ['a / b', null],
    ['a * 100', null],
    ['a / 100 * b', null],
    ['a / 100', null],
    ['COUNT(*) + COUNT(id)', { kind: 'count', decimals: 0 }],
    ['SUM(net_amount) - SUM(net_amount)', AMOUNT],
    ['SUM(net_amount) - COUNT(*)', null],
    ['EXTRACT(YEAR FROM d) - 1', null],
    ['CAST(EXTRACT(YEAR FROM d) AS INTEGER)', { kind: 'year' }],
    ['(CAST(COUNT(*) AS DECIMAL(10, 2)))', { kind: 'count', decimals: 0 }],
    ['CASE WHEN a > 0 THEN 1 ELSE 0 END', null],
    ['42', null],
    ['UPPER(name)', null],
    ["DATE_PART('epoch', d)", null],
  ])('%s', (expression, format) => {
    expect(one(expression)).toEqual(computed(format));
  });

  it('a plain column is not computed, cast or in brackets too', () => {
    expect(one('net_amount')).toEqual({ format: AMOUNT, computed: false });
    expect(one('CAST(net_amount AS INTEGER)')).toEqual({ format: AMOUNT, computed: false });
    expect(one('quantity')).toEqual({ format: null, computed: false });
  });

  it('gives the base table of a plain column, followed into CTEs', () => {
    const of = jest.fn().mockReturnValue(null);
    outputFormats('WITH s AS (SELECT o.net_amount AS total FROM sales.orders o) SELECT s.total FROM s', 'postgresql', ['total'], of);
    expect(of).toHaveBeenCalledWith('sales.orders', 'net_amount');
  });
});

describe('outputFormats: years, counts and percents in every dialect', () => {
  const YEAR: Record<SqlDialect, string> = {
    postgresql: "EXTRACT(YEAR FROM DATE_TRUNC('year', order_date::timestamp))::integer",
    snowflake: 'YEAR(order_date)',
    mysql: 'YEAR(order_date)',
    sqlserver: 'DATEPART(year, order_date)',
    databricks: 'CAST(year(order_date) AS INT)',
    duckdb: "date_part('year', order_date)",
  };

  it.each(DIALECTS)('%s', (dialect) => {
    const sql =
      `SELECT ${YEAR[dialect]} AS order_year, COUNT(*) AS orders, ROUND(100.0 * SUM(a) / SUM(b), 1) AS share ` +
      'FROM sales GROUP BY 1';
    expect(outputFormats(sql, dialect, ['order_year', 'orders', 'share'])).toEqual([
      computed({ kind: 'year' }),
      computed({ kind: 'count', decimals: 0 }),
      computed({ kind: 'percent', percentScale: 'percent', decimals: 1 }),
    ]);
    // Through a CTE
    expect(outputFormats(`WITH y AS (${sql}) SELECT order_year, orders, share FROM y`, dialect, ['ORDER_YEAR', 'ORDERS', 'SHARE'])).toEqual([
      computed({ kind: 'year' }),
      computed({ kind: 'count', decimals: 0 }),
      computed({ kind: 'percent', percentScale: 'percent', decimals: 1 }),
    ]);
  });

  it('SQL Server CONVERT is a cast', () => {
    expect(outputFormats('SELECT CONVERT(int, COUNT(*)) AS n FROM t', 'sqlserver', ['n'])).toEqual([computed({ kind: 'count', decimals: 0 })]);
  });
});

describe('outputFormats: following a column', () => {
  const YEAR = computed({ kind: 'year' });
  const nothing = { format: null, computed: false };

  it.each([
    'WITH y AS (SELECT EXTRACT(YEAR FROM d) AS order_year FROM t) SELECT order_year FROM y',
    'WITH y(order_year) AS (SELECT EXTRACT(YEAR FROM d) FROM t) SELECT order_year FROM y',
    'SELECT s.order_year FROM (SELECT EXTRACT(YEAR FROM d) AS order_year FROM t) s',
    'WITH a AS (SELECT EXTRACT(YEAR FROM d) AS order_year FROM t), b AS (SELECT * FROM a) SELECT order_year FROM b',
    'WITH y AS (SELECT EXTRACT(YEAR FROM d) AS order_year FROM t) SELECT order_year FROM y JOIN u ON u.id = 1 JOIN (SELECT 1 AS k) z ON z.k = 1',
  ])('%s', (sql) => {
    const [hint] = outputFormats(sql, 'postgresql', ['order_year']);
    // With a table beside it that may hold the name too, the unqualified one still comes from the CTE that says it gives it
    expect(hint).toEqual(YEAR);
  });

  it('stops when a name is found twice', () => {
    const sql = 'SELECT order_year FROM (SELECT YEAR(d) AS order_year FROM t) a, (SELECT YEAR(d) AS order_year FROM t) b';
    expect(outputFormats(sql, 'postgresql', ['order_year'])).toEqual([nothing]);
  });

  it('stops at depth 10', () => {
    const chain = (length: number) => {
      const ctes = ['c0 AS (SELECT YEAR(d) AS y FROM t)'];
      for (let i = 1; i < length; i++) ctes.push(`c${i} AS (SELECT y FROM c${i - 1})`);
      return `WITH ${ctes.join(', ')} SELECT y FROM c${length - 1}`;
    };
    expect(outputFormats(chain(5), 'postgresql', ['y'])).toEqual([YEAR]);
    expect(outputFormats(chain(14), 'postgresql', ['y'])).toEqual([nothing]);
  });

  it.each([
    ['a star', 'SELECT * FROM t', ['a', 'b']],
    ['a star beside a column', 'SELECT *, COUNT(*) AS n FROM t GROUP BY 1', ['a', 'n']],
    ['another number of items', 'SELECT a, b FROM t', ['a']],
    ['a union', 'SELECT COUNT(*) AS n FROM t UNION SELECT COUNT(*) AS n FROM u', ['n']],
    ['unreadable SQL', 'SELECT FROM WHERE ((', ['n']],
    ['no SQL', '', ['n']],
  ])('knows nothing of %s', (_what, sql, columns) => {
    expect(outputFormats(sql, 'postgresql', columns)).toEqual(columns.map(() => nothing));
  });
});

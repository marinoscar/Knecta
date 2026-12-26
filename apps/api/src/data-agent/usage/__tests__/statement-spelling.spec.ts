/**
 * #1094: the SQL fingerprint ignores the names a statement's author chose
 * (aliases, CTE names, the quoting of a lower-case name) and nothing else.
 * Spec: docs/specs/QUESTION-USAGE.md, "The SQL fingerprint".
 */
import { createHash } from 'crypto';
import { normalizeSql } from '../../../ontologies/verified-queries/verified-query-match';
import { sqlFingerprint } from '../derive-usage';
import { withNamedUnits } from '../named-units';
import { withoutChosenNames } from '../statement-spelling';

const PRODUCT = 'adventureworks.main.product';
const HEADER = 'adventureworks.main.salesorderheader';
const DETAIL = 'adventureworks.main.salesorderdetail';

const fp = (sql: string): string => {
  const value = sqlFingerprint(sql);
  expect(value).toMatch(/^[0-9a-f]{64}$/);
  return value as string;
};

/** The fingerprint as it was before #1094: the hash of the text without its values. */
const textFingerprint = (sql: string): string =>
  createHash('sha256').update(normalizeSql(withNamedUnits(sql))).digest('hex');

type Pair = [string, string, string];

const JOIN = `FROM ${HEADER} h JOIN ${DETAIL} d ON h.salesorderid = d.salesorderid`;

const EQUAL: Pair[] = [
  ['the two statements of the issue', `SELECT COUNT(*) AS "product_count" FROM ${PRODUCT} AS p`, `SELECT COUNT(*) AS product_count FROM ${PRODUCT}`],

  // Table aliases
  ['AS p and p', `SELECT COUNT(*) FROM ${PRODUCT} AS p`, `SELECT COUNT(*) FROM ${PRODUCT} p`],
  ['an alias and none', `SELECT COUNT(*) FROM ${PRODUCT} p`, `SELECT COUNT(*) FROM ${PRODUCT}`],
  ['a column qualified by alias and by table name', `SELECT p.color FROM ${PRODUCT} p`, `SELECT product.color FROM ${PRODUCT}`],
  ['a qualified and a bare column of one table', `SELECT p.color FROM ${PRODUCT} p WHERE p.listprice > 1`, `SELECT color FROM ${PRODUCT} WHERE listprice > 1`],
  ['two alias names', `SELECT a.color FROM ${PRODUCT} a ORDER BY a.color`, `SELECT zz.color FROM ${PRODUCT} AS zz ORDER BY zz.color`],

  // Quoting and case
  ['a quoted lower-case column', `SELECT "color" FROM ${PRODUCT}`, `SELECT color FROM ${PRODUCT}`],
  ['a quoted lower-case table path', 'SELECT COUNT(*) FROM "adventureworks"."main"."product"', `SELECT COUNT(*) FROM ${PRODUCT}`],
  ['keywords and names in another case', `select Color from ${PRODUCT} where ListPrice > 1`, `SELECT color FROM ${PRODUCT} WHERE listprice > 1`],
  ['a quoted alias', `SELECT "p".color FROM ${PRODUCT} AS "p"`, `SELECT color FROM ${PRODUCT}`],

  // Result columns
  ['an output alias or none', `SELECT COUNT(*) AS n FROM ${PRODUCT}`, `SELECT COUNT(*) FROM ${PRODUCT}`],
  ['two output aliases', `SELECT COUNT(*) AS n FROM ${PRODUCT}`, `SELECT COUNT(*) AS "Number of products" FROM ${PRODUCT}`],
  ['ORDER BY the alias or the expression', `SELECT color, COUNT(*) AS n FROM ${PRODUCT} GROUP BY color ORDER BY n DESC`, `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color ORDER BY COUNT(*) DESC`],
  ['ORDER BY the position or the expression', `SELECT color, listprice FROM ${PRODUCT} ORDER BY 2`, `SELECT color, listprice FROM ${PRODUCT} ORDER BY listprice`],
  ['ORDER BY an alias that shadows its column', `SELECT -listprice AS listprice FROM ${PRODUCT} ORDER BY listprice`, `SELECT -listprice FROM ${PRODUCT} ORDER BY -listprice`],
  ['GROUP BY the position or the expression', `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY 1`, `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color`],
  [
    'GROUP BY the alias or the expression',
    `SELECT date_trunc('month', orderdate) AS m, COUNT(*) FROM ${HEADER} GROUP BY m`,
    `SELECT date_trunc('month', orderdate), COUNT(*) FROM ${HEADER} GROUP BY date_trunc('month', orderdate)`,
  ],
  [
    'GROUP BY the position or the alias',
    `SELECT date_trunc('month', orderdate) AS m, COUNT(*) AS n FROM ${HEADER} GROUP BY 1`,
    `SELECT date_trunc('month', orderdate) AS month, COUNT(*) AS orders FROM ${HEADER} GROUP BY month`,
  ],
  ['HAVING an alias or the expression', `SELECT color, COUNT(*) AS n FROM ${PRODUCT} GROUP BY color HAVING n > 1`, `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color HAVING COUNT(*) > 1`],

  // Joins, CTEs, derived tables, scopes
  [
    'join aliases and table names',
    `SELECT COUNT(*) ${JOIN} WHERE d.orderqty > 1`,
    `SELECT COUNT(*) FROM ${HEADER} JOIN ${DETAIL} ON salesorderheader.salesorderid = salesorderdetail.salesorderid WHERE salesorderdetail.orderqty > 1`,
  ],
  ['CROSS JOIN with another alias', `SELECT COUNT(*) FROM ${PRODUCT} a CROSS JOIN ${DETAIL} b`, `SELECT COUNT(*) FROM ${PRODUCT} x CROSS JOIN ${DETAIL} y`],
  ['a renamed CTE', `WITH a AS (SELECT color FROM ${PRODUCT}) SELECT COUNT(*) FROM a`, `WITH colours AS (SELECT color FROM ${PRODUCT}) SELECT COUNT(*) FROM colours`],
  ['a chain of renamed CTEs', `WITH a AS (SELECT color FROM ${PRODUCT}), b AS (SELECT * FROM a) SELECT * FROM b`, `WITH x AS (SELECT color FROM ${PRODUCT}), y AS (SELECT * FROM x) SELECT * FROM y`],
  ['a renamed derived table', `SELECT d.color FROM (SELECT color FROM ${PRODUCT}) d`, `SELECT t.color FROM (SELECT color FROM ${PRODUCT}) AS t`],
  [
    'a self-join with other aliases',
    `SELECT COUNT(*) FROM ${PRODUCT} a JOIN ${PRODUCT} b ON a.color = b.color AND a.productid < b.productid`,
    `SELECT COUNT(*) FROM ${PRODUCT} x JOIN ${PRODUCT} y ON x.color = y.color AND x.productid < y.productid`,
  ],
  [
    'a correlated subquery',
    `SELECT COUNT(*) FROM ${HEADER} h WHERE EXISTS (SELECT 1 FROM ${DETAIL} d WHERE d.salesorderid = h.salesorderid)`,
    `SELECT COUNT(*) FROM ${HEADER} o WHERE EXISTS (SELECT 1 FROM ${DETAIL} l WHERE l.salesorderid = o.salesorderid)`,
  ],
  ['UNION branches', `SELECT a.color FROM ${PRODUCT} a UNION SELECT b.color FROM ${PRODUCT} b WHERE b.listprice > 1`, `SELECT color FROM ${PRODUCT} UNION SELECT color FROM ${PRODUCT} WHERE listprice > 1`],

  // Text that says nothing
  ['comments, a semicolon and layout', `-- products\nSELECT /* all */ COUNT(*)\n\tFROM ${PRODUCT} ;`, `SELECT COUNT(*) FROM ${PRODUCT}`],
  ['a value of a filter', `SELECT COUNT(*) FROM ${PRODUCT} p WHERE p.color = 'Red'`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'Blue'`],
];

const DIFFERENT: Pair[] = [
  ['COUNT(*) and COUNT(DISTINCT)', `SELECT COUNT(*) FROM ${HEADER}`, `SELECT COUNT(DISTINCT salesorderid) FROM ${HEADER}`],
  ['COUNT(*) and COUNT(column)', `SELECT COUNT(*) FROM ${HEADER}`, `SELECT COUNT(salesorderid) FROM ${HEADER}`],
  ['COUNT(column) and COUNT(DISTINCT column)', `SELECT COUNT(salesorderid) FROM ${HEADER}`, `SELECT COUNT(DISTINCT salesorderid) FROM ${HEADER}`],
  ['another column', `SELECT color FROM ${PRODUCT}`, `SELECT size FROM ${PRODUCT}`],
  ['another table', `SELECT COUNT(*) FROM ${PRODUCT} t`, `SELECT COUNT(*) FROM ${HEADER} t`],
  ['another schema', 'SELECT COUNT(*) FROM adventureworks.main.product', 'SELECT COUNT(*) FROM adventureworks.sales.product'],
  ['another database', 'SELECT COUNT(*) FROM adventureworks.main.product', 'SELECT COUNT(*) FROM archive.main.product'],
  ['another condition column', `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'x'`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE size = 'x'`],
  ['another operator', `SELECT COUNT(*) FROM ${PRODUCT} WHERE listprice > 1`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE listprice >= 1`],
  ['AND and OR', `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'x' AND size = 'y'`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'x' OR size = 'y'`],
  ['brackets around OR', `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'x' OR size = 'y' AND listprice > 1`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE (color = 'x' OR size = 'y') AND listprice > 1`],
  ['no condition and one', `SELECT COUNT(*) FROM ${PRODUCT}`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE color = 'x'`],
  ['NOT', `SELECT COUNT(*) FROM ${PRODUCT} WHERE color IS NULL`, `SELECT COUNT(*) FROM ${PRODUCT} WHERE color IS NOT NULL`],
  ['a unary minus', `SELECT SUM(-listprice) FROM ${PRODUCT}`, `SELECT SUM(listprice) FROM ${PRODUCT}`],
  ['JOIN and LEFT JOIN', `SELECT COUNT(*) ${JOIN}`, `SELECT COUNT(*) FROM ${HEADER} h LEFT JOIN ${DETAIL} d ON h.salesorderid = d.salesorderid`],
  ['which side of a join a column is from', `SELECT h.salesorderid ${JOIN}`, `SELECT d.salesorderid ${JOIN}`],
  [
    'which side of a self-join a column is from',
    `SELECT a.color FROM ${PRODUCT} a JOIN ${PRODUCT} b ON a.productid = b.parentid`,
    `SELECT b.color FROM ${PRODUCT} a JOIN ${PRODUCT} b ON a.productid = b.parentid`,
  ],
  [
    'the direction of a self-join',
    `SELECT a.color FROM ${PRODUCT} a JOIN ${PRODUCT} b ON a.productid = b.parentid`,
    `SELECT a.color FROM ${PRODUCT} a JOIN ${PRODUCT} b ON b.productid = a.parentid`,
  ],
  [
    'which side of a join is filtered',
    `SELECT COUNT(*) FROM ${HEADER} x JOIN ${DETAIL} y ON x.salesorderid = y.salesorderid WHERE x.c = 1`,
    `SELECT COUNT(*) FROM ${HEADER} x JOIN ${DETAIL} y ON x.salesorderid = y.salesorderid WHERE y.c = 1`,
  ],
  [
    'swapped aliases',
    `SELECT COUNT(*) FROM ${HEADER} x JOIN ${DETAIL} y ON x.id = y.id WHERE x.c = 1`,
    `SELECT COUNT(*) FROM ${HEADER} y JOIN ${DETAIL} x ON x.id = y.id WHERE x.c = 1`,
  ],
  ['DISTINCT and none', `SELECT DISTINCT color FROM ${PRODUCT}`, `SELECT color FROM ${PRODUCT}`],
  ['GROUP BY 1 and 2', `SELECT color, size, COUNT(*) FROM ${PRODUCT} GROUP BY 1`, `SELECT color, size, COUNT(*) FROM ${PRODUCT} GROUP BY 2`],
  ['ORDER BY 1 and 2', `SELECT color, size FROM ${PRODUCT} ORDER BY 1`, `SELECT color, size FROM ${PRODUCT} ORDER BY 2`],
  ['the sort direction', `SELECT color FROM ${PRODUCT} ORDER BY color`, `SELECT color FROM ${PRODUCT} ORDER BY color DESC`],
  ['swapped output names that ORDER BY reads', `SELECT color AS size, size AS color FROM ${PRODUCT} ORDER BY color`, `SELECT color, size FROM ${PRODUCT} ORDER BY color`],
  ['a quoted upper-case column and an unquoted one', `SELECT "Color" FROM ${PRODUCT}`, `SELECT color FROM ${PRODUCT}`],
  ['a quoted upper-case table and an unquoted one', 'SELECT COUNT(*) FROM "Product"', 'SELECT COUNT(*) FROM product'],
  ['a literal of a CASE in an aggregate', `SELECT SUM(CASE WHEN status = 'shipped' THEN 1 END) FROM ${HEADER}`, `SELECT SUM(CASE WHEN status = 'returned' THEN 1 END) FROM ${HEADER}`],
  ['a date part', `SELECT date_part('month', orderdate) FROM ${HEADER}`, `SELECT date_part('dow', orderdate) FROM ${HEADER}`],
  ['an interval size', `SELECT COUNT(*) FROM ${HEADER} WHERE orderdate > now() - interval '7 day'`, `SELECT COUNT(*) FROM ${HEADER} WHERE orderdate > now() - interval '7 month'`],
  ['an interval unit', `SELECT orderdate + interval '1' month FROM ${HEADER}`, `SELECT orderdate + interval '1' day FROM ${HEADER}`],
  ['a LAG step', `SELECT LAG(totaldue, 1) OVER (ORDER BY orderdate) FROM ${HEADER}`, `SELECT LAG(totaldue, 12) OVER (ORDER BY orderdate) FROM ${HEADER}`],
  ['a CTE and the base table of the same name elsewhere', `WITH product AS (SELECT * FROM ${PRODUCT} WHERE color = 'x') SELECT COUNT(*) FROM product`, `WITH p2 AS (SELECT * FROM ${PRODUCT} WHERE color = 'x') SELECT COUNT(*) FROM product`],
  [
    'which of two CTEs is read',
    `WITH a AS (SELECT color FROM ${PRODUCT}), b AS (SELECT size FROM ${PRODUCT}) SELECT * FROM a`,
    `WITH a AS (SELECT color FROM ${PRODUCT}), b AS (SELECT size FROM ${PRODUCT}) SELECT * FROM b`,
  ],
  [
    'an alias of the outer statement reused inside',
    `SELECT COUNT(*) FROM ${HEADER} x WHERE EXISTS (SELECT 1 FROM ${DETAIL} x WHERE x.k = 1)`,
    `SELECT COUNT(*) FROM ${HEADER} x WHERE EXISTS (SELECT 1 FROM ${DETAIL} y WHERE x.k = 1)`,
  ],
  [
    'a correlation and a condition of the inner table alone',
    `SELECT COUNT(*) FROM ${HEADER} h WHERE EXISTS (SELECT 1 FROM ${DETAIL} d WHERE d.salesorderid = h.salesorderid)`,
    `SELECT COUNT(*) FROM ${HEADER} h WHERE EXISTS (SELECT 1 FROM ${DETAIL} d WHERE d.salesorderid = d.salesorderid)`,
  ],
];

/**
 * Collisions found while testing #1094: valid statements that compute different
 * things, told apart by the text fingerprint before the change.
 */
const COLLISIONS: Pair[] = [
  // A join word after a table with no alias is read as its alias, and left out
  ['CROSS JOIN and NATURAL JOIN', `SELECT COUNT(*) FROM ${PRODUCT} CROSS JOIN ${DETAIL}`, `SELECT COUNT(*) FROM ${PRODUCT} NATURAL JOIN ${DETAIL}`],
  ['SEMI JOIN and ANTI JOIN', `SELECT COUNT(*) FROM ${PRODUCT} SEMI JOIN ${DETAIL} USING (productid)`, `SELECT COUNT(*) FROM ${PRODUCT} ANTI JOIN ${DETAIL} USING (productid)`],
  ['SEMI JOIN and JOIN', `SELECT COUNT(*) FROM ${PRODUCT} SEMI JOIN ${DETAIL} USING (productid)`, `SELECT COUNT(*) FROM ${PRODUCT} JOIN ${DETAIL} USING (productid)`],
  ['ASOF JOIN and JOIN', `SELECT COUNT(*) FROM ${HEADER} ASOF JOIN ${DETAIL} USING (orderdate)`, `SELECT COUNT(*) FROM ${HEADER} JOIN ${DETAIL} USING (orderdate)`],
  // A postfix test is read as the name of the result column, and left out
  ['ISNULL and the column', `SELECT color isnull FROM ${PRODUCT}`, `SELECT color FROM ${PRODUCT}`],
  ['ISNULL and NOTNULL', `SELECT color isnull FROM ${PRODUCT}`, `SELECT color notnull FROM ${PRODUCT}`],
  // GROUP BY reads the column of the table; it is replaced by the result column of that name
  ['GROUP BY a column that a result column is named like', `SELECT COUNT(*) AS color FROM ${PRODUCT} GROUP BY color`, `SELECT COUNT(*) AS size FROM ${PRODUCT} GROUP BY size`],
  ['GROUP BY two columns, one of them a result name', `SELECT size AS color FROM ${PRODUCT} GROUP BY color, size`, `SELECT size AS z FROM ${PRODUCT} GROUP BY size, size`],
];

/** Statements that each compute something else. */
const SWEEP = [
  `SELECT COUNT(*) FROM ${PRODUCT}`,
  `SELECT COUNT(DISTINCT color) FROM ${PRODUCT}`,
  `SELECT COUNT(color) FROM ${PRODUCT}`,
  `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color`,
  `SELECT size, COUNT(*) FROM ${PRODUCT} GROUP BY size`,
  `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color ORDER BY COUNT(*) DESC LIMIT 5`,
  `SELECT color, COUNT(*) FROM ${PRODUCT} GROUP BY color HAVING COUNT(*) > 1`,
  `SELECT DISTINCT color FROM ${PRODUCT}`,
  `SELECT color FROM ${PRODUCT}`,
  `SELECT SUM(totaldue) FROM ${HEADER}`,
  `SELECT AVG(totaldue) FROM ${HEADER}`,
  `SELECT SUM(h.totaldue) ${JOIN}`,
  `SELECT SUM(h.totaldue) FROM ${HEADER} h LEFT JOIN ${DETAIL} d ON h.salesorderid = d.salesorderid`,
  `SELECT COUNT(*) FROM ${HEADER} h WHERE EXISTS (SELECT 1 FROM ${DETAIL} d WHERE d.salesorderid = h.salesorderid)`,
  `SELECT COUNT(*) FROM ${HEADER} h WHERE NOT EXISTS (SELECT 1 FROM ${DETAIL} d WHERE d.salesorderid = h.salesorderid)`,
  `WITH t AS (SELECT salesorderid, SUM(linetotal) AS total FROM ${DETAIL} GROUP BY salesorderid) SELECT AVG(total) FROM t`,
  `SELECT color FROM ${PRODUCT} UNION SELECT size FROM ${PRODUCT}`,
  `SELECT color FROM ${PRODUCT} UNION ALL SELECT size FROM ${PRODUCT}`,
  `SELECT totaldue, ROW_NUMBER() OVER (ORDER BY orderdate) FROM ${HEADER}`,
  `SELECT totaldue, RANK() OVER (ORDER BY orderdate) FROM ${HEADER}`,
];

describe('the SQL fingerprint and chosen names (#1094)', () => {
  it.each(EQUAL)('is one for %s', (_case, one, other) => {
    expect(fp(other)).toBe(fp(one));
  });

  it.each(DIFFERENT)('tells apart %s', (_case, one, other) => {
    expect(fp(other)).not.toBe(fp(one));
  });

  it('tells apart every statement of the sweep', () => {
    const prints = SWEEP.map(fp);
    const same = SWEEP.flatMap((sql, i) => (prints.indexOf(prints[i]) === i ? [] : [[SWEEP[prints.indexOf(prints[i])], sql]]));
    expect(same).toEqual([]);
  });

  it.each(COLLISIONS)('tells apart %s', (_case, one, other) => {
    expect(textFingerprint(other)).not.toBe(textFingerprint(one));
    expect(fp(other)).not.toBe(fp(one));
  });
});

describe('a statement that keeps the fingerprint of its text', () => {
  const UNREADABLE: Array<[string, string]> = [
    ['no statement of SQL', 'SELEKT color FRM product (('],
    ['an unterminated string', `SELECT color FROM ${PRODUCT} WHERE color = 'x`],
    ['not a SELECT', `DELETE FROM ${PRODUCT} AS p`],
    ['two statements', `SELECT 1 FROM ${PRODUCT} p; SELECT 2 FROM ${PRODUCT} p`],
    ['names like ours', `SELECT u_t1.color FROM ${PRODUCT} u_t1`],
    ['a CTE name like ours', `WITH u_w1 AS (SELECT 1) SELECT * FROM u_w1`],
    ['two FROM items called the same', 'SELECT COUNT(*) FROM main.product, sales.product'],
    ['one alias twice', `SELECT COUNT(*) FROM ${PRODUCT} a JOIN ${HEADER} a ON 1 = 1`],
    ['one result name twice', `SELECT color AS x, size AS x FROM ${PRODUCT}`],
    ['one result name twice, read below the select', `SELECT * FROM (SELECT color AS x, size AS x FROM ${PRODUCT} ORDER BY x) d`],
    ['GROUP BY a name that is also a column read elsewhere', `SELECT lower(color) AS color FROM ${PRODUCT} GROUP BY color`],
    ['a result name read by another item', `SELECT listprice + 1 AS raised, raised * 2 FROM ${PRODUCT}`],
    ['a column qualified by schema and table', 'SELECT main.product.color FROM main.product'],
  ];

  it.each(UNREADABLE)('is not renamed: %s', (_case, sql) => {
    expect(withoutChosenNames(sql)).toBeNull();
    expect(fp(sql)).toBe(textFingerprint(sql));
  });

  it('tells apart two statements that cannot be parsed', () => {
    expect(fp('SELEKT color FRM product ((')).not.toBe(fp('SELEKT size FRM product (('));
  });

  it('still differs from another by an alias: only the text is compared', () => {
    expect(fp('SELEKT color FRM product p ((')).not.toBe(fp('SELEKT color FRM product (('));
  });

  it.each(['', '   ', null as unknown as string, 7 as unknown as string])('gives no spelling and never throws for %p', (sql) => {
    expect(withoutChosenNames(sql)).toBeNull();
  });

  it('has no fingerprint without text', () => {
    expect(sqlFingerprint('')).toBeNull();
  });
});

describe('withoutChosenNames', () => {
  it('names the FROM items by position and leaves out the result names', () => {
    const spelling = withoutChosenNames(`SELECT p.color AS c FROM ${PRODUCT} AS p`);
    expect(spelling?.sql).toContain('u_t1');
    expect(spelling?.sql).not.toMatch(/\bAS\s+"?(p|c)"?(\s|$)/);
    expect(spelling?.quoted).toEqual([]);
  });

  it('keeps the quoted names that have an upper-case letter, sorted and once each', () => {
    const spelling = withoutChosenNames(`SELECT "Size", "Color", "color" FROM ${PRODUCT} WHERE "Color" = 'x'`);
    expect(spelling?.quoted).toEqual(['Color', 'Size']);
  });

  it('keeps no quoted name that was only an alias', () => {
    expect(withoutChosenNames(`SELECT "P".color AS "Colour" FROM ${PRODUCT} AS "P"`)?.quoted).toEqual([]);
  });
});

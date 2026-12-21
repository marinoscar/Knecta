import * as yaml from 'js-yaml';
import { validateReadOnly } from '../../../../connections/drivers/read-only-sql';
import {
  buildCaseInsensitiveSql,
  buildContainsSql,
  buildProbeSql,
  buildRangeSql,
  buildSampleSql,
  closestStoredValues,
  evidenceKindFor,
  extractLiteralFilters,
  isEmptyResult,
  literalOnlyChanges,
  matchesDenyPattern,
  resolveFilters,
} from '../filter-probe';

/** DA3.2 (#169): literal filters of an empty result. */

const ds = (name: string, source: string, fields: Array<string | { name: string; data_type?: string; sensitive?: boolean }>) => ({
  name,
  source,
  yaml: yaml.dump({
    name,
    source,
    fields: fields.map((f) => {
      const o = typeof f === 'string' ? { name: f } : f;
      return {
        name: o.name,
        expression: { dialects: [{ dialect: 'ANSI_SQL', expression: o.name }] },
        ai_context: { ...(o.data_type ? { data_type: o.data_type } : {}), ...(o.sensitive ? { sensitive: true } : {}) },
      };
    }),
  }),
});

const ORDERS = ds('orders', 'shop.orders', ['order_id', 'customer_id', 'status', 'order_date', 'amount']);
const CUSTOMERS = ds('customers', 'shop.customers', ['customer_id', 'state_code', 'segment', { name: 'email', sensitive: false }]);

describe('extractLiteralFilters', () => {
  it('extracts =, IN, LIKE, BETWEEN and comparisons in SQL order', () => {
    const sql = `SELECT COUNT(*) FROM shop.orders o
      WHERE o.status = 'Shipped' AND o.customer_id IN (1, 2, 3) AND status LIKE 'Ship%'
        AND o.order_date BETWEEN DATE '2024-01-01' AND '2024-12-31' AND amount >= 10.5`;
    const ex = extractLiteralFilters(sql, 10);
    expect(ex.hasFilterClause).toBe(true);
    expect(ex.unparsed).toBe(0);
    expect(ex.filters.map((f) => [f.qualifier, f.column, f.operator, f.literals.map((l) => l.sql)])).toEqual([
      ['o', 'status', '=', ["'Shipped'"]],
      ['o', 'customer_id', 'IN', ['1', '2', '3']],
      [null, 'status', 'LIKE', ["'Ship%'"]],
      ['o', 'order_date', 'BETWEEN', ["DATE '2024-01-01'", "'2024-12-31'"]],
      [null, 'amount', '>=', ['10.5']],
    ]);
    expect(ex.filters[0].literals[0]).toMatchObject({ kind: 'string', value: 'Shipped' });
    expect(ex.filters[3].literals[0]).toMatchObject({ kind: 'date', value: '2024-01-01' });
  });

  it.each(['>', '<', '<=', '>='])('reads the comparison %s', (op) => {
    const ex = extractLiteralFilters(`SELECT * FROM shop.orders WHERE amount ${op} -5`);
    expect(ex.filters).toHaveLength(1);
    expect(ex.filters[0]).toMatchObject({ operator: op, literals: [{ sql: '-5', kind: 'number', value: '-5' }] });
  });

  it('reads ILIKE, TRUE, a ::date cast and quoted identifiers', () => {
    const ex = extractLiteralFilters(`SELECT 1 FROM "shop"."orders" AS "O" WHERE "O"."Status" ILIKE 'x%' AND active = TRUE AND d = '2024-01-01'::date`);
    expect(ex.filters.map((f) => [f.qualifier, f.column, f.columnSql, f.operator])).toEqual([
      ['O', 'Status', '"Status"', 'ILIKE'],
      [null, 'active', 'active', '='],
      [null, 'd', 'd', '='],
    ]);
    expect(ex.filters[1].literals[0].kind).toBe('boolean');
    expect(ex.filters[2].literals[0]).toMatchObject({ kind: 'date', sql: "'2024-01-01'::date" });
  });

  it('skips OR groups and counts them as unparsed', () => {
    const ex = extractLiteralFilters(`SELECT * FROM shop.orders WHERE status = 'a' AND (region = 'x' OR region = 'y')`);
    expect(ex.filters.map((f) => f.column)).toEqual(['status']);
    expect(ex.unparsed).toBe(1);
  });

  it('skips a top-level OR entirely', () => {
    const ex = extractLiteralFilters(`SELECT * FROM shop.orders WHERE status = 'a' OR status = 'b'`);
    expect(ex.filters).toEqual([]);
    expect(ex.unparsed).toBe(1);
  });

  it('skips subqueries and expressions, and filters inside a CTE', () => {
    const sql = `WITH recent AS (SELECT * FROM shop.orders WHERE status = 'x')
      SELECT COUNT(*) FROM recent r
      WHERE r.customer_id IN (SELECT customer_id FROM shop.customers WHERE segment = 'A')
        AND LOWER(r.status) = 'shipped' AND r.amount + 1 > 5 AND 'a' = r.status AND r.status <> 'x' AND r.status IS NOT NULL
        AND r.segment = 'B'`;
    const ex = extractLiteralFilters(sql);
    expect(ex.filters.map((f) => f.column)).toEqual(['segment']);
    expect(ex.unparsed).toBe(6);
  });

  it('reads a parenthesised AND group and HAVING', () => {
    const ex = extractLiteralFilters(`SELECT region, COUNT(*) FROM shop.orders WHERE (status = 'a' AND amount > 1) GROUP BY region HAVING region = 'West' ORDER BY 1`);
    expect(ex.filters.map((f) => [f.column, f.clause])).toEqual([
      ['status', 'where'],
      ['amount', 'where'],
      ['region', 'having'],
    ]);
  });

  it('caps the filters at 4 by default and counts the rest', () => {
    const ex = extractLiteralFilters(`SELECT 1 FROM t WHERE a = 1 AND b = 2 AND c = 3 AND d = 4 AND e = 5 AND f = 6`);
    expect(ex.filters.map((f) => f.column)).toEqual(['a', 'b', 'c', 'd']);
    expect(ex.overCap).toBe(2);
    expect(extractLiteralFilters(`SELECT 1 FROM t WHERE a = 1 AND b = 2`, 1).filters).toHaveLength(1);
  });

  it('reports no filter clause for a query without WHERE or HAVING', () => {
    expect(extractLiteralFilters('SELECT COUNT(*) FROM shop.orders')).toMatchObject({ hasFilterClause: false, filters: [], unparsed: 0 });
  });

  it('does not read a set operation or an unterminated literal', () => {
    expect(extractLiteralFilters(`SELECT a FROM t WHERE a = 1 UNION SELECT a FROM u WHERE a = 2`)).toMatchObject({ filters: [], unparsed: 1 });
    expect(extractLiteralFilters(`SELECT a FROM t WHERE a = 'x`)).toMatchObject({ filters: [], unparsed: 1 });
  });

  it('ignores WHERE inside comments and string literals', () => {
    const ex = extractLiteralFilters(`SELECT 'WHERE x = 1' AS w FROM t -- WHERE y = 2`);
    expect(ex.hasFilterClause).toBe(false);
  });
});

describe('resolveFilters', () => {
  it('resolves aliases, table names and bare columns to one dataset', () => {
    const sql = `SELECT COUNT(*) FROM shop.orders AS o JOIN shop.customers c ON c.customer_id = o.customer_id
      WHERE o.status = 'Shipped' AND c.state_code = 'CA' AND segment = 'Corporate' AND customers.segment = 'x'`;
    const { resolved, unresolved } = resolveFilters(extractLiteralFilters(sql, 10), [ORDERS, CUSTOMERS]);
    expect(resolved.map((r) => [r.dataset, r.field, r.tableSql])).toEqual([
      ['orders', 'status', 'shop.orders'],
      ['customers', 'state_code', 'shop.customers'],
      ['customers', 'segment', 'shop.customers'],
    ]);
    // `customers` is aliased as `c`: the table name is not a valid qualifier
    expect(unresolved.map((f) => f.column)).toEqual(['segment']);
  });

  it('skips a bare column present in two tables, a CTE and an unknown column', () => {
    const sql = `WITH x AS (SELECT * FROM shop.orders) SELECT 1 FROM x JOIN shop.customers c ON 1 = 1
      WHERE customer_id = 3 AND x.status = 'a' AND c.nope = 'b'`;
    const { resolved, unresolved } = resolveFilters(extractLiteralFilters(sql), [ORDERS, CUSTOMERS]);
    expect(resolved.map((r) => r.field)).toEqual(['customer_id']); // only customers has it among x (a CTE) and customers
    expect(unresolved.map((f) => f.column)).toEqual(['status', 'nope']);
  });

  it('resolves a bare column on a single table and reads data_type and sensitivity', () => {
    const typed = ds('t', 'shop.t', [{ name: 'code', data_type: 'varchar' }, { name: 'ssn_hint', sensitive: true }]);
    const { resolved } = resolveFilters(extractLiteralFilters(`SELECT 1 FROM shop.t WHERE code = 'x' AND ssn_hint = 'y'`), [typed]);
    expect(resolved.map((r) => [r.field, r.dataType, r.sensitive])).toEqual([
      ['code', 'varchar', false],
      ['ssn_hint', null, true],
    ]);
  });
});

describe('probe and evidence SQL', () => {
  const sql = `SELECT COUNT(*) FROM shop.orders o WHERE o.status = 'Shipped' AND o.order_date BETWEEN '2024-01-01' AND '2024-03-31' AND o.amount IN (1, 2)`;
  const { resolved } = resolveFilters(extractLiteralFilters(sql), [ORDERS]);

  it('runs each filter alone on its table with a row limit, and passes the read-only validator', () => {
    const probes = resolved.map((r) => buildProbeSql(r, 'postgresql'));
    expect(probes).toEqual([
      `SELECT 1 FROM shop.orders WHERE status = 'Shipped' LIMIT 1`,
      `SELECT 1 FROM shop.orders WHERE order_date BETWEEN '2024-01-01' AND '2024-03-31' LIMIT 1`,
      'SELECT 1 FROM shop.orders WHERE amount IN (1, 2) LIMIT 1',
    ]);
    for (const p of probes) expect(() => validateReadOnly(p, { dialect: 'postgresql' })).not.toThrow();
    expect(buildProbeSql(resolved[0], 'sqlserver')).toBe(`SELECT TOP 1 1 FROM shop.orders WHERE status = 'Shipped'`);
  });

  it('writes the evidence queries with limits and the dialect text type', () => {
    const r = resolved[0];
    const queries = [
      buildCaseInsensitiveSql(r, 'postgresql')!,
      buildContainsSql(r, 'postgresql')!,
      buildSampleSql(r, 'postgresql'),
      buildRangeSql(resolved[1]),
    ];
    expect(queries[0]).toBe(`SELECT DISTINCT status FROM shop.orders WHERE LOWER(CAST(status AS VARCHAR)) = LOWER('Shipped') LIMIT 5`);
    expect(queries[1]).toBe(`SELECT DISTINCT status FROM shop.orders WHERE LOWER(CAST(status AS VARCHAR)) LIKE LOWER('%Shipped%') LIMIT 5`);
    expect(queries[2]).toBe('SELECT DISTINCT status FROM shop.orders WHERE status IS NOT NULL LIMIT 5');
    expect(queries[3]).toBe('SELECT MIN(order_date), MAX(order_date) FROM shop.orders');
    for (const q of queries) expect(() => validateReadOnly(q, { dialect: 'postgresql' })).not.toThrow();
    expect(buildCaseInsensitiveSql(r, 'mysql')).toContain('CAST(status AS CHAR)');
    expect(buildCaseInsensitiveSql(resolved[2], 'postgresql')).toBeNull();
  });

  it('chooses values for text and a range for numbers, dates and comparisons', () => {
    expect(resolved.map((r) => evidenceKindFor(r))).toEqual(['values', 'range', 'range']);
  });
});

describe('literalOnlyChanges', () => {
  const original = `SELECT COUNT(*) FROM shop.orders o WHERE o.status = 'Shipped' AND o.amount > 5;`;
  const ex = extractLiteralFilters(original);
  const statusToken = ex.filters[0].literals[0].tokenIndex;
  const allowed = new Set([statusToken]);

  it('accepts a change of the unmatched literal only (case, comments and the semicolon ignored)', () => {
    const r = literalOnlyChanges(original, `select count(*) from shop.orders o -- fixed\nwhere o.status = 'shipped' and o.amount > 5`, allowed);
    expect(r).toEqual({ ok: true, changes: [{ tokenIndex: statusToken, from: "'Shipped'", to: "'shipped'" }] });
  });

  it('accepts a string literal becoming a number (type mismatch)', () => {
    const sql = `SELECT 1 FROM t WHERE site_id = '1'`;
    const idx = extractLiteralFilters(sql).filters[0].literals[0].tokenIndex;
    expect(literalOnlyChanges(sql, 'SELECT 1 FROM t WHERE site_id = 1', new Set([idx]))).toMatchObject({ ok: true });
  });

  it.each([
    ['another literal', `SELECT COUNT(*) FROM shop.orders o WHERE o.status = 'shipped' AND o.amount > 6`],
    ['an added condition', `SELECT COUNT(*) FROM shop.orders o WHERE o.status = 'shipped' AND o.amount > 5 AND o.x = 1`],
    ['a changed column', `SELECT COUNT(*) FROM shop.orders o WHERE o.state = 'shipped' AND o.amount > 5`],
    ['a changed operator', `SELECT COUNT(*) FROM shop.orders o WHERE o.status ILIKE 'shipped' AND o.amount > 5`],
    ['a removed filter', `SELECT COUNT(*) FROM shop.orders o WHERE o.amount > 5`],
    ['no change', original],
  ])('rejects %s', (_label, repaired) => {
    expect(literalOnlyChanges(original, repaired, allowed).ok).toBe(false);
  });
});

describe('closestStoredValues', () => {
  it('prefers values equal after normalisation, then prefixes, then trigram neighbours', () => {
    const stored = ['shipped', 'Shipped Late', 'cancelled', 'completed'];
    expect(closestStoredValues('SHIPPED', stored)).toEqual(['shipped']);
    expect(closestStoredValues('cancel', stored)).toEqual(['cancelled']);
    expect(closestStoredValues('canceled', ['cancelled', 'completed'])).toEqual(['cancelled']);
    expect(closestStoredValues('zzz', stored)).toEqual([]);
  });

  it('returns at most five values', () => {
    expect(closestStoredValues('a', ['a', 'A', 'a.', ' a', 'a ', 'a!'], 5)).toHaveLength(5);
  });
});

describe('matchesDenyPattern', () => {
  it('matches the field or column name case-insensitively', () => {
    expect(matchesDenyPattern(['customer_email'], ['e_?mail'])).toBe(true);
    expect(matchesDenyPattern(['segment'], ['e_?mail', '(invalid'])).toBe(false);
  });
});

describe('isEmptyResult', () => {
  it('is true for no rows, and for one all-zero or NULL aggregate row without a group-by', () => {
    expect(isEmptyResult('SELECT a FROM t WHERE a = 1', [])).toBe(true);
    expect(isEmptyResult('SELECT COUNT(*) FROM t WHERE a = 1', [[0]])).toBe(true);
    expect(isEmptyResult('SELECT SUM(x), COUNT(*) FROM t WHERE a = 1', [[null, '0']])).toBe(true);
    expect(isEmptyResult('SELECT COUNT(*) FROM t WHERE a = 1', [[3]])).toBe(false);
    expect(isEmptyResult('SELECT x FROM t WHERE a = 1', [[0]])).toBe(false);
    expect(isEmptyResult('SELECT r, COUNT(*) FROM t WHERE a = 1 GROUP BY r', [[0]], ['r'])).toBe(false);
  });
});

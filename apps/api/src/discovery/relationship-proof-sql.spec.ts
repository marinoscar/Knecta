/**
 * SMQ.7 (#315): the relationship proof statements are read-only, cover every
 * column of a composite key, quote identifiers and return counts only.
 */
import { validateReadOnly } from '../connections/drivers/read-only-sql';
import {
  buildContainmentSql,
  buildIntegerRangeSql,
  buildJoinProbeSql,
  buildKeyCopySql,
  buildUniquenessSql,
  parseContainmentRow,
  parseIntegerRangeRow,
  parseKeyCopyRow,
  parseUniquenessRow,
} from './relationship-proof-sql';

const from = { tableRef: '"public"."line_notes"', columns: ['order_id', 'line_no'] };
const to = { tableRef: '"public"."lines"', columns: ['order_id', 'line_no'] };

describe('relationship proof SQL', () => {
  const all = [
    buildUniquenessSql(to),
    buildContainmentSql(from, to, false),
    buildContainmentSql(from, to, true),
    buildJoinProbeSql(from, to, false),
    buildJoinProbeSql(from, to, true),
    buildIntegerRangeSql({ tableRef: '"public"."orders"', columns: ['id'] }),
    buildKeyCopySql({ tableRef: '"public"."orders"', column: 'id', other: 'legacy_id', castToText: false }),
    buildKeyCopySql({ tableRef: '"public"."orders"', column: 'id', other: 'legacy_id', castToText: true }),
  ];

  it.each(['postgresql', 'snowflake', 'duckdb'] as const)('passes the read-only validator (%s)', (dialect) => {
    for (const sql of all) expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
  });

  it('uses every column of a composite key', () => {
    const sql = buildContainmentSql(from, to, false);
    expect(sql).toContain('tk.k0 = fk.k0 AND tk.k1 = fk.k1');
    expect(sql).toContain('WHERE f."order_id" IS NOT NULL AND f."line_no" IS NOT NULL GROUP BY f."order_id", f."line_no"');
    expect(sql).toContain('SELECT DISTINCT t."order_id" AS k0, t."line_no" AS k1');
    expect(sql).toContain('WHERE t."order_id" IS NOT NULL AND t."line_no" IS NOT NULL');
    expect(sql).toContain('GROUP BY fk.k0, fk.k1');
    expect(buildUniquenessSql(to)).toContain('GROUP BY t."order_id", t."line_no"');
  });

  it('names each relation once: it can be a view that is expensive to compute (#759)', () => {
    const times = (sql: string, ref: string) => sql.split(ref).length - 1;
    for (const cast of [false, true]) {
      const sql = buildContainmentSql(from, to, cast);
      expect([times(sql, from.tableRef), times(sql, to.tableRef)]).toEqual([1, 1]);
      // The caller may put the WITH clause of a query dataset in front
      expect(sql).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/\bWITH\b/);
    }
    expect(times(buildUniquenessSql(to), to.tableRef)).toBe(1);
  });

  it.each(['postgresql', 'snowflake', 'duckdb'] as const)('passes the read-only validator behind a WITH clause (%s)', (dialect) => {
    const sql = `WITH a AS (SELECT 1 AS id), b AS (SELECT 1 AS id)\n${buildContainmentSql({ tableRef: 'a', columns: ['id'] }, { tableRef: 'b', columns: ['id'] }, true)}`;
    expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
  });

  it('with a text cast, `from` keys stay distinct on their own values and `to` keys on the text compared', () => {
    const sql = buildContainmentSql(from, to, true);
    expect(sql).toContain('SELECT f."order_id" AS k0, f."line_no" AS k1');
    expect(sql).toContain('SELECT DISTINCT CAST(t."order_id" AS VARCHAR) AS k0, CAST(t."line_no" AS VARCHAR) AS k1');
    expect(sql).toContain('tk.k0 = CAST(fk.k0 AS VARCHAR) AND tk.k1 = CAST(fk.k1 AS VARCHAR)');
  });

  it('casts both sides to text on request', () => {
    expect(buildJoinProbeSql(from, to, true)).toContain('CAST(t."order_id" AS VARCHAR) = CAST(f."order_id" AS VARCHAR)');
  });

  it('quotes identifiers', () => {
    const sql = buildJoinProbeSql({ tableRef: '"s"."a"', columns: ['we"ird'] }, { tableRef: '"s"."b"', columns: ['id'] }, false);
    expect(sql).toContain('f."we""ird"');
  });

  it('refuses mismatched or empty column lists', () => {
    expect(() => buildContainmentSql({ ...from, columns: ['a'] }, to, false)).toThrow();
    expect(() => buildJoinProbeSql({ ...from, columns: [] }, { ...to, columns: [] }, false)).toThrow();
    expect(() => buildIntegerRangeSql(to)).toThrow();
  });

  it('the integer range returns a span, never the minimum or maximum', () => {
    const sql = buildIntegerRangeSql({ tableRef: '"public"."orders"', columns: ['id'] });
    expect(sql).toMatch(/AS value_distinct,\s+CAST\(MAX/);
    expect(sql).not.toMatch(/AS (min|max)/i);
  });

  it('counts the rows whose other column repeats the key, as counts only (#758)', () => {
    expect(buildKeyCopySql({ tableRef: '"public"."stores"', column: 'co"de', other: 'natural_key', castToText: false })).toBe(
      [
        'SELECT',
        '  COUNT(*) AS key_rows,',
        '  SUM(CASE WHEN t."co""de" = t."natural_key" THEN 1 ELSE 0 END) AS same_rows',
        'FROM "public"."stores" t WHERE t."co""de" IS NOT NULL',
      ].join('\n'),
    );
    expect(buildKeyCopySql({ tableRef: '"public"."stores"', column: 'code', other: 'natural_key', castToText: true })).toContain(
      'CAST(t."code" AS VARCHAR) = CAST(t."natural_key" AS VARCHAR)',
    );
    expect(parseKeyCopyRow(['853', 852n])).toEqual({ rows: 853, same: 852 });
    // SUM over no row is null
    expect(parseKeyCopyRow([0, null])).toEqual({ rows: 0, same: 0 });
  });

  it('parses rows (strings and bigints from drivers)', () => {
    expect(parseUniquenessRow(['10', 10n])).toEqual({ rows: 10, distinct: 10 });
    expect(parseContainmentRow([5, 3, '2', null])).toEqual({ fromRows: 5, fromDistinct: 3, matchedDistinct: 2, orphanRows: 0 });
    // A sum over no rows is NULL
    expect(parseContainmentRow([null, '0', null, null])).toEqual({ fromRows: 0, fromDistinct: 0, matchedDistinct: 0, orphanRows: 0 });
    expect(parseUniquenessRow([null, 0])).toEqual({ rows: 0, distinct: 0 });
    expect(parseIntegerRangeRow([0, null])).toEqual({ distinct: 0, span: 0 });
    expect(parseIntegerRangeRow([20, '20'])).toEqual({ distinct: 20, span: 20 });
  });
});

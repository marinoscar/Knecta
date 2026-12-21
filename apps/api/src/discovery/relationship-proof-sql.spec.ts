/**
 * SMQ.7 (#315): the relationship proof statements are read-only, cover every
 * column of a composite key, quote identifiers and return counts only.
 */
import { validateReadOnly } from '../connections/drivers/read-only-sql';
import {
  buildContainmentSql,
  buildIntegerRangeSql,
  buildJoinProbeSql,
  buildUniquenessSql,
  parseContainmentRow,
  parseIntegerRangeRow,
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
  ];

  it.each(['postgresql', 'snowflake', 'duckdb'] as const)('passes the read-only validator (%s)', (dialect) => {
    for (const sql of all) expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
  });

  it('uses every column of a composite key', () => {
    const sql = buildContainmentSql(from, to, false);
    expect(sql).toContain('t."order_id" = f."order_id" AND t."line_no" = f."line_no"');
    expect(sql).toContain('SELECT DISTINCT f."order_id", f."line_no"');
    expect(sql).toContain('f."order_id" IS NOT NULL AND f."line_no" IS NOT NULL');
    expect(buildUniquenessSql(to)).toContain('SELECT DISTINCT t."order_id", t."line_no"');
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

  it('parses rows (strings and bigints from drivers)', () => {
    expect(parseUniquenessRow(['10', 10n])).toEqual({ rows: 10, distinct: 10 });
    expect(parseContainmentRow([5, 3, '2', null])).toEqual({ fromRows: 5, fromDistinct: 3, matchedDistinct: 2, orphanRows: 0 });
    expect(parseIntegerRangeRow([0, null])).toEqual({ distinct: 0, span: 0 });
    expect(parseIntegerRangeRow([20, '20'])).toEqual({ distinct: 20, span: 20 });
  });
});

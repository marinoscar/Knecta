import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import {
  buildColumnStatsSql,
  buildTopValuesSql,
  columnKind,
  parseColumnStatsRow,
  profileDialectFor,
  profileTableRef,
  quoteIdent,
} from '../table-profile-sql';

describe('table profiling SQL (SMQ.6)', () => {
  it('classifies column types', () => {
    expect(columnKind('character varying')).toBe('text');
    expect(columnKind('USER-DEFINED')).toBe('text');
    expect(columnKind('integer')).toBe('numeric');
    expect(columnKind('numeric')).toBe('numeric');
    expect(columnKind('double precision')).toBe('numeric');
    expect(columnKind('timestamp without time zone')).toBe('temporal');
    expect(columnKind('date')).toBe('temporal');
    expect(columnKind('timestamp_ns')).toBe('temporal'); // DuckDB, passed through by mapDuckDBType
    expect(columnKind('boolean')).toBe('boolean');
    expect(columnKind('jsonb')).toBe('other');
    expect(columnKind('point')).toBe('other');
    expect(columnKind(undefined)).toBe('other');
  });

  it('quotes identifiers and doubles embedded quotes', () => {
    expect(quoteIdent('Order Date')).toBe('"Order Date"');
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });

  it('refuses a name that would not reach the engine as it is (#740)', () => {
    expect(() => quoteIdent('')).toThrow('is empty');
    expect(() => quoteIdent('a\0b')).toThrow('has a NUL character');
    expect(() => profileTableRef('snowflake', 'DB', '', 'T')).toThrow('Cannot read table "DB".""."T"');
    const long = 'x'.repeat(64);
    expect(() => profileTableRef('postgresql', 'db', 's', long)).toThrow(`Cannot read table "s"."${long}"`);
    // Only PostgreSQL cuts a name; the database is not part of the reference there
    expect(profileTableRef('postgresql', '', 's', long.slice(1))).toBe(`"s"."${long.slice(1)}"`);
    expect(profileTableRef('snowflake', 'DB', 'S', long)).toBe(`"DB"."S"."${long}"`);
    expect(profileTableRef('duckdb', 'b', 'f', long)).toBe(`"b"."f"."${long}"`);
  });

  it('builds the table reference per dialect', () => {
    expect(profileTableRef('postgresql', 'db', 'sales', 'orders')).toBe('"sales"."orders"');
    expect(profileTableRef('snowflake', 'DB', 'S', 'T')).toBe('"DB"."S"."T"');
    // #650: without its folder and bucket, the driver cannot tell which file is meant
    expect(profileTableRef('duckdb', 'my-bucket', 'sales', 'orders')).toBe('"my-bucket"."sales"."orders"');
    expect(profileDialectFor('s3')).toBe('duckdb');
    expect(profileDialectFor('mysql')).toBeNull();
  });

  it('builds one read-only statement over a bounded sample', () => {
    const sql = buildColumnStatsSql('"s"."t"', [
      { name: 'id', kind: 'numeric' },
      { name: 'name', kind: 'text' },
      { name: 'payload', kind: 'other' },
    ], 1000);
    expect(sql).toContain('FROM (SELECT * FROM "s"."t" LIMIT 1000) "knecta_sample"');
    expect(sql).toContain('COUNT(DISTINCT "id") AS "d0"');
    expect(sql).toContain(`TRIM(CAST("name" AS VARCHAR)) = ''`);
    expect(sql).toContain('COUNT(DISTINCT CAST("payload" AS VARCHAR)) AS "d2"');
    expect(sql).toContain('CAST(MIN("id") AS VARCHAR) AS "lo0"');
    expect(sql).toContain('NULL AS "lo1"');
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    expect(() => validateReadOnly(sql, { dialect: 'snowflake' })).not.toThrow();
    expect(() => validateReadOnly(sql, { dialect: 'duckdb' })).not.toThrow();
  });

  it('cannot be turned into a write by a hostile column name', () => {
    const sql = buildColumnStatsSql('"s"."t"', [{ name: 'x"; DROP TABLE t; --', kind: 'text' }], 10);
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    expect(sql).toContain('"x""; DROP TABLE t; --"');
  });

  it('builds the top-values statement, most frequent first', () => {
    const sql = buildTopValuesSql('"s"."t"', 'status', 500, 10);
    expect(sql).toContain('LIMIT 500');
    expect(sql).toContain('ORDER BY COUNT(*) DESC');
    expect(sql).toMatch(/LIMIT 10$/);
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
  });

  it('parses the positional result', () => {
    const row = ['3', '3', '0', '1', '3', 2, '1', null, null];
    expect(parseColumnStatsRow(row, 2)).toEqual({
      sampledRows: 3,
      columns: [
        { distinctCount: 3, emptyCount: 0, min: '1', max: '3' },
        { distinctCount: 2, emptyCount: 1, min: null, max: null },
      ],
    });
    // SUM over an empty sample is NULL: zero empty rows
    expect(parseColumnStatsRow(['0', '0', null, null, null], 1).columns[0].emptyCount).toBe(0);
  });
});

/** #673: a doubled quote inside a quoted name is read as part of the name, not misread by the grammar parser. */
import type { SqlDialect } from '../../../data-agent/agent/sql/sql-analysis';
import { analyzeDatasetQuery, checkDatasetQuery, datasetQueryReads, datasetRelationRef, datasetRelationSql } from '../dataset-query';
import type { SourceRef } from '../dataset-source';

const SHOP: SourceRef = { key: 'shop', connectionId: 'c1', databaseName: 'shop' };
const ANSI: SqlDialect[] = ['postgresql', 'snowflake', 'duckdb'];
const tables = (sql: string, dialect: SqlDialect) => analyzeDatasetQuery(sql, dialect).reads.map((r) => `${r.schema}.${r.table}`);

describe('a doubled quote in a quoted name', () => {
  it.each(ANSI)('%s: an alias with one parses, and the tables are those of the query', (dialect) => {
    const sql = 'SELECT o.id AS "a""b" FROM sales.orders o';
    expect(checkDatasetQuery(sql, dialect)).toEqual({ ok: true, problems: [] });
    expect(tables(sql, dialect)).toEqual(['sales.orders']);
  });

  it.each(ANSI)('%s: a table name with one is that table, not the part before the quote', (dialect) => {
    expect(tables('SELECT * FROM sales."a""b"', dialect)).toEqual(['sales.a"b']);
    expect(tables('SELECT * FROM "my""schema"."a""b" x JOIN sales.t y ON y.id = x.id', dialect)).toEqual(['my"schema.a"b', 'sales.t']);
    // The same name twice is one table; another name is another
    expect(tables('SELECT * FROM sales."a""b" x JOIN sales."a""b" y ON true JOIN sales."a""c" z ON true', dialect)).toEqual(['sales.a"b', 'sales.a"c']);
  });

  it.each(ANSI)('%s: a bare one is refused as any bare name, under its own name', (dialect) => {
    const { ok, problems } = analyzeDatasetQuery('SELECT * FROM "a""b"', dialect);
    expect(ok).toBe(false);
    expect(problems).toEqual([expect.objectContaining({ code: 'unknown_table', table: 'a"b', line: 1, column: 15 })]);
  });

  it.each(ANSI)('%s: a CTE named with one covers its own references only', (dialect) => {
    expect(tables('WITH "c""d" AS (SELECT id FROM sales.t) SELECT * FROM "c""d"', dialect)).toEqual(['sales.t']);
    // The table `c` is not the CTE `c"d`
    expect(checkDatasetQuery('WITH "c""d" AS (SELECT id FROM sales.t) SELECT * FROM c', dialect).problems.map((p) => p.code)).toEqual(['unknown_table']);
  });

  it('the table of such a name is matched to the source of the model', () => {
    expect(datasetQueryReads('SELECT * FROM shop.sales."a""b"', 'postgresql', [SHOP])).toEqual([
      { sourceKey: 'shop', database: 'shop', schema: 'sales', table: 'a"b' },
    ]);
    expect(checkDatasetQuery('SELECT * FROM other.sales."a""b"', 'postgresql', { sources: [SHOP] }).problems).toEqual([
      expect.objectContaining({ code: 'unknown_table', table: 'other.sales.a"b' }),
    ]);
  });

  it('no read-only rule is loosened: a write word, a second statement and a denied function are refused as before', () => {
    expect(checkDatasetQuery('SELECT 1 AS "a""b" FROM sales.t; DELETE FROM sales.t', 'postgresql').ok).toBe(false);
    expect(checkDatasetQuery('SELECT pg_sleep(1) AS "a""b" FROM sales.t', 'postgresql').problems.map((p) => p.code)).toContain('writes_data');
    expect(checkDatasetQuery('SELECT 1 AS "a""b" FROM sales.t FOR UPDATE', 'postgresql').problems.map((p) => p.code)).toContain('locks_rows');
    expect(checkDatasetQuery('SELECT * FROM read_csv(\'x\') AS "a""b"', 'duckdb').problems.map((p) => p.code)).toEqual(['unknown_table']);
    // A quote that is not closed is still not read
    expect(checkDatasetQuery('SELECT 1 AS "a""b FROM sales.t', 'postgresql').problems.map((p) => p.code)).toEqual(['not_parsed']);
  });

  it('a text that already holds the stand-in name is parsed all the same', () => {
    const sql = `SELECT 'kq_name_0' AS "a""b", kq_name FROM sales."kq_name" JOIN sales."x""y" ON true`;
    expect(tables(sql, 'postgresql')).toEqual(['sales.kq_name', 'sales.x"y']);
  });

  it('backticks and brackets: the doubled closing mark is part of the name', () => {
    expect(tables('SELECT * FROM s.`a``b`', 'mysql')).toEqual(['s.a`b']);
    expect(tables('SELECT * FROM s.[a]]b]', 'sqlserver')).toEqual(['s.a]b']);
  });
});

describe('datasetRelationRef', () => {
  const orders = { name: 'orders', source: 'sales.orders' };
  const paid = { name: 'paid', source: 'SELECT id FROM sales.orders -- paid only\n;', custom_extensions: [{ vendor_name: 'KNECTA', data: JSON.stringify({ source_kind: 'query' }) }] };

  it('is the relation without its alias', () => {
    expect(datasetRelationRef(orders, 'postgresql')).toBe('"sales"."orders"');
    expect(datasetRelationSql(orders, 'postgresql', 'o')).toBe('"sales"."orders" AS o');
    expect(datasetRelationRef(paid, 'postgresql')).toBe('(\nSELECT id FROM sales.orders -- paid only\n)');
    expect(datasetRelationSql(paid, 'postgresql', 'p')).toBe(`${datasetRelationRef(paid, 'postgresql')} AS p`);
  });
});

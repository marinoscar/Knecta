/** #668: the read-only rules of a dataset query, the tables it reads and its relation (design record, sections 9 to 11). */
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import type { SqlDialect } from '../../../data-agent/agent/sql/sql-analysis';
import {
  DEFAULT_MAX_QUERY_LENGTH,
  DatasetRelationError,
  analyzeDatasetQuery,
  checkDatasetQuery,
  datasetCteSql,
  datasetQueryBody,
  datasetQueryNameMatch,
  datasetQueryReads,
  datasetRelationSql,
  relationAlias,
} from '../dataset-query';
import type { SourceRef } from '../dataset-source';

const DIALECTS: SqlDialect[] = ['postgresql', 'snowflake', 'duckdb', 'mysql', 'sqlserver', 'databricks'];
const SHOP: SourceRef = { key: 'shop-warehouse', connectionId: 'c1', databaseName: 'shop' };
const OPS: SourceRef = { key: 'ops', connectionId: 'c2', databaseName: 'ops' };
const codes = (sql: string, dialect: SqlDialect, options = {}) => checkDatasetQuery(sql, dialect, options).problems.map((p) => p.code);

describe('checkDatasetQuery: what passes', () => {
  it.each(DIALECTS)('%s: a SELECT and a WITH … SELECT', (dialect) => {
    expect(checkDatasetQuery('SELECT c.id, c.name FROM public.customers c JOIN public.details d ON d.id = c.id', dialect)).toEqual({ ok: true, problems: [] });
    expect(checkDatasetQuery('WITH x AS (SELECT id FROM public.customers) SELECT id FROM x', dialect)).toEqual({ ok: true, problems: [] });
    expect(checkDatasetQuery('(SELECT id FROM public.a) UNION ALL (SELECT id FROM public.b)', dialect).ok).toBe(true);
  });

  it.each(DIALECTS)('%s: a comment or a literal that holds DELETE', (dialect) => {
    expect(checkDatasetQuery("SELECT id /* DELETE FROM x */ FROM public.customers -- DROP TABLE y", dialect).ok).toBe(true);
    expect(checkDatasetQuery("SELECT id FROM public.customers WHERE status = 'DELETE; UPDATE'", dialect).ok).toBe(true);
    expect(checkDatasetQuery('SELECT updated_at, t.deleted, REPLACE(name, \'a\', \'b\') AS n FROM public.customers t', dialect).ok).toBe(true);
  });

  it('a trailing semicolon', () => {
    expect(checkDatasetQuery('SELECT id FROM public.customers;', 'postgresql').ok).toBe(true);
    expect(checkDatasetQuery('SELECT id FROM public.customers ; -- done', 'postgresql').ok).toBe(true);
  });

  it('whatever passes also passes the validator of the drivers', () => {
    for (const dialect of DIALECTS) {
      const sql = 'WITH x AS (SELECT id FROM public.customers) SELECT id FROM x';
      expect(checkDatasetQuery(sql, dialect).ok).toBe(true);
      expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
    }
  });
});

describe('checkDatasetQuery: every refused statement kind, per dialect', () => {
  const REFUSED: Array<[string, string, string]> = [
    ['INSERT', "INSERT INTO public.t (a) VALUES (1)", 'writes_data'],
    ['UPDATE', 'UPDATE public.t SET a = 1', 'writes_data'],
    ['DELETE', 'DELETE FROM public.t', 'writes_data'],
    ['MERGE', 'MERGE INTO public.t USING public.s ON t.id = s.id WHEN MATCHED THEN DELETE', 'writes_data'],
    ['TRUNCATE', 'TRUNCATE TABLE public.t', 'writes_data'],
    ['CREATE', 'CREATE TABLE public.t (a int)', 'writes_data'],
    ['CREATE … AS SELECT', 'CREATE TABLE public.t AS SELECT 1 AS a', 'writes_data'],
    ['DROP', 'DROP TABLE public.t', 'writes_data'],
    ['ALTER', 'ALTER TABLE public.t ADD COLUMN b int', 'writes_data'],
    ['GRANT', 'GRANT SELECT ON public.t TO someone', 'writes_data'],
    ['CALL', 'CALL refresh_all()', 'writes_data'],
    ['EXEC', 'EXEC sp_refresh', 'writes_data'],
    ['EXECUTE', 'EXECUTE sp_refresh', 'writes_data'],
    ['COPY', "COPY public.t TO '/tmp/out.csv'", 'writes_data'],
    ['SET', "SET search_path = other", 'not_a_select'],
    ['a session statement', 'USE other_database', 'not_a_select'],
    ['BEGIN', 'BEGIN', 'not_a_select'],
    ['START TRANSACTION', 'START TRANSACTION', 'not_a_select'],
    ['COMMIT', 'COMMIT', 'writes_data'],
    ['ROLLBACK', 'ROLLBACK', 'writes_data'],
    ['a data-modifying CTE', 'WITH gone AS (DELETE FROM public.t RETURNING id) SELECT id FROM gone', 'writes_data'],
    ['a WITH in front of a write', 'WITH x AS (SELECT 1 AS a) INSERT INTO public.t SELECT a FROM x', 'writes_data'],
    ['SELECT … INTO', 'SELECT id INTO public.copy FROM public.t', 'writes_data'],
    ['FOR UPDATE', 'SELECT id FROM public.t FOR UPDATE', 'locks_rows'],
    ['FOR SHARE', 'SELECT id FROM public.t FOR SHARE', 'locks_rows'],
    ['FOR NO KEY UPDATE', 'SELECT id FROM public.t FOR NO KEY UPDATE', 'locks_rows'],
    ['FOR KEY SHARE', 'SELECT id FROM public.t FOR KEY SHARE', 'locks_rows'],
    ['LOCK IN SHARE MODE', 'SELECT id FROM public.t LOCK IN SHARE MODE', 'locks_rows'],
    ['a lock hint', 'SELECT id FROM public.t WITH (UPDLOCK, HOLDLOCK)', 'locks_rows'],
    ['a second statement', 'SELECT id FROM public.t; SELECT 2', 'multiple_statements'],
    ['a write after a SELECT', 'SELECT id FROM public.t; DROP TABLE public.t', 'multiple_statements'],
    ['a function with side effects', 'SELECT pg_terminate_backend(42) FROM public.t', 'writes_data'],
    ['EXPLAIN', 'EXPLAIN SELECT id FROM public.t', 'not_a_select'],
    ['SHOW', 'SHOW TABLES', 'not_a_select'],
    ['DESCRIBE', 'DESCRIBE public.t', 'not_a_select'],
    ['a leading FROM', 'FROM public.t', 'not_a_select'],
    ['VALUES after WITH', 'WITH x AS (SELECT 1 AS a) VALUES (1)', 'not_a_select'],
    ['nothing', '   ', 'not_a_select'],
    ['only a comment', '-- SELECT 1', 'not_a_select'],
    ['an unclosed literal', "SELECT 'open FROM public.t", 'not_parsed'],
    ['an unclosed comment', 'SELECT id FROM public.t /* open', 'not_parsed'],
    ['an executable comment', 'SELECT id /*! , secret */ FROM public.t', 'not_parsed'],
    ['what no grammar reads', 'SELECT id FROM public.t WHERE (', 'not_parsed'],
  ];

  describe.each(DIALECTS)('%s', (dialect) => {
    it.each(REFUSED)('refuses %s', (_kind, sql, code) => {
      const check = checkDatasetQuery(sql, dialect);
      expect(check.ok).toBe(false);
      expect(check.problems.map((p) => p.code)).toContain(code);
      // A locking clause is never reported as a write through its own words
      if (code === 'locks_rows') expect(check.problems.map((p) => p.code)).toEqual(['locks_rows']);
      for (const p of check.problems) {
        expect(p.line).toBeGreaterThanOrEqual(1);
        expect(p.column).toBeGreaterThanOrEqual(1);
      }
    });
  });

  it('the old SQL Server hint form', () => {
    expect(codes('SELECT id FROM dbo.t (NOLOCK)', 'sqlserver')).toEqual(['locks_rows']);
  });

  it('a statement that is no SELECT and holds a write word is a write, not `not_a_select`', () => {
    expect(codes('EXPLAIN ANALYZE DELETE FROM public.t', 'postgresql')).toEqual(['writes_data']);
  });
});

describe('checkDatasetQuery: problems', () => {
  it('gives every violation, each with its line and column', () => {
    const sql = 'SELECT id\nFROM public.t\n  FOR UPDATE;\nDROP TABLE public.t';
    expect(checkDatasetQuery(sql, 'postgresql').problems).toEqual([
      { code: 'locks_rows', line: 3, column: 3 },
      { code: 'multiple_statements', line: 3, column: 13 },
      { code: 'writes_data', line: 4, column: 1 },
    ]);
  });

  it('token rules come first: a locking clause the grammar cannot read is `locks_rows`', () => {
    expect(codes('SELECT id FROM public.t FOR UPDATE', 'postgresql')).toEqual(['locks_rows']);
  });

  it('never holds the SQL', () => {
    const sql = "SELECT secret_value FROM public.t; DELETE FROM public.t WHERE name = 'Ana María'";
    const text = JSON.stringify(checkDatasetQuery(sql, 'postgresql'));
    expect(text).not.toMatch(/secret_value|Ana|DELETE/);
  });

  it('a query over the length limit is `query_too_long`, and nothing else is looked at', () => {
    const long = `SELECT id FROM public.t WHERE note = '${'x'.repeat(DEFAULT_MAX_QUERY_LENGTH)}'`;
    expect(checkDatasetQuery(long, 'postgresql')).toEqual({ ok: false, problems: [{ code: 'query_too_long', line: 1, column: 1 }] });
    expect(checkDatasetQuery(long, 'postgresql', { maxQueryLength: 100000 }).ok).toBe(true);
    expect(codes('DELETE FROM public.t WHERE a = 1', 'postgresql', { maxQueryLength: 10 })).toEqual(['query_too_long']);
    const atLimit = 'SELECT id FROM public.t';
    expect(checkDatasetQuery(atLimit, 'postgresql', { maxQueryLength: atLimit.length }).ok).toBe(true);
  });

  it('syntax the grammar of the dialect cannot read is refused as `not_parsed`', () => {
    expect(codes('SELECT * FROM public.t QUALIFY ROW_NUMBER() OVER (PARTITION BY a ORDER BY b) = 1', 'duckdb')).toEqual(['not_parsed']);
    expect(codes('SELECT * EXCLUDE (a) FROM public.t', 'duckdb')).toEqual(['not_parsed']);
    expect(checkDatasetQuery('SELECT * FROM shop.public.t QUALIFY ROW_NUMBER() OVER (PARTITION BY a ORDER BY b) = 1', 'snowflake').ok).toBe(true);
  });
});

describe('the table rules', () => {
  it('a table needs at least a schema', () => {
    expect(checkDatasetQuery('SELECT id FROM customers', 'postgresql')).toEqual({
      ok: false,
      problems: [{ code: 'unknown_table', line: 1, column: 16, table: 'customers' }],
    });
  });

  it('a bare name of a dataset of the model is refused, with the qualified table as suggestion', () => {
    const datasets = [
      { name: 'clients', source: 'shop.public.customers' },
      { name: 'orders', source: 'shop.sales.orders' },
    ];
    const check = checkDatasetQuery('SELECT o.id\nFROM orders o\nJOIN clients c ON c.id = o.client_id', 'postgresql', { sources: [SHOP], datasets });
    expect(check).toEqual({
      ok: false,
      problems: [
        { code: 'unknown_table', line: 2, column: 6, table: 'orders', suggestion: 'sales.orders' },
        { code: 'unknown_table', line: 3, column: 6, table: 'clients', suggestion: 'public.customers' },
      ],
    });
  });

  it('a query dataset of the model is no table either', () => {
    const datasets = [{ name: 'active_customers', source: 'SELECT id FROM public.customers WHERE active' }];
    expect(codes('SELECT id FROM active_customers', 'postgresql', { sources: [SHOP], datasets })).toEqual(['unknown_table']);
  });

  it('a table in no source of the model is refused', () => {
    expect(checkDatasetQuery('SELECT id FROM other.public.t', 'postgresql', { sources: [SHOP] }).problems).toEqual([
      { code: 'unknown_table', line: 1, column: 16, table: 'other.public.t' },
    ]);
    expect(checkDatasetQuery('SELECT id FROM SHOP.public.t', 'postgresql', { sources: [SHOP] }).ok).toBe(true);
    // Without sources the rule cannot be applied; the schema rule still is
    expect(checkDatasetQuery('SELECT id FROM other.public.t', 'postgresql').ok).toBe(true);
  });

  it('with several sources a table must say its database, and only the sources of the query count', () => {
    expect(codes('SELECT id FROM public.t', 'postgresql', { sources: [SHOP, OPS] })).toEqual(['unknown_table']);
    expect(checkDatasetQuery('SELECT id FROM ops.public.t', 'postgresql', { sources: [SHOP, OPS] }).ok).toBe(true);
    expect(codes('SELECT id FROM ops.public.t', 'postgresql', { sources: [SHOP, OPS], sourceKeys: ['shop-warehouse'] })).toEqual(['unknown_table']);
    expect(checkDatasetQuery('SELECT id FROM public.t', 'postgresql', { sources: [SHOP, OPS], sourceKeys: ['ops'] }).ok).toBe(true);
  });

  it.each([
    ['a file reader', "SELECT * FROM read_csv('s3://bucket/people.csv')", 'duckdb', 'read_csv'],
    ['read_parquet', "SELECT * FROM read_parquet('https://example.com/x.parquet') p", 'duckdb', 'read_parquet'],
    ['a quoted file name', "SELECT * FROM 'people.csv'", 'duckdb', 'people.csv'],
    ['FLATTEN', 'SELECT f.value FROM shop.public.t t, LATERAL FLATTEN(input => t.items) f', 'snowflake', 'FLATTEN'],
    ['TABLE(…)', 'SELECT * FROM TABLE(my_function(1))', 'snowflake', 'TABLE'],
    ['dblink-like functions', "SELECT * FROM json_to_recordset('[]') AS x(a int)", 'postgresql', 'json_to_recordset'],
  ] as Array<[string, string, SqlDialect, string]>)('%s in FROM is refused', (_what, sql, dialect, table) => {
    const check = checkDatasetQuery(sql, dialect, { sources: [SHOP] });
    expect(check.ok).toBe(false);
    expect(check.problems).toEqual([expect.objectContaining({ code: 'unknown_table', table })]);
  });

  it('generate_series, unnest and VALUES may stand in FROM', () => {
    expect(checkDatasetQuery('SELECT g FROM generate_series(1, 12) g', 'postgresql').ok).toBe(true);
    expect(checkDatasetQuery('SELECT t.id, u FROM public.t t CROSS JOIN unnest(ARRAY[1, 2]) u', 'postgresql').ok).toBe(true);
    expect(checkDatasetQuery('SELECT v.a FROM (VALUES (1), (2)) v', 'postgresql').ok).toBe(true);
  });

  it('a CTE that reads a later one names a table, not that CTE', () => {
    expect(codes('WITH a AS (SELECT * FROM b), b AS (SELECT 1 AS x) SELECT * FROM a', 'postgresql')).toEqual(['unknown_table']);
  });
});

describe('datasetQueryReads', () => {
  const reads = (sql: string, dialect: SqlDialect = 'postgresql', sources = [SHOP]) =>
    datasetQueryReads(sql, dialect, sources).map((r) => `${r.sourceKey}:${r.database}.${r.schema}.${r.table}`);

  it('lists the tables of joins, each once, with its source', () => {
    expect(datasetQueryReads('SELECT c.id FROM shop.public.customers c JOIN public.details d ON d.id = c.id LEFT JOIN PUBLIC.Customers again ON true', 'postgresql', [SHOP])).toEqual([
      { sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'customers' },
      { sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'details' },
    ]);
  });

  it('through subqueries, in FROM, in the select list and in WHERE', () => {
    expect(
      reads(
        'SELECT (SELECT max(x) FROM public.r) AS m FROM (SELECT * FROM public.a) a LEFT JOIN LATERAL (SELECT * FROM public.d) x ON true ' +
          'WHERE a.id IN (SELECT id FROM public.e) AND EXISTS (SELECT 1 FROM public.f)',
      ).sort(),
    ).toEqual(['a', 'd', 'e', 'f', 'r'].map((t) => `shop-warehouse:shop.public.${t}`));
  });

  it('through every branch of UNION ALL', () => {
    expect(reads('SELECT id FROM public.a UNION ALL SELECT id FROM public.b UNION ALL (SELECT id FROM public.c)')).toEqual(
      ['a', 'b', 'c'].map((t) => `shop-warehouse:shop.public.${t}`),
    );
  });

  it('through CTE bodies, and never a CTE name', () => {
    expect(reads('WITH x AS (SELECT * FROM public.a), y AS (SELECT * FROM x JOIN public.b ON true) SELECT * FROM y JOIN x ON true')).toEqual(
      ['a', 'b'].map((t) => `shop-warehouse:shop.public.${t}`),
    );
  });

  it('a CTE declared before a UNION is in scope in the later branches', () => {
    expect(reads('WITH x AS (SELECT id FROM public.a) SELECT id FROM x UNION ALL SELECT id FROM x UNION ALL SELECT id FROM public.z')).toEqual(
      ['a', 'z'].map((t) => `shop-warehouse:shop.public.${t}`),
    );
    expect(checkDatasetQuery('WITH x AS (SELECT id FROM public.a) SELECT id FROM x UNION ALL SELECT id FROM x', 'postgresql', { sources: [SHOP] }).ok).toBe(true);
  });

  it('a recursive CTE does not read itself', () => {
    const sql = 'WITH RECURSIVE tree AS (SELECT id, parent_id FROM public.nodes WHERE parent_id IS NULL UNION ALL SELECT n.id, n.parent_id FROM public.nodes n JOIN tree t ON t.id = n.parent_id) SELECT * FROM tree';
    expect(reads(sql)).toEqual(['shop-warehouse:shop.public.nodes']);
    expect(checkDatasetQuery(sql, 'postgresql', { sources: [SHOP] }).ok).toBe(true);
  });

  it('a schema-qualified table named like a CTE is the table', () => {
    expect(reads('WITH orders AS (SELECT 1 AS id) SELECT * FROM orders JOIN public.orders o ON true')).toEqual(['shop-warehouse:shop.public.orders']);
  });

  it('a column reference with dots is no table', () => {
    expect(reads('SELECT t.a, public.t.b FROM public.t t')).toEqual(['shop-warehouse:shop.public.t']);
  });

  it.each([
    ['snowflake', 'SELECT * FROM SHOP.PUBLIC.ORDERS o JOIN "shop"."public"."Order Lines" l ON l.id = o.id', ['SHOP.PUBLIC.ORDERS', 'shop.public.Order Lines']],
    ['mysql', 'SELECT * FROM `sales`.`orders`', ['shop.sales.orders']],
    ['sqlserver', 'SELECT TOP 5 * FROM [shop].[dbo].[orders]', ['shop.dbo.orders']],
    ['databricks', 'SELECT * FROM shop.sales.orders', ['shop.sales.orders']],
    ['duckdb', 'SELECT * FROM main.orders', ['shop.main.orders']],
  ] as Array<[SqlDialect, string, string[]]>)('%s names', (dialect, sql, tables) => {
    expect(reads(sql, dialect)).toEqual(tables.map((t) => `shop-warehouse:${t}`));
  });

  it('a source of every database takes the database the query names', () => {
    const all: SourceRef = { key: 'wh', connectionId: 'c', databaseName: null };
    expect(datasetQueryReads('SELECT 1 FROM a.s.t JOIN s.u ON true', 'snowflake', [all])).toEqual([
      { sourceKey: 'wh', database: 'a', schema: 's', table: 't' },
      { sourceKey: 'wh', database: null, schema: 's', table: 'u' },
    ]);
  });

  it('is empty for a query that is refused before its tables are known, and leaves out a table that breaks a rule', () => {
    expect(reads('DELETE FROM public.a')).toEqual([]);
    expect(reads('SELECT FROM WHERE')).toEqual([]);
    expect(reads('SELECT 1 FROM public.a JOIN other.public.b ON true JOIN c ON true')).toEqual(['shop-warehouse:shop.public.a']);
    expect(analyzeDatasetQuery('SELECT 1 FROM public.a JOIN c ON true', 'postgresql', { sources: [SHOP] })).toMatchObject({ ok: false, reads: [{ table: 'a' }] });
  });
});

describe('datasetRelationSql', () => {
  const table = { name: 'orders', source: 'shop.public.orders' };
  const query = (source: string) => ({ name: 'customers', source });

  it('a table dataset is its quoted table with the alias', () => {
    expect(datasetRelationSql(table, 'postgresql', 't')).toBe('"public"."orders" AS t');
    expect(datasetRelationSql(table, 'snowflake', 't')).toBe('"shop"."public"."orders" AS t');
    expect(datasetRelationSql(table, 'duckdb', 't')).toBe('"orders" AS t');
    expect(datasetRelationSql({ name: 'o', source: 'public.orders' }, 'snowflake', 't', [{ key: 'k', connectionId: 'c', databaseName: 'SHOP' }])).toBe('"SHOP"."public"."orders" AS t');
    expect(datasetRelationSql({ name: 'o', source: 'public."a ""b"" c"' }, 'postgresql', 't')).toBe('"public"."a ""b"" c" AS t');
  });

  it('a query dataset is its query in brackets, on lines of its own', () => {
    expect(datasetRelationSql(query('SELECT id FROM public.customers'), 'postgresql', 'q')).toBe('(\nSELECT id FROM public.customers\n) AS q');
  });

  it('a trailing comment cannot swallow the bracket, and the trailing semicolon is removed by token', () => {
    expect(datasetRelationSql(query('SELECT id FROM public.customers; -- the end'), 'postgresql', 'q')).toBe('(\nSELECT id FROM public.customers -- the end\n) AS q');
    expect(datasetRelationSql(query("SELECT ';' AS semi FROM public.customers ;\n"), 'postgresql', 'q')).toBe("(\nSELECT ';' AS semi FROM public.customers\n) AS q");
    expect(datasetQueryBody('SELECT 1 ;; /* a */ ; -- b', 'postgresql')).toBe('SELECT 1  /* a */  -- b');
  });

  it('a query that starts with WITH stays as written', () => {
    expect(datasetRelationSql(query('WITH x AS (SELECT 1 AS id) SELECT id FROM x'), 'snowflake', 'q')).toBe('(\nWITH x AS (SELECT 1 AS id) SELECT id FROM x\n) AS q');
  });

  it('a plain alias is written without quotes, any other in the quotes of the dialect', () => {
    expect(relationAlias('customers', 'snowflake')).toBe('customers');
    expect(relationAlias('Active Customers', 'snowflake')).toBe('"Active Customers"');
    expect(relationAlias('a"b', 'postgresql')).toBe('"a""b"');
    expect(relationAlias('my-set', 'mysql')).toBe('`my-set`');
    expect(relationAlias('my set', 'sqlserver')).toBe('[my set]');
    expect(datasetRelationSql(query('SELECT 1 AS id'), 'postgresql', 'Active Customers')).toBe('(\nSELECT 1 AS id\n) AS "Active Customers"');
  });

  it('refuses what it cannot name', () => {
    expect(() => datasetRelationSql({ name: 'x', source: 'orders' }, 'postgresql', 't')).toThrow(DatasetRelationError);
    expect(() => datasetRelationSql(query("SELECT 'open"), 'postgresql', 'q')).toThrow(DatasetRelationError);
    expect(() => datasetRelationSql(query('SELECT 1; SELECT 2'), 'postgresql', 'q')).toThrow(DatasetRelationError);
    try {
      datasetRelationSql(query('SELECT secret; SELECT 2'), 'postgresql', 'q');
    } catch (err) {
      expect((err as Error).message).not.toContain('secret');
    }
  });

  it('datasetCteSql is the CTE of a query dataset, and nothing for a table dataset', () => {
    expect(datasetCteSql(query('SELECT id FROM public.customers;'), 'postgresql', 'customers')).toBe('customers AS (\nSELECT id FROM public.customers\n)');
    expect(datasetCteSql(table, 'postgresql', 'orders')).toBeNull();
  });
});

// ─── Review of #668: attempts to get past the rules ──────────────────────────

describe('checkDatasetQuery: attempts that are refused', () => {
  it.each([
    ['VACUUM', 'VACUUM public.t', 'postgresql', 'writes_data'],
    ['LOCK TABLE', 'LOCK TABLE public.t', 'postgresql', 'not_a_select'],
    ['PREPARE', 'PREPARE p AS SELECT 1', 'postgresql', 'not_a_select'],
    ['DO', 'DO $$ BEGIN END $$', 'postgresql', 'not_a_select'],
    ['ATTACH', "ATTACH 'x.db' AS x", 'duckdb', 'writes_data'],
    ['INSTALL', 'INSTALL httpfs', 'duckdb', 'writes_data'],
    ['LOAD', 'LOAD httpfs', 'duckdb', 'not_a_select'],
    ['LOAD after a SELECT', 'SELECT 1; LOAD httpfs', 'duckdb', 'multiple_statements'],
    ['COPY … TO (reported as no SELECT: a word before a bracket reads as a call)', "COPY (SELECT 1) TO 'x.csv'", 'duckdb', 'not_a_select'],
    ['EXPLAIN ANALYZE', 'EXPLAIN ANALYZE SELECT 1 FROM public.t', 'postgresql', 'not_a_select'],
    ['a leading semicolon', ';SELECT a FROM s.t', 'postgresql', 'multiple_statements'],
    ['a line separator before a second statement', 'SELECT a FROM s.t\u2028; DROP TABLE s.t', 'postgresql', 'multiple_statements'],
    ['a NUL before a second statement', 'SELECT a FROM s.t\u0000; DROP TABLE s.t', 'postgresql', 'multiple_statements'],
    ['a comment inside FOR UPDATE', 'SELECT a FROM s.t FOR/**/UPDATE', 'postgresql', 'locks_rows'],
    ['mixed case FOR UPDATE', 'SELECT a FROM s.t fOr\nuPdAtE', 'postgresql', 'locks_rows'],
    ['SKIP LOCKED', 'SELECT a FROM s.t FOR UPDATE OF t SKIP LOCKED', 'postgresql', 'locks_rows'],
    ['an E literal that closes early', "SELECT a FROM s.t WHERE a = E'\\'' ; DROP TABLE s.t --'", 'postgresql', 'multiple_statements'],
    ['a backslash that PostgreSQL does not escape', "SELECT a FROM s.t WHERE a = '\\'; DELETE FROM s.t --'", 'postgresql', 'multiple_statements'],
    ['a delete after a block comment', 'SELECT a FROM s.t /* x */ ; DELETE FROM s.t', 'postgresql', 'writes_data'],
    ['a delete after a line comment', '-- note\nDELETE FROM s.t', 'postgresql', 'writes_data'],
    ['a second CTE that writes', 'WITH a AS (SELECT 1 AS x), b AS (UPDATE s.t SET a = 1 RETURNING a) SELECT * FROM a', 'postgresql', 'writes_data'],
    ['a write in a nested CTE', 'SELECT * FROM (WITH d AS (DELETE FROM s.t RETURNING a) SELECT a FROM d) q', 'postgresql', 'writes_data'],
    ['TABLE as a subquery', 'SELECT * FROM (TABLE secrets) q', 'postgresql', 'not_parsed'],
    ['UNION TABLE', 'SELECT a FROM public.t UNION TABLE secrets', 'postgresql', 'not_parsed'],
    ['a second SELECT with no separator', 'SELECT a FROM dbo.t SELECT b FROM dbo.u', 'sqlserver', 'not_parsed'],
    ['EXEC after a SELECT', "SELECT a FROM dbo.t EXEC('x')", 'sqlserver', 'writes_data'],
  ] as Array<[string, string, SqlDialect, string]>)('%s', (_what, sql, dialect, code) => {
    expect(codes(sql, dialect)).toContain(code);
  });

  it('a write or a lock behind a dollar tag with a non-ASCII letter does not parse', () => {
    for (const sql of ["SELECT $é$'$é$ AS a INTO public.copy FROM public.t --'", "SELECT $é$'$é$ AS a FROM public.t FOR UPDATE --'"]) {
      expect(checkDatasetQuery(sql, 'postgresql').ok).toBe(false);
    }
  });

  it('a very deeply nested statement is refused, not thrown', () => {
    const sql = `SELECT ${'('.repeat(5000)}1${')'.repeat(5000)} FROM s.t`;
    expect(codes(sql, 'postgresql')).toEqual(['not_parsed']);
  });
});

describe('the table rules: places a table can hide', () => {
  it.each([
    ['ORDER BY and LIMIT', 'SELECT 1 FROM public.t ORDER BY (SELECT 1 FROM secrets) LIMIT (SELECT 1 FROM secrets)'],
    ['DISTINCT ON', 'SELECT DISTINCT ON ((SELECT v FROM secrets)) a FROM public.t'],
    ['a WINDOW clause', 'SELECT * FROM public.t WINDOW w AS (ORDER BY (SELECT v FROM secrets))'],
    ['CASE … EXISTS', 'SELECT CASE WHEN EXISTS (SELECT 1 FROM secrets) THEN 1 END FROM public.t'],
    ['ARRAY(…)', 'SELECT array(SELECT v FROM secrets) FROM public.t'],
    ['coalesce of a subquery', 'SELECT coalesce((SELECT max(v) FROM secrets), 0) FROM public.t'],
    ['a LATERAL join', 'SELECT * FROM public.t JOIN LATERAL (SELECT * FROM secrets) s ON true'],
    ['a bracketed join', 'SELECT * FROM (public.t JOIN secrets ON true)'],
    ['ONLY', 'SELECT * FROM public.t, ONLY secrets'],
    ['a dollar tag with a non-ASCII letter', "SELECT $é$'$é$, (SELECT v FROM secrets) AS leak FROM public.t --'"],
  ])('%s', (_what, sql) => {
    expect(codes(sql, 'postgresql', { sources: [SHOP] })).toContain('unknown_table');
  });

  it.each(["SELECT * FROM IDENTIFIER('shop.public.t')", 'SELECT * FROM @stage'])('Snowflake %s is no table', (sql) => {
    expect(codes(sql, 'snowflake', { sources: [SHOP] })).toEqual(['unknown_table']);
  });

  it('a qualified table with the name of a dataset is the table', () => {
    const datasets = [{ name: 'orders', source: 'shop.sales.orders' }];
    expect(checkDatasetQuery('SELECT 1 FROM public.orders', 'postgresql', { sources: [SHOP], datasets }).ok).toBe(true);
  });

  it('a CTE that shadows a bare name inside its own body still names a table there', () => {
    expect(codes('WITH t AS (SELECT * FROM t) SELECT * FROM t', 'postgresql')).toEqual(['unknown_table']);
  });
});

/**
 * KNOWN FAILURES found by the review of #668. Each case is a way past the
 * rules; the expectation is what the rules of the design (sections 9 and 10)
 * require. They fail until `dataset-query.ts` (or the shared tokenizer) is fixed.
 */
describe('review of #668: ways past the rules', () => {
  it.each([
    ['SELECT "pg_terminate_backend"(1) FROM public.t', 'postgresql'],
    ["SELECT pg_catalog.\"set_config\"('a', 'b', false) FROM public.t", 'postgresql'],
    ['SELECT "pg_read_file"(\'x\') FROM public.t', 'duckdb'],
    ['SELECT `sleep`(10) FROM s.t', 'mysql'],
    ['SELECT [sleep](10) FROM s.t', 'sqlserver'],
  ] as Array<[string, SqlDialect]>)('a denied function with a quoted name: %s (%s)', (sql, dialect) => {
    expect(codes(sql, dialect)).toContain('writes_data');
  });

  it.each(['postgresql', 'duckdb'] as SqlDialect[])('%s: a denied function behind a dollar tag with a non-ASCII letter', (dialect) => {
    const sql = "SELECT $é$'$é$ AS a, pg_terminate_backend(1) AS b FROM public.t --'";
    expect(checkDatasetQuery(sql, dialect).ok).toBe(false);
  });

  it.each([
    'SELECT a FROM s.t WHERE 1=1--SLEEP(10)',
    "SELECT a FROM s.t WHERE 1--1 INTO OUTFILE '/tmp/x'",
    'SELECT a FROM s.t WHERE 1--1 FOR UPDATE',
    "SELECT a --(SELECT load_file('/etc/passwd'))\nFROM s.t",
    "SELECT 1.e0INTO OUTFILE '/tmp/x' FROM s.t",
  ])('MySQL reads `--` without a space, and `1.e0INTO`, as code: %s', (sql) => {
    expect(checkDatasetQuery(sql, 'mysql').ok).toBe(false);
  });

  it.each([
    ['a quoted CTE name does not cover another letter case', 'WITH "Secrets" AS (SELECT 1 AS a) SELECT * FROM secrets', 'postgresql'],
    ['Snowflake folds up, so a lower-case quoted CTE does not cover the bare name', 'WITH "secrets" AS (SELECT 1 AS a) SELECT * FROM secrets', 'snowflake'],
    ['a WITH in brackets ends at its bracket', '(WITH secrets AS (SELECT 1 AS a) SELECT * FROM secrets) UNION ALL SELECT * FROM secrets', 'postgresql'],
  ] as Array<[string, string, SqlDialect]>)('%s', (_what, sql, dialect) => {
    expect(codes(sql, dialect, { sources: [SHOP] })).toContain('unknown_table');
  });

  it.each([
    'SELECT * FROM "s3://bucket/secret".parquet',
    'SELECT * FROM "https://example.com/x".csv',
    "SELECT * FROM 's3://bucket/secret'.parquet",
  ])('DuckDB joins the parts of a name to a path: %s', (sql) => {
    expect(codes(sql, 'duckdb', { sources: [SHOP] })).toContain('unknown_table');
  });

  it.each(['SHUTDOWN', 'CHECKPOINT', 'RECONFIGURE', 'REVERT', 'DBCC'])('SQL Server: %s after a SELECT is a second statement, not an alias', (word) => {
    expect(checkDatasetQuery(`SELECT a FROM dbo.t ${word}`, 'sqlserver').ok).toBe(false);
  });

  it('Snowflake: a system function that sends mail', () => {
    expect(codes("SELECT SYSTEM$SEND_EMAIL('n', 'a@example.com', 's', 'b') FROM s.t", 'snowflake')).toContain('writes_data');
  });

  it.each(['order', 'user', 'group'])('a dataset named %s gets an alias SQL can read', (name) => {
    expect(relationAlias(name, 'postgresql')).toBe(`"${name}"`);
  });
});

// ─── #668: the denied functions and the lexical rules behind them ────────────

describe('denied functions, by family', () => {
  const DENIED: Array<[string, string, SqlDialect]> = [
    // PostgreSQL: time, sequences, locks, messages, sessions
    ['pg_sleep', 'pg_sleep(10)', 'postgresql'],
    ['pg_sleep_for', "pg_sleep_for('5 minutes')", 'postgresql'],
    ['pg_sleep_until', "pg_sleep_until('tomorrow')", 'postgresql'],
    ['nextval', "nextval('public.s')", 'postgresql'],
    ['setval', "setval('public.s', 1)", 'postgresql'],
    ['pg_advisory_lock', 'pg_advisory_lock(1)', 'postgresql'],
    ['pg_advisory_xact_lock_shared', 'pg_advisory_xact_lock_shared(1)', 'postgresql'],
    ['pg_try_advisory_lock', 'pg_try_advisory_lock(1)', 'postgresql'],
    ['pg_advisory_unlock_all', 'pg_advisory_unlock_all()', 'postgresql'],
    ['pg_notify', "pg_notify('c', 'x')", 'postgresql'],
    ['pg_logical_emit_message', "pg_logical_emit_message(true, 'p', 'x')", 'postgresql'],
    ['set_config', "set_config('a', 'b', false)", 'postgresql'],
    ['pg_terminate_backend', 'pg_terminate_backend(1)', 'postgresql'],
    ['pg_cancel_backend', 'pg_cancel_backend(1)', 'postgresql'],
    ['pg_reload_conf', 'pg_reload_conf()', 'postgresql'],
    // PostgreSQL: SQL given as text, other servers
    ['query_to_xml', "query_to_xml('select 1', true, true, '')", 'postgresql'],
    ['query_to_xml_and_xmlschema', "query_to_xml_and_xmlschema('select 1', true, true, '')", 'postgresql'],
    ['table_to_xml', "table_to_xml('public.t', true, true, '')", 'postgresql'],
    ['cursor_to_xml', "cursor_to_xml('c', 1, true, true, '')", 'postgresql'],
    ['database_to_xml', "database_to_xml(true, true, '')", 'postgresql'],
    ['schema_to_xmlschema', "schema_to_xmlschema('public', true, true, '')", 'postgresql'],
    ['dblink', "dblink('host=x', 'select 1')", 'postgresql'],
    ['dblink_exec', "dblink_exec('host=x', 'drop table t')", 'postgresql'],
    ['dblink_connect', "dblink_connect('host=x')", 'postgresql'],
    // PostgreSQL: server files and large objects
    ['pg_read_file', "pg_read_file('x')", 'postgresql'],
    ['pg_read_binary_file', "pg_read_binary_file('x')", 'postgresql'],
    ['pg_read_server_files (prefix)', "pg_read_server_files('x')", 'postgresql'],
    ['pg_ls_dir', "pg_ls_dir('.')", 'postgresql'],
    ['pg_ls_logdir', 'pg_ls_logdir()', 'postgresql'],
    ['pg_stat_file', "pg_stat_file('x')", 'postgresql'],
    ['lo_import', "lo_import('/etc/passwd')", 'postgresql'],
    ['lo_export', "lo_export(1, '/tmp/x')", 'postgresql'],
    ['lo_from_bytea', "lo_from_bytea(0, 'x')", 'postgresql'],
    // The same names on DuckDB, which follows PostgreSQL
    ['pg_sleep on DuckDB', 'pg_sleep(10)', 'duckdb'],
    // MySQL
    ['sleep', 'sleep(10)', 'mysql'],
    ['benchmark', 'benchmark(1000000, md5(1))', 'mysql'],
    ['get_lock', "get_lock('a', 10)", 'mysql'],
    ['release_lock', "release_lock('a')", 'mysql'],
    ['load_file', "load_file('/etc/passwd')", 'mysql'],
    // Snowflake: the whole SYSTEM$ family
    ['SYSTEM$CANCEL_QUERY', "SYSTEM$CANCEL_QUERY('id')", 'snowflake'],
    ['SYSTEM$WAIT', 'SYSTEM$WAIT(60)', 'snowflake'],
    ['SYSTEM$TASK_RUNTIME_INFO', "system$task_runtime_info('x')", 'snowflake'],
  ];

  it.each(DENIED)('%s is refused bare, in another letter case and behind a schema', (_name, call, dialect) => {
    const mixed = call.replace(/^[a-z_$]+/i, (name) => [...name].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join(''));
    for (const text of [call, mixed, `pg_catalog.${call}`, `pg_catalog . ${call.replace('(', ' /* c */ (')}`]) {
      const sql = `SELECT ${text} AS x FROM public.t`;
      expect(codes(sql, dialect)).toContain('writes_data');
      expect(() => validateReadOnly(sql, { dialect })).toThrow(/read-only/);
    }
  });

  it.each(DENIED.filter(([, , dialect]) => dialect !== 'snowflake'))('%s is refused with its name in quotes', (_name, call, dialect) => {
    const [open, close] = dialect === 'mysql' ? ['`', '`'] : ['"', '"'];
    const sql = `SELECT ${call.replace(/^[a-z_$]+/i, (name) => `${open}${name}${close}`)} AS x FROM public.t`;
    expect(codes(sql, dialect)).toContain('writes_data');
    expect(() => validateReadOnly(sql, { dialect })).toThrow(/read-only: statement type not allowed \(function /);
  });

  it('the refusal names the function, never the SQL', () => {
    expect(() => validateReadOnly('SELECT "Pg_Sleep"(1), secret FROM public.t', { dialect: 'postgresql' })).toThrow('read-only: statement type not allowed (function PG_SLEEP)');
  });

  it.each([
    ['a column or an alias with such a name', 'SELECT sleep, t.nextval, lo_x AS setval FROM public.t t', 'postgresql'],
    ['functions that only read', 'SELECT currval, txid_current(), now(), lower(a), pg_typeof(a) FROM public.t', 'postgresql'],
    ['a name that only starts alike', 'SELECT sleepy(1), dblinks.a, system_user FROM public.dblinks', 'postgresql'],
    ['the name in a literal', "SELECT 'pg_sleep(1)' AS a FROM public.t", 'postgresql'],
  ] as Array<[string, string, SqlDialect]>)('still allowed: %s', (_what, sql, dialect) => {
    expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
    expect(codes(sql, dialect)).not.toContain('writes_data');
  });

  it('a U&"…" identifier, whose escapes could spell any name, is refused', () => {
    const sql = 'SELECT U&"pg\\005fsleep"(1) FROM public.t';
    expect(checkDatasetQuery(sql, 'postgresql').ok).toBe(false);
    expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).toThrow(/read-only/);
    expect(() => validateReadOnly('SELECT a FROM public.t WHERE u & "b" = 1', { dialect: 'postgresql' })).not.toThrow();
  });
});

describe('lexical rules of #668', () => {
  it.each(['/*! , sleep(1) */', '/*!50000 , sleep(1) */', '/*M! , sleep(1) */', '/*m!100100 , sleep(1) */'])('MySQL and MariaDB executable comment %s', (comment) => {
    const sql = `SELECT a ${comment} FROM s.t`;
    expect(codes(sql, 'mysql')).toEqual(['not_parsed']);
    expect(() => validateReadOnly(sql, { dialect: 'mysql' })).toThrow('read-only: statement type not allowed (executable comment)');
  });

  it.each(['SELECT a FROM s.t -- DROP TABLE x', 'SELECT a -- DROP\nFROM s.t', 'SELECT a --\tx\nFROM s.t', 'SELECT a FROM s.t --'])('MySQL: `--` before a space is still a comment: %s', (sql) => {
    expect(checkDatasetQuery(sql, 'mysql').ok).toBe(true);
    expect(() => validateReadOnly(sql, { dialect: 'mysql' })).not.toThrow();
  });

  it('MySQL: `--` before a character engines disagree on is not guessed', () => {
    for (const sql of ['SELECT a --\u00a0x\nFROM s.t', 'SELECT a --\u0001x\nFROM s.t']) {
      expect(() => validateReadOnly(sql, { dialect: 'mysql' })).toThrow('read-only: statement type not allowed (ambiguous comment)');
      expect(codes(sql, 'mysql')).toEqual(['not_parsed']);
    }
  });

  it('other dialects keep `--` as a comment whatever follows it', () => {
    for (const dialect of ['postgresql', 'snowflake', 'duckdb', 'sqlserver', 'databricks'] as SqlDialect[]) {
      expect(() => validateReadOnly('SELECT a FROM s.t --INTO x', { dialect })).not.toThrow();
    }
    // An unknown engine is checked both ways
    expect(() => validateReadOnly('SELECT a FROM s.t WHERE 1--1 INTO x', { dialect: 'generic' })).toThrow('read-only: statement type not allowed (INTO)');
  });

  it.each([
    ['1.e0INTO', "SELECT 1.e0INTO OUTFILE '/tmp/x' FROM s.t"],
    ['1INTO', "SELECT 1INTO OUTFILE '/tmp/x' FROM s.t"],
    ['1e5INTO', "SELECT 1e5INTO OUTFILE '/tmp/x' FROM s.t"],
    ['0x1FINTO', "SELECT 0x1FINTO OUTFILE '/tmp/x' FROM s.t"],
    ['.5FOR UPDATE', 'SELECT .5FOR UPDATE'],
  ])('a keyword does not hide in a number: %s', (_what, sql) => {
    for (const dialect of DIALECTS) expect(() => validateReadOnly(sql, { dialect })).toThrow(/read-only/);
  });

  it('numbers still read as numbers', () => {
    const sql = 'SELECT 1e5 AS a, 0x1F AS b, 1.5e-3 AS c, .5 AS d, 1_000 AS e, 12.50 AS f FROM s.t';
    for (const dialect of DIALECTS) expect(() => validateReadOnly(sql, { dialect })).not.toThrow();
    expect(checkDatasetQuery('SELECT 1e5 AS a, 1.5e-3 AS c, .5 AS d, 12.50 AS f FROM s.t', 'postgresql').ok).toBe(true);
  });

  it.each(['$tag$', '$é$', '$_ñ1$', '$$'])('a dollar-quoted string with the tag %s hides nothing after it', (tag) => {
    const sql = `SELECT ${tag}'${tag} AS a, pg_terminate_backend(1) AS b FROM public.t --'`;
    for (const dialect of ['postgresql', 'duckdb'] as SqlDialect[]) {
      expect(codes(sql, dialect)).toContain('writes_data');
      expect(() => validateReadOnly(sql, { dialect })).toThrow(/function PG_TERMINATE_BACKEND/);
    }
  });

  it.each([
    'EXEC', 'EXECUTE', 'USE', 'KILL', 'BACKUP', 'RESTORE', 'WAITFOR', 'SHUTDOWN', 'CHECKPOINT', 'RECONFIGURE', 'REVERT', 'DBCC', 'SET', 'DECLARE', 'DENY',
  ])('SQL Server: %s after a SELECT is refused, also before a bracket', (word) => {
    for (const sql of [`SELECT a FROM dbo.t ${word} x`, `SELECT a FROM dbo.t ${word.toLowerCase()}('x')`]) {
      expect(codes(sql, 'sqlserver')).toContain('writes_data');
      expect(() => validateReadOnly(sql, { dialect: 'sqlserver' })).toThrow(`read-only: statement type not allowed (${word})`);
    }
  });

  it('SQL Server: such a word as a bracketed or qualified column, and elsewhere as a name, is allowed', () => {
    expect(checkDatasetQuery('SELECT t.[set], t.[use], t.backup FROM dbo.t t ORDER BY 1 OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY', 'sqlserver').ok).toBe(true);
    expect(checkDatasetQuery('SELECT checkpoint, backup FROM public.t', 'postgresql').ok).toBe(true);
  });
});

describe('the table rules: CTE names and file names (#668)', () => {
  const reads = (sql: string, dialect: SqlDialect) => analyzeDatasetQuery(sql, dialect, { sources: [SHOP] });

  it.each([
    ['PostgreSQL folds bare names to lower case', 'WITH Recent AS (SELECT a FROM public.t) SELECT * FROM RECENT', 'postgresql'],
    ['PostgreSQL: a quoted lower-case name is the bare name', 'WITH "recent" AS (SELECT a FROM public.t) SELECT * FROM Recent', 'postgresql'],
    ['Snowflake folds bare names to upper case', 'WITH recent AS (SELECT a FROM public.t) SELECT * FROM Recent', 'snowflake'],
    ['Snowflake: a quoted upper-case name is the bare name', 'WITH "RECENT" AS (SELECT a FROM public.t) SELECT * FROM recent', 'snowflake'],
    ['DuckDB ignores case, quoted or not', 'WITH "Recent" AS (SELECT a FROM public.t) SELECT * FROM recent', 'duckdb'],
    ['a quoted name used as written', 'WITH "My Set" AS (SELECT a FROM public.t) SELECT * FROM "My Set"', 'postgresql'],
    ['a WITH outside brackets covers every branch', 'WITH r AS (SELECT a FROM public.t) SELECT * FROM r UNION ALL SELECT * FROM r', 'postgresql'],
    ['a WITH in brackets covers its own query', '(WITH r AS (SELECT a FROM public.t) SELECT * FROM r) UNION ALL SELECT a FROM public.u', 'postgresql'],
  ] as Array<[string, string, SqlDialect]>)('a CTE name is no table: %s', (_what, sql, dialect) => {
    expect(reads(sql, dialect).problems).toEqual([]);
  });

  it.each([
    ['PostgreSQL: a quoted mixed-case CTE and the bare name', 'WITH "Recent" AS (SELECT a FROM public.t) SELECT * FROM Recent', 'postgresql', 'Recent'],
    ['Snowflake: a quoted mixed-case table and the bare CTE', 'WITH Recent AS (SELECT a FROM public.t) SELECT * FROM "Recent"', 'snowflake', 'Recent'],
    ['MySQL and SQL Server may tell letter cases apart', 'WITH Recent AS (SELECT a FROM public.t) SELECT * FROM recent', 'mysql', 'recent'],
    ['a WITH in a subquery ends at its bracket', 'SELECT * FROM (WITH r AS (SELECT a FROM public.t) SELECT * FROM r) q, r', 'postgresql', 'r'],
  ] as Array<[string, string, SqlDialect, string]>)('a name the CTE does not cover is a table: %s', (_what, sql, dialect, table) => {
    expect(reads(sql, dialect).problems).toMatchObject([{ code: 'unknown_table', table }]);
  });

  it('a name written both bare and quoted, which the engine reads as two names, is covered by no CTE', () => {
    const sql = 'WITH "Recent" AS (SELECT a FROM public.t), x AS (SELECT * FROM Recent) SELECT * FROM "Recent"';
    expect(codes(sql, 'postgresql', { sources: [SHOP] })).toEqual(['unknown_table', 'unknown_table']);
  });

  it.each([
    ['"s3://bucket/secret".parquet', 's3://bucket/secret.parquet'],
    ['"https://example.com/x".csv', 'https://example.com/x.csv'],
    ["'s3://bucket/secret'.parquet", 's3://bucket/secret.parquet'],
    ['"dir/file".csv', 'dir/file.csv'],
    ['"..\\secret".csv', '..\\secret.csv'],
    ['shop."data/x".parquet', 'shop.data/x.parquet'],
    ["'data'.'x'", 'data.x'],
  ])('a name that reads as a file is no table: FROM %s', (from, table) => {
    for (const dialect of ['duckdb', 'postgresql'] as SqlDialect[]) {
      const analysis = reads(`SELECT * FROM ${from}`, dialect);
      expect(analysis.problems).toEqual([{ code: 'unknown_table', line: 1, column: 15, table }]);
      expect(analysis.reads).toEqual([]);
    }
  });

  it('a literal elsewhere with the name of a schema, or with a path in it, changes nothing', () => {
    expect(reads("SELECT * FROM public.t WHERE a = 'public' AND b = 's3://bucket/x'", 'duckdb')).toMatchObject({ ok: true, reads: [{ schema: 'public', table: 't' }] });
  });
});

describe('relationAlias: reserved words (#668)', () => {
  it.each([
    ['order', 'postgresql', '"order"'],
    ['Order', 'postgresql', '"Order"'],
    ['user', 'duckdb', '"user"'],
    ['group', 'snowflake', '"group"'],
    ['table', 'mysql', '`table`'],
    ['key', 'mysql', '`key`'],
    ['user', 'sqlserver', '[user]'],
    ['select', 'databricks', '`select`'],
  ] as Array<[string, SqlDialect, string]>)('%s on %s is quoted', (name, dialect, expected) => {
    expect(relationAlias(name, dialect)).toBe(expected);
  });

  it('Snowflake quotes only what Snowflake reserves, so every other name still folds', () => {
    expect(relationAlias('user', 'snowflake')).toBe('user');
    expect(relationAlias('orders', 'snowflake')).toBe('orders');
  });

  it('a dataset named like a reserved word gives SQL that parses', () => {
    const dataset = { name: 'order', source: 'SELECT id FROM public.orders' };
    expect(datasetRelationSql(dataset, 'postgresql', 'order')).toBe('(\nSELECT id FROM public.orders\n) AS "order"');
    expect(datasetCteSql(dataset, 'postgresql', 'order')).toBe('"order" AS (\nSELECT id FROM public.orders\n)');
  });
});

describe('datasetQueryNameMatch: a name of a query against a name of the catalog (#671)', () => {
  const same = (sql: string, dialect: SqlDialect, written: string, actual: string) => datasetQueryNameMatch(sql, dialect)(written, actual);

  it('PostgreSQL folds a bare name to lower case and keeps a quoted one', () => {
    expect(same('SELECT 1 FROM public.Customers', 'postgresql', 'Customers', 'customers')).toBe(true);
    expect(same('SELECT 1 FROM public.Customers', 'postgresql', 'Customers', 'Customers')).toBe(false);
    expect(same('SELECT 1 FROM public."Customers"', 'postgresql', 'Customers', 'customers')).toBe(false);
    expect(same('SELECT 1 FROM public."Customers"', 'postgresql', 'Customers', 'Customers')).toBe(true);
  });

  it('Snowflake folds a bare name to upper case and keeps a quoted one', () => {
    expect(same('SELECT 1 FROM public.customers', 'snowflake', 'customers', 'CUSTOMERS')).toBe(true);
    expect(same('SELECT 1 FROM public."customers"', 'snowflake', 'customers', 'CUSTOMERS')).toBe(false);
  });

  it('a name written both bare and quoted matches either reading', () => {
    const sql = 'SELECT 1 FROM public."Orders" a JOIN public.Orders b ON a.id = b.id';
    expect(same(sql, 'postgresql', 'Orders', 'Orders')).toBe(true);
    expect(same(sql, 'postgresql', 'Orders', 'orders')).toBe(true);
    expect(same(sql, 'postgresql', 'Orders', 'ORDERS')).toBe(false);
  });

  it.each<SqlDialect>(['duckdb', 'databricks', 'mysql', 'sqlserver'])('%s: letter case is ignored', (dialect) => {
    expect(same('SELECT 1 FROM main.Customers', dialect, 'Customers', 'customers')).toBe(true);
    expect(same('SELECT 1 FROM main.Customers', dialect, 'Customers', 'clients')).toBe(false);
  });

  it('a name the text does not hold, or a text with no tokens, is compared without letter case', () => {
    expect(same('SELECT 1', 'postgresql', 'Customers', 'customers')).toBe(true);
    expect(same("SELECT 'unclosed", 'postgresql', 'Customers', 'customers')).toBe(true);
  });
});

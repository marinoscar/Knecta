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

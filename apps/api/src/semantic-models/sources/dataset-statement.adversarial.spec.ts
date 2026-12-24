/**
 * #674, adversarial: the CTE that is put in front of a statement over a query
 * dataset. Whatever a model or a person writes, the statement is either sent
 * with the dataset's query as one read-only statement, or refused; it is never
 * sent bare, where the engine would look for a table of the dataset's name.
 * The same cases against a real PostgreSQL are in
 * test/dataset-query-data-agent.pg-adversarial.integration.spec.ts; the DuckDB
 * cases here run on an in-memory DuckDB.
 */
import * as duckdb from 'duckdb';
import { statementErrorPlace } from '../../connections/drivers/query-helpers';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { QUERY_DATASET_FAILS, QueryDatasets, type ExpandedStatement } from './dataset-statement';
import { withQueryDatasets } from './dataset-statement-discovery';

const QUERY = `SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.name <> 'QDS_MARKER'`;
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' }];
const TARGET = { connectionId: 'c1', databaseName: 'shop' };
/**
 * The tables the statements below read beside the query dataset. A statement of a model with a query dataset reads
 * datasets only (`TABLE_NOT_A_DATASET`), so they are table datasets of every model here.
 */
const TABLES: Array<[string, string]> = [
  ['t_rows', 'shop.public.t'],
  ['sales_rows', 'shop.public.sales'],
];
const modelOf = (datasets: Array<[string, string]>) => ({
  semantic_model: [{ name: 'shop', datasets: [...datasets, ...TABLES].map(([name, source]) => ({ name, source, fields: [] })) }],
});
const datasets = new QueryDatasets(modelOf([['ds', QUERY]]), SOURCES);
const expand = (sql: string, qds: QueryDatasets = datasets): ExpandedStatement => qds.expand(sql, TARGET);

/** The text that would be sent, checked by the validator of the driver. */
const sent = (out: ExpandedStatement): string => {
  if (!out.ok) throw new Error(`refused: ${out.code}`);
  expect(() => validateReadOnly(out.sql, { dialect: 'postgresql' })).not.toThrow();
  return out.sql;
};

describe('a statement that declares the name of a query dataset is refused', () => {
  it.each([
    ['as written', 'WITH ds AS (SELECT 1 AS a) SELECT * FROM ds'],
    ['upper case', 'WITH DS AS (SELECT 1 AS a) SELECT * FROM ds'],
    ['quoted', 'WITH "ds" AS (SELECT 1 AS a) SELECT * FROM ds'],
    ['second of the list', 'WITH a AS (SELECT 1 AS x), ds AS (SELECT 2 AS x) SELECT * FROM a'],
    ['RECURSIVE', 'WITH RECURSIVE ds(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ds WHERE n < 2) SELECT * FROM ds'],
    ['inside a nested WITH', 'WITH a AS (WITH ds AS (SELECT 1 AS x) SELECT * FROM ds) SELECT * FROM a'],
    ['in the WITH of a subquery', 'SELECT * FROM (WITH ds AS (SELECT 1 AS x) SELECT * FROM ds) s'],
    ['in the WITH of an EXISTS', 'SELECT 1 WHERE EXISTS (WITH ds AS (SELECT 1) SELECT * FROM ds)'],
    ['in one branch of a UNION', 'SELECT * FROM ds UNION ALL (WITH ds AS (SELECT 1 AS a, 2 AS b) SELECT * FROM ds)'],
  ])('%s', (_case, sql) => {
    expect(expand(sql)).toMatchObject({ ok: false, code: 'DATASET_NAME_REDEFINED', repairable: true, datasets: ['ds'] });
  });
});

describe('a statement that reads a query dataset is sent with its query, as one statement', () => {
  it.each([
    ['plain', 'SELECT * FROM ds'],
    ['upper case', 'SELECT * FROM DS'],
    ['trailing semicolon', 'SELECT * FROM ds;'],
    ['trailing line comment', 'SELECT * FROM ds -- end'],
    ['semicolon and comment', 'SELECT * FROM ds; -- end'],
    ['block comments', '/* a */ SELECT /* b */ * FROM /* c */ ds /* d */'],
    ['own WITH', 'WITH x AS (SELECT * FROM ds) SELECT * FROM x'],
    ['own WITH after comments', '-- a\n  /* b */ with x AS (SELECT * FROM ds) SELECT * FROM x'],
    ['own WITH RECURSIVE', 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2) SELECT * FROM ds, n'],
    ['subquery in the select list', 'SELECT (SELECT COUNT(*) FROM ds) AS n'],
    ['subquery in WHERE', 'SELECT 1 FROM public.t WHERE a IN (SELECT customer_id FROM ds)'],
    ['aliased with its own name', 'SELECT ds.name FROM ds AS ds'],
  ])('%s', (_case, sql) => {
    const text = sent(expand(sql));
    expect(text).toContain(`ds AS (\n${QUERY}\n)`);
    expect(text.match(/QDS_MARKER/g)).toHaveLength(1);
  });

  it.each([
    ['two statements', 'SELECT * FROM ds; SELECT 1'],
    ['a write after the read', 'SELECT * FROM ds; DELETE FROM sales.customers_raw'],
  ])('%s are refused', (_case, sql) => {
    expect(expand(sql).ok).toBe(false);
  });

  it.each([
    ['a string literal', `SELECT 'FROM ds' AS t`],
    ['a comment', 'SELECT 1 -- FROM ds'],
    ['a column alias', 'SELECT 1 AS ds'],
    ['a table alias', 'SELECT ds.a FROM public.t AS ds'],
  ])('a name only in %s prepends nothing', (_case, sql) => {
    expect(expand(sql)).toEqual({ ok: true, sql, datasets: [] });
  });

  // Until the second fix round these were sent as written; a statement of such a model now reads datasets only
  it.each([
    ['a name the dataset name is a prefix of', 'SELECT * FROM ds_archive', 'ds_archive'],
    ['the dataset name as a schema', 'SELECT * FROM ds.t', 'ds.t'],
    ['a table that is no dataset', 'SELECT * FROM public.other', 'public.other'],
  ])('%s is a table that is no dataset: refused', (_case, sql, table) => {
    const out = expand(sql);
    expect(out).toMatchObject({ ok: false, code: 'TABLE_NOT_A_DATASET', repairable: true });
    expect(!out.ok && out.message).toContain(`\`${table}\``);
  });

  it('datasets whose names are prefixes of each other, and a CTE of one query named like the other', () => {
    const two = new QueryDatasets(
      modelOf([
        ['cust', 'WITH cust_all AS (SELECT id FROM sales.a) SELECT id FROM cust_all'],
        ['cust_all', 'SELECT id FROM sales.b'],
      ]),
      SOURCES,
    );
    expect(expand('SELECT * FROM cust', two)).toMatchObject({ ok: true, datasets: ['cust'] });
    expect(expand('SELECT * FROM cust_all', two)).toMatchObject({ ok: true, datasets: ['cust_all'] });
    sent(expand('SELECT * FROM cust, cust_all', two));
  });

  it.each([
    ['order', 'SELECT * FROM "order"'],
    ['My Set', 'SELECT * FROM "My Set"'],
    ['Customers', 'SELECT * FROM Customers'],
  ])('a dataset named %s', (name, sql) => {
    const named = new QueryDatasets(modelOf([[name, QUERY]]), SOURCES);
    expect(sent(expand(sql, named))).toContain('QDS_MARKER');
  });
});

/**
 * Each of these reads the dataset, or a real table of its name, when
 * PostgreSQL runs it. Sent as written, only the second can happen.
 */
describe('statements that read a query dataset are never sent without its query', () => {
  const neverBare = (sql: string) => {
    const out = expand(sql);
    const bare = out.ok && !out.sql.includes('QDS_MARKER');
    expect({ sql, sentBare: bare }).toEqual({ sql, sentBare: false });
  };

  it.each([
    ['FROM ONLY', 'SELECT * FROM ONLY ds'],
    ['FROM ONLY in brackets', 'SELECT * FROM ONLY (ds)'],
    ['a bracketed cross join', 'SELECT * FROM (ds CROSS JOIN public.t)'],
    ['a bracketed join', 'SELECT * FROM (ds y JOIN public.t z ON y.customer_id = z.customer_id)'],
    ['an unread statement with an apostrophe in a comment', "SELECT * /* can't */ FROM ds * WHERE name = 'x'"],
  ])('%s', (_case, sql) => neverBare(sql));

  // PostgreSQL keeps the case of a quoted name; the CTE `ds` is not `"DS"`, so `"DS"` is a table of that name
  it('a quoted name in another letter case than the CTE folds to', () => {
    const out = expand('SELECT * FROM "DS"');
    expect(out.ok && /\bds AS \(/.test(out.sql) && out.sql.includes('FROM "DS"')).toBe(false);
  });
});

describe('on DuckDB (data lake connections)', () => {
  const lake = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 's3' }];
  let db: duckdb.Database;
  const run = (sql: string) =>
    new Promise<any[]>((resolve, reject) => db.all(sql, (error: Error | null, rows: any[]) => (error ? reject(error) : resolve(rows))));

  beforeAll(async () => {
    db = new duckdb.Database(':memory:');
    await run('CREATE SCHEMA sales');
    await run('CREATE TABLE sales.customers_raw (customer_id INTEGER, name VARCHAR)');
    await run("INSERT INTO sales.customers_raw VALUES (1, 'Ana')");
  });
  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  const over = (query: string) => new QueryDatasets(modelOf([['ds', query]]), lake);

  it('the wrapped statement runs, with and without a WITH of its own', async () => {
    for (const sql of ['SELECT name FROM ds', 'WITH x AS (SELECT name FROM ds) SELECT name FROM x -- end']) {
      const out = over(QUERY).expand(sql, TARGET);
      if (!out.ok) throw new Error(out.code);
      await expect(run(out.sql)).resolves.toEqual([{ name: 'Ana' }]);
    }
  });

  /**
   * DuckDB prints the line of the source it read, so what it says is reduced where the statement is sent
   * (`withQueryDatasets`): asserted there, with the dry run the data lake driver sends on the same session.
   */
  const through = (query: string) => {
    const said: string[] = [];
    const session = {
      validateQuery: async (_connection: string, sql: string, _database?: string): Promise<{ data: any; timings: undefined }> => {
        try {
          await run(`EXPLAIN\n${sql}\n`);
          return { data: { ok: true }, timings: undefined };
        } catch (error) {
          said.push((error as Error).message);
          return { data: { ok: false, error: (error as Error).message, ...statementErrorPlace(error, sql, 'EXPLAIN\n') }, timings: undefined };
        }
      },
      executeQuery: async (_connection: string, sql: string) => run(sql),
    };
    return { discovery: withQueryDatasets(session, over(query)), said };
  };

  it('the error of a drifted query reaches the caller with no line of the query', async () => {
    const { discovery, said } = through(`SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.gone_column <> 'QDS_MARKER'`);
    const error: any = await discovery.validateQuery('c1', 'SELECT name FROM ds', 'shop').catch((e: unknown) => e);
    // DuckDB itself quotes the line
    expect(said.join()).toContain('QDS_MARKER');
    expect(error).toMatchObject({ code: QUERY_DATASET_FAILS, datasets: ['ds'] });
    expect(`${error.message}\n${error.stack}\n${JSON.stringify(error)}`).not.toContain('QDS_MARKER');
  });

  it.each([
    [1, 'SELECT nope FROM ds'],
    [3, 'SELECT name\nFROM ds\nWHERE nope = 1'],
  ])('an error on line %i of the model SQL is counted in that SQL, not in the wrapped statement', async (line, sql) => {
    const { discovery } = through(QUERY);
    const { data } = await discovery.validateQuery('c1', sql, 'shop');
    expect(data.ok).toBe(false);
    expect(data.error).toContain(`in line ${line} of the SQL as written`);
    expect(data.error).not.toContain('QDS_MARKER');
    expect(data.error).not.toContain('LINE');
  });

  // DuckDB reads E'..' with backslash escapes; the token scan does not, and takes `FROM ds` for part of a string
  it("DEFECT: an E'..' string with an escaped quote hides the read of the dataset", () => {
    const sql = "SELECT E'\\'' AS s, name FROM ds -- '";
    const out = over(QUERY).expand(sql, TARGET);
    expect(out.ok && !out.sql.includes('QDS_MARKER')).toBe(false);
  });
});

/**
 * PostgreSQL reads `\'` inside E'..' as a quote; `statementTokens` does not, so
 * the string it sees runs on to the next apostrophe and swallows `FROM ds`.
 * No token has the name, the grammar is not asked and the statement is sent as
 * written: a table `ds` is read in place of the dataset.
 */
describe("DEFECT: an E'..' string with an escaped quote hides the read of a query dataset", () => {
  it.each([
    ['one E string and a closing comment', "SELECT E'\\'' AS s, name FROM ds -- '"],
    ['two E strings that hold an apostrophe', "SELECT name FROM public.t WHERE a <> E'O\\'B' AND b IN (SELECT customer_id FROM ds) AND c <> E'D\\'A'"],
    ['in the first branch of a UNION', "SELECT E'\\'' AS s FROM public.t UNION ALL SELECT name FROM ds WHERE name <> '' -- '"],
  ])('DEFECT: %s', (_case, sql) => {
    const out = expand(sql);
    expect({ sql, sentBare: out.ok && !out.sql.includes('QDS_MARKER') }).toEqual({ sql, sentBare: false });
  });
});

/**
 * Words that code takes as reserved, and so ignores unless they follow FROM or
 * JOIN, but that PostgreSQL accepts bare as a table name.
 */
describe('DEFECT: a dataset named with a word PostgreSQL does not reserve is sent bare', () => {
  it.each(['pivot', 'semi', 'anti', 'qualify', 'show', 'describe', 'asof', 'positional', 'summarize', 'unpivot'])('DEFECT: %s', (name) => {
    const named = new QueryDatasets(modelOf([[name, QUERY]]), SOURCES);
    for (const sql of [`SELECT x.name FROM public.t, ${name} x`, `SELECT x.name FROM ONLY ${name} x`]) {
      const out = expand(sql, named);
      expect({ sql, sentBare: out.ok && !out.sql.includes('QDS_MARKER') }).toEqual({ sql, sentBare: false });
    }
  });
});

describe('forms that must neither be sent bare nor be read as something else', () => {
  it.each([
    ['dollar-quoted text that names the dataset', 'SELECT $$ FROM ds $$ AS s'],
    ['tagged dollar quotes with an apostrophe', "SELECT $t$ ' FROM ds $t$ AS s"],
    ['the dataset name as a column of another relation', 'SELECT t.ds FROM public.t'],
  ])('%s: sent as written', (_case, sql) => {
    expect(expand(sql)).toEqual({ ok: true, sql, datasets: [] });
  });

  it.each([
    ['a dollar-quoted apostrophe before the read', "SELECT $$'$$ AS s, name FROM ds"],
    ['a tagged dollar quote before the read', "SELECT $t$ ' ds $t$ AS s, name FROM ds"],
    ['the second branch of a UNION', 'SELECT name FROM public.t UNION SELECT name FROM ds'],
    ['JOIN USING', 'SELECT ds.name FROM public.t JOIN ds USING (customer_id)'],
    ['a column list after AS', 'SELECT y FROM ds AS x(y, z)'],
    ['a column list without AS', 'SELECT y FROM ds x(y)'],
  ])('%s: the query is put in front', (_case, sql) => {
    expect(sent(expand(sql))).toContain('QDS_MARKER');
  });

  it.each([
    ['a nested block comment around the name', 'SELECT /* /* */ ds */ 1 AS x'],
    ['a nested block comment before the read', 'SELECT /* /* */ */ name FROM ds'],
    ['an E string that does not tokenize', "SELECT E'a\\'b' AS s, name FROM ds"],
  ])('%s: refused', (_case, sql) => {
    expect(expand(sql)).toMatchObject({ ok: false, code: 'STATEMENT_NOT_READ', repairable: true });
  });
});

/**
 * A dataset with an ordinary name. Each statement below reads public.sales only
 * and never the dataset; it is refused because a word of it equals the name.
 */
describe('DEFECT: a dataset with a common name refuses ordinary statements that do not read it', () => {
  const sentAsWritten = (name: string, sql: string) => {
    const out = expand(sql, new QueryDatasets(modelOf([[name, QUERY]]), SOURCES));
    expect({ sql, out: out.ok ? 'sent' : out.code }).toEqual({ sql, out: 'sent' });
  };

  it.each([
    'SELECT date, amount FROM public.sales',
    "SELECT amount FROM public.sales WHERE date >= '2026-01-01'",
    'SELECT max(date) AS d FROM public.sales',
    'SELECT amount FROM public.sales ORDER BY date',
    'SELECT EXTRACT(year FROM date) AS y FROM public.sales',
    'SELECT created_at::date AS d FROM public.sales',
    "SELECT date '2026-01-01' AS d FROM public.sales",
  ])('DEFECT: a dataset named date: %s', (sql) => sentAsWritten('date', sql));

  it.each([
    'SELECT count(*) orders FROM public.sales',
    'WITH t AS (SELECT count(*) AS orders FROM public.sales) SELECT orders FROM t',
  ])('DEFECT: a dataset named orders: %s', (sql) => sentAsWritten('orders', sql));
});

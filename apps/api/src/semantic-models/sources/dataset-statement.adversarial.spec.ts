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
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { QueryDatasets, type ExpandedStatement } from './dataset-statement';

const QUERY = `SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.name <> 'QDS_MARKER'`;
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' }];
const TARGET = { connectionId: 'c1', databaseName: 'shop' };
const modelOf = (datasets: Array<[string, string]>) => ({
  semantic_model: [{ name: 'shop', datasets: datasets.map(([name, source]) => ({ name, source, fields: [] })) }],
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
    ['a name it is a prefix of', 'SELECT * FROM ds_archive'],
  ])('a name only in %s prepends nothing', (_case, sql) => {
    expect(expand(sql)).toEqual({ ok: true, sql, datasets: [] });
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
describe('DEFECT: statements that read a query dataset and are sent without its query', () => {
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
  ])('DEFECT: %s', (_case, sql) => neverBare(sql));

  // PostgreSQL keeps the case of a quoted name; the CTE `ds` is not `"DS"`, so `"DS"` is a table of that name
  it('DEFECT: a quoted name in another letter case than the CTE folds to', () => {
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

  const errorOf = async (query: string, sql: string): Promise<string> => {
    const out = over(query).expand(sql, TARGET);
    if (!out.ok) throw new Error(out.code);
    return run(out.sql).then(
      () => '',
      (error: Error) => error.message,
    );
  };

  it('DEFECT: the error of a drifted query quotes a line of the query', async () => {
    const message = await errorOf(`SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.gone_column <> 'QDS_MARKER'`, 'SELECT name FROM ds');
    expect(message).not.toBe('');
    expect(message).not.toContain('QDS_MARKER');
  });

  it('DEFECT: the line of an error in the model SQL is counted in the wrapped statement', async () => {
    const message = await errorOf(QUERY, 'SELECT nope FROM ds');
    expect(message).toContain('nope');
    expect(/LINE (\d+)/.exec(message)?.[1] ?? '1').toBe('1');
  });
});

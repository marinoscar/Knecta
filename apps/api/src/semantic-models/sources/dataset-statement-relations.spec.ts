/**
 * #674, second fix round: what a statement of a model with a query dataset
 * may read. One lexical reading (A), relations that are datasets only (B),
 * the accepted name form of a query dataset per engine (C), and the names of
 * datasets looked for only where a relation stands (D).
 */
import { setDatasetQuery } from './dataset-source';
import { DATASET_REFERENCE_NOT_SUPPORTED, QueryDatasets, STATEMENT_NOT_READ, TABLE_NOT_A_DATASET, datasetRelationName, type ExpandedStatement } from './dataset-statement';

const QUERY = `SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.name <> 'QDS_MARKER'`;
const sourcesOf = (dbType: string) => [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType }];
const TARGET = { connectionId: 'c1', databaseName: 'shop' };
const TABLES = [
  { name: 'sales_rows', source: 'shop.public.sales', fields: [] },
  { name: 'orders', source: 'shop.public.orders', fields: [] },
];
const over = (names: string[], dbType = 'postgresql') =>
  new QueryDatasets({ semantic_model: [{ name: 'shop', datasets: [...names.map((name) => ({ name, source: QUERY, fields: [] })), ...TABLES] }] }, sourcesOf(dbType));
const expand = (sql: string, names = ['ds'], dbType = 'postgresql'): ExpandedStatement => over(names, dbType).expand(sql, TARGET);
const outcome = (out: ExpandedStatement) => (out.ok ? (out.sql.includes('QDS_MARKER') ? `wrapped: ${out.datasets.join(', ')}` : 'as written') : out.code);

describe('A. one lexical reading', () => {
  it.each([
    ["SELECT E'\\'' AS s, name FROM ds -- '"],
    ["SELECT 'it\\'s' AS s, name FROM ds -- '"],
    ["SELECT name FROM public.sales WHERE a <> E'O\\'B' AND b IN (SELECT customer_id FROM ds) AND c <> E'D\\'A'"],
  ])('a string that ends elsewhere with backslash escapes is refused: %s', (sql) => {
    const out = expand(sql);
    expect(out).toMatchObject({ ok: false, code: STATEMENT_NOT_READ, repairable: true });
    expect(out.ok ? '' : out.message).toContain('without a backslash escape');
  });

  it.each([["SELECT name FROM ds WHERE name LIKE 'a\\_b%'"], ["SELECT name FROM ds WHERE name = 'C:\\\\dir'"], ["SELECT 'it''s' AS s, name FROM ds"]])(
    'a backslash that changes no token is no reason to refuse: %s',
    (sql) => expect(outcome(expand(sql))).toBe('wrapped: ds'),
  );
});

describe('B. every relation is a dataset, a CTE of the statement or a derived table', () => {
  it.each([
    ['a table dataset with its schema', 'SELECT * FROM public.sales'],
    ['a table dataset with database and schema', 'SELECT * FROM shop.public.sales s'],
    ['a table dataset without its schema', 'SELECT * FROM sales'],
    ['quoted parts', 'SELECT * FROM "public"."sales" AS "s"'],
    ['a derived table of values', 'SELECT x.a FROM (VALUES (1), (2)) AS x(a)'],
    ['no relation at all', 'SELECT 1 AS one'],
  ])('%s is sent as written', (_case, sql) => expect(outcome(expand(sql))).toBe('as written'));

  it.each([
    ['a join of both kinds', 'SELECT d.name, SUM(s.amount) FROM public.sales s JOIN ds d ON d.customer_id = s.customer_id GROUP BY d.name HAVING SUM(s.amount) > 0 ORDER BY 2 DESC LIMIT 10'],
    ['a comma join', 'SELECT * FROM ds d, public.orders o WHERE o.customer_id = d.customer_id'],
    ['CTEs that read each other', 'WITH a AS (SELECT customer_id, SUM(amount) AS t FROM public.sales GROUP BY customer_id), b AS (SELECT * FROM a WHERE t > 1) SELECT d.name, b.t FROM b JOIN ds d USING (customer_id)'],
    ['a lateral subquery', 'SELECT * FROM public.sales s CROSS JOIN LATERAL (SELECT * FROM ds d WHERE d.customer_id = s.customer_id LIMIT 1) x'],
    ['subqueries in WHERE', 'SELECT * FROM public.sales s WHERE s.id IN (SELECT customer_id FROM ds) AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = s.id)'],
    ['bracketed branches of a UNION', '(SELECT id FROM public.sales) UNION ALL (SELECT customer_id FROM ds) ORDER BY 1'],
    ['read twice', 'SELECT * FROM ds a JOIN ds b ON b.customer_id = a.customer_id'],
    ['a window function over it', 'SELECT d.name, ROW_NUMBER() OVER (PARTITION BY d.name ORDER BY s.date DESC) FROM ds d JOIN public.sales s ON s.customer_id = d.customer_id'],
  ])('%s: the query is put in front', (_case, sql) => expect(outcome(expand(sql))).toBe('wrapped: ds'));

  it.each([
    ['a table that is no dataset', 'SELECT * FROM public.customers', '`public.customers`'],
    ['a table dataset under another schema', 'SELECT * FROM archive.sales', '`archive.sales`'],
    ['a table dataset under another database', 'SELECT * FROM crm.public.sales', '`crm.public.sales`'],
    ['the name of a table dataset that is not its table', 'SELECT * FROM sales_rows', '`sales_rows`'],
    ['a table beside the dataset', 'SELECT * FROM ds d JOIN public.customers c ON c.id = d.customer_id', '`public.customers`'],
    ['a table in a subquery', 'SELECT * FROM ds WHERE customer_id IN (SELECT id FROM secrets)', '`secrets`'],
    ['a function after FROM', 'SELECT * FROM generate_series(1, 3) g', '`generate_series(…)`'],
    ['a function after JOIN', 'SELECT * FROM ds d JOIN unnest(ARRAY[1, 2]) u ON true', '`unnest(…)`'],
  ])('%s is refused and named', (_case, sql, named) => {
    const out = expand(sql);
    expect(out).toMatchObject({ ok: false, code: TABLE_NOT_A_DATASET, repairable: true, datasets: [] });
    expect(out.ok ? '' : out.message).toContain(named);
    expect(out.ok ? '' : out.message).toContain('`ds`');
    expect(JSON.stringify(out)).not.toContain('QDS_MARKER');
  });

  it.each([
    ['a schema in front', 'SELECT * FROM public.ds'],
    ['a database and a schema in front', 'SELECT * FROM shop.public.ds'],
    ['ONLY', 'SELECT * FROM ONLY ds'],
    ['a bracketed join', 'SELECT * FROM (ds d JOIN public.sales s ON s.customer_id = d.customer_id)'],
    ['a sample', 'SELECT * FROM ds TABLESAMPLE SYSTEM (10)'],
    ['another letter case in quotes', 'SELECT * FROM "DS"'],
    ['a function of that name', 'SELECT * FROM ds(1)'],
  ])('the name of a query dataset with %s is refused, with the form to write', (_case, sql) => {
    const out = expand(sql);
    expect(out).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED, repairable: true, datasets: ['ds'] });
    expect(out.ok ? '' : out.message).toContain('by exactly `ds`');
  });

  it.each([
    ['ONLY', 'SELECT * FROM ONLY public.sales'],
    ['a bracketed join', 'SELECT * FROM (public.sales s JOIN public.orders o ON o.id = s.id)'],
    ['a statement no grammar reads', 'SELECT * FROM public.sales FETCH FIRST 5 ROWS ONLY'],
  ])('table datasets in a form that is not read for certain (%s) are refused in such a model', (_case, sql) => {
    expect(expand(sql)).toMatchObject({ ok: false, code: STATEMENT_NOT_READ, repairable: true });
  });

  it('a table dataset of another connection is no dataset of this statement', () => {
    const sources = [
      { key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' },
      { key: 'crm', connectionId: 'c2', databaseName: 'crm', dbType: 'postgresql' },
    ];
    const ds = { name: 'ds', fields: [] };
    setDatasetQuery(ds, QUERY, ['main']);
    const model = { semantic_model: [{ name: 'm', datasets: [ds, { name: 'accounts', source: 'crm.public.accounts', fields: [] }, { name: 'sales_rows', source: 'shop.public.sales', fields: [] }] }] };
    const datasets = new QueryDatasets(model, sources);
    expect(datasets.names).toEqual(['ds']);
    expect(datasets.expand('SELECT * FROM public.sales', TARGET)).toMatchObject({ ok: true });
    expect(datasets.expand('SELECT * FROM public.accounts', TARGET)).toMatchObject({ ok: false, code: TABLE_NOT_A_DATASET });
  });

  it('a model without a query dataset is returned whatever it holds', () => {
    const none = new QueryDatasets({ semantic_model: [{ name: 'shop', datasets: TABLES }] }, sourcesOf('postgresql'));
    for (const sql of ['SELECT * FROM public.customers', 'SELECT * FROM generate_series(1, 3) g', "SELECT E'\\'' FROM x -- '", 'SELECT * FROM ONLY (a)', 'nonsense']) {
      expect(none.expand(sql, TARGET)).toEqual({ ok: true, sql, datasets: [] });
    }
  });
});

describe('C. the accepted name form is what datasetRelationName prints', () => {
  const NOT_RESERVED_ON_POSTGRESQL = ['pivot', 'semi', 'anti', 'qualify', 'show', 'describe', 'asof', 'positional', 'summarize', 'unpivot'];

  it.each(NOT_RESERVED_ON_POSTGRESQL)('%s is a plain name on PostgreSQL and a reserved word on DuckDB', (name) => {
    expect(datasetRelationName(name, 'postgresql')).toBe(name);
    expect(datasetRelationName(name, 's3')).toBe(`"${name}"`);
    // The grammar does not read `show` as a name after a comma: refused there, never sent as written
    expect(outcome(expand(`SELECT x.name FROM public.sales, ${name} x`, [name]))).toBe(name === 'show' ? STATEMENT_NOT_READ : `wrapped: ${name}`);
    expect(expand(`SELECT x.name FROM ONLY ${name} x`, [name])).toMatchObject({ ok: false, datasets: [name] });
    expect(outcome(expand(`SELECT x.name FROM "${name}" x`, [name], 's3'))).toBe(`wrapped: ${name}`);
    expect(expand(`SELECT x.name FROM ${name} x`, [name], 's3')).toMatchObject({ ok: false, repairable: true, datasets: [name] });
  });

  it.each(['user', 'current_user', 'session_user', 'order', 'table', 'both', 'only', 'lateral'])('%s needs its quotes on PostgreSQL', (name) => {
    expect(datasetRelationName(name, 'postgresql')).toBe(`"${name}"`);
    expect(outcome(expand(`SELECT * FROM "${name}"`, [name]))).toBe(`wrapped: ${name}`);
    const bare = expand(`SELECT * FROM ${name}`, [name]);
    expect(bare).toMatchObject({ ok: false, repairable: true });
    expect(bare.ok ? '' : bare.message).toContain(`\`"${name}"\``);
  });

  it('Snowflake reserves other words: user is a plain name there', () => {
    expect(datasetRelationName('user', 'snowflake')).toBe('user');
    expect(outcome(expand('SELECT * FROM user', ['user'], 'snowflake'))).toBe('wrapped: user');
  });

  it('every printed form is accepted, and starts the statement that is sent', () => {
    for (const dbType of ['postgresql', 's3', 'snowflake']) {
      for (const name of ['ds', 'Customers', 'My Set', 'order', 'pivot', 'a"b', 'año', 'x1$']) {
        const form = datasetRelationName(name, dbType);
        const out = expand(`SELECT * FROM ${form} t`, [name], dbType);
        expect({ dbType, name, sql: out.ok ? out.sql.slice(0, `WITH ${form} AS (`.length) : out.code }).toEqual({ dbType, name, sql: `WITH ${form} AS (` });
      }
    }
  });

  it('a name with a double quote is read when the quote is doubled, as the refusal says', () => {
    const refused = expand('SELECT * FROM public.a', ['a"b']);
    expect(refused.ok ? '' : refused.message).toContain('`"a""b"`');
    expect(outcome(expand('SELECT * FROM "a""b" x JOIN public.sales s ON s.customer_id = x.customer_id', ['a"b']))).toBe('wrapped: a"b');
  });

  it('PostgreSQL keeps 63 bytes of a name: a longer spelling of the dataset is refused, never sent', () => {
    const name = 'x'.repeat(63);
    expect(outcome(expand(`SELECT * FROM ${name}`, [name]))).toBe(`wrapped: ${name}`);
    for (const spelling of [`${name}y`, `"${name}_archive"`, `public.${name}y`]) {
      expect(expand(`SELECT * FROM ${spelling}`, [name])).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED, datasets: [name] });
    }
    // Bytes, not characters
    const wide = 'ñ'.repeat(31) + 'x';
    expect(expand(`SELECT * FROM "${wide}tail"`, [wide])).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED });
    // A CTE of the statement that PostgreSQL would cut to the name of the dataset
    expect(expand(`WITH ${name}y AS (SELECT 1 AS a) SELECT * FROM ${name}`, [name])).toMatchObject({ ok: false, code: 'DATASET_NAME_REDEFINED' });
  });

  it('folding: PostgreSQL to lower case, Snowflake to upper case, DuckDB without case', () => {
    expect(outcome(expand('SELECT * FROM DS'))).toBe('wrapped: ds');
    expect(outcome(expand('SELECT * FROM "ds"'))).toBe('wrapped: ds');
    expect(expand('SELECT * FROM "Ds"')).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED });
    expect(outcome(expand('SELECT * FROM "DS"', ['ds'], 'snowflake'))).toBe('wrapped: ds');
    expect(expand('SELECT * FROM "ds"', ['ds'], 'snowflake')).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED });
    expect(outcome(expand('SELECT * FROM "Ds"', ['ds'], 's3'))).toBe('wrapped: ds');
  });
});

describe('D. the name of a dataset is looked for only where a relation stands', () => {
  it.each([
    ['a column', 'SELECT date, amount FROM public.sales'],
    ['a qualified column', 'SELECT s.date FROM public.sales s'],
    ['in WHERE', "SELECT amount FROM public.sales WHERE date >= '2026-01-01'"],
    ['an argument', 'SELECT max(date) AS d FROM public.sales'],
    ['in GROUP BY and ORDER BY', 'SELECT date, SUM(amount) FROM public.sales GROUP BY date ORDER BY date'],
    ['after the FROM of EXTRACT', 'SELECT EXTRACT(year FROM date) AS y FROM public.sales'],
    ['after the FROM of TRIM', "SELECT TRIM(BOTH ' ' FROM date) AS y FROM public.sales"],
    ['after IS DISTINCT FROM', 'SELECT amount FROM public.sales WHERE amount IS DISTINCT FROM date'],
    ['a type', 'SELECT created_at::date AS d FROM public.sales'],
    ['a typed literal', "SELECT date '2026-01-01' AS d FROM public.sales"],
    ['a column alias', 'SELECT created_at AS date FROM public.sales'],
    ['a column alias without AS', 'SELECT count(*) date FROM public.sales'],
    ['a table alias', 'SELECT date.amount FROM public.sales date'],
    ['a table alias after AS', 'SELECT date.amount FROM public.sales AS date'],
    ['a column in a join condition', 'SELECT s.amount FROM public.sales s JOIN public.orders o ON o.date = s.date'],
    ['a column after USING', 'SELECT s.amount FROM public.sales s JOIN public.orders o USING (date)'],
    ['a string', "SELECT 'FROM date' AS t FROM public.sales"],
    ['a comment', 'SELECT amount FROM public.sales -- FROM date'],
    ['in a window', 'SELECT SUM(amount) OVER (PARTITION BY date ORDER BY date) FROM public.sales'],
  ])('%s named like the dataset reads no dataset: sent as written', (_case, sql) => {
    expect(outcome(expand(sql, ['date']))).toBe('as written');
  });

  it.each([
    ['after FROM, with a column of the same name', 'SELECT date.name, s.date FROM date JOIN public.sales s ON s.customer_id = date.customer_id'],
    ['after a comma of the FROM list', "SELECT s.date FROM public.sales s, date d WHERE s.date >= '2026-01-01'"],
    ['after JOIN, the alias of the other table being its name too', 'SELECT 1 FROM public.sales date JOIN date d2 ON d2.customer_id = date.customer_id'],
    ['in a subquery, the outer statement using the word as a column', 'SELECT date FROM public.sales WHERE customer_id IN (SELECT customer_id FROM date)'],
    ['after EXTRACT', 'SELECT EXTRACT(year FROM s.date) FROM date d JOIN public.sales s ON s.customer_id = d.customer_id'],
  ])('%s: the query is put in front once', (_case, sql) => {
    const out = expand(sql, ['date']);
    expect(outcome(out)).toBe('wrapped: date');
    expect(out.ok ? out.sql.match(/QDS_MARKER/g) : []).toHaveLength(1);
    expect(out.ok && out.sql.endsWith(sql)).toBe(true);
  });

  it('a relation only one reading sees is refused: an alias that ends the FROM list for the tokens', () => {
    // On PostgreSQL `qualify` is an alias here; the token scan takes it for the clause and stops before `ds`
    expect(expand('SELECT * FROM public.sales qualify, ds')).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED, datasets: ['ds'] });
  });
});

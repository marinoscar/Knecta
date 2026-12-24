/**
 * #736: a statement reads the datasets of its model and nothing else, per
 * dialect, with the forms that hide a relation from one of the two readings.
 */
import type { SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { checkDatasetsOnly, GENERATORS, type AllowedTable } from './datasets-only';

const TABLES: AllowedTable[] = [
  { dataset: 'orders', database: 'shop', schema: 'public', table: 'orders' },
  { dataset: 'customers', database: 'shop', schema: 'public', table: 'customers' },
  { dataset: 'items', database: 'shop', schema: 'sales', table: 'items' },
];
const check = (sql: string, dialect: SqlDialect = 'postgresql', tables = TABLES, database: string | null = 'shop') => checkDatasetsOnly(sql, dialect, tables, database);
const relationsOf = (sql: string, dialect?: SqlDialect, tables?: AllowedTable[]) => {
  const out = check(sql, dialect, tables);
  return out.status === 'refused' ? out.relations : out.status;
};

describe('checkDatasetsOnly: statements over datasets', () => {
  it.each([
    'SELECT * FROM public.orders',
    'SELECT * FROM orders',
    'SELECT * FROM shop.public.orders o',
    'SELECT * FROM "public"."orders"',
    'SELECT * FROM PUBLIC.Orders',
    'SELECT * FROM ONLY public.orders',
    'SELECT * FROM ONLY (public.orders) o',
    'SELECT * FROM (public.orders o JOIN public.customers c ON o.customer_id = c.id)',
    'SELECT * FROM ((public.orders o JOIN public.customers c ON o.customer_id = c.id) JOIN sales.items i ON i.order_id = o.id)',
    'SELECT * FROM public.orders o, public.customers c WHERE o.customer_id = c.id',
    'SELECT * FROM public.orders NATURAL JOIN public.customers',
    'SELECT * FROM public.orders JOIN public.customers USING (customer_id)',
    'SELECT * FROM public.orders o JOIN LATERAL (SELECT * FROM sales.items i WHERE i.order_id = o.id) x ON TRUE',
    'SELECT * FROM public.orders o WHERE EXISTS (SELECT 1 FROM sales.items i WHERE i.order_id = o.id)',
    'SELECT id FROM public.orders UNION ALL SELECT id FROM public.customers EXCEPT SELECT id FROM sales.items',
    'WITH a AS (SELECT * FROM public.orders), b AS (SELECT * FROM a) SELECT * FROM b',
    'WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r',
    "SELECT d.day, COUNT(o.id) FROM generate_series(DATE '2025-01-01', DATE '2025-01-31', INTERVAL '1 day') AS d(day) LEFT JOIN public.orders o ON o.day = d.day GROUP BY 1",
    'SELECT t FROM public.orders o, unnest(o.tags) AS t',
    "SELECT v.x FROM (VALUES ('a'), ('b')) AS v(x)",
    "SELECT EXTRACT(YEAR FROM o.day), TRIM(BOTH ' ' FROM o.note) FROM public.orders o",
    'SELECT * FROM/* hr.salaries */public.orders -- FROM hr.salaries',
    "SELECT 'FROM hr.salaries' AS s FROM public.orders",
    'SELECT 1',
  ])('passes: %s', (sql) => {
    expect(check(sql)).toEqual({ status: 'passed' });
  });
});

describe('checkDatasetsOnly: anything else is refused by name', () => {
  it.each<[string, string[]]>([
    ['SELECT * FROM hr.salaries', ['hr.salaries']],
    ['SELECT * FROM public.salaries', ['public.salaries']],
    ['SELECT * FROM salaries', ['salaries']],
    ['SELECT * FROM hr.orders', ['hr.orders']],
    ['SELECT * FROM other.public.orders', ['other.public.orders']],
    // A bare name PostgreSQL looks for in `public`, not in `sales`
    ['SELECT * FROM items', ['items']],
    ['SELECT * FROM "Orders"', ['"Orders"']],
    ['SELECT * FROM ONLY hr.salaries', ['hr.salaries']],
    ['SELECT * FROM ONLY (hr.salaries) s', ['hr.salaries']],
    ['SELECT * FROM (public.orders o JOIN hr.salaries s ON o.id = s.id)', ['hr.salaries']],
    ['SELECT * FROM ((public.orders o JOIN public.customers c ON o.customer_id = c.id) JOIN hr.salaries s ON s.id = c.id)', ['hr.salaries']],
    ['SELECT * FROM public.orders o, hr.salaries s', ['hr.salaries']],
    ['SELECT * FROM public.orders o CROSS JOIN hr.salaries', ['hr.salaries']],
    ['SELECT * FROM public.orders NATURAL JOIN hr.salaries', ['hr.salaries']],
    ['SELECT * FROM public.orders JOIN hr.salaries USING (id)', ['hr.salaries']],
    ['SELECT * FROM public.orders o, LATERAL (SELECT * FROM hr.salaries s WHERE s.id = o.id) x', ['hr.salaries']],
    ['SELECT (SELECT MAX(pay) FROM hr.salaries) FROM public.orders', ['hr.salaries']],
    ['SELECT * FROM public.orders WHERE id IN (SELECT id FROM hr.salaries)', ['hr.salaries']],
    ['SELECT id FROM public.orders UNION SELECT id FROM hr.salaries', ['hr.salaries']],
    ['WITH a AS (SELECT * FROM hr.salaries) SELECT * FROM a', ['hr.salaries']],
    ['SELECT * FROM/**/hr.salaries', ['hr.salaries']],
    ['SELECT * FROM /* a */ public.orders /* b */ JOIN /* c */ hr.salaries s ON TRUE', ['hr.salaries']],
    // A CTE names nothing outside the statement it stands in
    ['SELECT * FROM (WITH salaries AS (SELECT 1 AS n) SELECT * FROM salaries) x, salaries', ['salaries']],
    ['SELECT * FROM pg_catalog.pg_class', ['pg_catalog.pg_class']],
    ['SELECT * FROM pg_stat_activity', ['pg_stat_activity']],
    ['SELECT * FROM information_schema.tables', ['information_schema.tables']],
  ])('%s', (sql, relations) => {
    const out = check(sql);
    expect(out).toMatchObject({ status: 'refused', reason: 'not_a_dataset', relations });
    for (const r of relations) expect((out as { message: string }).message).toContain(r);
  });

  it.each(["dblink('host=x', 'SELECT 1') AS t(n int)", "query_to_xml('SELECT * FROM hr.salaries', true, true, '')", "pg_read_file('/etc/passwd')", 'pg_ls_dir(\'.\')', "hr.leak('x')"])(
    'a function that reads data is refused: %s',
    (fn) => {
      expect(check(`SELECT * FROM ${fn}`)).toMatchObject({ status: 'refused' });
      expect(check(`SELECT * FROM public.orders o, ${fn}`)).toMatchObject({ status: 'refused' });
    },
  );

  it('the message holds names only, and says how the dataset of that name is written', () => {
    const out = check("SELECT pay FROM hr.orders WHERE name = 'Ana'") as { message: string };
    expect(out.message).toContain('`public.orders`');
    expect(out.message).not.toContain('Ana');
    expect(out.message).not.toContain('SELECT pay');
  });

  it('a long or repeated name is clipped, and at most 10 are listed', () => {
    const many = Array.from({ length: 30 }, (_, i) => `hr.t${i}`).join(', ');
    expect(relationsOf(`SELECT * FROM ${many}`)).toHaveLength(10);
    expect((relationsOf(`SELECT * FROM hr.${'x'.repeat(5000)}`) as string[])[0].length).toBeLessThan(200);
  });
});

describe('checkDatasetsOnly: a statement that cannot be read for certain', () => {
  it.each<[string, SqlDialect]>([
    ["SELECT * FROM 'data.csv'", 'duckdb'],
    ['SELECT * FROM @stage/file', 'snowflake'],
    ['SELECT * FROM $1', 'postgresql'],
    ['TABLE hr.salaries', 'postgresql'],
    ['SELECT * FROM TABLE(hr.salaries)', 'snowflake'],
    ["SELECT * FROM public.orders WHERE a = 'x\\' OR b IN (SELECT 1 FROM hr.salaries) OR c = '", 'postgresql'],
  ])('is refused, never sent: %s (%s)', (sql, dialect) => {
    expect(check(sql, dialect)).toMatchObject({ status: 'refused' });
  });

  it('one that only its tokens can read is inconclusive over datasets and refused over anything else', () => {
    expect(check('SELECT SUBSTRING(o.note FROM 1 FOR 3) FROM public.orders o')).toEqual({ status: 'inconclusive' });
    // QUALIFY is no PostgreSQL grammar, and DuckDB is read with that one
    const over = (table: string) => `SELECT * FROM ${table} QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY day) = 1`;
    const tables: AllowedTable[] = [{ dataset: 'orders', database: null, schema: 'sales', table: 'orders' }];
    expect(checkDatasetsOnly(over('sales.orders'), 'duckdb', tables, null)).toEqual({ status: 'inconclusive' });
    expect(checkDatasetsOnly(over('hr.salaries'), 'duckdb', tables, null)).toMatchObject({ status: 'refused', relations: ['hr.salaries'] });
  });
});

describe('checkDatasetsOnly: names as each engine resolves them', () => {
  const one = (schema: string, table: string): AllowedTable[] => [{ dataset: 'd', database: null, schema, table }];
  it.each<[SqlDialect, AllowedTable[], string, boolean]>([
    ['postgresql', one('public', 'Orders'), 'public."Orders"', true],
    ['postgresql', one('public', 'Orders'), 'public.Orders', false],
    ['snowflake', one('PUBLIC', 'ORDERS'), 'public.orders', true],
    ['snowflake', one('PUBLIC', 'ORDERS'), 'orders', true],
    ['snowflake', one('PUBLIC', 'ORDERS'), 'public."orders"', false],
    ['snowflake', one('SALES', 'ORDERS'), 'orders', false],
    ['duckdb', one('sales', 'orders'), 'Sales.Orders', true],
    ['duckdb', one('main', 'orders'), 'orders', true],
    ['sqlserver', one('dbo', 'Orders'), '[dbo].[ORDERS]', true],
    ['sqlserver', one('dbo', 'Orders'), 'orders', true],
    ['sqlserver', one('hr', 'Orders'), 'orders', false],
    ['databricks', one('default', 'orders'), '`default`.`orders`', true],
    ['mysql', one('shop', 'orders'), '`shop`.`orders`', true],
    ['mysql', one('shop', 'orders'), 'orders', true],
    ['mysql', one('shop', 'orders'), 'hr.orders', false],
  ])('%s: %j as %s is a dataset: %s', (dialect, tables, name, ok) => {
    expect(check(`SELECT * FROM ${name}`, dialect, tables).status).toBe(ok ? 'passed' : 'refused');
  });

  it('a bare name two datasets have is refused; one a dataset has as its whole source is read', () => {
    const two = [...one('public', 'orders'), ...one('sales', 'orders')];
    expect(relationsOf('SELECT * FROM orders', 'postgresql', two)).toEqual(['orders']);
    expect(relationsOf('SELECT * FROM events', 'postgresql', [{ dataset: 'events', database: null, schema: null, table: 'events' }])).toBe('passed');
  });

  it('no generator of any dialect is a function that runs text, or reads a table or a file', () => {
    const all = Object.values(GENERATORS).flatMap((s) => [...s]);
    expect(all.filter((f) => /query|dblink|read|scan|glob|file|result|openrowset|table_function|sniff|pg_/.test(f))).toEqual([]);
  });

  it.each<[SqlDialect, string]>([
    ['duckdb', "read_csv('x.csv')"],
    ['duckdb', "query('SELECT 1')"],
    ['duckdb', "query_table('hr.salaries')"],
    ['duckdb', 'duckdb_tables()'],
    ['snowflake', 'TABLE(RESULT_SCAN(LAST_QUERY_ID()))'],
    ['sqlserver', "OPENROWSET('x', 'y', 'SELECT 1')"],
  ])('%s: %s is refused', (dialect, fn) => {
    expect(check(`SELECT * FROM ${fn}`, dialect).status).toBe('refused');
  });
});

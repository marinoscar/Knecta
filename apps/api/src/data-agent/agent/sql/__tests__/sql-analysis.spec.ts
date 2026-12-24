/**
 * DA4.3 (#336) — analyzeSql: tables, joins, columns, filters, grouping and
 * limit read from the statement, per dialect. A statement the parser cannot
 * read is never reported as parsed.
 */
import { analyzeSql, datasetOfTable, SqlAnalysis, SqlDialect, sqlDialectOf, SQL_PARSER_GRAMMARS, tableKey } from '../sql-analysis';

function parsed(sql: string, dialect: SqlDialect): SqlAnalysis {
  const result = analyzeSql(sql, dialect);
  if (!result.parsed) throw new Error(`expected the ${dialect} statement to parse: ${result.reason}`);
  return result;
}

const joinsOf = (a: SqlAnalysis) => a.joins.map((j) => ({ left: j.left, right: j.right, on: j.on }));

/** Identifier quoting per dialect. */
const QUOTE: Record<SqlDialect, (s: string) => string> = {
  postgresql: (s) => `"${s}"`,
  snowflake: (s) => `"${s}"`,
  duckdb: (s) => `"${s}"`,
  mysql: (s) => `\`${s}\``,
  databricks: (s) => `\`${s}\``,
  sqlserver: (s) => `[${s}]`,
};

const DIALECTS = Object.keys(QUOTE) as SqlDialect[];

describe('sqlDialectOf', () => {
  it('maps every connection type to a dialect, and data lakes to DuckDB', () => {
    expect(sqlDialectOf('postgresql')).toBe('postgresql');
    expect(sqlDialectOf('snowflake')).toBe('snowflake');
    expect(sqlDialectOf('mysql')).toBe('mysql');
    expect(sqlDialectOf('sqlserver')).toBe('sqlserver');
    expect(sqlDialectOf('databricks')).toBe('databricks');
    expect(sqlDialectOf('s3')).toBe('duckdb');
    expect(sqlDialectOf('azure_blob')).toBe('duckdb');
    expect(sqlDialectOf('oracle')).toBeNull();
    expect(sqlDialectOf(undefined)).toBeNull();
  });

  it('has a grammar for every dialect', () => {
    for (const d of DIALECTS) expect(SQL_PARSER_GRAMMARS[d].length).toBeGreaterThan(0);
  });
});

describe.each(DIALECTS)('analyzeSql (%s)', (dialect) => {
  const q = QUOTE[dialect];

  it('reads joins with aliases, filters, grouping and the limit', () => {
    const top = dialect === 'sqlserver';
    const sql =
      `SELECT ${top ? 'TOP 10 ' : ''}c.segment, SUM(oi.quantity) AS units FROM sales.order_items oi ` +
      'INNER JOIN sales.orders AS o ON oi.order_id = o.id ' +
      'LEFT JOIN sales.customers c ON o.customer_id = c.id ' +
      "WHERE o.status = 'shipped' AND oi.quantity > 2 AND c.region IN ('EU', 'US') " +
      `GROUP BY c.segment HAVING SUM(oi.quantity) > 100${top ? '' : ' LIMIT 10'}`;
    const a = parsed(sql, dialect);

    expect(a.tables).toEqual([
      { name: 'order_items', alias: 'oi', schema: 'sales' },
      { name: 'orders', alias: 'o', schema: 'sales' },
      { name: 'customers', alias: 'c', schema: 'sales' },
    ]);
    expect(joinsOf(a)).toEqual([
      { left: 'sales.order_items', right: 'sales.orders', on: [{ leftColumn: 'order_id', rightColumn: 'id' }] },
      { left: 'sales.orders', right: 'sales.customers', on: [{ leftColumn: 'customer_id', rightColumn: 'id' }] },
    ]);
    expect(a.joins.map((j) => j.type)).toEqual(['INNER JOIN', 'LEFT JOIN']);
    expect(a.filters).toEqual(
      expect.arrayContaining([
        { table: 'sales.orders', column: 'status', operator: '=', value: "'shipped'", clause: 'where' },
        { table: 'sales.order_items', column: 'quantity', operator: '>', value: '2', clause: 'where' },
        { table: 'sales.customers', column: 'region', operator: 'IN', value: "('EU', 'US')", clause: 'where' },
        { table: 'sales.order_items', column: 'quantity', operator: '>', value: '100', clause: 'having' },
      ]),
    );
    expect(a.columns).toEqual(expect.arrayContaining([{ table: 'sales.customers', column: 'segment' }]));
    expect(a.groupBy).toEqual(['sales.customers.segment']);
    expect(a.hasAggregate).toBe(true);
    expect(a.limit).toBe(10);
  });

  it('excludes CTE names and traces a join on a CTE to its base table', () => {
    const sql =
      'WITH per_customer AS (SELECT o.customer_id, SUM(o.amount) AS total FROM orders o GROUP BY o.customer_id) ' +
      'SELECT c.name, p.total FROM customers c JOIN per_customer p ON p.customer_id = c.id';
    const a = parsed(sql, dialect);

    expect(a.tables.map((t) => t.name)).toEqual(['orders', 'customers']);
    // The joined item (the CTE) is the right side, traced to orders
    expect(joinsOf(a)).toEqual([{ left: 'customers', right: 'orders', on: [{ leftColumn: 'id', rightColumn: 'customer_id' }] }]);
    expect(a.hasAggregate).toBe(true);
  });

  it('reads tables, joins and filters inside subqueries', () => {
    const sql =
      'SELECT x.customer_id, x.n FROM (SELECT o.customer_id, COUNT(*) AS n FROM orders o ' +
      "WHERE o.id IN (SELECT i.order_id FROM order_items i WHERE i.sku = 'A1') GROUP BY o.customer_id) x " +
      'JOIN customers c ON c.id = x.customer_id';
    const a = parsed(sql, dialect);

    expect(a.tables.map((t) => t.name).sort()).toEqual(['customers', 'order_items', 'orders']);
    expect(joinsOf(a)).toEqual([{ left: 'orders', right: 'customers', on: [{ leftColumn: 'customer_id', rightColumn: 'id' }] }]);
    expect(a.filters).toEqual(
      expect.arrayContaining([{ table: 'order_items', column: 'sku', operator: '=', value: "'A1'", clause: 'where' }]),
    );
  });

  it('reads a USING join', () => {
    const a = parsed('SELECT o.id FROM orders o LEFT JOIN customers c USING (customer_id)', dialect);
    expect(joinsOf(a)).toEqual([
      { left: 'orders', right: 'customers', on: [{ leftColumn: 'customer_id', rightColumn: 'customer_id' }] },
    ]);
  });

  it('reads quoted identifiers without their quotes', () => {
    const sql = `SELECT ${q('o')}.${q('Order Id')} FROM ${q('Sales')}.${q('Order Items')} ${q('o')} JOIN ${q('Sales')}.${q('Orders')} ${q('h')} ON ${q('o')}.${q('Order Id')} = ${q('h')}.${q('Id')} WHERE ${q('h')}.${q('Amount')} >= 5`;
    const a = parsed(sql, dialect);

    expect(a.tables).toEqual([
      { name: 'Order Items', alias: 'o', schema: 'Sales' },
      { name: 'Orders', alias: 'h', schema: 'Sales' },
    ]);
    expect(joinsOf(a)).toEqual([
      { left: 'Sales.Order Items', right: 'Sales.Orders', on: [{ leftColumn: 'Order Id', rightColumn: 'Id' }] },
    ]);
    expect(a.filters).toEqual([{ table: 'Sales.Orders', column: 'Amount', operator: '>=', value: '5', clause: 'where' }]);
  });

  it('reads a comma join from the WHERE equalities', () => {
    const a = parsed("SELECT o.id FROM orders o, customers c WHERE o.customer_id = c.id AND c.region = 'EU'", dialect);
    expect(joinsOf(a)).toEqual([{ left: 'orders', right: 'customers', on: [{ leftColumn: 'customer_id', rightColumn: 'id' }] }]);
    expect(a.joins[0].type).toBe('IMPLICIT');
    expect(a.filters).toEqual([{ table: 'customers', column: 'region', operator: '=', value: "'EU'", clause: 'where' }]);
  });

  it('returns parsed: false for a statement it cannot read, never a partial analysis', () => {
    const result = analyzeSql('SELEC amount FRM orders WHERE', dialect);
    expect(result.parsed).toBe(false);
    expect((result as { reason: string }).reason).toMatch(/^parse_error/);
    // The reason never carries the SQL
    expect((result as { reason: string }).reason).not.toContain('orders');
  });
});

describe('analyzeSql — dialect specifics and refusals', () => {
  it('reads a Databricks three-part name with backticks', () => {
    const a = parsed('SELECT o.id FROM `main`.`sales`.`orders` o JOIN main.sales.customers c ON o.customer_id = c.id', 'databricks');
    expect(a.tables).toEqual([
      { name: 'orders', alias: 'o', schema: 'sales', database: 'main' },
      { name: 'customers', alias: 'c', schema: 'sales', database: 'main' },
    ]);
    expect(joinsOf(a)).toEqual([{ left: 'sales.orders', right: 'sales.customers', on: [{ leftColumn: 'customer_id', rightColumn: 'id' }] }]);
  });

  it('reads a Snowflake QUALIFY statement', () => {
    const a = parsed('SELECT id FROM orders QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY id) = 1', 'snowflake');
    expect(a.tables.map((t) => t.name)).toEqual(['orders']);
    // A window function is not an aggregate
    expect(a.hasAggregate).toBe(false);
  });

  it('reads the SQL Server FETCH limit and the MySQL offset form', () => {
    expect(parsed('SELECT id FROM orders ORDER BY id OFFSET 0 ROWS FETCH NEXT 25 ROWS ONLY', 'sqlserver').limit).toBe(25);
    expect(parsed('SELECT id FROM orders LIMIT 5, 20', 'mysql').limit).toBe(20);
    expect(parsed('SELECT id FROM orders LIMIT 7 OFFSET 3', 'postgresql').limit).toBe(7);
  });

  it('reads BETWEEN, IS NULL and a filter on a function of a column', () => {
    const a = parsed(
      "SELECT id FROM orders WHERE amount BETWEEN 1 AND 5 AND shipped_at IS NULL AND LOWER(status) = 'open' AND order_date >= CURRENT_DATE - INTERVAL '30 days'",
      'postgresql',
    );
    expect(a.filters).toEqual([
      { table: 'orders', column: 'amount', operator: 'BETWEEN', value: '1 AND 5', clause: 'where' },
      { table: 'orders', column: 'shipped_at', operator: 'IS', value: 'NULL', clause: 'where' },
      { table: 'orders', column: 'status', operator: '=', value: "'open'", clause: 'where' },
      { table: 'orders', column: 'order_date', operator: '>=', value: null, clause: 'where' },
    ]);
  });

  it('refuses several statements, a write, an empty statement and an unknown dialect', () => {
    expect(analyzeSql('SELECT 1 FROM a; SELECT 2 FROM b', 'postgresql')).toEqual({ parsed: false, reason: expect.stringMatching(/^multiple_statements/) });
    expect(analyzeSql('DELETE FROM orders', 'postgresql')).toEqual({ parsed: false, reason: expect.stringMatching(/^not_a_query/) });
    expect(analyzeSql('   ', 'postgresql')).toEqual({ parsed: false, reason: expect.stringMatching(/^empty_statement/) });
    expect(analyzeSql('SELECT 1', 'oracle' as SqlDialect)).toEqual({ parsed: false, reason: expect.stringMatching(/^unsupported_dialect/) });
  });

  it('accepts one statement with a trailing semicolon', () => {
    expect(parsed('SELECT id FROM orders;', 'postgresql').tables).toEqual([{ name: 'orders', alias: null, schema: null }]);
  });

  it('reads both sides of a UNION', () => {
    const a = parsed('SELECT id FROM orders UNION ALL SELECT id FROM returns', 'postgresql');
    expect(a.tables.map((t) => t.name)).toEqual(['orders', 'returns']);
  });

  it('names a join side that cannot be traced by its derived alias (no matching table)', () => {
    const a = parsed(
      'WITH t AS (SELECT customer_id + 0 AS k FROM orders) SELECT c.id FROM customers c JOIN t ON t.k = c.id',
      'postgresql',
    );
    expect(a.joins).toHaveLength(1);
    expect(a.joins[0].left).toBe('customers');
    expect(a.joins[0].right).toBe('t');
    expect(a.tables.map(tableKey)).not.toContain('t');
  });
});

describe('datasetOfTable', () => {
  const datasets = [
    { name: 'orders', source: 'warehouse.sales.orders' },
    { name: 'legacy_orders', source: 'warehouse.legacy.orders' },
    { name: 'customers', source: 'warehouse.sales.customers' },
    { name: 'Order Items', source: '"Sales"."Order Items"' },
  ];

  it('matches by schema and table, and needs the schema when the table name is not unique', () => {
    expect(datasetOfTable({ name: 'orders', schema: 'sales' }, datasets)).toBe('orders');
    expect(datasetOfTable({ name: 'ORDERS', schema: 'LEGACY' }, datasets)).toBe('legacy_orders');
    expect(datasetOfTable({ name: 'orders', schema: null }, datasets)).toBeNull();
    expect(datasetOfTable({ name: 'customers', schema: null }, datasets)).toBe('customers');
    expect(datasetOfTable({ name: 'Order Items', schema: 'Sales' }, datasets)).toBe('Order Items');
    expect(datasetOfTable({ name: 'nope', schema: null }, datasets)).toBeNull();
  });
});

/**
 * DA4.3 (#336) — DuckDB table names come from the SQL analysis, with the
 * regular expression as the fallback when the statement cannot be parsed.
 */
import { extractTableNamesFromSql, tableNamesForDuckDb, viewsToRegister } from '../datalake-base.driver';

const entry = (name: string) => ({ uri: `s3://bucket/${name}.parquet`, partitioned: false });

describe('tableNamesForDuckDb', () => {
  it('excludes CTE names and subquery aliases, which the regular expression registers as tables', () => {
    const sql =
      'WITH recent AS (SELECT * FROM orders WHERE order_date > DATE \'2024-01-01\') ' +
      'SELECT c.name, x.n FROM customers c JOIN (SELECT customer_id, COUNT(*) AS n FROM recent GROUP BY customer_id) x ' +
      'ON x.customer_id = c.id JOIN recent r ON r.customer_id = c.id';
    expect(tableNamesForDuckDb(sql).sort()).toEqual(['customers', 'orders']);
    expect(extractTableNamesFromSql(sql)).toContain('recent');
  });

  it('finds tables in IN and EXISTS subqueries', () => {
    const sql = 'SELECT id FROM orders o WHERE EXISTS (SELECT 1 FROM returns r WHERE r.order_id = o.id) AND o.sku IN (SELECT sku FROM products)';
    expect(tableNamesForDuckDb(sql).sort()).toEqual(['orders', 'products', 'returns']);
  });

  it('falls back to the regular expression when the statement cannot be parsed', () => {
    const sql = 'SELECT id FROM orders QUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY id) = 1';
    expect(tableNamesForDuckDb(sql)).toEqual(extractTableNamesFromSql(sql));
    expect(tableNamesForDuckDb(sql)).toEqual(['orders']);
  });
});

describe('viewsToRegister', () => {
  const manifest = { orders: entry('orders'), Customers: entry('customers'), products: entry('products') };

  it('registers only the manifest tables the statement reads (names are case-insensitive)', () => {
    expect(viewsToRegister(manifest, 'SELECT o.id FROM orders o JOIN customers c ON o.customer_id = c.id')).toEqual({
      orders: manifest.orders,
      Customers: manifest.Customers,
    });
  });

  it('keeps the whole manifest when the statement cannot be parsed or reads a table the manifest lacks', () => {
    expect(viewsToRegister(manifest, 'SELEC nonsense')).toBe(manifest);
    expect(viewsToRegister(manifest, 'SELECT id FROM orders JOIN warehouses w ON w.id = orders.warehouse_id')).toBe(manifest);
  });
});

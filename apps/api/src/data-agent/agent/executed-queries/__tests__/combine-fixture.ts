/**
 * Shared by the `standaloneSql` specs (DA4.20): two findings of the fixture
 * warehouse, a DuckDB combine over them, and a way to run that combine over
 * finding tables built from result rows.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const duckdb = require('duckdb');

export const REVENUE_BY_REGION = `
SELECT r.region_name, SUM(oi.line_total) AS revenue
FROM knecta_bench.order_items oi
JOIN knecta_bench.orders o ON o.order_id = oi.order_id
JOIN knecta_bench.stores s ON s.store_id = o.store_id
JOIN knecta_bench.states st ON st.state_code = s.state_code
JOIN knecta_bench.regions r ON r.region_id = st.region_id
WHERE o.status <> 'cancelled'
GROUP BY r.region_name;`;

export const ORDERS_BY_REGION = `
SELECT r.region_name, COUNT(DISTINCT o.order_id) AS orders
FROM knecta_bench.orders o
JOIN knecta_bench.stores s ON s.store_id = o.store_id
JOIN knecta_bench.states st ON st.state_code = s.state_code
JOIN knecta_bench.regions r ON r.region_id = st.region_id
WHERE o.status <> 'cancelled'
GROUP BY r.region_name`;

/** DuckDB combine over the two finding tables, with its own WITH clause. */
export const COMBINE = `
WITH joined AS (
  SELECT a.region_name, a.revenue, b.orders
  FROM finding_a a
  JOIN finding_b b ON b.region_name = a.region_name
)
SELECT region_name, revenue, orders, ROUND(revenue / orders, 2) AS revenue_per_order
FROM joined
ORDER BY region_name;`;

/** Rows as comparable text: numbers to 2 decimals, everything else as a string. */
export function normalizeRows(rows: unknown[][]): string[] {
  return rows.map((r) =>
    r
      .map((v) => {
        if (v === null || v === undefined) return 'NULL';
        const n = typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : null;
        return n !== null ? n.toFixed(2) : String(v);
      })
      .join('|'),
  );
}

/** A DuckDB holding `finding_<id>` tables built from result rows (all columns as DOUBLE or VARCHAR). */
export async function combineOnDuckDb(findings: Array<{ id: string; columns: string[]; rows: unknown[][] }>, combineSql: string): Promise<unknown[][]> {
  const db = new duckdb.Database(':memory:');
  const exec = (sql: string) => new Promise<void>((res, rej) => db.exec(sql, (e: Error | null) => (e ? rej(e) : res())));
  const all = (sql: string) =>
    new Promise<unknown[][]>((res, rej) =>
      db.all(sql, (e: Error | null, rows: Record<string, unknown>[]) => (e ? rej(e) : res(rows.map((r) => Object.values(r))))),
    );
  try {
    for (const f of findings) {
      const numeric = f.columns.map((_, i) => f.rows.every((r) => r[i] === null || !isNaN(Number(r[i]))));
      await exec(`CREATE TABLE finding_${f.id} (${f.columns.map((c, i) => `"${c}" ${numeric[i] ? 'DOUBLE' : 'VARCHAR'}`).join(', ')})`);
      for (const r of f.rows) {
        const values = r.map((v, i) => (v === null ? 'NULL' : numeric[i] ? String(Number(v)) : `'${String(v).replace(/'/g, "''")}'`));
        await exec(`INSERT INTO finding_${f.id} VALUES (${values.join(', ')})`);
      }
    }
    return await all(combineSql.trim().replace(/;\s*$/, ''));
  } finally {
    db.close();
  }
}

/**
 * DA4.20 (#353) against the PostgreSQL fixture warehouse: the `standaloneSql`
 * of a DuckDB combine returns the same rows on the warehouse as the combine
 * over the finding tables. The findings run on PostgreSQL, their rows are
 * loaded into DuckDB as `finding_<id>` tables, the combine runs there; the
 * standalone statement is dry-run (EXPLAIN) and then run on PostgreSQL.
 *
 * Opt-in: runs only when STANDALONE_SQL_IT=1. Needs the fixture loaded
 * (`npm run benchmark:fixture`) in BENCHMARK_DB_NAME on POSTGRES_*:
 *
 *   POSTGRES_HOST=localhost BENCHMARK_DB_NAME=knecta_benchmark_353 npm run benchmark:fixture
 *   STANDALONE_SQL_IT=1 POSTGRES_HOST=localhost POSTGRES_PORT=5432 BENCHMARK_DB_NAME=knecta_benchmark_353 \
 *   npx jest --config ./test/jest.config.js standalone-sql.pg
 */
import { Warehouse, warehouseConfigFromEnv } from './benchmark/lib/warehouse';
import { attachStandaloneSql, CombineDependency } from '../src/data-agent/agent/executed-queries/standalone-sql';
import {
  COMBINE,
  combineOnDuckDb,
  normalizeRows,
  ORDERS_BY_REGION,
  REVENUE_BY_REGION,
} from '../src/data-agent/agent/executed-queries/__tests__/combine-fixture';

const describeIf = process.env.STANDALONE_SQL_IT === '1' ? describe : describe.skip;

const dep = (findingId: string, sql: string): CombineDependency => ({
  findingId,
  query: { sql, engine: 'warehouse', dialect: 'postgresql', runnableOnSource: true, truncated: false },
});

describeIf('standaloneSql on the PostgreSQL fixture warehouse (DA4.20)', () => {
  const warehouse = new Warehouse(warehouseConfigFromEnv());
  beforeAll(() => warehouse.connect());
  afterAll(() => warehouse.close());

  it('returns the same rows as the DuckDB combine over the finding tables', async () => {
    const a = await warehouse.query(REVENUE_BY_REGION);
    const b = await warehouse.query(ORDERS_BY_REGION);
    expect(a.rows.length).toBeGreaterThan(1);
    const combined = await combineOnDuckDb(
      [
        { id: 'a', ...a },
        { id: 'b', ...b },
      ],
      COMBINE,
    );

    const dryRun = async (sql: string) => {
      try {
        await warehouse.query(`EXPLAIN ${sql}`);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    };
    const out = await attachStandaloneSql(
      { combineSql: COMBINE, dependencies: [dep('a', REVENUE_BY_REGION), dep('b', ORDERS_BY_REGION)], warehouseDialect: 'postgresql' },
      dryRun,
    );
    expect(out.reason).toBeUndefined();
    const standalone = await warehouse.query(out.standaloneSql!);
    expect(normalizeRows(standalone.rows)).toEqual(normalizeRows(combined));
  });

  it('leaves standaloneSql absent when the combine uses syntax the warehouse lacks', async () => {
    const duckOnly = 'SELECT region_name, revenue FROM finding_a QUALIFY ROW_NUMBER() OVER (ORDER BY revenue DESC) = 1';
    const out = await attachStandaloneSql(
      { combineSql: duckOnly, dependencies: [dep('a', REVENUE_BY_REGION)], warehouseDialect: 'postgresql' },
      async (sql) => {
        try {
          await warehouse.query(`EXPLAIN ${sql}`);
          return null;
        } catch (e) {
          return (e as Error).message;
        }
      },
    );
    expect(out.standaloneSql).toBeUndefined();
  });
});

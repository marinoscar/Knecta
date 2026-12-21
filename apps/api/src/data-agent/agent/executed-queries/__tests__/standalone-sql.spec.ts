import { DuckFixture } from '../../../../../test/benchmark/fixture/duckdb-fixture';
import { attachStandaloneSql, buildStandaloneSql, CombineDependency, referencedFindingTables, warehouseDryRun } from '../standalone-sql';

import { COMBINE, combineOnDuckDb, normalizeRows, ORDERS_BY_REGION, REVENUE_BY_REGION } from './combine-fixture';

/**
 * DA4.20 (#353): the `standaloneSql` of a DuckDB combine query. The builder is
 * pure; the "same rows" test runs the findings on a copy of the fixture
 * warehouse, loads their rows into a separate DuckDB as `finding_<id>` tables,
 * runs the combine there, and compares with the standalone statement run on
 * the warehouse. `test/standalone-sql.pg.integration.spec.ts` does the same on
 * the PostgreSQL fixture.
 */

const dep = (findingId: string, sql: string, over: Partial<CombineDependency['query']> = {}): CombineDependency => ({
  findingId,
  query: { sql, engine: 'warehouse', dialect: 'postgresql', runnableOnSource: true, truncated: false, ...over },
});

describe('buildStandaloneSql (DA4.20)', () => {
  it('puts the dependencies first as finding_<id> CTEs and merges the combine statement WITH clause', () => {
    const built = buildStandaloneSql({ combineSql: COMBINE, dependencies: [dep('a', REVENUE_BY_REGION), dep('b', ORDERS_BY_REGION)], warehouseDialect: 'postgresql' });
    expect(built.ok).toBe(true);
    const sql = (built as { sql: string }).sql;
    expect(sql.startsWith('WITH\nfinding_a AS (\nSELECT r.region_name')).toBe(true);
    expect(sql).toContain('GROUP BY r.region_name\n),\nfinding_b AS (');
    // The dependency's trailing semicolon is dropped; the combine CTE follows the findings in one WITH
    expect(sql).not.toMatch(/;\s*\n\)/);
    expect(sql).toContain('),\njoined AS (');
    expect(sql.match(/\bWITH\b/g)).toHaveLength(1);
  });

  it('builds a plain combine statement after the CTEs', () => {
    const built = buildStandaloneSql({
      combineSql: 'SELECT a.region_name FROM finding_a a',
      dependencies: [dep('a', 'SELECT region_name FROM knecta_bench.regions')],
      warehouseDialect: 'postgresql',
    });
    expect(built).toEqual({ ok: true, sql: 'WITH\nfinding_a AS (\nSELECT region_name FROM knecta_bench.regions\n)\nSELECT a.region_name FROM finding_a a' });
  });

  it.each([
    ['a dependency that ran on DuckDB', [dep('a', 'SELECT 1', { engine: 'duckdb', runnableOnSource: false })], 'did not run on the warehouse'],
    ['a dependency from another warehouse', [dep('a', 'SELECT 1', { dialect: 'snowflake' })], 'another warehouse'],
    ['a truncated dependency', [dep('a', 'SELECT 1', { truncated: true })], 'truncated'],
    ['a failed dependency', [dep('a', 'SELECT 1', { error: 'boom' })], 'failed'],
    ['a finding id that is not a plain name', [dep('a-1', 'SELECT 1')], 'not a plain name'],
    ['no dependencies', [], 'no dependencies'],
  ])('refuses %s', (_label, deps, reason) => {
    const built = buildStandaloneSql({ combineSql: 'SELECT * FROM finding_a', dependencies: deps as CombineDependency[], warehouseDialect: 'postgresql' });
    expect(built.ok).toBe(false);
    expect((built as { reason: string }).reason).toContain(reason);
  });

  it('refuses a combine statement that reads a finding table that is not a dependency', () => {
    const built = buildStandaloneSql({ combineSql: 'SELECT * FROM finding_a JOIN finding_c USING (k)', dependencies: [dep('a', 'SELECT 1 AS k')], warehouseDialect: 'postgresql' });
    expect(built).toEqual({ ok: false, reason: 'the combine statement reads finding_c, which is not a dependency' });
  });

  it('refuses a file source (the run is DuckDB end to end) and a recursive combine', () => {
    expect(buildStandaloneSql({ combineSql: 'SELECT * FROM finding_a', dependencies: [dep('a', 'SELECT 1', { dialect: 'duckdb' })], warehouseDialect: 'duckdb' }).ok).toBe(false);
    expect(
      buildStandaloneSql({ combineSql: 'WITH RECURSIVE x AS (SELECT * FROM finding_a) SELECT * FROM x', dependencies: [dep('a', 'SELECT 1')], warehouseDialect: 'postgresql' }).ok,
    ).toBe(false);
  });

  it('refuses a dependency with ORDER BY or its own WITH on SQL Server, where a CTE body cannot hold them', () => {
    const deps = [dep('a', 'SELECT TOP 5 x FROM t ORDER BY x', { dialect: 'sqlserver' })];
    expect(buildStandaloneSql({ combineSql: 'SELECT * FROM finding_a', dependencies: deps, warehouseDialect: 'sqlserver' }).ok).toBe(false);
    const ok = [dep('a', 'SELECT x FROM t', { dialect: 'sqlserver' })];
    expect(buildStandaloneSql({ combineSql: 'SELECT * FROM finding_a', dependencies: ok, warehouseDialect: 'sqlserver' }).ok).toBe(true);
  });

  it('reads finding tables outside comments and string literals only', () => {
    expect(referencedFindingTables("SELECT 'finding_x' AS s FROM finding_a -- finding_y\n/* finding_z */")).toEqual(['finding_a']);
  });
});

describe('attachStandaloneSql (DA4.20)', () => {
  const input = { combineSql: COMBINE, dependencies: [dep('a', REVENUE_BY_REGION), dep('b', ORDERS_BY_REGION)], warehouseDialect: 'postgresql' };

  it('keeps the statement only when the dry run on the warehouse passes, and never executes it', async () => {
    const discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true } }), executeQuery: jest.fn() };
    const out = await attachStandaloneSql(input, warehouseDryRun(discovery, 'conn', 'db'));
    expect(out.standaloneSql).toContain('finding_a AS (');
    expect(discovery.validateQuery).toHaveBeenCalledWith('conn', out.standaloneSql, 'db');
    expect(discovery.executeQuery).not.toHaveBeenCalled();
  });

  it('leaves standaloneSql absent when the dry run fails, is skipped or throws', async () => {
    for (const validateQuery of [
      jest.fn().mockResolvedValue({ data: { ok: false, error: 'function round(double precision, integer) does not exist' } }),
      jest.fn().mockResolvedValue({ data: { ok: true, skipped: true } }),
      jest.fn().mockRejectedValue(Object.assign(new Error('read-only'), { code: 'READ_ONLY_VIOLATION' })),
    ]) {
      const out = await attachStandaloneSql(input, warehouseDryRun({ validateQuery } as any, 'conn'));
      expect(out.standaloneSql).toBeUndefined();
      expect(out.reason).toBe('the combined statement failed its dry run on the warehouse');
    }
  });
});

describe('standaloneSql returns the combine rows on the fixture warehouse (DuckDB copy)', () => {
  let warehouse: DuckFixture;
  beforeAll(async () => {
    warehouse = await DuckFixture.create();
  });
  afterAll(() => warehouse.close());

  it('gives the same rows as the combine over the finding tables', async () => {
    const a = await warehouse.query(REVENUE_BY_REGION.trim().replace(/;$/, ''));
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
      { combineSql: COMBINE, dependencies: [dep('a', REVENUE_BY_REGION, { dialect: 'duckdb_fixture' }), dep('b', ORDERS_BY_REGION, { dialect: 'duckdb_fixture' })], warehouseDialect: 'duckdb_fixture' },
      dryRun,
    );
    expect(out.reason).toBeUndefined();
    const standalone = await warehouse.query(out.standaloneSql!);
    expect(normalizeRows(standalone.rows)).toEqual(normalizeRows(combined));
  });
});

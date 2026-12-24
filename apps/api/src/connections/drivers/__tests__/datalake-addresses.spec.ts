/**
 * #650: every path that sends SQL to a data lake reads the table that the
 * dataset's `source` names: its bucket or container, its folder, and a single
 * file or a partitioned folder. The services and drivers are the real ones,
 * over Parquet files on the local disk and a real DuckDB (`fake-lake.ts`).
 * Each row says which file it is from.
 */
import { randomBytes } from 'crypto';
import { createLake, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());
jest.mock('@azure/storage-blob', () => jest.requireActual('./fake-lake').fakeAzureSdk());

import { DiscoveryService } from '../../../discovery/discovery.service';
import { WarehouseConnectionPool } from '../../pool/warehouse-connection-pool.service';
import { runValidatedQuery } from '../../../data-agent/agent/utils/validated-query';
import { tableRefOfSource } from '../../../data-agent/agent/research/corroboration-sql';
import { dryRunVerifiedQuery } from '../../../ontologies/verified-queries/verified-query-dry-run';
import { buildMetricSql } from '../../../benchmarks/generated/semantic-model-score';

let duckdbInstalled = true;
try {
  require('duckdb');
} catch {
  duckdbInstalled = false;
}
const describeIfDuckDB = duckdbInstalled ? describe : describe.skip;

const rows = (origin: string, n: number) => `SELECT i AS id, '${origin}' AS origin FROM range(${n}) t(i)`;

const LAKE = {
  'my-lake/sales/orders.parquet': rows('sales/orders', 3),
  // Tables of the same name that must not be read in place of it
  'my-lake/default/orders.parquet': rows('default/orders', 50),
  'other-lake/sales/orders.parquet': rows('other-lake', 7),
  'my-lake/sales/customers.parquet': rows('sales/customers', 4),
  'my-lake/sales/events/year=2024/part-0.parquet': rows('sales/events', 5),
  'my-lake/default/regions.parquet': rows('default/regions', 2),
  'my-lake/main/orders.parquet': rows('main/orders', 9),
  'my-lake/flags.parquet': rows('root/flags', 6),
  'my-lake/my-lake/nested.parquet': rows('my-lake/nested', 8),
  'my-lake/data-imports/i1/tables/sheet1.parquet': rows('import/sheet1', 11),
};

const S3 = { dbType: 's3', host: 'us-east-1', databaseName: null, options: { bucket: 'my-lake' } as object | null };
const AZURE = { ...S3, dbType: 'azure_blob', host: 'https://acct.blob.core.windows.net', options: { containerName: 'my-lake' } };

const base = { id: 'c1', port: 443, username: 'user', encryptedCredential: null, useSsl: true };

describeIfDuckDB.each([
  ['s3', S3],
  ['azure_blob', AZURE],
])('tables of a data lake (%s)', (_type, connection) => {
  let pool: WarehouseConnectionPool;
  let statements: string[];

  /** A service over one stored connection, with the pool the application has. */
  const serviceFor = (stored: object, pooled = true) => {
    const prisma = { dataConnection: { findUnique: async () => ({ ...base, ...stored }) } };
    const service = new DiscoveryService(prisma as never);
    Object.assign(service, { warehousePool: pooled ? pool : undefined });
    return service;
  };
  const noDatabase = { ...connection, options: null };
  const originsOf = async (service: DiscoveryService, sql: string, database?: string) =>
    (await service.executeQuery('c1', sql, 100, database)).data.rows.map((r) => r[0]);
  const originSql = (table: string) => `SELECT DISTINCT origin FROM ${table}`;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await createLake(LAKE);
  });
  afterAll(() => {
    removeLake();
    delete process.env.ENCRYPTION_KEY;
  });
  beforeEach(() => {
    pool = new WarehouseConnectionPool();
    statements = useLakeInDuckDb();
  });
  afterEach(async () => {
    await pool.onModuleDestroy();
    jest.restoreAllMocks();
  });

  // ── SQL that Knecta writes ──

  describe('profiling, value index, relationship proof and key reads', () => {
    it.each([
      ['a bucket or container on the connection', () => connection],
      ['none on the connection', () => noDatabase],
    ])('read the table of the source, with %s', async (_name, stored) => {
      const service = serviceFor(stored());
      const at = ['c1', 'my-lake', 'sales', 'orders'] as const;

      expect((await service.profileColumnStats(...at, [{ name: 'id', kind: 'numeric' }], 1000)).data).toMatchObject({
        sampledRows: 3,
        columns: [{ distinctCount: 3 }],
      });
      expect((await service.getTopColumnValues(...at, 'origin', 1000, 5)).data).toEqual(['sales/orders']);
      expect(await service.getDistinctColumnValues(...at, 'origin', undefined, 10, null)).toEqual(['sales/orders']);
      expect((await service.runRelationshipProof('c1', 'my-lake', { kind: 'uniqueness', schema: 'sales', table: 'orders', columns: ['id'] })).data).toMatchObject({
        rows: 3,
        distinct: 3,
      });
    });

    it('proves a relationship between folders, one side partitioned', async () => {
      const { data } = await serviceFor(connection).runRelationshipProof('c1', 'my-lake', {
        kind: 'containment',
        from: { schema: 'default', table: 'regions', columns: ['id'] },
        to: { schema: 'sales', table: 'events', columns: ['id'] },
        castToText: false,
      });
      expect(data).toMatchObject({ fromRows: 2, orphanRows: 0 });
    });

    it('reads the keys of the table of the source for a proof across connections', async () => {
      const { data } = await serviceFor(connection).readKeys('c1', 'my-lake', {
        kind: 'sample',
        table: { schema: 'sales', table: 'orders', columns: [{ name: 'id', kind: 'number' }] },
        limit: 100,
      } as never);
      expect(JSON.stringify(data).match(/"\d+"/g)).toHaveLength(3);
    });

    it('reads another bucket than the one of the connection when the source names it', async () => {
      const service = serviceFor(connection);
      expect((await service.getTopColumnValues('c1', 'other-lake', 'sales', 'orders', 'origin', 100, 5)).data).toEqual(['other-lake']);
      expect(await originsOf(service, originSql('sales.orders'), 'other-lake')).toEqual(['other-lake']);
    });

    it('reads files that are in no folder', async () => {
      const service = serviceFor(connection);
      expect((await service.getTopColumnValues('c1', 'my-lake', '_root', 'flags', 'origin', 100, 5)).data).toEqual(['root/flags']);
      expect((await service.listColumns('c1', 'my-lake', '_root', 'flags')).data.map((c) => c.name)).toEqual(['id', 'origin']);
    });
  });

  // ── SQL of the agent, a metric or a person ──

  describe('statements', () => {
    it.each([
      ['the source as it is', '"my-lake"."sales"."orders"', 'sales/orders'],
      ['schema and table', 'sales.orders', 'sales/orders'],
      ['another database', '"other-lake".sales.orders', 'other-lake'],
      ['the folder `default`', '"default".orders', 'default/orders'],
      ['a folder `main`', 'main.orders', 'main/orders'],
      ['a partitioned table', 'sales.events', 'sales/events'],
      ['a file in no folder', '_root.flags', 'root/flags'],
      ['a bare name that one folder has', 'customers', 'sales/customers'],
      ['a bare name in the folder `default`', 'regions', 'default/regions'],
      ['a bare name of a partitioned table', 'events', 'sales/events'],
      ['a bare name of a file in no folder', 'flags', 'root/flags'],
      ['a bare name in other letter case', 'CUSTOMERS', 'sales/customers'],
    ])('%s', async (_name, table, origin) => {
      const pooled = serviceFor(connection);
      expect((await pooled.validateQuery('c1', originSql(table), 'my-lake')).data).toEqual({ ok: true });
      expect(await originsOf(pooled, originSql(table), 'my-lake')).toEqual([origin]);
      expect(await originsOf(serviceFor(connection, false), originSql(table), 'my-lake')).toEqual([origin]);
      expect(await originsOf(serviceFor(connection), originSql(table))).toEqual([origin]);
      expect(await originsOf(serviceFor(noDatabase), originSql(table), 'my-lake')).toEqual([origin]);
    });

    it('does not guess between folders with a table of one name: it says where they are', async () => {
      const service = serviceFor(connection);
      const { data } = await service.validateQuery('c1', originSql('orders'), 'my-lake');
      expect(data).toMatchObject({ ok: false, error: expect.stringMatching(/^Ambiguous table name "orders".*"sales"\."orders".*Write it as schema\.table$/) });
      await expect(service.executeQuery('c1', originSql('orders'), 10, 'my-lake')).rejects.toThrow('Ambiguous table name');
    });

    it('says that a table does not exist, and that a bucket is not known', async () => {
      const { data } = await serviceFor(connection).validateQuery('c1', originSql('nope'), 'my-lake');
      expect(data).toEqual({ ok: false, error: 'Catalog Error: Table with name nope does not exist!' });
      const unknown = await serviceFor(noDatabase).validateQuery('c1', originSql('sales.orders'));
      expect(unknown.data).toMatchObject({ ok: false, error: expect.stringContaining('No bucket or container is known') });
      expect(await originsOf(serviceFor(noDatabase), originSql('"my-lake".sales.orders'))).toEqual(['sales/orders']);
    });

    it('joins the same table name of two folders and of two buckets in one statement', async () => {
      const sql =
        'SELECT a.origin, b.origin AS b, c.origin AS c FROM sales.orders a ' +
        'JOIN "default".orders b ON b.id = a.id JOIN "other-lake".sales.orders c ON c.id = a.id LIMIT 1';
      const { data } = await serviceFor(connection).executeQuery('c1', sql, 10, 'my-lake');
      expect(data.rows).toEqual([['sales/orders', 'default/orders', 'other-lake']]);
    });

    it('never reads the view of an earlier statement on a pooled session', async () => {
      pool.configure({ maxPerKey: 1 });
      const service = serviceFor({ ...connection, options: { ...connection.options, defaultSchema: 'sales' } });
      for (const [table, origin] of [
        ['orders', 'sales/orders'],
        ['main.orders', 'main/orders'],
        ['orders', 'sales/orders'],
        ['"my-lake".sales.orders', 'sales/orders'],
        // A folder with the name of its bucket, after a statement that named the bucket
        ['"my-lake".nested', 'my-lake/nested'],
        ['"my-lake"."my-lake".nested', 'my-lake/nested'],
      ]) {
        expect(await originsOf(service, originSql(table), 'my-lake')).toEqual([origin]);
      }
      expect(pool.stats('c1')).toMatchObject({ idle: 1, keys: 1 });
    });

    it('reads a statement the parser cannot read, CTE included', async () => {
      const sql =
        'WITH orders AS (SELECT * FROM "my-lake"."sales"."orders") ' +
        'SELECT origin FROM orders QUALIFY ROW_NUMBER() OVER (PARTITION BY origin ORDER BY id) = 1';
      expect(await originsOf(serviceFor(connection), sql, 'my-lake')).toEqual(['sales/orders']);
    });

    it('runs with the configuration locked, and refuses a write before it reaches DuckDB', async () => {
      const service = serviceFor(connection);
      await originsOf(service, originSql('"my-lake".sales.orders'), 'my-lake');
      const locked = statements.indexOf('SET lock_configuration = true;');
      expect(locked).toBeGreaterThan(-1);
      expect(statements.findIndex((s) => s.startsWith('ATTACH'))).toBeGreaterThan(locked);
      await expect(service.executeQuery('c1', `ATTACH ':memory:' AS x`, 1, 'my-lake')).rejects.toThrow('read-only');
    });
  });

  it('a data import reads its own tables, bare or with their source', async () => {
    const service = serviceFor({ ...connection, options: { ...connection.options, pathPrefix: 'data-imports/i1/tables' } });
    expect((await service.listSchemas('c1', 'my-lake')).data.map((s) => s.name)).toEqual(['_root']);
    expect((await service.getTopColumnValues('c1', 'my-lake', '_root', 'sheet1', 'origin', 100, 5)).data).toEqual(['import/sheet1']);
    for (const table of ['sheet1', '_root.sheet1', '"my-lake"."_root"."sheet1"']) {
      expect(await originsOf(service, originSql(table), 'my-lake')).toEqual(['import/sheet1']);
    }
  });

  it('metric dry runs, second routes, verified queries and the Data Agent get the table of the source', async () => {
    const service = serviceFor(connection);
    const dataset = { name: 'orders', source: 'my-lake.sales.orders', fields: [] };
    const metric = { name: 'n', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(orders.id)' }] } };
    const built = buildMetricSql({ semantic_model: [{ name: 'm', datasets: [dataset], relationships: [], metrics: [metric] }] }, metric as never);
    expect(built).toHaveProperty('sql');
    const metricRows = await service.executeQuery('c1', (built as { sql: string }).sql, 1, 'my-lake');
    expect(Number(metricRows.data.rows[0][0])).toBe(3);

    expect(await originsOf(service, originSql(tableRefOfSource(dataset.source, 'duckdb')), 'my-lake')).toEqual(['sales/orders']);

    const verified = await dryRunVerifiedQuery(service, { connectionId: 'c1', databaseName: 'my-lake', dbType: connection.dbType } as never, originSql('sales.orders'));
    expect(verified.outcome).toBe('ok');

    // A bare name in two folders fails its dry run, and the one repair writes the folder
    const repair = jest.fn(async () => originSql('sales.orders'));
    const outcome = await runValidatedQuery({
      discoveryService: service,
      connectionId: 'c1',
      databaseName: 'my-lake',
      sql: originSql('orders'),
      repair,
    } as never);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ ok: true, repaired: true, sql: originSql('sales.orders'), result: { rows: [['sales/orders']] } });
  });
});

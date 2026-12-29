/**
 * #650: every path that sends SQL to a data lake reads the table that the
 * dataset's `source` names: its bucket or container, its folder, and a single
 * file or a partitioned folder. The services and drivers are the real ones,
 * over Parquet files on the local disk and a real DuckDB (`fake-lake.ts`).
 * Each row says which file it is from.
 */
import { randomBytes } from 'crypto';
import { DuckDBSession } from '../duckdb.util';
import { createLake, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());
jest.mock('@azure/storage-blob', () => jest.requireActual('./fake-lake').fakeAzureSdk());

import { DiscoveryService } from '../../../discovery/discovery.service';
import { WarehouseConnectionPool } from '../../pool/warehouse-connection-pool.service';
import { runValidatedQuery } from '../../../data-agent/agent/utils/validated-query';
import { profileTable } from '../../../semantic-models/agent/profile/table-profile';
import { tableRefOfSource } from '../../../data-agent/agent/research/corroboration-sql';
import { dryRunVerifiedQuery } from '../../../ontologies/verified-queries/verified-query-dry-run';
import { buildMetricSql } from '../../../benchmarks/generated/semantic-model-score';

/** While true, the SQL analysis reports the first table of a statement only. */
let mockMissedTables = false;
jest.mock('../../../common/sql/sql-analysis', () => {
  const actual = jest.requireActual('../../../common/sql/sql-analysis');
  return {
    ...actual,
    analyzeSql: (sql: string, dialect: string) => {
      const analysis = actual.analyzeSql(sql, dialect);
      return mockMissedTables ? { ...analysis, tables: analysis.tables.slice(0, 1) } : analysis;
    },
  };
});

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
  // Buckets, containers and folders with the names DuckDB reserves (#706)
  ...Object.fromEntries(
    ['main', 'temp', 'system', 'memory'].flatMap((bucket, i) => [
      [`${bucket}/sales/orders.parquet`, rows(`${bucket}:sales/orders`, 12 + i)],
      [`${bucket}/main/orders.parquet`, rows(`${bucket}:main/orders`, 20 + i)],
      [`${bucket}/${bucket}/orders.parquet`, rows(`${bucket}:${bucket}/orders`, 30 + i)],
      [`${bucket}/sales/events/year=2024/part-0.parquet`, rows(`${bucket}:sales/events`, 40 + i)],
    ]),
  ),
  'my-lake/temp/orders.parquet': rows('temp/orders', 61),
  'my-lake/system/orders.parquet': rows('system/orders', 62),
  'my-lake/memory/orders.parquet': rows('memory/orders', 63),
  // For a table profile (#756): text of several types, a column that is mostly empty, and odd names
  'my-lake/sales/profile.parquet':
    `SELECT i AS id, ['A', 'b', 'C', '  '][1 + i % 4] AS status, 'v' || (i % 7) AS "odd ""na.me", ` +
    `['open', 'late'][1 + i % 2]::ENUM('open', 'late') AS state, md5((i % 5)::VARCHAR)::UUID AS ref, ` +
    `CASE WHEN i >= 995 THEN 'note ' || (i % 2) END AS sparse FROM range(1000) t(i)`,
  // For the unique keys of a profile (#775): `ticket` repeats only in the last rows
  'my-lake/sales/tickets.parquet': "SELECT i AS id, 'T' || (i % 1990) AS ticket, 'D' || i AS doc, CASE WHEN i < 1990 THEN 'S' || i END AS serial FROM range(2000) t(i)",
  'main/sales/typed.parquet': "SELECT 1 AS id, {'city': 'Heredia'} AS place, DATE '2024-05-01' AS day",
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

    it('reads the top values of several columns in one statement, as one statement per column does (#756)', async () => {
      const service = serviceFor(connection);
      const at = ['c1', 'my-lake', 'sales', 'profile'] as const;
      const columns = ['status', 'odd "na.me', 'state', 'ref', 'sparse'];
      const together = (await service.getTopValuesOfColumns(...at, columns, 1000, 6)).data;
      expect(together[0]).toEqual(['A', 'C', 'b']);
      expect(together.map((v) => v.length)).toEqual([3, 6, 2, 5, 2]);
      const alone = [];
      for (const column of columns) alone.push((await service.getTopColumnValues(...at, column, 1000, 6)).data);
      expect(together).toEqual(alone);
      // One sample for all columns: a column that is empty in it has no values
      expect((await service.getTopValuesOfColumns(...at, ['sparse', 'status'], 100, 6)).data).toEqual([[], ['A', 'C', 'b']]);
    });

    it('counts possible unique keys over the whole file, not a sample (#775)', async () => {
      const { data } = await serviceFor(connection).countUniqueColumns('c1', 'my-lake', 'sales', 'tickets', ['ticket', 'doc', 'serial']);
      expect(data).toEqual({
        rowCount: 2000,
        columns: [
          { distinctCount: 1990, nonNullCount: 2000 },
          { distinctCount: 2000, nonNullCount: 2000 },
          { distinctCount: 1990, nonNullCount: 1990 },
        ],
      });
    });

    const ticketProfile = (sampleRows: number, randomSample?: boolean) =>
      profileTable(serviceFor(connection), {
        connectionId: 'c1', databaseName: 'my-lake', tableFQN: 'sales.tickets', foreignKeys: [], rowCountEstimate: null,
        settings: { sampleRows, maxSampleValues: 0, denyPatterns: [], ...(randomSample === undefined ? {} : { randomSample }) },
      });

    it('a profile takes no unique key that repeats after its sample (#775)', async () => {
      // The first rows: the repeats of `ticket` and the empty values of `serial` come after them
      expect(await ticketProfile(500, false)).toMatchObject({
        sampleKind: 'first_rows',
        uniqueKeyBasis: 'full',
        uniqueKeyCandidates: ['id', 'doc'],
        uniqueKeysLeftOut: [{ column: 'ticket', reason: 'not_unique' }, { column: 'serial', reason: 'has_nulls' }],
      });
      expect(await ticketProfile(5000)).toMatchObject({ uniqueKeyBasis: 'sample', uniqueKeyCandidates: ['id', 'doc'] });
    });

    it('a random sample that holds an empty value offers no such key, and is the same every time (#1345)', async () => {
      const first = await ticketProfile(500);
      // `serial` is empty in the sample, so it was never a candidate and is not listed as left out
      expect(first).toMatchObject({
        sampleKind: 'random',
        uniqueKeyBasis: 'full',
        uniqueKeyCandidates: ['id', 'doc'],
        uniqueKeysLeftOut: [{ column: 'ticket', reason: 'not_unique' }],
      });
      expect(first.columns.find((c) => c.name === 'serial')!.emptyCount).toBeGreaterThan(0);
      expect((await ticketProfile(500)).columns).toEqual(first.columns);
    });

    it('keeps one profiling session across tables, and every read is of its own table (#756)', async () => {
      const service = serviceFor(connection);
      const origin = async (folder: string, table: string) =>
        (await service.getTopValuesOfColumns('c1', 'my-lake', folder, table, ['origin'], 100, 5)).data[0];
      expect(await origin('sales', 'orders')).toEqual(['sales/orders']);
      expect(await origin('default', 'orders')).toEqual(['default/orders']);
      expect(await origin('main', 'orders')).toEqual(['main/orders']);
      expect(await origin('sales', 'customers')).toEqual(['sales/customers']);
      expect(await origin('sales', 'orders')).toEqual(['sales/orders']);
      expect(pool.stats('c1')).toEqual({ idle: 1, inUse: 0, keys: 1 });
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

  // ── Names DuckDB reserves (#706) ──

  describe('buckets and folders called main, temp, system or memory', () => {
    /** Statements DuckDB was given to run, and how often it was asked for a parse tree. */
    const watch = () => {
      const run = jest.spyOn(DuckDBSession.prototype, 'queryCapped');
      const parse = jest.spyOn(DuckDBSession.prototype, 'parseTree');
      return { run, parse };
    };

    describe.each(['main', 'temp', 'system', 'memory'])('%s', (bucket) => {
      it('is profiled, sampled, proven and read for its keys', async () => {
        for (const stored of [connection, noDatabase]) {
          const service = serviceFor(stored);
          const at = ['c1', bucket, 'sales', 'orders'] as const;
          const n = 12 + ['main', 'temp', 'system', 'memory'].indexOf(bucket);
          expect((await service.profileColumnStats(...at, [{ name: 'id', kind: 'numeric' }], 1000)).data).toMatchObject({
            sampledRows: n,
            columns: [{ distinctCount: n }],
          });
          expect((await service.getTopColumnValues(...at, 'origin', 1000, 5)).data).toEqual([`${bucket}:sales/orders`]);
          expect(await service.getDistinctColumnValues(...at, 'origin', undefined, 10, null)).toEqual([`${bucket}:sales/orders`]);
          expect((await service.listColumns(...at)).data.map((c) => c.name)).toEqual(['id', 'origin']);
          const proof = { kind: 'uniqueness', schema: 'sales', table: 'orders', columns: ['id'] } as const;
          expect((await service.runRelationshipProof('c1', bucket, proof as never)).data).toMatchObject({ rows: n, distinct: n });
          const keys = { kind: 'sample', table: { schema: 'sales', table: 'orders', columns: [{ name: 'id', kind: 'number' }] }, limit: 100 };
          expect(JSON.stringify((await service.readKeys('c1', bucket, keys as never)).data).match(/"\d+"/g)).toHaveLength(n);
        }
      });

      it.each([
        ['quoted', `"${bucket}"."sales"."orders"`, 'sales/orders'],
        ['bare', `${bucket}.sales.orders`, 'sales/orders'],
        ['with spaces and a comment', `"${bucket}" /* bucket */ . sales . orders`, 'sales/orders'],
        ['a folder `main`', `${bucket}.main.orders`, 'main/orders'],
        ['a folder of the same name', `${bucket}.${bucket}.orders`, `${bucket}/orders`],
        ['a partitioned table', `${bucket}.sales.events`, 'sales/events'],
        ['schema and table, as the default database', 'sales.orders', 'sales/orders'],
        ['a folder of the same name, as the default database', `${bucket}.orders`, `${bucket}/orders`],
      ])('is queried and validated: %s', async (_name, table, origin) => {
        const service = serviceFor(connection);
        expect((await service.validateQuery('c1', originSql(table), bucket)).data).toEqual({ ok: true });
        expect(await originsOf(service, originSql(table), bucket)).toEqual([`${bucket}:${origin}`]);
        expect(await originsOf(serviceFor(connection, false), originSql(table), bucket)).toEqual([`${bucket}:${origin}`]);
      });

      it('is read in other letter case when it is the bucket of the connection', async () => {
        const upper = `${bucket.toUpperCase()}.sales.orders`;
        const sql = `SELECT DISTINCT ${upper}.origin FROM ${upper}`;
        expect(await originsOf(serviceFor(connection), sql, bucket)).toEqual([`${bucket}:sales/orders`]);
      });

      it('is a folder of the default bucket in a two-part name', async () => {
        const service = serviceFor(connection);
        const sql = `SELECT DISTINCT ${bucket}.orders.origin FROM ${bucket}.orders`;
        expect((await service.validateQuery('c1', sql, 'my-lake')).data).toEqual({ ok: true });
        expect(await originsOf(service, sql, 'my-lake')).toEqual([`${bucket}/orders`]);
        expect(await originsOf(service, originSql(`"my-lake"."${bucket}".orders`), 'my-lake')).toEqual([`${bucket}/orders`]);
      });

      it('joins with a normal bucket, same folder and table name in both', async () => {
        const sql =
          `SELECT DISTINCT a.origin, b.origin AS b, c.origin AS c FROM ${bucket}.sales.orders a ` +
          `JOIN "my-lake".sales.orders b ON b.id = a.id JOIN sales.orders c ON c.id = a.id`;
        const { data } = await serviceFor(connection).executeQuery('c1', sql, 10, 'my-lake');
        expect(data.rows).toEqual([[`${bucket}:sales/orders`, 'sales/orders', 'sales/orders']]);
      });
    });

    it('never reads the table of an earlier statement on a pooled session', async () => {
      pool.configure({ maxPerKey: 1 });
      const service = serviceFor(connection);
      const tables = [
        // `memory` is DuckDB's own catalog, where the folders of the default bucket are
        ['sales.orders', 'sales/orders'],
        ['memory.sales.orders', 'memory:sales/orders'],
        // `temp.main.orders` is DuckDB's name for the bare `orders` of the session
        ['main.orders', 'main/orders'],
        ['temp.main.orders', 'temp:main/orders'],
        ['main.main.orders', 'main:main/orders'],
        ['temp.orders', 'temp/orders'],
        ['temp.temp.orders', 'temp:temp/orders'],
        ['memory.temp.orders', null],
        ['memory.orders', 'memory/orders'],
        ['memory.memory.orders', 'memory:memory/orders'],
        ['system.orders', 'system/orders'],
        ['system.sales.orders', 'system:sales/orders'],
      ] as const;
      for (const [table, origin] of [...tables, ...tables, ...[...tables].reverse()]) {
        if (origin) expect(await originsOf(service, originSql(table), 'my-lake')).toEqual([origin]);
        // This bucket has no such folder: an error, not the folder of the default bucket
        // (S9: the folder listing says so before DuckDB is asked for an address)
        else await expect(service.executeQuery('c1', originSql(table), 10, 'my-lake')).rejects.toThrow('Table with name orders does not exist');
      }
      expect(pool.stats('c1')).toMatchObject({ idle: 1, keys: 1 });
    });

    it('reads the tables of a bracketed join from their own buckets (#736)', async () => {
      pool.configure({ maxPerKey: 1 });
      const service = serviceFor(connection);
      await originsOf(service, originSql('main.orders'), 'my-lake');
      await originsOf(service, originSql('sales.orders'), 'my-lake');
      for (const [table, origin] of [['temp.main.orders', 'temp:main/orders'], ['memory.sales.orders', 'memory:sales/orders']]) {
        expect(await originsOf(service, `SELECT DISTINCT o.origin FROM (sales.orders s JOIN ${table} o ON o.id = s.id)`, 'my-lake')).toEqual([origin]);
      }
    });

    afterEach(() => void (mockMissedTables = false));

    it('does not read the session\'s own table when the SQL analysis misses the name', async () => {
      pool.configure({ maxPerKey: 1 });
      const service = serviceFor(connection);
      await originsOf(service, originSql('main.orders'), 'my-lake');
      await originsOf(service, originSql('sales.orders'), 'my-lake');
      // An analysis that reports only the first table: DuckDB would read `orders` and `sales.orders` of the session
      mockMissedTables = true;
      for (const table of ['temp.main.orders', 'memory.sales.orders']) {
        const sql = `SELECT o.origin FROM (sales.orders s JOIN ${table} o ON o.id = s.id)`;
        await expect(service.executeQuery('c1', sql, 10, 'my-lake')).rejects.toThrow();
      }
    });

    it.each([
      ['a string and comments', `SELECT DISTINCT 'main.sales.orders' AS s, origin /* main.sales.orders */ FROM main.sales.orders -- main.sales.orders`, [['main.sales.orders', 'main:sales/orders']]],
      ['accents and emoji before the name', `SELECT DISTINCT 'año 🚀 é' AS "añó", main.sales.orders.origin FROM main.sales.orders`, [['año 🚀 é', 'main:sales/orders']]],
      ['a CTE called main', 'WITH main AS (SELECT * FROM main.sales.orders) SELECT DISTINCT main.origin FROM main', [['main:sales/orders']]],
      ['an alias called temp', 'SELECT DISTINCT temp.origin FROM main.sales.orders AS temp', [['main:sales/orders']]],
      ['a column with the full name of its table', 'SELECT max(main.sales.orders.id)::INT AS m FROM main.sales.orders WHERE main.sales.orders.id < 5 GROUP BY main.sales.orders.origin', [[4]]],
      ['a field of a struct', `SELECT main.sales.typed.place.city FROM main.sales.typed`, [['Heredia']]],
      ['EXTRACT of a column with the full name of its table, not parsed by the analysis', 'SELECT EXTRACT(year FROM main.sales.typed.day)::INT AS y FROM main.sales.typed QUALIFY row_number() OVER () = 1', [[2024]]],
      ['subqueries', 'SELECT (SELECT count(*) FROM temp.sales.orders)::INT AS n FROM main.sales.typed WHERE id IN (SELECT id FROM system.sales.orders)', [[13]]],
      ['a UNION', 'SELECT DISTINCT origin FROM main.sales.orders UNION ALL SELECT DISTINCT origin FROM memory.sales.orders ORDER BY 1', [['main:sales/orders'], ['memory:sales/orders']]],
      ['a window', 'SELECT id::INT AS id, row_number() OVER (PARTITION BY main.sales.orders.origin ORDER BY main.sales.orders.id DESC)::INT AS r FROM main.sales.orders ORDER BY r LIMIT 1', [[11, 1]]],
      ['QUALIFY, not parsed by the analysis', 'SELECT origin FROM temp.sales.orders QUALIFY row_number() OVER (ORDER BY id) = 1', [['temp:sales/orders']]],
      ['two reserved buckets', 'SELECT DISTINCT a.origin, b.origin AS b FROM main.sales.orders a JOIN temp.sales.orders b USING (id);', [['main:sales/orders', 'temp:sales/orders']]],
      ['FROM first', 'FROM main.sales.orders SELECT DISTINCT origin', [['main:sales/orders']]],
    ])('reads a statement with %s', async (_name, sql, expected) => {
      const service = serviceFor(connection);
      if (!sql.startsWith('FROM')) expect((await service.validateQuery('c1', sql, 'my-lake')).data).toEqual({ ok: true });
      expect((await service.executeQuery('c1', sql, 100, 'my-lake')).data.rows).toEqual(expected);
    });

    it('labels columns with the real name', async () => {
      const { data } = await serviceFor(connection).executeQuery('c1', 'SELECT max(main.sales.orders.id) FROM main.sales.orders', 1, 'my-lake');
      expect(data.columns).toEqual(['max(main.sales.orders.id)']);
    });

    it('says what is wrong with the real name', async () => {
      const service = serviceFor(connection);
      const errorOf = async (sql: string) => {
        const { data } = await service.validateQuery('c1', sql, 'my-lake');
        const thrown = await service.executeQuery('c1', sql, 1, 'my-lake').catch((e: Error) => e);
        for (const text of [(data as { error: string }).error, (thrown as Error).message]) expect(text).not.toMatch(/knecta_|lake_/);
        return (data as { error: string }).error;
      };
      // S9: a table the folder does not list is refused by name, before DuckDB is asked for its address
      expect(await errorOf('SELECT 1 FROM main.sales.nope')).toContain('Table with name nope does not exist');
      const column = await errorOf('SELECT x FROM main.sales.orders WHERE main.sales.orders.nope = 1');
      expect(column).toContain('main.sales.orders');
      const line = column.split('\n').find((l) => l.startsWith('LINE'))!;
      const caret = column.split('\n').find((l) => l.trim() === '^')!;
      expect(line).toContain('main.sales.orders');
      expect(['x', 'm']).toContain(line[caret.indexOf('^')]);
      const padding = 'id + 1 AS a_long_column_name, '.repeat(8);
      await errorOf(`SELECT ${padding} main.sales.orders.nope FROM main.sales.orders WHERE ${'id > 1 AND '.repeat(12)} true`);
      await errorOf('SELECT nope FROM temp.orders');
      expect(await errorOf('SELECT FROM main.sales.orders WHERE')).toContain('Parser Error');
    });

    it.each([
      ['* EXCLUDE (main.sales.orders.id)', 'Write the column alone: EXCLUDE (id)'],
      ['* RENAME (MAIN.sales.orders.id AS "the key")', 'Write the column alone: RENAME (id AS "the key")'],
      ['COLUMNS(* EXCLUDE (main.sales.orders.id))', 'Write the column alone: EXCLUDE (id)'],
      ['orders.* RENAME (main.sales.orders.id AS k)', 'Write the column alone: RENAME (id AS k)'],
    ])('refuses %s, which has no position, and says what to write', async (list, message) => {
      const { run } = watch();
      const service = serviceFor(connection);
      const sql = `SELECT ${list} FROM main.sales.orders`;
      expect((await service.validateQuery('c1', sql, 'my-lake')).data).toEqual({ ok: false, error: expect.stringContaining(message) });
      await expect(service.executeQuery('c1', sql, 1, 'my-lake')).rejects.toThrow(message);
      expect(run).not.toHaveBeenCalled();
    });

    it.each([
      ['* EXCLUDE (id) FROM main.sales.orders', ['origin']],
      ['* RENAME (id AS k) FROM main.sales.orders', ['k', 'origin']],
      ['* REPLACE (main.sales.orders.id + 1 AS id) FROM main.sales.orders', ['id', 'origin']],
      ['o.* EXCLUDE (o.id) FROM main.sales.orders o', ['origin']],
      ['o.* RENAME (o.id AS k) FROM main.sales.orders o', ['k', 'origin']],
      // A folder keeps its name, so the name with the folder is known
      ['* EXCLUDE (temp.orders.id) FROM temp.orders', ['origin']],
      ['* RENAME (temp.orders.id AS k) FROM temp.orders', ['k', 'origin']],
    ])('reads SELECT %s', async (rest, columns) => {
      const service = serviceFor(connection);
      expect((await service.validateQuery('c1', `SELECT ${rest}`, 'my-lake')).data).toEqual({ ok: true });
      expect((await service.executeQuery('c1', `SELECT ${rest}`, 1, 'my-lake')).data.columns).toEqual(columns);
    });

    it.each(["query_table('temp.main.orders')", "query('SELECT * FROM memory.sales.orders')"])(
      'refuses %s, which would read a table of the session',
      async (source) => {
        pool.configure({ maxPerKey: 1 });
        const service = serviceFor(connection);
        await originsOf(service, originSql('main.orders'), 'my-lake');
        await originsOf(service, originSql('sales.orders'), 'my-lake');
        await expect(service.executeQuery('c1', originSql(source), 1, 'my-lake')).rejects.toThrow('hides the table it reads');
      },
    );

    it('refuses a statement whose names DuckDB cannot report, and does not run it', async () => {
      const { run } = watch();
      const sql = 'SELECT * FROM (PIVOT main.sales.orders ON origin USING count(id)) p JOIN main.sales.orders o ON true';
      await expect(serviceFor(connection).executeQuery('c1', sql, 1, 'my-lake')).rejects.toThrow('which DuckDB reserves');
      expect(run).not.toHaveBeenCalled();
    });

    it('passes every other statement on unchanged, without asking for its tree', async () => {
      const { run, parse } = watch();
      const service = serviceFor(connection);
      for (const sql of [
        "SELECT origin, 'main.x' AS main FROM \"my-lake\".sales.orders -- main.sales.orders",
        'SELECT main.id FROM sales.orders AS main',
        'SELECT origin FROM main.orders',
        'WITH system AS (SELECT * FROM sales.orders) SELECT system.id FROM system QUALIFY row_number() OVER () = 1',
      ]) {
        await service.executeQuery('c1', sql, 1, 'my-lake');
        expect(run).toHaveBeenLastCalledWith(sql, 2);
      }
      expect(parse).not.toHaveBeenCalled();
      // `temp.` may be a table of the session, so DuckDB is asked; the statement still goes on as it is
      const alias = 'SELECT temp.id FROM sales.orders AS temp';
      await service.executeQuery('c1', alias, 1, 'my-lake');
      expect(parse).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenLastCalledWith(alias, 2);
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

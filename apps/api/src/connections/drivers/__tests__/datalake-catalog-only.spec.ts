/**
 * S9 (security review of epic #666): in DuckDB a two-part name is also a file
 * name (`FROM data.csv`, `FROM data."json"`). A statement on a data lake
 * connection reads only tables of the connection's catalog: a name written
 * with its folder is looked up in the listing of that folder before anything
 * is sent to DuckDB, and one that is not there is refused, whether or not the
 * local file system is disabled in the session.
 */
import { randomBytes } from 'crypto';
import { createLake, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());
jest.mock('@azure/storage-blob', () => jest.requireActual('./fake-lake').fakeAzureSdk());

import { DiscoveryService } from '../../../discovery/discovery.service';
import { WarehouseConnectionPool } from '../../pool/warehouse-connection-pool.service';
import { classifyWarehouseError } from '../warehouse-error';

let duckdbInstalled = true;
try {
  require('duckdb');
} catch {
  duckdbInstalled = false;
}
const describeIfDuckDB = duckdbInstalled ? describe : describe.skip;

const LAKE = {
  'my-lake/sales/orders.parquet': "SELECT i AS id, 'orders' AS origin FROM range(3) t(i)",
  'my-lake/sales/events/year=2024/part-0.parquet': "SELECT i AS id, 'events' AS origin FROM range(5) t(i)",
};
const base = { id: 'c1', port: 443, username: 'user', encryptedCredential: null, useSsl: true };

describeIfDuckDB.each([
  ['s3', { dbType: 's3', host: 'us-east-1', databaseName: null, options: { bucket: 'my-lake' } }],
  ['azure_blob', { dbType: 'azure_blob', host: 'https://acct.blob.core.windows.net', databaseName: null, options: { containerName: 'my-lake' } }],
])('a data lake statement reads only tables of the catalog (%s)', (_type, connection) => {
  let pool: WarehouseConnectionPool;
  let statements: string[];
  let service: DiscoveryService;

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
    service = new DiscoveryService({ dataConnection: { findUnique: async () => ({ ...base, ...connection }) } } as never);
    Object.assign(service, { warehousePool: pool });
  });
  afterEach(async () => {
    await pool.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it.each([
    ['a file name', 'SELECT * FROM data.csv'],
    ['a file name with a quoted part', 'SELECT * FROM data."json"'],
    ['a table that is not in the folder', 'SELECT * FROM sales.nothing'],
    ['a file name beside a table of the catalog', 'SELECT o.id FROM sales.orders o JOIN sales.csv c ON c.id = o.id'],
    ['a file name with the bucket in front', 'SELECT * FROM "my-lake".data.parquet'],
  ])('refuses %s before anything is sent to DuckDB', async (_title, sql) => {
    const before = statements.length;
    const error = await service.executeQuery('c1', sql, 10).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).not.toBeNull();
    // In the engine's words for a table that does not exist: the callers class it as a missing table
    expect(String((error as Error).message)).toMatch(/Catalog Error: Table with name \S+ does not exist/);
    expect(classifyWarehouseError(error).class).not.toBe('connection');
    // No view over an address that is no table, and the statement itself never ran
    const sent = statements.slice(before).filter((s) => !/^\s*(SET|INSTALL|LOAD|PRAGMA)\b/i.test(s));
    expect(sent.filter((s) => /read_parquet|read_csv|read_json/i.test(s) && !/sales\/orders\.parquet/.test(s))).toEqual([]);
    expect(sent.some((s) => s.includes(sql))).toBe(false);
  });

  it('still reads a table of the catalog, a single file and a partitioned folder', async () => {
    expect((await service.executeQuery('c1', 'SELECT DISTINCT origin FROM sales.orders', 10)).data.rows).toEqual([['orders']]);
    expect((await service.executeQuery('c1', 'SELECT DISTINCT origin FROM sales.events', 10)).data.rows).toEqual([['events']]);
    expect((await service.executeQuery('c1', 'SELECT DISTINCT origin FROM "my-lake".sales.orders', 10)).data.rows).toEqual([['orders']]);
    // Letter case aside in the name of the table, as DuckDB reads names
    expect((await service.executeQuery('c1', 'SELECT DISTINCT origin FROM sales.Orders', 10)).data.rows).toEqual([['orders']]);
  });
});

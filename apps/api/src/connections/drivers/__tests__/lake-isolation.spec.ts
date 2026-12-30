/**
 * A name is only a name (#1378): a storage connection reads the tables of its
 * bucket, and of its folder when it has a `pathPrefix`. Real drivers and a real
 * DuckDB over a lake on the local disk, where `..` is the folder above.
 */
import { createLake, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());
jest.mock('@azure/storage-blob', () => jest.requireActual('./fake-lake').fakeAzureSdk());

import { AzureBlobDriver } from '../azure-blob.driver';
import type { ConnectionParams } from '../driver.interface';
import { S3Driver } from '../s3.driver';

const MINE = 'data-imports/mine/tables/run';
const THEIRS = 'data-imports/theirs/tables/run';
const engines = [
  { name: 's3', driver: new S3Driver(), scheme: 's3', options: { bucket: 'lake' } },
  { name: 'azure_blob', driver: new AzureBlobDriver(), scheme: 'az', options: { containerName: 'lake' } },
];

beforeAll(async () => {
  await createLake({
    [`lake/${MINE}/orders.parquet`]: `SELECT 1 AS id, 'mine' AS owner`,
    [`lake/${MINE}/sales/items.parquet`]: `SELECT 2 AS id, 'mine' AS owner`,
    [`lake/${MINE}/parts/y=1/a.parquet`]: `SELECT 3 AS id, 'mine' AS owner`,
    [`lake/${THEIRS}/orders.parquet`]: `SELECT 9 AS id, 'theirs' AS owner`,
    'other/f/orders.parquet': `SELECT 9 AS id, 'theirs' AS owner`,
  });
});
afterAll(removeLake);

describe.each(engines)('$name', ({ driver, scheme, options }) => {
  const params: ConnectionParams = { host: 'h', port: 443, username: 'k', password: 's', useSsl: true, databaseName: 'lake', options: { ...options, pathPrefix: MINE } };
  let sent: string[];
  beforeEach(() => {
    sent = useLakeInDuckDb();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    // Whatever was asked, DuckDB was given addresses of the folder only
    for (const address of sent.join('\n').match(/(?:s3|az):\/\/[^']*/g) ?? []) expect(address.startsWith(`${scheme}://lake/${MINE}/`) && !address.includes('..')).toBe(true);
  });

  it('reads its own tables: file, folder and partitioned', async () => {
    expect((await driver.listSchemas(params, 'lake')).map((s) => s.name).sort()).toEqual(['_root', 'parts', 'sales']);
    expect((await driver.listTables(params, 'lake', '_root')).map((t) => t.name).sort()).toEqual(['orders', 'parts', 'sales']);
    expect((await driver.listColumns(params, 'lake', 'sales', 'items')).map((c) => c.name)).toEqual(['id', 'owner']);
    expect((await driver.listColumnsOfTables(params, 'lake', '_root', ['orders', 'parts'])).filter((c) => c.name === 'owner')).toHaveLength(2);
    expect((await driver.getSampleData(params, 'lake', '_root', 'parts')).rows[0].slice(0, 2)).toEqual([3, 'mine']);
    for (const sql of [
      'SELECT owner FROM orders',
      'SELECT owner FROM "lake"."_root"."orders"',
      'WITH c AS (SELECT owner FROM sales.items) SELECT * FROM c',
      'SELECT o.owner FROM orders o, generate_series(1, 1) g(n)',
      'SELECT owner FROM orders, unnest([1]) u(x)',
    ]) {
      expect({ sql, rows: (await driver.executeReadOnlyQuery(params, sql, 5)).rows }).toEqual({ sql, rows: [['mine']] });
    }
  });

  const others: Array<[string, string, string, string]> = [
    ['a schema with ..', 'lake', '../../../theirs/tables/run', 'orders'],
    ['a table with ..', 'lake', '_root', '../../../theirs/tables/run/orders'],
    ['another bucket', 'other', 'f', 'orders'],
    ['a path in the bucket', `lake/${THEIRS}/orders.parquet?b=c`, '_root', 'orders'],
    ['a wildcard', 'lake', '_root', '*'],
    ['a parameter', 'lake', '_root', 'orders?b=c'],
  ];
  it.each(others)('refuses %s in every call that names a table', async (_what, database, schema, table) => {
    const outside = { name: 'OutsideLakeFolderError' };
    await expect(driver.listColumns(params, database, schema, table)).rejects.toMatchObject(outside);
    await expect(driver.getSampleData(params, database, schema, table)).rejects.toMatchObject(outside);
    await expect(driver.getColumnStats(params, database, schema, table, 'owner')).rejects.toMatchObject(outside);
    await expect(driver.getColumnValueOverlap(params, database, '_root', 'orders', 'id', schema, table, 'id')).rejects.toMatchObject(outside);
    // Several tables at once: refused, or left out of the answer
    expect(await driver.listColumnsOfTables(params, database, schema, [table]).catch(() => [])).toEqual([]);
  });

  it('lists nothing beside its folder', async () => {
    for (const database of ['other', `lake/${THEIRS}`]) await expect(driver.listSchemas(params, database)).rejects.toMatchObject({ name: 'OutsideLakeFolderError' });
    for (const [database, schema] of [['other', 'f'], ['lake', '..'], ['lake', '../../../theirs/tables/run']]) {
      await expect(driver.listTables(params, database, schema)).rejects.toMatchObject({ name: 'OutsideLakeFolderError' });
    }
  });

  const file = `${scheme}://lake/${THEIRS}/orders.parquet`;
  it.each([
    `SELECT * FROM "${file}"`,
    `SELECT * FROM '${file}'`,
    `FROM '${file}'`,
    `SELECT * FROM orders, '${file}'`,
    `SELECT * FROM (SELECT * FROM '${file}') x`,
    `SELECT (SELECT max(owner) FROM '${file}') FROM orders`,
    `WITH c AS (FROM '${file}') SELECT * FROM c`,
    `SELECT * FROM (DESCRIBE '${file}')`,
    `SELECT * FROM (SUMMARIZE '${file}')`,
    `SELECT * FROM '${file}' PIVOT (count(*) FOR id IN (9))`,
    `SELECT * FROM "${file.replace('.parquet', '')}"."parquet"`,
    `SELECT * FROM read_parquet('${file}')`,
    `SELECT * FROM parquet_scan(['${file}'])`,
    `SELECT * FROM glob('${scheme}://lake/**')`,
    `SELECT * FROM parquet_metadata('${file}')`,
    `SELECT * FROM read_blob('${file}')`,
    `SELECT * FROM query('SELECT * FROM ''${file}''')`,
    `SELECT * FROM query_table('${file}')`,
    `SELECT * FROM "lake"."../../../theirs/tables/run"."orders"`,
    `SELECT * FROM "other"."f"."orders"`,
    `SELECT * FROM "../../../theirs/tables/run"."orders"`,
  ])('refuses the statement %s', async (sql) => {
    // The reason counts: this DuckDB has no reader for the store's addresses, so a file it was given fails too
    const refused = expect.objectContaining({ message: expect.stringMatching(/does not read that|does not exist/) });
    await expect(driver.executeReadOnlyQuery(params, sql, 5)).rejects.toEqual(refused);
    const session = await driver.openSession(params);
    try {
      await expect(session.describe!(sql)).rejects.toEqual(refused);
      const dry = await session.validate(sql).catch((e: Error) => ({ ok: false, error: e.message }));
      if (!('skipped' in dry && dry.skipped)) expect(dry).toMatchObject({ ok: false, error: expect.stringMatching(/does not read that|does not exist/) });
    } finally {
      await session.close();
    }
  });

  it('refuses a stored table manifest that points outside', async () => {
    const manifest = { ...params, options: { ...params.options, tableManifest: { t: { uri: file, partitioned: false } } } };
    await expect(driver.executeReadOnlyQuery(manifest, 'SELECT * FROM t', 5)).rejects.toMatchObject({ name: 'OutsideLakeFolderError' });
  });

  it('still says where a statement is wrong', async () => {
    const session = await driver.openSession(params);
    try {
      expect(await session.validate('SELECT id FROM orders\nWHERE nope = 1')).toMatchObject({ ok: false, error: expect.stringContaining('nope') });
    } finally {
      await session.close();
    }
  });
});

describe.each(engines)('$name without a pathPrefix', ({ driver, scheme, options }) => {
  const params: ConnectionParams = { host: 'h', port: 443, username: 'k', password: 's', useSsl: true, databaseName: 'lake', options };
  const refused = { name: 'OutsideLakeFolderError' };
  let sent: string[];
  beforeEach(() => {
    sent = useLakeInDuckDb();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    // Every address is of one bucket, and none has a parameter
    for (const address of sent.join('\n').match(/(?:s3|az):\/\/[^']*/g) ?? []) expect(address).toMatch(new RegExp(`^${scheme}://(?:lake|other)/[^?]*$`));
  });

  it('reads its bucket and the others of its login', async () => {
    expect((await driver.getSampleData(params, 'lake', MINE, 'orders')).rows).toEqual([[1, 'mine']]);
    expect((await driver.getSampleData(params, 'other', 'f', 'orders')).rows).toEqual([[9, 'theirs']]);
    expect((await driver.listSchemas(params, 'other')).map((s) => s.name)).toEqual(['f']);
    expect((await driver.executeReadOnlyQuery(params, 'SELECT owner FROM "other"."f"."orders"', 5)).rows).toEqual([['theirs']]);
  });

  it.each([
    ['database', 'lake?b=c', 'f', 'orders'],
    ['database', 'other/f', '_root', 'orders'],
    ['database', 'other:81', 'f', 'orders'],
    ['database', '..', 'f', 'orders'],
    ['schema', 'other', 'f?b=c', 'orders'],
    ['table', 'other', 'f', 'orders?b=c'],
  ])('refuses the %s of %s, %s, %s in every call that reads a table', async (what, database, schema, table) => {
    for (const read of [
      () => driver.listColumns(params, database, schema, table),
      () => driver.getSampleData(params, database, schema, table),
      () => driver.getColumnStats(params, database, schema, table, 'owner'),
      () => driver.getColumnValueOverlap(params, database, schema, table, 'id', 'f', 'orders', 'id'),
    ]) {
      await expect(read()).rejects.toMatchObject({ ...refused, message: expect.stringContaining(`that ${what}:`) });
    }
    if (what === 'database') {
      await expect(driver.listSchemas(params, database)).rejects.toMatchObject(refused);
      await expect(driver.listTables(params, database, schema)).rejects.toMatchObject(refused);
      await expect(driver.listColumnsOfTables(params, database, schema, [table])).rejects.toMatchObject(refused);
      await expect(driver.executeReadOnlyQuery(params, `SELECT * FROM "${database}"."${schema}"."${table}"`, 5)).rejects.toMatchObject(refused);
    }
    expect(sent.join('\n')).not.toContain(`${scheme}://${database}/${schema}/${table}`);
  });

  it('leaves out the one table of many whose name has a parameter', async () => {
    const columns = await driver.listColumnsOfTables(params, 'other', 'f', ['a?b=c', 'orders']);
    expect(columns.map(({ table, name }) => [table, name])).toEqual([['orders', 'id'], ['orders', 'owner']]);
  });
});

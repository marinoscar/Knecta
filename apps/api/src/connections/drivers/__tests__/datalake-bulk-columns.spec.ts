/**
 * #1136: `listColumnsOfTables` of the data lake drivers answers for each table
 * what `listColumns` answers, and leaves out a table it cannot read. Real
 * drivers and DuckDB processes over Parquet files on the local disk
 * (`fake-lake.ts`).
 */
import { writeFileSync } from 'fs';
import { DuckDBSession } from '../duckdb.util';
import { createLake, lakeFile, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());
jest.mock('@azure/storage-blob', () => jest.requireActual('./fake-lake').fakeAzureSdk());

import { S3Client } from '@aws-sdk/client-s3';
import { AzureBlobDriver } from '../azure-blob.driver';
import { LAKE_COLUMN_SESSIONS } from '../datalake-base.driver';
import { S3Driver } from '../s3.driver';
import type { ConnectionParams, TableColumn } from '../driver.interface';

let duckdbInstalled = true;
try {
  require('duckdb');
} catch {
  duckdbInstalled = false;
}
const describeIfDuckDB = duckdbInstalled ? describe : describe.skip;

const params: ConnectionParams = { host: 'us-east-1', port: 443, username: 'k', password: 's', useSsl: true, options: {} };
const prefixed: ConnectionParams = { ...params, options: { pathPrefix: 'base/raw' } };

const select = (column: string) => `SELECT i AS id, 'x' AS "${column}" FROM range(2) t(i)`;
const MANY = Array.from({ length: 40 }, (_, i) => `t${i}`);

const LAKE: Record<string, string> = {
  'lake/sales/orders.parquet': select('of_orders'),
  'lake/sales/Mixed Case.parquet': select('of_mixed'),
  'lake/sales/events/year=2024/part-0.parquet': select('of_events'),
  // A folder with Parquet files beside a file of its name: the folder is the table
  'lake/sales/both.parquet': select('of_both_file'),
  'lake/sales/both/part-0.parquet': select('of_both_folder'),
  // A folder without Parquet files beside a file
  'lake/sales/notes.parquet': select('of_notes'),
  'lake/sales/notes/readme.csv': select('of_readme'),
  'lake/flags.parquet': select('of_flags'),
  'lake/parts/p=1/part-0.parquet': select('of_root_parts'),
  'lake/base/raw/sales/orders.parquet': select('of_prefixed_orders'),
  'lake/base/raw/sales/events/year=2024/part-0.parquet': select('of_prefixed_events'),
  'lake/base/raw/flags.parquet': select('of_prefixed_flags'),
  ...Object.fromEntries(MANY.map((t) => [`lake/many/${t}.parquet`, select(`of_${t}`)])),
};

const drivers = {
  s3: () => new S3Driver(),
  azure_blob: () => new AzureBlobDriver(),
};

/** Counts the DuckDB sessions that are open, and the most that ever were. */
function countSessions() {
  const create = DuckDBSession.create.bind(DuckDBSession);
  const count = { live: 0, most: 0, opened: 0 };
  jest.spyOn(DuckDBSession, 'create').mockImplementation(async (options, place) => {
    count.opened++;
    count.most = Math.max(count.most, ++count.live);
    const session = await create(options, place);
    const close = session.close.bind(session);
    let open = true;
    session.close = async () => {
      if (open) count.live--;
      open = false;
      await close();
    };
    return session;
  });
  return count;
}

/** What `describeParquet` does for the files of one table; the others are read. */
function onDescribe(table: string, instead: () => Promise<never>) {
  const describeParquet = DuckDBSession.prototype.describeParquet;
  jest.spyOn(DuckDBSession.prototype, 'describeParquet').mockImplementation(function (this: DuckDBSession, uri, partitioned) {
    return uri.endsWith(`/${table}.parquet`) ? instead() : describeParquet.call(this, uri, partitioned);
  });
}

const tablesIn = (columns: TableColumn[]) => [...new Set(columns.map((c) => c.table))].sort();
const columnsOf = (columns: TableColumn[], table: string) =>
  columns.filter((c) => c.table === table).map(({ name, dataType }) => ({ name, dataType }));

describeIfDuckDB('listColumnsOfTables of the data lake drivers (#1136)', () => {
  let statements: string[];

  beforeAll(async () => {
    await createLake(LAKE);
    writeFileSync(lakeFile('lake/sales/broken.parquet'), 'this is not a Parquet file');
  });
  afterAll(removeLake);
  beforeEach(() => {
    statements = useLakeInDuckDb();
  });
  afterEach(() => jest.restoreAllMocks());

  describe.each(Object.entries(drivers))('%s', (type, make) => {
    /** Every table of the batch must have the columns that `listColumns` gives it. */
    async function sameAsOneByOne(connection: ConnectionParams, schema: string, tables: string[]) {
      const driver = make();
      const batch = await driver.listColumnsOfTables(connection, 'lake', schema, tables);
      expect(tablesIn(batch)).toEqual([...tables].sort());
      for (const table of tables) {
        const one = await driver.listColumns(connection, 'lake', schema, table);
        expect(columnsOf(batch, table)).toEqual(one.map(({ name, dataType }) => ({ name, dataType })));
      }
      return batch;
    }

    it('answers as listColumns for files, a partitioned folder and a folder beside a file', async () => {
      const batch = await sameAsOneByOne(params, 'sales', ['orders', 'Mixed Case', 'events', 'both']);
      expect(columnsOf(batch, 'events').map((c) => c.name)).toEqual(['id', 'of_events', 'year']);
      expect(columnsOf(batch, 'both').map((c) => c.name)).toEqual(['id', 'of_both_folder']);
    });

    it('answers as listColumns for _root', async () => {
      const batch = await sameAsOneByOne(params, '_root', ['flags', 'parts']);
      expect(columnsOf(batch, 'flags').map((c) => c.name)).toEqual(['id', 'of_flags']);
    });

    it('answers as listColumns under a pathPrefix, in a folder and in _root', async () => {
      const sales = await sameAsOneByOne(prefixed, 'sales', ['orders', 'events']);
      expect(columnsOf(sales, 'orders').map((c) => c.name)).toEqual(['id', 'of_prefixed_orders']);
      const root = await sameAsOneByOne(prefixed, '_root', ['flags']);
      expect(columnsOf(root, 'flags').map((c) => c.name)).toEqual(['id', 'of_prefixed_flags']);
    });

    it('leaves out a broken, a missing and an unquotable table, which listColumns refuses', async () => {
      const driver = make();
      const bad = ['broken', 'nope', 'nul\0name', 'half\ud800', ''];
      const batch = await driver.listColumnsOfTables(params, 'lake', 'sales', ['orders', ...bad, 'events', 'orders']);
      expect(tablesIn(batch)).toEqual(['events', 'orders']);
      // A name given twice is read once
      expect(columnsOf(batch, 'orders')).toHaveLength(2);
      for (const table of bad) await expect(driver.listColumns(params, 'lake', 'sales', table)).rejects.toThrow();
    });

    it('opens no session and lists nothing when no name can be read', async () => {
      const driver = make();
      const sessions = countSessions();
      const listing = jest.spyOn(driver as never, 'partitionedTables');
      expect(await driver.listColumnsOfTables(params, 'lake', 'sales', [])).toEqual([]);
      expect(await driver.listColumnsOfTables(params, 'lake', 'sales', ['', 'a\0b'])).toEqual([]);
      expect(listing).not.toHaveBeenCalled();
      expect(sessions.opened).toBe(0);
    });

    if (type === 'azure_blob') {
      it('reads the file beside a folder without Parquet files, as listColumns does', async () => {
        const batch = await sameAsOneByOne(params, 'sales', ['notes']);
        expect(columnsOf(batch, 'notes').map((c) => c.name)).toEqual(['id', 'of_notes']);
      });
    } else {
      it('leaves out a file beside a folder without Parquet files, which listColumns refuses too', async () => {
        const driver = make();
        expect(tablesIn(await driver.listColumnsOfTables(params, 'lake', 'sales', ['notes', 'orders']))).toEqual(['orders']);
        await expect(driver.listColumns(params, 'lake', 'sales', 'notes')).rejects.toThrow();
      });
    }
  });

  it('reads every page of the folder listing of S3', async () => {
    const send = S3Client.prototype.send as unknown as (command: unknown) => Promise<{ Contents?: unknown[]; CommonPrefixes?: unknown[] }>;
    let pages = 0;
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(async function (this: unknown, command: unknown) {
      const { input } = command as { input: { Delimiter?: string; ContinuationToken?: string } };
      const all = await send.call(this, command);
      if (!input.Delimiter) return all;
      // One folder per page
      const folders = all.CommonPrefixes ?? [];
      const at = Number(input.ContinuationToken ?? 0);
      pages++;
      return { CommonPrefixes: folders.slice(at, at + 1), IsTruncated: at + 1 < folders.length, NextContinuationToken: String(at + 1) };
    } as never);

    const batch = await new S3Driver().listColumnsOfTables(params, 'lake', 'sales', ['events', 'both']);
    expect(pages).toBeGreaterThan(1);
    expect(columnsOf(batch, 'events').map((c) => c.name)).toContain('year');
    expect(columnsOf(batch, 'both').map((c) => c.name)).toEqual(['id', 'of_both_folder']);
  });

  it('gives each statement the time limit: the session ends and the others read the rest', async () => {
    const driver = new S3Driver();
    (driver as unknown as { readTimeoutMs: number }).readTimeoutMs = 2_000;
    const sessions = countSessions();
    onDescribe('t0', () => new Promise<never>(() => undefined));

    const batch = await driver.listColumnsOfTables(params, 'lake', 'many', MANY);

    expect(tablesIn(batch)).toEqual(MANY.slice(1).sort());
    expect(sessions.live).toBe(0);
  });

  it('leaves the rest to listColumns when the only session is lost', async () => {
    const sessions = countSessions();
    onDescribe('t1', () => Promise.reject(new Error('connection closed: the DuckDB process ended (SIGKILL)')));

    const batch = await new S3Driver().listColumnsOfTables(params, 'lake', 'many', ['t0', 't1', 't2']);

    expect(tablesIn(batch)).toEqual(['t0']);
    expect(sessions).toEqual({ live: 0, most: 1, opened: 1 });
  });

  it('fails when no session can be opened and nothing was read', async () => {
    jest.spyOn(DuckDBSession, 'create').mockRejectedValue(new Error('no session'));
    await expect(new S3Driver().listColumnsOfTables(params, 'lake', 'many', MANY)).rejects.toThrow('no session');
  });

  it.each([
    [1, 1],
    [4, 1],
    [5, 2],
    [9, 3],
    [40, LAKE_COLUMN_SESSIONS],
  ])('opens a further session only for four more tables: %i tables, %i sessions', async (tables, expected) => {
    const sessions = countSessions();
    const batch = await new S3Driver().listColumnsOfTables(params, 'lake', 'many', MANY.slice(0, tables));
    expect(tablesIn(batch)).toHaveLength(tables);
    // A session whose turn comes when no table is left is not opened
    expect(sessions.opened).toBeGreaterThanOrEqual(1);
    expect(sessions.opened).toBeLessThanOrEqual(expected);
    expect(sessions.live).toBe(0);
  });

  it(`never has more than ${LAKE_COLUMN_SESSIONS} sessions over all requests, each with its share of the memory`, async () => {
    const sessions = countSessions();

    const batches = await Promise.all(
      [new S3Driver(), new AzureBlobDriver(), new S3Driver()].map((d) => d.listColumnsOfTables(params, 'lake', 'many', MANY)),
    );

    for (const batch of batches) expect(tablesIn(batch)).toEqual([...MANY].sort());
    expect(sessions.most).toBe(LAKE_COLUMN_SESSIONS);
    expect(sessions.live).toBe(0);
    const limits = statements.filter((sql) => sql.startsWith('SET memory_limit'));
    expect(limits).toHaveLength(sessions.opened);
    expect(new Set(limits)).toEqual(new Set(["SET memory_limit = '0.125GB';"]));
  });

  describe('the memory share of a session', () => {
    const saved = process.env.DUCKDB_MEMORY_LIMIT;
    afterEach(() => {
      if (saved === undefined) delete process.env.DUCKDB_MEMORY_LIMIT;
      else process.env.DUCKDB_MEMORY_LIMIT = saved;
    });

    it.each([
      [undefined, '119.2 MiB'],
      ['2GiB', '256.0 MiB'],
      ['1.5 GiB', '192.0 MiB'],
    ])('is a share of DUCKDB_MEMORY_LIMIT %s, as DuckDB reads it back', async (limit, share) => {
      if (limit === undefined) delete process.env.DUCKDB_MEMORY_LIMIT;
      else process.env.DUCKDB_MEMORY_LIMIT = limit;
      for (const killable of [false, true]) {
        const session = await DuckDBSession.createInMemory({ killable, memoryShare: LAKE_COLUMN_SESSIONS });
        try {
          const { rows } = await session.query("SELECT current_setting('memory_limit')");
          expect(rows[0][0]).toBe(share);
        } finally {
          await session.close();
        }
      }
    });
  });
});

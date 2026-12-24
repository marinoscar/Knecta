/**
 * #740 on a data lake connection: names in the SQL the driver builds. The first
 * part reads the statements given to a stand-in for the DuckDB session; the
 * second runs them on a real DuckDB over a lake on the local disk.
 */
import { createLake, removeLake, useLakeInDuckDb } from './fake-lake';

jest.mock('@aws-sdk/client-s3', () => jest.requireActual('./fake-lake').fakeS3Sdk());

import { ConnectionParams } from '../driver.interface';
import { DuckDBSession } from '../duckdb.util';
import { S3Driver } from '../s3.driver';

let duckdbInstalled = true;
try {
  require('duckdb');
} catch {
  duckdbInstalled = false;
}
const describeIfDuckDB = duckdbInstalled ? describe : describe.skip;

const params: ConnectionParams = { host: 'us-east-1', port: 443, username: 'k', password: 's', useSsl: true, options: { bucket: 'lake' } };
const driver = new S3Driver();
afterEach(() => jest.restoreAllMocks());

describe('data lake names in SQL (#740)', () => {
  const session = {
    registerView: jest.fn(async () => undefined),
    registerPartitionedView: jest.fn(async () => undefined),
    query: jest.fn(async (_sql: string) => ({ columns: ['a'], rows: [[1, 0, 1, 'a', 'a']] })),
    close: jest.fn(async () => undefined),
  };
  let create: jest.SpyInstance;
  let partitioned: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    create = jest.spyOn(DuckDBSession, 'create').mockResolvedValue(session as unknown as DuckDBSession);
    partitioned = jest.spyOn(driver as any, 'isPartitionedDataset').mockResolvedValue(false);
  });
  const sent = () => session.query.mock.calls.map(([sql]) => sql);

  it('doubles a quote in a table and a column name', async () => {
    await driver.getSampleData(params, 'lake', 'f', 'sec"ret');
    expect(session.registerView).toHaveBeenCalledWith('sec"ret', 's3://lake/f/sec"ret.parquet');
    expect(sent()).toEqual(['SELECT * FROM "sec""ret" LIMIT 5']);

    session.query.mockClear();
    await driver.getColumnStats(params, 'lake', 'f', 'sec"ret', 'c"1');
    expect(sent()).toHaveLength(2);
    for (const sql of sent()) {
      expect(sql).toContain('FROM "sec""ret"');
      expect(sql).toContain('DISTINCT "c""1"');
      expect(sql).not.toMatch(/"c"1"/);
    }

    session.query.mockClear();
    await driver.getColumnValueOverlap(params, 'lake', 'f', 'a', 'c"1', 'f', 'b', 'p"1');
    expect(sent()[0]).toContain('SELECT "c""1" AS val');
    expect(sent()[0]).toContain('CAST("p""1" AS VARCHAR)');
    expect(sent()[0]).toContain('WHERE "p""1" IS NOT NULL');
  });

  it('refuses a name it cannot quote before the store or DuckDB is asked', async () => {
    for (const bad of ['', 'a\0b']) {
      await expect(driver.listColumns(params, 'lake', 'f', bad)).rejects.toThrow('Cannot read table "lake"."f"');
      await expect(driver.getSampleData(params, 'lake', 'f', bad)).rejects.toThrow('Cannot read table "lake"."f"');
      await expect(driver.getColumnStats(params, 'lake', 'f', 't', bad)).rejects.toThrow('Cannot read table "lake"."f"."t"');
      await expect(driver.getColumnValueOverlap(params, 'lake', 'f', 'a', 'x', 'f', bad, 'x')).rejects.toThrow('Cannot read table "lake"."f"');
    }
    expect(partitioned).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describeIfDuckDB('data lake names on a real DuckDB (#740)', () => {
  const ODD = ['sec-ret', 'sec ret', 'sec.ret', 'sec"ret', 'SecRet'];
  const rows = (name: string) => `SELECT '${name}:' || i AS "o""ri-gin", 'decoy' AS origin FROM range(2) t(i)`;

  beforeAll(() => createLake(Object.fromEntries(['secret', ...ODD].map((n) => [`lake/f/${n}.parquet`, rows(n)]))));
  afterAll(() => removeLake());
  beforeEach(() => void useLakeInDuckDb());

  it.each(ODD)('reads %s and not another table', async (name) => {
    const own = [`${name}:0`, `${name}:1`];
    expect((await driver.getSampleData(params, 'lake', 'f', name)).rows.map((r) => r[0]).sort()).toEqual(own);
    const stats = await driver.getColumnStats(params, 'lake', 'f', name, 'o"ri-gin');
    expect([...stats.sampleValues].sort()).toEqual(own);
    expect(
      await driver.getColumnValueOverlap(params, 'lake', 'f', name, 'o"ri-gin', 'f', name, 'o"ri-gin'),
    ).toMatchObject({ overlapCount: 2, parentDistinctCount: 2 });
    expect(
      await driver.getColumnValueOverlap(params, 'lake', 'f', name, 'o"ri-gin', 'f', 'secret', 'o"ri-gin'),
    ).toMatchObject({ overlapCount: 0 });
  });
});

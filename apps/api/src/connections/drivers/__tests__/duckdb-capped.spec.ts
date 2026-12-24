/**
 * Row cap and dry run against the real DuckDB engine (in memory, no cloud
 * storage): the DataLakeSession over a DuckDBSession whose views are local
 * tables. Skipped when the native module is not installed.
 */
import { DataLakeSession } from '../datalake-base.driver';

let duckdb: typeof import('duckdb') | null = null;
try {
  duckdb = require('duckdb');
} catch {
  duckdb = null;
}
const describeIfDuckDB = duckdb ? describe : describe.skip;

/** A DuckDBSession-shaped wrapper over a plain in-memory connection. */
async function makeSession() {
  // Use the real class's methods against a prepared connection.
  const { DuckDBSession } = jest.requireActual('../duckdb.util');
  const db = new duckdb!.Database(':memory:');
  const conn = db.connect();
  const session = Object.create(DuckDBSession.prototype);
  Object.assign(session, { db, conn });
  await session.exec('CREATE TABLE big AS SELECT range AS id FROM range(100000)');
  return session;
}

describeIfDuckDB('DataLakeSession on DuckDB (real engine)', () => {
  it('reads at most maxRows + 1 rows and reports truncated', async () => {
    const inner = await makeSession();
    const streamSpy = jest.spyOn(inner.conn, 'stream');
    const session = new DataLakeSession(inner, async () => []);

    const capped = await session.query('SELECT id FROM big', 500);
    expect(capped.rowCount).toBe(500);
    expect(capped.truncated).toBe(true);
    expect(streamSpy).toHaveBeenCalledWith('SELECT id FROM big');

    const small = await session.query('SELECT id FROM big WHERE id < 10', 500);
    expect(small).toMatchObject({ rowCount: 10, truncated: false });
    await session.close();
  });

  it('keeps the statement\'s own ORDER BY ... LIMIT', async () => {
    const session = new DataLakeSession(await makeSession(), async () => []);
    const result = await session.query('SELECT id FROM big ORDER BY id DESC LIMIT 3', 500);
    expect(result.rows.map((r) => Number(r[0]))).toEqual([99999, 99998, 99997]);
    expect(result.truncated).toBe(false);

    const tighter = await session.query('SELECT id FROM big ORDER BY id DESC LIMIT 3', 2);
    expect(tighter.rows.map((r) => Number(r[0]))).toEqual([99999, 99998]);
    expect(tighter.truncated).toBe(true);
    await session.close();
  });

  it('dry-runs a valid query, a bad column and a syntax error', async () => {
    const session = new DataLakeSession(await makeSession(), async () => []);
    await expect(session.validate('SELECT id FROM big')).resolves.toEqual({ ok: true });
    const badColumn = await session.validate('SELECT nope FROM big');
    expect(badColumn.ok).toBe(false);
    expect(!badColumn.ok && badColumn.error).toMatch(/nope/);
    const syntax = await session.validate('SELECT id FROM big WHERE');
    expect(syntax.ok).toBe(false);
    expect(await session.isAlive()).toBe(true);
    await session.close();
    expect(await session.isAlive()).toBe(false);
  });

  it('places a view in a catalog of its own after the lock-down, and still cannot read a local file (#650)', async () => {
    const { DuckDBSession } = jest.requireActual('../duckdb.util');
    const session = await DuckDBSession.createInMemory();
    try {
      await session.lockDown();
      // The catalog and schema are made; what fails is the read of the file
      await expect(session.registerView('orders', '/etc/hostname', { catalog: 'my-lake', schema: 'sales' })).rejects.toThrow(
        /LocalFileSystem has been disabled/,
      );
      const { rows } = await session.query(`SELECT catalog_name FROM information_schema.schemata WHERE schema_name = 'sales'`);
      expect(rows).toEqual([['my-lake']]);
      await session.detachCatalog('my-lake');
      expect((await session.query(`SELECT 1 FROM information_schema.schemata WHERE schema_name = 'sales'`)).rows).toEqual([]);
    } finally {
      await session.close();
    }
  });
});

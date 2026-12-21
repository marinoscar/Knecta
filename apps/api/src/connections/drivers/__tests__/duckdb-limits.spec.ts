/**
 * Finding D1 of epic #333 (#345): every DuckDB session (data lake and
 * research combine) sets `memory_limit` and `threads` from
 * `DUCKDB_MEMORY_LIMIT` (default 1GB) and `DUCKDB_THREADS` (default 2) before
 * its configuration is locked. Real DuckDB: the limits are read back with
 * `current_setting`.
 */
import { DEFAULT_DUCKDB_MEMORY_LIMIT, DEFAULT_DUCKDB_THREADS, DuckDBSession, duckdbLimits } from '../duckdb.util';

const ENV_KEYS = ['DUCKDB_MEMORY_LIMIT', 'DUCKDB_THREADS'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function settings(session: DuckDBSession): Promise<{ memory: string; threads: number }> {
  const { rows } = await session.query("SELECT current_setting('memory_limit') AS m, current_setting('threads') AS t");
  return { memory: String(rows[0][0]), threads: Number(rows[0][1]) };
}

describe('duckdbLimits', () => {
  it('defaults to 1GB and 2 threads', () => {
    expect(duckdbLimits({})).toEqual({ memoryLimit: DEFAULT_DUCKDB_MEMORY_LIMIT, threads: DEFAULT_DUCKDB_THREADS });
    expect(DEFAULT_DUCKDB_MEMORY_LIMIT).toBe('1GB');
    expect(DEFAULT_DUCKDB_THREADS).toBe(2);
  });

  it('reads the environment', () => {
    expect(duckdbLimits({ DUCKDB_MEMORY_LIMIT: '512MB', DUCKDB_THREADS: '4' })).toEqual({ memoryLimit: '512MB', threads: 4 });
    expect(duckdbLimits({ DUCKDB_MEMORY_LIMIT: '1.5 GiB' })).toEqual({ memoryLimit: '1.5GiB', threads: 2 });
  });

  it('falls back to the default on a value that is not a size or a thread count', () => {
    for (const bad of ["1GB'; SET threads=64; --", 'lots', '-1GB', '']) {
      expect(duckdbLimits({ DUCKDB_MEMORY_LIMIT: bad }).memoryLimit).toBe('1GB');
    }
    for (const bad of ['0', '65', '2.5', 'two', '-3']) {
      expect(duckdbLimits({ DUCKDB_THREADS: bad }).threads).toBe(2);
    }
  });
});

describe('DuckDB session limits (real DuckDB)', () => {
  it('a combine session sets the default memory limit and threads, read back with current_setting', async () => {
    const session = await DuckDBSession.createInMemory();
    try {
      // 1GB is 1000^3 bytes, which DuckDB reports in MiB
      expect(await settings(session)).toEqual({ memory: '953.6 MiB', threads: 2 });
    } finally {
      await session.close();
    }
  });

  it('uses DUCKDB_MEMORY_LIMIT and DUCKDB_THREADS', async () => {
    process.env.DUCKDB_MEMORY_LIMIT = '1GiB';
    process.env.DUCKDB_THREADS = '1';
    const session = await DuckDBSession.createInMemory();
    try {
      expect(await settings(session)).toEqual({ memory: '1.0 GiB', threads: 1 });
    } finally {
      await session.close();
    }
  });

  it('keeps the limits after lockDown, and a statement cannot change them', async () => {
    const session = await DuckDBSession.createInMemory();
    try {
      await session.lockDown();
      expect(await settings(session)).toEqual({ memory: '953.6 MiB', threads: 2 });
      await expect(session.exec('SET threads = 8;')).rejects.toThrow(/locked/i);
      await expect(session.exec("SET memory_limit = '64GB';")).rejects.toThrow(/locked/i);
    } finally {
      await session.close();
    }
  });
});

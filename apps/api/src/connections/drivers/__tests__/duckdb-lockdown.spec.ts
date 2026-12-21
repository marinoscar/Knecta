// ==========================================
// Mock the duckdb native module
// ==========================================

const mockExecCalls: string[] = [];
const mockConn = {
  exec: jest.fn((sql: string, cb: (err: Error | null) => void) => {
    mockExecCalls.push(sql);
    cb(null);
  }),
  all: jest.fn(),
};

function mockDuckdbInstalled(): boolean {
  try {
    require.resolve('duckdb');
    return true;
  } catch {
    return false;
  }
}

jest.mock(
  'duckdb',
  () => ({
    Database: jest.fn().mockImplementation(() => ({
      connect: () => mockConn,
      close: jest.fn(),
    })),
  }),
  // Virtual only where the native module is not installed: a virtual mock of an
  // installed module is ignored once another suite in the worker has loaded it
  { virtual: !mockDuckdbInstalled() },
);

import { DuckDBSession } from '../duckdb.util';

describe('DuckDBSession.lockDown', () => {
  beforeEach(() => {
    mockExecCalls.length = 0;
  });

  it('disables the local file system, extension auto-loading and locks the configuration', async () => {
    const session = await DuckDBSession.create({
      storageType: 's3',
      credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'us-east-1' },
    });
    mockExecCalls.length = 0;

    await session.lockDown();

    expect(mockExecCalls).toEqual([
      "SET disabled_filesystems = 'LocalFileSystem';",
      'SET autoinstall_known_extensions = false;',
      'SET autoload_known_extensions = false;',
      'SET lock_configuration = true;',
    ]);
  });

  it('sets the memory and thread limits first, before credentials and the lock (#345, D1)', async () => {
    mockExecCalls.length = 0;
    const session = await DuckDBSession.create({
      storageType: 's3',
      credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'us-east-1' },
    });
    await session.lockDown();
    expect(mockExecCalls.slice(0, 2)).toEqual(["SET memory_limit = '1GB';", 'SET threads = 2;']);
    expect(mockExecCalls.indexOf('SET threads = 2;')).toBeLessThan(mockExecCalls.indexOf('INSTALL httpfs;'));
    expect(mockExecCalls.indexOf('SET threads = 2;')).toBeLessThan(mockExecCalls.indexOf('SET lock_configuration = true;'));
  });

  it('runs after credentials are configured (extensions are installed first)', async () => {
    const session = await DuckDBSession.create({
      storageType: 's3',
      credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'us-east-1' },
    });
    await session.lockDown();

    const loadIdx = mockExecCalls.indexOf('LOAD httpfs;');
    const lockIdx = mockExecCalls.indexOf('SET lock_configuration = true;');
    expect(loadIdx).toBeGreaterThanOrEqual(0);
    expect(lockIdx).toBeGreaterThan(loadIdx);
  });
});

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

jest.mock(
  'duckdb',
  () => ({
    Database: jest.fn().mockImplementation(() => ({
      connect: () => mockConn,
      close: jest.fn(),
    })),
  }),
  { virtual: true },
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

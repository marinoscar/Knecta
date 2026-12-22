import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDiscovery } from '../../hooks/useDiscovery';
import {
  getConnectionDatabases,
  getConnectionSchemas,
  getConnectionTables,
} from '../../services/api';
import type { DatabaseInfo, SchemaInfo, TableInfo } from '../../types';

vi.mock('../../services/api', () => ({
  getConnectionDatabases: vi.fn(),
  getConnectionSchemas: vi.fn(),
  getConnectionTables: vi.fn(),
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Each call of a mocked function gets its own promise, settled by the test. */
function controlled<T>(mock: (...args: never[]) => Promise<T>): Deferred<T>[] {
  const calls: Deferred<T>[] = [];
  vi.mocked(mock as () => Promise<T>).mockImplementation(() => {
    const d = deferred<T>();
    calls.push(d);
    return d.promise;
  });
  return calls;
}

const table = (schema: string, name: string): TableInfo => ({ name, schema, database: 'DB', type: 'TABLE' });
const schema = (name: string): SchemaInfo => ({ name, database: 'DB' });

describe('useDiscovery', () => {
  let databaseCalls: Deferred<DatabaseInfo[]>[];
  let schemaCalls: Deferred<SchemaInfo[]>[];
  let tableCalls: Deferred<TableInfo[]>[];

  beforeEach(() => {
    vi.resetAllMocks();
    databaseCalls = controlled<DatabaseInfo[]>(getConnectionDatabases);
    schemaCalls = controlled<SchemaInfo[]>(getConnectionSchemas);
    tableCalls = controlled<TableInfo[]>(getConnectionTables);
  });

  type Hook = ReturnType<typeof renderHook<ReturnType<typeof useDiscovery>, unknown>>['result'];

  const setup = () => renderHook(() => useDiscovery()).result;

  /** Starts a call without waiting for its answer. */
  const start = (fn: () => Promise<void>) => act(() => void fn());

  const settle = <T,>(d: Deferred<T>, value: T) =>
    act(async () => {
      d.resolve(value);
      await d.promise;
    });

  const fail = <T,>(d: Deferred<T>, message: string) =>
    act(async () => {
      d.reject(new Error(message));
      await d.promise.catch(() => undefined);
    });

  const fetchTablesOf = (result: Hook, ...names: string[]) =>
    act(() => {
      names.forEach((name) => void result.current.fetchTables('c1', 'DB', name));
    });

  it('starts idle, with nothing loaded', () => {
    const result = setup();
    expect(result.current).toMatchObject({
      databases: [],
      schemas: [],
      tables: [],
      isLoading: false,
      error: null,
      schemasLoaded: false,
      tablesLoaded: false,
    });
  });

  it('sets schemasLoaded only once the schema request has succeeded', async () => {
    const result = setup();
    start(() => result.current.fetchSchemas('c1', 'DB'));
    expect(result.current).toMatchObject({ isLoading: true, schemasLoaded: false });

    await settle(schemaCalls[0], [schema('A')]);
    expect(result.current).toMatchObject({ isLoading: false, schemasLoaded: true, schemas: [schema('A')] });
  });

  it('leaves schemasLoaded false when the schema request fails', async () => {
    const result = setup();
    start(() => result.current.fetchSchemas('c1', 'DB'));
    await fail(schemaCalls[0], 'no access');
    expect(result.current).toMatchObject({ isLoading: false, schemasLoaded: false, error: 'no access', schemas: [] });
  });

  it('drops the schemas of the previous database while the next one is requested', async () => {
    const result = setup();
    start(() => result.current.fetchSchemas('c1', 'DB'));
    await settle(schemaCalls[0], [schema('A')]);

    start(() => result.current.fetchSchemas('c1', 'OTHER'));
    expect(result.current).toMatchObject({ isLoading: true, schemasLoaded: false, schemas: [] });
  });

  it('stays loading until the last of several schemas has answered', async () => {
    const result = setup();
    fetchTablesOf(result, 'A', 'B', 'C');
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false });

    await settle(tableCalls[1], [table('B', 'b1')]);
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false });

    await settle(tableCalls[2], []);
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false });

    await settle(tableCalls[0], [table('A', 'a1')]);
    expect(result.current).toMatchObject({ isLoading: false, tablesLoaded: true });
    expect(result.current.tables).toEqual([table('B', 'b1'), table('A', 'a1')]);
  });

  it.each([
    ['the failure answers first', 0],
    ['the success answers first', 1],
  ])('keeps the error of one schema and the tables of another when %s', async (_label, first) => {
    const result = setup();
    fetchTablesOf(result, 'A', 'B');
    const answers = [() => fail(tableCalls[0], 'denied on A'), () => settle(tableCalls[1], [table('B', 'b1')])];

    await answers[first]();
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false });

    await answers[1 - first]();
    expect(result.current).toMatchObject({ isLoading: false, tablesLoaded: true, error: 'denied on A' });
    expect(result.current.tables).toEqual([table('B', 'b1')]);
  });

  it('does not duplicate tables when a schema is fetched again', async () => {
    const result = setup();
    fetchTablesOf(result, 'A', 'B');
    await settle(tableCalls[0], [table('A', 'a1')]);
    await settle(tableCalls[1], [table('B', 'b1')]);

    fetchTablesOf(result, 'A');
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false });
    await settle(tableCalls[2], [table('A', 'a1'), table('A', 'a2')]);

    expect(result.current.tables).toEqual([table('B', 'b1'), table('A', 'a1'), table('A', 'a2')]);
    expect(result.current).toMatchObject({ isLoading: false, tablesLoaded: true });
  });

  it.each(['answer', 'error'])(
    'ignores a late %s of another database and does not disturb loading',
    async (kind) => {
      const result = setup();
      fetchTablesOf(result, 'OLD');
      start(() => result.current.fetchSchemas('c1', 'OTHER'));

      if (kind === 'answer') await settle(tableCalls[0], [table('OLD', 't')]);
      else await fail(tableCalls[0], 'old failure');

      expect(result.current).toMatchObject({
        tables: [],
        error: null,
        isLoading: true,
        tablesLoaded: false,
        schemasLoaded: false,
      });
      await settle(schemaCalls[0], [schema('NEW')]);
      expect(result.current).toMatchObject({ isLoading: false, schemasLoaded: true, schemas: [schema('NEW')] });
    },
  );

  it.each(['answer', 'error'])('ignores a late schema %s of another database', async (kind) => {
    const result = setup();
    start(() => result.current.fetchSchemas('c1', 'FIRST'));
    start(() => result.current.fetchSchemas('c1', 'SECOND'));
    await settle(schemaCalls[1], [schema('NEW')]);

    if (kind === 'answer') await settle(schemaCalls[0], [schema('OLD')]);
    else await fail(schemaCalls[0], 'old failure');

    expect(result.current).toMatchObject({
      schemas: [schema('NEW')],
      error: null,
      isLoading: false,
      schemasLoaded: true,
    });
  });

  it.each(['answer', 'error'])('ignores every late %s after reset', async (kind) => {
    const result = setup();
    start(() => result.current.fetchDatabases('c1'));
    start(() => result.current.fetchSchemas('c1', 'DB'));
    fetchTablesOf(result, 'A');
    act(() => result.current.reset());
    expect(result.current.isLoading).toBe(false);

    if (kind === 'answer') {
      await settle(databaseCalls[0], [{ name: 'DB' }]);
      await settle(schemaCalls[0], [schema('A')]);
      await settle(tableCalls[0], [table('A', 'a1')]);
    } else {
      await fail(databaseCalls[0], 'late databases');
      await fail(schemaCalls[0], 'late schemas');
      await fail(tableCalls[0], 'late tables');
    }

    expect(result.current).toMatchObject({
      databases: [],
      schemas: [],
      tables: [],
      error: null,
      isLoading: false,
      schemasLoaded: false,
      tablesLoaded: false,
    });
  });

  it('keeps counting the new requests correctly after stale ones answer', async () => {
    const result = setup();
    fetchTablesOf(result, 'OLD1', 'OLD2');
    act(() => result.current.reset());
    fetchTablesOf(result, 'NEW1', 'NEW2');

    await settle(tableCalls[0], [table('OLD1', 'x')]);
    await fail(tableCalls[1], 'old failure');
    await settle(tableCalls[2], [table('NEW1', 'n1')]);
    expect(result.current).toMatchObject({ isLoading: true, tablesLoaded: false, error: null });

    await settle(tableCalls[3], [table('NEW2', 'n2')]);
    expect(result.current).toMatchObject({ isLoading: false, tablesLoaded: true });
    expect(result.current.tables).toEqual([table('NEW1', 'n1'), table('NEW2', 'n2')]);
  });

  it('keeps the database list when fetchSchemas starts while it is pending', async () => {
    const result = setup();
    start(() => result.current.fetchDatabases('c1'));
    start(() => result.current.fetchSchemas('c1', 'DB'));

    await settle(schemaCalls[0], [schema('A')]);
    expect(result.current.isLoading).toBe(true);

    await settle(databaseCalls[0], [{ name: 'DB' }]);
    expect(result.current).toMatchObject({
      databases: [{ name: 'DB' }],
      schemas: [schema('A')],
      isLoading: false,
    });
  });

  it('ignores the database list of a connection that was replaced', async () => {
    const result = setup();
    start(() => result.current.fetchDatabases('c1'));
    start(() => result.current.fetchDatabases('c2'));

    await settle(databaseCalls[0], [{ name: 'OLD' }]);
    expect(result.current).toMatchObject({ databases: [], isLoading: true });

    await settle(databaseCalls[1], [{ name: 'NEW' }]);
    expect(result.current).toMatchObject({ databases: [{ name: 'NEW' }], isLoading: false });
  });
});

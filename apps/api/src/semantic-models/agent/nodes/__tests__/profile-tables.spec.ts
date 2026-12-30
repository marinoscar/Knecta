import { oneSource } from '../../__tests__/helpers/generation-stubs';
import { NO_PROGRESS } from '../../run-progress';
import { createProfileTablesNode, tableConcurrency, DEFAULT_TABLE_CONCURRENCY } from '../profile-tables';

describe('profile_tables node (SMQ.6)', () => {
  const env = process.env.SEMANTIC_MODEL_CONCURRENCY;
  afterEach(() => {
    if (env === undefined) delete process.env.SEMANTIC_MODEL_CONCURRENCY;
    else process.env.SEMANTIC_MODEL_CONCURRENCY = env;
  });

  it('reads the table concurrency from SEMANTIC_MODEL_CONCURRENCY, clamped to 1-20', () => {
    delete process.env.SEMANTIC_MODEL_CONCURRENCY;
    expect(tableConcurrency()).toBe(DEFAULT_TABLE_CONCURRENCY);
    process.env.SEMANTIC_MODEL_CONCURRENCY = '3';
    expect(tableConcurrency()).toBe(3);
    process.env.SEMANTIC_MODEL_CONCURRENCY = '99';
    expect(tableConcurrency()).toBe(20);
    process.env.SEMANTIC_MODEL_CONCURRENCY = '0';
    expect(tableConcurrency()).toBe(1);
    process.env.SEMANTIC_MODEL_CONCURRENCY = 'abc';
    expect(tableConcurrency()).toBe(DEFAULT_TABLE_CONCURRENCY);
  });

  it('fails a table whose columns cannot be listed and profiles the others', async () => {
    const discovery = {
      getForeignKeys: jest.fn(async () => { throw new Error('no access'); }),
      listTables: jest.fn(async () => { throw new Error('no access'); }),
      listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => {
        if (table === 'broken') throw new Error('relation does not exist');
        return { data: [{ name: 'id', dataType: 'integer', nativeType: 'int4', isNullable: false, isPrimaryKey: true }] };
      }),
      getTableComment: jest.fn(async () => { throw new Error('catalog'); }),
      listUniqueConstraints: jest.fn(async () => { throw new Error('catalog'); }),
      profileColumnStats: jest.fn(async () => ({ data: { sampledRows: 2, columns: [{ distinctCount: 2, emptyCount: 0, min: '1', max: '2' }] } })),
      getTopValuesOfColumns: jest.fn(async () => ({ data: [] })),
    };
    const events: any[] = [];
    const node = createProfileTablesNode(discovery as any, NO_PROGRESS, (e) => events.push(e), {
      sampleRows: 100, maxSampleValues: 5, denyPatterns: [],
    });
    const out = await node({ ...oneSource(['public.ok', 'public.broken'], { database: 'db' }), tokensUsed: { prompt: 0, completion: 0, total: 0 } } as any);

    expect(out.tableProfiles.map((p) => p.table)).toEqual(['public.ok']);
    expect(out.tableProfiles[0]).toMatchObject({ comment: null, rowCountEstimate: null, sampledRows: 2, declaredUniqueKeys: [] });
    expect(out.failedTables).toEqual(['public.broken']);
    expect(out.failedTableDetails).toEqual([{ table: 'public.broken', reasonCode: 'discovery_failed', message: expect.any(String) }]);
    expect(out.foreignKeys).toEqual([]);
    expect(events.some((e) => e.type === 'table_error' && e.tableName === 'public.broken')).toBe(true);
    expect(discovery.profileColumnStats).toHaveBeenCalledWith('conn-1', 'db', 'public', 'ok', [{ name: 'id', kind: 'numeric' }], 100, { rowCountEstimate: null });
  });

  describe('progress while profiling (#755)', () => {
    const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

    /** A run over `tables` whose tables end when the test says so; `broken` ones fail. */
    function setup(tables: string[], counted: jest.Mock, broken: string[] = []) {
      process.env.SEMANTIC_MODEL_CONCURRENCY = '20';
      const release = new Map<string, () => void>();
      const discovery = {
        getForeignKeys: jest.fn(async () => ({ data: [] })),
        listTables: jest.fn(async () => ({ data: [] })),
        listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => {
          await new Promise<void>((resolve) => release.set(table, resolve));
          if (broken.includes(table)) throw new Error('relation does not exist');
          return { data: [{ name: 'id', dataType: 'integer', nativeType: 'int4', isNullable: false, isPrimaryKey: true }] };
        }),
        getTableComment: jest.fn(async () => ({ data: 'secret comment' })),
        listUniqueConstraints: jest.fn(async () => ({ data: [] })),
        profileColumnStats: jest.fn(async () => ({
          data: { sampledRows: 2, columns: [{ distinctCount: 2, emptyCount: 0, min: 'secret-min', max: 'secret-max' }] },
        })),
        getTopValuesOfColumns: jest.fn(async () => ({ data: [['secret-value']] })),
      };
      const events: any[] = [];
      const node = createProfileTablesNode(discovery as any, { ...NO_PROGRESS, counted }, (e) => events.push(e), {
        sampleRows: 100, maxSampleValues: 5, denyPatterns: [],
      });
      const run = node({
        ...oneSource(tables.map((t) => `public.${t}`), { database: 'db' }),
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      } as any);
      const end = async (table: string) => {
        release.get(table)!();
        await flushMicrotasks();
      };
      return { run, end, events };
    }

    it('counts each table as it ends, failed ones included', async () => {
      const counted = jest.fn();
      const { run, end, events } = setup(['a', 'b', 'c'], counted, ['b']);
      await flushMicrotasks();
      expect(counted).not.toHaveBeenCalled();

      await end('c');
      expect(counted.mock.calls).toEqual([['profile_tables', 1, 3]]);
      await end('b');
      await end('a');
      const out = await run;

      expect(counted.mock.calls).toEqual([
        ['profile_tables', 1, 3],
        ['profile_tables', 2, 3],
        ['profile_tables', 3, 3],
      ]);
      expect(out.failedTables).toEqual(['public.b']);
      expect(events.filter((e) => e.type === 'table_profiled')).toEqual([
        { type: 'table_profiled', tableName: 'public.c', profiledTables: 1, totalTables: 3 },
        { type: 'table_profiled', tableName: 'public.b', profiledTables: 2, totalTables: 3 },
        { type: 'table_profiled', tableName: 'public.a', profiledTables: 3, totalTables: 3 },
      ]);
      expect(JSON.stringify([counted.mock.calls, events])).not.toContain('secret');
    });
  });
});

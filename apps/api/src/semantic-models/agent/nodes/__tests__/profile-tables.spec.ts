import { oneSource } from '../../__tests__/helpers/generation-stubs';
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
      getTopColumnValues: jest.fn(async () => ({ data: [] })),
    };
    const service = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
    const events: any[] = [];
    const node = createProfileTablesNode(discovery as any, service as any, 'run', (e) => events.push(e), {
      sampleRows: 100, maxSampleValues: 5, denyPatterns: [],
    });
    const out = await node({ ...oneSource(['public.ok', 'public.broken'], { database: 'db' }), tokensUsed: { prompt: 0, completion: 0, total: 0 } } as any);

    expect(out.tableProfiles.map((p) => p.table)).toEqual(['public.ok']);
    expect(out.tableProfiles[0]).toMatchObject({ comment: null, rowCountEstimate: null, sampledRows: 2, declaredUniqueKeys: [] });
    expect(out.failedTables).toEqual(['public.broken']);
    expect(out.failedTableDetails).toEqual([{ table: 'public.broken', reasonCode: 'discovery_failed', message: expect.any(String) }]);
    expect(out.foreignKeys).toEqual([]);
    expect(events.some((e) => e.type === 'table_error' && e.tableName === 'public.broken')).toBe(true);
    expect(discovery.profileColumnStats).toHaveBeenCalledWith('conn-1', 'db', 'public', 'ok', [{ name: 'id', kind: 'numeric' }], 100);
  });

  describe('progress while profiling (#755)', () => {
    const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

    /** A run over `tables` whose tables end when the test says so; `broken` ones fail. */
    function setup(tables: string[], updateRunProgress: jest.Mock, broken: string[] = []) {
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
        getTopColumnValues: jest.fn(async () => ({ data: [{ value: 'secret-value', count: 2 }] })),
      };
      const events: any[] = [];
      const node = createProfileTablesNode(discovery as any, { updateRunProgress } as any, 'run-1', (e) => events.push(e), {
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

    it('writes the progress at the start and as each table ends, failed ones included', async () => {
      const update = jest.fn().mockResolvedValue(undefined);
      const { run, end, events } = setup(['a', 'b', 'c'], update, ['b']);
      await flushMicrotasks();
      const written = () => update.mock.calls.map(([, p]) => p);
      expect(update.mock.calls).toEqual([
        ['run-1', {
          currentStep: 'profile_tables', currentStepLabel: 'Profiling Tables',
          completedTables: 0, profiledTables: 0, totalTables: 3, failedTables: [], percentComplete: 0,
          tokensUsed: { prompt: 0, completion: 0, total: 0 }, steps: [],
        }],
      ]);

      await end('c');
      expect(written()[1]).toMatchObject({ profiledTables: 1, failedTables: [], percentComplete: 7 });
      await end('b');
      expect(written()[2]).toMatchObject({ profiledTables: 2, failedTables: ['public.b'], percentComplete: 13 });
      await end('a');
      await run;

      expect(written()).toHaveLength(4);
      expect(written()[3]).toMatchObject({ profiledTables: 3, totalTables: 3, failedTables: ['public.b'], percentComplete: 20 });
      expect(written().every((p) => p.completedTables === 0)).toBe(true);
      expect(events.filter((e) => e.type === 'table_profiled')).toEqual([
        { type: 'table_profiled', tableName: 'public.c', profiledTables: 1, totalTables: 3, percentComplete: 7 },
        { type: 'table_profiled', tableName: 'public.b', profiledTables: 2, totalTables: 3, percentComplete: 13 },
        { type: 'table_profiled', tableName: 'public.a', profiledTables: 3, totalTables: 3, percentComplete: 20 },
      ]);
      expect(JSON.stringify([written(), events])).not.toContain('secret');
    });

    it('never lowers the stored count when writes are slow, and returns after the last one landed', async () => {
      const tables = ['a', 'b', 'c', 'd', 'e', 'f'];
      const stored: number[] = [];
      const landWrite: (() => void)[] = [];
      const update = jest.fn(async (_id: string, p: any) => {
        await new Promise<void>((resolve) => landWrite.push(resolve));
        stored.push(p.profiledTables);
      });
      const { run, end, events } = setup(tables, update);
      let returned = false;
      void run.then(() => { returned = true; });
      await flushMicrotasks();
      await Promise.all(tables.map(end));
      // The tables did not wait for the first write, and no second one overtakes it
      expect(events.filter((e) => e.type === 'table_profiled').map((e) => e.profiledTables)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(update).toHaveBeenCalledTimes(1);

      landWrite[0]();
      await flushMicrotasks();
      expect(update).toHaveBeenCalledTimes(2);
      expect(returned).toBe(false);

      landWrite[1]();
      await run;
      expect(stored).toEqual([0, 6]);
    });

    it.each([
      ['rejects', jest.fn().mockRejectedValue(new Error('database down'))],
      ['throws', jest.fn(() => { throw new Error('database down'); })],
    ])('goes on when the progress write %s', async (_how, update) => {
      const { run, end } = setup(['a', 'b'], update as jest.Mock);
      await flushMicrotasks();
      await end('a');
      await end('b');
      const out = await run;
      expect(out.tableProfiles.map((p) => p.table)).toEqual(['public.a', 'public.b']);
      expect(out.failedTables).toEqual([]);
      expect(update).toHaveBeenCalledTimes(3);
    });
  });
});

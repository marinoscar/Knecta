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
});

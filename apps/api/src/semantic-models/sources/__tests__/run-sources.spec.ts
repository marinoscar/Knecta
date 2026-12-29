/** #644: the sources of a generation run (run-sources), its warehouse reads (SourceReads) and TableKeys. */
import { createCrossSourceRelationshipsNode } from '../../agent/nodes/cross-source-relationships';
import { routeAfterProof } from '../../agent/graph';
import { SourceReads } from '../../agent/utils/source-reads';
import { TableKeys } from '../dataset-source';
import {
  RunSource,
  connectionOfDataset,
  keyRejectedDatasets,
  promptConnection,
  runScope,
  sourceOfPair,
  withSourceKeys,
} from '../run-sources';
import { setDatasetQuery, sourceOfDataset, statedSourceKey, statedSourceKeys } from '../dataset-source';
import { SOURCES, dataset, twoSourceModel } from './two-sources.fixture';

const runSources: RunSource[] = SOURCES.map((s) => ({ ...s, dbType: 'postgresql' }));
const connections = [
  { id: 'conn-a', name: 'Ventas', dbType: 'postgresql' },
  { id: 'conn-b', name: 'Ventas', dbType: 'snowflake' },
];
const t = (connectionId: string, database: string, table: string) => ({ connectionId, database, schema: 'public', table });

describe('runScope', () => {
  it('makes one source per connection and database, with distinct keys', () => {
    const scope = runScope(
      [t('conn-a', 'erp', 'orders'), t('conn-b', 'erp', 'orders'), t('conn-a', 'hr', 'staff'), t('conn-a', 'erp', 'lines')],
      connections,
    );
    expect(scope.sources.map((s) => s.connectionId)).toEqual(['conn-a', 'conn-b', 'conn-a']);
    expect(new Set(scope.sources.map((s) => s.key)).size).toBe(3);
    expect(scope.added).toEqual(scope.sources);
    expect(scope.tables.map((x) => [x.table, x.sourceKey === scope.sources[0].key, x.database])).toEqual([
      ['orders', true, 'erp'],
      ['orders', false, 'erp'],
      ['staff', false, 'hr'],
      ['lines', true, 'erp'],
    ]);
    expect(scope.sources.map((s) => s.dbType)).toEqual(['postgresql', 'snowflake', 'postgresql']);
  });

  it('adds only what the model does not have, and a new key does not collide', () => {
    const model: RunSource[] = [{ key: 'ventas', connectionId: 'CONN-A', databaseName: 'erp', dbType: 'postgresql' }];
    const scope = runScope([t('conn-a', 'erp', 'orders'), t('conn-b', 'erp', 'orders')], connections, model);
    expect(scope.sources[0]).toBe(model[0]);
    expect(scope.added).toHaveLength(1);
    expect(scope.added[0].key).not.toBe('ventas');
    expect(scope.tables[0].sourceKey).toBe('ventas');
  });
});

describe('sourceOfPair', () => {
  const whole = { key: 'all', connectionId: 'c', databaseName: null };
  const one = { key: 'erp', connectionId: 'c', databaseName: 'erp' };

  it('prefers the exact database, else the whole connection, else nothing', () => {
    expect(sourceOfPair({ connectionId: 'C', databaseName: 'erp' }, [whole, one])?.key).toBe('erp');
    expect(sourceOfPair({ connectionId: 'c', databaseName: 'hr' }, [whole, one])?.key).toBe('all');
    expect(sourceOfPair({ connectionId: 'c', databaseName: 'hr' }, [one])).toBeUndefined();
    expect(sourceOfPair({ connectionId: 'd', databaseName: 'erp' }, [whole, one])).toBeUndefined();
  });
});

describe('withSourceKeys', () => {
  const unkeyed = () => {
    const model = twoSourceModel() as any;
    const def = model.semantic_model[0];
    def.datasets = [dataset('orders', 'erp.public.orders', null, []), dataset('ops_orders', 'ops.public.orders', 'ops', [])];
    return model;
  };

  it('writes the key where none is stated, leaves the input alone and is idempotent', () => {
    const input = unkeyed();
    const before = JSON.stringify(input);
    const once = withSourceKeys(input, [SOURCES[0]]);

    expect(JSON.stringify(input)).toBe(before);
    expect(once).not.toBe(input);
    expect(JSON.stringify(once)).toContain('ventas');
    expect(withSourceKeys(once, [SOURCES[0]])).toBe(once);
    expect(JSON.stringify(withSourceKeys(input, [SOURCES[0]]))).toBe(JSON.stringify(once));
  });

  it('returns the same document when nothing is to be written', () => {
    const empty = {};
    expect(withSourceKeys(empty, [SOURCES[0]])).toBe(empty);
  });
});

describe('withSourceKeys and datasets from a query (#1325)', () => {
  const SQL = 'SELECT o.id FROM public.orders o';
  const query = (keys: string[]) => {
    const d: any = { name: 'q', source: SQL, fields: [] };
    if (keys.length) setDatasetQuery(d, SQL, keys);
    return d;
  };
  const after = (d: any, sources: any[] = [SOURCES[0]]) => (withSourceKeys({ semantic_model: [{ name: 'm', datasets: [d] }] }, sources) as any).semantic_model[0].datasets[0];
  /** Where a dataset is read once a second source is there. */
  const placed = (d: any) => sourceOfDataset(d, SOURCES)?.key ?? null;

  it('one that names no source belongs to none with a second source, and to the first once it is keyed', () => {
    expect(placed(query([]))).toBeNull();
    const keyed = after(query([]));
    expect(statedSourceKeys(keyed)).toEqual([SOURCES[0].key]);
    expect(statedSourceKey(keyed)).toBeNull();
    expect(keyed.source).toBe(SQL);
    expect(placed(keyed)).toBe(SOURCES[0].key);
  });

  it('a key that names no source of a model with one source does not move the dataset to the new source', () => {
    expect(placed(after(query([SOURCES[1].key])))).toBe(SOURCES[0].key);
    expect(placed(after(dataset('orders', 'erp.public.orders', SOURCES[1].key, [])))).toBe(SOURCES[0].key);
  });

  it('leaves a query over several sources, and any stated key of a model with several, as they are', () => {
    const both = { semantic_model: [{ name: 'm', datasets: [query(SOURCES.map((s) => s.key))] }] };
    expect(withSourceKeys(both, [SOURCES[0]])).toBe(both);
    expect(withSourceKeys(both, SOURCES)).toBe(both);
    const stale = { semantic_model: [{ name: 'm', datasets: [query(['gone'])] }] };
    expect(withSourceKeys(stale, SOURCES)).toBe(stale);
  });
});

describe('keyRejectedDatasets', () => {
  it('gives every fragment that names no source of the model the one source of the model, whatever its source string says', async () => {
    const rows = [
      { id: 'a', proposal: { fragment: dataset('orders', 'erp.public.orders', null, []) } },
      { id: 'b', proposal: { fragment: dataset('x', 'ops.public.x', 'ops', []) } },
      { id: 'c', proposal: null },
      { id: 'd', proposal: { fragment: dataset('y', 'elsewhere.public.y', null, []) } },
    ];
    const update = jest.fn(async (_args: any) => ({}));
    const db = { semanticModelElement: { findMany: jest.fn(async () => rows), update } };

    await keyRejectedDatasets(db as any, 'm1', [SOURCES[0]]);

    // 'b' states a key no source of the model has: in a model with one source it is read there (#1325)
    expect(update.mock.calls.map(([args]) => args.where.id)).toEqual(['a', 'b', 'd']);
    expect(JSON.stringify(update.mock.calls[0][0].data.proposal)).toContain('ventas');
  });
});

describe('connectionOfDataset and promptConnection', () => {
  it('names the connection and database of a dataset', () => {
    expect(connectionOfDataset(dataset('ops_orders', 'ops.public.orders', 'ops', []), runSources)).toEqual({
      sourceKey: 'ops',
      connectionId: 'conn-ops',
      database: 'ops',
    });
  });

  it('takes the database from the source string when the source covers the whole connection', () => {
    const whole: RunSource[] = [{ key: 'lake', connectionId: 'c', databaseName: null, dbType: 's3' }];
    expect(connectionOfDataset(dataset('o', 'bucket.public.o', null, []), whole)).toEqual({
      sourceKey: 'lake',
      connectionId: 'c',
      database: 'bucket',
    });
  });

  it('is null when a dataset does not tell which of two sources it is in', () => {
    expect(connectionOfDataset(dataset('o', 'other.public.o', null, []), runSources)).toBeNull();
  });

  it('names a source in a prompt only with several', () => {
    expect(promptConnection('ventas', [runSources[0]])).toBeUndefined();
    expect(promptConnection('ventas', runSources)).toBe('ventas (PostgreSQL)');
  });
});

describe('TableKeys with one named source', () => {
  const keys = new TableKeys([dataset('orders', 'erp.public.orders', 'ventas', [])], [SOURCES[0]]);

  it('does not take an item of another source for the table', () => {
    const own = keys.of({ schema: 'public', table: 'orders' });
    expect(keys.of({ schema: 'public', table: 'orders', sourceKey: 'ventas' })).toBe(own);
    expect(keys.of({ schema: 'public', table: 'orders', sourceKey: 'VENTAS' })).toBe(own);
    expect(keys.of({ schema: 'public', table: 'orders', sourceKey: 'ops' })).toBe('');
  });
});

describe('SourceReads', () => {
  const gate = () => {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    return { open, release };
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it('limits per connection, shared by its databases, and runs connections in parallel', async () => {
    const reads = new SourceReads(2);
    const { open, release } = gate();
    const started: string[] = [];
    const read = (key: string, connectionId: string) =>
      reads.run({ key, connectionId }, async () => {
        started.push(key);
        await open;
      });

    const all = [read('erp', 'c1'), read('hr', 'c1'), read('erp', 'c1'), read('ops', 'c2'), read('ops', 'c2'), read('ops', 'c2')];
    await tick();

    expect(started.sort()).toEqual(['erp', 'hr', 'ops', 'ops']);
    release();
    await Promise.all(all);
    expect(started).toHaveLength(6);
  });

  it('reports per source the time from its first read to the end of its last, a failed one included', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    jest.setSystemTime(1000);
    try {
      const reads = new SourceReads(5);
      await reads.run({ key: 'a', connectionId: 'c1' }, async () => jest.setSystemTime(1100));
      await expect(
        reads.run({ key: 'b', connectionId: 'c2' }, async () => {
          jest.setSystemTime(1150);
          throw new Error('down');
        }),
      ).rejects.toThrow('down');
      await reads.run({ key: 'a', connectionId: 'c1' }, async () => jest.setSystemTime(1400));

      expect(reads.durations()).toEqual({ a: 400, b: 50 });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the cross-source step', () => {
  it('runs only with several sources', () => {
    expect(routeAfterProof({ sources: [runSources[0]] } as any)).toBe('suggest_domains');
    expect(routeAfterProof({ sources: runSources } as any)).toBe('cross_source_relationships');
  });

  it('changes nothing while it is switched off', async () => {
    const relationships = [{ name: 'kept' }];
    const state = { datasets: [], sources: runSources, relationships, relationshipOutcomes: [] };
    const node = createCrossSourceRelationshipsNode({} as any, {} as any, {} as any, 'run-1', jest.fn(), {
      enabled: false,
      sampleKeys: 5000,
      maxCandidates: 40,
    });
    await expect(node(state as any)).resolves.toEqual({});
    expect(state.relationships).toEqual([{ name: 'kept' }]);
  });
});

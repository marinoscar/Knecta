/**
 * #647: drift over several sources. A source that cannot be read is
 * `unavailable` and nothing of it is reported as gone; one source answers as
 * `computeSchemaDrift` does.
 */
import { dataset, field, SOURCES, twoSourceModel } from '../../sources/__tests__/two-sources.fixture';
import { catalogSchemas, readModelColumns, readSchemaTables } from '../../catalog/catalog-listing';
import { computeSchemaDrift } from '../schema-drift';
import { readModelDrift } from '../source-drift';

const column = (name: string, dataType = 'integer') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: name === 'id' });
const COLUMNS: Record<string, unknown[]> = {
  orders: [column('id'), column('customer_id'), column('amount', 'numeric')],
  customers: [column('id'), column('name', 'text')],
};

type Fault = (connectionId: string, database: string, table?: string) => string | null;

/** A warehouse where each `connection/database` holds `orders` and `customers`, unless `fault` says otherwise. */
function warehouse(fault: Fault = () => null, tables: Record<string, string[]> = {}) {
  const check = (connectionId: string, database: string, table?: string) => {
    const error = fault(connectionId, database, table);
    if (error) throw new Error(error);
  };
  return {
    listTables: jest.fn(async (connectionId: string, database: string, schema: string) => {
      check(connectionId, database);
      const names = tables[`${connectionId}/${database}`] ?? ['orders', 'customers'];
      return { data: names.map((name) => ({ name, schema, database, type: 'TABLE' as const })) };
    }),
    listColumns: jest.fn(async (connectionId: string, database: string, _schema: string, table: string) => {
      check(connectionId, database, table);
      return { data: (COLUMNS[table] ?? []) as never[] };
    }),
  };
}

const doc = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets }] });
const drift = (w: ReturnType<typeof warehouse>, document: unknown = twoSourceModel(), sources = SOURCES, runSchemas: any[] = [], failed: any[] = []) =>
  readModelDrift(w, document, sources, runSchemas, failed);

describe('readModelDrift (#647)', () => {
  it('reads each source on its own connection and reports both as checked', async () => {
    const w = warehouse();
    const out = await drift(w);
    expect(out).toMatchObject({ status: 'checked', inconclusiveTables: [], removedTables: [], newTables: [] });
    expect(out.sources).toEqual([{ key: 'ventas', status: 'checked' }, { key: 'ops', status: 'checked' }]);
    expect(new Set(w.listTables.mock.calls.map((c) => `${c[0]}/${c[1]}`))).toEqual(new Set(['conn-ventas/erp', 'conn-ops/ops']));
  });

  it('all sources down: inconclusive, both unavailable, nothing reported as gone or new', async () => {
    const out = await drift(warehouse(() => 'connect ECONNREFUSED'));
    expect(out.status).toBe('inconclusive');
    expect(out.sources).toEqual([
      { key: 'ventas', status: 'unavailable', reasonCode: 'discovery_failed' },
      { key: 'ops', status: 'unavailable', reasonCode: 'discovery_failed' },
    ]);
    expect(out.counts).toEqual({ newTables: 0, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 });
    expect(out.schemas.map((s) => [s.sourceKey, s.status])).toEqual([['ventas', 'inconclusive'], ['ops', 'inconclusive']]);
  });

  it('one source down: it is unavailable, the other is compared', async () => {
    const out = await drift(
      warehouse((c) => (c === 'conn-ops' ? 'permission denied' : null), { 'conn-ventas/erp': ['orders', 'customers', 'fresh'] }),
    );
    expect(out.status).toBe('partial');
    expect(out.sources).toEqual([
      { key: 'ventas', status: 'checked' },
      { key: 'ops', status: 'unavailable', reasonCode: 'permission_denied' },
    ]);
    expect(out.newTables).toEqual([{ sourceKey: 'ventas', table: 'public.fresh', type: 'TABLE', previouslyFailed: false }]);
    expect(out.removedTables).toEqual([]);
  });

  it('one table of one source unreadable: that source is partial', async () => {
    const out = await drift(warehouse((c, _d, table) => (c === 'conn-ops' && table === 'orders' ? 'timeout' : null)));
    expect(out.status).toBe('partial');
    expect(out.sources).toEqual([{ key: 'ventas', status: 'checked' }, { key: 'ops', status: 'partial', reasonCode: 'discovery_failed' }]);
    expect(out.inconclusiveTables).toEqual([{ sourceKey: 'ops', dataset: 'ops_orders', table: 'public.orders', reasonCode: 'discovery_failed' }]);
  });

  it.each([
    ['names a database that no source covers', dataset('lost', 'crm.public.orders', null, [field('id')])],
    ['names a source the model does not have', dataset('lost', 'erp.public.orders', 'gone', [field('id')])],
  ])('a dataset that %s is source_unknown, never "no drift"', async (_what, lost) => {
    const model = twoSourceModel();
    model.semantic_model[0].datasets.push(lost);
    const out = await drift(warehouse(), model);
    expect(out.status).toBe('partial');
    expect(out.inconclusiveTables).toEqual([{ dataset: 'lost', table: 'public.orders', reasonCode: 'source_unknown' }]);
  });

  it('only unknown datasets: inconclusive, and nothing is read', async () => {
    const w = warehouse();
    const out = await drift(w, doc(dataset('lost', 'crm.public.orders', null, [field('id')])));
    expect(out.status).toBe('inconclusive');
    expect(out.inconclusiveTables).toHaveLength(1);
    expect(w.listTables).not.toHaveBeenCalled();
    expect(w.listColumns).not.toHaveBeenCalled();
  });

  describe('a source of a whole connection (no database) used in two databases', () => {
    const sources = [{ key: 'lake', connectionId: 'conn-lake', databaseName: null }];
    const model = doc(
      dataset('a_orders', 'a.public.orders', null, [field('id'), field('customer_id'), field('amount', 'numeric')]),
      dataset('b_orders', 'b.public.orders', null, [field('id'), field('customer_id'), field('amount', 'numeric')]),
    );

    it('reads each database and says which one an entry is in', async () => {
      const w = warehouse(() => null, { 'conn-lake/a': ['orders', 'only_a'], 'conn-lake/b': ['only_b'] });
      const out = await drift(w, model, sources);
      expect(out.newTables.map((t) => [t.database, t.table])).toEqual([['a', 'public.only_a'], ['b', 'public.only_b']]);
      expect(out.removedTables).toEqual([{ database: 'b', dataset: 'b_orders', table: 'public.orders' }]);
      expect(out).not.toHaveProperty('sources');
    });

    it('one database down hides nothing about the other and marks no table of it gone', async () => {
      const out = await drift(warehouse((_c, d) => (d === 'b' ? 'down' : null)), model, sources);
      expect(out.status).toBe('partial');
      expect(out.removedTables).toEqual([]);
      expect(out.schemas).toEqual([
        { database: 'a', schema: 'public', status: 'checked' },
        { database: 'b', schema: 'public', status: 'inconclusive', reasonCode: 'discovery_failed' },
      ]);
    });

    it('beside another source: each entry names source and database', async () => {
      const both = [...sources, { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops' }];
      const withOps = doc(...model.semantic_model[0].datasets, dataset('ops_orders', 'ops.public.orders', 'ops', [field('id'), field('customer_id'), field('amount', 'numeric')]));
      for (const d of withOps.semantic_model[0].datasets.slice(0, 2) as any[]) {
        d.custom_extensions = [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: 'lake' } }) }];
      }
      const out = await drift(warehouse(() => null, { 'conn-lake/b': [] }), withOps, both);
      expect(out.removedTables).toEqual([{ sourceKey: 'lake', database: 'b', dataset: 'b_orders', table: 'public.orders' }]);
      expect(out.sources).toEqual([{ key: 'lake', status: 'checked' }, { key: 'ops', status: 'checked' }]);
    });
  });

  it('a schema that a run read in one source is listed there only', async () => {
    const w = warehouse();
    await drift(w, twoSourceModel(), SOURCES, [{ connectionId: 'conn-ops', database: 'ops', schema: 'staging' }]);
    expect(w.listTables.mock.calls.filter((c) => c[2] === 'staging').map((c) => c[0])).toEqual(['conn-ops']);
  });

  describe('a source with nothing to read', () => {
    const onlyVentas = () => doc(...twoSourceModel().semantic_model[0].datasets.slice(0, 2));

    it('is left out of the sources, never checked', async () => {
      const w = warehouse();
      const out = await drift(w, onlyVentas());
      expect(out.status).toBe('checked');
      expect(out.sources).toEqual([{ key: 'ventas', status: 'checked' }]);
      expect(w.listTables.mock.calls.map((c) => c[0])).toEqual(['conn-ventas']);
    });

    it('does not soften the result of the source that could not be read', async () => {
      const out = await drift(warehouse(() => 'down'), onlyVentas());
      expect(out.status).toBe('inconclusive');
      expect(out.sources).toEqual([{ key: 'ventas', status: 'unavailable', reasonCode: 'discovery_failed' }]);
    });

    it('is left out when its only dataset names no table', async () => {
      const model = onlyVentas();
      model.semantic_model[0].datasets.push(dataset('loose', 'orders', 'ops', [field('id')]));
      expect((await drift(warehouse(), model)).sources).toEqual([{ key: 'ventas', status: 'checked' }]);
    });

    it('is listed once a run selected a schema of it, because that is read', async () => {
      const staging = [{ connectionId: 'conn-ops', database: 'ops', schema: 'staging' }];
      const out = await drift(warehouse(), onlyVentas(), SOURCES, staging);
      expect(out.sources).toEqual([{ key: 'ventas', status: 'checked' }, { key: 'ops', status: 'checked' }]);
      expect(out.newTables.map((t) => [t.sourceKey, t.table])).toEqual([['ops', 'staging.orders'], ['ops', 'staging.customers']]);
    });

    it('no source was to be read: an empty list, still a list', async () => {
      expect((await drift(warehouse(), doc(dataset('lost', 'crm.public.orders', null, [field('id')])))).sources).toEqual([]);
    });
  });

  it('a table that failed in one source only is previouslyFailed there only', async () => {
    const tables = { 'conn-ventas/erp': ['orders', 'customers', 'items'], 'conn-ops/ops': ['orders', 'customers', 'items'] };
    const out = await drift(warehouse(() => null, tables), twoSourceModel(), SOURCES, [], [{ sourceKey: 'ops', table: 'public.items' }]);
    expect(out.newTables.map((t) => [t.sourceKey, t.previouslyFailed])).toEqual([['ventas', false], ['ops', true]]);
  });

  it('one source: the answer of computeSchemaDrift, with no source or database on any entry', async () => {
    const [source] = SOURCES;
    const model = doc(
      dataset('orders', 'erp.public.orders', null, [field('id'), field('amount', 'text'), field('legacy')]),
      dataset('gone', 'erp.public.gone', null, [field('id')]),
    );
    const w = warehouse(() => null, { 'conn-ventas/erp': ['orders', 'fresh'] });
    const target = { connectionId: source.connectionId, databaseName: source.databaseName! };
    const schemas = await readSchemaTables(w, target, catalogSchemas(model, ['public']));
    const columns = await readModelColumns(w, target, model, schemas);
    const expected = computeSchemaDrift(model, { schemas, columns }, ['public.fresh']);
    const before = [w.listTables.mock.calls.slice(), w.listColumns.mock.calls.slice()];
    w.listTables.mockClear();
    w.listColumns.mockClear();
    const out = await drift(w, model, [source], [{ connectionId: 'conn-ventas', database: 'erp', schema: 'public' }], [{ table: 'public.fresh' }]);
    expect(out).toEqual(expected);
    expect([w.listTables.mock.calls, w.listColumns.mock.calls]).toEqual(before);
  });
});

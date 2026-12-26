/**
 * #904: `readModelColumnTypes` reads the columns of many tables in one call and
 * must answer as `readModelColumns` does for names and types. A table the batch
 * did not answer for is read on its own, never taken for a table without columns.
 */
import {
  CatalogDiscovery,
  COLUMN_BATCH_TABLES,
  readModelColumns,
  readModelColumnTypes,
  readSchemaTables,
  catalogSchemas,
} from '../catalog-listing';
import type { ColumnInfo, TableColumn } from '../../../connections/drivers/driver.interface';

const TARGET = { connectionId: 'c1', databaseName: 'shop' };

/** `schema` to `table` to its columns as `[name, type]`. */
type Warehouse = Record<string, Record<string, [string, string][]>>;

interface Faults {
  batch?: (schema: string, tables: readonly string[]) => string | null;
  table?: (schema: string, table: string) => string | null;
  /** Tables the batch says nothing of. */
  leftOut?: string[];
}

const info = ([name, dataType]: [string, string]): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
});

/** Exact names, as a catalog compares them. */
function warehouse(data: Warehouse, faults: Faults = {}) {
  const listColumnsOfTables = jest.fn(async (_c: string, _d: string, schema: string, tables: readonly string[]) => {
    const error = faults.batch?.(schema, tables);
    if (error) throw new Error(error);
    const rows: TableColumn[] = [];
    for (const table of tables) {
      if (faults.leftOut?.includes(table)) continue;
      for (const [name, dataType] of data[schema]?.[table] ?? []) rows.push({ table, name, dataType });
    }
    return { data: rows };
  });
  return {
    listTables: jest.fn(async (_c: string, _d: string, schema: string) => ({
      data: Object.keys(data[schema] ?? {}).map((name) => ({ name, schema, database: 'shop', type: 'TABLE' as const })),
    })),
    listColumns: jest.fn(async (_c: string, _d: string, schema: string, table: string) => {
      const error = faults.table?.(schema, table);
      if (error) throw new Error(error);
      return { data: (data[schema]?.[table] ?? []).map(info) };
    }),
    listColumnsOfTables,
  };
}

const model = (...addresses: [schema: string, table: string][]) => ({
  version: '0.1.1',
  semantic_model: [
    { name: 'shop', datasets: addresses.map(([schema, table], i) => ({ name: `d${i}`, source: `shop.${schema}.${table}`, fields: [] })) },
  ],
});

const columnTypes = async (discovery: CatalogDiscovery, doc: unknown) =>
  readModelColumnTypes(discovery, TARGET, doc, await readSchemaTables(discovery, TARGET, catalogSchemas(doc)));

const namesAndTypes = (reads: Map<string, any>) =>
  Object.fromEntries(
    [...reads].map(([key, r]) => [
      key,
      r.status === 'checked' ? r.items.map((c: ColumnInfo) => [c.name, c.dataType]) : r.reasonCode,
    ]),
  );

const SHOP: Warehouse = {
  public: {
    orders: [['id', 'integer'], ['total', 'numeric'], ['note', 'text']],
    customers: [['id', 'integer'], ['name', 'text']],
    empty: [],
  },
};
const SHOP_MODEL = model(['public', 'orders'], ['public', 'customers'], ['public', 'empty']);

describe('readModelColumnTypes (#904)', () => {
  it('reads a schema in one call, in the order of the columns', async () => {
    const w = warehouse(SHOP);
    const out = await columnTypes(w, model(['public', 'orders'], ['public', 'customers']));
    expect(w.listColumnsOfTables.mock.calls).toEqual([['c1', 'shop', 'public', ['orders', 'customers']]]);
    expect(w.listColumns).not.toHaveBeenCalled();
    expect(namesAndTypes(out)).toEqual({
      'public.orders': [['id', 'integer'], ['total', 'numeric'], ['note', 'text']],
      'public.customers': [['id', 'integer'], ['name', 'text']],
    });
  });

  it('reads a table the batch left out on its own, and only that one', async () => {
    const w = warehouse(SHOP, { leftOut: ['customers'] });
    const out = await columnTypes(w, SHOP_MODEL);
    // `empty` has no column either, so it is asked about too
    expect(w.listColumns.mock.calls.map((c) => c[3]).sort()).toEqual(['customers', 'empty']);
    expect(namesAndTypes(out)).toEqual({
      'public.orders': [['id', 'integer'], ['total', 'numeric'], ['note', 'text']],
      'public.customers': [['id', 'integer'], ['name', 'text']],
      'public.empty': [],
    });
  });

  it('gives a left out table its own reason when its read fails', async () => {
    const w = warehouse(SHOP, { leftOut: ['customers'], table: (_s, t) => (t === 'customers' ? 'permission denied' : null) });
    const out = await columnTypes(w, model(['public', 'orders'], ['public', 'customers']));
    expect(out.get('public.customers')).toEqual({ status: 'inconclusive', reasonCode: 'permission_denied' });
    expect(out.get('public.orders')?.status).toBe('checked');
  });

  it('after a failed batch reads each table, so that one bad table does not hide the others', async () => {
    const w = warehouse(SHOP, {
      batch: () => 'permission denied for table customers',
      table: (_s, t) => (t === 'customers' ? 'permission denied' : null),
    });
    const out = await columnTypes(w, model(['public', 'orders'], ['public', 'customers']));
    expect(w.listColumns.mock.calls.map((c) => c[3]).sort()).toEqual(['customers', 'orders']);
    expect(out.get('public.customers')).toEqual({ status: 'inconclusive', reasonCode: 'permission_denied' });
    expect(namesAndTypes(out)['public.orders']).toEqual([['id', 'integer'], ['total', 'numeric'], ['note', 'text']]);
  });

  it.each([
    [COLUMN_BATCH_TABLES, [COLUMN_BATCH_TABLES]],
    [COLUMN_BATCH_TABLES + 1, [COLUMN_BATCH_TABLES, 1]],
  ])('reads %i tables in batches of %j', async (count, sizes) => {
    const names = Array.from({ length: count }, (_, i) => `t${i}`);
    const w = warehouse({ public: Object.fromEntries(names.map((n) => [n, [['id', 'integer']] as [string, string][]])) });
    const out = await columnTypes(w, model(...names.map((n): [string, string] => ['public', n])));
    expect(w.listColumnsOfTables.mock.calls.map((c) => c[3].length)).toEqual(sizes);
    expect(w.listColumnsOfTables.mock.calls.flatMap((c) => c[3])).toEqual(names);
    expect(w.listColumns).not.toHaveBeenCalled();
    expect(out.size).toBe(count);
    expect([...out.values()].every((r) => r.status === 'checked' && r.items.length === 1)).toBe(true);
  });

  it('a failed batch reads only its own tables again', async () => {
    const names = Array.from({ length: COLUMN_BATCH_TABLES + 1 }, (_, i) => `t${i}`);
    const w = warehouse(
      { public: Object.fromEntries(names.map((n) => [n, [['id', 'integer']] as [string, string][]])) },
      { batch: (_s, tables) => (tables.length === 1 ? 'connection reset' : null) },
    );
    const out = await columnTypes(w, model(...names.map((n): [string, string] => ['public', n])));
    expect(w.listColumns.mock.calls.map((c) => c[3])).toEqual([`t${COLUMN_BATCH_TABLES}`]);
    expect(out.size).toBe(names.length);
  });

  it('reads two schemas separately, the same table name in each', async () => {
    const w = warehouse({ Sales: { orders: [['id', 'integer']] }, ops: { orders: [['ref', 'text']] } });
    const out = await columnTypes(w, model(['Sales', 'orders'], ['ops', 'orders']));
    expect(w.listColumnsOfTables.mock.calls.map((c) => [c[2], c[3]]).sort()).toEqual([
      ['Sales', ['orders']],
      ['ops', ['orders']],
    ]);
    expect(namesAndTypes(out)).toEqual({ 'sales.orders': [['id', 'integer']], 'ops.orders': [['ref', 'text']] });
  });

  describe('tables `Twin` and `twin`', () => {
    const TWINS: Warehouse = { public: { Twin: [['upper', 'text']], twin: [['lower', 'integer']] } };

    it.each([['Twin', 'upper'], ['twin', 'lower']])('gives a dataset on %s its own columns', async (table, column) => {
      const w = warehouse(TWINS);
      const out = await columnTypes(w, model(['public', table]));
      expect(out.get('public.twin')).toMatchObject({ status: 'checked', items: [{ name: column }] });
    });

    it('ignores rows of a table that was not asked for', async () => {
      const w = warehouse(TWINS);
      w.listColumnsOfTables.mockResolvedValue({
        data: [{ table: 'twin', name: 'lower', dataType: 'integer' }, { table: 'Twin', name: 'upper', dataType: 'text' }],
      });
      const out = await columnTypes(w, model(['public', 'Twin']));
      expect(namesAndTypes(out)).toEqual({ 'public.twin': [['upper', 'text']] });
    });

    it.each([
      [['Twin', 'twin']],
      [['twin', 'Twin']],
    ])('answers as `readModelColumns` does for datasets on %j', async (tables) => {
      const w = warehouse(TWINS);
      const doc = model(...tables.map((t): [string, string] => ['public', t]));
      const schemas = await readSchemaTables(w, TARGET, catalogSchemas(doc));
      expect(namesAndTypes(await readModelColumnTypes(w, TARGET, doc, schemas))).toEqual(
        namesAndTypes(await readModelColumns(w, TARGET, doc, schemas)),
      );
    });
  });

  it('reads table by table on an engine without the method', async () => {
    const { listColumnsOfTables: _none, ...w } = warehouse(SHOP);
    const out = await columnTypes(w, SHOP_MODEL);
    expect(w.listColumns.mock.calls.map((c) => c[3]).sort()).toEqual(['customers', 'empty', 'orders']);
    expect(out.size).toBe(3);
  });

  it('reads table by table when the call answers no rows, as the service does for such an engine', async () => {
    const w = warehouse(SHOP);
    w.listColumnsOfTables.mockResolvedValue({ data: [] });
    const out = await columnTypes(w, SHOP_MODEL);
    expect(w.listColumns).toHaveBeenCalledTimes(3);
    expect(out.size).toBe(3);
  });

  it.each([
    ['all answered', {}],
    ['some left out', { leftOut: ['customers'] }],
    ['the batch failing', { batch: () => 'down' }],
    ['a table unreadable', { batch: () => 'down', table: (_s: string, t: string) => (t === 'orders' ? 'down' : null) }],
  ] as [string, Faults][])('answers names and types as `readModelColumns`, with %s', async (_title, faults) => {
    const data: Warehouse = { ...SHOP, Sales: { Orders: [['ID', 'bigint']] } };
    // `gone` is not in its schema listing, so neither reader asks about it
    const doc = model(['public', 'orders'], ['public', 'customers'], ['public', 'empty'], ['Sales', 'Orders'], ['public', 'gone']);
    const w = warehouse(data, faults);
    const schemas = await readSchemaTables(w, TARGET, catalogSchemas(doc));
    const bulk = await readModelColumnTypes(w, TARGET, doc, schemas);
    const single = await readModelColumns(w, TARGET, doc, schemas);
    expect(namesAndTypes(bulk)).toEqual(namesAndTypes(single));
    expect(bulk.has('public.gone')).toBe(false);
    expect(w.listColumnsOfTables.mock.calls.flatMap((c) => c[3])).not.toContain('gone');
  });

  it('a cancelled read rejects and reads nothing more', async () => {
    const w = warehouse(SHOP);
    const controller = new AbortController();
    const schemas = await readSchemaTables(w, TARGET, catalogSchemas(SHOP_MODEL));
    controller.abort(new Error('stopped'));
    await expect(readModelColumnTypes(w, TARGET, SHOP_MODEL, schemas, { signal: controller.signal })).rejects.toThrow('stopped');
    expect(w.listColumnsOfTables).not.toHaveBeenCalled();
    expect(w.listColumns).not.toHaveBeenCalled();
  });
});

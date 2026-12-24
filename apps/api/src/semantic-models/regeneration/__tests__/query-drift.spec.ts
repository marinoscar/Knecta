/**
 * #673: drift of a dataset whose source is a query. Its result columns come
 * from a zero-row run in a read-only session; a query that cannot be read is
 * "not checked" with a reason, never "no drift", and a refused query reaches
 * no warehouse.
 */
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { dataset, field, SOURCES } from '../../sources/__tests__/two-sources.fixture';
import { setDatasetQuery } from '../../sources/dataset-source';
import { QUERY_NOT_READ, readModelDrift } from '../source-drift';

const QUERY_MARKER = 'query_marker_673d';
const SQL = `SELECT o.id, o.amount, c.name FROM public.orders o JOIN public.customers c ON c.id = o.customer_id WHERE c.name <> '${QUERY_MARKER}'`;
const ONE = [{ ...SOURCES[0], dbType: 'postgresql' }];
const TWO = SOURCES.map((s) => ({ ...s, dbType: 'postgresql' }));

function queryDataset(sql = SQL, keys = ['ventas'], fields = [field('id'), field('amount', 'numeric'), field('name', 'text')]) {
  const d: any = dataset('order_names', 'placeholder', null, fields, { primary_key: ['id'] });
  setDatasetQuery(d, sql, keys);
  return d;
}
const doc = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets }] });

const column = (name: string, dataType = 'integer') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: name === 'id' });

function warehouse(options: { tables?: string[]; columns?: { name: string; dataType: string }[]; fault?: Error; openFault?: Error; listFault?: Error } = {}) {
  const statements: string[] = [];
  const close = jest.fn(async () => undefined);
  const openReadOnlySession = jest.fn(async () => {
    if (options.openFault) throw options.openFault;
    return {
      readOnlySession: true,
      describe: async (sql: string) => {
        statements.push(sql);
        if (options.fault) throw options.fault;
        return options.columns ?? [{ name: 'id', dataType: 'integer' }, { name: 'amount', dataType: 'numeric' }, { name: 'name', dataType: 'text' }];
      },
      query: async () => {
        throw new Error('no row is read for drift');
      },
      close,
    };
  });
  const listTables = jest.fn(async (_c: string, database: string, schema: string) => {
    if (options.listFault) throw options.listFault;
    return { data: (options.tables ?? ['orders', 'customers']).map((name) => ({ name, schema, database, type: 'TABLE' as const })) };
  });
  const listColumns = jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
    data: (table === 'orders' ? [column('id'), column('customer_id'), column('amount', 'numeric')] : [column('id'), column('name', 'text')]) as never[],
  }));
  return { listTables, listColumns, openReadOnlySession, close, statements };
}

const drift = (w: ReturnType<typeof warehouse>, document: unknown, sources: any[] = ONE, onReadFailed = jest.fn()) =>
  readModelDrift(w, document, sources, [], [], {
    queryDatasets: { discovery: w, sources, statementTimeoutMs: 30_000, onReadFailed },
  } as any);

describe('drift of a query dataset (#673)', () => {
  it('nothing changed: checked, with a zero-row statement in a read-only session', async () => {
    const w = warehouse();
    const out = await drift(w, doc(queryDataset()));
    expect(out.status).toBe('checked');
    expect(out).toMatchObject({ removedTables: [], newColumns: [], removedColumns: [], changedTypes: [], inconclusiveTables: [], newTables: [] });
    expect(w.openReadOnlySession).toHaveBeenCalledWith('conn-ventas', 'erp', { statementTimeoutMs: 30_000 });
    expect(w.statements).toHaveLength(1);
    expect(w.statements[0]).toContain(SQL);
    expect(w.statements[0]).toMatch(/LIMIT 0$/);
    expect(() => validateReadOnly(w.statements[0], { dialect: 'postgresql' })).not.toThrow();
    expect(w.close).toHaveBeenCalledTimes(1);
  });

  it('a missing column, a changed type and a new column, each marked as from a query', async () => {
    const w = warehouse({ columns: [{ name: 'id', dataType: 'bigint' }, { name: 'name', dataType: 'text' }, { name: 'city', dataType: 'text' }] });
    const out = await drift(w, doc(queryDataset()));
    expect(out.status).toBe('checked');
    expect(out.removedColumns).toEqual([expect.objectContaining({ dataset: 'order_names', field: 'order_names.amount', column: 'amount', table: '', sourceKind: 'query' })]);
    expect(out.changedTypes).toEqual([expect.objectContaining({ dataset: 'order_names', field: 'order_names.id', modelType: 'integer', liveType: 'bigint', sourceKind: 'query' })]);
    expect(out.newColumns).toEqual([expect.objectContaining({ dataset: 'order_names', column: 'city', sourceKind: 'query' })]);
    expect(out.counts).toMatchObject({ removedColumns: 1, changedTypes: 1, newColumns: 1, newTables: 0 });
  });

  it('a table it reads is gone: removedTables, the dataset not checked, and no statement sent', async () => {
    const w = warehouse({ tables: ['orders'] });
    const out = await drift(w, doc(queryDataset()));
    expect(out.removedTables).toEqual([expect.objectContaining({ dataset: 'order_names', table: 'public.customers', sourceKind: 'query' })]);
    expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'order_names', reasonCode: 'query_table_missing', sourceKind: 'query' })]);
    expect(out.status).not.toBe('checked');
    expect(w.openReadOnlySession).not.toHaveBeenCalled();
  });

  it('a query never adds a new table, and a table only it reads is a new table for the model', async () => {
    const w = warehouse({ tables: ['orders', 'customers', 'fresh'] });
    const withTable = dataset('orders', 'erp.public.orders', null, [field('id'), field('customer_id'), field('amount', 'numeric')], { primary_key: ['id'] });
    const out = await drift(w, doc(withTable, queryDataset()));
    // `customers` is read only by the query: it is not in the model
    expect(out.newTables.map((t) => t.table).sort()).toEqual(['public.customers', 'public.fresh']);
    expect(out.newTables.every((t: any) => t.sourceKind === undefined)).toBe(true);
  });

  it.each([
    ['the statement fails', { fault: Object.assign(new Error('column o.amount does not exist'), { code: '42703' }) }, 'query_column_missing'],
    ['the statement times out', { fault: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }) }, 'timeout'],
    ['the connection is down', { openFault: new Error('connect ECONNREFUSED 127.0.0.1:5432') }, 'connection_unavailable'],
  ])('%s: not checked with a reason, never "no drift"', async (_name, options, reasonCode) => {
    const w = warehouse(options);
    const failed = jest.fn();
    const out = await drift(w, doc(queryDataset()), ONE, failed);
    expect(out.status).toBe('inconclusive');
    expect(out.inconclusiveTables).toEqual([{ dataset: 'order_names', table: '', reasonCode, sourceKind: 'query' }]);
    expect(out).toMatchObject({ removedColumns: [], changedTypes: [], newColumns: [] });
    // The log line gets a name and a code: never the query or the database's message
    expect(JSON.stringify(failed.mock.calls)).not.toContain(QUERY_MARKER);
    expect(JSON.stringify(out)).not.toContain(QUERY_MARKER);
  });

  it('a stored query that writes is not checked and nothing is sent', async () => {
    const w = warehouse();
    const out = await drift(w, doc(queryDataset(`DELETE FROM public.orders WHERE amount > 0`)));
    expect(out.inconclusiveTables).toEqual([{ dataset: 'order_names', table: '', reasonCode: 'query_not_read_only', sourceKind: 'query' }]);
    expect(w.openReadOnlySession).not.toHaveBeenCalled();
    expect(w.listTables).not.toHaveBeenCalled();
  });

  it('a query over several sources that is not written for them is not checked, and nothing is sent', async () => {
    const w = warehouse();
    const out = await drift(w, doc(queryDataset(SQL, ['ventas', 'ops'])), TWO);
    expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'order_names', reasonCode: 'query_table_not_in_model', sourceKind: 'query' })]);
    expect(w.openReadOnlySession).not.toHaveBeenCalled();
  });

  describe('a query over several sources (#676)', () => {
    const ACROSS = `SELECT o.id, o.amount, c.name FROM ventas.public.orders o JOIN ops.public.customers c ON c.id = o.customer_id WHERE c.name <> '${QUERY_MARKER}'`;
    /** Each table is read with zero rows on its own connection; the result columns come from DuckDB. */
    function across(options: { tables?: Record<string, string[]>; nameType?: string } = {}) {
      const sent: { connectionId: string; sql: string }[] = [];
      const tables = options.tables ?? { 'conn-ventas': ['orders'], 'conn-ops': ['customers'] };
      const openReadOnlySession = jest.fn(async (connectionId: string) => ({
        readOnlySession: true,
        query: async (sql: string) => {
          sent.push({ connectionId, sql });
          return { columns: [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]), rows: [], rowCount: 0, truncated: false };
        },
        close: async () => undefined,
      }));
      const listTables = jest.fn(async (connectionId: string, database: string, schema: string) => ({
        data: (tables[connectionId] ?? []).map((name) => ({ name, schema, database, type: 'TABLE' as const })),
      }));
      const listColumns = jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
        data: (table === 'orders' ? [column('id'), column('customer_id'), column('amount', 'numeric')] : [column('id'), column('name', options.nameType ?? 'text')]) as never[],
      }));
      return { openReadOnlySession, listTables, listColumns, sent } as any;
    }

    it('nothing changed: checked, each table read with zero rows on its own connection', async () => {
      const w = across();
      const out = await drift(w, doc(queryDataset(ACROSS, ['ventas', 'ops'])), TWO);
      expect(out.inconclusiveTables).toEqual([]);
      expect(out).toMatchObject({ removedColumns: [], changedTypes: [], newColumns: [] });
      expect(w.sent.map((s: any) => s.connectionId).sort()).toEqual(['conn-ops', 'conn-ventas']);
      for (const s of w.sent) {
        expect(s.sql).toMatch(/LIMIT 0$/);
        expect(() => validateReadOnly(s.sql, { dialect: 'postgresql' })).not.toThrow();
        expect(s.sql).not.toContain(QUERY_MARKER);
      }
    });

    it('a field whose column the query no longer returns is a removed column', async () => {
      const w = across();
      const fields = [field('id'), field('amount', 'numeric'), field('name', 'text'), field('region', 'text')];
      const out = await drift(w, doc(queryDataset(ACROSS, ['ventas', 'ops'], fields)), TWO);
      expect(out.removedColumns).toEqual([expect.objectContaining({ dataset: 'order_names', column: 'region', sourceKind: 'query' })]);
    });

    it('a table one source no longer has: not checked with a reason, and no row statement is sent', async () => {
      const w = across({ tables: { 'conn-ventas': ['orders'], 'conn-ops': [] } });
      const out = await drift(w, doc(queryDataset(ACROSS, ['ventas', 'ops'])), TWO);
      expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'order_names', reasonCode: 'query_table_missing', sourceKind: 'query' })]);
      expect(w.sent).toEqual([]);
    });

    it('a column that cannot be carried exactly: not checked, with the table, its source and the column by name', async () => {
      const w = across({ nameType: 'interval' });
      const out = await drift(w, doc(queryDataset(ACROSS, ['ventas', 'ops'])), TWO);
      expect(out.inconclusiveTables).toEqual([
        { dataset: 'order_names', table: 'public.customers', column: 'name', sourceKey: 'ops', sourceKeys: ['ventas', 'ops'], reasonCode: 'input_type_not_supported', sourceKind: 'query' },
      ]);
      // Names only: nothing of the query
      expect(JSON.stringify(out)).not.toContain(QUERY_MARKER);
    });
  });

  it('with several sources its entries name the source, and that source is not "checked" when its query was not read', async () => {
    const w = warehouse({ fault: Object.assign(new Error('syntax error'), { code: '42601' }) });
    const table = dataset('ops_orders', 'ops.public.orders', 'ops', [field('id'), field('customer_id'), field('amount', 'numeric')], { primary_key: ['id'] });
    const out = await drift(w, doc(table, queryDataset()), TWO);
    expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'order_names', sourceKey: 'ventas', reasonCode: 'query_fails', sourceKind: 'query' })]);
    expect(out.sources).toEqual([expect.objectContaining({ key: 'ventas', status: expect.not.stringMatching(/^checked$/) }), { key: 'ops', status: 'checked' }]);
    expect(out.status).toBe('partial');
  });

  it('without a session reader a query dataset is not checked, never skipped', async () => {
    const w = warehouse();
    const out = await readModelDrift(w, doc(queryDataset()), ONE, [], []);
    expect(out.inconclusiveTables).toEqual([{ dataset: 'order_names', table: '', reasonCode: QUERY_NOT_READ, sourceKind: 'query' }]);
    expect(out.status).toBe('inconclusive');
  });
});

/**
 * #676: a statement over datasets whose query reads several sources. It is
 * routed to no connection: `QueryDatasets.expand` builds it for DuckDB, and
 * the wrapped discovery service loads the tables of the queries and runs it
 * there. The connections are stubs; DuckDB is the real engine.
 */
import { CROSS_SOURCE_ENGINE_CONNECTION } from '../dataset-relation';
import { setDatasetQuery } from '../dataset-source';
import {
  QueryDatasets,
  QUERY_DATASET_FAILS,
  QUERY_DATASET_INPUT_TOO_LARGE,
  QUERY_DATASET_OTHER_CONNECTION,
  TABLE_NOT_A_DATASET,
  isDatasetStatementRefused,
  queryDatasetView,
} from '../dataset-statement';
import { sentDatasetsOf, withQueryDatasets } from '../dataset-statement-discovery';

const SHOP = { key: 'shop', connectionId: 'c-shop', databaseName: 'shop', dbType: 'postgresql' };
const CRM = { key: 'crm-eu', connectionId: 'c-crm', databaseName: 'CRM', dbType: 'snowflake' };
const SOURCES = [SHOP, CRM];
const MARKER = 'marker_676';

const ORDERS_QUERY = `SELECT o.id, o.amount, c.name FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id WHERE c.name <> '${MARKER}'`;
const VIP_QUERY = 'SELECT c.id AS customer_id, c.name, SUM(o.amount) AS spent FROM crm_eu.sales.customers c JOIN shop.public.orders o ON o.customer_id = c.id GROUP BY c.id, c.name';

const query = (name: string, sql: string, keys: string[]) => {
  const d: any = { name, source: 'placeholder', fields: [], primary_key: ['id'] };
  setDatasetQuery(d, sql, keys);
  return d;
};
const modelOf = (ordersQuery = ORDERS_QUERY) => ({
  semantic_model: [
    {
      name: 'm',
      datasets: [
        query('orders_with_customers', ordersQuery, ['shop', 'crm-eu']),
        query('customer_spend', VIP_QUERY, ['shop', 'crm-eu']),
        query('big_orders', 'SELECT id, amount FROM public.orders WHERE amount > 10', ['shop']),
        { name: 'returns', source: 'shop.public.returns', fields: [] },
      ],
    },
  ],
});

const CATALOG: Record<string, { name: string; dataType: string }[]> = {
  'c-shop:orders': [
    { name: 'id', dataType: 'integer' },
    { name: 'customer_id', dataType: 'integer' },
    { name: 'amount', dataType: 'numeric' },
    { name: 'note', dataType: 'text' },
  ],
  'c-crm:CUSTOMERS': [
    { name: 'ID', dataType: 'NUMBER' },
    { name: 'NAME', dataType: 'VARCHAR' },
  ],
};
const ROWS: Record<string, Record<string, unknown>[]> = {
  'c-shop:orders': [
    { id: 1, customer_id: 10, amount: '12.50', note: 'a' },
    { id: 2, customer_id: 11, amount: '7.00', note: 'b' },
    { id: 3, customer_id: 10, amount: '1.25', note: 'c' },
  ],
  'c-crm:CUSTOMERS': [
    { ID: 10, NAME: 'Ana' },
    { ID: 11, NAME: 'Luis' },
  ],
};

function discovery(rows = ROWS) {
  const sent: { connectionId: string; sql: string; maxRows: number }[] = [];
  const openReadOnlySession = jest.fn(async (connectionId: string) => ({
    readOnlySession: true,
    query: async (sql: string, maxRows: number) => {
      sent.push({ connectionId, sql, maxRows });
      const table = /FROM (?:"\w+"\.)+"(\w+)" AS t/.exec(sql)![1];
      const names = [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]);
      const all = /LIMIT 0$/.test(sql) ? [] : rows[`${connectionId}:${table}`];
      const kept = all.slice(0, maxRows);
      return { columns: names, rows: kept.map((r) => names.map((n) => r[n])), rowCount: kept.length, truncated: all.length > maxRows };
    },
    close: async () => undefined,
  }));
  const listColumns = jest.fn(async (connectionId: string, _db: string, _schema: string, table: string) => ({ data: CATALOG[`${connectionId}:${table}`] ?? [] }));
  const validateQuery = jest.fn(async () => ({ data: { ok: true }, timings: { elapsedMs: 1 } }));
  const executeQuery = jest.fn(async () => ({ data: { columns: [], rows: [], rowCount: 0, truncated: false }, timings: { elapsedMs: 1 } }));
  return { openReadOnlySession, listColumns, validateQuery, executeQuery, sent };
}

const ENGINE = { connectionId: CROSS_SOURCE_ENGINE_CONNECTION };

describe('QueryDatasets.expand for a statement that runs in DuckDB', () => {
  const datasets = new QueryDatasets(modelOf(), SOURCES);

  it('puts the query of the dataset in front, over the names of its loaded tables', () => {
    const out = datasets.expand('SELECT name, SUM(amount) AS total FROM orders_with_customers GROUP BY name', ENGINE);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.datasets).toEqual(['orders_with_customers']);
    expect(out.sql).toContain('WITH orders_with_customers AS (\n');
    expect(out.sql).toContain('FROM kq0_knecta_in_0 o JOIN kq0_knecta_in_1 c');
    // No name of a source is left: nothing a warehouse or a catalog would resolve
    expect(out.sql).not.toMatch(/shop\.public|crm_eu\.sales/);
    expect(out.engineParts).toEqual([{ dataset: 'orders_with_customers', prefix: 'kq0_' }]);
    expect(Object.keys(out)).not.toContain('engineParts');
  });

  it('gives the tables of two datasets names of their own', () => {
    const out = datasets.expand('SELECT o.name FROM orders_with_customers o JOIN customer_spend s ON s.name = o.name', ENGINE);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.sql).toContain('kq0_knecta_in_0');
    expect(out.sql).toContain('kq1_knecta_in_0');
    expect(out.engineParts!.map((p) => p.prefix)).toEqual(['kq0_', 'kq1_']);
  });

  it('refuses, in DuckDB, a table and a dataset of one connection', () => {
    expect(datasets.expand('SELECT * FROM public.returns', ENGINE)).toMatchObject({ ok: false, code: TABLE_NOT_A_DATASET });
    expect(datasets.expand('SELECT * FROM big_orders', ENGINE)).toMatchObject({ ok: false, code: QUERY_DATASET_OTHER_CONNECTION, repairable: false });
    expect(datasets.expand("SELECT * FROM read_csv('/etc/passwd')", ENGINE)).toMatchObject({ ok: false });
  });

  it('refuses the dataset in a statement that runs on a connection: no warehouse reads it', () => {
    const out = datasets.expand('SELECT * FROM orders_with_customers', { connectionId: 'c-shop', databaseName: 'shop' });
    expect(out).toMatchObject({ ok: false, code: QUERY_DATASET_OTHER_CONNECTION, repairable: false, datasets: ['orders_with_customers'] });
    expect(JSON.stringify(out)).not.toContain(MARKER);
  });

  it('a statement of one connection over a query dataset of that connection goes as before', () => {
    const out = datasets.expand('SELECT * FROM big_orders', { connectionId: 'c-shop', databaseName: 'shop' });
    expect(out).toMatchObject({ ok: true, datasets: ['big_orders'] });
    if (out.ok) expect(out.sql).toBe('WITH big_orders AS (\nSELECT id, amount FROM public.orders WHERE amount > 10\n)\nSELECT * FROM big_orders');
  });

  it('shows the tables the query reads, never the query', () => {
    const view = queryDatasetView(modelOf().semantic_model[0].datasets[0], SOURCES);
    expect(view).toEqual({ sourceKind: 'query', sourceTables: ['shop.public.orders', 'CRM.SALES.CUSTOMERS'] });
  });
});

describe('the wrapped discovery service, for a statement in DuckDB', () => {
  const wrapped = (d: ReturnType<typeof discovery>, model = modelOf(), options = {}) => withQueryDatasets(d as any, new QueryDatasets(model, SOURCES), options) as any;

  it('dry-runs with zero rows per table and no statement of the service itself', async () => {
    const d = discovery();
    const out = await wrapped(d).validateQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT name, SUM(amount) AS total FROM orders_with_customers GROUP BY name');
    expect(out.data).toEqual({ ok: true });
    expect(sentDatasetsOf(out)).toEqual(['orders_with_customers']);
    expect(d.sent).toHaveLength(2);
    expect(d.sent.every((s) => /LIMIT 0$/.test(s.sql))).toBe(true);
    expect(d.validateQuery).not.toHaveBeenCalled();
  });

  it('executes over the rows of every table, read by one statement per table', async () => {
    const d = discovery();
    const out = await wrapped(d).executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT name, SUM(amount) AS total FROM orders_with_customers GROUP BY name ORDER BY name', 50);
    expect(out.data.columns.map((c: string) => c.toLowerCase())).toEqual(['name', 'total']);
    expect(out.data.rows.map((r: unknown[]) => [r[0], Number(r[1])])).toEqual([
      ['Ana', 13.75],
      ['Luis', 7],
    ]);
    expect(out.data.truncated).toBe(false);
    expect(sentDatasetsOf(out)).toEqual(['orders_with_customers']);
    expect(d.sent.map((s) => s.connectionId)).toEqual(['c-shop', 'c-crm']);
    // The columns the query names, and not the note it does not read
    expect(d.sent[0].sql).not.toContain('note');
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('ends at the limits of one call: its time, or its signal (#847)', async () => {
    const d = discovery();
    const sql = 'SELECT id FROM orders_with_customers';
    await expect(wrapped(d).executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, sql, 5, undefined, { timeoutMs: 0 })).rejects.toThrow('the statement timed out');
    const reason = new Error('the run ended');
    await expect(wrapped(d).executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, sql, 5, undefined, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(d.sent).toHaveLength(0);
  });

  it('joins two datasets of several sources in one statement', async () => {
    const d = discovery();
    const out = await wrapped(d).executeQuery(
      CROSS_SOURCE_ENGINE_CONNECTION,
      'SELECT s.name, s.spent, COUNT(*) AS orders FROM orders_with_customers o JOIN customer_spend s ON s.name = o.name GROUP BY s.name, s.spent ORDER BY s.name',
      50,
    );
    expect(out.data.rows.map((r: unknown[]) => [r[0], Number(r[1]), Number(r[2])])).toEqual([
      ['Ana', 13.75, 2],
      ['Luis', 7, 1],
    ]);
    expect(sentDatasetsOf(out)).toEqual(['orders_with_customers', 'customer_spend']);
  });

  it('cuts the result at the row limit of the caller and says so', async () => {
    const d = discovery();
    const out = await wrapped(d).executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT id FROM orders_with_customers ORDER BY id', 2);
    expect(out.data.rowCount).toBe(2);
    expect(out.data.truncated).toBe(true);
  });

  it('a table over the cap stops it: the refusal names the source and the table, and no result is given', async () => {
    const d = discovery();
    const failure = await wrapped(d, modelOf(), { rowCap: 2 })
      .executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT COUNT(*) AS n FROM orders_with_customers', 50)
      .catch((e: unknown) => e);
    expect(isDatasetStatementRefused(failure)).toBe(true);
    expect(failure).toMatchObject({ code: QUERY_DATASET_INPUT_TOO_LARGE, datasets: ['orders_with_customers'] });
    expect(failure.message).toContain('connection shop, table public.orders');
    expect(failure.message).toContain('more than 2 rows');
    expect(failure.message).not.toContain(MARKER);
  });

  it('a statement that writes opens no connection', async () => {
    const d = discovery();
    const failure = await wrapped(d)
      .executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'WITH x AS (SELECT 1) DELETE FROM orders_with_customers', 50)
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
    expect(d.listColumns).not.toHaveBeenCalled();
  });

  it('a stored query that writes is refused before any connection', async () => {
    const d = discovery();
    const model = modelOf('SELECT o.id FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id; DELETE FROM shop.public.orders');
    const failure = await wrapped(d, model)
      .validateQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT * FROM orders_with_customers')
      .catch((e: unknown) => e);
    expect(isDatasetStatementRefused(failure)).toBe(true);
    expect(failure.code).toBe('QUERY_NOT_READ_ONLY');
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
    expect(d.listColumns).not.toHaveBeenCalled();
  });

  it('a mistake of the statement is a failed dry run with a kind, and never the message of DuckDB', async () => {
    const d = discovery();
    const out = await wrapped(d).validateQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT no_such_column FROM orders_with_customers');
    expect(out.data.ok).toBe(false);
    expect(out.data.error).toMatch(/^The database refused the statement: undefined column\./);
    expect(out.data.error).not.toContain(MARKER);
    expect(out.data.error).not.toContain('knecta_in');
  });

  it("a query of a dataset that fails in DuckDB is the dataset's failure, which no repair follows", async () => {
    const d = discovery();
    const model = modelOf('SELECT o.id, o.amount, c.name, o.gone FROM shop.public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id');
    const failure = await wrapped(d, model)
      .validateQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT * FROM orders_with_customers')
      .catch((e: unknown) => e);
    expect(isDatasetStatementRefused(failure)).toBe(true);
    expect(failure).toMatchObject({ code: QUERY_DATASET_FAILS, datasets: ['orders_with_customers'] });
  });

  it('a table that is gone is told with its source', async () => {
    const d = discovery();
    d.listColumns.mockImplementation(async (connectionId: string) => ({ data: connectionId === 'c-crm' ? [] : CATALOG['c-shop:orders'] }));
    const failure = await wrapped(d)
      .validateQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT * FROM orders_with_customers')
      .catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: QUERY_DATASET_FAILS, datasets: ['orders_with_customers'], problemCodes: ['query_table_missing'] });
    expect(failure.message).toContain('connection crm-eu, table SALES.CUSTOMERS');
  });

  it('a connection that is down is not a verdict on the statement', async () => {
    const d = discovery();
    d.openReadOnlySession.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }));
    const failure = await wrapped(d)
      .executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, 'SELECT * FROM orders_with_customers', 10)
      .catch((e: unknown) => e);
    expect(failure.name).toBe('WrappedStatementError');
    expect(failure.message).toMatch(/^The database did not judge the statement/);
    expect(failure.message).not.toContain('10.0.0.1');
  });
});

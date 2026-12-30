/**
 * #676: the test of a dataset query over several sources. Each table is read
 * on its own connection by a statement built in code, and the query runs in
 * DuckDB (the real engine here; the connections are stubs).
 */
import { Logger } from '@nestjs/common';
import { SourceChoiceService } from '../../sources/source-choice';
import { DatasetQueryTestService } from '../dataset-query-test.service';
import { asAdmin } from '../../../../test/helpers/people';

const MODEL = '7b0e9a34-3f5f-4f7e-9d4e-3a2f7d0c1a11';
const USER = 'user-1';
const QUERY_MARKER = 'query_marker_676t';
const ROW_MARKER = 'row_marker_676t';

const SHOP = { key: 'shop', connectionId: 'c-shop', connectionName: 'Shop', dbType: 'postgresql', databaseName: 'shop' };
const CRM = { key: 'crm-eu', connectionId: 'c-crm', connectionName: 'CRM', dbType: 'postgresql', databaseName: 'crm' };
const KEYS = ['shop', 'crm-eu'];
const SQL = `SELECT o.id, o.amount, c.name, c.email\nFROM shop.public.orders o\nJOIN crm_eu.sales.customers c ON c.id = o.customer_id\nWHERE c.name <> '${QUERY_MARKER}'`;

const col = (name: string, dataType: string) => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: name === 'id' });
const CATALOG: Record<string, ReturnType<typeof col>[]> = {
  'c-shop:orders': [col('id', 'integer'), col('customer_id', 'integer'), col('amount', 'numeric'), col('note', 'text')],
  'c-crm:customers': [col('id', 'integer'), col('name', 'text'), col('email', 'text')],
};
const ROWS: Record<string, Record<string, unknown>[]> = {
  'c-shop:orders': [
    { id: 1, customer_id: 10, amount: '12.50', note: 'a' },
    { id: 2, customer_id: 11, amount: '7.25', note: 'b' },
    { id: 3, customer_id: 10, amount: '1.00', note: 'c' },
  ],
  'c-crm:customers': [
    { id: 10, name: ROW_MARKER, email: 'ada@example.test' },
    { id: 11, name: 'Bo', email: 'bo@example.test' },
  ],
};

function harness(options: { rowCap?: number; tables?: Record<string, string[]>; orders?: number } = {}) {
  const rows: Record<string, Record<string, unknown>[]> = { ...ROWS, ...(options.orders ? { 'c-shop:orders': Array.from({ length: options.orders }, (_, i) => ({ id: i + 1, customer_id: 10, amount: '1.00', note: 'n' })) } : {}) };
  const auditRows: any[] = [];
  const sent: { connectionId: string; sql: string }[] = [];
  const prisma = {
    semanticModel: { findUnique: jest.fn(async () => ({ id: MODEL, model: { semantic_model: [{ name: 'shop', datasets: [] }] } })) },
    auditEvent: { create: jest.fn(async (args: { data: unknown }) => void auditRows.push(args.data)) },
  };
  const tablesOf = options.tables ?? { 'c-shop': ['orders'], 'c-crm': ['customers'] };
  const discovery = {
    listTableAccess: jest.fn(async (connectionId: string, _d: string, tables: { schema: string; table: string }[]) =>
      tables.filter((t) => (tablesOf[connectionId] ?? []).includes(t.table)).map((t) => ({ schema: t.schema, table: t.table, readable: true, unreadableColumns: [] })),
    ),
    listTables: jest.fn(async (connectionId: string) => ({ data: (tablesOf[connectionId] ?? []).map((name) => ({ name })) })),
    listColumns: jest.fn(async (connectionId: string, _db: string, _schema: string, table: string) => ({ data: CATALOG[`${connectionId}:${table}`] ?? [] })),
    canWriteTables: jest.fn(async (): Promise<boolean | null> => false),
    openReadOnlySession: jest.fn(async (connectionId: string) => ({
      readOnlySession: true,
      query: async (sql: string, maxRows: number) => {
        sent.push({ connectionId, sql });
        const table = /FROM (?:"\w+"\.)+"(\w+)" AS t/.exec(sql)![1];
        const names = [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]);
        const all = /LIMIT 0$/.test(sql) ? [] : rows[`${connectionId}:${table}`];
        const kept = all.slice(0, maxRows);
        return { columns: names, rows: kept.map((r) => names.map((n) => r[n])), rowCount: kept.length, truncated: all.length > maxRows };
      },
      close: async () => undefined,
    })),
  };
  const sources = { sourcesOf: jest.fn(async () => [SHOP, CRM]) };
  const settings = {
    getSettings: jest.fn(async () => ({
      semanticModel: { queryDatasets: {} },
      dataAgent: options.rowCap ? { research: { intermediateRowCap: options.rowCap } } : {},
    })),
  };
  const service = new DatasetQueryTestService(prisma as any, discovery as any, sources as any, settings as any, new SourceChoiceService(prisma as any, {} as never));
  return { service, discovery, auditRows, sent };
}

const outcomes = (response: { checks: { name: string; outcome: string }[] }) => Object.fromEntries(response.checks.map((c) => [c.name, c.outcome]));

describe('DatasetQueryTestService over several sources (#676)', () => {
  let logged: unknown[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads each table on its own connection, joins in DuckDB and names the inputs', async () => {
    const h = harness();
    const res: any = await h.service.test(MODEL, { sql: SQL, sourceKeys: KEYS }, asAdmin(USER));
    expect(res.status).toBe('passed');
    expect(outcomes(res)).toEqual({ read_only: 'passed', tables_exist: 'passed', runs: 'passed', column_names: 'passed' });
    expect(res.reads).toEqual([
      { sourceKey: 'shop', database: 'shop', schema: 'public', table: 'orders' },
      { sourceKey: 'crm-eu', database: 'crm', schema: 'sales', table: 'customers' },
    ]);
    expect(res.columns.map((c: any) => c.name)).toEqual(['id', 'amount', 'name', 'email']);
    expect(res.rowCount).toBe(3);
    expect(res.inputs).toEqual([
      { sourceKey: 'shop', table: 'public.orders', rows: 3, durationMs: expect.any(Number) },
      { sourceKey: 'crm-eu', table: 'sales.customers', rows: 2, durationMs: expect.any(Number) },
    ]);
    expect(res.joinMs).toEqual(expect.any(Number));
    expect(res.readOnlySession).toBe('in_place');

    // One statement per table, on its connection, of the columns the query uses; never the query itself
    expect(h.sent.map((s) => s.connectionId).sort()).toEqual(['c-crm', 'c-shop']);
    const orders = h.sent.find((s) => s.connectionId === 'c-shop')!.sql;
    expect(orders).toContain('"public"."orders"');
    expect(orders).not.toContain('"note"');
    expect(JSON.stringify(h.sent)).not.toContain(QUERY_MARKER);
    expect(JSON.stringify(h.sent)).not.toContain('customers" AS t JOIN');

    // A column whose name matches a deny pattern is hidden, as for one source
    const email = res.columns.findIndex((c: any) => c.name === 'email');
    expect(res.columns[email].hidden).toBe(true);
    expect(res.rows.every((r: unknown[]) => r[email] === '[hidden]')).toBe(true);
  });

  it('writes no query, row or value in a log line or the audit row', async () => {
    const h = harness();
    await h.service.test(MODEL, { sql: SQL, sourceKeys: KEYS }, asAdmin(USER));
    const text = JSON.stringify([logged, h.auditRows]);
    expect(text).not.toContain(QUERY_MARKER);
    expect(text).not.toContain(ROW_MARKER);
    expect(h.auditRows[0]).toMatchObject({ action: 'semantic_model.dataset_query_tested', meta: { engine: 'duckdb', inputs: 2, inputRows: 5, sourceKeys: KEYS } });
  });

  it('a table over the row cap: nothing runs, inconclusive with input_too_large and the table named', async () => {
    // The smallest cap the setting takes is 100
    const h = harness({ rowCap: 100, orders: 101 });
    const res: any = await h.service.test(MODEL, { sql: SQL, sourceKeys: KEYS }, asAdmin(USER));
    expect(res.status).toBe('inconclusive');
    expect(outcomes(res).runs).toBe('inconclusive');
    expect(res.checks.find((c: any) => c.name === 'runs').code).toBe('input_too_large');
    expect(res.problems).toEqual([expect.objectContaining({ code: 'input_too_large', table: 'shop.public.orders' })]);
    // Never a partial result
    expect(res.rows).toEqual([]);
    expect(res.columns).toEqual([]);
    expect(res.rowCount).toBeNull();
  });

  it.each([
    ['a write', 'DELETE FROM shop.public.orders'],
    ['ATTACH', "ATTACH 'x.db' AS x"],
    ['a function that reads a file', "SELECT * FROM read_csv('/etc/passwd') f JOIN shop.public.orders o ON true"],
    ['a table without its source', 'SELECT o.id FROM public.orders o JOIN crm_eu.sales.customers c ON c.id = o.customer_id'],
  ])('%s is refused before any connection', async (_name, sql) => {
    const h = harness();
    const res: any = await h.service.test(MODEL, { sql, sourceKeys: KEYS }, asAdmin(USER));
    expect(['blocked', 'failed']).toContain(res.status);
    expect(outcomes(res).runs).toBe('not_run');
    expect(h.discovery.openReadOnlySession).not.toHaveBeenCalled();
    expect(h.discovery.listTables).not.toHaveBeenCalled();
    expect(h.discovery.listColumns).not.toHaveBeenCalled();
  });

  it('a table that its source does not have fails tables_exist, named as the query writes it, and nothing runs', async () => {
    const h = harness({ tables: { 'c-shop': ['orders'], 'c-crm': ['clients'] } });
    const res: any = await h.service.test(MODEL, { sql: SQL, sourceKeys: KEYS }, asAdmin(USER));
    expect(res.status).toBe('failed');
    expect(outcomes(res)).toMatchObject({ tables_exist: 'failed', runs: 'not_run' });
    expect(res.problems[0]).toMatchObject({ code: 'unknown_table', table: 'crm_eu.sales.customers' });
    expect(h.discovery.openReadOnlySession).not.toHaveBeenCalled();
  });

  it('answers 422 SOURCE_NOT_FOUND for a key the model lacks', async () => {
    const h = harness();
    await expect(h.service.test(MODEL, { sql: SQL, sourceKeys: ['shop', 'elsewhere'] }, asAdmin(USER))).rejects.toMatchObject({ status: 422, response: { code: 'SOURCE_NOT_FOUND' } });
  });
});

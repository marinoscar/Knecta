/** #1349: what the usage of the catalog counts from the texts of a query history, and what it keeps. */
import { HttpException } from '@nestjs/common';
import type { QueryHistoryStatement } from '../../connections/drivers';
import { CATALOG_USAGE_RATE_LIMIT, CatalogUsageService, MAX_USED_TABLES, tablesOfStatement } from '../catalog-usage.service';

const statement = (text: string | null, more: Partial<QueryHistoryStatement> = {}): QueryHistoryStatement => ({
  endedAt: new Date(),
  database: 'SALES',
  schema: 'PUBLIC',
  loginHash: 'a',
  text,
  ...more,
});
const names = (text: string | null, more: Partial<QueryHistoryStatement> = {}) =>
  tablesOfStatement(statement(text, more)).map((t) => `${t.database}.${t.schema}.${t.table}`);

describe('the tables of a past statement (#1349)', () => {
  it('are named as the catalog stores them, each once, completed by where the statement ran', () => {
    expect(names('select * from orders o join ORDERS p on p.id = o.id join "crm"."Clients" c on 1=1 join other.Crm.people x on 1=1')).toEqual([
      'SALES.PUBLIC.ORDERS',
      'SALES.crm.Clients',
      'OTHER.CRM.PEOPLE',
    ]);
  });

  it('leaves out the names of a WITH, functions, and the engine\'s own catalogs', () => {
    expect(names('with t as (select * from orders) select * from t, table(flatten(input => t.x))')).toEqual(['SALES.PUBLIC.ORDERS']);
    expect(names('select * from information_schema.tables join snowflake.account_usage.query_history on 1=1')).toEqual([]);
    expect(names('select * from orders', { database: null })).toEqual([]);
    expect(names('select * from orders', { schema: null })).toEqual([]);
  });

  it('is empty for a text that was not read or cannot be read', () => {
    expect(names(null)).toEqual([]);
    expect(names("select 'unterminated from orders")).toEqual([]);
  });
});

describe('CatalogUsageService (#1349)', () => {
  const settings = { connectionId: 'c1', supported: true, available: true, enabled: true, days: 30, excludeLogins: ['ETL_NOCHE'], stamp: 's1' };
  const access = { access: 'yes' as const, source: 'account' as const, windowDays: 90, settleMs: 60_000 };
  let pages: QueryHistoryStatement[][];
  const history = { settingsOf: jest.fn(async () => settings), access: jest.fn(async (): Promise<unknown> => access) };
  const discovery = {
    readQueryHistory: jest.fn(async function* () {
      yield* pages;
    }),
  };
  let service: CatalogUsageService;

  beforeEach(() => {
    jest.clearAllMocks();
    history.settingsOf.mockResolvedValue(settings);
    history.access.mockResolvedValue(access);
    pages = [[statement('select * from orders'), statement('select * from orders', { loginHash: 'b' }), statement('select * from clients')]];
    service = new CatalogUsageService(history as never, discovery as never);
  });

  it('counts statements and people per table, most queried first, without the logins left out being lost', async () => {
    await expect(service.usage('c1')).resolves.toEqual({
      status: 'ok',
      days: 30,
      truncated: false,
      tables: [
        { database: 'SALES', schema: 'PUBLIC', table: 'ORDERS', queries: 2, people: 2 },
        { database: 'SALES', schema: 'PUBLIC', table: 'CLIENTS', queries: 1, people: 1 },
      ],
    });
    expect((discovery.readQueryHistory.mock.calls[0] as unknown[])[1]).toMatchObject({ source: 'account', excludeLogins: ['ETL_NOCHE'], databases: [], limit: 20_000 });
  });

  it('remembers an answer per period, and counts no more days than the source keeps', async () => {
    await service.usage('c1');
    await service.usage('c1');
    expect(discovery.readQueryHistory).toHaveBeenCalledTimes(1);

    await expect(service.usage('c1', 365)).resolves.toMatchObject({ days: 90 });
    expect(discovery.readQueryHistory).toHaveBeenCalledTimes(2);
  });

  it('says unavailable when the read fails, and reads again the next time', async () => {
    discovery.readQueryHistory.mockImplementationOnce(async function* () {
      throw new Error('select secret_text');
    });

    await expect(service.usage('c1')).resolves.toEqual({ status: 'unavailable', days: 30, tables: [], truncated: false });
    await expect(service.usage('c1')).resolves.toMatchObject({ status: 'ok' });
  });

  it.each([
    [{ supported: false }, 'not_supported'],
    [{ available: false }, 'off'],
    [{ enabled: false }, 'off'],
  ])('reads nothing with %o', async (changed, status) => {
    history.settingsOf.mockResolvedValue({ ...settings, ...changed });

    await expect(service.usage('c1')).resolves.toMatchObject({ status, tables: [] });
    expect(history.access).not.toHaveBeenCalled();
    expect(discovery.readQueryHistory).not.toHaveBeenCalled();
  });

  it.each([
    [null, 'unavailable'],
    [{ access: 'needs_permission' }, 'needs_permission'],
  ])('reads nothing with access %o', async (answer, status) => {
    history.access.mockResolvedValue(answer);

    await expect(service.usage('c1')).resolves.toMatchObject({ status, tables: [] });
    expect(discovery.readQueryHistory).not.toHaveBeenCalled();
  });

  it('says it is cut at the most statements it counts, and at the most tables it lists', async () => {
    pages = [Array.from({ length: 20_000 }, () => statement('select * from orders'))];
    await expect(service.usage('c1')).resolves.toMatchObject({ truncated: true, tables: [expect.objectContaining({ queries: 20_000 })] });

    pages = [Array.from({ length: MAX_USED_TABLES + 1 }, (_, i) => statement(`select * from t${i}`))];
    const many = await service.usage('c1', 31);
    expect(many.tables).toHaveLength(MAX_USED_TABLES);
    expect(many.truncated).toBe(true);
  });

  it('allows each person ten requests a minute', async () => {
    for (let i = 0; i < CATALOG_USAGE_RATE_LIMIT; i++) await service.checkRateLimit('ana');
    await expect(service.checkRateLimit('ana')).rejects.toThrow(HttpException);
    await expect(service.checkRateLimit('luis')).resolves.toBeUndefined();
  });
});

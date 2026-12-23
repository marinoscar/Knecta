import { Client } from 'pg';
import { PostgreSQLDriver, buildListTablesQuery, toTableInfo } from '../drivers/postgresql.driver';
import { getDiscoveryDriver, supportsDiscovery } from '../drivers';

jest.mock('pg', () => ({ Client: jest.fn() }));

/** #637: one listing query, no negative estimate, and the database is optional. */
const MockClient = Client as unknown as jest.Mock;
const base = { host: 'h', port: 5432, username: 'u', password: 'p', useSsl: false };
const pgError = (code: string, message = code) => Object.assign(new Error(message), { code });

let opened: (string | undefined)[];
let queries: unknown[];
/** What `connect` throws per requested database; `undefined` is "no database given". */
let failures: Map<string | undefined, Error>;
let rows: any[];

beforeEach(() => {
  opened = [];
  queries = [];
  failures = new Map();
  rows = [];
  MockClient.mockReset();
  MockClient.mockImplementation((config: { database?: string }) => ({
    connect: jest.fn(async () => {
      opened.push(config.database);
      const failure = failures.get(config.database);
      if (failure) throw failure;
    }),
    query: jest.fn(async (query: unknown) => {
      queries.push(query);
      if (typeof query === 'string' && query.includes('current_database')) {
        return { rows: [{ database: config.database ?? 'u' }] };
      }
      return { rows };
    }),
    end: jest.fn(async () => undefined),
  }));
});

describe('buildListTablesQuery', () => {
  it('is one parameterised statement over the schema that reads the estimates with the names', () => {
    const { text, values } = buildListTablesQuery(`o'brien`);
    expect(values).toEqual([`o'brien`]);
    expect(text).not.toContain('brien');
    expect(text).not.toContain(';');
    expect(text).toContain('information_schema.tables');
    expect(text).toContain('reltuples');
  });
});

describe('toTableInfo', () => {
  const row = { name: 't', schema: 's', type: 'TABLE' as const };

  it.each([['-1'], ['-500'], [null]])('omits the estimate when it is %s', (estimate) => {
    const info = toTableInfo({ ...row, estimate }, 'db');
    expect(info).toEqual({ name: 't', schema: 's', database: 'db', type: 'TABLE' });
    expect(info).not.toHaveProperty('rowCountEstimate');
  });

  it.each([['0', 0], ['12345', 12345]])('keeps an estimate of %s', (estimate, expected) => {
    expect(toTableInfo({ ...row, estimate }, 'db').rowCountEstimate).toBe(expected);
  });
});

describe('PostgreSQLDriver.listTables', () => {
  it('issues exactly one query for 500 tables', async () => {
    rows = Array.from({ length: 500 }, (_, i) => ({
      name: `t${i}`,
      schema: 's',
      type: 'TABLE',
      estimate: i % 2 ? '-1' : '7',
    }));

    const tables = await new PostgreSQLDriver().listTables(base, 'db', 's');

    expect(queries).toHaveLength(1);
    expect(tables).toHaveLength(500);
    expect(tables.filter((t) => t.rowCountEstimate !== undefined)).toHaveLength(250);
    expect(tables.every((t) => (t.rowCountEstimate ?? 0) >= 0)).toBe(true);
  });
});

describe('PostgreSQLDriver without a database', () => {
  const driver = new PostgreSQLDriver();

  it("uses the login's default database and reports it", async () => {
    const result = await driver.testConnection(base);
    expect(result).toMatchObject({ success: true, database: 'u' });
    expect(result.message).toContain('"u"');
    expect(opened).toEqual([undefined]);
  });

  it.each([['3D000'], ['42501']])('falls back to "postgres" on %s and reports it', async (code) => {
    failures.set(undefined, pgError(code));
    const result = await driver.testConnection(base);
    expect(result).toMatchObject({ success: true, database: 'postgres' });
    expect(result.message).toContain('"postgres"');
    expect(opened).toEqual([undefined, 'postgres']);
  });

  it('falls back when listing databases too', async () => {
    failures.set(undefined, pgError('3D000'));
    rows = [{ name: 'a' }, { name: 'b' }];
    await expect(driver.listDatabases(base)).resolves.toEqual([{ name: 'a' }, { name: 'b' }]);
    expect(opened).toEqual([undefined, 'postgres']);
  });

  it.each([['28P01'], ['28000'], ['ECONNREFUSED']])('does not retry on %s', async (code) => {
    failures.set(undefined, pgError(code, 'no'));
    await expect(driver.testConnection(base)).resolves.toMatchObject({ success: false, message: 'no' });
    expect(opened).toEqual([undefined]);
  });

  it('never replaces a database that was chosen', async () => {
    failures.set('gone', pgError('3D000', 'database "gone" does not exist'));
    await expect(driver.testConnection({ ...base, databaseName: 'gone' })).resolves.toMatchObject({ success: false });
    expect(opened).toEqual(['gone']);
  });

  it('says to set a database when neither can be opened', async () => {
    failures.set(undefined, pgError('3D000', 'no default'));
    failures.set('postgres', pgError('42501', 'no connect'));
    const result = await driver.testConnection(base);
    expect(result.success).toBe(false);
    expect(result.message).toContain('Set a database');
    expect(result.message).toContain('no default');
    expect(result.message).toContain('no connect');
  });
});

describe('discovery capability', () => {
  it.each(['postgresql', 'snowflake', 's3', 'azure_blob'])('%s has a discovery driver', (type) => {
    expect(supportsDiscovery(type)).toBe(true);
    expect(() => getDiscoveryDriver(type)).not.toThrow();
  });

  it.each(['mysql', 'sqlserver', 'databricks'])('%s has none', (type) => {
    expect(supportsDiscovery(type)).toBe(false);
    expect(() => getDiscoveryDriver(type)).toThrow(/not yet implemented/);
  });
});

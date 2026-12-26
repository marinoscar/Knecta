import { ManagedDatabasePrivilegeError, type PrivilegeCheck } from '../../common/managed-database/managed-database';
import { DatabaseExistsError, markOf, SampleDatabase, type Ownership } from '../sample-database';

const ROW: Ownership = { id: 'r1', databaseOwned: true, dataLoadedAt: null };
const LOADED = { ...ROW, dataLoadedAt: new Date() };

/** The database with a server that is only what `state` says; every statement is recorded. */
function sample(state: Partial<PrivilegeCheck> = {}, tables = 0) {
  const statements: string[] = [];
  const db = new SampleDatabase({ host: 'h', port: 5432, user: 'knecta', password: 'p', ssl: false, knectaDatabase: 'appdb', database: 'knecta_sample_adventureworks' });
  const check = { databaseExists: false, roleExists: false, databaseComment: null, roleComment: null, adminSql: [], missing: [], ...state };
  jest.spyOn(db, 'checkPrivileges').mockResolvedValue(check);
  jest.spyOn(db as any, 'withClient').mockImplementation(async (_database: any, work: any) =>
    work({
      query: async (sql: string) => {
        statements.push(sql);
        // The login that `createLogin` made is there afterwards
        if (sql.includes('rolsuper') && statements.some((s) => s.startsWith('CREATE ROLE'))) return { rowCount: 1, rows: [{ rolsuper: false }] };
        return { rowCount: sql.includes('pg_class') ? tables : 0, rows: [] };
      },
    }),
  );
  return { db, statements, writes: () => statements.filter((sql) => !sql.trimStart().startsWith('SELECT')) };
}

describe('whose the sample database is', () => {
  it.each([
    ['nothing there', {}, 0, ROW, 'absent', 'absent'],
    ['never created by us', { databaseExists: true, roleExists: true }, 0, { ...ROW, databaseOwned: false }, 'foreign', 'foreign'],
    ['no install at all', { databaseExists: true }, 0, null, 'foreign', 'absent'],
    ['marked as ours', { databaseExists: true, roleExists: true, databaseComment: markOf(ROW), roleComment: markOf(ROW) }, 9, LOADED, 'ours', 'ours'],
    ['marked by another install', { databaseExists: true, databaseComment: 'Knecta sample data r0' }, 0, ROW, 'foreign', 'absent'],
    ['created by us, stopped before the mark', { databaseExists: true }, 0, ROW, 'ours', 'absent'],
    ['no mark, and something in it', { databaseExists: true }, 1, ROW, 'foreign', 'absent'],
    ['no mark, after ours had been loaded', { databaseExists: true }, 0, LOADED, 'foreign', 'absent'],
    ['a login without a mark', { roleExists: true }, 0, ROW, 'absent', 'foreign'],
  ] as const)('%s', async (_, state, tables, row, database, role) => {
    expect(await sample(state, tables).db.inspect(row, true)).toMatchObject({ database, role });
  });

  it.each([
    ['database', { databaseExists: true }],
    ['login', { roleExists: true }],
  ])("writes nothing when the %s is somebody else's", async (_, state) => {
    const { db, statements, writes } = sample(state, 3);
    const recordOwned = jest.fn();
    await expect(db.prepare(ROW, recordOwned)).rejects.toThrow(DatabaseExistsError);
    await expect(db.prepareLogin(ROW, 'a')).rejects.toThrow(DatabaseExistsError);
    await expect(db.load(ROW, async () => '', async () => undefined, () => undefined)).rejects.toThrow(DatabaseExistsError);
    expect(await db.drop(ROW)).toBe(false);
    expect(recordOwned).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(statements.join()).not.toMatch(/DROP/);
  });

  it('records that it is ours before it creates it, and marks it after', async () => {
    const { db, statements } = sample();
    await db.prepare(ROW, async (owned) => void statements.push(`owned ${owned}`));
    expect(statements.map((sql) => sql.split(' ').slice(0, 2).join(' '))).toEqual(['owned true', 'SELECT 1', 'CREATE DATABASE', 'COMMENT ON']);
  });

  it('takes the record back when somebody else created it meanwhile, or it may not be created', async () => {
    const recordOwned = jest.fn();
    const raced = sample().db;
    jest.spyOn(raced, 'ensureDatabase').mockResolvedValue(false);
    await expect(raced.prepare(ROW, recordOwned)).rejects.toThrow(DatabaseExistsError);
    expect(recordOwned.mock.calls).toEqual([[true], [false]]);

    recordOwned.mockClear();
    const refused = sample().db;
    jest.spyOn(refused, 'ensureDatabase').mockRejectedValue(new ManagedDatabasePrivilegeError('no', ''));
    await expect(refused.prepare(ROW, recordOwned)).rejects.toThrow(ManagedDatabasePrivilegeError);
    expect(recordOwned.mock.calls).toEqual([[true], [false]]);
  });

  // Changing a login with NOSUPERUSER needs a superuser
  it('gives the login its limits when it creates it, and does not repeat them', async () => {
    const { db, statements } = sample({ databaseExists: true, databaseComment: markOf(ROW) });
    await db.prepareLogin(ROW, 'a').catch(() => undefined);
    const roles = statements.filter((sql) => /^(CREATE|ALTER) ROLE/.test(sql));
    expect(roles[0]).toMatch(/^CREATE ROLE .* NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE/);
    expect(roles.slice(1).join()).not.toMatch(/SUPERUSER|REPLICATION/);
    expect(roles.length).toBeGreaterThan(1);
  });

  it('drops only the one of the two that is ours', async () => {
    const { db, writes } = sample({ databaseExists: true, databaseComment: markOf(ROW), roleExists: true });
    expect(await db.drop(LOADED)).toBe(true);
    expect(writes()).toEqual(['DROP DATABASE IF EXISTS "knecta_sample_adventureworks" WITH (FORCE)']);
  });
});

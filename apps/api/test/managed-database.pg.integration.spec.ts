/**
 * #1034 on a real PostgreSQL: the read-only login of a managed database, when
 * it exists already and the Knecta database user is no superuser (CREATEDB and
 * CREATEROLE only). No app and no migrations: `ManagedDatabase` and
 * `SuiteDatabase` directly.
 *
 * Opt-in (MANAGED_DATABASE_IT=1): POSTGRES_USER must be a superuser. The spec
 * makes a login of its own for Knecta, with databases of random names, and
 * drops everything it made.
 *   MANAGED_DATABASE_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js 'managed-database\.pg'
 */
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { SuiteDatabase } from '../src/benchmarks/suites/suite-database';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { ManagedDatabase, ManagedDatabasePrivilegeError } from '../src/common/managed-database/managed-database';

const describeIf = process.env.MANAGED_DATABASE_IT === '1' ? describe : describe.skip;

const SUFFIX = randomBytes(5).toString('hex');
const KNECTA = `knecta_mdb_it_${SUFFIX}`;
const passwords: string[] = [];
const newPassword = () => {
  const password = randomBytes(18).toString('hex');
  passwords.push(password);
  return password;
};
const KNECTA_SECRET = newPassword();

const server = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT || 5432),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? '',
};
const knecta = { user: KNECTA, password: KNECTA_SECRET };

describeIf('Managed database login (PostgreSQL integration, #1034)', () => {
  jest.setTimeout(180_000);

  const databases: string[] = [];
  let version = 0;

  async function connected<T>(database: string, login: { user: string; password: string }, work: (c: Client) => Promise<T>): Promise<T> {
    const client = new Client({ ...server, ...login, database });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }
  /** As the superuser. */
  const admin = (sql: string, database = 'postgres') => connected(database, server, async (c) => (await c.query(sql)).rows);

  const config = (database: string, login: { user: string; password: string } = knecta) => ({
    host: server.host,
    port: server.port,
    ...login,
    ssl: false,
    knectaDatabase: 'postgres',
    database,
  });

  /** A database of the Knecta user with one table of one row; its login does not exist yet. */
  async function managed(): Promise<ManagedDatabase> {
    const name = `knecta_mdb_${SUFFIX}_${databases.length}`;
    databases.push(name);
    const db = new ManagedDatabase(config(name));
    await db.ensureDatabase();
    await connected(name, knecta, (c) => c.query('CREATE SCHEMA ventas; CREATE TABLE ventas.pedidos (id int); INSERT INTO ventas.pedidos VALUES (1)'));
    return db;
  }

  /** Everything PostgreSQL holds on the login itself, its password hash included. */
  const authid = (role: string) => admin(`SELECT * FROM pg_authid WHERE rolname = '${role}'`);

  /** The login signs in with this password, reads the row and cannot write, even with read-only switched off. */
  async function readsOnly(db: ManagedDatabase, password: string): Promise<void> {
    await db.verifyReadOnlyLogin('ventas', 'pedidos', password);
    await connected(db.databaseName, { user: db.roleName, password }, async (c) => {
      expect((await c.query('SELECT id FROM ventas.pedidos')).rows).toEqual([{ id: 1 }]);
      await c.query('SET default_transaction_read_only = off');
      for (const sql of ['INSERT INTO ventas.pedidos VALUES (2)', 'CREATE TABLE ventas.otra (id int)']) {
        await expect(c.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    });
  }

  /** The privilege error of a call that must be refused; it holds no password. */
  async function refusal(work: Promise<unknown>): Promise<ManagedDatabasePrivilegeError> {
    const error: any = await work.then(
      () => null,
      (e) => e,
    );
    expect(error).toBeInstanceOf(ManagedDatabasePrivilegeError);
    const text = [error.message, error.adminSql, error.stack].join('\n');
    expect(passwords.filter((password) => text.includes(password))).toEqual([]);
    return error;
  }

  beforeAll(async () => {
    await admin(`CREATE ROLE ${KNECTA} LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD '${KNECTA_SECRET}'`);
    version = Number((await admin('SHOW server_version_num'))[0].server_version_num);
  });

  afterAll(async () => {
    for (const name of databases) {
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin(`DROP ROLE IF EXISTS ${name}_ro`);
    }
    await admin(`DROP ROLE IF EXISTS ${KNECTA}`);
  });

  it('creates the login, then gives the existing one a new password', async () => {
    const db = await managed();
    const first = newPassword();
    await db.ensureReadOnlyRole('ventas', first);
    await readsOnly(db, first);

    const second = newPassword();
    await db.ensureReadOnlyRole('ventas', second);
    await readsOnly(db, second);
    // 28P01: invalid_password
    await expect(connected(db.databaseName, { user: db.roleName, password: first }, async () => undefined)).rejects.toMatchObject({ code: '28P01' });
  });

  it.each(['SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS'])(
    'refuses an existing login with %s, changes nothing, and its SQL is enough',
    async (right) => {
      const db = await managed();
      await db.ensureReadOnlyRole('ventas', newPassword());
      await admin(`ALTER ROLE ${db.roleName} ${right}`);
      const before = await authid(db.roleName);

      const error = await refusal(db.ensureReadOnlyRole('ventas', newPassword()));
      expect(error.message).toContain(db.roleName);
      expect(error.message.toUpperCase()).toContain(right);
      expect(error.adminSql).toBe(`ALTER ROLE "${db.roleName}" NO${right};`);
      expect(await authid(db.roleName)).toEqual(before);

      await admin(error.adminSql);
      const password = newPassword();
      await db.ensureReadOnlyRole('ventas', password);
      await readsOnly(db, password);
    },
  );

  it('refuses such a login when the Knecta user is a superuser too', async () => {
    const db = await managed();
    await db.ensureReadOnlyRole('ventas', newPassword());
    await admin(`ALTER ROLE ${db.roleName} SUPERUSER CREATEDB`);
    const before = await authid(db.roleName);

    const asSuperuser = new ManagedDatabase(config(db.databaseName, server));
    const error = await refusal(asSuperuser.ensureReadOnlyRole('ventas', newPassword()));
    expect(error.adminSql).toBe(`ALTER ROLE "${db.roleName}" NOSUPERUSER NOCREATEDB;`);
    expect(await authid(db.roleName)).toEqual(before);
  });

  it('takes over a login that another role created, after its SQL where PostgreSQL asks for it', async () => {
    const db = await managed();
    await admin(`CREATE ROLE ${db.roleName} LOGIN PASSWORD '${newPassword()}'`);
    const password = newPassword();

    // Before PostgreSQL 16, CREATEROLE alone may change any login that is no superuser
    if (version >= 160000) {
      const before = await authid(db.roleName);
      const error = await refusal(db.ensureReadOnlyRole('ventas', password));
      expect(error.adminSql).toContain('WITH ADMIN OPTION');
      expect(await authid(db.roleName)).toEqual(before);
      await admin(error.adminSql);
    }

    await db.ensureReadOnlyRole('ventas', password);
    await readsOnly(db, password);
  });

  it('runs the database steps of a suite install a second time, over the login of the first', async () => {
    const { manifest, schemaSql } = new SuiteRegistry().load('knecta-fixture');
    const name = `knecta_mdb_${SUFFIX}_suite`;
    databases.push(name);
    const db = new SuiteDatabase(config(name));
    const table = manifest.tableOrder[0];

    // The first pass stands for an install that failed after the login step
    const runs: { rows: number; fingerprint: string }[] = [];
    for (let run = 0; run < 2; run++) {
      await db.assertPrivileges();
      await db.ensureDatabase();
      const rows = await db.loadData(manifest, schemaSql);
      const password = newPassword();
      await db.ensureReadOnlyRole(manifest.schemaName, password);
      await db.verifyReadOnlyLogin(manifest.schemaName, table, password);
      runs.push({ rows, fingerprint: await db.fingerprint(manifest) });
    }

    expect(runs[0].rows).toBeGreaterThan(0);
    expect(runs[1]).toEqual(runs[0]);
  });
});

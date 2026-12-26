/**
 * A database that Knecta creates and fills itself on its own PostgreSQL
 * server, with a read-only login for the connection that reads it: the
 * benchmark suites (`benchmarks/suites/suite-database.ts`) and the sample data
 * (`sample-data/sample-database.ts`).
 *
 * Runs as the Knecta database user (POSTGRES_USER). When that user may not
 * create the database or the role, nothing is created: `checkPrivileges`
 * returns the exact SQL a PostgreSQL administrator must run. There is no
 * fallback to a read-write login.
 *
 * Never logs SQL that holds the role's password, and never logs data.
 */
import { Client, ClientConfig } from 'pg';

export interface ManagedDatabaseConfig {
  host: string;
  port: number;
  /** The Knecta database user. */
  user: string;
  password: string;
  ssl: boolean;
  /** Knecta's own database: where the admin checks connect. */
  knectaDatabase: string;
  /** The database to create. */
  database: string;
  /** What messages call it; "database" when absent. */
  noun?: string;
  /** Where its name comes from, for the message that refuses it. */
  nameFrom?: string;
}

/** The Knecta database user may not create what the install needs. */
export class ManagedDatabasePrivilegeError extends Error {
  constructor(
    message: string,
    /** SQL a PostgreSQL administrator runs before Retry. */
    readonly adminSql: string,
  ) {
    super(message);
    this.name = 'ManagedDatabasePrivilegeError';
  }
}

/** The login that must only read could write. */
export class LoginCanWriteError extends Error {
  constructor(role: string, database: string) {
    super(`The login ${role} could write to ${database}; refusing to use it`);
    this.name = 'LoginCanWriteError';
  }
}

/** PostgreSQL error code for insufficient_privilege. */
const INSUFFICIENT_PRIVILEGE = '42501';
/** What the read-only login may not do on the server. */
export const READ_ONLY_ROLE_LIMITS = 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
/** What a login that only reads must not have, by column of `pg_roles`. */
const MORE_THAN_READING = {
  rolsuper: 'SUPERUSER',
  rolcreatedb: 'CREATEDB',
  rolcreaterole: 'CREATEROLE',
  rolreplication: 'REPLICATION',
  rolbypassrls: 'BYPASSRLS',
} as const;
const SAFE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** A double-quoted identifier. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Name of the read-only login of a managed database. */
export function readOnlyRoleName(database: string): string {
  return `${database}_ro`.slice(0, 63);
}

/** Reject a database name that is not a plain lower-case identifier. */
function assertSafeDatabaseName(name: string, from = 'The database name'): void {
  if (!SAFE_NAME.test(name)) {
    throw new Error(`${from} "${name}" must be a lower-case identifier (letters, digits, underscores)`);
  }
}

export interface PrivilegeCheck {
  databaseExists: boolean;
  roleExists: boolean;
  /** `COMMENT ON` of each; null without one. */
  databaseComment: string | null;
  roleComment: string | null;
  /** Empty when the install can go on. */
  adminSql: string[];
  missing: string[];
}

export class ManagedDatabase {
  constructor(protected readonly cfg: ManagedDatabaseConfig) {
    assertSafeDatabaseName(cfg.database, cfg.nameFrom);
  }

  get databaseName(): string {
    return this.cfg.database;
  }

  get roleName(): string {
    return readOnlyRoleName(this.cfg.database);
  }

  private clientConfig(database: string, user = this.cfg.user, password = this.cfg.password): ClientConfig {
    return {
      host: this.cfg.host,
      port: this.cfg.port,
      user,
      password,
      database,
      ssl: this.cfg.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 15000,
    };
  }

  protected async withClient<T>(database: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const client = new Client(this.clientConfig(database));
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** What an administrator runs when `user`, quoted, may not create the database. */
  protected createDatabaseSql(user: string): string {
    return `CREATE DATABASE ${quoteIdent(this.cfg.database)} OWNER ${user};`;
  }

  /**
   * What the Knecta user lacks to create the database and its login,
   * and the SQL that grants it. Creates nothing.
   */
  async checkPrivileges(): Promise<PrivilegeCheck> {
    return this.withClient(this.cfg.knectaDatabase, async (c) => {
      const me = await c.query<{ rolname: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }>(
        'SELECT rolname, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user',
      );
      const self = me.rows[0];
      const db = await c.query<{ owner: string; comment: string | null }>(
        `SELECT pg_get_userbyid(datdba) AS owner, shobj_description(oid, 'pg_database') AS comment
           FROM pg_database WHERE datname = $1`,
        [this.cfg.database],
      );
      const role = await c.query<{ comment: string | null }>(
        "SELECT shobj_description(oid, 'pg_authid') AS comment FROM pg_roles WHERE rolname = $1",
        [this.roleName],
      );

      const sql: string[] = [];
      const missing: string[] = [];
      const user = quoteIdent(self.rolname);
      const databaseExists = db.rowCount! > 0;
      if (!self.rolsuper) {
        if (!databaseExists && !self.rolcreatedb) {
          missing.push(`create the ${this.cfg.noun ?? 'database'} (CREATEDB)`);
          sql.push(this.createDatabaseSql(user));
        } else if (databaseExists && db.rows[0].owner !== self.rolname) {
          missing.push(`own the existing database ${this.cfg.database}`);
          sql.push(`ALTER DATABASE ${quoteIdent(this.cfg.database)} OWNER TO ${user};`);
        }
        if (!self.rolcreaterole) {
          missing.push('create and manage the read-only login (CREATEROLE)');
          sql.push(`ALTER ROLE ${user} CREATEROLE;`);
        }
      }
      return {
        databaseExists,
        roleExists: role.rowCount! > 0,
        databaseComment: db.rows[0]?.comment ?? null,
        roleComment: role.rows[0]?.comment ?? null,
        adminSql: sql,
        missing,
      };
    });
  }

  /** Stop with the administrator SQL when a privilege is missing. */
  async assertPrivileges(): Promise<PrivilegeCheck> {
    const check = await this.checkPrivileges();
    if (check.adminSql.length > 0) {
      throw new ManagedDatabasePrivilegeError(
        `The Knecta database user (${this.cfg.user}) may not ${check.missing.join(' or ')}. ` +
          'Nothing was created. Ask a PostgreSQL administrator to run the SQL below, then press Retry.',
        check.adminSql.join('\n'),
      );
    }
    return check;
  }

  /** Create the database when it does not exist. True when it was created. */
  async ensureDatabase(): Promise<boolean> {
    return this.withClient(this.cfg.knectaDatabase, async (c) => {
      const exists = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [this.cfg.database]);
      if (exists.rowCount! > 0) return false;
      try {
        await c.query(`CREATE DATABASE ${quoteIdent(this.cfg.database)}`);
      } catch (err) {
        throw this.privilegeError(err, this.createDatabaseSql(quoteIdent(this.cfg.user)));
      }
      return true;
    });
  }

  /**
   * Create or update the read-only login with a new password, and grant it
   * CONNECT on the database and SELECT on the tables of the schema only. The
   * login defaults to read-only transactions as a second layer. A login that
   * exists and can do more than read is refused, not corrected: Knecta did not
   * make it so.
   */
  async ensureReadOnlyRole(schema: string, password: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]+$/.test(password)) throw new Error('Unexpected characters in the generated password');
    const role = quoteIdent(this.roleName);
    const db = quoteIdent(this.cfg.database);
    await this.withClient(this.cfg.knectaDatabase, async (c) => {
      const found = await c.query<Record<keyof typeof MORE_THAN_READING, boolean>>(
        `SELECT ${Object.keys(MORE_THAN_READING).join(', ')} FROM pg_roles WHERE rolname = $1`,
        [this.roleName],
      );
      const existing = found.rows[0];
      if (existing) this.assertOnlyReads(existing);
      const user = quoteIdent(this.cfg.user);
      let adminSql = `ALTER ROLE ${user} CREATEROLE;`;
      // From PostgreSQL 16, CREATEROLE alone does not reach a login that another role created
      if (existing) adminSql += `\nGRANT ${role} TO ${user} WITH ADMIN OPTION;`;
      try {
        // Only a superuser may name NOSUPERUSER, NOREPLICATION or NOBYPASSRLS when it changes a login
        await c.query(
          existing
            ? `ALTER ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`
            : `CREATE ROLE ${role} LOGIN ${READ_ONLY_ROLE_LIMITS} PASSWORD '${password}'`,
        );
        await c.query(`ALTER ROLE ${role} SET default_transaction_read_only = on`);
        await c.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
        await c.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
      } catch (err) {
        // Never echo the statement: it holds the password.
        throw this.privilegeError(err, adminSql);
      }
    });
    await this.grantSelect(schema);
  }

  private assertOnlyReads(login: Record<keyof typeof MORE_THAN_READING, boolean>): void {
    const columns = Object.keys(MORE_THAN_READING) as (keyof typeof MORE_THAN_READING)[];
    const extra = columns.filter((column) => login[column]).map((column) => MORE_THAN_READING[column]);
    if (extra.length === 0) return;
    throw new ManagedDatabasePrivilegeError(
      `The login ${this.roleName} exists already and can do more than read (${extra.join(', ')}). It was not changed. ` +
        'Ask a PostgreSQL administrator to run the SQL below, then press Retry.',
      `ALTER ROLE ${quoteIdent(this.roleName)} ${extra.map((name) => `NO${name}`).join(' ')};`,
    );
  }

  /** SELECT on every table of the schema (again after a data reload recreated them). */
  async grantSelect(schema: string): Promise<void> {
    const role = quoteIdent(this.roleName);
    await this.withClient(this.cfg.database, async (c) => {
      await c.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
      await c.query(`GRANT USAGE ON SCHEMA ${quoteIdent(schema)} TO ${role}`);
      await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${quoteIdent(schema)} TO ${role}`);
    });
  }

  /** Check that the read-only login can read and cannot write. */
  async verifyReadOnlyLogin(schema: string, table: string, password: string): Promise<void> {
    const client = new Client(this.clientConfig(this.cfg.database, this.roleName, password));
    await client.connect();
    try {
      await client.query(`SELECT 1 FROM ${quoteIdent(schema)}.${quoteIdent(table)} LIMIT 1`);
      let wrote = false;
      try {
        await client.query(`CREATE TABLE ${quoteIdent(schema)}.ro_probe (id int)`);
        wrote = true;
      } catch {
        // expected: the login is read-only
      }
      if (wrote) throw new LoginCanWriteError(this.roleName, this.cfg.database);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** Drop the database (closing its sessions) and its read-only login, or only one of them. */
  async dropAll({ database = true, role = true }: { database?: boolean; role?: boolean } = {}): Promise<void> {
    await this.withClient(this.cfg.knectaDatabase, async (c) => {
      // FORCE may end a session of the login only as a superuser or a member of
      // it (or of pg_signal_backend). Creating the login does not make the
      // Knecta user a member with its rights. Best effort: the drop reports a
      // refusal, and dropping the login ends the membership.
      if (database && role) await c.query(`GRANT ${quoteIdent(this.roleName)} TO CURRENT_USER`).catch(() => undefined);
      try {
        if (database) await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(this.cfg.database)} WITH (FORCE)`);
        if (role) await c.query(`DROP ROLE IF EXISTS ${quoteIdent(this.roleName)}`);
      } catch (err) {
        throw this.privilegeError(
          err,
          `DROP DATABASE IF EXISTS ${quoteIdent(this.cfg.database)} WITH (FORCE);\nDROP ROLE IF EXISTS ${quoteIdent(this.roleName)};`,
        );
      }
    });
  }

  /** Map a PostgreSQL insufficient_privilege error to a privilege error with SQL. */
  private privilegeError(err: unknown, adminSql: string): Error {
    const code = (err as { code?: string })?.code;
    if (code === INSUFFICIENT_PRIVILEGE) {
      return new ManagedDatabasePrivilegeError(
        `The Knecta database user (${this.cfg.user}) lacks a privilege: ${(err as Error).message}. ` +
          'Ask a PostgreSQL administrator to run the SQL below, then press Retry.',
        adminSql,
      );
    }
    return err instanceof Error ? err : new Error(String(err));
  }
}

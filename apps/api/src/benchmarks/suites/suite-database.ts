/**
 * PostgreSQL work of a suite install (BM.6, #243; docs/specs/BENCHMARKS.md
 * §4.2): the suite database on the Knecta PostgreSQL server, its schema and
 * seeded data, a data fingerprint, and the read-only login the suite's
 * connection uses.
 *
 * Runs as the Knecta database user (POSTGRES_USER). When that user may not
 * create the database or the role, nothing is created: `checkPrivileges`
 * returns the exact SQL a PostgreSQL administrator must run, and the install
 * stops `failed` with it. There is no fallback to a read-write login.
 *
 * Never logs SQL that holds the role's password, and never logs data.
 */
import { createHash } from 'crypto';
import { Client, ClientConfig } from 'pg';
import type { BenchmarkPackManifest, PackTableData } from './suite.types';

export interface SuiteDatabaseConfig {
  host: string;
  port: number;
  /** The Knecta database user. */
  user: string;
  password: string;
  ssl: boolean;
  /** Knecta's own database: where the admin checks connect. */
  knectaDatabase: string;
  /** The suite database (`BENCHMARK_DB_NAME`). */
  database: string;
}

/** The Knecta database user may not create what the install needs. */
export class SuitePrivilegeError extends Error {
  constructor(
    message: string,
    /** SQL a PostgreSQL administrator runs before Retry. */
    readonly adminSql: string,
  ) {
    super(message);
    this.name = 'SuitePrivilegeError';
  }
}

/** PostgreSQL error code for insufficient_privilege. */
const INSUFFICIENT_PRIVILEGE = '42501';
const SAFE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** A double-quoted identifier. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Name of the read-only login of a suite database. */
export function readOnlyRoleName(database: string): string {
  return `${database}_ro`.slice(0, 63);
}

/** Reject a database name that is not a plain lower-case identifier. */
export function assertSafeDatabaseName(name: string): void {
  if (!SAFE_NAME.test(name)) {
    throw new Error(`BENCHMARK_DB_NAME "${name}" must be a lower-case identifier (letters, digits, underscores)`);
  }
}

export interface PrivilegeCheck {
  databaseExists: boolean;
  roleExists: boolean;
  /** Empty when the install can go on. */
  adminSql: string[];
  missing: string[];
}

/** One batched INSERT per `batchSize` rows; values as SQL literals. */
export function insertStatementsFor(schema: string, table: PackTableData, batchSize = 200): string[] {
  const out: string[] = [];
  for (let i = 0; i < table.rows.length; i += batchSize) {
    const values = table.rows
      .slice(i, i + batchSize)
      .map((row) => `(${row.map(sqlLiteral).join(', ')})`)
      .join(',\n  ');
    out.push(
      `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(table.name)} (${table.columns.map(quoteIdent).join(', ')}) VALUES\n  ${values}`,
    );
  }
  return out;
}

function sqlLiteral(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite number in pack data');
    return String(value);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export class SuiteDatabase {
  constructor(private readonly cfg: SuiteDatabaseConfig) {
    assertSafeDatabaseName(cfg.database);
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

  private async withClient<T>(database: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const client = new Client(this.clientConfig(database));
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /**
   * What the Knecta user lacks to create the suite database and its login,
   * and the SQL that grants it. Creates nothing.
   */
  async checkPrivileges(): Promise<PrivilegeCheck> {
    return this.withClient(this.cfg.knectaDatabase, async (c) => {
      const me = await c.query<{ rolname: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }>(
        'SELECT rolname, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user',
      );
      const self = me.rows[0];
      const db = await c.query<{ owner: string; can_create: boolean }>(
        `SELECT pg_get_userbyid(datdba) AS owner, has_database_privilege(current_user, datname, 'CREATE') AS can_create
           FROM pg_database WHERE datname = $1`,
        [this.cfg.database],
      );
      const role = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [this.roleName]);

      const sql: string[] = [];
      const missing: string[] = [];
      const user = quoteIdent(self.rolname);
      const databaseExists = db.rowCount! > 0;
      if (!self.rolsuper) {
        if (!databaseExists && !self.rolcreatedb) {
          missing.push('create the suite database (CREATEDB)');
          sql.push(`CREATE DATABASE ${quoteIdent(this.cfg.database)} OWNER ${user};`);
        } else if (databaseExists && db.rows[0].owner !== self.rolname) {
          missing.push(`own the existing database ${this.cfg.database}`);
          sql.push(`ALTER DATABASE ${quoteIdent(this.cfg.database)} OWNER TO ${user};`);
        }
        if (!self.rolcreaterole) {
          missing.push('create and manage the read-only login (CREATEROLE)');
          sql.push(`ALTER ROLE ${user} CREATEROLE;`);
        }
      }
      return { databaseExists, roleExists: role.rowCount! > 0, adminSql: sql, missing };
    });
  }

  /** Stop with the administrator SQL when a privilege is missing. */
  async assertPrivileges(): Promise<PrivilegeCheck> {
    const check = await this.checkPrivileges();
    if (check.adminSql.length > 0) {
      throw new SuitePrivilegeError(
        `The Knecta database user (${this.cfg.user}) may not ${check.missing.join(' or ')}. ` +
          'Nothing was created. Ask a PostgreSQL administrator to run the SQL below, then press Retry.',
        check.adminSql.join('\n'),
      );
    }
    return check;
  }

  /** Create the suite database when it does not exist. */
  async ensureDatabase(): Promise<boolean> {
    return this.withClient(this.cfg.knectaDatabase, async (c) => {
      const exists = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [this.cfg.database]);
      if (exists.rowCount! > 0) return false;
      try {
        await c.query(`CREATE DATABASE ${quoteIdent(this.cfg.database)}`);
      } catch (err) {
        throw this.privilegeError(err, `CREATE DATABASE ${quoteIdent(this.cfg.database)} OWNER ${quoteIdent(this.cfg.user)};`);
      }
      return true;
    });
  }

  /**
   * (Re)create the pack's schema and load its seeded data in one transaction
   * (`schema.sql` drops and recreates the schema). Returns the row count.
   */
  async loadData(manifest: BenchmarkPackManifest, schemaSql: string, onTable?: () => void): Promise<number> {
    const data = manifest.buildData();
    return this.withClient(this.cfg.database, async (c) => {
      let rows = 0;
      await c.query('BEGIN');
      try {
        await c.query(schemaSql);
        for (const name of manifest.tableOrder) {
          const table = data[name];
          if (!table) throw new Error(`Pack ${manifest.key}: no data for table ${name}`);
          for (const statement of insertStatementsFor(manifest.schemaName, table)) await c.query(statement);
          rows += table.rows.length;
          onTable?.();
        }
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
      return rows;
    });
  }

  /**
   * Create or update the read-only login with a new password, and grant it
   * CONNECT on the suite database and SELECT on the pack's tables only. The
   * login defaults to read-only transactions as a second layer.
   */
  async ensureReadOnlyRole(schema: string, password: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]+$/.test(password)) throw new Error('Unexpected characters in the generated password');
    const role = quoteIdent(this.roleName);
    const db = quoteIdent(this.cfg.database);
    await this.withClient(this.cfg.knectaDatabase, async (c) => {
      const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [this.roleName]);
      const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD '${password}'`;
      try {
        await c.query(exists.rowCount! > 0 ? `ALTER ROLE ${role} ${attrs}` : `CREATE ROLE ${role} ${attrs}`);
        await c.query(`ALTER ROLE ${role} SET default_transaction_read_only = on`);
        await c.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
        await c.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
      } catch (err) {
        // Never echo the statement: it holds the password.
        throw this.privilegeError(err, `ALTER ROLE ${quoteIdent(this.cfg.user)} CREATEROLE;`);
      }
    });
    await this.grantSelect(schema);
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

  /**
   * `sha256:<hex>` over every table of the pack: row count and an md5 of the
   * rows in a fixed order. Read from the database, so it proves what is
   * loaded, not what the generator would produce.
   */
  async fingerprint(manifest: BenchmarkPackManifest): Promise<string> {
    return this.withClient(this.cfg.database, async (c) => {
      const lines: string[] = [];
      for (const name of manifest.tableOrder) {
        const t = `${quoteIdent(manifest.schemaName)}.${quoteIdent(name)}`;
        const r = await c.query<{ n: number; h: string }>(
          `SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM ${t} AS x`,
        );
        lines.push(`${name}:${r.rows[0].n}:${r.rows[0].h}`);
      }
      return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`;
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
      if (wrote) throw new Error(`The login ${this.roleName} could write to ${this.cfg.database}; refusing to use it`);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** Drop the suite database (closing its sessions) and its read-only login. */
  async dropAll(): Promise<void> {
    await this.withClient(this.cfg.knectaDatabase, async (c) => {
      try {
        await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(this.cfg.database)} WITH (FORCE)`);
        await c.query(`DROP ROLE IF EXISTS ${quoteIdent(this.roleName)}`);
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
      return new SuitePrivilegeError(
        `The Knecta database user (${this.cfg.user}) lacks a privilege: ${(err as Error).message}. ` +
          'Ask a PostgreSQL administrator to run the SQL below, then press Retry.',
        adminSql,
      );
    }
    return err instanceof Error ? err : new Error(String(err));
  }
}

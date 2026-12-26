/**
 * The database of the sample data (#1007) on Knecta's own PostgreSQL server.
 *
 * It is only ever written to or dropped when this feature created it. Two
 * things say so: `databaseOwned` of the install row, written before the
 * database is created, and a comment with the id of that row on the database
 * and on its login, written right after. A process can stop between the two:
 * then an empty database without a comment is taken for the one it had just
 * created, and any other is somebody else's. The login needs no such rule: it
 * is created together with its comment, in one transaction.
 */
import type { Client } from 'pg';
import { ManagedDatabase, ManagedDatabasePrivilegeError, quoteIdent, READ_ONLY_ROLE_LIMITS, type ManagedDatabaseConfig, type PrivilegeCheck } from '../common/managed-database/managed-database';
import { batches, loadedColumns } from './adventure-works/rows';
import { SCHEMA, TABLES, type SampleTable } from './adventure-works/tables';

/** `foreign`: it exists and is not ours, so nothing is done to it. */
export type Owner = 'absent' | 'ours' | 'foreign';

/** What the install row says of the database. */
export interface Ownership {
  id: string;
  databaseOwned: boolean;
  dataLoadedAt: Date | null;
}

export interface Inspection {
  check: PrivilegeCheck;
  database: Owner;
  role: Owner;
}

/** The database or its login exists and this feature did not create it. */
export class DatabaseExistsError extends Error {
  constructor() {
    super('The database or the login of the sample data exists already and was not created by it');
    this.name = 'DatabaseExistsError';
  }
}

/** PostgreSQL error codes for a database or a role of that name. */
const DUPLICATE = new Set(['42P04', '42710', '23505']);
const isDuplicate = (error: unknown) => DUPLICATE.has((error as { code?: string } | null)?.code ?? '');
export const markOf = (row: Pick<Ownership, 'id'>) => `Knecta sample data ${row.id}`;
const relation = (table: string) => `${quoteIdent(SCHEMA)}.${quoteIdent(table)}`;
const names = (list: readonly string[]) => list.map(quoteIdent).join(', ');

export class SampleDatabase extends ManagedDatabase {
  constructor(cfg: Omit<ManagedDatabaseConfig, 'noun' | 'nameFrom'>) {
    super({ ...cfg, noun: 'sample database' });
  }

  /** The right to create it, not the database itself: one that an administrator created would not be ours. */
  protected createDatabaseSql(user: string): string {
    return `ALTER ROLE ${user} CREATEDB;`;
  }

  /**
   * Whose the database and the login are. One connection to Knecta's own
   * database; one more to the sample database only when it has no comment and
   * `lookInside` is set. Without it such a database counts as ours, which is
   * enough to show a page and never to write or drop.
   */
  async inspect(row: Ownership | null, lookInside: boolean): Promise<Inspection> {
    const check = await this.checkPrivileges();
    const owner = (exists: boolean, comment: string | null): Owner =>
      !exists ? 'absent' : row?.databaseOwned && comment === markOf(row) ? 'ours' : 'foreign';
    let database = owner(check.databaseExists, check.databaseComment);
    const unmarked = database === 'foreign' && row?.databaseOwned && !row.dataLoadedAt && check.databaseComment === null;
    if (unmarked && (!lookInside || (await this.isEmpty()))) database = 'ours';
    return { check, database, role: owner(check.roleExists, check.roleComment) };
  }

  /** Throws `DatabaseExistsError` when the database or the login is somebody else's. */
  async requireOurs(row: Ownership): Promise<Inspection> {
    const found = await this.inspect(row, true);
    if (found.database === 'foreign' || found.role === 'foreign') throw new DatabaseExistsError();
    return found;
  }

  /**
   * Creates the database when it is not there, and marks it. `recordOwned`
   * writes `databaseOwned` on the row: true before the database is created,
   * false again when somebody else turns out to have created it meanwhile.
   */
  async prepare(row: Ownership, recordOwned: (owned: boolean) => Promise<void>): Promise<void> {
    const { database } = await this.requireOurs(row);
    if (database === 'absent') {
      await recordOwned(true);
      const created = await this.ensureDatabase().catch(async (error: unknown) => {
        if (isDuplicate(error)) return false;
        if (error instanceof ManagedDatabasePrivilegeError) await recordOwned(false);
        throw error;
      });
      if (!created) {
        await recordOwned(false);
        throw new DatabaseExistsError();
      }
    }
    await this.withClient(this.cfg.knectaDatabase, (c) => c.query(`COMMENT ON DATABASE ${quoteIdent(this.databaseName)} IS '${markOf(row)}'`));
  }

  /** The read-only login with a new password, created when it is not there, and the proof that it can read and not write. */
  async prepareLogin(row: Ownership, password: string): Promise<void> {
    const { role } = await this.requireOurs(row);
    if (role === 'absent') await this.createLogin(row);
    await this.ensureReadOnlyRole(SCHEMA, password, '');
    await this.verifyReadOnlyLogin(SCHEMA, TABLES[0].name, password);
  }

  /** Drops the database and the login that are ours. False when there was none. */
  async drop(row: Ownership): Promise<boolean> {
    const found = await this.inspect(row, true);
    const ours = { database: found.database === 'ours', role: found.role === 'ours' };
    if (!ours.database && !ours.role) return false;
    await this.dropAll(ours);
    return true;
  }

  /** The login, with its limits but not usable yet, with its comment: both or neither. */
  private async createLogin(row: Ownership): Promise<void> {
    const name = quoteIdent(this.roleName);
    await this.withClient(this.cfg.knectaDatabase, (c) =>
      inTransaction(c, async () => {
        await c.query(`CREATE ROLE ${name} NOLOGIN ${READ_ONLY_ROLE_LIMITS}`);
        await c.query(`COMMENT ON ROLE ${name} IS '${markOf(row)}'`);
      }),
    ).catch((error: unknown) => {
      throw isDuplicate(error) ? new DatabaseExistsError() : error;
    });
  }

  /**
   * Replaces the schema with the tables of the sample, in one transaction.
   * `textOf` gives the text of a table's file; `onBatch` comes before each
   * batch and may reject to stop. Returns the number of rows.
   */
  async load(
    row: Ownership,
    textOf: (table: SampleTable) => Promise<string>,
    onBatch: () => Promise<void>,
    onTable: (done: number) => void,
  ): Promise<number> {
    await this.requireOurs(row);
    return this.withClient(this.databaseName, (c) =>
      inTransaction(c, async () => {
        await c.query(`DROP SCHEMA IF EXISTS ${quoteIdent(SCHEMA)} CASCADE`);
        await c.query(`CREATE SCHEMA ${quoteIdent(SCHEMA)}`);
        let rows = 0;
        for (const [i, table] of TABLES.entries()) {
          const columns = loadedColumns(table);
          const definitions = columns.map((column) => `${quoteIdent(column.name)} ${column.type}`);
          await c.query(`CREATE TABLE ${relation(table.name)} (${definitions.join(', ')}, PRIMARY KEY (${names(table.key)}))`);
          // The values are parameters, one array per column, cast from text
          const insert =
            `INSERT INTO ${relation(table.name)} (${names(columns.map((column) => column.name))}) ` +
            `SELECT ${columns.map((column, n) => `v.c${n}::${column.type}`).join(', ')} ` +
            `FROM unnest(${columns.map((_, n) => `$${n + 1}::text[]`).join(', ')}) AS v(${columns.map((_, n) => `c${n}`).join(', ')})`;
          for (const batch of batches(table, await textOf(table))) {
            await onBatch();
            await c.query(insert, batch);
            rows += batch[0].length;
          }
          onTable(i + 1);
        }
        for (const table of TABLES) {
          for (const [column, target, targetColumn] of table.refs ?? []) {
            await c.query(
              `ALTER TABLE ${relation(table.name)} ADD FOREIGN KEY (${quoteIdent(column)}) REFERENCES ${relation(target)} (${quoteIdent(targetColumn)})`,
            );
          }
        }
        // Before the COMMIT: after it, the row estimates of the statistics view count the loaded rows twice
        for (const table of TABLES) await c.query(`ANALYZE ${relation(table.name)}`);
        return rows;
      }),
    );
  }

  private isEmpty(): Promise<boolean> {
    return this.withClient(this.databaseName, async (c) => {
      const { rowCount } = await c.query(
        `SELECT 1 FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
          WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' LIMIT 1`,
      );
      return rowCount === 0;
    });
  }
}

async function inTransaction<T>(client: Client, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

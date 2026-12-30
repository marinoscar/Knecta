import { createPrivateKey } from 'crypto';

import {
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  SchemaTableCounts,
  ViewDefinitionsResult,
  TableInfo,
  TableSearch,
  TableSearchResult,
  TableColumn,
  ColumnInfo,
  ForeignKeyInfo,
  SampleDataResult,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  QueryColumn,
  QueryHistoryAccess,
  QueryHistoryCount,
  QueryHistoryOptions,
  QueryHistoryRequest,
  QueryHistoryStatement,
  QueryHistoryWindow,
  QueryResult,
  QueryValidationResult,
  SessionOptions,
  StatementOptions,
  WarehouseSession,
} from './driver.interface';
import { onBudgetEnd, throwIfBudgetEnded } from '../../common/request-budget';
import { validateReadOnly } from './read-only-sql';
import { validationFailure, isDryRunnable, quoteAddress, quoteIdentifier } from './query-helpers';
import { loginHasher } from './login-hash';
import {
  ACCOUNT_HISTORY_DAYS,
  ACCOUNT_HISTORY_SETTLE_MS,
  accountCount,
  accountProbe,
  accountRead,
  historyGrant,
  historyStatement,
  KNECTA_QUERY_TAG,
  RECENT_HISTORY_CALL_LIMIT,
  RECENT_HISTORY_DAYS,
  RECENT_HISTORY_SETTLE_MS,
  recentCount,
  recentRead,
  type HistoryStatement,
} from './snowflake-query-history';
import { sessionsAreTagged } from './session-tag';
import { classifyWarehouseError, NoWarehouseError } from './warehouse-error';

export type SnowflakeConnection = {
  connect(callback: (err: Error | null, conn: SnowflakeConnection) => void): void;
  execute(options: {
    sqlText: string;
    binds?: unknown[];
    parameters?: Record<string, unknown>;
    streamResult?: boolean;
    complete: (err: Error | null, stmt: SnowflakeStatement, rows: Record<string, unknown>[] | undefined) => void;
  }): SnowflakeStatement | void;
  destroy(callback: (err: Error | null) => void): void;
  isUp?(): boolean;
  isValidAsync?(): Promise<boolean>;
};

export type SnowflakeStatement = {
  getColumns(): Array<{ getName(): string; getType?(): string }>;
  getNumRows?(): number;
  streamRows?(options?: { start?: number; end?: number }): NodeJS.ReadableStream & {
    destroy?(error?: Error): void;
  };
  cancel?(callback: (err: Error | null) => void): void;
};

/** The last statement of each connection, to cancel it; null once the connection is stopped. */
const lastStatement = new WeakMap<SnowflakeConnection, SnowflakeStatement | null>();

/** Takes the stop at the end of the request's budget off again, once a connection is closed. */
const budgetStops = new WeakMap<SnowflakeConnection, () => void>();

/** Sends a statement and remembers it. A stopped connection takes none. */
function execute(connection: SnowflakeConnection, options: Parameters<SnowflakeConnection['execute']>[0]): void {
  if (lastStatement.get(connection) === null) throw new Error('connection closed: the session was closed');
  const statement = connection.execute(options);
  if (statement) lastStatement.set(connection, statement);
}

/** How long Snowflake may take to confirm that a statement was cancelled. */
const SNOWFLAKE_CANCEL_TIMEOUT_MS = 5000;

/**
 * Cancels the statement that runs and closes the connection. Closing alone
 * leaves the statement running, and spending, until its time limit. Never throws.
 */
async function stopConnection(connection: SnowflakeConnection): Promise<void> {
  const statement = lastStatement.get(connection);
  lastStatement.set(connection, null);
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SNOWFLAKE_CANCEL_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      // A statement that is already done answers with an error, which changes nothing
      if (statement?.cancel) statement.cancel(done);
      else done();
    } catch {
      done();
    }
  });
  await new Promise<void>((resolve) => {
    try {
      connection.destroy(() => resolve());
    } catch {
      resolve();
    }
  });
}

/** How long a new session may take to be marked as Knecta's. */
const TAG_TIMEOUT_MS = 5000;

/** Statements of the query history handed on at once. */
const HISTORY_PAGE = 500;

/** Statement timeout for agent SQL, in seconds. */
export const SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS = 30;

/** The `comment` column of a SHOW row as a property to spread; none when empty. */
function commentOf(row: Record<string, unknown>): { comment?: string } {
  const comment = row['comment'];
  return typeof comment === 'string' && comment.trim() !== '' ? { comment } : {};
}

/** Most rows a SHOW command gives; it leaves out the rest, whatever the filter. */
const SNOWFLAKE_SHOW_LIMIT = 10_000;

/** Databases and schemas whose name matches a search that are listed one by one; more are found in one listing of everything. */
const MAX_LISTED_PLACES = 10;

/** Names looked up one by one where a listing left tables out, and how many statements of them run at a time. */
const MAX_NAMES_ONE_BY_ONE = 50;
const NAMES_AT_A_TIME = 4;

/** Snowflake's own database, which no listing offers. */
const SNOWFLAKE_DATABASE = 'SNOWFLAKE';

const holds = (name: string, text: string) => name.toLowerCase().includes(text.toLowerCase());

/**
 * A LIKE pattern of a SHOW command, as a literal. SHOW takes no bind and no
 * ESCAPE clause, so every character that means something to the literal or the
 * pattern becomes `_`, which stands for any one character: the command finds
 * all that is asked for and some more, and the caller compares the names
 * again. Nothing a person types can end the literal.
 */
function showPattern(text: string, anywhere: boolean): string {
  const plain = text.replace(/[\\'%\p{Cc}]/gu, '_');
  return anywhere ? `'%${plain}%'` : `'${plain}'`;
}

/** The order of `TableSearchResult`. */
function bySearchOrder(a: TableInfo, b: TableInfo): number {
  const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return (
    compare(a.name.toLowerCase(), b.name.toLowerCase()) ||
    compare(a.name, b.name) ||
    compare(a.database, b.database) ||
    compare(a.schema, b.schema)
  );
}

/** Whether a statement failed because the session has no warehouse to run it on. */
function isWithoutWarehouse(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return Number(code) === 606 || /no active warehouse/i.test(String(message ?? ''));
}

/** Cancels the statement of a session when the signal is aborted, until the returned function is called. */
function cancelOnAbort(session: SnowflakeSession, signal: AbortSignal | undefined): () => void {
  const stop = () => void session.cancel();
  signal?.addEventListener('abort', stop, { once: true });
  return () => signal?.removeEventListener('abort', stop);
}

/** A database whose INFORMATION_SCHEMA answers; the function tells of the whole account in any of them. */
function historyDatabase(params: ConnectionParams, window: QueryHistoryWindow): string {
  const database = params.databaseName || window.databases[0];
  if (!database) throw new Error('A database is needed to read the recent query history');
  return database;
}

export class SnowflakeDriver implements DiscoveryDriver {
  // SHOW commands and qualified INFORMATION_SCHEMA views read any database, whatever that of the session
  readonly catalogReach = 'account';

  // ==========================================
  // Private helpers
  // ==========================================

  private async getSnowflake() {
    return import('snowflake-sdk');
  }

  private resolveAuth(params: ConnectionParams): Record<string, string> {
    const authMethod = (params.options?.authMethod as string) || 'password';

    if (authMethod === 'key_pair') {
      if (!params.password) {
        throw new Error('Private key is required for key pair authentication');
      }

      let privateKey: string;
      let privateKeyPass: string | undefined;

      try {
        const parsed = JSON.parse(params.password) as { privateKey: string; passphrase?: string };
        privateKey = parsed.privateKey;
        privateKeyPass = parsed.passphrase;
      } catch {
        // Not JSON — treat the raw value as a PEM string
        privateKey = params.password;
        privateKeyPass = undefined;
      }

      let resolvedKey = privateKey;
      if (privateKey.includes('BEGIN ENCRYPTED PRIVATE KEY')) {
        if (!privateKeyPass) {
          throw new Error('Passphrase is required for encrypted private keys');
        }
        try {
          const keyObject = createPrivateKey({
            key: privateKey,
            format: 'pem',
            passphrase: privateKeyPass,
          });
          resolvedKey = keyObject.export({ format: 'pem', type: 'pkcs8' }) as string;
        } catch (err) {
          if (err instanceof Error && err.message.includes('Passphrase is required')) {
            throw err;
          }
          throw new Error('Failed to decrypt private key. Verify the passphrase is correct.');
        }
      }

      const wasDecryptedLocally = privateKey.includes('BEGIN ENCRYPTED PRIVATE KEY');
      const authConfig: Record<string, string> = {
        username: params.username || '',
        authenticator: 'SNOWFLAKE_JWT',
        privateKey: resolvedKey,
      };
      if (!wasDecryptedLocally && privateKeyPass) {
        authConfig.privateKeyPass = privateKeyPass;
      }
      return authConfig;
    }

    // Default: password auth
    return {
      username: params.username || '',
      password: params.password || '',
    };
  }

  private buildConnectionConfig(params: ConnectionParams, database?: string) {
    const account = params.options?.account as string;
    if (!account) {
      throw new Error('Account identifier is required for Snowflake connections');
    }
    return {
      account,
      ...this.resolveAuth(params),
      database: database || params.databaseName || undefined,
      warehouse: (params.options?.warehouse as string) || undefined,
      role: (params.options?.role as string) || undefined,
      schema: (params.options?.schema as string) || undefined,
    };
  }

  private async createConnection(params: ConnectionParams, database?: string): Promise<SnowflakeConnection> {
    throwIfBudgetEnded();
    const snowflake = await this.getSnowflake();
    const config = this.buildConnectionConfig(params, database);
    const connection = snowflake.createConnection(config) as unknown as SnowflakeConnection;

    const opened = await new Promise<SnowflakeConnection>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.destroyConnection(connection);
        reject(new Error('Connection timed out'));
      }, 15000);

      connection.connect((err, conn) => {
        clearTimeout(timer);
        if (err) {
          reject(err);
        } else {
          resolve(conn);
        }
      });
    });
    // A statement of a request that ran out of time is cancelled in Snowflake too (#828)
    const keep = onBudgetEnd(() => void stopConnection(opened));
    if (keep) budgetStops.set(opened, keep);
    throwIfBudgetEnded();
    if (await sessionsAreTagged()) await this.tagSession(opened);
    return opened;
  }

  /**
   * Marks the session as Knecta's, so that reading the query history leaves
   * its statements out (#1349): only while the system reads query history. Two statements after the connection is open,
   * and not a property of the login: one that is refused, or not answered in
   * time, changes nothing. A tag that is there already stays, because an
   * account may tell its costs by it; the login of the connection is left out
   * of its history all the same.
   */
  private async tagSession(connection: SnowflakeConnection): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const tag = async () => {
      const { rows } = await this.exec(connection, "SHOW PARAMETERS LIKE 'QUERY_TAG' IN SESSION");
      if (rows.some((row) => typeof row['value'] === 'string' && row['value'] !== '')) return;
      await this.exec(connection, `ALTER SESSION SET QUERY_TAG = '${KNECTA_QUERY_TAG}'`);
    };
    const tagged = tag().catch(() => undefined);
    await Promise.race([tagged, new Promise<void>((resolve) => (timer = setTimeout(resolve, TAG_TIMEOUT_MS)))]);
    clearTimeout(timer);
  }

  private async exec(
    connection: SnowflakeConnection,
    sqlText: string,
    binds?: unknown[],
    parameters?: Record<string, unknown>,
  ): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
    return new Promise((resolve, reject) => {
      execute(connection, {
        sqlText,
        binds,
        ...(parameters ? { parameters } : {}),
        complete: (err, stmt, rows) => {
          if (err) {
            reject(err);
            return;
          }
          const columns = stmt.getColumns().map((col) => col.getName());
          resolve({ columns, rows: rows || [] });
        },
      });
    });
  }

  /**
   * Runs catalog statements of this class, whose text no caller gives, on the
   * session of the pool or on a connection of their own.
   */
  private async onConnection<T>(
    session: WarehouseSession | undefined,
    open: () => Promise<SnowflakeConnection>,
    work: (connection: SnowflakeConnection) => Promise<T>,
  ): Promise<T> {
    if (session instanceof SnowflakeSession) return work(session.catalogConnection);
    const connection = await open();
    try {
      return await work(connection);
    } finally {
      this.destroyConnection(connection);
    }
  }

  private destroyConnection(connection: SnowflakeConnection): void {
    budgetStops.get(connection)?.();
    try {
      connection.destroy(() => {});
    } catch {
      // Ignore cleanup errors
    }
  }

  // ==========================================
  // testConnection (existing — unchanged)
  // ==========================================

  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();

    try {
      const snowflake = await this.getSnowflake();

      let config: ReturnType<typeof this.buildConnectionConfig>;
      try {
        config = this.buildConnectionConfig(params);
      } catch (configError) {
        return {
          success: false,
          message: configError instanceof Error ? configError.message : 'Invalid connection configuration',
          latencyMs: Date.now() - start,
        };
      }

      return await new Promise<ConnectionTestResult>((resolve) => {
        const connection = snowflake.createConnection({ ...config, timeout: 10000 });

        connection.connect((err) => {
          if (err) {
            const latencyMs = Date.now() - start;
            resolve({ success: false, message: err.message, latencyMs });
            return;
          }

          connection.execute({
            sqlText: 'SELECT 1',
            complete: (execErr) => {
              const latencyMs = Date.now() - start;
              connection.destroy((_destroyErr) => {
                // Ignore destroy errors
              });

              if (execErr) {
                resolve({ success: false, message: execErr.message, latencyMs });
              } else {
                resolve({ success: true, message: 'Connection successful', latencyMs });
              }
            },
          });
        });

        // Timeout safety
        setTimeout(() => {
          const latencyMs = Date.now() - start;
          try {
            connection.destroy(() => {});
          } catch {
            // Ignore
          }
          resolve({ success: false, message: 'Connection timed out', latencyMs });
        }, 15000);
      });
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    }
  }

  // ==========================================
  // Discovery methods
  // ==========================================

  async listDatabases(params: ConnectionParams, session?: WarehouseSession): Promise<DatabaseInfo[]> {
    return this.onConnection(session, () => this.createConnection(params), async (connection) => {
      const { rows } = await this.exec(connection, 'SHOW DATABASES');
      // SHOW DATABASES returns rows with lowercase 'name' property
      return rows
        .filter((row) => row['name'] !== SNOWFLAKE_DATABASE)
        .map((row) => ({ name: row['name'] as string }));
    });
  }

  async listSchemas(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaInfo[]> {
    const target = quoteIdentifier(database, { database });

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      const { rows } = await this.exec(connection, `SHOW SCHEMAS IN DATABASE ${target}`);
      // SHOW SCHEMAS returns rows with lowercase 'name' property
      return rows
        .filter((row) => row['name'] !== 'INFORMATION_SCHEMA')
        .map((row) => ({ name: row['name'] as string, database }));
    });
  }

  async listTables(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<TableInfo[]> {
    const target = quoteAddress({ database, schema });

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      // SHOW is used instead of INFORMATION_SCHEMA.TABLES: it needs no running
      // warehouse, does not depend on the session's current database (the
      // schema is fully qualified), and lists every kind of table and view
      // (transient, external, dynamic, materialized, ...), not only
      // BASE TABLE and VIEW.
      const { rows: tableRows } = await this.exec(connection, `SHOW TABLES IN SCHEMA ${target}`);
      const { rows: viewRows } = await this.exec(connection, `SHOW VIEWS IN SCHEMA ${target}`);

      // SHOW output columns are lower-case: name, schema_name, rows (tables only)
      const tables: TableInfo[] = tableRows.map((row) => ({
        name: row['name'] as string,
        schema: (row['schema_name'] as string | null | undefined) ?? schema,
        database,
        type: 'TABLE',
        rowCountEstimate: row['rows'] != null ? Number(row['rows']) : undefined,
        ...commentOf(row),
      }));
      const views: TableInfo[] = viewRows.map((row) => ({
        name: row['name'] as string,
        schema: (row['schema_name'] as string | null | undefined) ?? schema,
        database,
        type: 'VIEW',
        rowCountEstimate: undefined,
        ...commentOf(row),
      }));

      // Plain comparison, not locale-aware. The sort is stable, so a table
      // comes before a view of the same name.
      return [...tables, ...views].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    });
  }

  /**
   * Finds tables and views in the account or in one database with SHOW
   * commands, which read metadata and need no running warehouse (#1342).
   *
   * NOT VERIFIED on a real account: written from Snowflake's documentation. The
   * caller falls back to the listing when a statement here is refused.
   *
   * LIKE compares the object's own name only, so the schemas and databases
   * whose name holds the text are looked up first and listed whole.
   *
   * All matches are read at once, up to the 10,000 rows of each SHOW command,
   * and `next` is null. `LIMIT n FROM 'name'` is not used to go on: it starts
   * after a name, the same name can be in many schemas, and the documentation
   * does not say how rows of several schemas are ordered then, so a page could
   * skip a table without a sign. A command that gives 10,000 rows has left some
   * out, and that is `truncated`.
   *
   * A table's rows and comment are in the long form of SHOW TABLES. Views are
   * read in the short one, without a comment: the long one holds their SQL.
   */
  async searchTables(params: ConnectionParams, search: TableSearch, session?: WarehouseSession): Promise<TableSearchResult> {
    if (search.names) return this.findNamed(params, { ...search, names: search.names }, session);
    const { q, database, schema: asked, types = ['TABLE', 'VIEW'] } = search;
    const everywhere = database === undefined ? 'ACCOUNT' : `DATABASE ${quoteIdentifier(database, { database })}`;

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      let truncated = false;
      const show = async (what: string, like: string | undefined, scope?: string) => {
        const text = `SHOW ${what}${like ? ` LIKE ${like}` : ''}${scope ? ` IN ${scope}` : ''} LIMIT ${SNOWFLAKE_SHOW_LIMIT}`;
        const { rows } = await this.exec(connection, text);
        if (rows.length >= SNOWFLAKE_SHOW_LIMIT) truncated = true;
        return rows;
      };
      const showSchemas = async (like: string) =>
        (await show('TERSE SCHEMAS', like, everywhere))
          .map((row) => ({ database: (row['database_name'] as string | null | undefined) ?? database ?? '', schema: row['name'] as string }))
          .filter((s) => s.schema !== 'INFORMATION_SCHEMA' && (database !== undefined || s.database !== SNOWFLAKE_DATABASE));

      /** What is listed whole or searched, as the end of the SHOW command. */
      const reads: { scope: string; like?: string }[] = [];
      const like = q ? showPattern(q, true) : undefined;
      let named: Set<string> | undefined;
      const key = (at: { database: string; schema: string }) => JSON.stringify([at.database, at.schema]);

      if (asked !== undefined) {
        const alike = (await showSchemas(showPattern(asked, false))).filter((s) => s.schema.toLowerCase() === asked.toLowerCase());
        // In each database the schema of exactly this name, else the one equal without letter case
        const places = alike.filter((s) => s.schema === asked || !alike.some((o) => o.database === s.database && o.schema === asked));
        named = new Set(places.map(key));
        const whole = (at: { database: string }) => !q || (database === undefined && holds(at.database, q));
        if (places.length <= MAX_LISTED_PLACES) {
          for (const at of places) reads.push({ scope: `SCHEMA ${quoteAddress(at)}`, like: whole(at) ? undefined : like });
        } else {
          if (q) reads.push({ scope: everywhere, like });
          if (places.some(whole)) reads.push({ scope: everywhere });
        }
      } else {
        reads.push({ scope: everywhere, like });
        if (q && like) {
          const databases =
            database !== undefined
              ? []
              : (await show('TERSE DATABASES', like)).map((row) => row['name'] as string).filter((n) => n !== SNOWFLAKE_DATABASE && holds(n, q));
          const schemas = (await showSchemas(like)).filter((s) => holds(s.schema, q) && !databases.includes(s.database));
          const scopes = [
            ...databases.map((d) => `DATABASE ${quoteIdentifier(d, { database: d })}`),
            ...schemas.map((s) => `SCHEMA ${quoteAddress(s)}`),
          ];
          reads.push(...(scopes.length <= MAX_LISTED_PLACES ? scopes : [everywhere]).map((scope) => ({ scope })));
        }
      }

      // One entry per table: a place read whole also holds what the search found in it
      const found = new Map<string, TableInfo>();
      const add = (row: Record<string, unknown>, type: TableInfo['type'], details: Partial<TableInfo>) => {
        const at = { database: row['database_name'] as string, schema: row['schema_name'] as string, name: row['name'] as string };
        if (at.schema === 'INFORMATION_SCHEMA' || (database === undefined && at.database === SNOWFLAKE_DATABASE)) return;
        if (named && !named.has(key(at))) return;
        // Again here: `_` in the pattern matched any character
        if (q && !holds(at.name, q) && !(asked === undefined && holds(at.schema, q)) && !(database === undefined && holds(at.database, q))) return;
        const id = JSON.stringify([at.database, at.schema, at.name]);
        if (!found.has(id)) found.set(id, { ...at, type, ...details });
      };
      for (const { scope, like: pattern } of reads) {
        if (types.includes('TABLE')) {
          for (const row of await show('TABLES', pattern, scope)) {
            add(row, 'TABLE', { ...(row['rows'] != null ? { rowCountEstimate: Number(row['rows']) } : {}), ...commentOf(row) });
          }
        }
        if (types.includes('VIEW')) {
          for (const row of await show('TERSE VIEWS', pattern, scope)) add(row, 'VIEW', {});
        }
      }
      return {
        items: [...found.values()].sort(bySearchOrder),
        next: null,
        ...(truncated ? { truncated: 'too_many_matches' as const } : { total: found.size }),
      };
    });
  }

  /**
   * The tables and views that have one of the names (#1343). SHOW takes one
   * LIKE pattern, so 500 names would be a thousand statements: instead every
   * table and every view is listed in the short form, two statements, and the
   * names are compared here. When a kind has 10,000 or more, the first
   * `MAX_NAMES_ONE_BY_ONE` names are also looked up one by one, a statement
   * each; what the others have beyond the listing is missing, and that is
   * `truncated`. At most 2 + 2 × 50 statements.
   *
   * NOT VERIFIED on a real account, as `searchTables`.
   */
  private async findNamed(
    params: ConnectionParams,
    { names, database, types = ['TABLE', 'VIEW'] }: TableSearch & { names: readonly string[] },
    session?: WarehouseSession,
  ): Promise<TableSearchResult> {
    const scope = database === undefined ? 'ACCOUNT' : `DATABASE ${quoteIdentifier(database, { database })}`;
    const wanted = new Set(names.map((name) => name.toLowerCase()));

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      const found = new Map<string, TableInfo>();
      let truncated = false;
      /** Whether the statement gave all there is. */
      const show = async (type: TableInfo['type'], like?: string): Promise<boolean> => {
        const what = type === 'TABLE' ? 'TABLES' : 'VIEWS';
        const { rows } = await this.exec(connection, `SHOW TERSE ${what}${like ? ` LIKE ${like}` : ''} IN ${scope} LIMIT ${SNOWFLAKE_SHOW_LIMIT}`);
        for (const row of rows) {
          const at = { database: row['database_name'] as string, schema: row['schema_name'] as string, name: row['name'] as string };
          if (at.schema === 'INFORMATION_SCHEMA' || (database === undefined && at.database === SNOWFLAKE_DATABASE)) continue;
          if (!wanted.has(at.name.toLowerCase())) continue;
          const id = JSON.stringify([at.database, at.schema, at.name]);
          if (!found.has(id)) found.set(id, { ...at, type });
        }
        return rows.length < SNOWFLAKE_SHOW_LIMIT;
      };
      const single = [...wanted].slice(0, MAX_NAMES_ONE_BY_ONE);
      for (const type of types) {
        if (await show(type)) continue;
        if (wanted.size > single.length) truncated = true;
        for (let i = 0; i < single.length; i += NAMES_AT_A_TIME) {
          const complete = await Promise.all(single.slice(i, i + NAMES_AT_A_TIME).map((name) => show(type, showPattern(name, false))));
          if (complete.includes(false)) truncated = true;
        }
      }
      return {
        items: [...found.values()].sort(bySearchOrder),
        next: null,
        ...(truncated ? { truncated: 'too_many_matches' as const } : { total: found.size }),
      };
    });
  }

  /**
   * The tables and views of each schema of a database (#1342). Two SHOW
   * commands, which need no running warehouse, count up to 10,000 of each; a
   * larger database is counted in INFORMATION_SCHEMA, which needs one.
   * NOT VERIFIED on a real account, as `searchTables`.
   */
  async countTables(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaTableCounts> {
    const target = quoteIdentifier(database, { database });
    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      const counts = new Map<string, number>();
      for (const what of ['TABLES', 'VIEWS']) {
        const { rows } = await this.exec(connection, `SHOW TERSE ${what} IN DATABASE ${target} LIMIT ${SNOWFLAKE_SHOW_LIMIT}`);
        if (rows.length >= SNOWFLAKE_SHOW_LIMIT) return this.countInInformationSchema(connection, target);
        for (const row of rows) {
          const schema = row['schema_name'] as string;
          if (schema !== 'INFORMATION_SCHEMA') counts.set(schema, (counts.get(schema) ?? 0) + 1);
        }
      }
      return { schemas: [...counts].map(([schema, tables]) => ({ schema, tables })) };
    });
  }

  private async countInInformationSchema(connection: SnowflakeConnection, database: string): Promise<SchemaTableCounts> {
    try {
      const { rows } = await this.exec(
        connection,
        `SELECT t.TABLE_SCHEMA AS "schema", COUNT(*) AS "tables"
         FROM ${database}.INFORMATION_SCHEMA.TABLES t
         WHERE t.TABLE_SCHEMA <> 'INFORMATION_SCHEMA'
         GROUP BY t.TABLE_SCHEMA`,
      );
      return { schemas: rows.map((row) => ({ schema: row['schema'] as string, tables: Number(row['tables']) })) };
    } catch (error) {
      if (isWithoutWarehouse(error)) return { schemas: null, reason: 'no_warehouse' };
      throw error;
    }
  }

  /**
   * The views of some schemas with their `CREATE VIEW` statement (#1347), from
   * INFORMATION_SCHEMA, which needs a running warehouse. It leaves the
   * statement of a view out for a role that does not own it.
   * NOT VERIFIED on a real account, as `searchTables`.
   */
  async listViewDefinitions(
    params: ConnectionParams,
    database: string,
    schemas: readonly string[],
    limit: number,
    session?: WarehouseSession,
  ): Promise<ViewDefinitionsResult> {
    if (schemas.length === 0) return { views: [], unreadable: 0, leftOut: 0 };
    const from = `FROM ${quoteIdentifier(database, { database })}.INFORMATION_SCHEMA.VIEWS v WHERE v.TABLE_SCHEMA IN (${schemas.map(() => '?').join(', ')})`;
    const hidden = `(v.VIEW_DEFINITION IS NULL OR v.VIEW_DEFINITION = '')`;
    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      try {
        const { rows: counts } = await this.exec(connection, `SELECT COUNT(*) AS "total", COUNT_IF(${hidden}) AS "unreadable" ${from}`, [...schemas]);
        const unreadable = Number(counts[0]?.['unreadable'] ?? 0);
        const readable = Number(counts[0]?.['total'] ?? 0) - unreadable;
        const { rows } =
          readable > 0 && limit > 0
            ? await this.exec(
                connection,
                `SELECT v.TABLE_SCHEMA AS "schema", v.TABLE_NAME AS "name", v.VIEW_DEFINITION AS "definition"
                 ${from} AND NOT ${hidden}
                 ORDER BY v.TABLE_SCHEMA, v.TABLE_NAME
                 LIMIT ${Math.trunc(limit)}`,
                [...schemas],
              )
            : { rows: [] };
        return {
          views: rows.map((row) => ({ schema: row['schema'] as string, name: row['name'] as string, definition: row['definition'] as string })),
          unreadable,
          leftOut: Math.max(0, readable - rows.length),
        };
      } catch (error) {
        if (isWithoutWarehouse(error)) return { views: null, reason: 'no_warehouse' };
        throw error;
      }
    });
  }

  async listColumns(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    session?: WarehouseSession,
  ): Promise<ColumnInfo[]> {
    const from = quoteAddress({ database, schema, table });
    const catalog = quoteIdentifier(database, { database });

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      // Fetch column metadata from INFORMATION_SCHEMA
      const { rows: colRows } = await this.exec(
        connection,
        `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_TYPE AS NATIVE_TYPE,
                c.IS_NULLABLE, c.COLUMN_DEFAULT, c.CHARACTER_MAXIMUM_LENGTH,
                c.NUMERIC_PRECISION, c.NUMERIC_SCALE, c.COMMENT
         FROM ${catalog}.INFORMATION_SCHEMA.COLUMNS c
         WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME = ?
         ORDER BY c.ORDINAL_POSITION`,
        [schema, table],
      );

      // Fetch primary key columns via SHOW PRIMARY KEYS
      const { rows: pkRows } = await this.exec(
        connection,
        `SHOW PRIMARY KEYS IN TABLE ${from}`,
      );
      // SHOW PRIMARY KEYS returns rows with lowercase 'column_name' property
      const pkColumns = new Set<string>(
        pkRows.map((row) => (row['column_name'] as string).toUpperCase()),
      );

      return colRows.map((row) => {
        const columnName = row['COLUMN_NAME'] as string;
        return {
          name: columnName,
          dataType: row['DATA_TYPE'] as string,
          nativeType: row['NATIVE_TYPE'] as string,
          isNullable: row['IS_NULLABLE'] === 'YES',
          isPrimaryKey: pkColumns.has(columnName.toUpperCase()),
          defaultValue: row['COLUMN_DEFAULT'] as string | undefined,
          maxLength:
            row['CHARACTER_MAXIMUM_LENGTH'] != null
              ? Number(row['CHARACTER_MAXIMUM_LENGTH'])
              : undefined,
          numericPrecision:
            row['NUMERIC_PRECISION'] != null
              ? Number(row['NUMERIC_PRECISION'])
              : undefined,
          numericScale:
            row['NUMERIC_SCALE'] != null ? Number(row['NUMERIC_SCALE']) : undefined,
          comment: row['COMMENT'] as string | undefined,
        };
      });
    });
  }

  /**
   * The view and the names of `listColumns`. The primary key is not read:
   * `SHOW PRIMARY KEYS` over a schema can leave rows out without saying so.
   */
  async listColumnsOfTables(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
    session?: WarehouseSession,
  ): Promise<TableColumn[]> {
    if (tables.length === 0) return [];
    // Refuses a name that cannot be quoted before anything connects
    quoteAddress({ database, schema });
    const catalog = quoteIdentifier(database, { database });

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      const { rows } = await this.exec(
        connection,
        `SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE
         FROM ${catalog}.INFORMATION_SCHEMA.COLUMNS c
         WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME IN (${tables.map(() => '?').join(', ')})
         ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`,
        [schema, ...tables],
      );
      return rows.map((row) => ({
        table: row['TABLE_NAME'] as string,
        name: row['COLUMN_NAME'] as string,
        dataType: row['DATA_TYPE'] as string,
      }));
    });
  }

  async listForeignKeys(
    params: ConnectionParams,
    database: string,
    schema: string,
    session?: WarehouseSession,
  ): Promise<ForeignKeyInfo[]> {
    const target = quoteAddress({ database, schema });

    return this.onConnection(session, () => this.createConnection(params, database), async (connection) => {
      const { rows } = await this.exec(
        connection,
        `SHOW IMPORTED KEYS IN SCHEMA ${target}`,
      );

      // Group by fk_name — SHOW IMPORTED KEYS returns one row per column pair
      const grouped = new Map<string, ForeignKeyInfo>();

      for (const row of rows) {
        const constraintName = row['fk_name'] as string;
        if (!grouped.has(constraintName)) {
          grouped.set(constraintName, {
            constraintName,
            fromSchema: row['fk_schema_name'] as string,
            fromTable: row['fk_table_name'] as string,
            fromColumns: [],
            toSchema: row['pk_schema_name'] as string,
            toTable: row['pk_table_name'] as string,
            toColumns: [],
          });
        }
        const entry = grouped.get(constraintName)!;
        entry.fromColumns.push(row['fk_column_name'] as string);
        entry.toColumns.push(row['pk_column_name'] as string);
      }

      return Array.from(grouped.values());
    });
  }

  async getSampleData(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    limit = 5,
  ): Promise<SampleDataResult> {
    const from = quoteAddress({ database, schema, table });

    const connection = await this.createConnection(params, database);
    try {
      const { columns, rows } = await this.exec(
        connection,
        `SELECT * FROM ${from} LIMIT ${limit}`,
      );

      const rowArrays = rows.map((row) => columns.map((col) => row[col]));
      return { columns, rows: rowArrays };
    } finally {
      this.destroyConnection(connection);
    }
  }

  async getColumnStats(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    column: string,
  ): Promise<ColumnStatsResult> {
    const from = quoteAddress({ database, schema, table });
    const col = quoteIdentifier(column, { database, schema, table });

    const connection = await this.createConnection(params, database);
    try {
      const { rows: statsRows } = await this.exec(
        connection,
        `SELECT COUNT(DISTINCT ${col}) AS "distinctCount",
                COUNT(*) - COUNT(${col}) AS "nullCount",
                COUNT(*) AS "totalCount",
                MIN(${col})::VARCHAR AS "min",
                MAX(${col})::VARCHAR AS "max"
         FROM ${from}`,
      );

      const { rows: sampleRows } = await this.exec(
        connection,
        `SELECT DISTINCT ${col}::VARCHAR AS value
         FROM ${from}
         WHERE ${col} IS NOT NULL
         LIMIT 10`,
      );

      const stats = statsRows[0];
      const sampleValues = sampleRows.map((row) => row['value']);

      return {
        distinctCount: parseInt(stats['distinctCount'] as string, 10),
        nullCount: parseInt(stats['nullCount'] as string, 10),
        totalCount: parseInt(stats['totalCount'] as string, 10),
        sampleValues,
        min: stats['min'],
        max: stats['max'],
      };
    } finally {
      this.destroyConnection(connection);
    }
  }

  /** Unique constraints are not read for this engine yet (SMQ.6): none. */
  async listUniqueConstraints(_params: ConnectionParams, _database: string, _schema: string, _table: string): Promise<string[][]> {
    return [];
  }

  /** Table comments are not read for this engine yet (SMQ.6): always null. */
  async getTableComment(_params: ConnectionParams, _database: string, _schema: string, _table: string): Promise<string | null> {
    return null;
  }

  async getColumnValueOverlap(
    params: ConnectionParams,
    database: string,
    childSchema: string,
    childTable: string,
    childColumn: string,
    parentSchema: string,
    parentTable: string,
    parentColumn: string,
    sampleSize = 1000,
  ): Promise<ColumnValueOverlapResult> {
    const child = { database, schema: childSchema, table: childTable };
    const parent = { database, schema: parentSchema, table: parentTable };
    const childFrom = quoteAddress(child);
    const childCol = quoteIdentifier(childColumn, child);
    const parentFrom = quoteAddress(parent);
    const parentCol = quoteIdentifier(parentColumn, parent);

    const connection = await this.createConnection(params, database);
    try {
      const { rows } = await this.exec(
        connection,
        `WITH child_sample AS (
           SELECT ${childCol} AS val
           FROM ${childFrom}
           LIMIT ${sampleSize}
         ),
         child_stats AS (
           SELECT
             COUNT(DISTINCT val) AS distinct_count,
             SUM(CASE WHEN val IS NULL THEN 1 ELSE 0 END) AS null_count,
             COUNT(*) AS total_count
           FROM child_sample
         ),
         child_vals AS (
           SELECT DISTINCT val::VARCHAR AS val
           FROM child_sample
           WHERE val IS NOT NULL
         ),
         parent_vals AS (
           SELECT DISTINCT ${parentCol}::VARCHAR AS val
           FROM ${parentFrom}
           WHERE ${parentCol} IS NOT NULL
           LIMIT ${sampleSize}
         )
         SELECT
           cs.distinct_count AS "childDistinctCount",
           cs.null_count AS "childNullCount",
           cs.total_count AS "childSampleSize",
           (SELECT COUNT(*) FROM parent_vals) AS "parentDistinctCount",
           (SELECT COUNT(*) FROM child_vals c INNER JOIN parent_vals p ON c.val = p.val) AS "overlapCount"
         FROM child_stats cs`,
      );

      const row = rows[0];
      const childDistinctCount = parseInt(row['childDistinctCount'] as string, 10);
      const childNullCount = parseInt(row['childNullCount'] as string, 10);
      const childSampleSize = parseInt(row['childSampleSize'] as string, 10);
      const parentDistinctCount = parseInt(row['parentDistinctCount'] as string, 10);
      const overlapCount = parseInt(row['overlapCount'] as string, 10);

      const overlapRatio = overlapCount / Math.max(childDistinctCount, 1);
      const nullRatio = childNullCount / Math.max(childSampleSize, 1);

      return {
        childDistinctCount,
        childNullCount,
        childSampleSize,
        parentDistinctCount,
        overlapCount,
        overlapRatio,
        nullRatio,
      };
    } finally {
      this.destroyConnection(connection);
    }
  }

  async executeReadOnlyQuery(
    params: ConnectionParams,
    sql: string,
    maxRows = 100,
    options?: SessionOptions & StatementOptions,
  ): Promise<QueryResult> {
    // Layer 1 (application): exactly one read-only statement, before connecting.
    // Snowflake has no read-only session or transaction mode, so this and the
    // connection's role are the boundary (docs/specs/DATABASE-CONNECTIONS.md).
    validateReadOnly(sql, { dialect: 'snowflake' });
    const session = await this.openSession(params, options);
    try {
      return await session.query(sql, maxRows, options);
    } finally {
      await session.close();
    }
  }

  async validateQuery(params: ConnectionParams, sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'snowflake' });
    const session = await this.openSession(params);
    try {
      return await session.validate(sql);
    } finally {
      await session.close();
    }
  }

  // ==========================================
  // Query history (#1349). NOT VERIFIED on a real account
  // ==========================================

  async queryHistoryAccess(params: ConnectionParams, options: QueryHistoryOptions): Promise<QueryHistoryAccess> {
    return this.onHistory(params, options, async (first) => {
      try {
        await first(accountProbe());
        return { access: 'yes', source: 'account', windowDays: ACCOUNT_HISTORY_DAYS, settleMs: ACCOUNT_HISTORY_SETTLE_MS };
      } catch (error) {
        if (classifyWarehouseError(error).class !== 'permission') throw error;
      }
      if (!params.databaseName) return { access: 'needs_permission' };
      // The function answers any role, with its own statements: only those of others show that it may see them
      const until = Date.now();
      const window: QueryHistoryWindow = { source: 'recent', since: new Date(until - RECENT_HISTORY_DAYS * 86_400_000), until: new Date(until), databases: [], excludeLogins: [] };
      try {
        const row = await first(recentCount(params.databaseName, window, params.username));
        if (Number(row?.['queries'] ?? 0) === 0) return { access: 'needs_permission' };
        return { access: 'yes', source: 'recent', windowDays: RECENT_HISTORY_DAYS, settleMs: RECENT_HISTORY_SETTLE_MS };
      } catch (error) {
        if (classifyWarehouseError(error).class !== 'permission') throw error;
        return { access: 'needs_permission' };
      }
    });
  }

  async countQueryHistory(params: ConnectionParams, window: QueryHistoryWindow, options: QueryHistoryOptions): Promise<QueryHistoryCount> {
    const statement = window.source === 'account' ? accountCount(window, params.username) : recentCount(historyDatabase(params, window), window, params.username);
    const row = await this.onHistory(params, options, (first) => first(statement));
    return {
      queries: Number(row?.['queries'] ?? 0),
      people: Number(row?.['people'] ?? 0),
      isExact: window.source === 'account' || Number(row?.['seen'] ?? 0) < RECENT_HISTORY_CALL_LIMIT,
    };
  }

  /**
   * One statement per call of `account`, whose result is streamed: every page
   * is of the same moment, and none is sorted again. `recent` is called again
   * for what is older than its last answer when that was cut at its limit.
   */
  async *readQueryHistory(params: ConnectionParams, request: QueryHistoryRequest, options: QueryHistoryOptions): AsyncGenerator<QueryHistoryStatement[], void, undefined> {
    const { signal, timeoutMs } = options;
    const { since, limit, maxTextLength, maxCharacters } = request;
    const endsAt = Date.now() + timeoutMs;
    const hash = loginHasher();
    const session = await this.openHistorySession(params, options);
    const goOn = cancelOnAbort(session, signal);
    let page: QueryHistoryStatement[] = [];
    let read = 0;
    let characters = 0;
    let isDone = false;
    try {
      let until = request.until.getTime();
      while (!isDone) {
        signal?.throwIfAborted();
        const isAccount = request.source === 'account';
        const { sql, binds } = isAccount
          ? accountRead(request, params.username, limit, maxTextLength)
          : recentRead(historyDatabase(params, request), request, params.username, until, maxTextLength);
        let seen = 0;
        let oldest = until;
        // Of the oldest millisecond of a full answer some statements can be missing: the next call has them all
        let held: QueryHistoryStatement[] = [];
        for await (const row of session.streamRows(sql, binds, isAccount ? limit : RECENT_HISTORY_CALL_LIMIT)) {
          signal?.throwIfAborted();
          if (Date.now() >= endsAt) {
            isDone = true;
            break;
          }
          seen++;
          const endedAt = Number(row['endedAt']);
          // Whether the function takes the end of its range as part of it is not documented
          if (endedAt >= until || endedAt < since.getTime()) continue;
          if (endedAt < oldest) {
            page.push(...held);
            held = [];
            oldest = endedAt;
          }
          if (row['wanted'] === true) {
            const statement = historyStatement(row, hash);
            characters += statement.text?.length ?? 0;
            if (characters > maxCharacters) {
              isDone = true;
              break;
            }
            held.push(statement);
            if (++read >= limit) {
              isDone = true;
              break;
            }
          }
          if (page.length >= HISTORY_PAGE) {
            yield page;
            page = [];
          }
        }
        if (!isDone && !isAccount && seen >= RECENT_HISTORY_CALL_LIMIT && oldest + 1 < until) {
          read -= held.length;
          until = oldest + 1;
        } else {
          page.push(...held);
          isDone = true;
        }
      }
      if (page.length > 0) yield page;
    } catch (error) {
      signal?.throwIfAborted();
      if (isWithoutWarehouse(error)) throw new NoWarehouseError();
      throw error;
    } finally {
      goOn();
      await session.close();
    }
  }

  queryHistoryGrant(params: ConnectionParams): string {
    return historyGrant((params.options?.role as string | undefined)?.trim() || undefined);
  }

  /** A session that is open for the history alone; aborted, it is closed again. */
  private async openHistorySession(params: ConnectionParams, { signal, timeoutMs }: QueryHistoryOptions): Promise<SnowflakeSession> {
    signal?.throwIfAborted();
    const session = await this.openSession(params, { statementTimeoutMs: timeoutMs });
    if (signal?.aborted) {
      await session.close();
      signal.throwIfAborted();
    }
    return session as SnowflakeSession;
  }

  /** Runs statements that answer with one row. */
  private async onHistory<T>(
    params: ConnectionParams,
    options: QueryHistoryOptions,
    work: (first: (statement: HistoryStatement) => Promise<Record<string, unknown> | undefined>) => Promise<T>,
  ): Promise<T> {
    const { signal, timeoutMs } = options;
    const session = await this.openHistorySession(params, options);
    const late = AbortSignal.timeout(timeoutMs);
    const goOn = cancelOnAbort(session, signal ? AbortSignal.any([signal, late]) : late);
    try {
      return await work(async ({ sql, binds }) => {
        for await (const row of session.streamRows(sql, binds, 1)) return row;
        return undefined;
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (late.aborted) throw new Error('Reading the query history timed out');
      if (isWithoutWarehouse(error)) throw new NoWarehouseError();
      throw error;
    } finally {
      goOn();
      await session.close();
    }
  }

  async openSession(params: ConnectionParams, options: SessionOptions = {}): Promise<WarehouseSession> {
    const connection = await this.createConnection(params);
    const asked = options.statementTimeoutMs;
    const seconds =
      typeof asked === 'number' && Number.isFinite(asked)
        ? Math.min(3600, Math.max(1, Math.ceil(asked / 1000)))
        : SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS;
    const session = new SnowflakeSession(connection, seconds);
    try {
      await session.setUp();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }
}

/**
 * A reusable Snowflake session for agent SQL.
 *
 * The statement timeout is set once for the session (the read-only validator
 * rejects ALTER, so a statement cannot change it), and every agent statement
 * is sent with MULTI_STATEMENT_COUNT = 1 so Snowflake itself refuses a second
 * statement (DA2.3).
 *
 * Row cap (DA2.11): the result is consumed as a stream (`streamResult`) and
 * only rows 0..maxRows are read, so the driver never downloads more than
 * `maxRows + 1` rows of the result. The statement is not rewritten, so the
 * user's ORDER BY and LIMIT keep their meaning.
 */
export class SnowflakeSession implements WarehouseSession {
  private closed = false;

  constructor(
    private readonly connection: SnowflakeConnection,
    private readonly timeoutSeconds: number = SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS,
  ) {}

  /** For the catalog statements of `SnowflakeDriver` only; agent SQL goes through `query`. */
  get catalogConnection(): SnowflakeConnection {
    return this.connection;
  }

  async setUp(): Promise<void> {
    await this.run(`ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = ${this.timeoutSeconds}`);
  }

  /**
   * The result columns of a statement with Snowflake's column types (`text`,
   * `fixed`, `timestamp_ntz`), read from the statement's metadata (#669). The
   * caller passes a statement that returns no row; no row is read. A column
   * whose type the SDK does not give is `unknown`. Snowflake does not say
   * which table a column comes from.
   */
  async describe(sql: string): Promise<QueryColumn[]> {
    validateReadOnly(sql, { dialect: 'snowflake' });
    const stmt = await new Promise<SnowflakeStatement>((resolve, reject) => {
      execute(this.connection, {
        sqlText: sql,
        parameters: { MULTI_STATEMENT_COUNT: 1 },
        streamResult: true,
        complete: (err, statement) => (err ? reject(err) : resolve(statement)),
      });
    });
    return stmt.getColumns().map((col) => {
      const type = typeof col.getType === 'function' ? col.getType() : undefined;
      return { name: col.getName(), dataType: typeof type === 'string' && type ? type.toLowerCase() : 'unknown' };
    });
  }

  async query(sql: string, maxRows: number, options?: StatementOptions): Promise<QueryResult> {
    validateReadOnly(sql, { dialect: 'snowflake' });
    const cap = Math.max(0, Math.floor(maxRows));
    // A parameter of this statement only (#847); whole seconds, and 0 would mean no limit
    const seconds = options?.timeoutMs === undefined ? Infinity : Math.max(1, Math.ceil(options.timeoutMs / 1000));

    const { stmt, buffered } = await new Promise<{
      stmt: SnowflakeStatement;
      buffered: Record<string, unknown>[] | undefined;
    }>((resolve, reject) => {
      execute(this.connection, {
        sqlText: sql,
        parameters: { MULTI_STATEMENT_COUNT: 1, ...(seconds < this.timeoutSeconds ? { STATEMENT_TIMEOUT_IN_SECONDS: seconds } : {}) },
        streamResult: true,
        complete: (err, statement, rows) => (err ? reject(err) : resolve({ stmt: statement, buffered: rows })),
      });
    });

    const columns = stmt.getColumns().map((col) => col.getName());
    const total = typeof stmt.getNumRows === 'function' ? stmt.getNumRows() : undefined;
    let rawRows: Record<string, unknown>[];
    if (typeof stmt.streamRows === 'function') {
      rawRows = total === 0 ? [] : await readCappedRows(stmt, cap + 1, total);
    } else {
      // A statement without a row stream (older SDKs) delivers its rows in the callback.
      rawRows = (buffered ?? []).slice(0, cap + 1);
    }

    const truncated = rawRows.length > cap || (total !== undefined && total > cap);
    const rows = rawRows.slice(0, cap).map((row) => columns.map((col) => row[col]));
    return { columns, rows, rowCount: rows.length, truncated };
  }

  /**
   * The rows of a statement of `snowflake-query-history.ts`, one by one as
   * they arrive, at most `maxRows`. Checked as read-only like agent SQL; what
   * a person typed is a bind.
   */
  async *streamRows(sql: string, binds: string[], maxRows: number): AsyncGenerator<Record<string, unknown>, void, undefined> {
    validateReadOnly(sql, { dialect: 'snowflake' });
    const { stmt, buffered } = await new Promise<{ stmt: SnowflakeStatement; buffered: Record<string, unknown>[] | undefined }>((resolve, reject) => {
      execute(this.connection, {
        sqlText: sql,
        ...(binds.length > 0 ? { binds } : {}),
        parameters: { MULTI_STATEMENT_COUNT: 1 },
        streamResult: true,
        complete: (err, statement, rows) => (err ? reject(err) : resolve({ stmt: statement, buffered: rows })),
      });
    });
    const total = typeof stmt.getNumRows === 'function' ? stmt.getNumRows() : undefined;
    const last = Math.min(maxRows, total ?? maxRows) - 1;
    if (last < 0) return;
    // Leaving the loop early destroys the stream
    const rows = typeof stmt.streamRows === 'function' ? (stmt.streamRows({ start: 0, end: last }) as AsyncIterable<unknown>) : (buffered ?? []).slice(0, last + 1);
    for await (const row of rows) yield row as Record<string, unknown>;
  }

  async validate(sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'snowflake' });
    if (!isDryRunnable(sql)) return { ok: true, skipped: true };
    try {
      // EXPLAIN compiles the statement and returns its plan without running it.
      await this.run(`EXPLAIN USING TEXT\n${sql}\n`, { MULTI_STATEMENT_COUNT: 1 });
      return { ok: true };
    } catch (error) {
      if (this.closed) throw error;
      return validationFailure(error);
    }
  }

  async isAlive(): Promise<boolean> {
    if (this.closed) return false;
    try {
      if (typeof this.connection.isValidAsync === 'function') {
        return await this.connection.isValidAsync();
      }
      if (typeof this.connection.isUp === 'function') return this.connection.isUp();
      await this.run('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    budgetStops.get(this.connection)?.();
    await new Promise<void>((resolve) => {
      try {
        this.connection.destroy(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  async cancel(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await stopConnection(this.connection);
  }

  private run(sqlText: string, parameters?: Record<string, unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      execute(this.connection, {
        sqlText,
        ...(parameters ? { parameters } : {}),
        complete: (err) => (err ? reject(err) : resolve()),
      });
    });
  }
}

/**
 * Reads at most `limit` rows from a streamed Snowflake result and stops the
 * stream as soon as the limit is reached.
 */
function readCappedRows(
  stmt: SnowflakeStatement,
  limit: number,
  total: number | undefined,
): Promise<Record<string, unknown>[]> {
  if (typeof stmt.streamRows !== 'function' || limit <= 0) return Promise.resolve([]);
  const end = (total !== undefined ? Math.min(limit, total) : limit) - 1; // inclusive
  const stream = stmt.streamRows({ start: 0, end });
  const rows: Record<string, unknown>[] = [];

  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(rows);
    };
    stream.on('data', (row: Record<string, unknown>) => {
      if (done) return;
      rows.push(row);
      if (rows.length >= limit) {
        finish();
        stream.destroy?.();
      }
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', (err: Error) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

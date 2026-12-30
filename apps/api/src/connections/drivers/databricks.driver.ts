import { onBudgetEnd, requestBudgetSignal, throwIfBudgetEnded } from '../../common/request-budget';
import {
  ColumnInfo,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  DiscoveryDriver,
  ForeignKeyInfo,
  QueryColumn,
  QueryResult,
  QueryValidationResult,
  SampleDataResult,
  SchemaInfo,
  SchemaTableCounts,
  SessionOptions,
  StatementOptions,
  TableColumn,
  TableInfo,
  TableSearch,
  TableSearchResult,
  WarehouseSession,
} from './driver.interface';
import { isDryRunnable, quoteBacktickAddress, quoteBacktickIdentifier, validationFailure } from './query-helpers';
import { validateReadOnly } from './read-only-sql';
import { NoWarehouseError, UnityCatalogRequiredError } from './warehouse-error';

/** What this driver uses of the SDK (`@databricks/sql`): a test gives a fake of it. */
export type DatabricksOperation = {
  fetchChunk(options: { maxRows: number }): Promise<object[]>;
  hasMoreRows(): Promise<boolean>;
  /** Waits for the statement; null for one without a result set. */
  getSchema(): Promise<{
    columns: Array<{ columnName: string; position?: number; typeDesc?: { types?: Array<{ primitiveEntry?: { type?: number } }> } }>;
  } | null>;
  cancel(): Promise<unknown>;
  close(): Promise<unknown>;
};

export type DatabricksSqlSession = {
  executeStatement(
    sql: string,
    options?: { maxRows?: number; queryTimeout?: number; useCloudFetch?: boolean; ordinalParameters?: string[] },
  ): Promise<DatabricksOperation>;
  close(): Promise<unknown>;
};

export type DatabricksClient = {
  connect(options: Record<string, unknown>): Promise<unknown>;
  openSession(request?: { initialCatalog?: string }): Promise<DatabricksSqlSession>;
  close(): Promise<unknown>;
};

/** Statement timeout for agent SQL, in seconds. */
export const DATABRICKS_STATEMENT_TIMEOUT_SECONDS = 30;

/** How long Databricks may take to open a session, and to confirm that a statement was cancelled. */
const DATABRICKS_CONNECT_TIMEOUT_MS = 15_000;
const DATABRICKS_CANCEL_TIMEOUT_MS = 5000;

/** Databricks' own catalogs, which no listing offers. */
const OWN_CATALOGS = ['system', '__databricks_internal'];

/** The views of every catalog at once. */
const ALL_CATALOGS = 'system.information_schema';

/** The catalogs of the metastore of a workspace, which have no `information_schema`. */
const HIVE_CATALOGS = ['hive_metastore', 'spark_catalog'];

/** Rows read of a statement of this class; a catalog listing has no other limit. */
const NO_ROW_CAP = Number.MAX_SAFE_INTEGER;
const ROWS_PER_CHUNK = 10_000;

/** The SDK's type numbers (`TTypeId`) as Databricks SQL names the types. */
const TYPE_NAMES: Readonly<Record<number, string>> = {
  0: 'boolean',
  1: 'tinyint',
  2: 'smallint',
  3: 'int',
  4: 'bigint',
  5: 'float',
  6: 'double',
  7: 'string',
  8: 'timestamp',
  9: 'binary',
  10: 'array',
  11: 'map',
  12: 'struct',
  15: 'decimal',
  16: 'void',
  17: 'date',
  18: 'varchar',
  19: 'char',
  20: 'interval',
  21: 'interval',
};

/** `DATA_TYPE` of the catalog, where it is not the name SQL uses. */
const CATALOG_TYPE_NAMES: Readonly<Record<string, string>> = { byte: 'tinyint', short: 'smallint', integer: 'int', long: 'bigint' };

type Row = Record<string, unknown>;

/** An error of the SDK as an `Error` with the SQLSTATE as its `code`, which `warehouse-error.ts` reads. */
export class DatabricksError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DatabricksError';
  }
}

/**
 * The SDK rejects with several kinds of error: a failed statement keeps its
 * SQLSTATE in the response of the server, a refused request only an HTTP
 * status, and one kind is no `Error` at all.
 */
export function databricksError(error: unknown): Error {
  if (error instanceof DatabricksError || error instanceof NoWarehouseError || error instanceof UnityCatalogRequiredError) return error;
  const { message, errorCode, statusCode, response } = (error ?? {}) as {
    message?: unknown;
    errorCode?: unknown;
    statusCode?: unknown;
    response?: { sqlState?: unknown; displayMessage?: unknown; errorMessage?: unknown };
  };
  const said = [message, response?.displayMessage, response?.errorMessage].find((m): m is string => typeof m === 'string' && m !== '');
  const text = said ?? 'Databricks gave no reason';
  if (errorCode === 'TIMEOUT') return new DatabricksError(text, '57014');
  if (typeof response?.sqlState === 'string' && response.sqlState !== '') return new DatabricksError(text, response.sqlState);
  // After the SQLSTATE: the message of a refused statement quotes the statement
  if (isWarehouseStopped(text)) return new NoWarehouseError();
  // The token or the client secret was refused
  if (statusCode === 401 || statusCode === 403) return new DatabricksError(text, '28000');
  // Spark writes it at the end of the message too
  const written = /SQLSTATE: ([0-9A-Z]{5})\b/.exec(text)?.[1];
  if (written) return new DatabricksError(text, written);
  return error instanceof Error ? error : new DatabricksError(text);
}

/**
 * Whether the message says that the SQL warehouse does not run. A stopped one
 * starts with the first statement, so this is one that cannot start or is
 * being stopped. The texts are not documented: NOT VERIFIED.
 */
function isWarehouseStopped(message: string): boolean {
  return /\b(?:warehouse|endpoint)\b[^.\n]{0,120}\b(?:is |was |has been |currently )*(?:stopped|stopping|not running|deleted|(?:cannot|can't|could not) be started)\b/i.test(message);
}

/** The errors of a workspace without Unity Catalog, whatever the catalog a statement names. */
const NO_UNITY_CATALOG = /UC_NOT_ENABLED|Unity Catalog is not (?:enabled|supported)|REQUIRES_SINGLE_PART_NAMESPACE/i;
/** `system.information_schema` is part of every Unity Catalog metastore: where it is not found, there is none. */
const NOT_FOUND = /NO_SUCH_CATALOG|CATALOG_NOT_FOUND|SCHEMA_NOT_FOUND|TABLE_OR_VIEW_NOT_FOUND|\bcatalog\b.{0,20}\bnot found/i;

/** Never waits longer than the limit; what comes after it is ignored. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    const done = (value?: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    work.then(done, () => done());
  });
}

/**
 * A client with one session, and the statement that runs on it. The server
 * gives the handle of a statement before its result, so a statement can be
 * cancelled from then on; one whose handle is still on its way is cancelled
 * when it comes.
 */
class DatabricksConnection {
  private operation?: DatabricksOperation;
  private stopped = false;
  private releaseBudget?: () => void;

  constructor(
    private readonly client: DatabricksClient,
    private readonly session: DatabricksSqlSession,
  ) {
    // A statement of a request that ran out of time is cancelled in Databricks too (#828)
    this.releaseBudget = onBudgetEnd(() => void this.close()) ?? undefined;
  }

  /**
   * Sends one statement and gives its result to `read`. The SDK sends one
   * statement per call, and Databricks refuses a text with two.
   */
  async run<T>(
    sql: string,
    options: { maxRows: number; seconds?: number; parameters?: string[]; timeoutMs?: number },
    read: (operation: DatabricksOperation) => Promise<T>,
  ): Promise<T> {
    if (this.stopped) throw new Error('connection closed: the session was closed');
    let operation: DatabricksOperation | undefined;
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const work = async () => {
      const opened = await this.session.executeStatement(sql, {
        maxRows: Math.min(options.maxRows, ROWS_PER_CHUNK),
        // Files of a whole result are of no use to a capped read
        useCloudFetch: false,
        // Only a compute cluster reads it; a SQL warehouse has STATEMENT_TIMEOUT
        ...(options.seconds ? { queryTimeout: options.seconds } : {}),
        ...(options.parameters?.length ? { ordinalParameters: options.parameters } : {}),
      });
      operation = opened;
      if (this.stopped || late) {
        await within(opened.cancel(), DATABRICKS_CANCEL_TIMEOUT_MS);
        throw new Error('connection closed: the session was closed');
      }
      this.operation = opened;
      return read(opened);
    };
    try {
      if (options.timeoutMs === undefined) return await work();
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          reject(new DatabricksError('The statement ran longer than its time limit and was cancelled: timeout', '57014'));
        }, options.timeoutMs);
      });
      return await Promise.race([work(), limit]);
    } catch (error) {
      if (this.stopped) throw new Error('connection closed: the session was closed');
      if (late && operation) await within(operation.cancel(), DATABRICKS_CANCEL_TIMEOUT_MS);
      throw databricksError(error);
    } finally {
      clearTimeout(timer);
      if (this.operation === operation) this.operation = undefined;
      // Frees the result on the server; the rows that were not read are never sent
      if (operation && !late && !this.stopped) await within(operation.close(), DATABRICKS_CANCEL_TIMEOUT_MS);
    }
  }

  /** The columns and at most `maxRows` rows of a statement, as objects by column name. */
  async rows(
    sql: string,
    options: { maxRows?: number; seconds?: number; parameters?: string[]; timeoutMs?: number } = {},
  ): Promise<{ columns: string[]; rows: Row[] }> {
    const maxRows = options.maxRows ?? NO_ROW_CAP;
    return this.run(sql, { ...options, maxRows }, async (operation) => {
      const columns = await columnsOf(operation);
      const rows: Row[] = [];
      while (rows.length < maxRows) {
        const chunk = (await operation.fetchChunk({ maxRows: Math.min(maxRows - rows.length, ROWS_PER_CHUNK) })) as Row[];
        for (const row of chunk) rows.push(row);
        if (!(await operation.hasMoreRows())) break;
      }
      return { columns: columns.map((c) => c.name), rows: rows.slice(0, maxRows) };
    });
  }

  /**
   * Cancels a statement that still runs and closes the connection. Closing
   * alone can leave the statement running, and spending, until its time limit.
   * Never throws.
   */
  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.operation) await within(this.operation.cancel(), DATABRICKS_CANCEL_TIMEOUT_MS);
    this.releaseBudget?.();
    this.releaseBudget = undefined;
    await within(this.session.close(), DATABRICKS_CANCEL_TIMEOUT_MS);
    // Closes a session that is still open too
    await within(this.client.close(), DATABRICKS_CANCEL_TIMEOUT_MS);
  }
}

/** The result columns in their order, with their types. */
async function columnsOf(operation: DatabricksOperation): Promise<QueryColumn[]> {
  const schema = await operation.getSchema();
  return [...(schema?.columns ?? [])]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((c) => ({ name: c.columnName, dataType: TYPE_NAMES[c.typeDesc?.types?.[0]?.primitiveEntry?.type ?? -1] ?? 'unknown' }));
}

/** The type of a column as SQL names it: `decimal` for `decimal(18,2)`, `struct` for `struct<…>`. */
function typeNames(row: Row): { dataType: string; nativeType: string } {
  const full = typeof row['full_data_type'] === 'string' ? row['full_data_type'].trim() : '';
  const simple = String(row['data_type'] ?? '').trim().toLowerCase();
  const written = (full || simple).toLowerCase().split(/[(<]/, 1)[0].trim();
  const name = CATALOG_TYPE_NAMES[written] ?? written;
  return { dataType: name, nativeType: full || name };
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);
const numberOf = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

/** Views, materialized views and metric views; everything else is read as a table. */
const TYPE_IS_VIEW = "t.table_type LIKE '%VIEW%'";

/** The columns every listing of tables reads. */
const TABLE_COLUMNS = 't.table_catalog AS table_catalog, t.table_schema AS table_schema, t.table_name AS table_name, t.table_type AS table_type, t.comment AS comment';

function toTableInfo(row: Row, database?: string): TableInfo {
  const comment = textOf(row['comment']);
  return {
    name: row['table_name'] as string,
    schema: row['table_schema'] as string,
    database: database ?? (row['table_catalog'] as string),
    type: String(row['table_type'] ?? '').toUpperCase().includes('VIEW') ? 'VIEW' : 'TABLE',
    ...(comment ? { comment } : {}),
  };
}

/** A LIKE pattern that finds the text anywhere; `/` is the escape character of the statement, since a backslash also escapes in a literal. */
const containing = (text: string) => `%${text.replace(/[/%_]/g, '/$&')}%`;

/** Unity Catalog keeps the names of catalogs, schemas and tables in lower case, and advises to compare with them as they are. */
const stored = (name: string) => name.toLowerCase();

/** Where a search goes on: the name, catalog and schema of its last table. */
function readCursor(after: string): string[] {
  const parts: unknown = JSON.parse(after);
  if (!Array.isArray(parts) || parts.length !== 3 || !parts.every((p) => typeof p === 'string')) {
    throw new Error('Not a cursor of a table search');
  }
  return parts as string[];
}

/**
 * Databricks over Unity Catalog (SCE.10): a catalog is the database, a schema
 * the schema, so a table has the three-part name every dataset source holds.
 *
 * NOT VERIFIED on a real workspace: written from the Databricks documentation
 * and the source of `@databricks/sql` 1.12. That is why `index.ts` does not
 * offer it yet (`NOT_OFFERED`); `testConnection` is in use.
 *
 * Databricks has no read-only session or transaction mode, so the shared
 * validator (one read-only statement) and the grants of the token's owner or
 * service principal are the boundary (docs/specs/DATABASE-CONNECTIONS.md):
 * give it `USE CATALOG`, `USE SCHEMA` and `SELECT` only.
 *
 * Every catalog statement needs a running SQL warehouse, `information_schema`
 * included. A stopped one starts with the first statement, which can take
 * longer than a session may take to open here.
 */
export class DatabricksDriver implements DiscoveryDriver {
  // `system.information_schema` holds all catalogs, and a qualified view any other, whatever the catalog of the session
  readonly catalogReach = 'account';

  // ==========================================
  // Private helpers
  // ==========================================

  /** Dynamic import to handle cases where the package might not be available. */
  private async getDatabricks() {
    return import('@databricks/sql');
  }

  /** What `connect` takes, or what is missing. */
  private connectOptions(params: ConnectionParams): Record<string, unknown> {
    const path = params.options?.httpPath as string;
    if (!path) throw new Error('HTTP Path is required for Databricks connections');
    const authMethod = (params.options?.authMethod as string) || 'token';
    if (authMethod !== 'oauth_m2m') return { host: params.host, path, token: params.password || '' };
    const oauthClientId = params.options?.oauthClientId as string | undefined;
    if (!oauthClientId) throw new Error('OAuth Client ID is required for OAuth M2M authentication');
    return { authType: 'databricks-oauth', host: params.host, path, oauthClientId, oauthClientSecret: params.password || '' };
  }

  /** `catalog`: that of a name written without one. Statements built here write all three parts and need none. */
  private async createConnection(params: ConnectionParams, catalog?: string): Promise<DatabricksConnection> {
    throwIfBudgetEnded();
    const options = this.connectOptions(params);
    const { DBSQLClient } = await this.getDatabricks();
    const client = new DBSQLClient() as unknown as DatabricksClient;

    let timer: NodeJS.Timeout | undefined;
    let session: DatabricksSqlSession;
    const opening = (async () => {
      await client.connect(options);
      return client.openSession(catalog ? { initialCatalog: catalog } : {});
    })();
    try {
      // The SDK asks again for up to 15 minutes while a warehouse starts, and does not say that it waits:
      // a session that does not open in time is taken for a warehouse that does not run yet
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new NoWarehouseError('Connection timed out: the SQL warehouse did not answer. One that was stopped can take some minutes to start.')),
          DATABRICKS_CONNECT_TIMEOUT_MS,
        );
      });
      session = await Promise.race([opening, limit]);
    } catch (error) {
      // A session that opens after all is not left open
      void opening.then((late) => late.close()).catch(() => undefined).then(() => client.close()).catch(() => undefined);
      void client.close().catch(() => undefined);
      throw databricksError(error);
    } finally {
      clearTimeout(timer);
    }
    const connection = new DatabricksConnection(client, session);
    try {
      throwIfBudgetEnded();
    } catch (error) {
      void connection.close();
      throw error;
    }
    return connection;
  }

  /**
   * Runs catalog statements of this class, whose text no caller gives, on the
   * session of the pool or on a connection of their own.
   */
  private async onConnection<T>(
    params: ConnectionParams,
    session: WarehouseSession | undefined,
    work: (connection: DatabricksConnection) => Promise<T>,
  ): Promise<T> {
    if (session instanceof DatabricksSession) return work(session.catalogConnection);
    const connection = await this.createConnection(params);
    try {
      return await work(connection);
    } finally {
      await connection.close();
    }
  }

  /** Rows of a statement on an `information_schema`; without Unity Catalog there is none. */
  private async catalogRows(connection: DatabricksConnection, sql: string, parameters: string[] = []): Promise<Row[]> {
    try {
      return (await connection.rows(sql, { parameters })).rows;
    } catch (error) {
      const { message } = error as Error;
      if (NO_UNITY_CATALOG.test(message) || (sql.includes(ALL_CATALOGS) && NOT_FOUND.test(message))) throw new UnityCatalogRequiredError();
      throw error;
    }
  }

  /** The `information_schema` of one catalog. Refuses a name that cannot be quoted, and the metastore of a workspace, before anything connects. */
  private viewsOf(database: string): string {
    const catalog = quoteBacktickIdentifier(database, { database });
    if (HIVE_CATALOGS.includes(stored(database))) throw new UnityCatalogRequiredError();
    return `${catalog}.information_schema`;
  }

  // ==========================================
  // testConnection
  // ==========================================

  /**
   * When the budget of the request has ended, no statement is sent, and one
   * that was sent is cancelled.
   */
  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();

    try {
      const options = this.connectOptions(params);
      const { DBSQLClient } = await this.getDatabricks();
      const client = new DBSQLClient() as unknown as DatabricksClient;
      await client.connect(options);

      try {
        const session = await client.openSession();
        throwIfBudgetEnded();
        const queryOperation = await session.executeStatement('SELECT 1');
        if (requestBudgetSignal()?.aborted) await queryOperation.cancel();
        else await queryOperation.close();
        await session.close();
      } finally {
        // Closes a session that is still open too
        await client.close().catch(() => undefined);
      }

      const latencyMs = Date.now() - start;
      return { success: true, message: 'Connection successful', latencyMs };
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
    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(connection, `SELECT c.catalog_name AS catalog_name FROM ${ALL_CATALOGS}.catalogs c ORDER BY c.catalog_name`);
      return rows
        .map((row) => ({ name: row['catalog_name'] as string }))
        // No information_schema has the tables of the workspace's own metastore
        .filter(({ name }) => !OWN_CATALOGS.includes(name) && !HIVE_CATALOGS.includes(name));
    });
  }

  async listSchemas(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaInfo[]> {
    const views = this.viewsOf(database);
    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT s.schema_name AS schema_name FROM ${views}.schemata s WHERE s.schema_name <> 'information_schema' ORDER BY s.schema_name`,
      );
      return rows.map((row) => ({ name: row['schema_name'] as string, database }));
    });
  }

  /** The catalog has no row counts: `rowCountEstimate` is left out. */
  async listTables(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<TableInfo[]> {
    quoteBacktickAddress({ database, schema });
    const views = this.viewsOf(database);
    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT ${TABLE_COLUMNS} FROM ${views}.tables t WHERE t.table_schema = ? ORDER BY t.table_name`,
        [stored(schema)],
      );
      return rows.map((row) => toTableInfo(row, database));
    });
  }

  /**
   * One statement over all catalogs or one of them. Page by page: the names of
   * a page follow the last one of the page before, so nothing is skipped when a
   * table is added in between.
   */
  async searchTables(params: ConnectionParams, search: TableSearch, session?: WarehouseSession): Promise<TableSearchResult> {
    const { q, database, schema, types = ['TABLE', 'VIEW'], after } = search;
    const from = database === undefined ? ALL_CATALOGS : this.viewsOf(database);
    const where = ["t.table_schema <> 'information_schema'"];
    const parameters: string[] = [];
    if (database === undefined) where.push(`t.table_catalog NOT IN (${OWN_CATALOGS.map((c) => `'${c}'`).join(', ')})`);
    if (schema !== undefined) {
      where.push('t.table_schema = ?');
      parameters.push(stored(schema));
    }
    if (search.names) {
      // One parameter for all: no name holds a `/`
      where.push("array_contains(split(?, '/'), t.table_name)");
      parameters.push(search.names.filter((name) => !name.includes('/')).map(stored).join('/'));
    }
    if (types.length === 0) where.push('1 = 0');
    else if (!types.includes('TABLE')) where.push(TYPE_IS_VIEW);
    else if (!types.includes('VIEW')) where.push(`NOT (${TYPE_IS_VIEW})`);
    if (q) {
      const names = ['t.table_name', ...(schema === undefined ? ['t.table_schema'] : []), ...(database === undefined ? ['t.table_catalog'] : [])];
      where.push(`(${names.map((name) => `${name} ILIKE ? ESCAPE '/'`).join(' OR ')})`);
      parameters.push(...names.map(() => containing(q)));
    }
    // Counted before the page is cut, so every page carries the whole number
    const matches = `SELECT ${TABLE_COLUMNS}, COUNT(*) OVER () AS total FROM ${from}.tables t WHERE ${where.join(' AND ')}`;
    let page = '';
    if (after !== undefined) {
      const [name, catalog, inSchema] = readCursor(after);
      page = ' WHERE m.table_name > ? OR (m.table_name = ? AND (m.table_catalog > ? OR (m.table_catalog = ? AND m.table_schema > ?)))';
      parameters.push(name, name, catalog, catalog, inSchema);
    }
    const limit = Math.max(1, Math.floor(search.limit));
    const sql = `SELECT m.* FROM (${matches}) m${page} ORDER BY m.table_name, m.table_catalog, m.table_schema LIMIT ${limit + 1}`;

    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(connection, sql, parameters);
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items: items.map((row) => toTableInfo(row, database)),
        next: last && rows.length > limit ? JSON.stringify([last['table_name'], last['table_catalog'], last['table_schema']]) : null,
        // Without a row there is none to carry the count: nothing matches, or the pages before this one had it
        ...(last ? { total: Number(last['total']) } : after === undefined ? { total: 0 } : {}),
      };
    });
  }

  async countTables(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaTableCounts> {
    const views = this.viewsOf(database);
    try {
      return await this.onConnection(params, session, async (connection) => {
        const rows = await this.catalogRows(
          connection,
          `SELECT t.table_schema AS table_schema, COUNT(*) AS tables FROM ${views}.tables t
           WHERE t.table_schema <> 'information_schema' GROUP BY t.table_schema ORDER BY t.table_schema`,
        );
        return { schemas: rows.map((row) => ({ schema: row['table_schema'] as string, tables: Number(row['tables']) })) };
      });
    } catch (error) {
      if (error instanceof NoWarehouseError) return { schemas: null, reason: 'no_warehouse' };
      throw error;
    }
  }

  /**
   * A primary key of Unity Catalog is informational: Databricks does not
   * enforce it, so its columns are marked `isKeyEnforced: false` and whoever
   * needs a unique key has to count.
   */
  async listColumns(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    session?: WarehouseSession,
  ): Promise<ColumnInfo[]> {
    quoteBacktickAddress({ database, schema, table });
    const views = this.viewsOf(database);
    const parameters = [stored(schema), stored(table)];

    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT c.column_name AS column_name, c.data_type AS data_type, c.full_data_type AS full_data_type,
                c.is_nullable AS is_nullable, c.column_default AS column_default,
                c.character_maximum_length AS character_maximum_length, c.numeric_precision AS numeric_precision,
                c.numeric_scale AS numeric_scale, c.comment AS comment
         FROM ${views}.columns c
         WHERE c.table_schema = ? AND c.table_name = ?
         ORDER BY c.ordinal_position`,
        parameters,
      );
      const keyRows = await this.catalogRows(
        connection,
        `SELECT k.column_name AS column_name
         FROM ${views}.table_constraints tc
         JOIN ${views}.key_column_usage k
           ON k.constraint_catalog = tc.constraint_catalog AND k.constraint_schema = tc.constraint_schema
          AND k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
         WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = ? AND tc.table_name = ?`,
        parameters,
      );
      const key = new Set(keyRows.map((row) => (row['column_name'] as string).toLowerCase()));

      return rows.map((row) => {
        const name = row['column_name'] as string;
        const isPrimaryKey = key.has(name.toLowerCase());
        return {
          name,
          ...typeNames(row),
          isNullable: row['is_nullable'] !== 'NO',
          isPrimaryKey,
          ...(isPrimaryKey ? { isKeyEnforced: false as const } : {}),
          defaultValue: textOf(row['column_default']),
          maxLength: numberOf(row['character_maximum_length']),
          numericPrecision: numberOf(row['numeric_precision']),
          numericScale: numberOf(row['numeric_scale']),
          comment: textOf(row['comment']),
        };
      });
    });
  }

  /** The view and the names of `listColumns`; the key is not read. */
  async listColumnsOfTables(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
    session?: WarehouseSession,
  ): Promise<TableColumn[]> {
    if (tables.length === 0) return [];
    quoteBacktickAddress({ database, schema });
    const views = this.viewsOf(database);
    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT c.table_name AS table_name, c.column_name AS column_name, c.data_type AS data_type, c.full_data_type AS full_data_type
         FROM ${views}.columns c
         WHERE c.table_schema = ? AND c.table_name IN (${tables.map(() => '?').join(', ')})
         ORDER BY c.table_name, c.ordinal_position`,
        [stored(schema), ...tables.map(stored)],
      );
      return rows.map((row) => ({
        table: row['table_name'] as string,
        name: row['column_name'] as string,
        dataType: typeNames(row).dataType,
      }));
    });
  }

  /**
   * Foreign keys whose target is in the same catalog. They are informational,
   * as primary keys are, and each is proven before it enters a model. One to
   * another catalog is left out: that catalog's view holds its other half.
   */
  async listForeignKeys(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<ForeignKeyInfo[]> {
    quoteBacktickAddress({ database, schema });
    const views = this.viewsOf(database);
    return this.onConnection(params, session, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT rc.constraint_name AS constraint_name, f.table_schema AS from_schema, f.table_name AS from_table,
                f.column_name AS from_column, p.table_schema AS to_schema, p.table_name AS to_table, p.column_name AS to_column
         FROM ${views}.referential_constraints rc
         JOIN ${views}.key_column_usage f
           ON f.constraint_catalog = rc.constraint_catalog AND f.constraint_schema = rc.constraint_schema AND f.constraint_name = rc.constraint_name
         JOIN ${views}.key_column_usage p
           ON p.constraint_catalog = rc.unique_constraint_catalog AND p.constraint_schema = rc.unique_constraint_schema
          AND p.constraint_name = rc.unique_constraint_name AND p.ordinal_position = f.position_in_unique_constraint
         WHERE f.table_schema = ?
         ORDER BY f.table_name, rc.constraint_name, f.ordinal_position`,
        [stored(schema)],
      );

      // One row per column pair
      const grouped = new Map<string, ForeignKeyInfo>();
      for (const row of rows) {
        const id = JSON.stringify([row['from_table'], row['constraint_name']]);
        const entry = grouped.get(id) ?? {
          constraintName: row['constraint_name'] as string,
          fromSchema: row['from_schema'] as string,
          fromTable: row['from_table'] as string,
          fromColumns: [],
          toSchema: row['to_schema'] as string,
          toTable: row['to_table'] as string,
          toColumns: [],
        };
        entry.fromColumns.push(row['from_column'] as string);
        entry.toColumns.push(row['to_column'] as string);
        grouped.set(id, entry);
      }
      return [...grouped.values()];
    });
  }

  async getSampleData(params: ConnectionParams, database: string, schema: string, table: string, limit = 5): Promise<SampleDataResult> {
    const from = quoteBacktickAddress({ database, schema, table });
    return this.onConnection(params, undefined, async (connection) => {
      const { columns, rows } = await connection.rows(`SELECT * FROM ${from} LIMIT ${Math.max(0, Math.floor(limit))}`);
      return { columns, rows: rows.map((row) => columns.map((column) => row[column])) };
    });
  }

  async getColumnStats(params: ConnectionParams, database: string, schema: string, table: string, column: string): Promise<ColumnStatsResult> {
    const from = quoteBacktickAddress({ database, schema, table });
    const col = quoteBacktickIdentifier(column, { database, schema, table });
    return this.onConnection(params, undefined, async (connection) => {
      const { rows: stats } = await connection.rows(
        `SELECT COUNT(DISTINCT ${col}) AS distinct_count, COUNT(*) - COUNT(${col}) AS null_count, COUNT(*) AS total_count,
                CAST(MIN(${col}) AS STRING) AS min_value, CAST(MAX(${col}) AS STRING) AS max_value
         FROM ${from}`,
      );
      const { rows: values } = await connection.rows(
        `SELECT DISTINCT CAST(${col} AS STRING) AS sample_value FROM ${from} WHERE ${col} IS NOT NULL LIMIT 10`,
      );
      return {
        distinctCount: Number(stats[0]['distinct_count']),
        nullCount: Number(stats[0]['null_count']),
        totalCount: Number(stats[0]['total_count']),
        sampleValues: values.map((row) => row['sample_value']),
        min: stats[0]['min_value'],
        max: stats[0]['max_value'],
      };
    });
  }

  /**
   * None: a unique constraint of Unity Catalog is not enforced, and the
   * profile of a table takes what this answers as proof. It finds unique
   * columns by counting (`buildUniqueColumnsSql`).
   */
  async listUniqueConstraints(_params: ConnectionParams, _database: string, _schema: string, _table: string): Promise<string[][]> {
    return [];
  }

  async getTableComment(params: ConnectionParams, database: string, schema: string, table: string): Promise<string | null> {
    quoteBacktickAddress({ database, schema, table });
    const views = this.viewsOf(database);
    return this.onConnection(params, undefined, async (connection) => {
      const rows = await this.catalogRows(
        connection,
        `SELECT t.comment AS comment FROM ${views}.tables t WHERE t.table_schema = ? AND t.table_name = ?`,
        [stored(schema), stored(table)],
      );
      return textOf(rows[0]?.['comment']) ?? null;
    });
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
    const childFrom = quoteBacktickAddress(child);
    const childCol = quoteBacktickIdentifier(childColumn, child);
    const parentFrom = quoteBacktickAddress(parent);
    const parentCol = quoteBacktickIdentifier(parentColumn, parent);

    return this.onConnection(params, undefined, async (connection) => {
      const { rows } = await connection.rows(
        `WITH child_sample AS (
           SELECT ${childCol} AS val FROM ${childFrom} LIMIT ${sampleSize}
         ),
         child_stats AS (
           SELECT COUNT(DISTINCT val) AS distinct_count, COUNT(*) - COUNT(val) AS null_count, COUNT(*) AS total_count
           FROM child_sample
         ),
         child_vals AS (
           SELECT DISTINCT CAST(val AS STRING) AS val FROM child_sample WHERE val IS NOT NULL
         ),
         parent_vals AS (
           SELECT DISTINCT CAST(${parentCol} AS STRING) AS val FROM ${parentFrom} WHERE ${parentCol} IS NOT NULL LIMIT ${sampleSize}
         )
         SELECT cs.distinct_count AS child_distinct, cs.null_count AS child_null, cs.total_count AS child_total,
                (SELECT COUNT(*) FROM parent_vals) AS parent_distinct,
                (SELECT COUNT(*) FROM child_vals c INNER JOIN parent_vals p ON c.val = p.val) AS overlap
         FROM child_stats cs`,
      );
      const childDistinctCount = Number(rows[0]['child_distinct']);
      const childNullCount = Number(rows[0]['child_null']);
      const childSampleSize = Number(rows[0]['child_total']);
      const overlapCount = Number(rows[0]['overlap']);
      return {
        childDistinctCount,
        childNullCount,
        childSampleSize,
        parentDistinctCount: Number(rows[0]['parent_distinct']),
        overlapCount,
        overlapRatio: overlapCount / Math.max(childDistinctCount, 1),
        nullRatio: childNullCount / Math.max(childSampleSize, 1),
      };
    });
  }

  async executeReadOnlyQuery(
    params: ConnectionParams,
    sql: string,
    maxRows = 100,
    options?: SessionOptions & StatementOptions,
  ): Promise<QueryResult> {
    // Before connecting: exactly one read-only statement (see the comment of the class)
    validateReadOnly(sql, { dialect: 'databricks' });
    const session = await this.openSession(params, options);
    try {
      return await session.query(sql, maxRows, options);
    } finally {
      await session.close();
    }
  }

  async validateQuery(params: ConnectionParams, sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'databricks' });
    const session = await this.openSession(params);
    try {
      return await session.validate(sql);
    } finally {
      await session.close();
    }
  }

  async openSession(params: ConnectionParams, options: SessionOptions = {}): Promise<WarehouseSession> {
    const connection = await this.createConnection(params, params.databaseName || undefined);
    const asked = options.statementTimeoutMs;
    const seconds =
      typeof asked === 'number' && Number.isFinite(asked)
        ? Math.min(3600, Math.max(1, Math.ceil(asked / 1000)))
        : DATABRICKS_STATEMENT_TIMEOUT_SECONDS;
    const session = new DatabricksSession(connection, seconds);
    try {
      await session.setUp();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }
}

/** What a plan starts with when Databricks could not plan the statement: Spark writes the error in the plan and does not fail the EXPLAIN. */
const FAILED_PLAN = /^\s*Error occurred during query planning:\s*/;

/**
 * A reusable Databricks session for agent SQL.
 *
 * The statement timeout is set once for the session (the read-only validator
 * rejects SET, so a statement cannot change it). There is no `readOnlySession`:
 * Databricks has none, see `DatabricksDriver`.
 *
 * Row cap (DA2.11): at most `maxRows + 1` rows are fetched and the statement
 * is then closed. It is not rewritten, so the user's ORDER BY and LIMIT keep
 * their meaning.
 */
export class DatabricksSession implements WarehouseSession {
  private closed = false;

  constructor(
    private readonly connection: DatabricksConnection,
    private readonly timeoutSeconds: number = DATABRICKS_STATEMENT_TIMEOUT_SECONDS,
  ) {}

  /** For the catalog statements of `DatabricksDriver` only; agent SQL goes through `query`. */
  get catalogConnection(): DatabricksConnection {
    return this.connection;
  }

  async setUp(): Promise<void> {
    await this.connection.rows(`SET STATEMENT_TIMEOUT = ${this.timeoutSeconds}`, { maxRows: 1 });
  }

  /**
   * The result columns of a statement with their types, read from the
   * statement's metadata (#669). The caller passes a statement that returns no
   * row; no row is read. Databricks does not say which table a column comes from.
   */
  async describe(sql: string): Promise<QueryColumn[]> {
    validateReadOnly(sql, { dialect: 'databricks' });
    return this.connection.run(sql, { maxRows: 1, seconds: this.timeoutSeconds }, columnsOf);
  }

  async query(sql: string, maxRows: number, options?: StatementOptions): Promise<QueryResult> {
    validateReadOnly(sql, { dialect: 'databricks' });
    const cap = Math.max(0, Math.floor(maxRows));
    // STATEMENT_TIMEOUT is one for the session: a shorter limit is kept here, and the statement then cancelled (#847)
    const asked = options?.timeoutMs;
    const timeoutMs = asked !== undefined && asked < this.timeoutSeconds * 1000 ? Math.max(1, asked) : undefined;
    const { columns, rows } = await this.connection.rows(sql, { maxRows: cap + 1, seconds: this.timeoutSeconds, timeoutMs });
    const kept = rows.slice(0, cap).map((row) => columns.map((column) => row[column]));
    return { columns, rows: kept, rowCount: kept.length, truncated: rows.length > cap };
  }

  async validate(sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'databricks' });
    if (!isDryRunnable(sql)) return { ok: true, skipped: true };
    try {
      // EXPLAIN plans the statement and returns the plan without running it
      const { rows } = await this.connection.rows(`EXPLAIN\n${sql}\n`, { maxRows: 1, seconds: this.timeoutSeconds });
      const plan = String(Object.values(rows[0] ?? {})[0] ?? '');
      if (!FAILED_PLAN.test(plan)) return { ok: true };
      return validationFailure(databricksError(new Error(plan.replace(FAILED_PLAN, '').trim() || 'Databricks could not plan the statement')));
    } catch (error) {
      if (this.closed) throw error;
      return validationFailure(error);
    }
  }

  async isAlive(): Promise<boolean> {
    if (this.closed) return false;
    try {
      await this.connection.rows('SELECT 1', { maxRows: 1 });
      return true;
    } catch {
      return false;
    }
  }

  /** Also cancels a statement that runs. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.connection.close();
  }

  async cancel(): Promise<void> {
    await this.close();
  }
}

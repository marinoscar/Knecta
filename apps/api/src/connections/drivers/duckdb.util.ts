import { validateReadOnly as validateReadOnlySql } from './read-only-sql';
import { DuckDBProcess } from './duckdb-process';
import { onBudgetEnd, throwIfBudgetEnded } from '../../common/request-budget';
import { OWN_CATALOG, type ParseTree } from './reserved-lake-names';

// duckdb is intentionally NOT imported at the top level.
// The native module may not be present in all environments (e.g. the Docker
// container when the feature is unused).  It is loaded lazily inside
// DuckDBSession.create() so that the rest of the API starts normally even
// when duckdb is not installed.

// ==========================================
// Credential interfaces
// ==========================================

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  endpointUrl?: string;
}

export interface AzureBlobCredentials {
  accountName: string;
  accountKey?: string;
  sasToken?: string;
  accountUrl: string;
}

export interface DuckDBSessionOptions {
  storageType: 's3' | 'azure_blob';
  credentials: S3Credentials | AzureBlobCredentials;
  /** The addresses the credentials are for: DuckDB signs nothing outside them. Absent: every address of the store. */
  scope?: string;
}

export interface DuckDBSessionPlace {
  /**
   * The session runs in a process of its own, so that `interrupt` and `close`
   * stop a running statement (#686). For a session with a time limit: inside
   * the API process nothing stops a statement of DuckDB.
   */
  killable?: boolean;
  /**
   * The session is one of this many that work side by side: each gets this
   * share of `DUCKDB_MEMORY_LIMIT`, so that together they stay within it.
   */
  memoryShare?: number;
}

// ==========================================
// SQL string literals and session limits
// ==========================================

/**
 * A SQL string literal: the value in single quotes, each single quote doubled
 * (finding D2 of epic #333). Every value interpolated into a DuckDB statement
 * (credentials, endpoints, URIs, settings) goes through it.
 */
export function sqlString(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** A quoted SQL identifier: the name in double quotes, each double quote doubled. */
export function sqlIdentifier(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** Default `memory_limit` of a DuckDB session (`DUCKDB_MEMORY_LIMIT`). */
export const DEFAULT_DUCKDB_MEMORY_LIMIT = '1GB';
/** Default `threads` of a DuckDB session (`DUCKDB_THREADS`). */
export const DEFAULT_DUCKDB_THREADS = 2;

const MEMORY_LIMIT_PATTERN = /^\d+(\.\d+)?\s*(B|KB|MB|GB|TB|KIB|MIB|GIB|TIB)$/i;

/**
 * Memory and thread limits of every DuckDB session (finding D1 of epic #333),
 * from `DUCKDB_MEMORY_LIMIT` (default `1GB`) and `DUCKDB_THREADS` (default 2).
 * A value that is not a size (`512MB`, `1.5GB`) or a whole number from 1 to 64
 * falls back to the default, so a typo cannot lift the limit.
 */
export function duckdbLimits(env: NodeJS.ProcessEnv = process.env): { memoryLimit: string; threads: number } {
  const rawMemory = (env.DUCKDB_MEMORY_LIMIT ?? '').trim();
  const memoryLimit = MEMORY_LIMIT_PATTERN.test(rawMemory) ? rawMemory.replace(/\s+/g, '') : DEFAULT_DUCKDB_MEMORY_LIMIT;
  const rawThreads = (env.DUCKDB_THREADS ?? '').trim();
  const parsed = /^\d+$/.test(rawThreads) ? Number(rawThreads) : NaN;
  const threads = Number.isInteger(parsed) && parsed >= 1 && parsed <= 64 ? parsed : DEFAULT_DUCKDB_THREADS;
  return { memoryLimit, threads };
}

// ==========================================
// S3 secret
// ==========================================

/**
 * The settings that `httpfs` fills, when it is loaded, from `AWS_ACCESS_KEY_ID`,
 * `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` of the process: in the API,
 * the keys of Knecta's own storage. DuckDB shows settings in clear.
 */
const S3_KEY_SETTINGS = ['s3_access_key_id', 's3_secret_access_key', 's3_session_token'] as const;

/** The kinds of error a failed `CREATE SECRET` may be reported with: DuckDB's own words, never text of the statement. */
const SECRET_ERROR_KIND = /^(?:Parser|Syntax|Binder|Catalog|Invalid Input|Invalid Configuration|Not implemented|Missing Extension|Permission|IO|HTTP|INTERNAL) Error(?=:)/;

/**
 * The statement that gives a session the credentials of an S3 connection
 * (#741). A secret, not `SET s3_*`: DuckDB shows settings in clear and redacts
 * the key of a secret. Without a custom endpoint DuckDB's own defaults hold
 * (AWS, TLS). A custom endpoint is addressed by path, with TLS unless its URL
 * is `http://`, as the listing client does (`S3Driver.buildS3Client`).
 */
export function s3SecretSql(creds: S3Credentials, scope?: string): string {
  const options = [
    'TYPE S3',
    'PROVIDER CONFIG',
    `KEY_ID ${sqlString(creds.accessKeyId)}`,
    `SECRET ${sqlString(creds.secretAccessKey)}`,
    `REGION ${sqlString(creds.region)}`,
  ];
  if (creds.endpointUrl) {
    // DuckDB takes the host and port only
    const { host, protocol } = new URL(creds.endpointUrl);
    options.push(`ENDPOINT ${sqlString(host)}`, `URL_STYLE 'path'`, `USE_SSL ${protocol !== 'http:'}`);
  }
  if (scope) options.push(`SCOPE ${sqlString(scope)}`);
  return `CREATE SECRET s3_secret (${options.join(', ')});`;
}

// ==========================================
// Azure secret
// ==========================================

/**
 * The statement that gives a session the credentials of an Azure connection
 * (#741): a connection string, because the `azure` extension has no secret
 * option for a SAS token. Both sign-in methods use the account URL of the
 * connection, as the listing client does (`AzureBlobDriver`). A `;` separates
 * the settings of a connection string and has no escape, so a value that holds
 * one is refused: it would add a setting, such as another endpoint.
 */
export function azureSecretSql(creds: AzureBlobCredentials, scope?: string): string {
  const parts: Array<[string, string]> = [
    ['account URL', creds.accountUrl],
    ['storage account name', creds.accountName],
    ['SAS token', creds.sasToken ?? ''],
    ['account key', creds.accountKey ?? ''],
  ];
  for (const [what, value] of parts) {
    if (value.includes(';')) throw new Error(`Could not connect to the storage: the ${what} of the connection holds a semicolon, which it cannot have`);
  }
  const signIn = creds.sasToken ? `SharedAccessSignature=${creds.sasToken}` : `AccountName=${creds.accountName};AccountKey=${creds.accountKey ?? ''}`;
  return `CREATE SECRET azure_secret (TYPE AZURE, ${scope ? `SCOPE ${sqlString(scope)}, ` : ''}CONNECTION_STRING ${sqlString(`BlobEndpoint=${creds.accountUrl};${signIn}`)});`;
}

// ==========================================
// Read-only SQL guard
// ==========================================

/**
 * Validates that the given SQL is exactly one read-only DuckDB statement.
 * Throws a ReadOnlyViolationError otherwise. Delegates to the shared
 * validator used by every driver (read-only-sql.ts).
 */
export function validateReadOnly(sql: string): void {
  validateReadOnlySql(sql, { dialect: 'duckdb' });
}

// ==========================================
// DuckDB type mapping
// ==========================================

/**
 * Maps a DuckDB native type string to a standardised ColumnInfo dataType value.
 *
 * DuckDB type strings are uppercase and may include parameters, e.g.
 * "DECIMAL(18,2)", "TIMESTAMP WITH TIME ZONE".
 */
export function mapDuckDBType(duckdbType: string): string {
  const upper = duckdbType.toUpperCase().trim();

  if (upper === 'BOOLEAN') return 'boolean';
  if (upper === 'TINYINT') return 'tinyint';
  if (upper === 'SMALLINT') return 'smallint';
  if (upper === 'INTEGER' || upper === 'INT') return 'integer';
  if (upper === 'BIGINT') return 'bigint';
  if (upper === 'HUGEINT') return 'hugeint';
  if (upper === 'FLOAT' || upper === 'REAL') return 'real';
  if (upper === 'DOUBLE' || upper === 'DOUBLE PRECISION') return 'double precision';
  if (upper === 'VARCHAR' || upper === 'TEXT' || upper === 'STRING') return 'text';
  if (upper === 'DATE') return 'date';
  if (upper === 'TIMESTAMP WITH TIME ZONE' || upper === 'TIMESTAMPTZ') return 'timestamptz';
  if (upper === 'TIMESTAMP') return 'timestamp';
  if (upper === 'BLOB' || upper === 'BYTES' || upper === 'BINARY') return 'bytea';
  if (upper === 'LIST' || upper === 'STRUCT' || upper === 'MAP') return 'json';

  // DECIMAL(p,s) / NUMERIC(p,s)
  if (upper.startsWith('DECIMAL') || upper.startsWith('NUMERIC')) return 'numeric';

  // Interval, UUID, etc. — pass through as lowercase
  return upper.toLowerCase();
}

// ==========================================
// Parquet files of a table
// ==========================================

/** How a statement reads a table: one file, or the glob of a folder with Hive partitioning. */
function parquetScan(uri: string, partitioned: boolean): string {
  return `read_parquet(${sqlString(uri)}${partitioned ? ', hive_partitioning=true' : ''})`;
}

// ==========================================
// DuckDB session
// ==========================================

/** Schema of a view, and its catalog when that is not the session's own. */
export interface ViewLocation {
  catalog?: string;
  schema: string;
}

function duckDBUnavailable(cause: unknown): Error {
  return new Error(
    'The duckdb native module is not available in this environment. ' +
      'Install the optional "duckdb" package to use DuckDB storage connections.',
    { cause },
  );
}

/**
 * Lazily loads the duckdb native module.
 * Throws a descriptive error if the module is not installed.
 */
function loadDuckDB(): typeof import('duckdb') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('duckdb') as typeof import('duckdb');
  } catch (err) {
    throw duckDBUnavailable(err);
  }
}

/**
 * Manages a single ephemeral DuckDB in-memory session.
 *
 * Design: one session per query operation.  DuckDB starts in milliseconds so
 * there is no benefit to pooling.  Each session is created via the static
 * factory, used, then closed in a `finally` block.
 *
 * A `killable` session has the same surface and runs the same statements, but
 * its DuckDB lives in a process of its own (`duckdb-process.ts`).
 */
export class DuckDBSession {
  // Typed as `any` because duckdb is not imported at the top level.
  // These are private implementation details; callers never see these types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly db: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly conn: any;
  /** The process of a killable session, which then has no `db` and `conn` here. */
  private readonly process?: DuckDBProcess;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private constructor(db: any, conn: any, process?: DuckDBProcess) {
    this.db = db;
    this.conn = conn;
    this.process = process;
  }

  // ----------------------------------------
  // Factory
  // ----------------------------------------

  /**
   * Creates an in-memory DuckDB instance, sets its memory and thread limits,
   * installs the appropriate cloud extension, and configures credentials.
   */
  static async create(options: DuckDBSessionOptions, place?: DuckDBSessionPlace): Promise<DuckDBSession> {
    const session = await DuckDBSession.open(place);
    try {
      await session.configureCredentials(options);
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }

  /**
   * Creates an in-memory DuckDB instance with its memory and thread limits
   * and no cloud extension or credentials: the research combine step (#345)
   * registers the complete results of earlier findings in it, then locks it
   * down before the model-written statement runs.
   */
  static async createInMemory(place?: DuckDBSessionPlace): Promise<DuckDBSession> {
    return DuckDBSession.open(place);
  }

  private static async open(place: DuckDBSessionPlace = {}): Promise<DuckDBSession> {
    throwIfBudgetEnded();
    const session = place.killable ? await DuckDBSession.inOwnProcess() : DuckDBSession.inApi();
    try {
      // The request ran out of time: ending the process stops the statement (#828)
      if (place.killable) onBudgetEnd(() => void session.close().catch(() => undefined));
      await session.applyLimits(place.memoryShare);
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }

  private static inApi(): DuckDBSession {
    const duckdb = loadDuckDB();
    const db = new duckdb.Database(':memory:');
    return new DuckDBSession(db, db.connect());
  }

  private static async inOwnProcess(): Promise<DuckDBSession> {
    try {
      return new DuckDBSession(undefined, undefined, await DuckDBProcess.start());
    } catch (error) {
      throw (error as { unavailable?: boolean }).unavailable ? duckDBUnavailable(error) : error;
    }
  }

  /**
   * Memory and thread limits (finding D1), set first so they hold before any
   * view, table or statement, and before `lockDown` locks the configuration.
   */
  private async applyLimits(memoryShare = 1): Promise<void> {
    const { memoryLimit, threads } = duckdbLimits();
    const share = memoryShare > 1 ? `${parseFloat(memoryLimit) / memoryShare}${memoryLimit.replace(/^[\d.]+/, '')}` : memoryLimit;
    await this.exec(`SET memory_limit = ${sqlString(share)};`);
    await this.exec(`SET threads = ${threads};`);
  }

  // ----------------------------------------
  // Credential configuration
  // ----------------------------------------

  private async configureCredentials(options: DuckDBSessionOptions): Promise<void> {
    if (options.storageType === 's3') {
      const creds = options.credentials as S3Credentials;

      await this.exec('INSTALL httpfs;');
      await this.exec('LOAD httpfs;');
      // A failure fails the session: it must not go on with the API's keys in its settings
      for (const name of S3_KEY_SETTINGS) await this.exec(`RESET ${name};`);
      await this.createSecret(s3SecretSql(creds, options.scope));
    } else {
      // azure_blob
      const creds = options.credentials as AzureBlobCredentials;

      await this.exec('INSTALL azure;');
      await this.exec('LOAD azure;');
      await this.createSecret(azureSecretSql(creds, options.scope));
    }
  }

  /**
   * Runs a `CREATE SECRET`. DuckDB quotes the statement in some of its errors,
   * and with it the key, so a failure keeps only the kind of the error: no
   * message and no `cause`, because errors reach logs and users.
   */
  private async createSecret(sql: string): Promise<void> {
    try {
      await this.exec(sql);
    } catch (error) {
      const kind = SECRET_ERROR_KIND.exec(error instanceof Error ? error.message : '')?.[0] ?? 'unknown error';
      throw new Error(`Could not connect to the storage: DuckDB did not accept the credentials of the connection (${kind})`);
    }
  }

  // ----------------------------------------
  // View registration
  // ----------------------------------------

  /**
   * Registers a single Parquet file as a named temporary view.
   *
   * @param viewName  - Name of the view (used in subsequent SQL queries)
   * @param parquetUri - Full URI of the Parquet file (e.g. s3://bucket/path/file.parquet)
   * @param at - Schema (and catalog) of the view; a temporary view without it
   */
  async registerView(viewName: string, parquetUri: string, at?: ViewLocation): Promise<void> {
    await this.createView(viewName, parquetScan(parquetUri, false), at);
  }

  /**
   * Registers a partitioned Parquet folder (glob pattern) as a named temporary
   * view with Hive-partitioning support.
   *
   * @param viewName - Name of the view (used in subsequent SQL queries)
   * @param globUri  - Glob URI pointing to all Parquet files under the folder
   *                   (e.g. s3://bucket/path/folder/**\/*.parquet)
   * @param at - Schema (and catalog) of the view; a temporary view without it
   */
  async registerPartitionedView(viewName: string, globUri: string, at?: ViewLocation): Promise<void> {
    await this.createView(viewName, parquetScan(globUri, true), at);
  }

  /**
   * `DESCRIBE` of the files of a table without a view of them: the columns a
   * view would have, with one read of the footer less.
   */
  async describeParquet(uri: string, partitioned: boolean): Promise<{ columns: string[]; rows: unknown[][] }> {
    return this.query(`DESCRIBE SELECT * FROM ${parquetScan(uri, partitioned)}`);
  }

  private async createView(viewName: string, readExpr: string, at?: ViewLocation): Promise<void> {
    if (!at) {
      await this.exec(`CREATE OR REPLACE TEMP VIEW ${sqlIdentifier(viewName)} AS SELECT * FROM ${readExpr};`);
      return;
    }
    // An in-memory catalog: no file, so it works after `lockDown`
    if (at.catalog) await this.exec(`ATTACH IF NOT EXISTS ':memory:' AS ${sqlIdentifier(at.catalog)};`);
    const schema = `${sqlIdentifier(at.catalog ?? OWN_CATALOG)}.${sqlIdentifier(at.schema)}`;
    await this.exec(`CREATE SCHEMA IF NOT EXISTS ${schema};`);
    await this.exec(`CREATE OR REPLACE VIEW ${schema}.${sqlIdentifier(viewName)} AS SELECT * FROM ${readExpr};`);
  }

  /** Drops a catalog that `registerView` attached, with its views. */
  async detachCatalog(catalog: string): Promise<void> {
    await this.exec(`DETACH DATABASE IF EXISTS ${sqlIdentifier(catalog)};`);
  }

  // ----------------------------------------
  // Lock-down for agent SQL
  // ----------------------------------------

  /**
   * Second read-only layer for agent SQL, called after credentials are set and
   * before the agent statement runs. The session is in-memory (there is no
   * database file to open read-only), so this limits what a statement can
   * reach instead:
   * - the local file system is disabled, so read_text('/etc/passwd'),
   *   read_csv on server files or COPY TO a local path fail;
   * - extensions can no longer be installed or loaded automatically;
   * - the configuration is locked, so no statement can undo the above.
   * Cloud reads (httpfs / azure) keep working: the registered views read
   * from the connection's bucket or container with its own credentials.
   * Temporary views can still be registered after the lock.
   */
  async lockDown(): Promise<void> {
    await this.exec("SET disabled_filesystems = 'LocalFileSystem';");
    await this.exec('SET autoinstall_known_extensions = false;');
    await this.exec('SET autoload_known_extensions = false;');
    await this.exec('SET lock_configuration = true;');
  }

  // ----------------------------------------
  // Query execution
  // ----------------------------------------

  /**
   * Executes a SQL statement that returns rows and returns columns + rows.
   */
  async query(sql: string): Promise<{ columns: string[]; rows: unknown[][] }> {
    if (this.process) return this.process.query(sql);
    const rawRows = await this.runAll(sql);

    if (rawRows.length === 0) {
      return { columns: [], rows: [] };
    }

    const columns = Object.keys(rawRows[0] as Record<string, unknown>);
    const rows = rawRows.map((row) =>
      columns.map((col) => (row as Record<string, unknown>)[col]),
    );

    return { columns, rows };
  }

  /**
   * Executes a query and reads at most `limit` rows from its result stream,
   * then stops reading (DA2.11 row cap). The statement is not rewritten, so
   * its own ORDER BY and LIMIT keep their meaning. Returns the columns of the
   * first row (none for an empty result), as `query` does.
   */
  async queryCapped(sql: string, limit: number): Promise<{ columns: string[]; rows: unknown[][] }> {
    if (this.process) return this.process.queryCapped(sql, limit);
    const rawRows: Record<string, unknown>[] = [];
    if (limit > 0) {
      const stream = this.conn.stream(sql) as AsyncIterable<Record<string, unknown>>;
      for await (const row of stream) {
        rawRows.push(row);
        if (rawRows.length >= limit) break;
      }
    }
    if (rawRows.length === 0) return { columns: [], rows: [] };
    const columns = Object.keys(rawRows[0]);
    return { columns, rows: rawRows.map((row) => columns.map((col) => row[col])) };
  }

  /**
   * DuckDB's own parse tree of a statement, which is neither bound nor run
   * (#706). A statement it cannot parse or serialize gives `{ error: true, ... }`.
   * `json` is built in, so this works after `lockDown`.
   */
  async parseTree(sql: string): Promise<ParseTree> {
    const { rows } = await this.query(`SELECT json_serialize_sql(${sqlString(sql)}) AS tree`);
    return JSON.parse(String(rows[0][0])) as ParseTree;
  }

  // ----------------------------------------
  // Internal helpers
  // ----------------------------------------

  /**
   * Executes a SQL statement that does not return rows (DDL, SET, etc.).
   */
  async exec(sql: string): Promise<void> {
    if (this.process) return this.process.exec(sql);
    return new Promise<void>((resolve, reject) => {
      this.conn.exec(sql, (err: Error | null) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Wraps duckdb.Connection.all() in a Promise.
   */
  // duckdb.TableData is Record<string, unknown>[] — use that shape directly
  // so we avoid a top-level import of the native module.
  private runAll(sql: string): Promise<Record<string, unknown>[]> {
    return new Promise<Record<string, unknown>[]>((resolve, reject) => {
      this.conn.all(sql, (err: Error | null, result: Record<string, unknown>[]) => {
        if (err) reject(err);
        else resolve(result);
      });
    });
  }

  // ----------------------------------------
  // Lifecycle
  // ----------------------------------------

  /**
   * Stops the running statement by ending the session's process (#686): the
   * session takes no further statement. In a session that is not `killable`
   * nothing can stop a statement, and this does nothing.
   */
  interrupt(): void {
    this.process?.kill();
  }

  /**
   * Closes the DuckDB instance.  Safe to call multiple times. The process of a
   * killable session is gone when this resolves, also with a statement running.
   */
  async close(): Promise<void> {
    if (this.process) return this.process.close();
    try {
      this.db.close();
    } catch {
      // Ignore cleanup errors — the process is exiting this session anyway
    }
  }
}

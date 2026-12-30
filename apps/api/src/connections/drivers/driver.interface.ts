export interface ConnectionParams {
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl: boolean;
  options?: Record<string, unknown>;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  latencyMs: number;
  /** The database a successful test opened, when the driver tells (PostgreSQL). */
  database?: string;
}

export interface DatabaseDriver {
  testConnection(params: ConnectionParams): Promise<ConnectionTestResult>;
}

// ==========================================
// Schema Discovery Types
// ==========================================

export interface DatabaseInfo {
  name: string;
  catalog?: string;
}

export interface SchemaInfo {
  name: string;
  database: string;
}

export interface TableInfo {
  name: string;
  schema: string;
  database: string;
  type: 'TABLE' | 'VIEW';
  rowCountEstimate?: number;
  /** Absent when the engine's table listing does not give it. */
  columnCount?: number;
  /** The catalog comment; absent when there is none or the listing does not give it. */
  comment?: string;
}

/** A search for tables that the engine runs on its own catalog (#1342). */
export interface TableSearch {
  /**
   * Text the table, schema or database name contains, without letter case;
   * `%` and `_` are plain characters. A name the search is limited to already
   * (`database`, `schema`, the one database of a PostgreSQL session) is not
   * searched: every table in it would match. Absent: every table.
   */
  q?: string;
  /** In the letter case of the catalog. Absent only where one search reaches the whole account (`catalogReach`). */
  database?: string;
  /** This one, or the one equal to it without letter case when there is none. */
  schema?: string;
  /**
   * Only tables that have exactly one of these names, without letter case; those
   * the caller needs most come first. Not together with `q` or `schema`.
   */
  names?: readonly string[];
  /** Absent: tables and views. */
  types?: readonly TableInfo['type'][];
  /** How many tables the caller needs. A driver that reads all matches at once answers more of them. */
  limit: number;
  /** `next` of the answer before this one. */
  after?: string;
}

export interface TableSearchResult {
  /** By name without letter case, then by name, database and schema. */
  items: TableInfo[];
  /** Where to go on; null when there is nothing more to read. */
  next: string | null;
  /** All tables the search matches, when the statement counted them. */
  total?: number;
  /** The engine stopped before the last match: the tables that are missing cannot be told. */
  truncated?: 'too_many_matches';
}

/** The number of tables and views per schema that has one, or why the engine could not count them. */
export type SchemaTableCounts =
  | { schemas: { schema: string; tables: number }[]; reason?: undefined }
  | { schemas: null; reason: 'no_warehouse' };

/** One view with its query as the engine prints it. The text is content: never stored, logged or audited. */
export interface ViewDefinition {
  schema: string;
  name: string;
  definition: string;
}

/** The view definitions of some schemas, or why the engine could not list them. */
export type ViewDefinitionsResult =
  | {
      /** By schema and name, at most as many as asked for. */
      views: ViewDefinition[];
      /** Views whose definition the login may not read. */
      unreadable: number;
      /** Views over the limit, which were not read. */
      leftOut: number;
      reason?: undefined;
    }
  | { views: null; reason: 'no_warehouse' };

export interface ColumnInfo {
  name: string;
  dataType: string;
  nativeType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
  /**
   * False on a primary key column whose engine does not enforce the key: a
   * candidate, which says nothing about the rows until they are counted.
   * Absent: the driver does not say.
   */
  isKeyEnforced?: false;
  defaultValue?: string;
  maxLength?: number;
  numericPrecision?: number;
  numericScale?: number;
  comment?: string;
}

/** A column of one of several tables read at once: what telling a changed table needs, and no more. */
export interface TableColumn extends Pick<ColumnInfo, 'name' | 'dataType'> {
  /** The table's name in the letter case of the catalog. */
  table: string;
}

export interface ForeignKeyInfo {
  constraintName: string;
  fromSchema: string;
  fromTable: string;
  fromColumns: string[];
  toSchema: string;
  toTable: string;
  toColumns: string[];
}

export interface SampleDataResult {
  columns: string[];
  rows: unknown[][];
}

export interface ColumnStatsResult {
  distinctCount: number;
  nullCount: number;
  totalCount: number;
  sampleValues: unknown[];
  min?: unknown;
  max?: unknown;
}

export interface ColumnValueOverlapResult {
  childDistinctCount: number;
  childNullCount: number;
  childSampleSize: number;
  parentDistinctCount: number;
  overlapCount: number;
  overlapRatio: number;     // overlapCount / max(childDistinctCount, 1) — (0-1)
  nullRatio: number;        // childNullCount / max(childSampleSize, 1) — (0-1)
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  /** Number of rows returned (never more than the row cap). */
  rowCount: number;
  /** True when the statement had more rows than the cap; only the first `maxRows` are returned. */
  truncated: boolean;
}

/**
 * Result of a dry run: the warehouse parsed and planned the statement
 * without running it. `error` is the warehouse's message. `skipped` is true
 * when the statement cannot be dry-run (EXPLAIN, SHOW, DESCRIBE) and was
 * accepted without one. `code` is the engine's own error code when the client
 * library reports one (SQLSTATE, Snowflake error number).
 */
export type QueryValidationResult =
  | { ok: true; skipped?: boolean }
  | {
      ok: false;
      error: string;
      code?: string;
      /** Where the engine says the error is, in the statement given: offset of a character from 0. */
      position?: number;
      /** The same as a line, from 1, when the engine gives only that. */
      line?: number;
    };

/** A column of a statement's result, as the engine names its type. Names only: never a value. */
export interface QueryColumn {
  name: string;
  /** The engine's own type name (PostgreSQL `format_type`, Snowflake column type, DuckDB result type). */
  dataType: string;
  /**
   * The table the column is read from, only when the engine itself says so
   * (PostgreSQL: the column is a plain column of one table). Never guessed.
   */
  fromTable?: { schema: string; table: string };
}

/** How a session is opened. */
export interface SessionOptions {
  /**
   * Time limit of each statement of the session, in milliseconds. Absent: the
   * driver's default for agent SQL (30 s; 120 s in DuckDB).
   */
  statementTimeoutMs?: number;
  /**
   * The work is on the server as a whole (listing its databases): with no
   * database set, another one the login may open does as well. Never for agent
   * SQL, which must not run on a database nobody chose.
   */
  serverWide?: boolean;
}

/** Limits of one statement of a session (#847). */
export interface StatementOptions {
  /** The statement gets no more time than this, in milliseconds; never more than its session gives. */
  timeoutMs?: number;
}

/**
 * A live warehouse session that the connection pool can keep and reuse
 * (connections/pool). It is set up read-only where the engine allows it and
 * with the statement timeout before it is handed out. Every method that sends
 * agent SQL runs the shared read-only validator first.
 */
export interface WarehouseSession {
  /** Runs one read-only statement, reading at most `maxRows + 1` rows from the warehouse. */
  query(sql: string, maxRows: number, options?: StatementOptions): Promise<QueryResult>;
  /** Dry run: compiles and plans the statement without running it. */
  validate(sql: string): Promise<QueryValidationResult>;
  /**
   * The columns of the statement's result, with their types, read from the
   * result metadata on the session's read-only path (#669). The caller passes
   * a statement that returns no row (`… LIMIT 0`); no row is read. Absent on an
   * engine whose driver cannot tell the types.
   */
  describe?(sql: string): Promise<QueryColumn[]>;
  /**
   * True when the engine itself refuses a write in this session (PostgreSQL:
   * read-only transactions). Absent or false: the engine offers no such
   * session (Snowflake, DuckDB), and the validator and the login are the
   * protection.
   */
  readonly readOnlySession?: boolean;
  /** True while the session can still run statements (cheap round trip). */
  isAlive(): Promise<boolean>;
  /**
   * As `isAlive`, and the login the session was opened with still exists: a
   * session outlives its login, and its catalog then lists nothing without an
   * error (PostgreSQL). Absent where Knecta does not check it.
   */
  loginExists?(): Promise<boolean>;
  /**
   * Stops the statement that runs, on the warehouse where the engine can, and
   * closes the session. Never throws. Absent: `close` does both.
   */
  cancel?(): Promise<void>;
  /** Closes the session. Never throws. */
  close(): Promise<void>;
}

/** A table that exists, and what the login may read of it. */
export interface TableAccess {
  schema: string;
  table: string;
  /** The login may read at least one column of the table. */
  readable: boolean;
  /** Existing columns the login may not read. */
  unreadableColumns: string[];
}

/** Where the history of an engine is read from, when it has two places: the whole account, or the last days only (#1349). */
export type QueryHistorySource = 'account' | 'recent';

/** What the login may read of the engine's query history (#1349). */
export type QueryHistoryAccess =
  | {
      access: 'yes';
      source: QueryHistorySource;
      /** Days the source keeps. */
      windowDays: number;
      /** A statement shows this long after it ended at the latest: a read ends that long before now. */
      settleMs: number;
    }
  | { access: 'needs_permission' | 'not_supported' };

/** Statements that ended from `since` to before `until`. */
export interface QueryHistoryWindow {
  source: QueryHistorySource;
  since: Date;
  until: Date;
  /** Databases the statements ran in; none: every database. */
  databases: readonly string[];
  /** The login of the connection is always left out besides. */
  excludeLogins: readonly string[];
}

export interface QueryHistoryRequest extends QueryHistoryWindow {
  /** Most statements. */
  limit: number;
  /** A longer text is not read: the statement comes with `text: null`. */
  maxTextLength: number;
  /** Most characters of all texts together. */
  maxCharacters: number;
}

export interface QueryHistoryOptions {
  /** Cancels the statement that runs, and ends the read with the reason of the signal. */
  signal?: AbortSignal;
  /** For the whole call. A read ends there with what it has; a count or a question about access fails. */
  timeoutMs: number;
}

/** One past statement. `text` is content: parsed in memory and dropped, never stored, logged or returned by a route. */
export interface QueryHistoryStatement {
  endedAt: Date;
  database: string | null;
  schema: string | null;
  /** Keyed hash: a login does not leave the driver. */
  loginHash: string | null;
  text: string | null;
}

export interface QueryHistoryCount {
  queries: number;
  people: number;
  /** False when the engine counted only the newest statements. */
  isExact: boolean;
}

export interface DiscoveryDriver extends DatabaseDriver {
  /**
   * What one session of the connection pool can list (#1342): the whole
   * `account`, or one `database`. A driver that has it runs the catalog
   * statements of its `list…` methods, `searchTables` and `countTables` on the
   * session given as their last argument, and opens one only when there is
   * none. Absent (data lakes): each listing opens its own session.
   */
  readonly catalogReach?: 'account' | 'database';
  listDatabases(params: ConnectionParams, session?: WarehouseSession): Promise<DatabaseInfo[]>;
  listSchemas(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaInfo[]>;
  listTables(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<TableInfo[]>;
  listColumns(params: ConnectionParams, database: string, schema: string, table: string, session?: WarehouseSession): Promise<ColumnInfo[]>;
  listForeignKeys(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<ForeignKeyInfo[]>;
  /** Finds tables with the engine's own catalog (#1342). Absent: the caller lists schema by schema. */
  searchTables?(params: ConnectionParams, search: TableSearch, session?: WarehouseSession): Promise<TableSearchResult>;
  /** Counts the tables and views of every schema of a database at once (#1342). */
  countTables?(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaTableCounts>;
  /** Reads the queries of the views of some schemas, at most `limit` (#1347). Absent: the engine tells none. */
  listViewDefinitions?(params: ConnectionParams, database: string, schemas: readonly string[], limit: number, session?: WarehouseSession): Promise<ViewDefinitionsResult>;
  /** Whether the login may read the query history (#1349), and where. A driver without it has none: `not_supported`. */
  queryHistoryAccess?(params: ConnectionParams, options: QueryHistoryOptions): Promise<QueryHistoryAccess>;
  /** Counts what `readQueryHistory` would read, in one statement. */
  countQueryHistory?(params: ConnectionParams, window: QueryHistoryWindow, options: QueryHistoryOptions): Promise<QueryHistoryCount>;
  /**
   * The statements people ran that read data and ended well, newest first, in
   * pages. It ends early, without a sign, at the limits of the request and at
   * its time: the caller compares with the count.
   */
  readQueryHistory?(params: ConnectionParams, request: QueryHistoryRequest, options: QueryHistoryOptions): AsyncGenerator<QueryHistoryStatement[], void, undefined>;
  /** What an administrator runs to let the login read it. Shown, never run. */
  queryHistoryGrant?(params: ConnectionParams): string;
  getSampleData(params: ConnectionParams, database: string, schema: string, table: string, limit?: number): Promise<SampleDataResult>;
  getColumnStats(params: ConnectionParams, database: string, schema: string, table: string, column: string): Promise<ColumnStatsResult>;
  getColumnValueOverlap(
    params: ConnectionParams,
    database: string,
    childSchema: string,
    childTable: string,
    childColumn: string,
    parentSchema: string,
    parentTable: string,
    parentColumn: string,
    sampleSize?: number,
  ): Promise<ColumnValueOverlapResult>;
  /**
   * The catalog comment of a table or view, or null when it has none or the
   * engine does not expose one (SMQ.6). Read-only catalog query.
   */
  getTableComment(params: ConnectionParams, database: string, schema: string, table: string): Promise<string | null>;
  /**
   * Declared unique constraints of a table (not the primary key), one column
   * list each, or none when the engine does not expose them (SMQ.6).
   */
  listUniqueConstraints(params: ConnectionParams, database: string, schema: string, table: string): Promise<string[][]>;
  /**
   * Which of the tables exist, also those the login has no grant on, which
   * `listTables` and `listColumns` leave out (OD.4). Names match without letter
   * case. Implemented only by an engine that can tell "not there" from "not
   * granted". Read-only catalog query.
   */
  listTableAccess?(params: ConnectionParams, database: string, tables: readonly { schema: string; table: string }[]): Promise<TableAccess[]>;
  /**
   * Names and types of the columns of several tables of one schema, in one
   * statement (#904): for each table those of `listColumns`, in its order,
   * matched by exact name as there. A table the catalog has no column of for
   * this login (gone, not granted, other letter case) is left out: that says
   * nothing about its columns, and the caller asks `listColumns`. Implemented
   * only by an engine whose catalog answers for many tables at once.
   */
  listColumnsOfTables?(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
    session?: WarehouseSession,
  ): Promise<TableColumn[]>;
  /**
   * Whether the login may change any of the tables (insert, update, delete or
   * truncate), for the "read-only login" layer of a dataset query (#669). Only
   * about these tables; a table that does not exist is left out. Implemented
   * only by an engine that can answer from its catalog. Read-only catalog query.
   */
  canWriteTables?(params: ConnectionParams, database: string, tables: readonly { schema: string; table: string }[]): Promise<boolean>;
  /**
   * Opens a session, runs one read-only statement with the row cap, closes the
   * session. `options` reaches `openSession` and the statement; absent, the driver's defaults apply.
   */
  executeReadOnlyQuery(params: ConnectionParams, sql: string, maxRows?: number, options?: SessionOptions & StatementOptions): Promise<QueryResult>;
  /** Opens a session, dry-runs the statement, closes the session. */
  validateQuery(params: ConnectionParams, sql: string): Promise<QueryValidationResult>;
  /** Opens a reusable read-only session (used by the warehouse connection pool). */
  openSession(params: ConnectionParams, options?: SessionOptions): Promise<WarehouseSession>;
}

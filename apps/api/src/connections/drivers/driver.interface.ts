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

export interface ColumnInfo {
  name: string;
  dataType: string;
  nativeType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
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

export interface DiscoveryDriver extends DatabaseDriver {
  listDatabases(params: ConnectionParams): Promise<DatabaseInfo[]>;
  listSchemas(params: ConnectionParams, database: string): Promise<SchemaInfo[]>;
  listTables(params: ConnectionParams, database: string, schema: string): Promise<TableInfo[]>;
  listColumns(params: ConnectionParams, database: string, schema: string, table: string): Promise<ColumnInfo[]>;
  listForeignKeys(params: ConnectionParams, database: string, schema: string): Promise<ForeignKeyInfo[]>;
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
  listColumnsOfTables?(params: ConnectionParams, database: string, schema: string, tables: readonly string[]): Promise<TableColumn[]>;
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

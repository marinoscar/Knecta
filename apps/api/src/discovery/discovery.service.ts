import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { DataConnection } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { decrypt, getEncryptionKey } from '../common/utils/encryption.util';
import {
  getDiscoveryDriver,
  supportsDiscovery,
  ConnectionParams,
  DiscoveryDriver,
  QueryResult,
  QueryValidationResult,
  SchemaTableCounts,
  ViewDefinitionsResult,
  SessionOptions,
  TableAccess,
  TableColumn,
  TableSearch,
  TableSearchResult,
  StatementOptions,
  WarehouseSession,
  QueryHistoryAccess,
  QueryHistoryCount,
  QueryHistoryOptions,
  QueryHistoryRequest,
  QueryHistoryStatement,
  QueryHistoryWindow,
} from '../connections/drivers';
import { isReadOnlyViolation, SqlDialect, validateReadOnly } from '../connections/drivers/read-only-sql';
import { quoteIdentifier } from '../connections/drivers/query-helpers';
import { classifyWarehouseError } from '../connections/drivers/warehouse-error';
import { type PoolLane, WarehouseConnectionPool } from '../connections/pool/warehouse-connection-pool.service';
import {
  PROFILE_STATEMENT_TIMEOUT_MS,
  ProfileColumnSpec,
  RandomSample,
  RandomSampleFailedError,
  RandomSampleRequest,
  SampleKind,
  buildColumnStatsSql,
  buildTopValuesOfColumnsSql,
  buildTopValuesSql,
  buildUniqueColumnsSql,
  parseColumnStatsRow,
  parseTopValuesOfColumns,
  parseUniqueColumnsRow,
  ParsedColumnStats,
  UniqueColumnCounts,
  profileDialectFor,
  maxIdentifierBytes,
  profileTableRef,
  randomSampleOf,
} from './table-profile-sql';
import {
  PROOF_STATEMENT_TIMEOUT_MS,
  RelationshipProofRequest,
  RelationshipProofResult,
  buildContainmentSql,
  buildIntegerRangeSql,
  buildJoinProbeSql,
  buildKeyCopySql,
  buildUniquenessSql,
  parseContainmentRow,
  parseIntegerRangeRow,
  parseKeyCopyRow,
  parseUniquenessRow,
} from './relationship-proof-sql';
import { KeyReadRequest, KeyReadResult, buildKeyReadSql, keyReadMaxRows, parseKeyRead } from './key-read-sql';
import { crossSourceOfRelation, DEFAULT_CROSS_SOURCE_ROW_CAP, withCrossSourceRelation, type PreparedCrossSource } from '../semantic-models/sources/cross-source-relation';
import { checkedDatasetCte } from '../semantic-models/sources/dataset-relation';
import { tableConcurrency } from '../semantic-models/agent/utils/source-reads';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import type { ProofRelationRef } from './relationship-proof-sql';
import type { ProfileDialect } from './table-profile-sql';

/** The connection's engine has no dialect for SQL built in code (profiling, relationship proof). */
export class ProofNotSupportedError extends Error {
  constructor(dbType: string) {
    super(`Relationship proof is not supported for ${dbType}`);
    this.name = 'ProofNotSupportedError';
  }
}

/**
 * What a statement built in code names for each thing it reads (#673): the
 * quoted table, or, for a query dataset, the name of a CTE that holds its
 * query, with the `WITH` clause to put in front of the statement. The rules of
 * a dataset query are checked here, on every statement and before any
 * connection: a query that does not pass throws `DatasetQueryRefusedError`.
 */
export function relationRefs(
  dialect: ProfileDialect,
  database: string,
  reads: readonly { name: string; of: ProofRelationRef }[],
): { refs: string[]; withClause: string } {
  const ctes: string[] = [];
  const refs = reads.map(({ name, of }) => {
    const cte = of.relation ? checkedDatasetCte(of.relation, dialect, name) : null;
    if (cte === null) return profileTableRef(dialect, database, of.schema, of.table);
    ctes.push(cte);
    return name;
  });
  return { refs, withClause: ctes.length > 0 ? `WITH ${ctes.join(',\n')}\n` : '' };
}

/** Names of the CTEs that hold the query of a query dataset in a statement built in code. */
const FROM_RELATION = 'knecta_from_rows';
const TO_RELATION = 'knecta_to_rows';
const ONE_RELATION = 'knecta_rows';

/** Time limit of a statement over a query dataset of several sources (#676): on each connection and in DuckDB. */
const CROSS_SOURCE_STATEMENT_MS = 60_000;
/** How long the row cap of a cross-source input is kept before the setting is read again. */
const CROSS_SOURCE_ROW_CAP_TTL_MS = 30_000;

/** An idle profiling session is closed after this long: a run uses them in one short phase, and a DuckDB one holds a process. */
const PROFILE_SESSION_IDLE_MS = 60_000;
/**
 * How long a profiling statement waits for a session. A second run on the same
 * connection waits for the first one, statement by statement, instead of
 * losing the evidence of its tables. Every statement has a time limit, so a
 * session comes back; this only bounds a wait that would never end.
 */
const PROFILE_SESSION_WAIT_MS = 30 * 60_000;

/**
 * The pool lane of table profiling (#756): as many sessions as one run
 * profiles tables at a time on a connection, so its workers never wait for each
 * other. A data lake keeps the longer limit of its driver, which also covers
 * the files read over the network.
 */
function profileLane(dialect: ProfileDialect): PoolLane {
  return {
    name: 'profile',
    maxSessions: tableConcurrency(),
    idleMs: PROFILE_SESSION_IDLE_MS,
    acquireTimeoutMs: PROFILE_SESSION_WAIT_MS,
    ...(dialect === 'duckdb' ? {} : { session: { statementTimeoutMs: PROFILE_STATEMENT_TIMEOUT_MS } }),
  };
}

/** The limit of one catalog statement: that of a listing on a connection of its own. */
const CATALOG_STATEMENT_TIMEOUT_MS = 30_000;

/**
 * The pool lane of catalog listings and searches (#1342): browsing reuses
 * sessions and never takes one of the Data Agent. As many as the catalog cache
 * has reads running on a connection. They are closed soon, since each database
 * of a PostgreSQL server needs sessions of its own. The login is checked before
 * each reuse: a session of one that was dropped and created again would list
 * nothing, without an error, where a new session lists everything.
 */
function catalogLane(serverWide: boolean): PoolLane {
  return {
    name: 'catalog',
    maxSessions: 4,
    idleMs: 60_000,
    // A generation run lists many tables at a time: they wait their turn
    acquireTimeoutMs: 5 * 60_000,
    checkLogin: true,
    session: { statementTimeoutMs: CATALOG_STATEMENT_TIMEOUT_MS, ...(serverWide ? { serverWide } : {}) },
  };
}

/**
 * Warehouse timings of one agent statement (DA2.11). `connectMs` is 0 when a
 * pooled session was reused, and null when the driver opened and closed its
 * own connection (no pool) so connect time is inside `executeMs`.
 */
export interface WarehouseCallTimings {
  connectMs: number | null;
  /** Time of the statement itself (execute or dry run). */
  elapsedMs: number;
  reused: boolean;
  pooled: boolean;
}

/** Read-only validator dialect per connection type. */
export function sqlDialectFor(dbType: string): SqlDialect {
  switch (dbType) {
    case 'postgresql':
    case 'snowflake':
    case 'mysql':
    case 'sqlserver':
    case 'databricks':
      return dbType;
    case 's3':
    case 'azure_blob':
      return 'duckdb';
    default:
      return 'generic';
  }
}

/** Why a connection could not be opened. A code, never the driver's text. */
export type ConnectionFailureReason =
  | 'credentials_unreadable'
  | 'authentication_failed'
  | 'permission_denied'
  | 'timeout'
  | 'unreachable'
  | 'connection_failed';

export type ConnectionProbe = { available: true } | { available: false; reasonCode: ConnectionFailureReason };

/** Reads the driver's message to pick a code; an unrecognised message is `connection_failed`. */
function connectionFailureReason(message: string): ConnectionFailureReason {
  if (/authentication failed|incorrect username|invalid (?:user|credential|access key)|signature|private key|passphrase|no pg_hba\.conf entry|jwt token/i.test(message)) {
    return 'authentication_failed';
  }
  if (/permission|denied|not authorized|forbidden/i.test(message)) return 'permission_denied';
  if (/time(?:d)?[\s-]?out/i.test(message)) return 'timeout';
  if (/ECONN|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|terminated|socket/i.test(message)) return 'unreachable';
  return 'connection_failed';
}

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);
  private encryptionKey: Buffer;

  private rowCapRead: { at: number; value: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly warehousePool?: WarehouseConnectionPool,
  ) {
    this.encryptionKey = getEncryptionKey();
  }

  /**
   * #676: the most rows one table of a query over several sources may have,
   * the setting `dataAgent.research.intermediateRowCap`. Read here so that
   * every reader of such a dataset holds the same number without passing it
   * along; kept for half a minute, and the default when it cannot be read.
   */
  async crossSourceRowCap(): Promise<number> {
    const now = Date.now();
    if (this.rowCapRead && now - this.rowCapRead.at < CROSS_SOURCE_ROW_CAP_TTL_MS) return this.rowCapRead.value;
    let value = DEFAULT_CROSS_SOURCE_ROW_CAP;
    try {
      const row = await this.prisma.systemSettings.findUnique({ where: { key: 'global' }, select: { value: true } });
      value = resolveDataAgentSettings((row?.value as { dataAgent?: unknown } | null | undefined)?.dataAgent as never).research.intermediateRowCap;
    } catch {
      value = DEFAULT_CROSS_SOURCE_ROW_CAP;
    }
    this.rowCapRead = { at: now, value };
    return value;
  }

  /**
   * Whether the connection's engine has a catalog Knecta can read. Reads the
   * engine only: no credential is decrypted and nothing connects.
   */
  async supportsCatalog(connectionId: string): Promise<boolean> {
    const connection = await this.prisma.dataConnection.findUnique({ where: { id: connectionId }, select: { dbType: true } });
    if (!connection) throw new NotFoundException(`Connection with ID ${connectionId} not found`);
    return supportsDiscovery(connection.dbType);
  }

  /**
   * Whether the connection opens on `database`, with a reason code when it does
   * not. The driver's own test (no query on data); nothing is stored, and the
   * driver's error text is neither returned nor logged.
   */
  async probeConnection(connectionId: string, database: string): Promise<ConnectionProbe> {
    const connection = await this.findConnection(connectionId);
    let params: ConnectionParams;
    try {
      params = this.toConnectionParams(connection);
    } catch {
      this.logger.warn(`Connection ${connectionId} could not be opened (credentials_unreadable)`);
      return { available: false, reasonCode: 'credentials_unreadable' };
    }
    const result = await getDiscoveryDriver(connection.dbType).testConnection({ ...params, databaseName: database || params.databaseName });
    if (result.success) return { available: true };
    const reasonCode = connectionFailureReason(result.message);
    this.logger.warn(`Connection ${connectionId} could not be opened (${reasonCode})`);
    return { available: false, reasonCode };
  }

  /**
   * Which of the tables exist, whatever the login was granted, and what it may
   * read of them. Null when the engine cannot tell a table that is gone from
   * one the login may not see.
   */
  async listTableAccess(
    connectionId: string,
    database: string,
    tables: readonly { schema: string; table: string }[],
  ): Promise<TableAccess[] | null> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    if (!driver.listTableAccess) return null;
    return driver.listTableAccess(params, database, tables);
  }

  /**
   * Whether the connection's login may change any of the tables (#669): true,
   * false, or null when the engine cannot answer from its catalog. It speaks
   * of these tables only. Read-only catalog query.
   */
  async canWriteTables(
    connectionId: string,
    database: string,
    tables: readonly { schema: string; table: string }[],
  ): Promise<boolean | null> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    if (!driver.canWriteTables) return null;
    return driver.canWriteTables(params, database, tables);
  }

  /**
   * Opens a read-only session of its own, outside the pool, with the caller's
   * statement time limit (#669: the test of a dataset query, whose limit is a
   * setting; a pooled session keeps the fixed limit of agent SQL). Every
   * statement the session takes goes through the read-only validator of the
   * driver first. The caller closes it. Nothing about a statement is logged.
   */
  async openReadOnlySession(connectionId: string, databaseName: string | undefined, options: SessionOptions): Promise<WarehouseSession> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    if (databaseName) params.databaseName = databaseName;
    return getDiscoveryDriver(dbType).openSession(params, options);
  }

  /**
   * List databases on a connection
   */
  async listDatabases(connectionId: string) {
    const databases = await this.onCatalog(connectionId, undefined, (driver, params, on) => driver.listDatabases(params, ...on));

    this.logger.log(`Listed ${databases.length} databases for connection ${connectionId}`);

    return { data: databases };
  }

  /**
   * List schemas in a database
   */
  async listSchemas(connectionId: string, database: string) {
    const schemas = await this.onCatalog(connectionId, database, (driver, params, on) => driver.listSchemas(params, database, ...on));

    this.logger.log(`Listed ${schemas.length} schemas in database ${database} for connection ${connectionId}`);

    return { data: schemas };
  }

  /**
   * List tables in a schema
   */
  async listTables(connectionId: string, database: string, schema: string) {
    const tables = await this.onCatalog(connectionId, database, (driver, params, on) => driver.listTables(params, database, schema, ...on));

    this.logger.log(`Listed ${tables.length} tables in schema ${schema} for connection ${connectionId}`);

    return { data: tables };
  }

  /**
   * One search of the engine's own catalog (#1342), for an engine that has one
   * (`tableSearchReach`). The search text is not logged.
   */
  async searchTables(connectionId: string, search: TableSearch): Promise<{ data: TableSearchResult }> {
    const found = await this.onCatalog(connectionId, search.database, (driver, params, on) => {
      if (!driver.searchTables) throw new Error('Table search is not supported for this type of connection');
      return driver.searchTables(params, search, ...on);
    });

    this.logger.log(`Found ${found.items.length} tables for connection ${connectionId}${found.next === null ? '' : ', and there are more'}`);

    return { data: found };
  }

  /** The number of tables and views per schema (#1342); null on an engine that counts nothing at once. */
  async countTables(connectionId: string, database: string): Promise<{ data: SchemaTableCounts | null }> {
    const counts = await this.onCatalog(connectionId, database, (driver, params, on) =>
      driver.countTables ? driver.countTables(params, database, ...on) : null,
    );
    return { data: counts };
  }

  /**
   * The queries of the views of some schemas, at most `limit` (#1347); null on
   * an engine that tells none. They are content: only their number is logged.
   */
  async listViewDefinitions(connectionId: string, database: string, schemas: readonly string[], limit: number): Promise<{ data: ViewDefinitionsResult | null }> {
    const found = await this.onCatalog(connectionId, database, (driver, params, on) =>
      driver.listViewDefinitions ? driver.listViewDefinitions(params, database, schemas, limit, ...on) : null,
    );
    if (found?.views) this.logger.log(`Read ${found.views.length} view definitions of connection ${connectionId}`);
    return { data: found };
  }

  /** Whether the login of the connection may read the query history of its engine (#1349). */
  async queryHistoryAccess(connectionId: string, options: QueryHistoryOptions): Promise<QueryHistoryAccess> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    return driver.queryHistoryAccess ? driver.queryHistoryAccess(params, options) : { access: 'not_supported' };
  }

  /** How many statements `readQueryHistory` would read, and by how many people. */
  async countQueryHistory(connectionId: string, window: QueryHistoryWindow, options: QueryHistoryOptions): Promise<QueryHistoryCount> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    if (!driver.countQueryHistory) throw new Error('Query history is not supported for this type of connection');
    return driver.countQueryHistory(params, window, options);
  }

  /**
   * The statements people ran on the data source of the connection, newest
   * first, in pages (#1349). Their text is content and only their number is
   * logged. On a session of its own: a read can take minutes.
   */
  async *readQueryHistory(connectionId: string, request: QueryHistoryRequest, options: QueryHistoryOptions): AsyncGenerator<QueryHistoryStatement[], void, undefined> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    if (!driver.readQueryHistory) throw new Error('Query history is not supported for this type of connection');
    let read = 0;
    for await (const page of driver.readQueryHistory(params, request, options)) {
      read += page.length;
      yield page;
    }
    this.logger.log(`Read ${read} past statements of connection ${connectionId}`);
  }

  /** What an administrator of the data source runs so that the login may read its query history; null when Knecta reads none. */
  async queryHistoryGrant(connectionId: string): Promise<string | null> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    return getDiscoveryDriver(dbType).queryHistoryGrant?.(params) ?? null;
  }

  /**
   * List columns for a table. `quiet` writes no log line: for a caller that
   * reads many tables in one request and must not log their names.
   */
  async listColumns(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    options: { quiet?: boolean } = {},
  ) {
    const columns = await this.onCatalog(connectionId, database, (driver, params, on) => driver.listColumns(params, database, schema, table, ...on));

    if (!options.quiet) this.logger.log(`Listed ${columns.length} columns for table ${table} in connection ${connectionId}`);

    return { data: columns };
  }

  /**
   * Names and types of the columns of several tables of one schema, in one
   * statement (#904). A table without a row in the answer was not answered for:
   * it is not a table without columns. On an engine that reads its tables one
   * by one (data lakes) that is every table.
   */
  async listColumnsOfTables(connectionId: string, database: string, schema: string, tables: readonly string[]): Promise<{ data: TableColumn[] }> {
    const columns = await this.onCatalog(connectionId, database, (driver, params, on) =>
      driver.listColumnsOfTables ? driver.listColumnsOfTables(params, database, schema, tables, ...on) : null,
    );
    if (!columns) return { data: [] };

    this.logger.log(`Listed ${columns.length} columns of ${tables.length} tables for connection ${connectionId}`);

    return { data: columns };
  }

  /**
   * Get foreign keys for a schema
   */
  async getForeignKeys(connectionId: string, database: string, schema: string) {
    const foreignKeys = await this.onCatalog(connectionId, database, (driver, params, on) => driver.listForeignKeys(params, database, schema, ...on));

    this.logger.log(`Listed ${foreignKeys.length} foreign keys in schema ${schema} for connection ${connectionId}`);

    return { data: foreignKeys };
  }

  /**
   * Get sample data from a table
   */
  async getSampleData(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    limit: number,
  ) {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const sampleData = await driver.getSampleData(params, database, schema, table, limit);

    this.logger.log(`Retrieved ${sampleData.rows.length} sample rows from table ${table} in connection ${connectionId}`);

    return { data: sampleData };
  }

  /**
   * Get column statistics
   */
  async getColumnStats(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    column: string,
  ) {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const stats = await driver.getColumnStats(params, database, schema, table, column);

    this.logger.log(`Retrieved stats for column ${column} in table ${table} for connection ${connectionId}`);

    return { data: stats };
  }

  /**
   * Check value overlap between child and parent columns
   */
  async getColumnValueOverlap(
    connectionId: string,
    database: string,
    childSchema: string,
    childTable: string,
    childColumn: string,
    parentSchema: string,
    parentTable: string,
    parentColumn: string,
    sampleSize?: number,
  ) {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const overlap = await driver.getColumnValueOverlap(
      params,
      database,
      childSchema,
      childTable,
      childColumn,
      parentSchema,
      parentTable,
      parentColumn,
      sampleSize,
    );

    this.logger.log(
      `Retrieved value overlap for ${childTable}.${childColumn} -> ${parentTable}.${parentColumn} (${overlap.overlapRatio.toFixed(2)} overlap ratio) for connection ${connectionId}`,
    );

    return { data: overlap };
  }

  /**
   * Execute a read-only SQL query on a pooled session (when the pool is
   * available). The warehouse sends at most `maxRows + 1` rows; `truncated`
   * says more existed. `limits` gives the statement less time than its session
   * does (#847).
   */
  async executeQuery(
    connectionId: string,
    sql: string,
    maxRows: number = 100,
    databaseName?: string,
    limits?: StatementOptions,
  ): Promise<{ data: QueryResult; timings: WarehouseCallTimings }> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    if (databaseName) {
      params.databaseName = databaseName;
    }
    const { value: result, timings } = await this.runOnWarehouse(connectionId, dbType, params, sql, {
      pooled: (session) => (limits ? session.query(sql, maxRows, limits) : session.query(sql, maxRows)),
      direct: () => getDiscoveryDriver(dbType).executeReadOnlyQuery(params, sql, maxRows, limits),
    });

    this.logger.log(
      `Executed query returning ${result.rowCount} rows${result.truncated ? ' (truncated)' : ''} ` +
        `for connection ${connectionId} (connect ${timings.connectMs ?? '-'} ms, execute ${timings.elapsedMs} ms)`,
    );

    return { data: result, timings };
  }

  /**
   * Dry-run a read-only SQL query: the warehouse parses and plans it without
   * running it (EXPLAIN). Returns `{ ok: false, error }` with the warehouse's
   * message for a SQL error; throws for a statement that is not read-only and
   * for a connection failure.
   */
  async validateQuery(
    connectionId: string,
    sql: string,
    databaseName?: string,
  ): Promise<{ data: QueryValidationResult; timings: WarehouseCallTimings }> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    if (databaseName) {
      params.databaseName = databaseName;
    }
    const { value, timings } = await this.runOnWarehouse(connectionId, dbType, params, sql, {
      pooled: (session) => session.validate(sql),
      direct: () => getDiscoveryDriver(dbType).validateQuery(params, sql),
    });

    this.logger.log(
      `Dry run ${value.ok ? (value.skipped ? 'skipped' : 'passed') : 'failed'} for connection ${connectionId} ` +
        `(connect ${timings.connectMs ?? '-'} ms, validate ${timings.elapsedMs} ms)`,
    );

    return { data: value, timings };
  }

  /**
   * Runs agent SQL, or with a `lane` a profiling statement, on the warehouse:
   * the read-only validator first (before any connection is opened or taken
   * from the pool), then the statement on a pooled session, or on the driver's
   * own short-lived connection when no pool is available.
   */
  private async runOnWarehouse<T>(
    connectionId: string,
    dbType: string,
    params: ConnectionParams,
    sql: string,
    run: { pooled: (session: WarehouseSession) => Promise<T>; direct: () => Promise<T> },
    lane?: PoolLane,
  ): Promise<{ value: T; timings: WarehouseCallTimings }> {
    try {
      validateReadOnly(sql, { dialect: sqlDialectFor(dbType) });

      if (this.warehousePool) {
        let elapsedMs = 0;
        const lease = await this.warehousePool.withSession({ connectionId, dbType, params, ...(lane ? { lane } : {}) }, async (session) => {
          const start = Date.now();
          try {
            return await run.pooled(session);
          } finally {
            elapsedMs = Date.now() - start;
          }
        });
        return {
          value: lease.value,
          timings: { connectMs: lease.connectMs, elapsedMs, reused: lease.reused, pooled: true },
        };
      }

      const start = Date.now();
      const value = await run.direct();
      return { value, timings: { connectMs: null, elapsedMs: Date.now() - start, reused: false, pooled: false } };
    } catch (error) {
      if (isReadOnlyViolation(error)) {
        // Reason only: the SQL text is never logged here.
        this.logger.warn(
          `Rejected non-read-only statement for connection ${connectionId}: ${error.reason}`,
        );
      }
      throw error;
    }
  }

  /**
   * Get distinct text values for a single column, optionally preferring values
   * from recent rows by ordering an auxiliary timestamp/sequence column DESC
   * before de-duplicating.
   *
   * By default only the first 100 rows are read (`sampleRows`). Pass
   * `sampleRows: null` to read the distinct values of the whole column, up to
   * `limit` (the value index, DA2.14); `orderByColumn` is then ignored.
   * Values are never logged, only their count.
   */
  async getDistinctColumnValues(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    column: string,
    orderByColumn?: string,
    limit: number = 5,
    sampleRows: number | null = 100,
  ): Promise<string[]> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);

    // ------------------------------------------------------------------
    // Identifier quoting helpers
    // ------------------------------------------------------------------
    const dialect = profileDialectFor(dbType);

    // No name is ever changed: a stripped one could be that of another table (#740)
    const quote = (id: string): string => {
      switch (dbType) {
        case 'mysql':
        case 'databricks':
          return `\`${id.replace(/`/g, '``')}\``;
        case 'mssql':
          return `[${id.replace(/]/g, ']]')}]`;
        default:
          // postgresql, snowflake, data lakes
          return quoteIdentifier(id, { schema, table }, maxIdentifierBytes(dialect));
      }
    };

    // Build a fully-qualified table reference (2-part, 3-part, or simple name)
    const tableRef = dialect
      ? profileTableRef(dialect, database, schema, table)
      : `${quote(schema)}.${quote(table)}`;

    // Per-dialect column cast to text
    const castCol = (col: string): string => {
      const q = quote(col);
      switch (dbType) {
        case 'postgresql':
          return `${q}::text`;
        case 'snowflake':
          return `${q}::VARCHAR`;
        case 'mysql':
          return `CAST(${q} AS CHAR(250))`;
        case 'mssql':
          return `CAST(${q} AS NVARCHAR(250))`;
        case 'databricks':
          return `CAST(${q} AS STRING)`;
        case 's3':
        case 'azure_blob':
          return `${q}::text`; // DuckDB supports PostgreSQL-style casts
        default:
          return `${q}::text`;
      }
    };

    // ------------------------------------------------------------------
    // Build SQL
    // ------------------------------------------------------------------
    const quotedCol = quote(column);
    const castedCol = castCol(column);
    let sql: string;

    if (sampleRows === null) {
      sql = dbType === 'mssql'
        ? `SELECT DISTINCT TOP ${limit} ${castedCol} AS value
FROM ${tableRef}
WHERE ${quotedCol} IS NOT NULL`
        : `SELECT DISTINCT ${castedCol} AS value
FROM ${tableRef}
WHERE ${quotedCol} IS NOT NULL
LIMIT ${limit}`;
    } else if (dbType === 'mssql') {
      if (orderByColumn) {
        const quotedOrderBy = quote(orderByColumn);
        sql = `SELECT DISTINCT TOP ${limit} ${castCol(column)} AS value
FROM (
  SELECT TOP ${sampleRows} ${quotedCol}, ${quotedOrderBy}
  FROM ${tableRef}
  WHERE ${quotedCol} IS NOT NULL
  ORDER BY ${quotedOrderBy} DESC
) sub`;
      } else {
        sql = `SELECT DISTINCT TOP ${limit} ${castCol(column)} AS value
FROM (
  SELECT TOP ${sampleRows} ${quotedCol}
  FROM ${tableRef}
  WHERE ${quotedCol} IS NOT NULL
) sub`;
      }
    } else {
      if (orderByColumn) {
        const quotedOrderBy = quote(orderByColumn);
        sql = `SELECT DISTINCT ${castedCol} AS value
FROM (
  SELECT ${quotedCol}, ${quotedOrderBy}
  FROM ${tableRef}
  WHERE ${quotedCol} IS NOT NULL
  ORDER BY ${quotedOrderBy} DESC
  LIMIT ${sampleRows}
) sub
LIMIT ${limit}`;
      } else {
        sql = `SELECT DISTINCT ${castedCol} AS value
FROM (
  SELECT ${quotedCol}
  FROM ${tableRef}
  WHERE ${quotedCol} IS NOT NULL
  LIMIT ${sampleRows}
) sub
LIMIT ${limit}`;
      }
    }

    // ------------------------------------------------------------------
    // Execute and extract
    // ------------------------------------------------------------------
    const queryParams = { ...params, databaseName: database };
    const result = await driver.executeReadOnlyQuery(queryParams, sql, limit);
    const values = result.rows.map(row => String(row[0]));

    this.logger.log(
      `Retrieved ${values.length} distinct values for column ${column} in table ${table} for connection ${connectionId}`,
    );

    return values;
  }

  /**
   * The catalog comment of a table (SMQ.6), or null. Only PostgreSQL reads
   * one today; other drivers return null.
   */
  async getTableComment(connectionId: string, database: string, schema: string, table: string) {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const comment = await driver.getTableComment(params, database, schema, table);
    return { data: comment };
  }

  /** Declared unique constraints of a table (SMQ.6); none for engines that do not expose them. */
  async listUniqueConstraints(connectionId: string, database: string, schema: string, table: string) {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const constraints = await driver.listUniqueConstraints(params, database, schema, table);
    return { data: constraints };
  }

  /**
   * Profile statistics of some columns of one table over a sample of about
   * `sampleRows` rows (SMQ.6): random rows when `random` asks for them and the
   * engine can take them of this table (#1345), else the first ones; the
   * answer says which (`sampleKind`). Sampled row count, and per column the
   * distinct count, empty count and, for numeric and date columns, min and
   * max as text. One read-only statement built in code, sent through the
   * read-only validator. A failed random sample is a `RandomSampleFailedError`. Throws when the engine has no profiling dialect or
   * the statement fails; the caller decides what is inconclusive. Values are
   * never logged.
   */
  async profileColumnStats(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: ProfileColumnSpec[],
    sampleRows: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: { sampledRows: number | null; columns: ParsedColumnStats[]; sampleKind: SampleKind; tooFewRows?: boolean } }> {
    let sample: RandomSample | null = null;
    const result = await this.runTableProfile(connectionId, database, 1, (dialect) => {
      sample = random ? randomSampleOf(dialect, sampleRows, random.rowCountEstimate) : null;
      return buildColumnStatsSql(profileTableRef(dialect, database, schema, table), columns, sampleRows, sample, dialect);
    }).catch((error: unknown) => {
      throw sample ? new RandomSampleFailedError(error) : error;
    });
    const drawn = sample as RandomSample | null;
    const row = result.rows[0] ?? [];
    const read = parseColumnStatsRow(row, columns.length);
    const rows = read.sampledRows ?? 0;
    // An exact number was asked for and the table has fewer rows: all of them were read, as first rows are
    const heldAll = drawn?.maxRows === null && rows < sampleRows;
    const parsed = {
      ...read,
      sampleKind: drawn && !heldAll ? ('random' as const) : ('first_rows' as const),
      ...(drawn && rows < drawn.leastRows ? { tooFewRows: true } : {}),
    };
    this.logger.log(
      `Profiled ${columns.length} columns of table ${table} for connection ${connectionId} (${parsed.sampledRows ?? '-'} sampled rows, ${parsed.sampleKind})`,
    );
    return { data: parsed };
  }

  /**
   * The `limit` most frequent non-blank values of one column in a sample of
   * about `sampleRows` rows, as text (SMQ.6): its first non-null rows, or
   * random ones as in `profileColumnStats`. For one column; a
   * table is profiled with `getTopValuesOfColumns`. Values are never logged,
   * only their count.
   */
  async getTopColumnValues(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    column: string,
    sampleRows: number,
    limit: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: string[] }> {
    const result = await this.runTableProfile(connectionId, database, limit, (dialect) =>
      buildTopValuesSql(profileTableRef(dialect, database, schema, table), column, sampleRows, limit, random && randomSampleOf(dialect, sampleRows, random.rowCountEstimate), dialect),
    );
    const values = result.rows.map((r) => (r[0] === null || r[0] === undefined ? '' : String(r[0]))).filter((v) => v !== '');
    this.logger.log(`Retrieved ${values.length} top values for column ${column} in table ${table} for connection ${connectionId}`);
    return { data: values };
  }

  /**
   * The `limit` most frequent non-blank values of each of some columns, as
   * text, in the order of `columns` (#756): one statement over the rows that
   * `profileColumnStats` reads with the same arguments, at most `PROFILE_COLUMNS_PER_STATEMENT`
   * columns. Values are never logged, only their count.
   */
  async getTopValuesOfColumns(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: string[],
    sampleRows: number,
    limit: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: string[][] }> {
    const result = await this.runTableProfile(connectionId, database, columns.length * limit, (dialect) =>
      buildTopValuesOfColumnsSql(profileTableRef(dialect, database, schema, table), columns, sampleRows, limit, random && randomSampleOf(dialect, sampleRows, random.rowCountEstimate), dialect),
    );
    const values = parseTopValuesOfColumns(result.rows, columns.length);
    this.logger.log(
      `Retrieved ${values.reduce((n, v) => n + v.length, 0)} top values for ${columns.length} columns of table ${table} for connection ${connectionId}`,
    );
    return { data: values };
  }

  /**
   * Row, distinct and non-null counts of some columns over the whole table, not
   * a sample (#775): one statement, at most `PROFILE_COLUMNS_PER_STATEMENT`
   * columns. Counts only, never a value.
   */
  async countUniqueColumns(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: string[],
  ): Promise<{ data: UniqueColumnCounts }> {
    const result = await this.runTableProfile(connectionId, database, 1, (dialect) =>
      buildUniqueColumnsSql(profileTableRef(dialect, database, schema, table), columns, dialect),
    );
    const counts = parseUniqueColumnsRow(result.rows[0] ?? [], columns.length);
    this.logger.log(
      `Counted ${columns.length} possible unique keys over table ${table} for connection ${connectionId} (${counts.rowCount ?? '-'} rows)`,
    );
    return { data: counts };
  }

  /** One profiling statement built in code, on a session of the profiling lane. Throws when the engine has no profiling dialect. */
  private async runTableProfile(connectionId: string, database: string, maxRows: number, build: (dialect: ProfileDialect) => string): Promise<QueryResult> {
    const { params: stored, dbType } = await this.getConnectionParams(connectionId);
    const dialect = profileDialectFor(dbType);
    if (!dialect) {
      throw new Error(`Profiling is not supported for ${dbType}`);
    }
    const params = { ...stored, databaseName: database };
    const sql = build(dialect);
    const lane = profileLane(dialect);
    const { value } = await this.runOnWarehouse(
      connectionId,
      dbType,
      params,
      sql,
      {
        pooled: (session) => session.query(sql, maxRows),
        direct: () => getDiscoveryDriver(dbType).executeReadOnlyQuery(params, sql, maxRows, lane.session),
      },
      lane,
    );
    return value;
  }

  /**
   * One statement of the relationship proof (SMQ.7, #315), built in code from
   * table and column names (`relationship-proof-sql.ts`), sent through the
   * read-only validator and the driver's read-only path. Returns counts only;
   * never a warehouse value. A side that is a query dataset (#673) is read
   * through its query, written as a CTE in front of the statement: the rules of
   * a dataset query are checked first (`DatasetQueryRefusedError`, before any
   * connection), and the whole statement then takes the same path, the
   * validator on the final text and the read-only session of the engine. Throws `ProofNotSupportedError` for an engine
   * without a dialect, and the driver's error when the statement fails: the
   * caller makes the relationship `inconclusive`. Nothing here is logged but
   * the statement kind and the table names.
   */
  async runRelationshipProof(
    connectionId: string,
    database: string,
    request: RelationshipProofRequest,
  ): Promise<{ data: RelationshipProofResult }> {
    // #676: a statement that reads one query dataset over several sources runs in DuckDB, on no connection
    if (request.kind === 'uniqueness' || request.kind === 'integer_range') {
      const cross = crossSourceOfRelation(request.relation);
      if (cross) {
        const result =
          request.kind === 'uniqueness'
            ? parseUniquenessRow((await this.runOverCrossSource(cross, request, (tableRef) => buildUniquenessSql({ tableRef, columns: request.columns }), 1)).rows[0])
            : parseIntegerRangeRow((await this.runOverCrossSource(cross, request, (tableRef) => buildIntegerRangeSql({ tableRef, columns: [request.column] }), 1)).rows[0]);
        this.logger.debug?.(`Relationship proof statement ${request.kind} ran over a query dataset of ${cross.sourceKeys.length} sources`);
        return { data: result };
      }
    }
    if (request.kind === 'key_copy') {
      const cross = crossSourceOfRelation(request.relation);
      if (cross) {
        const { rows } = await this.runOverCrossSource(cross, request, (tableRef) => buildKeyCopySql({ ...request, tableRef }), 1);
        this.logger.debug?.(`Relationship proof statement ${request.kind} ran over a query dataset of ${cross.sourceKeys.length} sources`);
        return { data: parseKeyCopyRow(rows[0]) };
      }
    }
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const dialect = profileDialectFor(dbType);
    if (!dialect) throw new ProofNotSupportedError(dbType);
    const run = (sql: string, maxRows: number) =>
      this.runProofQuery(dbType, { ...params, databaseName: database }, sql, maxRows, { statementTimeoutMs: PROOF_STATEMENT_TIMEOUT_MS });
    // A query dataset is read through its query, as a CTE in front of the statement (#673)
    const one = (of: ProofRelationRef) => {
      const { refs, withClause } = relationRefs(dialect, database, [{ name: ONE_RELATION, of }]);
      return { tableRef: refs[0], withClause };
    };
    const both = (from: ProofRelationRef & { columns: string[] }, to: ProofRelationRef & { columns: string[] }) => {
      const { refs, withClause } = relationRefs(dialect, database, [
        { name: FROM_RELATION, of: from },
        { name: TO_RELATION, of: to },
      ]);
      return { from: { tableRef: refs[0], columns: from.columns }, to: { tableRef: refs[1], columns: to.columns }, withClause };
    };
    let data: RelationshipProofResult;
    switch (request.kind) {
      case 'uniqueness': {
        const { tableRef, withClause } = one(request);
        const r = await run(withClause + buildUniquenessSql({ tableRef, columns: request.columns }, dialect), 1);
        data = parseUniquenessRow(r.rows[0]);
        break;
      }
      case 'containment': {
        const { from, to, withClause } = both(request.from, request.to);
        data = parseContainmentRow((await run(withClause + buildContainmentSql(from, to, request.castToText, dialect), 1)).rows[0]);
        break;
      }
      case 'probe': {
        const { from, to, withClause } = both(request.from, request.to);
        data = { hit: (await run(withClause + buildJoinProbeSql(from, to, request.castToText, dialect), 1)).rows.length > 0 };
        break;
      }
      case 'integer_range': {
        const { tableRef, withClause } = one(request);
        const r = await run(withClause + buildIntegerRangeSql({ tableRef, columns: [request.column] }, dialect), 1);
        data = parseIntegerRangeRow(r.rows[0]);
        break;
      }
      case 'key_copy': {
        const { tableRef, withClause } = one(request);
        data = parseKeyCopyRow((await run(withClause + buildKeyCopySql({ ...request, tableRef }, dialect), 1)).rows[0]);
        break;
      }
    }
    this.logger.debug?.(`Relationship proof statement ${request.kind} ran for connection ${connectionId}`);
    return { data };
  }

  /**
   * One read of the proof across sources (#645): a sample of the distinct key
   * values of a table, which of them a table holds, or how many. The values go
   * to the caller only: nothing of them is logged here.
   */
  async readKeys(connectionId: string, database: string, request: KeyReadRequest): Promise<{ data: KeyReadResult }> {
    // #676: the keys of a query dataset over several sources are read in DuckDB, on no connection
    const cross = crossSourceOfRelation(request.table.relation);
    if (cross) {
      const result = await this.runOverCrossSource(cross, request.table, (ref) => buildKeyReadSql('duckdb', ref, request), keyReadMaxRows(request));
      this.logger.debug?.(`Key read ${request.kind} ran over a query dataset of ${cross.sourceKeys.length} sources`);
      return { data: parseKeyRead(request, result.rows) };
    }
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const dialect = profileDialectFor(dbType);
    if (!dialect) throw new ProofNotSupportedError(dbType);
    const { refs, withClause } = relationRefs(dialect, database, [{ name: ONE_RELATION, of: request.table }]);
    const sql = withClause + buildKeyReadSql(dialect, refs[0], request);
    const result = await this.runProofQuery(dbType, { ...params, databaseName: database }, sql, keyReadMaxRows(request), {
      statementTimeoutMs: PROOF_STATEMENT_TIMEOUT_MS,
    });
    this.logger.debug?.(`Key read ${request.kind} ran for connection ${connectionId}`);
    return { data: parseKeyRead(request, result.rows) };
  }

  /**
   * #676: one statement built in code over a query dataset of several sources.
   * Each table of the query is read on its own connection (read-only path, row
   * cap: over it nothing runs and the call fails with `input_too_large`), the
   * rows are loaded into a locked DuckDB session, and the statement, with the
   * checked query in front as a CTE, passes the read-only validator and runs
   * there. The tables are read again for every statement.
   */
  private runOverCrossSource(prepared: PreparedCrossSource, of: ProofRelationRef, build: (tableRef: string) => string, maxRows: number): Promise<QueryResult> {
    const { refs, withClause } = relationRefs('duckdb', '', [{ name: ONE_RELATION, of: { ...of, relation: { ...of.relation!, inDuckDb: true } } }]);
    const sql = withClause + build(refs[0]);
    return withCrossSourceRelation(this, prepared, { statementTimeoutMs: CROSS_SOURCE_STATEMENT_MS }, (session) => session.query(sql, maxRows));
  }

  /**
   * Proof and key-read SQL built in code: the read-only validator, then the
   * driver's read-only path, on a session of its own.
   */
  private async runProofQuery(dbType: string, params: ConnectionParams, sql: string, maxRows: number, options: SessionOptions): Promise<QueryResult> {
    validateReadOnly(sql, { dialect: sqlDialectFor(dbType) });
    return getDiscoveryDriver(dbType).executeReadOnlyQuery(params, sql, maxRows, options);
  }

  /**
   * Runs a catalog call of the driver on a session of the `catalog` lane, given
   * to it as `on`; without one where the driver opens its own (data lakes) or
   * there is no pool. A session that turns out to be lost is replaced once: the
   * calls only read.
   */
  private async onCatalog<T>(
    connectionId: string,
    database: string | undefined,
    call: (driver: DiscoveryDriver, params: ConnectionParams, on: [] | [WarehouseSession]) => Promise<T> | T,
  ): Promise<T> {
    const { params, dbType } = await this.getConnectionParams(connectionId);
    const driver = getDiscoveryDriver(dbType);
    const pool = this.warehousePool;
    if (!pool || !driver.catalogReach) return call(driver, params, []);

    const on = driver.catalogReach === 'database' && database ? { ...params, databaseName: database } : params;
    const target = { connectionId, dbType, params: on, lane: catalogLane(!on.databaseName) };
    let started = false;
    const run = async () =>
      (
        await pool.withSession(target, async (session) => {
          started = true;
          return call(driver, params, [session]);
        })
      ).value;
    try {
      return await run();
    } catch (error) {
      if (!started || classifyWarehouseError(error).class !== 'connection') throw error;
      return run();
    }
  }

  /**
   * Get connection params for a connection
   */
  private async getConnectionParams(
    connectionId: string,
  ): Promise<{ params: ConnectionParams; dbType: string }> {
    const connection = await this.findConnection(connectionId);
    return { params: this.toConnectionParams(connection), dbType: connection.dbType };
  }

  private async findConnection(connectionId: string): Promise<DataConnection> {
    const connection = await this.prisma.dataConnection.findUnique({ where: { id: connectionId } });
    if (!connection) throw new NotFoundException(`Connection with ID ${connectionId} not found`);
    return connection;
  }

  /** Decrypts the stored credential; throws when it cannot be read. */
  private toConnectionParams(connection: DataConnection): ConnectionParams {
    const options = (connection.options as Record<string, unknown>) || undefined;
    // The database of a data lake is the bucket or container its options name
    const configured = profileDialectFor(connection.dbType) === 'duckdb' ? (options?.bucket ?? options?.containerName) : undefined;
    return {
      host: connection.host,
      port: connection.port,
      databaseName: (configured as string | undefined) || connection.databaseName || undefined,
      username: connection.username || undefined,
      password: connection.encryptedCredential ? decrypt(connection.encryptedCredential, this.encryptionKey) : undefined,
      useSsl: connection.useSsl,
      options,
    };
  }
}

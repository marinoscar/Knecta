import {
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  TableInfo,
  ColumnInfo,
  TableColumn,
  ForeignKeyInfo,
  SampleDataResult,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  QueryColumn,
  QueryResult,
  QueryValidationResult,
  SessionOptions,
  StatementOptions,
  WarehouseSession,
} from './driver.interface';
import { errorMessage, isDryRunnable, quoteAddress, quoteIdentifier, statementErrorPlace, stripTrailingSemicolons, withStatementErrorPlace } from './query-helpers';
import { DuckDBSession, DuckDBSessionOptions, ViewLocation, validateReadOnly, mapDuckDBType } from './duckdb.util';
import { isStatementTimeout, timeLimited, withinTimeLimit, type TimeLimitedSession } from './duckdb-tables';
import { catalogOf, hasReservedName, mayNameOwnTables, withoutReservedNames, withRealNames } from './reserved-lake-names';
import { assertInLakeFolder, assertReadsNoFile, hasLakeFolder } from './lake-path';
import { analyzeSql } from '../../data-agent/agent/sql/sql-analysis';
import { createConcurrencyLimiter } from '../../semantic-models/agent/utils/concurrency';
import { AsyncResource } from 'async_hooks';

/**
 * Time limit of a statement on a data lake when the caller gives none: agent
 * SQL on a pooled session, dry runs, profiles, and the reads of one table
 * (columns, sample rows, statistics, overlap). Higher than the 30 s of the
 * databases, because the files are read over the network.
 */
export const LAKE_STATEMENT_TIMEOUT_MS = 120_000;

/**
 * DuckDB processes that read the columns of many tables at once (#1136), over
 * the whole API process. One process reads one footer at a time (the binding
 * queues the statements of a database), so this is the number of tables read
 * at a time. Each gets this share of `DUCKDB_MEMORY_LIMIT`.
 */
export const LAKE_COLUMN_SESSIONS = 8;
/** A further session is opened only for this many more tables: opening one has its own cost. */
const TABLES_PER_SESSION = 4;
const columnSessions = createConcurrencyLimiter(LAKE_COLUMN_SESSIONS);

// ==========================================
// Table manifest entry (stored in params.options.tableManifest)
// ==========================================

export interface TableManifestEntry {
  /** Full Parquet URI (single-file or glob pattern for partitioned). */
  uri: string;
  /** Whether the URI is a glob pattern over a partitioned folder. */
  partitioned: boolean;
}

/** A table as a statement names it; a part the statement leaves out is null. */
export interface LakeTableRef {
  database: string | null;
  schema: string | null;
  name: string;
}

/** A table a statement reads, and the files behind it. */
export interface LakeView extends TableManifestEntry {
  ref: LakeTableRef;
}

// ==========================================
// Abstract base class
// ==========================================

/**
 * Shared implementation for S3 and Azure Blob Storage drivers.
 *
 * All schema introspection and SQL execution is delegated to an ephemeral
 * DuckDB in-process session.  Subclasses implement the storage-specific listing
 * operations (testConnection, listDatabases, listSchemas, listTables) and the
 * URI / session-options builders used by the shared DuckDB methods.
 */
export abstract class DataLakeBaseDriver implements DiscoveryDriver {
  /** Time limit of each statement of a table read; tests set a short one. */
  protected readTimeoutMs = LAKE_STATEMENT_TIMEOUT_MS;

  // ----------------------------------------
  // Abstract — storage-specific listing
  // ----------------------------------------

  abstract testConnection(params: ConnectionParams): Promise<ConnectionTestResult>;

  abstract listDatabases(params: ConnectionParams): Promise<DatabaseInfo[]>;

  abstract listSchemas(params: ConnectionParams, database: string): Promise<SchemaInfo[]>;

  abstract listTables(
    params: ConnectionParams,
    database: string,
    schema: string,
  ): Promise<TableInfo[]>;

  // ----------------------------------------
  // Abstract — URI / session builders
  // ----------------------------------------

  /**
   * Returns the storage type handled by this driver.  Used when building
   * DuckDBSessionOptions.
   */
  abstract getStorageType(): 's3' | 'azure_blob';

  /**
   * Returns the URI for a single-file Parquet table.
   * e.g. s3://bucket/schema/table.parquet
   */
  protected abstract buildParquetUri(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
  ): string;

  /**
   * Returns the glob URI for a partitioned Parquet folder.
   * e.g. s3://bucket/schema/table/**\/*.parquet
   */
  protected abstract buildPartitionedUri(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
  ): string;

  /**
   * Builds the DuckDBSessionOptions for the given connection parameters.
   * Implemented by each subclass because credential shapes differ between
   * S3 and Azure Blob.
   */
  protected abstract buildSessionOptions(params: ConnectionParams): DuckDBSessionOptions;

  /**
   * Determines whether the given table reference is a partitioned dataset
   * (folder of Parquet files) rather than a single Parquet file.
   *
   * Subclasses implement this using cloud-SDK listing calls.
   */
  protected abstract isPartitionedDataset(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
  ): Promise<boolean>;

  /**
   * Which of these tables of one folder are folders of files (`true`) and which
   * a single file, from one listing of the folder: the answer of
   * `isPartitionedDataset` for each. A table it cannot tell is left out.
   */
  protected abstract partitionedTables(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
  ): Promise<Map<string, boolean>>;

  // ----------------------------------------
  // Concrete: listForeignKeys — always empty
  // ----------------------------------------

  /**
   * Parquet files have no relational constraints.  Always returns an empty
   * array so the Semantic Model agent falls back to heuristic and
   * value-overlap relationship discovery.
   */
  async listForeignKeys(
    _params: ConnectionParams,
    _database: string,
    _schema: string,
  ): Promise<ForeignKeyInfo[]> {
    return [];
  }

  // ----------------------------------------
  // Concrete: listColumns via DuckDB DESCRIBE
  // ----------------------------------------

  async listColumns(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
  ): Promise<ColumnInfo[]> {
    // Refuses a name that cannot be quoted before anything is listed or read
    quoteAddress({ database, schema, table });
    const isPartitioned = await this.isPartitionedDataset(params, database, schema, table);
    const uri = isPartitioned
      ? this.buildPartitionedUri(params, database, schema, table)
      : this.buildParquetUri(params, database, schema, table);

    return this.readTables(params, async (session, register) => {
      // Register under a predictable internal view name to avoid collisions
      const viewName = '__list_columns_target';
      await register(viewName, uri, isPartitioned);

      // DESCRIBE returns: column_name, column_type, null, key, default, extra
      const { columns, rows } = await session.query(`DESCRIBE "${viewName}"`);

      return rows.map((row) => this.mapDescribeRow(row, columns));
    });
  }

  // ----------------------------------------
  // Concrete: listColumnsOfTables
  // ----------------------------------------

  /**
   * `listColumns` for many tables of one folder (#1136, the contract of #904):
   * one listing of the folder, then the tables are shared out among a few
   * sessions that each read one table after the other. A table that cannot be
   * read is left out, so that `listColumns` gives it its own error.
   */
  async listColumnsOfTables(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
  ): Promise<TableColumn[]> {
    const names = [...new Set(tables)].filter((table) => {
      try {
        quoteAddress({ database, schema, table });
        return true;
      } catch {
        return false;
      }
    });
    if (names.length === 0) return [];
    const queue = [...(await this.partitionedTables(params, database, schema, names))];
    const out: TableColumn[] = [];
    let next = 0;

    const work = async () => {
      // Another read may have taken its turn while the tables ran out
      if (next >= queue.length) return;
      const session = await DuckDBSession.create(this.buildSessionOptions(params), {
        killable: true,
        memoryShare: LAKE_COLUMN_SESSIONS,
      });
      const limited = timeLimited(session, this.readTimeoutMs);
      try {
        while (next < queue.length) {
          const [table, partitioned] = queue[next++];
          try {
            // In the `try`: a name that is refused is one table left out, not the end of the others
            const uri = partitioned
              ? this.buildPartitionedUri(params, database, schema, table)
              : this.buildParquetUri(params, database, schema, table);
            const { columns, rows } = await limited.within(() => session.describeParquet(uri, partitioned));
            for (const row of rows) {
              const { name, dataType } = this.mapDescribeRow(row, columns);
              out.push({ table, name, dataType });
            }
          } catch (error) {
            // The session is gone: the others go on with the rest
            if (isStatementTimeout(error) || errorMessage(error).startsWith('connection closed:')) return;
          }
        }
      } finally {
        await session.close();
      }
    };

    const sessions = Math.min(LAKE_COLUMN_SESSIONS, Math.ceil(queue.length / TABLES_PER_SESSION));
    // `bind`: a read that waits for its turn is started by another request, and keeps its own time budget
    const results = await Promise.allSettled(Array.from({ length: sessions }, () => columnSessions(AsyncResource.bind(work))));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed && out.length === 0) throw failed.reason;
    return out;
  }

  // ----------------------------------------
  // Concrete: getSampleData
  // ----------------------------------------

  async getSampleData(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    limit = 5,
  ): Promise<SampleDataResult> {
    // Refuses a name that cannot be quoted before anything is listed or read
    quoteAddress({ database, schema, table });
    const view = quoteIdentifier(table, { database, schema, table });
    const isPartitioned = await this.isPartitionedDataset(params, database, schema, table);
    const uri = isPartitioned
      ? this.buildPartitionedUri(params, database, schema, table)
      : this.buildParquetUri(params, database, schema, table);

    return this.readTables(params, async (session, register) => {
      await register(table, uri, isPartitioned);

      const { columns, rows } = await session.query(
        `SELECT * FROM ${view} LIMIT ${limit}`,
      );

      return { columns, rows };
    });
  }

  // ----------------------------------------
  // Concrete: getColumnStats
  // ----------------------------------------

  async getColumnStats(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
    column: string,
  ): Promise<ColumnStatsResult> {
    // Refuses a name that cannot be quoted before anything is listed or read
    quoteAddress({ database, schema, table });
    const view = quoteIdentifier(table, { database, schema, table });
    const col = quoteIdentifier(column, { database, schema, table });
    const isPartitioned = await this.isPartitionedDataset(params, database, schema, table);
    const uri = isPartitioned
      ? this.buildPartitionedUri(params, database, schema, table)
      : this.buildParquetUri(params, database, schema, table);

    return this.readTables(params, async (session, register) => {
      await register(table, uri, isPartitioned);

      const aggregateSql = `
        SELECT
          COUNT(DISTINCT ${col})              AS distinct_count,
          COUNT(*) FILTER (WHERE ${col} IS NULL) AS null_count,
          COUNT(*)                            AS total_count,
          MIN(${col})                         AS min_val,
          MAX(${col})                         AS max_val
        FROM ${view}
      `;

      const { rows: statsRows } = await session.query(aggregateSql);
      const statsRow = statsRows[0] ?? [];

      const sampleSql = `
        SELECT DISTINCT ${col} AS val
        FROM ${view}
        WHERE ${col} IS NOT NULL
        LIMIT 10
      `;
      const { rows: sampleRows } = await session.query(sampleSql);

      return {
        distinctCount: Number(statsRow[0] ?? 0),
        nullCount: Number(statsRow[1] ?? 0),
        totalCount: Number(statsRow[2] ?? 0),
        min: statsRow[3],
        max: statsRow[4],
        sampleValues: sampleRows.map((r) => r[0]),
      };
    });
  }

  // ----------------------------------------
  // Concrete: getColumnValueOverlap
  // ----------------------------------------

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
    // Refuses a name that cannot be quoted before anything is listed or read
    quoteAddress(child);
    quoteAddress(parent);
    const childCol = quoteIdentifier(childColumn, child);
    const parentCol = quoteIdentifier(parentColumn, parent);
    const [childIsPartitioned, parentIsPartitioned] = await Promise.all([
      this.isPartitionedDataset(params, database, childSchema, childTable),
      this.isPartitionedDataset(params, database, parentSchema, parentTable),
    ]);

    const childUri = childIsPartitioned
      ? this.buildPartitionedUri(params, database, childSchema, childTable)
      : this.buildParquetUri(params, database, childSchema, childTable);

    const parentUri = parentIsPartitioned
      ? this.buildPartitionedUri(params, database, parentSchema, parentTable)
      : this.buildParquetUri(params, database, parentSchema, parentTable);

    return this.readTables(params, async (session, register) => {
      // Register both tables — use distinct view names to avoid aliasing issues
      const childView = '__overlap_child';
      const parentView = '__overlap_parent';

      await register(childView, childUri, childIsPartitioned);
      await register(parentView, parentUri, parentIsPartitioned);

      const sql = `
        WITH child_sample AS (
          SELECT ${childCol} AS val
          FROM "${childView}"
          LIMIT ${sampleSize}
        ),
        child_stats AS (
          SELECT
            COUNT(DISTINCT val)                        AS distinct_count,
            COUNT(*) FILTER (WHERE val IS NULL)        AS null_count,
            COUNT(*)                                   AS total_count
          FROM child_sample
        ),
        child_vals AS (
          SELECT DISTINCT CAST(val AS VARCHAR) AS val
          FROM child_sample
          WHERE val IS NOT NULL
        ),
        parent_vals AS (
          SELECT DISTINCT CAST(${parentCol} AS VARCHAR) AS val
          FROM "${parentView}"
          WHERE ${parentCol} IS NOT NULL
          LIMIT ${sampleSize}
        )
        SELECT
          cs.distinct_count     AS child_distinct_count,
          cs.null_count         AS child_null_count,
          cs.total_count        AS child_sample_size,
          (SELECT COUNT(*) FROM parent_vals)                                           AS parent_distinct_count,
          (SELECT COUNT(*) FROM child_vals cv INNER JOIN parent_vals pv ON cv.val = pv.val) AS overlap_count
        FROM child_stats cs
      `;

      const { rows } = await session.query(sql);
      const row = rows[0] ?? [];

      const childDistinctCount = Number(row[0] ?? 0);
      const childNullCount = Number(row[1] ?? 0);
      const childSampleSize = Number(row[2] ?? 0);
      const parentDistinctCount = Number(row[3] ?? 0);
      const overlapCount = Number(row[4] ?? 0);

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
    });
  }

  // ----------------------------------------
  // Concrete: executeReadOnlyQuery
  // ----------------------------------------

  async executeReadOnlyQuery(
    params: ConnectionParams,
    sql: string,
    maxRows = 100,
    options?: SessionOptions & StatementOptions,
  ): Promise<QueryResult> {
    // Validate first: exactly one read-only statement (shared validator)
    validateReadOnly(sql);
    const session = await this.openSession(params, options);
    try {
      return await session.query(sql, maxRows, options);
    } finally {
      await session.close();
    }
  }

  async validateQuery(params: ConnectionParams, sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql);
    const session = await this.openSession(params);
    try {
      return await session.validate(sql);
    } finally {
      await session.close();
    }
  }

  /**
   * Opens a DuckDB session with the connection's credentials and locks it
   * down (local files off, extensions frozen, configuration locked) before
   * any agent SQL can reach it. The lock lasts for the life of the session,
   * so a pooled session stays locked. Without a time limit from the caller it
   * is `LAKE_STATEMENT_TIMEOUT_MS`.
   */
  async openSession(params: ConnectionParams, options: SessionOptions = {}): Promise<WarehouseSession> {
    const limitMs = hasTimeLimit(options.statementTimeoutMs) ? options.statementTimeoutMs : LAKE_STATEMENT_TIMEOUT_MS;
    // Only a process of its own can be stopped when the time limit fires (#686)
    const session = await DuckDBSession.create(this.buildSessionOptions(params), { killable: true });
    try {
      await session.lockDown();
    } catch (error) {
      await session.close();
      throw error;
    }
    const folders = new LakeFolders(
      (database) => this.listSchemas(params, database),
      (database, schema) => this.listTables(params, database, schema),
    );
    return new DataLakeSession(session, (sql) => this.resolveViews(params, sql, folders), limitMs, hasLakeFolder(params));
  }

  // ----------------------------------------
  // Private helpers
  // ----------------------------------------

  /**
   * Runs `use` on a session of its own and closes it. Each view it registers
   * (DuckDB reads the footers of the files) and each statement has the time
   * limit; past it the process of the session is killed and the read fails
   * with `statement timeout` (#686).
   */
  private async readTables<T>(
    params: ConnectionParams,
    use: (session: TimeLimitedSession, register: (view: string, uri: string, partitioned: boolean) => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const session = await DuckDBSession.create(this.buildSessionOptions(params), { killable: true });
    const limited = timeLimited(session, this.readTimeoutMs);
    try {
      return await use(limited, (view, uri, partitioned) =>
        limited.within(() => (partitioned ? session.registerPartitionedView(view, uri) : session.registerView(view, uri))),
      );
    } finally {
      await session.close();
    }
  }

  /**
   * The bucket or container of a table that names none: the database the
   * caller asked for, else the one configured on the connection.
   */
  private resolveDefaultDatabase(params: ConnectionParams): string | null {
    const options = params.options as Record<string, unknown> | undefined;
    return (
      params.databaseName ||
      (options?.['bucket'] as string | undefined) ||
      (options?.['containerName'] as string | undefined) ||
      null
    );
  }

  /**
   * Maps a single row from DuckDB's DESCRIBE output to a ColumnInfo object.
   *
   * DESCRIBE columns (DuckDB): column_name, column_type, null, key, default, extra
   */
  private mapDescribeRow(row: unknown[], describeColumns: string[]): ColumnInfo {
    const get = (colName: string): unknown => {
      const idx = describeColumns.indexOf(colName);
      return idx >= 0 ? row[idx] : undefined;
    };

    const nativeType = String(get('column_type') ?? '');

    return {
      name: String(get('column_name') ?? ''),
      dataType: mapDuckDBType(nativeType),
      nativeType,
      // Parquet columns are always considered nullable from the schema
      // perspective — there is no NOT NULL enforcement in Parquet files.
      isNullable: true,
      // Parquet has no primary key concept.
      isPrimaryKey: false,
    };
  }

  /**
   * The views a statement needs, each at the address its table has in the
   * store (#650): bucket or container, folder and table, a single file or a
   * partitioned folder, as `listColumns` and `getSampleData` read it.
   *
   * - `params.options.tableManifest`, when given, is used as it is.
   * - `database.schema.table` and `schema.table` are read as written; the
   *   default database fills in a missing one.
   * - A bare name is looked up in the folders of the default database (or is in
   *   `params.options.defaultSchema`, when given). In several folders it is an
   *   error: which one was meant is not guessed.
   */
  private async resolveViews(params: ConnectionParams, sql: string, folders: LakeFolders): Promise<LakeView[]> {
    const options = params.options as Record<string, unknown> | undefined;
    if (options?.['tableManifest']) {
      const manifest = options['tableManifest'] as Record<string, TableManifestEntry>;
      for (const { uri } of Object.values(manifest)) assertInLakeFolder(this.getStorageType() === 's3' ? 's3' : 'az', params, uri);
      return Object.entries(viewsToRegister(manifest, sql)).map(([name, entry]) => ({
        ref: { database: null, schema: null, name },
        ...entry,
      }));
    }

    const { refs, exact } = tableRefsForDuckDb(sql);
    const views: LakeView[] = [];
    for (const ref of refs) {
      const known = this.resolveDefaultDatabase(params);
      // DuckDB reads names with letter case aside: `MAIN.sales.orders` is the known `main`
      const database = ref.database && ref.database.toLowerCase() !== known?.toLowerCase() ? ref.database : known;
      if (!database) {
        throw new Error(`No bucket or container is known for table "${ref.name}": write it as database.schema.table`);
      }
      const schema = ref.schema ?? (options?.['defaultSchema'] as string | undefined);
      // S9: a name written with its folder is a table only when the folder lists it. In DuckDB
      // `data.csv` is also a file name: nothing is registered or sent for a name the catalog lacks
      const at = schema ? await folders.findIn(database, schema, ref.name) : await folders.find(database, ref.name);
      if (!at) {
        // The regular expression also finds bare names that are no tables (a CTE): DuckDB judges those
        if (!exact && !schema) continue;
        // In DuckDB's words, which the error classes and name suggestions read
        throw new Error(`Catalog Error: Table with name ${ref.name} does not exist!`);
      }
      const partitioned = await this.isPartitionedDataset(params, database, at.schema, at.name);
      const uri = partitioned
        ? this.buildPartitionedUri(params, database, at.schema, at.name)
        : this.buildParquetUri(params, database, at.schema, at.name);
      views.push({ ref, uri, partitioned });
    }
    return views;
  }
}

// ==========================================
// Which folder a bare table name is in
// ==========================================

/** How long a session trusts what it listed. */
const FOLDERS_TTL_MS = 60_000;
/** Folders listed at the same time. */
const FOLDERS_AT_ONCE = 8;

/** The tables of each database, listed when a statement first names a table without its folder. */
export class LakeFolders {
  private readonly listed = new Map<string, { at: number; tables: TableInfo[] }>();
  /** The tables of one folder, by database and folder. */
  private readonly folders = new Map<string, { at: number; tables: TableInfo[] }>();

  constructor(
    private readonly listSchemas: (database: string) => Promise<SchemaInfo[]>,
    private readonly listTables: (database: string, schema: string) => Promise<TableInfo[]>,
  ) {}

  /**
   * The one folder with a table of this name: as written, else with letter
   * case aside. Null when there is none; throws when there are several.
   */
  async find(database: string, name: string): Promise<{ schema: string; name: string } | null> {
    const tables = await this.tablesOf(database);
    const exact = tables.filter((t) => t.name === name);
    const matches = exact.length > 0 ? exact : tables.filter((t) => t.name.toLowerCase() === name.toLowerCase());
    // A file and a folder of one name are one table
    const found = [...new Map(matches.map((t) => [JSON.stringify([t.schema, t.name]), t])).values()];
    if (found.length > 1) {
      const places = found.map((t) => `"${t.schema}"."${t.name}"`).join(', ');
      throw new Error(`Ambiguous table name "${name}": it can be ${places}. Write it as schema.table`);
    }
    return found[0] ? { schema: found[0].schema, name: found[0].name } : null;
  }

  /**
   * The table of this name in one folder, as the listing of the folder names
   * it: as written, else with letter case aside when that is one table. Null
   * when the folder has none.
   */
  async findIn(database: string, schema: string, name: string): Promise<{ schema: string; name: string } | null> {
    const key = JSON.stringify([database, schema]);
    let known = this.folders.get(key);
    if (!known || Date.now() - known.at >= FOLDERS_TTL_MS) {
      known = { at: Date.now(), tables: await this.listTables(database, schema) };
      this.folders.set(key, known);
    }
    const names = [...new Set(known.tables.map((t) => t.name))];
    if (names.includes(name)) return { schema, name };
    const alike = names.filter((n) => n.toLowerCase() === name.toLowerCase());
    return alike.length === 1 ? { schema, name: alike[0] } : null;
  }

  private async tablesOf(database: string): Promise<TableInfo[]> {
    const known = this.listed.get(database);
    if (known && Date.now() - known.at < FOLDERS_TTL_MS) return known.tables;
    const schemas = await this.listSchemas(database);
    const tables: TableInfo[] = [];
    for (let i = 0; i < schemas.length; i += FOLDERS_AT_ONCE) {
      const some = await Promise.all(schemas.slice(i, i + FOLDERS_AT_ONCE).map((s) => this.listTables(database, s.name)));
      tables.push(...some.flat());
    }
    this.listed.set(database, { at: Date.now(), tables });
    return tables;
  }
}

// ==========================================
// Reusable DuckDB session for agent SQL
// ==========================================

/**
 * A locked-down DuckDB session over a data lake connection that the
 * warehouse connection pool can reuse. Creating the session (loading the
 * cloud extension, setting credentials) and registering a view (DuckDB reads
 * the Parquet footer to bind it) are the costly parts, so views registered by
 * an earlier statement are kept and only re-created when their URI changes.
 */
export class DataLakeSession implements WarehouseSession {
  private readonly registered = new Map<string, string>();
  /** Databases (buckets, containers) that have a catalog of their own in the session. */
  private readonly attached = new Set<string>();
  private closed = false;

  constructor(
    private readonly session: DuckDBSession,
    private readonly viewsFor: (sql: string) => Promise<LakeView[]>,
    /** Time limit of what DuckDB does for one call: the views it registers and the statement. */
    private readonly statementTimeoutMs: number = LAKE_STATEMENT_TIMEOUT_MS,
    /** The connection may read one folder only: a statement that names a file itself is refused (#1378). */
    private readonly oneFolder = false,
  ) {}

  async query(sql: string, maxRows: number, options?: StatementOptions): Promise<QueryResult> {
    validateReadOnly(sql);
    this.assertOpen();
    const cap = Math.max(0, Math.floor(maxRows));
    let statement = sql;
    try {
      const views = await this.viewsFor(sql);
      const { columns, rows } = await this.timed(async () => {
        statement = await this.prepare(sql, views);
        // Reads at most cap + 1 rows from the result stream, then stops.
        return this.session.queryCapped(statement, cap + 1);
      }, options?.timeoutMs);
      const truncated = rows.length > cap;
      const kept = rows.slice(0, cap);
      // DuckDB names a column without an alias after its expression, table name included
      return { columns: statement === sql ? columns : columns.map(withRealNames), rows: kept, rowCount: kept.length, truncated };
    } catch (error) {
      // A statement sent as written: the line DuckDB names is a line of it
      throw statement === sql ? withStatementErrorPlace(error, sql) : named(error);
    }
  }

  async validate(sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql);
    this.assertOpen();
    if (!isDryRunnable(sql, ['FROM'])) return { ok: true, skipped: true };
    let statement = sql;
    try {
      const views = await this.viewsFor(sql);
      await this.timed(async () => {
        statement = await this.prepare(sql, views);
        // EXPLAIN binds and plans the statement without running it.
        await this.session.query(`EXPLAIN\n${stripTrailingSemicolons(statement)}\n`);
      });
      return { ok: true };
    } catch (error) {
      // The time limit fired or the process is gone: the statement was not judged, so it is no SQL error to repair
      if (this.closed || isStatementTimeout(error) || errorMessage(error).startsWith('connection closed:')) throw error;
      if (statement !== sql) return { ok: false, error: withRealNames(errorMessage(error)) };
      // `EXPLAIN` stands on a line of its own in front of the statement
      return { ok: false, error: errorMessage(error), ...statementErrorPlace(error, stripTrailingSemicolons(sql), 'EXPLAIN\n') };
    }
  }

  /**
   * The result columns of a statement with DuckDB's type names, from
   * `DESCRIBE`, which binds the statement and reads no row (#669). DuckDB
   * does not say which table a column comes from.
   */
  async describe(sql: string): Promise<QueryColumn[]> {
    validateReadOnly(sql);
    this.assertOpen();
    let statement = sql;
    try {
      const views = await this.viewsFor(sql);
      const { columns, rows } = await this.timed(async () => {
        statement = await this.prepare(sql, views);
        return this.session.query(`DESCRIBE\n${stripTrailingSemicolons(statement)}\n`);
      });
      const name = columns.indexOf('column_name');
      const type = columns.indexOf('column_type');
      if (rows.length > 0 && (name < 0 || type < 0)) throw new Error('DESCRIBE is not supported for this statement');
      // DuckDB names a column without an alias after its expression, table name included
      const real = (column: string) => (statement === sql ? column : withRealNames(column));
      return rows.map((row) => ({ name: real(String(row[name])), dataType: String(row[type]).toLowerCase() }));
    } catch (error) {
      throw statement === sql ? error : named(error);
    }
  }

  /**
   * DuckDB has no statement timeout. Past the limit the call fails with a
   * timeout and the session is closed: it takes no further statement. Its
   * process is killed, so the statement stops and its threads and memory are
   * freed (#686). The limit covers all DuckDB does for a call: a view reads the
   * footers of its files, and so does a dry run. Listing the store is not in it.
   */
  private timed<T>(run: () => Promise<T>, timeoutMs = this.statementTimeoutMs): Promise<T> {
    return withinTimeLimit(Math.min(timeoutMs, this.statementTimeoutMs), run, () => {
      this.session.interrupt();
      void this.close().catch(() => undefined);
    });
  }

  /** A session closed by the time limit runs nothing more. */
  private assertOpen(): void {
    if (this.closed) throw new Error('connection closed: the session was closed');
  }

  async isAlive(): Promise<boolean> {
    if (this.closed) return false;
    try {
      await this.timed(() => this.session.query('SELECT 1 AS ok'));
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.session.close();
  }

  /**
   * Registers the views a statement needs and returns the statement for DuckDB:
   * the same one, unless a bucket or folder has a name DuckDB reserves (#706).
   */
  private async prepare(sql: string, views: LakeView[]): Promise<string> {
    if (this.oneFolder) assertReadsNoFile(await this.session.parseTree(sql));
    const reserved = views.some((v) => hasReservedName(v.ref));
    try {
      await this.registerViews(views);
    } catch (error) {
      throw reserved ? named(error) : error;
    }
    if (!reserved && !mayNameOwnTables(sql)) return sql;
    const statement = await withoutReservedNames(sql, (text) => this.session.parseTree(text));
    if (statement !== sql) validateReadOnly(statement);
    return statement;
  }

  /**
   * A view per table, under the name the statement uses: `table` and
   * `schema.table` in the session's own catalog, `database.schema.table` in a
   * catalog of that name (or its alias, `catalogOf`).
   */
  private async registerViews(views: LakeView[]): Promise<void> {
    const wanted = new Map<string, { view: LakeView; at: ViewLocation | undefined; key: string }>();
    for (const view of views) {
      const at = locationOf(view.ref);
      const name = JSON.stringify([at?.catalog ?? null, at?.schema ?? null, view.ref.name]).toLowerCase();
      const key = `${view.partitioned ? 'p' : 's'}:${view.uri}`;
      const same = wanted.get(name);
      if (same && same.key !== key) {
        throw new Error(`Table "${view.ref.name}" names two different tables in this statement`);
      }
      wanted.set(name, { view, at, key });
    }
    await this.detachShadowing([...wanted.values()].map((w) => w.view.ref));

    for (const [name, { view, at, key }] of wanted) {
      if (this.registered.get(name) === key) continue;
      if (at?.catalog) this.attached.add(at.catalog.toLowerCase());
      if (view.partitioned) await this.session.registerPartitionedView(view.ref.name, view.uri, ...(at ? [at] : []));
      else await this.session.registerView(view.ref.name, view.uri, ...(at ? [at] : []));
      this.registered.set(name, key);
    }
  }

  /**
   * DuckDB refuses `sales.orders` while there is both a folder and a catalog
   * `sales`. A catalog that an earlier statement needed, and this one does
   * not, is dropped.
   */
  private async detachShadowing(refs: LakeTableRef[]): Promise<void> {
    const needed = new Set(refs.flatMap((r) => (r.database ? [r.database.toLowerCase()] : [])));
    for (const ref of refs) {
      const name = ref.database ? null : ref.schema?.toLowerCase();
      if (!name || needed.has(name) || !this.attached.has(name)) continue;
      await this.session.detachCatalog(name);
      this.attached.delete(name);
      for (const key of [...this.registered.keys()]) {
        if ((JSON.parse(key) as Array<string | null>)[0] === name) this.registered.delete(key);
      }
    }
  }
}

function hasTimeLimit(ms: number | undefined): ms is number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0;
}

/** The error with the names the statement wrote in its message. */
function named(error: unknown): unknown {
  const e = error as { message?: unknown } | null;
  if (typeof e?.message === 'string') e.message = withRealNames(e.message);
  return error;
}

/**
 * Where the view of a table goes; undefined for the session's temporary views.
 * `main` is the schema of those: DuckDB reads `main.orders` from them first.
 */
function locationOf(ref: LakeTableRef): ViewLocation | undefined {
  if (ref.database) return { catalog: catalogOf(ref.database), schema: ref.schema ?? 'main' };
  if (!ref.schema || ref.schema.toLowerCase() === 'main') return undefined;
  return { schema: ref.schema };
}

// ==========================================
// SQL table names
// ==========================================

/**
 * The base tables a DuckDB statement reads, as it names them (DA4.3, #650):
 * from the SQL analysis (CTE names and subquery aliases excluded), else from
 * the regular expression below when the statement cannot be parsed
 * (`exact: false`: some of the names may be no tables).
 */
export function tableRefsForDuckDb(sql: string): { refs: LakeTableRef[]; exact: boolean } {
  const analysis = analyzeSql(sql, 'duckdb');
  const refs = analysis.parsed
    ? analysis.tables.map((t) => ({ database: t.database ?? null, schema: t.schema, name: t.name }))
    : extractTableRefsFromSql(sql).filter((r) => r.schema !== null || !isCteOf(sql, r.name));
  return { refs: [...new Map(refs.map((r) => [JSON.stringify(r), r])).values()], exact: analysis.parsed };
}

/** Whether the text defines the name as a CTE: `name AS (` or `name (columns) AS (`. */
function isCteOf(sql: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s,"])${escaped}"?\\s*(?:\\([^)]*\\)\\s*)?AS\\s*(?:(?:NOT\\s+)?MATERIALIZED\\s*)?\\(`, 'i').test(sql);
}

/** The names of `tableRefsForDuckDb`, without schema and database. */
export function tableNamesForDuckDb(sql: string): string[] {
  return [...new Set(tableRefsForDuckDb(sql).refs.map((r) => r.name))];
}

/**
 * The manifest entries a statement needs: when the statement parses and
 * every table it reads is in the manifest (DuckDB names are case-insensitive),
 * only those; otherwise the whole manifest, as before.
 */
export function viewsToRegister(
  manifest: Record<string, TableManifestEntry>,
  sql: string,
): Record<string, TableManifestEntry> {
  const analysis = analyzeSql(sql, 'duckdb');
  if (!analysis.parsed) return manifest;
  const keyByLower = new Map(Object.keys(manifest).map((k) => [k.toLowerCase(), k]));
  const keys = [...new Set(analysis.tables.map((t) => keyByLower.get(t.name.toLowerCase())))];
  if (keys.some((k) => k === undefined)) return manifest;
  return Object.fromEntries(keys.map((k) => [k!, manifest[k!]]));
}

/** Keywords and functions that can follow FROM or JOIN where a table name would. */
const NOT_A_TABLE = new Set([
  'select',
  'where',
  'group',
  'order',
  'having',
  'limit',
  'offset',
  'union',
  'intersect',
  'except',
  'lateral',
  'unnest',
]);

const IDENTIFIER = '(?:"(?:[^"]|"")+"|`[^`]+`|[a-zA-Z_][a-zA-Z0-9_]*)';

/**
 * The tables after FROM and JOIN, with the schema and database written in
 * front of them, bare or quoted. Best effort, for a statement the parser
 * cannot read: it does not tell a CTE from a table.
 */
export function extractTableRefsFromSql(sql: string): LakeTableRef[] {
  // Strip single-line comments
  const stripped = sql.replace(/--[^\n]*/g, ' ');
  const tablePattern = new RegExp(`\\b(?:FROM|JOIN)\\s+(${IDENTIFIER}(?:\\s*\\.\\s*${IDENTIFIER})*)`, 'gi');

  const refs: LakeTableRef[] = [];
  for (const [, path] of stripped.matchAll(tablePattern)) {
    const parts = path.match(new RegExp(IDENTIFIER, 'g')) ?? [];
    if (parts.length === 1 && NOT_A_TABLE.has(parts[0].toLowerCase())) continue;
    if (parts.length > 3) continue; // a column with its full table name, as in EXTRACT(year FROM a.b.c.d)
    const names = parts.map((p) => (p[0] === '"' ? p.slice(1, -1).replace(/""/g, '"') : p[0] === '`' ? p.slice(1, -1) : p));
    refs.push({ database: names.at(-3) ?? null, schema: names.at(-2) ?? null, name: names.at(-1)! });
  }
  return refs;
}

/** The table names of `extractTableRefsFromSql`, without schema and database. */
export function extractTableNamesFromSql(sql: string): string[] {
  return [...new Set(extractTableRefsFromSql(sql).map((r) => r.name))];
}

import { createPrivateKey } from 'crypto';

import {
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  TableInfo,
  TableColumn,
  ColumnInfo,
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
import { onBudgetEnd, throwIfBudgetEnded } from '../../common/request-budget';
import { validateReadOnly } from './read-only-sql';
import { validationFailure, isDryRunnable, quoteAddress, quoteIdentifier } from './query-helpers';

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

/** Statement timeout for agent SQL, in seconds. */
export const SNOWFLAKE_STATEMENT_TIMEOUT_SECONDS = 30;

/** The `comment` column of a SHOW row as a property to spread; none when empty. */
function commentOf(row: Record<string, unknown>): { comment?: string } {
  const comment = row['comment'];
  return typeof comment === 'string' && comment.trim() !== '' ? { comment } : {};
}

export class SnowflakeDriver implements DiscoveryDriver {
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
    return opened;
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

  async listDatabases(params: ConnectionParams): Promise<DatabaseInfo[]> {
    const connection = await this.createConnection(params);
    try {
      const { rows } = await this.exec(connection, 'SHOW DATABASES');
      // SHOW DATABASES returns rows with lowercase 'name' property
      return rows
        .filter((row) => row['name'] !== 'SNOWFLAKE')
        .map((row) => ({ name: row['name'] as string }));
    } finally {
      this.destroyConnection(connection);
    }
  }

  async listSchemas(params: ConnectionParams, database: string): Promise<SchemaInfo[]> {
    const target = quoteIdentifier(database, { database });

    const connection = await this.createConnection(params, database);
    try {
      const { rows } = await this.exec(connection, `SHOW SCHEMAS IN DATABASE ${target}`);
      // SHOW SCHEMAS returns rows with lowercase 'name' property
      return rows
        .filter((row) => row['name'] !== 'INFORMATION_SCHEMA')
        .map((row) => ({ name: row['name'] as string, database }));
    } finally {
      this.destroyConnection(connection);
    }
  }

  async listTables(params: ConnectionParams, database: string, schema: string): Promise<TableInfo[]> {
    const target = quoteAddress({ database, schema });

    const connection = await this.createConnection(params, database);
    try {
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
    } finally {
      this.destroyConnection(connection);
    }
  }

  async listColumns(
    params: ConnectionParams,
    database: string,
    schema: string,
    table: string,
  ): Promise<ColumnInfo[]> {
    const from = quoteAddress({ database, schema, table });

    const connection = await this.createConnection(params, database);
    try {
      // Fetch column metadata from INFORMATION_SCHEMA
      const { rows: colRows } = await this.exec(
        connection,
        `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_TYPE AS NATIVE_TYPE,
                c.IS_NULLABLE, c.COLUMN_DEFAULT, c.CHARACTER_MAXIMUM_LENGTH,
                c.NUMERIC_PRECISION, c.NUMERIC_SCALE, c.COMMENT
         FROM INFORMATION_SCHEMA.COLUMNS c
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
    } finally {
      this.destroyConnection(connection);
    }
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
  ): Promise<TableColumn[]> {
    if (tables.length === 0) return [];
    // Refuses a name that cannot be quoted before anything connects
    quoteAddress({ database, schema });

    const connection = await this.createConnection(params, database);
    try {
      const { rows } = await this.exec(
        connection,
        `SELECT c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS c
         WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME IN (${tables.map(() => '?').join(', ')})
         ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`,
        [schema, ...tables],
      );
      return rows.map((row) => ({
        table: row['TABLE_NAME'] as string,
        name: row['COLUMN_NAME'] as string,
        dataType: row['DATA_TYPE'] as string,
      }));
    } finally {
      this.destroyConnection(connection);
    }
  }

  async listForeignKeys(
    params: ConnectionParams,
    database: string,
    schema: string,
  ): Promise<ForeignKeyInfo[]> {
    const target = quoteAddress({ database, schema });

    const connection = await this.createConnection(params, database);
    try {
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
    } finally {
      this.destroyConnection(connection);
    }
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

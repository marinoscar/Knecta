/**
 * DuckDB-based Parquet writer.
 *
 * Creates an in-memory DuckDB database, inserts transformed rows into a
 * table with the correct schema, then COPYs the result to a local Parquet
 * file. The duckdb native module is loaded lazily (same pattern as
 * `apps/api/src/connections/drivers/duckdb.util.ts`) so the API can start
 * normally when the module is absent.
 *
 * `writeParquet` and `writeParquetBatches` are exported. All other functions are
 * internal helpers.
 */

import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { sqlIdentifier, sqlString } from '../../connections/drivers/duckdb.util';
import { asBigint, asBoolean, asDate, asDouble, asTimestamp, isBlank } from './cell-values';

// ─── DuckDB lazy loader ────────────────────────────────────────────────────

/**
 * Lazily loads the duckdb native module.
 * Throws a descriptive error when the module is not installed.
 */
function loadDuckDB(): typeof import('duckdb') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('duckdb') as typeof import('duckdb');
  } catch (err) {
    throw new Error(
      'The duckdb native module is not available in this environment. ' +
        'Install the optional "duckdb" package to use the Parquet writer.',
      { cause: err },
    );
  }
}

// ─── Promise wrappers ──────────────────────────────────────────────────────

/**
 * Wraps a duckdb Connection.run() call in a Promise.
 * Used for DDL and DML statements that do not return rows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function execAsync(conn: any, sql: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    conn.run(sql, (err: Error | null) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Wraps a duckdb Database.close() call in a Promise.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function closeAsync(db: any): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    db.close((err: Error | null) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

// ─── Type mapping ──────────────────────────────────────────────────────────

/**
 * Maps a SQL-like output type from the extraction plan to a DuckDB column
 * type suitable for Parquet storage.
 *
 * Unknown / unrecognised types fall back to VARCHAR.
 */
function mapOutputTypeToDuckDB(outputType: string): string {
  const upper = outputType.toUpperCase().trim();

  if (upper === 'INTEGER' || upper === 'INT' || upper === 'BIGINT') {
    return 'BIGINT';
  }
  if (upper === 'DOUBLE' || upper === 'FLOAT' || upper === 'DECIMAL' || upper === 'NUMERIC') {
    return 'DOUBLE';
  }
  if (upper === 'VARCHAR' || upper === 'TEXT' || upper === 'STRING') {
    return 'VARCHAR';
  }
  if (upper === 'DATE') {
    return 'DATE';
  }
  if (upper === 'TIMESTAMP' || upper === 'DATETIME') {
    return 'TIMESTAMP';
  }
  if (upper === 'BOOLEAN' || upper === 'BOOL') {
    return 'BOOLEAN';
  }
  if (upper === 'JSON') {
    // DuckDB stores JSON as VARCHAR for maximum compatibility
    return 'VARCHAR';
  }

  // Default: treat as VARCHAR
  return 'VARCHAR';
}

// ─── SQL value formatter ───────────────────────────────────────────────────

/**
 * A JavaScript value as a DuckDB SQL literal of the column's type, for inline
 * VALUES clauses. An empty value is NULL. `undefined`: the type cannot hold the
 * value without changing it (`cell-values.ts`).
 */
function formatDuckDBValue(value: unknown, duckdbType: string): string | undefined {
  if (value === null || value === undefined) return 'NULL';
  if (duckdbType === 'VARCHAR') return sqlString(String(value));
  if (isBlank(value)) return 'NULL';

  switch (duckdbType) {
    case 'BIGINT':
      return asBigint(value);
    case 'DOUBLE':
      return asDouble(value);
    case 'BOOLEAN':
      return asBoolean(value)?.toString();
    case 'DATE': {
      const date = asDate(value);
      return date && `DATE '${date}'`;
    }
    case 'TIMESTAMP': {
      const timestamp = asTimestamp(value);
      return timestamp && `TIMESTAMP '${timestamp}'`;
    }
    default:
      return sqlString(String(value));
  }
}

// ─── Batch size ────────────────────────────────────────────────────────────

export const PARQUET_BATCH_SIZE = 1000;

// ─── Column descriptor ─────────────────────────────────────────────────────

export interface WriterColumn {
  /** Clean output column name (used as both the table column and row key). */
  outputName: string;
  /** SQL-like type from the extraction plan (e.g. 'VARCHAR', 'INTEGER'). */
  outputType: string;
}

export interface WrittenParquet {
  /** Per column, the values its type could not hold; they were written as NULL. */
  unfit: number[];
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Writes an array of rows to a Parquet file using an ephemeral DuckDB
 * in-memory database.
 *
 * Steps:
 * 1. Ensure the output directory exists.
 * 2. Create an in-memory DuckDB database and connection.
 * 3. CREATE TABLE with the schema derived from `columns`.
 * 4. INSERT rows in batches of 1000 using inline VALUES syntax.
 * 5. COPY the table to `outputPath` in Parquet format.
 * 6. Close the database (always, via try/finally).
 *
 * An empty `rows` array is handled gracefully: DuckDB will write a valid
 * empty Parquet file with the correct schema.
 *
 * @param rows       Transformed rows keyed by output column name.
 * @param columns    Column definitions (output name + type).
 * @param outputPath Absolute local filesystem path for the Parquet file.
 */
export async function writeParquet(
  rows: Record<string, unknown>[],
  columns: WriterColumn[],
  outputPath: string,
): Promise<WrittenParquet> {
  function* batches() {
    for (let i = 0; i < rows.length; i += PARQUET_BATCH_SIZE) yield rows.slice(i, i + PARQUET_BATCH_SIZE);
  }
  return writeParquetBatches(batches(), columns, outputPath);
}

/** `writeParquet` for rows that come in batches of at most `PARQUET_BATCH_SIZE`, each asked for once the one before is written. */
export async function writeParquetBatches(
  batches: Iterable<Record<string, unknown>[]> | AsyncIterable<Record<string, unknown>[]>,
  columns: WriterColumn[],
  outputPath: string,
): Promise<WrittenParquet> {
  // 1. Ensure the output directory exists
  mkdirSync(dirname(outputPath), { recursive: true });

  const duckdb = loadDuckDB();

  // 2. Create in-memory database + connection
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = new duckdb.Database(':memory:');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const conn: any = db.connect();

  try {
    // 3. Derive DuckDB types for each column (done once, reused for every batch)
    const duckdbTypes = columns.map((col) => mapOutputTypeToDuckDB(col.outputType));

    // 4. CREATE TABLE — quote column names to handle reserved words and spaces
    const columnDefs = columns
      .map((col, idx) => `${sqlIdentifier(col.outputName)} ${duckdbTypes[idx]}`)
      .join(', ');

    await execAsync(conn, `CREATE TABLE extract_data (${columnDefs});`);
    const unfit = columns.map(() => 0);

    // 5. INSERT rows in batches
    for await (const batch of batches) {
      if (batch.length === 0) continue;
      const valuesList = batch
        .map((row) => {
          const rowLiterals = columns
            .map((col, colIdx) => {
              const literal = formatDuckDBValue(row[col.outputName], duckdbTypes[colIdx]);
              if (literal !== undefined) return literal;
              unfit[colIdx]++;
              return 'NULL';
            })
            .join(', ');
          return `(${rowLiterals})`;
        })
        .join(',\n');

      await execAsync(conn, `INSERT INTO extract_data VALUES ${valuesList};`);
    }

    // 6. COPY TO Parquet — DuckDB on Windows requires forward slashes
    const posixPath = outputPath.replace(/\\/g, '/');
    await execAsync(conn, `COPY extract_data TO ${sqlString(posixPath)} (FORMAT PARQUET);`);
    return { unfit };
  } finally {
    // Always close the database, even on error
    await closeAsync(db);
  }
}

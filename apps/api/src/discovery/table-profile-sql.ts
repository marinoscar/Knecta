/**
 * SQL built in code for table profiling (SMQ.6, #314). Pure; no I/O.
 *
 * Every statement but one reads a sample of the first `sampleRows` rows of one
 * table (`SELECT ... LIMIT n` in a subquery) and only aggregates over it, so the
 * cost is bounded whatever the table size. The exception is
 * `buildUniqueColumnsSql` (#775), which counts over the whole table: only the
 * time limit bounds it. Identifiers are double-quoted with
 * embedded quotes doubled, which PostgreSQL, Snowflake and DuckDB (the
 * discovery engines) all accept. The statements still go through the shared
 * read-only validator before they reach the warehouse.
 */
import { PG_MAX_IDENTIFIER_BYTES, quoteAddress, quoteIdentifier } from '../connections/drivers/query-helpers';

/**
 * Time limit of one profiling statement on a database (#756). Longer than a
 * driver's default: a statement reads a whole table's columns at once, and a
 * heavy view takes as long for one column as for all.
 */
export const PROFILE_STATEMENT_TIMEOUT_MS = 60_000;

/** How a column is profiled, from its catalog data type. */
export type ProfileColumnKind = 'text' | 'numeric' | 'temporal' | 'boolean' | 'other';

export interface ProfileColumnSpec {
  name: string;
  kind: ProfileColumnKind;
}

/** Engines with a profiling dialect. Others are not discovery engines today. */
export type ProfileDialect = 'postgresql' | 'snowflake' | 'duckdb';

const TEXT_TYPE = /^(character varying|varchar|nvarchar|text|ntext|citext|character|char|nchar|bpchar|string|user-defined|enum|tinytext|mediumtext|longtext|varchar2|nvarchar2|name)\b/i;
const NUMERIC_TYPE = /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|hugeint|ubigint|uinteger|usmallint|utinyint|numeric|decimal|number|float|float4|float8|double|double precision|real|money|smallmoney|serial|bigserial|smallserial|fixed)\b/i;
const TEMPORAL_TYPE = /^(date|time|timetz|timestamp|timestamptz|datetime|datetime2|smalldatetime|datetimeoffset|timestamp_ntz|timestamp_ltz|timestamp_tz|timestamp_s|timestamp_ms|timestamp_ns)\b/i;
const BOOLEAN_TYPE = /^(bool|boolean|bit)\b/i;

export function columnKind(dataType: string | undefined | null): ProfileColumnKind {
  const t = String(dataType ?? '').trim();
  if (TEMPORAL_TYPE.test(t)) return 'temporal';
  if (NUMERIC_TYPE.test(t)) return 'numeric';
  if (BOOLEAN_TYPE.test(t)) return 'boolean';
  if (TEXT_TYPE.test(t)) return 'text';
  return 'other';
}

export function profileDialectFor(dbType: string): ProfileDialect | null {
  switch (dbType) {
    case 'postgresql':
      return 'postgresql';
    case 'snowflake':
      return 'snowflake';
    case 's3':
    case 'azure_blob':
      return 'duckdb';
    default:
      return null;
  }
}

/** The most bytes the engine keeps of a name; undefined when it has no limit that changes a name. */
export function maxIdentifierBytes(dialect: ProfileDialect | null): number | undefined {
  return dialect === 'postgresql' ? PG_MAX_IDENTIFIER_BYTES : undefined;
}

/**
 * A name in double quotes, by the drivers' helper (#740): never changed, and an
 * error when it is empty or has a NUL character. It does not know the engine,
 * so it does not refuse a name PostgreSQL would cut: `profileTableRef` and the
 * key reads, which know it, do.
 */
export function quoteIdent(id: string): string {
  return quoteIdentifier(id, {});
}

export function profileTableRef(dialect: ProfileDialect, database: string, schema: string, table: string): string {
  switch (dialect) {
    case 'snowflake':
    // Data lakes: bucket or container, folder and file; the driver reads the table at this address
    case 'duckdb':
      return quoteAddress({ database, schema, table });
    default:
      return quoteAddress({ schema, table }, maxIdentifierBytes(dialect));
  }
}

function sampleRowsClause(sampleRows: number): number {
  return Math.max(1, Math.floor(sampleRows));
}

const asText = (expr: string) => `CAST(${expr} AS VARCHAR)`;

/**
 * One statement with, per column `i`: `d<i>` distinct count, `e<i>` empty
 * count (NULL, or blank text), and for numeric and date columns `lo<i>` and
 * `hi<i>` (as text). The first output column `n` is the sampled row count.
 * Output columns are positional: n, then d, e, lo, hi per column (lo and hi
 * are NULL for other kinds).
 */
export function buildColumnStatsSql(
  tableRef: string,
  columns: ProfileColumnSpec[],
  sampleRows: number,
): string {
  const parts: string[] = ['COUNT(*) AS "n"'];
  columns.forEach((col, i) => {
    const q = quoteIdent(col.name);
    // Distinct over the text form for types without equality (json, arrays, ...)
    const distinctExpr = col.kind === 'other' ? asText(q) : q;
    parts.push(`COUNT(DISTINCT ${distinctExpr}) AS "d${i}"`);
    const empty = col.kind === 'text'
      ? `${q} IS NULL OR TRIM(${asText(q)}) = ''`
      : `${q} IS NULL`;
    parts.push(`SUM(CASE WHEN ${empty} THEN 1 ELSE 0 END) AS "e${i}"`);
    if (col.kind === 'numeric' || col.kind === 'temporal') {
      parts.push(`${asText(`MIN(${q})`)} AS "lo${i}"`);
      parts.push(`${asText(`MAX(${q})`)} AS "hi${i}"`);
    } else {
      parts.push(`NULL AS "lo${i}"`);
      parts.push(`NULL AS "hi${i}"`);
    }
  });
  return `SELECT ${parts.join(', ')} FROM (SELECT * FROM ${tableRef} LIMIT ${sampleRowsClause(sampleRows)}) "knecta_sample"`;
}

/**
 * The most frequent non-blank values of one column in the sample, as text,
 * most frequent first (ties alphabetical): output columns `v`, `c`.
 */
export function buildTopValuesSql(tableRef: string, column: string, sampleRows: number, limit: number): string {
  const q = quoteIdent(column);
  const v = asText(q);
  return (
    `SELECT ${v} AS "v", COUNT(*) AS "c" ` +
    `FROM (SELECT ${q} FROM ${tableRef} WHERE ${q} IS NOT NULL LIMIT ${sampleRowsClause(sampleRows)}) "knecta_sample" ` +
    `WHERE TRIM(${v}) <> '' ` +
    `GROUP BY ${v} ORDER BY COUNT(*) DESC, ${v} LIMIT ${Math.max(1, Math.floor(limit))}`
  );
}

export interface ParsedColumnStats {
  distinctCount: number | null;
  emptyCount: number | null;
  min: string | null;
  max: string | null;
}

function toCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}

function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** Most columns one profiling statement reads; statistics and top values of a wider table take several statements. */
export const PROFILE_COLUMNS_PER_STATEMENT = 50;

/**
 * The most frequent non-blank values of several columns in one statement
 * (#756), as text: output columns `c` (position of the column in `columns`)
 * and `v`, in the order of the columns, most frequent first (ties
 * alphabetical), at most `limit` rows per column.
 *
 * The relation is named once, so a view is computed once however many columns
 * are read, and only the given columns are selected. The values of every
 * column come from the same first `sampleRows` rows, as the statistics do. That
 * differs from `buildTopValuesSql`, which skips the empty rows of its column
 * before it counts to `sampleRows`: a column that is mostly empty can give
 * fewer values here, or none.
 *
 * No CTE, so that a caller can put a `WITH` clause in front.
 */
export function buildTopValuesOfColumnsSql(tableRef: string, columns: readonly string[], sampleRows: number, limit: number): string {
  if (columns.length === 0 || columns.length > PROFILE_COLUMNS_PER_STATEMENT) {
    throw new Error(`A top-values statement takes 1 to ${PROFILE_COLUMNS_PER_STATEMENT} columns, not ${columns.length}`);
  }
  const quoted = columns.map(quoteIdent);
  const sample = `SELECT ${quoted.join(', ')} FROM ${tableRef} LIMIT ${sampleRowsClause(sampleRows)}`;
  // Not VALUES: the SQL analysis, which tells the DuckDB driver the tables of a statement, does not read it here
  const positions = columns.map((_, i) => (i === 0 ? 'SELECT 0 AS "c"' : `SELECT ${i}`)).join(' UNION ALL ');
  const value = quoted.map((q, i) => `WHEN ${i} THEN ${asText(`"knecta_sample".${q}`)}`).join(' ');
  const cells =
    `SELECT "knecta_columns"."c" AS "c", CASE "knecta_columns"."c" ${value} END AS "v" ` +
    `FROM (${sample}) "knecta_sample" CROSS JOIN (${positions}) "knecta_columns"`;
  const ranked =
    `SELECT "c", "v", ROW_NUMBER() OVER (PARTITION BY "c" ORDER BY COUNT(*) DESC, "v") AS "r" ` +
    `FROM (${cells}) "knecta_cells" WHERE TRIM("v") <> '' GROUP BY "c", "v"`;
  return `SELECT "c", "v" FROM (${ranked}) "knecta_ranked" WHERE "r" <= ${Math.max(1, Math.floor(limit))} ORDER BY "c", "r"`;
}

/**
 * Read the result of `buildTopValuesOfColumnsSql`: one list of values per
 * column, in the order the columns were given. The position arrives as a
 * number, a bigint or text, depending on the engine.
 */
export function parseTopValuesOfColumns(rows: readonly unknown[][], columnCount: number): string[][] {
  const values: string[][] = Array.from({ length: columnCount }, () => []);
  for (const [position, value] of rows) {
    const text = toText(value);
    if (text) values[toCount(position) ?? -1]?.push(text);
  }
  return values;
}

/**
 * Whether columns are unique over a whole table (#775): one row with the row
 * count `n`, then per column `i` its distinct count `d<i>` and its non-null
 * count `k<i>`. A column is unique and never empty when both equal `n`.
 *
 * No sample: a column can repeat after the rows the statistics read. The
 * relation is named once, so a view is computed once. No CTE, so that a caller
 * can put a `WITH` clause in front.
 */
export function buildUniqueColumnsSql(tableRef: string, columns: readonly string[]): string {
  if (columns.length === 0 || columns.length > PROFILE_COLUMNS_PER_STATEMENT) {
    throw new Error(`A uniqueness statement takes 1 to ${PROFILE_COLUMNS_PER_STATEMENT} columns, not ${columns.length}`);
  }
  const counts = columns.map(quoteIdent).map((q, i) => `COUNT(DISTINCT ${q}) AS "d${i}", COUNT(${q}) AS "k${i}"`);
  return `SELECT COUNT(*) AS "n", ${counts.join(', ')} FROM ${tableRef}`;
}

export interface UniqueColumnCounts {
  rowCount: number | null;
  /** In the order the columns were given. */
  columns: { distinctCount: number | null; nonNullCount: number | null }[];
}

/** Read the positional result of `buildUniqueColumnsSql`. */
export function parseUniqueColumnsRow(row: readonly unknown[], columnCount: number): UniqueColumnCounts {
  return {
    rowCount: toCount(row[0]),
    columns: Array.from({ length: columnCount }, (_, i) => ({
      distinctCount: toCount(row[1 + i * 2]),
      nonNullCount: toCount(row[2 + i * 2]),
    })),
  };
}

/** Read the positional result of `buildColumnStatsSql`. */
export function parseColumnStatsRow(
  row: unknown[],
  columnCount: number,
): { sampledRows: number | null; columns: ParsedColumnStats[] } {
  const sampledRows = toCount(row[0]);
  const columns: ParsedColumnStats[] = [];
  for (let i = 0; i < columnCount; i++) {
    const base = 1 + i * 4;
    const emptyCount = toCount(row[base + 1]);
    columns.push({
      distinctCount: toCount(row[base]),
      // SUM over zero rows is NULL
      emptyCount: emptyCount === null && sampledRows === 0 ? 0 : emptyCount,
      min: toText(row[base + 2]),
      max: toText(row[base + 3]),
    });
  }
  return { sampledRows, columns };
}

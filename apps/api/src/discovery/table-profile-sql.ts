/**
 * SQL built in code for table profiling (SMQ.6, #314). Pure; no I/O.
 *
 * Every statement reads a sample of the first `sampleRows` rows of one table
 * (`SELECT * ... LIMIT n` in a subquery) and only aggregates over it, so the
 * cost is bounded whatever the table size. Identifiers are double-quoted with
 * embedded quotes doubled, which PostgreSQL, Snowflake and DuckDB (the
 * discovery engines) all accept. The statements still go through the shared
 * read-only validator before they reach the warehouse.
 */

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

export function quoteIdent(id: string): string {
  return `"${String(id).replace(/"/g, '""')}"`;
}

export function profileTableRef(dialect: ProfileDialect, database: string, schema: string, table: string): string {
  switch (dialect) {
    case 'snowflake':
    // Data lakes: bucket or container, folder and file; the driver reads the table at this address
    case 'duckdb':
      return `${quoteIdent(database)}.${quoteIdent(schema)}.${quoteIdent(table)}`;
    default:
      return `${quoteIdent(schema)}.${quoteIdent(table)}`;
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

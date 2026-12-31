/**
 * SQL built in code for table profiling (SMQ.6, #314). Pure; no I/O.
 *
 * Every statement but one reads a sample of about `sampleRows` rows of one
 * table (in a subquery) and only aggregates over it: random rows when the
 * caller passes the clause of `randomSampleOf` (#1345), else the first ones
 * (`LIMIT n`), whose cost is bounded whatever the table size. The exception is
 * `buildUniqueColumnsSql` (#775), which counts over the whole table: only the
 * time limit bounds it. Identifiers are double-quoted with
 * embedded quotes doubled, which PostgreSQL, Snowflake and DuckDB all accept;
 * what Databricks writes differently is in `profileSyntax`. The statements
 * still go through the shared read-only validator before they reach the
 * warehouse.
 */
import { PG_MAX_IDENTIFIER_BYTES, quoteAddress, quoteBacktickAddress, quoteBacktickIdentifier, quoteIdentifier } from '../connections/drivers/query-helpers';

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

/** Engines with a profiling dialect. Whether a connection of one is offered is `supportsDiscovery` alone. */
export type ProfileDialect = 'postgresql' | 'snowflake' | 'duckdb' | 'databricks';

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
    case 'databricks':
      return 'databricks';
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

/** What the statements built in code write differently on one engine. */
export interface ProfileSyntax {
  /** A name, quoted. */
  name: (id: string) => string;
  /** An expression as text. */
  text: (expr: string) => string;
  /** The type of a double-precision number. */
  double: string;
}

const COMMON_SYNTAX: ProfileSyntax = { name: quoteIdent, text: (expr) => `CAST(${expr} AS VARCHAR)`, double: 'DOUBLE PRECISION' };

/** Databricks SQL reads double quotes as a text, wants a length for VARCHAR and has no DOUBLE PRECISION. */
const DATABRICKS_SYNTAX: ProfileSyntax = {
  name: (id) => quoteBacktickIdentifier(id, {}),
  text: (expr) => `CAST(${expr} AS STRING)`,
  double: 'DOUBLE',
};

/** The syntax of an engine; without one, that of PostgreSQL, Snowflake and DuckDB. Takes the names of `SqlDialect` too. */
export function profileSyntax(dialect?: string | null): ProfileSyntax {
  return dialect === 'databricks' ? DATABRICKS_SYNTAX : COMMON_SYNTAX;
}

export function profileTableRef(dialect: ProfileDialect, database: string, schema: string, table: string): string {
  switch (dialect) {
    case 'snowflake':
    // Data lakes: bucket or container, folder and file; the driver reads the table at this address
    case 'duckdb':
      return quoteAddress({ database, schema, table });
    // Catalog, schema, table
    case 'databricks':
      return quoteBacktickAddress({ database, schema, table });
    default:
      return quoteAddress({ schema, table }, maxIdentifierBytes(dialect));
  }
}

function sampleRowsClause(sampleRows: number): number {
  return Math.max(1, Math.floor(sampleRows));
}

/** Where the rows of a sample come from: anywhere in the table, or its first rows. */
export type SampleKind = 'random' | 'first_rows';

/** Asks the discovery service for random rows; the row estimate of the catalog sizes the share. */
export interface RandomSampleRequest {
  rowCountEstimate: number | null;
}

/** A statement over random rows failed (`cause` says how): the first rows of the table may still be read. */
export class RandomSampleFailedError extends Error {
  constructor(readonly cause: unknown) {
    super('The random sample could not be read');
    this.name = 'RandomSampleFailedError';
  }
}

/** The sampling clause of a table and the most rows to take of it. */
export interface RandomSample {
  /** Written after the table reference; no value and no name of the warehouse is in it. */
  clause: string;
  /** Null when the clause itself says how many rows. */
  maxRows: number | null;
  /** Fewer rows than this are not the sample that was asked for: an estimate far from the truth. */
  leastRows: number;
}

/** Any fixed number: a retry of a run, and the second statement on a table, read the same rows. */
const SAMPLE_SEED = 1345;
/**
 * PostgreSQL: up to this many rows each row is drawn by itself (`BERNOULLI`),
 * which reads the whole table; a larger one is sampled by page (`SYSTEM`), which
 * reads only the pages it takes. On a small table few pages would be taken, and
 * neighbouring rows are alike.
 */
const ROW_SAMPLING_MAX_ROWS = 100_000;

/**
 * A random sample of about `sampleRows` rows, or null when the engine cannot
 * take one of this table: without a row estimate there is no share to ask for
 * (a view, a table never analysed), and a table that is no larger than the
 * sample is read whole. DuckDB draws an exact number and needs no estimate; it
 * reads the whole file for it. Databricks has a sampling clause that was never
 * run on a workspace, and its catalog has no row estimate: first rows. Pure.
 */
export function randomSampleOf(dialect: ProfileDialect, sampleRows: number, rowCountEstimate: number | null): RandomSample | null {
  if (dialect === 'databricks') return null;
  const rows = sampleRowsClause(sampleRows);
  if (rowCountEstimate !== null && rowCountEstimate <= rows) return null;
  if (dialect === 'duckdb') return { clause: `TABLESAMPLE reservoir(${rows} ROWS) REPEATABLE (${SAMPLE_SEED})`, maxRows: null, leastRows: 0 };
  if (rowCountEstimate === null) return null;
  // Decimal notation always: an exponent is no number to every engine
  const percent = Math.max(0.000001, (rows / rowCountEstimate) * 100).toFixed(6);
  const bounds = { maxRows: rows * 3, leastRows: Math.ceil(rows / 2) };
  return dialect === 'snowflake'
    ? { clause: `SAMPLE BERNOULLI (${percent}) SEED (${SAMPLE_SEED})`, ...bounds }
    : { clause: `TABLESAMPLE ${rowCountEstimate <= ROW_SAMPLING_MAX_ROWS ? 'BERNOULLI' : 'SYSTEM'} (${percent}) REPEATABLE (${SAMPLE_SEED})`, ...bounds };
}

/** `SELECT <columns> FROM <table>` over the rows of the sample. */
function sampleOf(tableRef: string, columns: string, sampleRows: number, random: RandomSample | null, where = ''): string {
  const limit = random ? random.maxRows : sampleRowsClause(sampleRows);
  return `SELECT ${columns} FROM ${tableRef}${random ? ` ${random.clause}` : ''}${where}${limit === null ? '' : ` LIMIT ${limit}`}`;
}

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
  random: RandomSample | null = null,
  dialect?: string,
): string {
  const { name, text: asText } = profileSyntax(dialect);
  const parts: string[] = [`COUNT(*) AS ${name('n')}`];
  columns.forEach((col, i) => {
    const q = name(col.name);
    // Distinct over the text form for types without equality (json, arrays, ...)
    const distinctExpr = col.kind === 'other' ? asText(q) : q;
    parts.push(`COUNT(DISTINCT ${distinctExpr}) AS ${name(`d${i}`)}`);
    const empty = col.kind === 'text'
      ? `${q} IS NULL OR TRIM(${asText(q)}) = ''`
      : `${q} IS NULL`;
    parts.push(`SUM(CASE WHEN ${empty} THEN 1 ELSE 0 END) AS ${name(`e${i}`)}`);
    if (col.kind === 'numeric' || col.kind === 'temporal') {
      parts.push(`${asText(`MIN(${q})`)} AS ${name(`lo${i}`)}`);
      parts.push(`${asText(`MAX(${q})`)} AS ${name(`hi${i}`)}`);
    } else {
      parts.push(`NULL AS ${name(`lo${i}`)}`);
      parts.push(`NULL AS ${name(`hi${i}`)}`);
    }
  });
  return `SELECT ${parts.join(', ')} FROM (${sampleOf(tableRef, '*', sampleRows, random)}) ${name('knecta_sample')}`;
}

/** Most characters of one value a top-values statement returns (#1555): a text column can hold whole documents. */
export const MAX_TOP_VALUE_LENGTH = 500;

/** The start of a text, for the output only: values are grouped, ranked and ordered whole. */
const startOfText = (text: string): string => `SUBSTRING(${text}, 1, ${MAX_TOP_VALUE_LENGTH})`;

/**
 * The most frequent non-blank values of one column in the sample, as text,
 * most frequent first (ties alphabetical): output columns `v`, `c`. Of a value
 * only its first `MAX_TOP_VALUE_LENGTH` characters are returned, so two long
 * values can come back as the same text.
 */
export function buildTopValuesSql(
  tableRef: string,
  column: string,
  sampleRows: number,
  limit: number,
  random: RandomSample | null = null,
  dialect?: string,
): string {
  const { name, text: asText } = profileSyntax(dialect);
  const q = name(column);
  const v = asText(q);
  return (
    `SELECT ${startOfText(v)} AS ${name('v')}, COUNT(*) AS ${name('c')} ` +
    `FROM (${sampleOf(tableRef, q, sampleRows, random, ` WHERE ${q} IS NOT NULL`)}) ${name('knecta_sample')} ` +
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
 * alphabetical), at most `limit` rows per column, each value cut as in
 * `buildTopValuesSql`.
 *
 * The relation is named once, so a view is computed once however many columns
 * are read, and only the given columns are selected. The values of every
 * column come from the same rows, as the statistics do. That
 * differs from `buildTopValuesSql`, which skips the empty rows of its column
 * before it counts to `sampleRows`: a column that is mostly empty can give
 * fewer values here, or none.
 *
 * No CTE, so that a caller can put a `WITH` clause in front.
 */
export function buildTopValuesOfColumnsSql(
  tableRef: string,
  columns: readonly string[],
  sampleRows: number,
  limit: number,
  random: RandomSample | null = null,
  dialect?: string,
): string {
  if (columns.length === 0 || columns.length > PROFILE_COLUMNS_PER_STATEMENT) {
    throw new Error(`A top-values statement takes 1 to ${PROFILE_COLUMNS_PER_STATEMENT} columns, not ${columns.length}`);
  }
  const { name, text: asText } = profileSyntax(dialect);
  const [c, v, r, sampled, listed] = ['c', 'v', 'r', 'knecta_sample', 'knecta_columns'].map(name);
  const quoted = columns.map(name);
  const sample = sampleOf(tableRef, quoted.join(', '), sampleRows, random);
  // Not VALUES: the SQL analysis, which tells the DuckDB driver the tables of a statement, does not read it here
  const positions = columns.map((_, i) => (i === 0 ? `SELECT 0 AS ${c}` : `SELECT ${i}`)).join(' UNION ALL ');
  const value = quoted.map((q, i) => `WHEN ${i} THEN ${asText(`${sampled}.${q}`)}`).join(' ');
  const cells =
    `SELECT ${listed}.${c} AS ${c}, CASE ${listed}.${c} ${value} END AS ${v} ` +
    `FROM (${sample}) ${sampled} CROSS JOIN (${positions}) ${listed}`;
  const ranked =
    `SELECT ${c}, ${v}, ROW_NUMBER() OVER (PARTITION BY ${c} ORDER BY COUNT(*) DESC, ${v}) AS ${r} ` +
    `FROM (${cells}) ${name('knecta_cells')} WHERE TRIM(${v}) <> '' GROUP BY ${c}, ${v}`;
  return `SELECT ${c}, ${startOfText(v)} AS ${v} FROM (${ranked}) ${name('knecta_ranked')} WHERE ${r} <= ${Math.max(1, Math.floor(limit))} ORDER BY ${c}, ${r}`;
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
export function buildUniqueColumnsSql(tableRef: string, columns: readonly string[], dialect?: string): string {
  if (columns.length === 0 || columns.length > PROFILE_COLUMNS_PER_STATEMENT) {
    throw new Error(`A uniqueness statement takes 1 to ${PROFILE_COLUMNS_PER_STATEMENT} columns, not ${columns.length}`);
  }
  const { name } = profileSyntax(dialect);
  const counts = columns.map((column, i) => `COUNT(DISTINCT ${name(column)}) AS ${name(`d${i}`)}, COUNT(${name(column)}) AS ${name(`k${i}`)}`);
  return `SELECT COUNT(*) AS ${name('n')}, ${counts.join(', ')} FROM ${tableRef}`;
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

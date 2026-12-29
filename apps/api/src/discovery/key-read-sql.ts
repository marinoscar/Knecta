/**
 * SQL built in code for the proof of a relationship between two connections
 * (#645, docs/research/semantic-models-across-connections.md section 12).
 * Pure; no I/O.
 *
 * The two sides cannot be joined in one statement, so key values are read:
 * a sample of the distinct keys of the `from` side, then those of the `to`
 * side that are in it, found by the MD5 of the key. No value of one
 * connection is written into a statement of the other. Only the key columns
 * are read, and every statement has a `LIMIT`.
 *
 * A key is text, made the same way on every engine: numbers without a
 * fraction as integers, text trimmed and in lower case, the columns of a
 * composite key joined with `CHR(31)`. Nothing else is changed.
 */
import type { DatasetRelation } from '../semantic-models/sources/dataset-relation';
import { quoteBacktickIdentifier, quoteIdentifier } from '../connections/drivers/query-helpers';
import { ProfileDialect, maxIdentifierBytes, profileSyntax } from './table-profile-sql';

/** How a key column is written as text. */
export type KeyColumnKind = 'integer' | 'decimal' | 'float' | 'text';

export interface KeyColumn {
  name: string;
  kind: KeyColumnKind;
}

export interface KeyTable {
  schema: string;
  table: string;
  columns: KeyColumn[];
  /** #673: the dataset the keys are of, when it may be a query dataset; its query is then read in place of the table. */
  relation?: DatasetRelation;
}

export type KeyReadRequest =
  /** Distinct keys, in the order of their MD5: the same sample on each read. */
  | { kind: 'sample'; table: KeyTable; limit: number }
  /** The distinct keys whose MD5 is one of `hashes`. */
  | { kind: 'lookup'; table: KeyTable; hashes: string[] }
  /** How many there are. With `stripZeros`, keys are compared without their leading zeros. */
  | { kind: 'lookup_count'; table: KeyTable; hashes: string[]; stripZeros?: boolean };

export type KeyReadResult = { keys: string[] } | { count: number };

/** Most hashes in one statement. */
export const MAX_HASHES_PER_READ = 10_000;

const MD5_TEXT = /^[0-9a-f]{32}$/;
const WHITE_SPACE = 'CHR(32) || CHR(9) || CHR(10) || CHR(11) || CHR(12) || CHR(13)';

/** A number as text, without the zeros of an empty fraction. */
function numberText(dialect: ProfileDialect, column: string, kind: 'decimal' | 'float'): string {
  const { text } = profileSyntax(dialect);
  if (dialect === 'postgresql') {
    // A `real` cast to numeric directly keeps six digits only
    const n = kind === 'float' ? `CAST(CAST(${column} AS DOUBLE PRECISION) AS NUMERIC)` : `CAST(${column} AS NUMERIC)`;
    return `CASE WHEN ${n} = TRUNC(${n}) THEN ${text(`TRUNC(${n})`)} ELSE ${text(n)} END`;
  }
  // Databricks SQL has TRUNC for dates only
  const whole = dialect === 'databricks' ? `FLOOR(${column})` : `TRUNC(${column})`;
  return `CASE WHEN ${column} = ${whole} THEN ${text(`CAST(${column} AS DECIMAL(38, 0))`)} ELSE ${text(column)} END`;
}

/** A column of the table alias `t`; a name the engine would cut is refused (#740). */
const keyColumnRef = (dialect: ProfileDialect, name: string) =>
  `t.${dialect === 'databricks' ? quoteBacktickIdentifier(name, {}) : quoteIdentifier(name, {}, maxIdentifierBytes(dialect))}`;

function keyColumnText(dialect: ProfileDialect, { name, kind }: KeyColumn): string {
  const { text } = profileSyntax(dialect);
  const column = keyColumnRef(dialect, name);
  if (kind === 'integer') return text(column);
  if (kind !== 'text') return numberText(dialect, column, kind);
  const trim = dialect === 'postgresql' || dialect === 'databricks' ? 'BTRIM' : 'TRIM';
  return `LOWER(${trim}(${text(column)}, ${WHITE_SPACE}))`;
}

/** The key of a row as text, over the table alias `t`, and what makes it a whole key. */
export function keyText(dialect: ProfileDialect, columns: readonly KeyColumn[]): { expression: string; whole: string } {
  if (columns.length === 0) throw new Error('A key read needs at least one column');
  const parts = columns.map((c) => keyColumnText(dialect, c));
  const present = columns.flatMap((c, i) => [
    `${keyColumnRef(dialect, c.name)} IS NOT NULL`,
    ...(c.kind === 'text' ? [`${parts[i]} <> ''`] : []),
  ]);
  return { expression: parts.join(' || CHR(31) || '), whole: present.join(' AND ') };
}

/** The rows that have a whole key, as `SELECT <key> AS k ...`. */
function keyRows(dialect: ProfileDialect, tableRef: string, columns: KeyColumn[], distinct: boolean): string {
  const { expression, whole } = keyText(dialect, columns);
  return `SELECT ${distinct ? 'DISTINCT ' : ''}${expression} AS k FROM ${tableRef} t WHERE ${whole}`;
}

function hashList(hashes: string[]): string {
  if (hashes.length === 0 || hashes.length > MAX_HASHES_PER_READ) throw new Error(`A key lookup takes 1 to ${MAX_HASHES_PER_READ} hashes`);
  if (!hashes.every((h) => MD5_TEXT.test(h))) throw new Error('A key lookup takes MD5 hashes only');
  return hashes.map((h) => `'${h}'`).join(', ');
}

/** The most rows the statement of a request returns. */
export function keyReadMaxRows(request: KeyReadRequest): number {
  if (request.kind === 'lookup_count') return 1;
  return request.kind === 'sample' ? Math.max(1, Math.floor(request.limit)) : request.hashes.length;
}

export function buildKeyReadSql(dialect: ProfileDialect, tableRef: string, request: KeyReadRequest): string {
  const { columns } = request.table;
  const limit = `LIMIT ${keyReadMaxRows(request)}`;
  if (request.kind === 'sample') {
    return `SELECT d.k FROM (${keyRows(dialect, tableRef, columns, true)}) d ORDER BY MD5(d.k) ${limit}`;
  }
  const rows = keyRows(dialect, tableRef, columns, false);
  if (request.kind === 'lookup') {
    return `SELECT DISTINCT d.k FROM (${rows}) d WHERE MD5(d.k) IN (${hashList(request.hashes)}) ${limit}`;
  }
  // The two arguments of LTRIM stand the other way round in Databricks SQL
  const stripped = dialect === 'databricks' ? "TRIM(LEADING '0' FROM d.k)" : "LTRIM(d.k, '0')";
  const key = request.stripZeros ? stripped : 'd.k';
  return `SELECT COUNT(DISTINCT ${key}) AS matched FROM (${rows}) d WHERE MD5(${key}) IN (${hashList(request.hashes)}) ${limit}`;
}

export function parseKeyRead(request: KeyReadRequest, rows: unknown[][]): KeyReadResult {
  if (request.kind === 'lookup_count') return { count: Number(rows[0]?.[0] ?? 0) || 0 };
  return { keys: rows.map((r) => String(r[0])) };
}

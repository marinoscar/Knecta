/**
 * SQL built in code for the relationship proof (SMQ.7, #315). Pure; no I/O.
 *
 * `prove_relationships` checks every relationship against the data before it
 * enters a semantic model (docs/research/semantic-model-quality.md §5.7).
 * Each statement here returns counts only: never a warehouse value leaves the
 * database (the dense-range check returns a span and a distinct count, not a
 * minimum or a maximum). All columns of a composite key take part in every
 * statement. Identifiers, casts and type names are those of the engine
 * (`profileSyntax`); table references come from `profileTableRef`.
 * The statements still go through the shared read-only validator.
 *
 * Unlike profiling, the proof reads whole tables, not a sample: a sample of
 * the first rows cannot show containment. A statement that takes too long is
 * stopped at `PROOF_STATEMENT_TIMEOUT_MS` and the relationship is `inconclusive`.
 */
import type { DatasetRelation } from '../semantic-models/sources/dataset-relation';
import { profileSyntax, type ProfileSyntax } from './table-profile-sql';

/**
 * Time limit the engine puts on one statement of a relationship proof or a key
 * read (#759). Longer than a driver's default: the proof reads whole tables.
 */
export const PROOF_STATEMENT_TIMEOUT_MS = 60_000;

export interface ProofSide {
  /** Table reference, already quoted (`profileTableRef`), or the name of the CTE that holds a query dataset. */
  tableRef: string;
  columns: string[];
}

/** Statements the proof can ask for. */
export type RelationshipProofRequest =
  | ({ kind: 'uniqueness'; columns: string[] } & ProofRelationRef)
  | { kind: 'containment'; from: ProofTable; to: ProofTable; castToText: boolean }
  | { kind: 'probe'; from: ProofTable; to: ProofTable; castToText: boolean }
  | ({ kind: 'integer_range'; column: string } & ProofRelationRef)
  /** #758: how many rows of the target hold the same value in its key `column` and in `other`. */
  | ({ kind: 'key_copy'; column: string; other: string; castToText: boolean } & ProofRelationRef);

/**
 * What a statement reads: a table by its names, or (#673) a query dataset by
 * `relation`. With a `relation` that is a query dataset the names are not
 * used: the statement holds the query as a CTE, after its rules were checked.
 */
export interface ProofRelationRef {
  schema: string;
  table: string;
  relation?: DatasetRelation;
}

export interface ProofTable extends ProofRelationRef {
  columns: string[];
}

export interface UniquenessCounts {
  /** Rows whose key columns are all non-null. */
  rows: number;
  /** Distinct key tuples among them. */
  distinct: number;
}

export interface ContainmentCounts {
  /** `from` rows whose columns are all non-null. */
  fromRows: number;
  /** Distinct `from` tuples among them. */
  fromDistinct: number;
  /** Distinct `from` tuples present in `to`. */
  matchedDistinct: number;
  /** `from` rows (non-null) with no match in `to`. */
  orphanRows: number;
}

export interface ProbeResult {
  /** The join returned at least one row. */
  hit: boolean;
}

export interface IntegerRangeCounts {
  distinct: number;
  /** max - min + 1, or 0 for no rows. */
  span: number;
}

export interface KeyCopyCounts {
  /** Rows with a non-null key. */
  rows: number;
  /** Those whose other column equals the key in the same row; a null there is not equal. */
  same: number;
}

export type RelationshipProofResult = UniquenessCounts | ContainmentCounts | ProbeResult | IntegerRangeCounts | KeyCopyCounts;

const col = (syntax: ProfileSyntax, alias: string, name: string, castToText: boolean) => {
  const ref = `${alias}.${syntax.name(name)}`;
  return castToText ? syntax.text(ref) : ref;
};

const notNull = (syntax: ProfileSyntax, alias: string, columns: string[]) =>
  columns.map((c) => `${alias}.${syntax.name(c)} IS NOT NULL`).join(' AND ');

function match(syntax: ProfileSyntax, from: ProofSide, to: ProofSide, castToText: boolean): string {
  return from.columns.map((c, i) => `${col(syntax, 't', to.columns[i], castToText)} = ${col(syntax, 'f', c, castToText)}`).join(' AND ');
}

function assertSameWidth(from: ProofSide, to: ProofSide): void {
  if (from.columns.length === 0 || from.columns.length !== to.columns.length) {
    throw new Error('A relationship proof needs the same number of columns (at least one) on both sides');
  }
}

/**
 * Target uniqueness: non-null rows and distinct key tuples of `side`. The key
 * is unique when both counts are equal. The relation is read once (#759): it
 * can be a view that is expensive to compute.
 */
export function buildUniquenessSql(side: ProofSide, dialect?: string): string {
  if (side.columns.length === 0) throw new Error('A uniqueness check needs at least one column');
  const syntax = profileSyntax(dialect);
  const cols = side.columns.map((c) => `t.${syntax.name(c)}`).join(', ');
  return [
    'SELECT SUM(g.n) AS key_rows, COUNT(*) AS key_distinct',
    `FROM (SELECT COUNT(*) AS n FROM ${side.tableRef} t WHERE ${notNull(syntax, 't', side.columns)} GROUP BY ${cols}) g`,
  ].join('\n');
}

/**
 * Containment and orphans of `from` in `to`: non-null `from` rows, their
 * distinct tuples, the distinct tuples found in `to`, and the rows with no
 * match. With `castToText` both sides are compared as text.
 *
 * Each relation is read once (#759): it can be a view that is expensive to
 * compute. The `from` keys are grouped with their row count, on their own
 * values also with `castToText`, and joined to the distinct `to` keys. A `from`
 * key can still equal several distinct `to` keys when the types differ (the
 * number 1 and the texts '1' and '01' in Snowflake), so the join is grouped by
 * the `from` key again before anything is counted. No CTE: the caller puts the
 * `WITH` clause of a query dataset in front. The sums are NULL over no rows,
 * which `parseContainmentRow` reads as 0.
 */
export function buildContainmentSql(from: ProofSide, to: ProofSide, castToText: boolean, dialect?: string): string {
  assertSameWidth(from, to);
  const syntax = profileSyntax(dialect);
  const list = (item: (column: string, i: number) => string, columns: string[]) => columns.map(item).join(', ');
  const fromKeys = list((c, i) => `f.${syntax.name(c)} AS k${i}`, from.columns);
  const fromGroup = list((c) => `f.${syntax.name(c)}`, from.columns);
  const toKeys = list((c, i) => `${col(syntax, 't', c, castToText)} AS k${i}`, to.columns);
  const on = from.columns.map((_, i) => `tk.k${i} = ${castToText ? syntax.text(`fk.k${i}`) : `fk.k${i}`}`).join(' AND ');
  return [
    'SELECT',
    '  SUM(m.n) AS from_rows,',
    '  COUNT(*) AS from_distinct,',
    '  SUM(m.found) AS matched_distinct,',
    '  SUM(CASE WHEN m.found = 0 THEN m.n ELSE 0 END) AS orphan_rows',
    'FROM (',
    '  SELECT MAX(fk.n) AS n, MAX(CASE WHEN tk.k0 IS NULL THEN 0 ELSE 1 END) AS found',
    `  FROM (SELECT ${fromKeys}, COUNT(*) AS n FROM ${from.tableRef} f WHERE ${notNull(syntax, 'f', from.columns)} GROUP BY ${fromGroup}) fk`,
    `  LEFT JOIN (SELECT DISTINCT ${toKeys} FROM ${to.tableRef} t WHERE ${notNull(syntax, 't', to.columns)}) tk ON ${on}`,
    `  GROUP BY ${list((_, i) => `fk.k${i}`, from.columns)}`,
    ') m',
  ].join('\n');
}

/** Join probe: one row when the join of `from` and `to` returns anything. */
export function buildJoinProbeSql(from: ProofSide, to: ProofSide, castToText: boolean, dialect?: string): string {
  assertSameWidth(from, to);
  return `SELECT 1 AS hit FROM ${from.tableRef} f JOIN ${to.tableRef} t ON ${match(profileSyntax(dialect), from, to, castToText)} LIMIT 1`;
}

/**
 * Distinct count and span (max - min + 1) of an integer column. The minimum
 * and maximum stay in the database: only their difference is returned.
 */
export function buildIntegerRangeSql(side: ProofSide, dialect?: string): string {
  if (side.columns.length !== 1) throw new Error('An integer range check takes one column');
  const syntax = profileSyntax(dialect);
  const c = `t.${syntax.name(side.columns[0])}`;
  return [
    'SELECT',
    `  COUNT(DISTINCT ${c}) AS value_distinct,`,
    `  CAST(MAX(${c}) AS ${syntax.double}) - CAST(MIN(${c}) AS ${syntax.double}) + 1 AS value_span`,
    `FROM ${side.tableRef} t WHERE ${c} IS NOT NULL`,
  ].join('\n');
}

/** Rows of `tableRef` with a non-null key, and those where `other` equals the key in the same row (#758). One read of the table. */
export function buildKeyCopySql(
  { tableRef, column, other, castToText }: { tableRef: string; column: string; other: string; castToText: boolean },
  dialect?: string,
): string {
  const syntax = profileSyntax(dialect);
  return [
    'SELECT',
    '  COUNT(*) AS key_rows,',
    `  SUM(CASE WHEN ${col(syntax, 't', column, castToText)} = ${col(syntax, 't', other, castToText)} THEN 1 ELSE 0 END) AS same_rows`,
    `FROM ${tableRef} t WHERE ${notNull(syntax, 't', [column])}`,
  ].join('\n');
}

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(String(v));
  return Number.isFinite(n) ? n : 0;
}

export function parseUniquenessRow(row: unknown[] | undefined): UniquenessCounts {
  return { rows: num(row?.[0]), distinct: num(row?.[1]) };
}

export function parseContainmentRow(row: unknown[] | undefined): ContainmentCounts {
  return { fromRows: num(row?.[0]), fromDistinct: num(row?.[1]), matchedDistinct: num(row?.[2]), orphanRows: num(row?.[3]) };
}

export function parseIntegerRangeRow(row: unknown[] | undefined): IntegerRangeCounts {
  const distinct = num(row?.[0]);
  return { distinct, span: distinct === 0 ? 0 : num(row?.[1]) };
}

export function parseKeyCopyRow(row: unknown[] | undefined): KeyCopyCounts {
  return { rows: num(row?.[0]), same: num(row?.[1]) };
}

/**
 * Table profiling for semantic model generation (SMQ.6, #314).
 *
 * `profile_tables` reads evidence about each selected table before any model
 * call: per column the distinct count, empty share, uniqueness and emptiness
 * flags, min and max of numeric and date columns, a detected date format for
 * text columns and up to `maxSampleValues` short sample values for
 * low-cardinality text columns (up to `LOW_CARDINALITY_MAX` for the describe
 * prompt, #1556); and the table and column comments.
 *
 * Everything here is deterministic. A query that cannot run leaves the
 * column's evidence `inconclusive` (never a guess) and the table continues.
 * After a statement that ran out of time no further one is sent for the
 * table: on a slow view each would take as long (#756).
 *
 * The rows are drawn at random where the engine can (#1345): the first rows of
 * a table are often its oldest, or all of one kind. A random sample that fails,
 * runs out of time or comes back with too few rows is given up for the table,
 * and its first rows are read instead; the profile says which it was.
 *
 * A column becomes a unique key only when it is unique over the whole table
 * (#775): shown by the sample when that held every row, else by one more
 * statement. A check that cannot run leaves the column out, with a reason.
 *
 * Sample values and min/max are warehouse values: they go to the describe
 * prompt only (and sample values to `ai_context.sample_data`, as before), and
 * never to logs, audit, the run report or element evidence
 * (`columnEvidence` strips them).
 */
import type { ColumnInfo, ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import { isWarehouseTimeout } from '../../../connections/drivers/warehouse-error';
import { columnKind, PROFILE_COLUMNS_PER_STATEMENT, ProfileColumnKind, ProfileColumnSpec, RandomSampleFailedError, RandomSampleRequest, SampleKind, UniqueColumnCounts } from '../../../discovery/table-profile-sql';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import { isCrossSourceError } from '../../sources/cross-source-relation';
import type { SourceScope } from '../../sources/dataset-source';
import { isEligibleForSampleData } from '../utils/inject-field-data-types';
import { isKeyLikeName } from '../utils/name-words';

export { isKeyLikeName };

/** Share of distinct values among non-empty ones at which a column counts as unique. */
export const UNIQUE_RATIO = 0.95;
/** Most distinct values a text column may have for its values to be shown as samples. */
export const LOW_CARDINALITY_MAX = 50;
/** Longest sample value passed on, in characters. */
export const MAX_SAMPLE_VALUE_LENGTH = 25;
/** Values read from a text column to detect a date format. */
export const DATE_FORMAT_PROBE_VALUES = 10;
/** Fewest sampled rows for a column found unique on the sample to become a unique key. */
export const MIN_ROWS_FOR_UNIQUE_KEY = 50;
export interface ProfileSettings {
  sampleRows: number;
  maxSampleValues: number;
  denyPatterns: string[];
  /** `semanticModel.profiling.randomSample`; on when absent. */
  randomSample?: boolean;
}

export type ColumnEvidenceStatus = 'profiled' | 'inconclusive';

/** Why a column's evidence is inconclusive, or why it has no sample values. */
export type ColumnProfileReason =
  | 'query_failed'
  | 'no_rows'
  | 'deny_pattern'
  | 'not_text'
  | 'high_cardinality'
  | 'values_query_failed'
  /** A statement on the table ran out of time; nothing more was read of it. */
  | 'timeout';

/** What a unique key rests on: a declared constraint, a check over the whole table, or a sample that held the whole table (#775). */
export type UniqueKeyBasis = 'declared' | 'full' | 'sample';

/** Why a column that was unique in the sample is no unique key (#775). */
export type UniqueKeyLeftOutReason =
  /** It repeats in the table. */
  | 'not_unique'
  /** It has rows without a value in the table. */
  | 'has_nulls'
  /** Not checked: a statement on the table ran out of time, this one or an earlier one. */
  | 'timeout'
  /** Not checked: the statement failed. */
  | 'check_failed'
  /** Not checked: more columns than one statement takes. */
  | 'too_many_candidates';

export interface UniqueKeyLeftOut {
  column: string;
  reason: UniqueKeyLeftOutReason;
}

export interface ColumnProfile {
  name: string;
  dataType: string;
  kind: ProfileColumnKind;
  isPrimaryKey: boolean;
  /** False: the engine records the key and does not enforce it, so it is no proof that the values are unique. */
  isKeyEnforced?: false;
  isNullable: boolean;
  comment: string | null;
  status: ColumnEvidenceStatus;
  reasonCode?: ColumnProfileReason;
  distinctCount: number | null;
  emptyCount: number | null;
  emptyShare: number | null;
  /** At least `UNIQUE_RATIO` distinct in the sample; false when a check over the whole table found a repeat (#775). */
  isUnique: boolean | null;
  allEmpty: boolean | null;
  /** Numeric and date columns only. Warehouse values: prompt only. */
  min: string | null;
  max: string | null;
  dateFormat: string | null;
  /** Low-cardinality text columns only, at most `maxSampleValues`, each cut to 25 characters. Prompt and `sample_data` only. */
  sampleValues: string[];
  /**
   * More of the same values, up to `LOW_CARDINALITY_MAX`, so that the describe step sees one meaning stored in several
   * forms (#1556). Read through `describedValues`, for the describe prompt only: never stored or logged.
   */
  describeValues?: string[];
  /** Why there are no sample values (deny pattern, not text, ...). */
  sampleValuesReason?: ColumnProfileReason;
}

/** The values of a column the describe prompt shows. Pure. */
export function describedValues(col: ColumnProfile): string[] {
  return col.describeValues ?? col.sampleValues;
}

export interface TableProfile extends SourceScope {
  /** `schema.table` */
  table: string;
  schema: string;
  name: string;
  status: 'profiled' | 'partial' | 'failed';
  reasonCode?: string;
  comment: string | null;
  rowCountEstimate: number | null;
  sampledRows: number | null;
  sampleRowsLimit: number;
  /** Which rows were read; absent when none were. */
  sampleKind?: SampleKind;
  /** The sample is every row of the table. */
  readWhole?: boolean;
  columns: ColumnProfile[];
  foreignKeys: ForeignKeyInfo[];
  /** Declared unique constraints (catalog), one column list each. */
  declaredUniqueKeys: string[][];
  /** Columns found unique over the whole table that are not the primary key (filled into `unique_keys`). */
  uniqueKeyCandidates: string[];
  /**
   * Columns of a key-like type proven unique and never empty over the whole
   * table, small tables included (#1345): targets a relationship may be looked
   * for at. A table of a few rows can be unique in a column by accident, so
   * these are not all `uniqueKeyCandidates`; the names decide there.
   */
  provenUniqueColumns?: string[];
  /** How `uniqueKeyCandidates` were found; `sample` when absent. */
  uniqueKeyBasis?: Exclude<UniqueKeyBasis, 'declared'>;
  /** Columns unique in the sample only, or not checked. Absent when there are none. */
  uniqueKeysLeftOut?: UniqueKeyLeftOut[];
  warehouseQueries: number;
  /**
   * Set when this is the profile of a query dataset (#673): the name of the
   * dataset. `table` is then `(query).<dataset>`, which is no table.
   */
  queryDataset?: string;
  /** `schema.table` of the tables the query reads: what a prompt may say of it, never the query. */
  queryReads?: string[];
}

/** Evidence of a column without any warehouse value (no samples, no min/max). */
export interface ColumnEvidence {
  status: ColumnEvidenceStatus;
  reasonCode?: ColumnProfileReason;
  sampledRows: number | null;
  distinctCount: number | null;
  emptyShare: number | null;
  isUnique: boolean | null;
  allEmpty: boolean | null;
  dateFormat: string | null;
  hasComment: boolean;
}

/** The discovery calls the profiler uses (a subset of `DiscoveryService`). */
export interface ProfileDiscovery {
  listColumns(connectionId: string, database: string, schema: string, table: string): Promise<{ data: ColumnInfo[] }>;
  getTableComment(connectionId: string, database: string, schema: string, table: string): Promise<{ data: string | null }>;
  listUniqueConstraints(connectionId: string, database: string, schema: string, table: string): Promise<{ data: string[][] }>;
  profileColumnStats(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: ProfileColumnSpec[],
    sampleRows: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: { sampleKind?: SampleKind; tooFewRows?: boolean; sampledRows: number | null; columns: { distinctCount: number | null; emptyCount: number | null; min: string | null; max: string | null }[] } }>;
  /** The most frequent values of several columns, at most `PROFILE_COLUMNS_PER_STATEMENT`, in one statement; one list per column. */
  getTopValuesOfColumns(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: string[],
    sampleRows: number,
    limit: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: string[][] }>;
  /** Counts of several columns over the whole table, at most `PROFILE_COLUMNS_PER_STATEMENT`, in one statement (#775). */
  countUniqueColumns(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    columns: string[],
  ): Promise<{ data: UniqueColumnCounts }>;
  /** The same for one column: when the statement for several fails, and for the time flag probe. */
  getTopColumnValues(
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    column: string,
    sampleRows: number,
    limit: number,
    random?: RandomSampleRequest,
  ): Promise<{ data: string[] }>;
}

// ---------------------------------------------------------------------------
// Date format detection (rule-based)
// ---------------------------------------------------------------------------

interface DateRule {
  format: string;
  test: (v: string) => boolean;
}

const pad2Valid = (m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const SLASH_YMD = /^(\d{4})\/(\d{2})\/(\d{2})$/;
const COMPACT_YMD = /^(\d{4})(\d{2})(\d{2})$/;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;
const DMY_OR_MDY = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;

const RULES: DateRule[] = [
  { format: 'YYYY-MM-DD', test: (v) => { const m = ISO_DATE.exec(v); return !!m && pad2Valid(+m[2], +m[3]); } },
  { format: 'YYYY-MM-DD HH:MM:SS', test: (v) => { const m = ISO_DATETIME.exec(v); return !!m && pad2Valid(+m[2], +m[3]); } },
  { format: 'YYYY/MM/DD', test: (v) => { const m = SLASH_YMD.exec(v); return !!m && pad2Valid(+m[2], +m[3]); } },
  { format: 'YYYYMMDD', test: (v) => { const m = COMPACT_YMD.exec(v); return !!m && +m[1] >= 1800 && +m[1] <= 2200 && pad2Valid(+m[2], +m[3]); } },
  { format: 'YYYY-MM', test: (v) => { const m = YEAR_MONTH.exec(v); return !!m && +m[2] >= 1 && +m[2] <= 12; } },
];

/**
 * The date format every value follows, or null. Day-first and month-first
 * forms are told apart only when a value proves it (a part above 12); else
 * the format says the order is unknown. Pure.
 */
export function detectDateFormat(values: string[]): string | null {
  const vals = values.map((v) => String(v).trim()).filter((v) => v !== '');
  if (vals.length === 0) return null;
  for (const rule of RULES) {
    if (vals.every(rule.test)) return rule.format;
  }
  // DD/MM/YYYY or MM/DD/YYYY (also with '-' or '.')
  let sep: string | null = null;
  let firstOver12 = false;
  let secondOver12 = false;
  for (const v of vals) {
    const m = DMY_OR_MDY.exec(v);
    if (!m) return null;
    if (sep === null) sep = m[2];
    if (m[2] !== sep) return null;
    const a = +m[1];
    const b = +m[3];
    if (a < 1 || b < 1 || a > 31 || b > 31 || (a > 12 && b > 12)) return null;
    if (a > 12) firstOver12 = true;
    if (b > 12) secondOver12 = true;
  }
  if (firstOver12 && secondOver12) return null;
  if (firstOver12) return `DD${sep}MM${sep}YYYY`;
  if (secondOver12) return `MM${sep}DD${sep}YYYY`;
  return `DD${sep}MM${sep}YYYY or MM${sep}DD${sep}YYYY (order unknown)`;
}

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

/** isUnique, allEmpty and emptyShare from counts. Null when the counts are unknown or the sample is empty. Pure. */
export function deriveFlags(sampledRows: number | null, distinctCount: number | null, emptyCount: number | null): {
  emptyShare: number | null;
  isUnique: boolean | null;
  allEmpty: boolean | null;
} {
  if (sampledRows === null || sampledRows <= 0 || emptyCount === null) {
    return { emptyShare: null, isUnique: null, allEmpty: null };
  }
  const nonEmpty = Math.max(0, sampledRows - emptyCount);
  const emptyShare = Math.min(1, emptyCount / sampledRows);
  const allEmpty = nonEmpty === 0;
  const isUnique = distinctCount === null ? null : nonEmpty > 0 && Math.min(distinctCount, nonEmpty) / nonEmpty >= UNIQUE_RATIO;
  return { emptyShare: round(emptyShare), isUnique, allEmpty };
}

function round(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Text-like kinds a sample value can be shown for. */
function isSampleable(col: ColumnInfo): boolean {
  return isEligibleForSampleData(col);
}

/**
 * True when a column found unique on the sample may be a unique key: exactly
 * unique (no repeated value) and never empty over at least
 * `MIN_ROWS_FOR_UNIQUE_KEY` sampled rows (on a small table every column looks
 * unique), a key-like type (text or integer; decimals, floats, booleans and
 * dates are not keys), for a number a name that reads like a key (an amount can
 * be unique by accident, #775), not the primary key on its own and not the
 * source of a foreign key. Pure.
 */
export function isUniqueKeyCandidate(
  col: ColumnProfile,
  sampledRows: number | null,
  primaryKey: string[],
  foreignKeyColumns: string[] = [],
  minRows = MIN_ROWS_FOR_UNIQUE_KEY,
): boolean {
  if (col.status !== 'profiled' || !col.isUnique || col.allEmpty) return false;
  if (sampledRows === null || sampledRows < minRows) return false;
  if (foreignKeyColumns.some((c) => c.toLowerCase() === col.name.toLowerCase())) return false;
  if (col.emptyCount !== 0 || col.distinctCount !== sampledRows) return false;
  if (col.kind === 'temporal' || col.kind === 'boolean' || col.kind === 'other') return false;
  // Integer types are keys; decimals and floats are measures more often than keys
  // (Snowflake reports integers as NUMBER, so NUMBER passes too)
  if (col.kind === 'numeric' && (!/int|serial|^number$/i.test(col.dataType.trim()) || !isKeyLikeName(col.name))) return false;
  if (primaryKey.length === 1 && primaryKey[0].toLowerCase() === col.name.toLowerCase()) return false;
  return true;
}

/** Evidence of a column for the run report and element evidence: no value, no min/max. Pure. */
export function columnEvidence(col: ColumnProfile, sampledRows: number | null): ColumnEvidence {
  return {
    status: col.status,
    ...(col.reasonCode ? { reasonCode: col.reasonCode } : {}),
    sampledRows,
    distinctCount: col.distinctCount,
    emptyShare: col.emptyShare,
    isUnique: col.isUnique,
    allEmpty: col.allEmpty,
    dateFormat: col.dateFormat,
    hasComment: !!col.comment,
  };
}

// ---------------------------------------------------------------------------
// Profiling one table
// ---------------------------------------------------------------------------

function emptyColumnProfile(col: ColumnInfo): ColumnProfile {
  return {
    name: col.name,
    dataType: col.dataType,
    kind: columnKind(col.dataType),
    isPrimaryKey: !!col.isPrimaryKey,
    ...(col.isPrimaryKey && col.isKeyEnforced === false ? { isKeyEnforced: false as const } : {}),
    isNullable: !!col.isNullable,
    comment: typeof col.comment === 'string' && col.comment.trim() !== '' ? col.comment : null,
    status: 'inconclusive',
    reasonCode: 'query_failed',
    distinctCount: null,
    emptyCount: null,
    emptyShare: null,
    isUnique: null,
    allEmpty: null,
    min: null,
    max: null,
    dateFormat: null,
    sampleValues: [],
  };
}

export interface ProfileTableInput {
  connectionId: string;
  databaseName: string;
  tableFQN: string;
  foreignKeys: ForeignKeyInfo[];
  rowCountEstimate: number | null;
  settings: ProfileSettings;
  /**
   * S4: for the relation of a dataset query, whether a column is derived from
   * a column whose name matches a deny pattern (`ssn AS a`): no value of it is
   * read, as for a column named like one.
   */
  isSensitiveColumn?: (name: string) => boolean;
}

/** Thrown when the columns of a table cannot be listed: the table cannot be described. */
export class TableProfileError extends Error {
  constructor(public readonly reasonCode: string, message: string) {
    super(message);
  }
}

/** A time limit ended the read; a query over several sources has a reason code of its own. */
const ranOutOfTime = (error: unknown): boolean => {
  if (error instanceof RandomSampleFailedError) return ranOutOfTime(error.cause);
  return isCrossSourceError(error) ? error.reasonCode === 'timeout' : isWarehouseTimeout(error);
};

/**
 * Profile one table. Throws `TableProfileError` only when its columns cannot
 * be listed; every other failure leaves the affected evidence inconclusive.
 */
export async function profileTable(discovery: ProfileDiscovery, input: ProfileTableInput): Promise<TableProfile> {
  const { connectionId, databaseName, tableFQN, settings } = input;
  const dotIdx = tableFQN.indexOf('.');
  const schema = tableFQN.substring(0, dotIdx);
  const name = tableFQN.substring(dotIdx + 1);
  let queries = 0;

  let columns: ColumnInfo[];
  try {
    queries++;
    columns = (await discovery.listColumns(connectionId, databaseName, schema, name)).data;
  } catch (err) {
    throw new TableProfileError('discovery_failed', `Columns could not be listed (${(err as Error)?.name ?? 'error'})`);
  }
  if (!columns || columns.length === 0) {
    throw new TableProfileError('discovery_failed', 'The table has no columns or could not be read');
  }

  let comment: string | null = null;
  try {
    queries++;
    comment = (await discovery.getTableComment(connectionId, databaseName, schema, name)).data ?? null;
  } catch {
    comment = null; // a missing comment is not a failure of the table
  }

  let declaredUniqueKeys: string[][] = [];
  try {
    queries++;
    const known = new Set(columns.map((c) => c.name));
    declaredUniqueKeys = ((await discovery.listUniqueConstraints(connectionId, databaseName, schema, name)).data ?? [])
      .filter((key) => Array.isArray(key) && key.length > 0 && key.every((c) => known.has(c)));
  } catch {
    declaredUniqueKeys = []; // unknown constraints: only sample evidence applies
  }

  const profiles = columns.map(emptyColumnProfile);
  const specs: ProfileColumnSpec[] = profiles.map((p) => ({ name: p.name, kind: p.kind }));
  let sampledRows: number | null = null;
  let sampleKind: SampleKind | undefined;
  /** Random rows, until they are given up for the table: every statement then reads the same first rows. */
  let random: RandomSampleRequest | undefined = settings.randomSample === false ? undefined : { rowCountEstimate: input.rowCountEstimate };

  /** A statement ran out of time: nothing more is read of the table. */
  let timedOut = false;

  // Statistics: a few columns per query; a failed group falls back to one query per column
  const applyStats = (index: number, s: { distinctCount: number | null; emptyCount: number | null; min: string | null; max: string | null }) => {
    const p = profiles[index];
    p.distinctCount = s.distinctCount;
    p.emptyCount = s.emptyCount;
    p.min = s.min;
    p.max = s.max;
    p.status = 'profiled';
    delete p.reasonCode;
  };
  /** Stops the reads of the table after a time limit: this column and the ones after it have no statistics. */
  const stopAfterTimeout = (from: number) => {
    timedOut = true;
    for (const p of profiles.slice(from)) p.reasonCode = 'timeout';
  };
  const readStats = async (group: ProfileColumnSpec[]) => {
    queries++;
    const args = [connectionId, databaseName, schema, name, group, settings.sampleRows] as const;
    const res = random ? await discovery.profileColumnStats(...args, random) : await discovery.profileColumnStats(...args);
    if (res.data.sampledRows !== null) sampledRows = res.data.sampledRows;
    sampleKind = res.data.sampleKind ?? 'first_rows';
    return res;
  };
  /** The first statement decides whether the table can be sampled at random. */
  const readFirstStats = async (group: ProfileColumnSpec[]) => {
    try {
      const res = await readStats(group);
      if (sampleKind === 'random' && !res.data.tooFewRows) return res;
      random = undefined;
      if (!res.data.tooFewRows) return res;
    } catch (error) {
      // Without a random sample the first rows were read: the same statement would fail again
      if (!(error instanceof RandomSampleFailedError)) throw error;
      random = undefined;
    }
    return readStats(group);
  };
  for (let start = 0; start < specs.length && !timedOut; start += PROFILE_COLUMNS_PER_STATEMENT) {
    const group = specs.slice(start, start + PROFILE_COLUMNS_PER_STATEMENT);
    try {
      const res = await (start === 0 ? readFirstStats(group) : readStats(group));
      res.data.columns.forEach((s, i) => applyStats(start + i, s));
    } catch (error) {
      if (ranOutOfTime(error)) {
        stopAfterTimeout(start);
        break;
      }
      if (group.length === 1) continue;
      for (let i = 0; i < group.length && !timedOut; i++) {
        try {
          const res = await readStats([group[i]]);
          applyStats(start + i, res.data.columns[0]);
        } catch (columnError) {
          if (ranOutOfTime(columnError)) stopAfterTimeout(start + i);
          // else it stays inconclusive (query_failed)
        }
      }
    }
  }

  // Flags
  for (const p of profiles) {
    if (p.status !== 'profiled') continue;
    if (sampledRows === 0) {
      p.status = 'inconclusive';
      p.reasonCode = 'no_rows';
      continue;
    }
    Object.assign(p, deriveFlags(sampledRows, p.distinctCount, p.emptyCount));
    if (p.kind !== 'numeric' && p.kind !== 'temporal') {
      p.min = null;
      p.max = null;
    }
  }

  // Sample values and date formats of text columns
  const deny = compileDenyPatterns(settings.denyPatterns);
  const readable: ColumnProfile[] = [];
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    const col = columns[i];
    if (!isSampleable(col)) {
      p.sampleValuesReason = 'not_text';
      continue;
    }
    if (deny.name(p.name) || input.isSensitiveColumn?.(p.name)) {
      // No value of a deny-pattern column is read at all
      p.sampleValuesReason = 'deny_pattern';
      continue;
    }
    if (p.status !== 'profiled' || p.allEmpty) {
      p.sampleValuesReason = p.status !== 'profiled' ? (p.reasonCode ?? 'query_failed') : undefined;
      continue;
    }
    readable.push(p);
  }

  const probeValues = Math.max(settings.maxSampleValues, DATE_FORMAT_PROBE_VALUES);
  // The describe prompt shows every value of a column with few of them (#1556)
  const limit = settings.maxSampleValues > 0 ? Math.max(probeValues, LOW_CARDINALITY_MAX) : probeValues;
  const applyValues = (p: ColumnProfile, values: string[]) => {
    const lowCardinality = p.distinctCount !== null && p.distinctCount <= LOW_CARDINALITY_MAX && p.isUnique === false;
    p.dateFormat = detectDateFormat(values.slice(0, probeValues));
    if (lowCardinality && settings.maxSampleValues > 0) {
      p.describeValues = values.slice(0, LOW_CARDINALITY_MAX).map((v) => v.substring(0, MAX_SAMPLE_VALUE_LENGTH));
      p.sampleValues = p.describeValues.slice(0, settings.maxSampleValues);
    } else {
      p.sampleValuesReason = 'high_cardinality';
    }
  };
  for (let start = 0; start < readable.length; start += PROFILE_COLUMNS_PER_STATEMENT) {
    const group = readable.slice(start, start + PROFILE_COLUMNS_PER_STATEMENT);
    if (!timedOut) {
      try {
        queries++;
        const names = group.map((p) => p.name);
        const { data } = await discovery.getTopValuesOfColumns(connectionId, databaseName, schema, name, names, settings.sampleRows, limit, ...(random ? [random] : []));
        group.forEach((p, i) => applyValues(p, data[i] ?? []));
        continue;
      } catch (error) {
        timedOut = ranOutOfTime(error);
      }
    }
    // The statement failed: one per column, so that only the column at fault loses its values
    for (const p of group) {
      if (timedOut) {
        p.sampleValuesReason = 'timeout';
        continue;
      }
      try {
        queries++;
        applyValues(p, (await discovery.getTopColumnValues(connectionId, databaseName, schema, name, p.name, settings.sampleRows, limit, ...(random ? [random] : []))).data);
      } catch (error) {
        timedOut = ranOutOfTime(error);
        p.sampleValuesReason = timedOut ? 'timeout' : 'values_query_failed';
      }
    }
  }

  const primaryKey = profiles.filter((p) => p.isPrimaryKey).map((p) => p.name);
  const fkColumns = input.foreignKeys.filter((fk) => fk.fromTable === name).flatMap((fk) => fk.fromColumns);
  const declaredSingle = new Set(declaredUniqueKeys.filter((k) => k.length === 1).map((k) => k[0].toLowerCase()));
  const unproven = profiles
    .filter((p) => !declaredSingle.has(p.name.toLowerCase()) && isUniqueKeyCandidate(p, sampledRows, primaryKey, fkColumns))
    .map((p) => p.name);

  // Unique in the sample is unique in the table only when the sample held every row (#775)
  const isWholeTable = sampleKind === 'first_rows' && sampledRows !== null && sampledRows < settings.sampleRows;
  let uniqueKeyCandidates = unproven;
  const uniqueKeysLeftOut: UniqueKeyLeftOut[] = [];
  if (unproven.length > 0 && !isWholeTable) {
    uniqueKeyCandidates = [];
    const leaveOut = (names: string[], reason: UniqueKeyLeftOutReason) => uniqueKeysLeftOut.push(...names.map((column) => ({ column, reason })));
    const checked = unproven.slice(0, PROFILE_COLUMNS_PER_STATEMENT);
    if (timedOut) {
      leaveOut(unproven, 'timeout');
    } else {
      try {
        queries++;
        const { data } = await discovery.countUniqueColumns(connectionId, databaseName, schema, name, checked);
        checked.forEach((column, i) => {
          const { rowCount } = data;
          const { distinctCount = null, nonNullCount = null } = data.columns[i] ?? {};
          if (rowCount === null || distinctCount === null || nonNullCount === null) {
            leaveOut([column], 'check_failed');
          } else if (distinctCount < nonNullCount) {
            leaveOut([column], 'not_unique');
            // Prompts and checks read this flag as "unique": the sample no longer speaks for the column
            profiles.find((p) => p.name === column)!.isUnique = false;
          } else if (nonNullCount < rowCount) {
            leaveOut([column], 'has_nulls');
          } else {
            uniqueKeyCandidates.push(column);
          }
        });
      } catch (error) {
        // One statement at most: no retry per column
        leaveOut(checked, ranOutOfTime(error) ? 'timeout' : 'check_failed');
      }
      leaveOut(unproven.slice(checked.length), 'too_many_candidates');
    }
  }
  const provenUniqueColumns = isWholeTable
    ? profiles.filter((p) => !declaredSingle.has(p.name.toLowerCase()) && isUniqueKeyCandidate(p, sampledRows, primaryKey, fkColumns, 2)).map((p) => p.name)
    : uniqueKeyCandidates;
  const inconclusive = profiles.filter((p) => p.status === 'inconclusive').length;

  return {
    table: tableFQN,
    schema,
    name,
    status: inconclusive > 0 ? 'partial' : 'profiled',
    comment,
    rowCountEstimate: input.rowCountEstimate,
    sampledRows,
    sampleRowsLimit: settings.sampleRows,
    ...(sampleKind ? { sampleKind } : {}),
    ...(isWholeTable ? { readWhole: true } : {}),
    columns: profiles,
    foreignKeys: input.foreignKeys,
    declaredUniqueKeys,
    uniqueKeyCandidates,
    ...(provenUniqueColumns.length > 0 ? { provenUniqueColumns } : {}),
    uniqueKeyBasis: isWholeTable ? 'sample' : 'full',
    ...(uniqueKeysLeftOut.length > 0 ? { uniqueKeysLeftOut } : {}),
    warehouseQueries: queries,
  };
}

/** Per-table summary for the run report: counts and column names, never a value. Pure. */
export interface TableProfileSummary {
  table: string;
  /** Its source, in a run with several (#644). */
  sourceKey?: string;
  status: TableProfile['status'] | 'failed';
  reasonCode?: string;
  rowCountEstimate: number | null;
  sampledRows: number | null;
  /** Which rows were read (#1345); absent in older reports, which read the first ones. */
  sampleKind?: SampleKind;
  columns: number;
  inconclusiveColumns: number;
  hasComment: boolean;
  commentedColumns: number;
  uniqueColumns: string[];
  allEmptyColumns: string[];
  dateFormatColumns: string[];
  /** Unique keys filled into the dataset and what each rests on */
  uniqueKeys: ProfiledUniqueKey[];
  /** Columns that were unique in the sample and are no key, with a reason code (#775). Absent when there are none. */
  uniqueKeysLeftOut?: UniqueKeyLeftOut[];
}

export interface ProfiledUniqueKey {
  columns: string[];
  basis: UniqueKeyBasis;
}

/** The unique keys of a profile with their basis, declared ones first. Pure. */
export function uniqueKeysOfProfile(p: Pick<TableProfile, 'declaredUniqueKeys' | 'uniqueKeyCandidates' | 'uniqueKeyBasis'>): ProfiledUniqueKey[] {
  return [
    ...(p.declaredUniqueKeys ?? []).map((columns) => ({ columns, basis: 'declared' as const })),
    ...(p.uniqueKeyCandidates ?? []).map((c) => ({ columns: [c], basis: p.uniqueKeyBasis ?? ('sample' as const) })),
  ];
}

export function summarizeTableProfile(p: TableProfile): TableProfileSummary {
  return {
    table: p.table,
    ...(p.sourceKey ? { sourceKey: p.sourceKey } : {}),
    status: p.status,
    ...(p.reasonCode ? { reasonCode: p.reasonCode } : {}),
    rowCountEstimate: p.rowCountEstimate,
    sampledRows: p.sampledRows,
    ...(p.sampleKind ? { sampleKind: p.sampleKind } : {}),
    columns: p.columns.length,
    inconclusiveColumns: p.columns.filter((c) => c.status === 'inconclusive').length,
    hasComment: !!p.comment,
    commentedColumns: p.columns.filter((c) => !!c.comment).length,
    uniqueColumns: p.columns.filter((c) => c.isUnique).map((c) => c.name),
    allEmptyColumns: p.columns.filter((c) => c.allEmpty).map((c) => c.name),
    dateFormatColumns: p.columns.filter((c) => !!c.dateFormat).map((c) => c.name),
    uniqueKeys: uniqueKeysOfProfile(p),
    ...(p.uniqueKeysLeftOut?.length ? { uniqueKeysLeftOut: p.uniqueKeysLeftOut } : {}),
  };
}

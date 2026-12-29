/**
 * The relationship proof (SMQ.7, #315; docs/research/semantic-model-quality.md
 * §5.7). Deterministic: SQL built in code, run read-only through the
 * discovery service, on every column of a composite key.
 *
 * Steps, in order:
 *  1. Target uniqueness: declared (primary key or unique constraint in the
 *     profile) or a count query (non-null rows = distinct tuples). Not unique
 *     → `inconclusive`, `target_not_unique`.
 *  2. Join probe: the join returns at least one row. When the column types
 *     differ and the typed join fails or is empty, it is retried with both
 *     sides cast to text; the cast is then used by every later step.
 *  3. Containment and orphans: the share of distinct `from` tuples found in
 *     `to`, and the `from` rows with no match (reported, never a failure on
 *     its own).
 *  4. Better than chance: the same containment against up to two decoy
 *     columns of the target dataset with the target column's type family.
 *     The candidate must beat the best decoy by `DECOY_MARGIN` (0.2, i.e. 20
 *     percentage points of containment), else `failed`,
 *     `no_better_than_chance`. A decoy that would fail the join but repeats the
 *     key in the same row (`isKeyCopy`, #758) says nothing about chance: it is
 *     left out, counted in `decoys.copiesLeftOut`, and the next column takes
 *     its place. With no decoy column left (or a composite key) the
 *     check cannot run: that is recorded, and for a relationship without
 *     declared or name evidence the outcome is `inconclusive`,
 *     `no_decoy_columns`.
 *  5. Dense integer guard: when both sides are integer columns whose distinct
 *     values fill at least `DENSE_MIN_DENSITY` of a span of at most
 *     `DENSE_MAX_SPAN`, containment proves nothing: `inconclusive`,
 *     `dense_integer_keys`, unless a declared key or the column names support
 *     the join.
 *
 * Outcome: `failed` when the join is empty (`join_empty`), containment is
 * below `MIN_CONTAINMENT` (`low_containment`) or the decoys match as well
 * (`no_better_than_chance`); then `inconclusive` for the reasons above, or
 * when a statement cannot run (`timeout`, `permission_denied`,
 * `unsupported_engine`, `query_failed`) or `from` has no rows (`no_rows`);
 * `passed` otherwise. Never `passed` on a step that did not run.
 *
 * Evidence holds counts, ratios and outcomes: never a warehouse value (the
 * integer check returns a span, kept only as a density ratio).
 *
 * A query dataset at either end (#673) is proved the same way, over its query
 * in place of a table: same statements, measures and reason codes. Its query
 * must still pass the rules of a dataset query; otherwise nothing is sent and
 * the outcome is `inconclusive`, `QUERY_NOT_READ_ONLY`.
 */
import { isWarehouseTimeout } from '../../../connections/drivers/warehouse-error';
import { withSourceColumns } from '../../elements/source-columns';
import type { OSIDataset } from '../osi/types';
import { QUERY_DATASET_NOT_SUPPORTED_YET, byDataset, isQueryDataset, parseDatasetSource } from '../../sources/dataset-source';
import { QUERY_NOT_READ_ONLY, datasetQueryDialect, datasetReadiness, isDatasetQueryNotSupported, isDatasetQueryRefused, type DatasetRelation } from '../../sources/dataset-relation';
import { isCrossSourceError, prepareCrossSourceRelation } from '../../sources/cross-source-relation';
import { INPUT_TOO_LARGE, INPUT_TYPE_NOT_SUPPORTED } from '../../sources/dataset-relation-session';

export { INPUT_TOO_LARGE, INPUT_TYPE_NOT_SUPPORTED };
import { engineOfDataset, type RunSource } from '../../sources/run-sources';
import { PROOF_STATEMENT_TIMEOUT_MS } from '../../../discovery/relationship-proof-sql';
import type { TableProfile } from '../profile/table-profile';
import type {
  ContainmentCounts,
  IntegerRangeCounts,
  KeyCopyCounts,
  ProbeResult,
  ProofRelationRef,
  RelationshipProofRequest,
  RelationshipProofResult,
  UniquenessCounts,
} from '../../../discovery/relationship-proof-sql';
import { fieldDataType, ProposedRelationship, RelationshipCardinality, RelationshipOrigin } from './relationship-proposals';

/** Fewest distinct `from` tuples that must be found in `to`. */
export const MIN_CONTAINMENT = 0.5;
/** How much the candidate's containment must beat the best decoy's (absolute). */
export const DECOY_MARGIN = 0.2;
/** Decoy columns a relationship is compared with. */
export const MAX_DECOYS = 2;
/** Columns of the target tried as decoys, those left out as copies of the key included (#758). */
export const MAX_DECOY_TRIES = 6;
/** Fewest rows in which a column must equal the key to be a copy of it. */
export const COPY_MIN_EQUAL_ROWS = 2;
/** Largest share of the rows in which a copy of the key may differ from it. */
export const COPY_MAX_DIFFERENT_SHARE = 0.05;
/** Rows in which a copy of the key may differ from it however small the table is. */
export const COPY_MIN_DIFFERENT_ROWS = 1;
/** Share of a span filled by distinct values above which an integer column is dense. */
export const DENSE_MIN_DENSITY = 0.9;
/** Largest span (max - min + 1) of a "small" integer range. */
export const DENSE_MAX_SPAN = 100_000;
/** Time for what surrounds a statement: connecting (at most 15 s, Snowflake), session set-up and reading the answer. */
export const PROOF_CONNECT_ALLOWANCE_MS = 20_000;
/**
 * Default time the proof waits for one statement, connecting included. Longer
 * than the engine's own limit (#759): the engine then stops the statement and
 * reports it, and this limit only ends a call that never answers. A shorter one
 * would leave the statement running in the warehouse next to the following ones.
 */
export const DEFAULT_PROOF_TIMEOUT_MS = PROOF_STATEMENT_TIMEOUT_MS + PROOF_CONNECT_ALLOWANCE_MS;

export type ProofCheckStatus = 'passed' | 'failed' | 'inconclusive';

export type ProofReasonCode =
  | 'target_not_unique'
  | 'join_empty'
  | 'low_containment'
  | 'no_better_than_chance'
  | 'dense_integer_keys'
  | 'no_decoy_columns'
  | 'no_rows'
  | 'column_missing'
  | 'timeout'
  | 'permission_denied'
  | 'unsupported_engine'
  | 'query_failed'
  /** #673: the query of a query dataset no longer passes the read-only rules; nothing was sent. */
  | typeof QUERY_NOT_READ_ONLY
  /** A query dataset this proof cannot read: a caller that gives no sources, or that cannot read a query over several (#676). */
  | typeof QUERY_DATASET_NOT_SUPPORTED_YET
  /**
   * #676: a table of a query dataset over several sources has more rows than
   * the cap; nothing ran over a part of them and the proof is `inconclusive`.
   */
  | typeof INPUT_TOO_LARGE
  /** #676: a column of such a table cannot be loaded exactly; nothing ran and the proof is `inconclusive`. */
  | typeof INPUT_TYPE_NOT_SUPPORTED;



export interface RelationshipProofEvidence {
  origin: RelationshipOrigin;
  candidateSource?: string;
  nameEvidence: boolean;
  columns: number;
  uniqueness: { status: 'declared' | 'unique' | 'not_unique' | 'not_run'; keyRows?: number; keyDistinct?: number };
  probe: { status: 'hit' | 'empty' | 'not_run'; castToText: boolean };
  containment: { ratio: number; fromRows: number; fromDistinct: number; matchedDistinct: number } | null;
  orphanRows: number | null;
  fromUnique: boolean | null;
  decoys: {
    status: 'passed' | 'failed' | 'skipped' | 'not_run';
    reason?: 'no_decoy_columns' | 'composite_key';
    count: number;
    bestContainment?: number;
    margin?: number;
    requiredMargin: number;
    /** #758: columns left out because they repeat the key row by row. */
    copiesLeftOut?: number;
  };
  denseIntegers: { status: 'not_applicable' | 'dense' | 'not_dense' | 'not_run'; fromDensity?: number; toDensity?: number };
  castUsed: boolean;
  warehouseQueries: number;
  ms: number;
}

export interface RelationshipProof<Evidence = RelationshipProofEvidence, Reason extends string = ProofReasonCode> {
  checkStatus: ProofCheckStatus;
  reasonCode?: Reason;
  cardinality?: RelationshipCardinality;
  /** Passed, every distinct `from` tuple found and no orphan rows. */
  fullyMatching: boolean;
  evidence: Evidence;
}

/** The discovery call the proof uses (`DiscoveryService.runRelationshipProof`). */
export interface ProofRunner {
  runRelationshipProof(connectionId: string, database: string, request: RelationshipProofRequest): Promise<{ data: RelationshipProofResult }>;
}

export interface ProveContext {
  connectionId: string;
  database: string;
  datasets: OSIDataset[];
  profiles: TableProfile[];
  timeoutMs?: number;
  /**
   * The sources of the model (#673). With them a query dataset at either end is
   * read through its query; without them the proof cannot tell the engine of
   * the query or check its tables, and stays `inconclusive`.
   */
  sources?: readonly RunSource[];
}

/**
 * Why a query dataset cannot be read by a proof, or null when it can (or is a
 * table dataset). Decided before any statement, so a query that no longer
 * passes the rules reaches no warehouse.
 */
export function queryDatasetObstacle(
  dataset: unknown,
  sources: readonly RunSource[] | undefined,
  /**
   * #676: `acrossSources` is set by a caller whose statements read one dataset
   * each and go through the discovery service, which runs those over a query
   * of several sources in DuckDB (the proof across sources). Any other caller
   * cannot read such a dataset yet.
   */
  options: { acrossSources?: boolean } = {},
): typeof QUERY_NOT_READ_ONLY | typeof QUERY_DATASET_NOT_SUPPORTED_YET | 'unsupported_engine' | null {
  if (!isQueryDataset(dataset, sources ?? [])) return null;
  if (!sources) return QUERY_DATASET_NOT_SUPPORTED_YET;
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind === 'query' && parsed.engine !== 'connection') {
    // The rules first, whoever asks: a query that no longer passes them is said so
    const cross = prepareCrossSourceRelation(dataset, sources);
    if (!cross.ok) {
      if (cross.reasonCode === 'query_not_read_only' || cross.reasonCode === 'query_table_not_in_model') return QUERY_NOT_READ_ONLY;
      return cross.reasonCode === 'engine_not_supported' ? 'unsupported_engine' : QUERY_DATASET_NOT_SUPPORTED_YET;
    }
    return options.acrossSources ? null : QUERY_DATASET_NOT_SUPPORTED_YET;
  }
  const dialect = datasetQueryDialect(engineOfDataset(dataset, sources));
  if (!dialect) return 'unsupported_engine';
  const ready = datasetReadiness(dataset, dialect, sources);
  if (ready.kind === 'refused') return QUERY_NOT_READ_ONLY;
  return ready.kind === 'several_sources' ? QUERY_DATASET_NOT_SUPPORTED_YET : null;
}

/** What a statement reads for a dataset: its query when it is a query dataset, else nothing more than its table names. */
export function relationOf(dataset: unknown, sources: readonly RunSource[] | undefined): { relation?: DatasetRelation } {
  return sources && isQueryDataset(dataset, sources) ? { relation: { dataset, sources } } : {};
}

export type TypeFamily = 'integer' | 'decimal' | 'text' | 'temporal' | 'boolean' | 'other';

const INTEGER = /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|hugeint|ubigint|uinteger|usmallint|utinyint|serial|bigserial|smallserial)\b/i;
const DECIMAL = /^(numeric|decimal|number|float|float4|float8|double|double precision|real|money|smallmoney|fixed)\b/i;
const TEMPORAL = /^(date|time|timetz|timestamp|timestamptz|datetime|datetime2|smalldatetime|datetimeoffset|timestamp_ntz|timestamp_ltz|timestamp_tz)\b/i;
const BOOLEAN = /^(bool|boolean|bit)\b/i;
const TEXT = /^(character varying|varchar|nvarchar|text|ntext|citext|character|char|nchar|bpchar|string|uuid|user-defined|enum|tinytext|mediumtext|longtext|varchar2|nvarchar2|name)\b/i;

export function typeFamily(dataType: string | null | undefined): TypeFamily {
  const t = String(dataType ?? '').trim();
  if (INTEGER.test(t)) return 'integer';
  // NUMBER(38,0) (Snowflake) is an integer
  if (/^(number|numeric|decimal)\s*\(\s*\d+\s*(,\s*0\s*)?\)$/i.test(t)) return 'integer';
  if (DECIMAL.test(t)) return 'decimal';
  if (TEMPORAL.test(t)) return 'temporal';
  if (BOOLEAN.test(t)) return 'boolean';
  if (TEXT.test(t)) return 'text';
  return 'other';
}

/** Reason code for a statement that could not run. Reads the error's class and message, never logs it. */
export function proofErrorReason(error: unknown): ProofReasonCode {
  // The runner checks the rules of a query dataset again on every statement
  if (isDatasetQueryRefused(error)) return QUERY_NOT_READ_ONLY;
  if (isDatasetQueryNotSupported(error)) return QUERY_DATASET_NOT_SUPPORTED_YET;
  // #676: a read of a query over several sources fails with a code of its own, never a database message
  if (isCrossSourceError(error)) {
    switch (error.reasonCode) {
      case 'input_too_large':
        return INPUT_TOO_LARGE;
      case 'input_type_not_supported':
        return INPUT_TYPE_NOT_SUPPORTED;
      case 'timeout':
      case 'permission_denied':
        return error.reasonCode;
      case 'query_not_read_only':
        return QUERY_NOT_READ_ONLY;
      case 'not_supported':
        return 'unsupported_engine';
      default:
        return 'query_failed';
    }
  }
  const name = (error as { name?: string })?.name ?? '';
  const code = String((error as { code?: string })?.code ?? '');
  const message = String((error as { message?: string })?.message ?? '');
  // 25006: PostgreSQL refused a write in the read-only transaction, which only the query of a dataset can ask for
  if (code === '25006') return QUERY_NOT_READ_ONLY;
  if (name === 'ProofTimeoutError' || isWarehouseTimeout(error)) return 'timeout';
  if (code === '42501' || /permission denied|insufficient privilege|not authori[sz]ed|access denied/i.test(message)) return 'permission_denied';
  if (name === 'ProofNotSupportedError' || /not supported for/i.test(message)) return 'unsupported_engine';
  return 'query_failed';
}

export class ProofTimeoutError extends Error {
  constructor(ms: number) {
    super(`Relationship proof statement timed out after ${ms} ms`);
    this.name = 'ProofTimeoutError';
  }
}

class StepFailed extends Error {
  constructor(readonly reason: ProofReasonCode) {
    super(reason);
  }
}

/** Runs one statement of a proof and waits at most `timeoutMs` for it, connecting included. */
export async function withProofTimeout<T>(timeoutMs: number, run: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProofTimeoutError(timeoutMs)), timeoutMs);
    });
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ─── Measures and thresholds, shared with the proof across sources ───────────

/** Why a join of this containment fails, or null. `ratio`: the share of distinct `from` keys found in `to`. */
export function containmentFailure(anyMatch: boolean, ratio: number): 'join_empty' | 'low_containment' | null {
  if (!anyMatch) return 'join_empty';
  return ratio < MIN_CONTAINMENT ? 'low_containment' : null;
}

/** The candidate against its best decoy: `containments` holds one share per decoy column. */
export function decoyResult(ratio: number, containments: readonly number[]): RelationshipProofEvidence['decoys'] {
  const best = Math.max(0, ...containments);
  const margin = round4(ratio - best);
  return {
    status: margin >= DECOY_MARGIN ? 'passed' : 'failed',
    count: containments.length,
    bestContainment: round4(best),
    margin,
    requiredMargin: DECOY_MARGIN,
  };
}

/** Whether a column that equals the key in `same` of `rows` rows is a copy of it (#758). */
export function isKeyCopy({ rows, same }: KeyCopyCounts): boolean {
  return same >= COPY_MIN_EQUAL_ROWS && rows - same <= Math.max(COPY_MIN_DIFFERENT_ROWS, COPY_MAX_DIFFERENT_SHARE * rows);
}

/** What the comparison with decoys reads of a column of the target. Each read is a statement, and may throw. */
export interface DecoyReads {
  /** Share of the distinct `from` keys found in the column. */
  share(column: string): Promise<number>;
  /** How often the column equals the key in the same row. Asked only when the column would fail the join. */
  keyCopy(column: string): Promise<KeyCopyCounts>;
  /** Whether the numbers of the column explain its match (across sources). Asked only when the column would fail the join. */
  isDense?(column: string, share: number): Promise<boolean>;
}

/**
 * Better than chance: the join against up to `MAX_DECOYS` of `columns`. A
 * column that would fail it is first checked for being a copy of the key; a
 * copy is replaced by the next column, for at most `MAX_DECOY_TRIES` columns.
 * The first column that does fail the join decides, so no further one is read.
 */
export async function compareWithDecoys(
  ratio: number,
  columns: readonly string[],
  reads: DecoyReads,
): Promise<RelationshipProofEvidence['decoys'] & { denseLeftOut?: number }> {
  const shares: number[] = [];
  let copies = 0;
  let dense = 0;
  for (const column of columns.slice(0, MAX_DECOY_TRIES)) {
    if (shares.length + dense >= MAX_DECOYS) break;
    const share = await reads.share(column);
    const wouldFail = decoyResult(ratio, [share]).status === 'failed';
    if (wouldFail && (await reads.isDense?.(column, share))) {
      dense += 1;
      continue;
    }
    if (wouldFail && isKeyCopy(await reads.keyCopy(column))) {
      copies += 1;
      continue;
    }
    shares.push(share);
    if (wouldFail) break;
  }
  return {
    ...(shares.length > 0 ? decoyResult(ratio, shares) : { status: 'skipped' as const, reason: 'no_decoy_columns' as const, count: 0, requiredMargin: DECOY_MARGIN }),
    ...(dense > 0 ? { denseLeftOut: dense } : {}),
    ...(copies > 0 ? { copiesLeftOut: copies } : {}),
  };
}

/** Share of the integers between the lowest and the highest value that the column holds. */
export const integerDensity = (x: IntegerRangeCounts): number => (x.span > 0 ? round4(x.distinct / x.span) : 0);

/** Whether both sides are small ranges filled with integers, where containment proves nothing. */
function denseIntegerResult(from: IntegerRangeCounts, to: IntegerRangeCounts): RelationshipProofEvidence['denseIntegers'] {
  const isDense = (x: IntegerRangeCounts) => x.span > 0 && x.span <= DENSE_MAX_SPAN && integerDensity(x) >= DENSE_MIN_DENSITY;
  return { status: isDense(from) && isDense(to) ? 'dense' : 'not_dense', fromDensity: integerDensity(from), toDensity: integerDensity(to) };
}

/** Why a join that matches is still not proven, or null. `supported`: a declared key, the names or a person's link speak for it. */
export function unprovenReason(
  { decoys, denseIntegers }: Pick<RelationshipProofEvidence, 'decoys' | 'denseIntegers'>,
  targetUnique: boolean,
  supported: boolean,
): 'target_not_unique' | 'dense_integer_keys' | 'no_decoy_columns' | null {
  if (!targetUnique) return 'target_not_unique';
  if (denseIntegers.status === 'dense' && !supported) return 'dense_integer_keys';
  return decoys.status === 'skipped' && !supported ? 'no_decoy_columns' : null;
}

const norm = (s: string) => s.trim().toLowerCase();
export const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function profileOf(ctx: ProveContext, name: string): TableProfile | undefined {
  return byDataset(ctx.datasets, ctx.profiles)(datasetOf(ctx, name));
}

function datasetOf(ctx: ProveContext, name: string): OSIDataset | undefined {
  return ctx.datasets.find((d) => d.name === name);
}

function sourceDatasetOf(ctx: ProveContext, name: string): OSIDataset | undefined {
  const dataset = datasetOf(ctx, name);
  return dataset && withSourceColumns(dataset);
}

/** The `to` columns are a declared primary key or unique constraint in the profile. */
export function declaredUnique(profile: TableProfile | undefined, columns: string[], dataset?: OSIDataset): boolean {
  const want = new Set(columns.map(norm));
  const same = (list: string[]) => list.length === want.size && list.every((c) => want.has(norm(c)));
  if (profile) {
    const pk = profile.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
    if (pk.length > 0 && same(pk)) return true;
    if (profile.declaredUniqueKeys.some(same)) return true;
    return false;
  }
  const pk = (dataset as { primary_key?: string[] } | undefined)?.primary_key;
  return Array.isArray(pk) && pk.length > 0 && same(pk);
}

/** Engines that record a primary key and never enforce it: with no profile to say so, the key of the document is no proof there. */
const KEYS_NOT_ENFORCED: ReadonlySet<string> = new Set(['databricks']);

/**
 * Whether the declaration alone proves the `to` columns unique. A key the
 * engine records without enforcing it is a candidate only: its rows are counted.
 */
export function provenByDeclaration(
  profile: TableProfile | undefined,
  columns: string[],
  dataset: OSIDataset | undefined,
  /** The engine of the dataset, for a key only the document declares; not known: the declaration counts. */
  engine: string | null,
): boolean {
  if (!declaredUnique(profile, columns, dataset)) return false;
  if (!profile) return !KEYS_NOT_ENFORCED.has(engine ?? '');
  const want = new Set(columns.map(norm));
  if (profile.declaredUniqueKeys.some((key) => key.length === want.size && key.every((c) => want.has(norm(c))))) return true;
  return !profile.columns.some((c) => want.has(norm(c.name)) && c.isKeyEnforced === false);
}

/** The data type of a column: the profile's, else the one the document records. */
export function columnTypeOf(profile: TableProfile | undefined, dataset: OSIDataset | undefined, column: string): string | null {
  const p = profile?.columns.find((c) => norm(c.name) === norm(column));
  return p?.dataType ?? fieldDataType(dataset, column);
}

/** Up to `MAX_DECOY_TRIES` other columns of the target with the same type family; most distinct values first. */
export function pickDecoys(
  dataset: OSIDataset | undefined,
  profile: TableProfile | undefined,
  toColumn: string,
  family: TypeFamily,
): string[] {
  if (family === 'boolean' || family === 'other') return [];
  const names = profile ? profile.columns.map((c) => c.name) : (dataset?.fields ?? []).map((f) => f.name);
  const options = names
    .filter((n) => norm(n) !== norm(toColumn))
    .map((n) => {
      const pc = profile?.columns.find((c) => c.name === n);
      return { name: n, type: pc?.dataType ?? fieldDataType(dataset, n), distinct: pc?.distinctCount ?? 0, allEmpty: pc?.allEmpty === true };
    })
    .filter((o) => !o.allEmpty && typeFamily(o.type) === family);
  options.sort((a, b) => b.distinct - a.distinct || a.name.localeCompare(b.name));
  return options.slice(0, MAX_DECOY_TRIES).map((o) => o.name);
}

/** Text types (`uuid`, an enum, `varchar`) have no common `=` on every engine, so they are compared as text. */
export function keyCopyRequest(at: ProofRelationRef, column: string, other: string, family: TypeFamily): RelationshipProofRequest {
  return { kind: 'key_copy', ...at, column, other, castToText: family === 'text' };
}

/** Prove one relationship. Never throws: a statement that cannot run makes it `inconclusive`. */
export async function proveRelationship(r: ProposedRelationship, ctx: ProveContext, runner: ProofRunner): Promise<RelationshipProof> {
  const started = Date.now();
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_PROOF_TIMEOUT_MS;
  const evidence: RelationshipProofEvidence = {
    origin: r.origin,
    ...(r.candidateSource ? { candidateSource: r.candidateSource } : {}),
    nameEvidence: r.nameEvidence,
    columns: r.fromColumns.length,
    uniqueness: { status: 'not_run' },
    probe: { status: 'not_run', castToText: false },
    containment: null,
    orphanRows: null,
    fromUnique: null,
    decoys: { status: 'not_run', count: 0, requiredMargin: DECOY_MARGIN },
    denseIntegers: { status: 'not_run' },
    castUsed: false,
    warehouseQueries: 0,
    ms: 0,
  };
  const finish = (checkStatus: ProofCheckStatus, reasonCode?: ProofReasonCode, cardinality?: RelationshipCardinality): RelationshipProof => {
    evidence.ms = Date.now() - started;
    const c = evidence.containment;
    const fullyMatching = checkStatus === 'passed' && !!c && c.matchedDistinct === c.fromDistinct && evidence.orphanRows === 0;
    return { checkStatus, ...(reasonCode ? { reasonCode } : {}), ...(cardinality ? { cardinality } : {}), fullyMatching, evidence };
  };

  const run = async <T extends RelationshipProofResult>(request: RelationshipProofRequest): Promise<T> => {
    evidence.warehouseQueries += 1;
    const out = await withProofTimeout(timeoutMs, () => runner.runRelationshipProof(ctx.connectionId, ctx.database, request));
    return out.data as T;
  };

  // #673: a query dataset is read through its query, in place of a table. The rules of that
  // query are checked here, before any statement: one that no longer passes sends nothing
  for (const name of [r.from, r.to]) {
    const obstacle = queryDatasetObstacle(datasetOf(ctx, name), ctx.sources);
    if (obstacle) return finish('inconclusive', obstacle);
  }

  // The proof compares and queries source columns, not field names (#584)
  const fromDs = sourceDatasetOf(ctx, r.from);
  const toDs = sourceDatasetOf(ctx, r.to);
  const fromProfile = profileOf(ctx, r.from);
  const toProfile = profileOf(ctx, r.to);
  const hasField = (ds: OSIDataset | undefined, c: string) => (ds?.fields ?? []).some((f) => norm(f.name) === norm(c));
  if (
    !fromDs ||
    !toDs ||
    r.fromColumns.length === 0 ||
    r.fromColumns.length !== r.toColumns.length ||
    !r.fromColumns.every((c) => hasField(fromDs, c)) ||
    !r.toColumns.every((c) => hasField(toDs, c))
  ) {
    return finish('failed', 'column_missing');
  }
  const fromAt = { schema: r.fromSchema, table: r.fromTable, ...relationOf(datasetOf(ctx, r.from), ctx.sources) };
  const toAt = { schema: r.toSchema, table: r.toTable, ...relationOf(datasetOf(ctx, r.to), ctx.sources) };
  const from = { ...fromAt, columns: r.fromColumns };
  const to = { ...toAt, columns: r.toColumns };
  const supported = r.origin === 'declared' || r.nameEvidence;

  try {
    // 1. Target uniqueness
    let targetUnique: boolean;
    if (provenByDeclaration(toProfile, r.toColumns, toDs, toDs && ctx.sources ? engineOfDataset(toDs, ctx.sources) : null)) {
      evidence.uniqueness = { status: 'declared' };
      targetUnique = true;
    } else {
      const u = await run<UniquenessCounts>({ kind: 'uniqueness', ...toAt, columns: r.toColumns });
      targetUnique = u.rows > 0 && u.rows === u.distinct;
      evidence.uniqueness = { status: targetUnique ? 'unique' : 'not_unique', keyRows: u.rows, keyDistinct: u.distinct };
    }

    // 2. Join probe, with a text cast when the types differ
    const typesDiffer = r.fromColumns.some(
      (c, i) => norm(columnTypeOf(fromProfile, fromDs, c) ?? '') !== norm(columnTypeOf(toProfile, toDs, r.toColumns[i]) ?? ''),
    );
    let castToText = false;
    let hit = false;
    try {
      hit = (await run<ProbeResult>({ kind: 'probe', from, to, castToText: false })).hit;
    } catch (error) {
      const reason = proofErrorReason(error);
      if (!typesDiffer || reason !== 'query_failed') throw new StepFailed(reason);
    }
    if (!hit && typesDiffer) {
      castToText = true;
      hit = (await run<ProbeResult>({ kind: 'probe', from, to, castToText: true })).hit;
    }
    evidence.castUsed = castToText;
    evidence.probe = { status: hit ? 'hit' : 'empty', castToText };

    // 3. Containment and orphans
    const c = await run<ContainmentCounts>({ kind: 'containment', from, to, castToText });
    const ratio = c.fromDistinct > 0 ? round4(c.matchedDistinct / c.fromDistinct) : 0;
    evidence.containment = { ratio, fromRows: c.fromRows, fromDistinct: c.fromDistinct, matchedDistinct: c.matchedDistinct };
    evidence.orphanRows = c.orphanRows;
    evidence.fromUnique = c.fromRows > 0 ? c.fromRows === c.fromDistinct : null;
    if (c.fromRows === 0) return finish('inconclusive', 'no_rows');
    const failure = containmentFailure(hit, ratio);
    if (failure) return finish('failed', failure);

    // 4. Better than chance: decoy columns of the target
    if (r.toColumns.length > 1) {
      evidence.decoys = { status: 'skipped', reason: 'composite_key', count: 0, requiredMargin: DECOY_MARGIN };
    } else {
      const family = typeFamily(columnTypeOf(toProfile, toDs, r.toColumns[0]));
      evidence.decoys = await compareWithDecoys(ratio, pickDecoys(toDs, toProfile, r.toColumns[0], family), {
        share: async (decoy) => {
          const d = await run<ContainmentCounts>({ kind: 'containment', from, to: { ...to, columns: [decoy] }, castToText });
          return d.fromDistinct > 0 ? d.matchedDistinct / d.fromDistinct : 0;
        },
        keyCopy: (decoy) => run<KeyCopyCounts>(keyCopyRequest(toAt, r.toColumns[0], decoy, family)),
      });
      if (evidence.decoys.status === 'failed') return finish('failed', 'no_better_than_chance');
    }

    // 5. Dense integer guard
    const intKey =
      r.fromColumns.length === 1 &&
      typeFamily(columnTypeOf(fromProfile, fromDs, r.fromColumns[0])) === 'integer' &&
      typeFamily(columnTypeOf(toProfile, toDs, r.toColumns[0])) === 'integer';
    if (!intKey) {
      evidence.denseIntegers = { status: 'not_applicable' };
    } else {
      const fr = await run<IntegerRangeCounts>({ kind: 'integer_range', ...fromAt, column: r.fromColumns[0] });
      const tr = await run<IntegerRangeCounts>({ kind: 'integer_range', ...toAt, column: r.toColumns[0] });
      evidence.denseIntegers = denseIntegerResult(fr, tr);
    }

    const cardinality: RelationshipCardinality = evidence.fromUnique ? 'one_to_one' : 'many_to_one';
    const unproven = unprovenReason(evidence, targetUnique, supported);
    if (unproven) return finish('inconclusive', unproven, cardinality);
    return finish('passed', undefined, cardinality);
  } catch (error) {
    return finish('inconclusive', error instanceof StepFailed ? error.reason : proofErrorReason(error));
  }
}

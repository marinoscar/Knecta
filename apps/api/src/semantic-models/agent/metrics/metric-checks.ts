/**
 * `check_metrics` (SMQ.8, #316; docs/research/semantic-model-quality.md §5.6).
 *
 * Every proposed metric goes through the same deterministic checks, in this
 * order; the first that fails gives the reason code:
 *
 * | Check                | Reason code on failure              |
 * |----------------------|-------------------------------------|
 * | `parses`             | `parse_error`                       |
 * | `columns_exist`      | `column_missing`                    |
 * | `join_path`          | `no_join_path`                      |
 * | `not_key`            | `aggregates_key`                    |
 * | `not_code`           | `aggregates_code`                   |
 * | `not_plain_aggregate`| `plain_aggregate`                   |
 * | `not_duplicate`      | `duplicate`                         |
 * | `dry_run`            | `dry_run_failed`, `returns_null`    |
 * | `fan_out`            | `fan_out`                           |
 * | `filter_values`      | `filter_value_unknown`              |
 *
 * For a metric a person wrote or edited, a plain aggregate is a warning
 * (`plainAggregate: 'warn'`, #620): `SUM(orders.amount)` is a valid metric when
 * someone asks for it. The outcome reads `warning` and the later checks and
 * the dry run still run. Generation keeps the rule.
 *
 * The dry run runs only when every other check passed, through the read-only
 * validated path (`runValidatedQuery`: read-only validator, EXPLAIN, then one
 * row). A dry run that cannot run (switched off, no connection, a timeout or
 * a permission error) is `inconclusive`, never `passed`.
 *
 * After a dry run that passed, two checks count rows on the warehouse (#1345),
 * each with one statement through the same path:
 * - `fan_out`, for a formula over several datasets: joined from the dataset
 *   the formula measures, without dropping a row, there must be no more rows
 *   than the dataset has, or its rows are added up more than once. More rows
 *   fail the metric, with both counts as evidence.
 * - `filter_values`: the text values the formula filters on must occur in
 *   their columns. A value that does not is not proof of a mistake (the data
 *   may not hold it yet), so the metric stays, `inconclusive`. When the dry
 *   run returned no value, it is given as the reason. Evidence holds the
 *   number of such values and their columns, never a value.
 * One that cannot run is `inconclusive`, and so is the metric.
 *
 * A metric over a query dataset (#673) is checked the same way: its columns
 * are the fields of the dataset, its join path the relationships of the model,
 * and its dry run reads the query of the dataset in brackets, never the name
 * of the dataset as a table. A query that no longer passes the rules of a
 * dataset query sends nothing: `inconclusive`, `QUERY_NOT_READ_ONLY`.
 *
 * Evidence holds check outcomes, `dataset.field` names, counts and timings:
 * never a warehouse value, the metric value, the expression or an error text
 * from the warehouse (it can quote a value).
 *
 * A metric over datasets of several sources (#644) is kept and never run: no
 * single statement reads two connections. It is `not_checked` with
 * `cross_source_metric`, whatever the other checks could tell, unless one of
 * them fails. `join_path` is not one of these: nothing joins two sources.
 *
 * Every expression is first rewritten to its portable form (#563,
 * `portable-expression.ts`), so the checks, the dry run and the stored metric
 * all use the text that runs on every warehouse.
 */
import type { OSIDataset, OSIMetric, OSIRelationship } from '../osi/types';
import { knectaValue, readKnectaExtension, setKnectaValues } from '../osi/knecta-extensions';
import { NUMBER_FORMAT_VALUE, StoredNumberFormat } from '../osi/number-format-value';
import type { TableProfile, ColumnProfile } from '../profile/table-profile';
import type { ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import {
  buildFanOutSql,
  buildFilterValuesSql,
  buildMetricSql,
  type ColumnValue,
  type MetricByGroup,
  type MetricSql,
  type MetricSqlOptions,
} from '../../../benchmarks/generated/semantic-model-score';
import { sqlDialectOf } from '../../../common/sql/sql-analysis';
import { runValidatedQuery } from '../../../data-agent/agent/utils/validated-query';
import {
  QUERY_DATASET_NOT_SUPPORTED_YET,
  SourceScope,
  TableKeys,
  byDataset,
  datasetTable,
  isQueryDataset,
  sourceNames,
  statedSourceKey,
  statedSourceKeys,
} from '../../sources/dataset-source';
import {
  CROSS_SOURCE_ENGINE_CONNECTION,
  CROSS_SOURCE_ENGINE_KEY,
  CROSS_SOURCE_ENGINE_TYPE,
  QUERY_NOT_READ_ONLY,
  checkedDatasetRef,
  datasetQueryDialect,
  isCrossSourceQueryDataset,
} from '../../sources/dataset-relation';
import { INPUT_TOO_LARGE, INPUT_TYPE_NOT_SUPPORTED } from '../../sources/dataset-relation-session';
import type { CrossSourceDiscovery } from '../../sources/cross-source-relation';
import { QUERY_DATASET_INPUT_TOO_LARGE, QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED, QueryDatasets, datasetRelationName, isDatasetStatementRefused } from '../../sources/dataset-statement';
import { rememberingFailure, withQueryDatasets, type CrossSourceStatementOptions } from '../../sources/dataset-statement-discovery';
import { engineOfDataset, formulaEngineOfDataset, type RunSource } from '../../sources/run-sources';
import { queryDatasetObstacle } from '../relationships/prove-relationship';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import {
  MetricAst,
  AGGREGATE_FUNCTIONS,
  aggregatesOf,
  columnsOf,
  normaliseMetricAst,
  tryParseMetricExpression,
} from './metric-expression';
import { portableMetricExpression } from './portable-expression';
import { filterValuesOf, measuredDatasets } from './metric-data-reads';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import { dryRunErrorKind } from './dry-run-error-kind';

export const METRIC_CHECKS = [
  'parses',
  'columns_exist',
  'join_path',
  'not_key',
  'not_code',
  'not_plain_aggregate',
  'not_duplicate',
  'dry_run',
  'fan_out',
  'filter_values',
] as const;
export type MetricCheckName = (typeof METRIC_CHECKS)[number];
/** The checks that read the warehouse; the others read the model. */
type DataCheckName = 'dry_run' | 'fan_out' | 'filter_values';

export type MetricReasonCode =
  | 'parse_error'
  | 'column_missing'
  | 'no_join_path'
  | 'aggregates_key'
  | 'aggregates_code'
  | 'plain_aggregate'
  | 'duplicate'
  | 'dry_run_failed'
  | 'returns_null'
  /** #1345: the join repeats rows of the dataset the formula measures. */
  | 'fan_out'
  /** #1345: the formula filters on a value its column does not hold. */
  | 'filter_value_unknown';

/** Reason of a metric whose counting check could not run (#1345); why is in its evidence. */
export type DataCheckNotRunReason = 'fan_out_not_checked' | 'filter_values_not_checked';

/** Reason of an `inconclusive` dry run (recorded in evidence and as the element's reason code). */
export type DryRunInconclusiveReason =
  | 'dry_run_disabled'
  | 'dry_run_unavailable'
  | 'dry_run_not_built'
  | 'dry_run_error'
  /** #673: the query of a query dataset the metric reads no longer passes the read-only rules; nothing was sent. */
  | typeof QUERY_NOT_READ_ONLY
  /** The engine of a query dataset the metric reads runs no dataset query. */
  | 'unsupported_engine'
  /** The metric reads a query dataset that the dry run cannot read: a caller that gives no sources, or no runner for a query over several (#676). */
  | typeof QUERY_DATASET_NOT_SUPPORTED_YET
  /** #676: a table of a query over several sources holds more rows than the cap; nothing was computed over a part. */
  | typeof INPUT_TOO_LARGE
  /** #676: a column of such a table cannot be loaded exactly; nothing was computed. */
  | typeof INPUT_TYPE_NOT_SUPPORTED;

/** Reason of a metric that no check can run: its datasets are in several sources (#644). */
export const CROSS_SOURCE_METRIC = 'cross_source_metric';

export const CHECK_REASON: Record<Exclude<MetricCheckName, DataCheckName>, MetricReasonCode> = {
  parses: 'parse_error',
  columns_exist: 'column_missing',
  join_path: 'no_join_path',
  not_key: 'aggregates_key',
  not_code: 'aggregates_code',
  not_plain_aggregate: 'plain_aggregate',
  not_duplicate: 'duplicate',
};

/** `warning` (#620): worth telling, and never a reason to fail the metric. */
export type CheckOutcome = 'passed' | 'failed' | 'inconclusive' | 'not_run' | 'warning';

/** What a plain single-column aggregate does to a metric: `fail` it (generation) or `warn` (a person's metric, #620). */
export type PlainAggregateRule = 'fail' | 'warn';
export type DefaultAggregation = 'sum' | 'avg' | 'count_distinct';

/** One metric as `propose_metrics` returns it, after sanitising. */
export interface ProposedMetric {
  name: string;
  expression: string;
  description: string;
  /** The business question it answers (required). */
  question: string;
  /** Datasets the model says it uses (checked against the expression; evidence only). */
  datasets: string[];
  synonyms: string[];
  /** Set when the name was changed to make it unique or valid. */
  renamedFrom?: string;
  /** NF.6: the proposed number format, as accepted. */
  numberFormat?: StoredNumberFormat;
}

export interface MetricEvidence {
  checks: Record<MetricCheckName, CheckOutcome>;
  /** Reason codes that do not fail the metric (#620). Absent when there are none. */
  warnings?: MetricReasonCode[];
  /** Short parser reason (never the text). */
  parseReason?: string;
  /** Datasets the expression uses. */
  datasetsUsed: string[];
  /** The sources of those datasets, when there are several (#644). */
  sourcesUsed?: string[];
  /** Datasets the model listed that the expression does not use, or that do not exist. */
  datasetsListedNotUsed?: string[];
  /** `qualifier.column` references that name no field (names only). */
  missingColumns?: string[];
  /** Datasets that no relationship of the model connects. */
  disconnected?: string[];
  /** The `dataset.field` an aggregate check failed on. */
  field?: string;
  /** Why the field counts as a key or a code. */
  basis?: string;
  /** The kept metric this one repeats. */
  duplicateOf?: string;
  /** A plain aggregate's default aggregation, recorded on the field instead. */
  defaultAggregation?: { field: string; aggregation: DefaultAggregation | null };
  dryRun?: {
    outcome: CheckOutcome;
    reason?: DryRunInconclusiveReason | 'query_failed' | 'returns_null' | 'no_rows';
    stage?: 'build' | 'validate' | 'execute';
    rows?: number;
    ms?: number;
    /** #676: the table the reason is about (`input_too_large`): its source key and name, never a value. */
    input?: { sourceKey: string; table: string };
  };
  /** #1345: the rows of the measured dataset, and how many they are once joined, none dropped. */
  fanOut?: {
    outcome: CheckOutcome;
    reason?: DryRunInconclusiveReason;
    dataset?: string;
    measuredRows?: number;
    joinedRows?: number;
    ms?: number;
  };
  /** #1345: how many of the values the formula filters on its columns hold; never a value. */
  filterValues?: {
    outcome: CheckOutcome;
    reason?: DryRunInconclusiveReason;
    checked: number;
    unknown: number;
    /** The `dataset.field` of each value that was not found. */
    fields?: string[];
    /** Values that were not looked up: a protected column, one that is not text, a query dataset. */
    notChecked?: number;
    ms?: number;
  };
  renamedFrom?: string;
  /**
   * #563: `true` when the formula that passed is not the one that was written
   * (portable form, or the repair); `false` when a repair was tried and the
   * metric stays rejected.
   */
  repaired?: boolean;
}

export interface MetricOutcome {
  name: string;
  kept: boolean;
  /** `passed`, `inconclusive` or (across sources) `not_checked` for a kept metric, `failed` for a rejected one. */
  checkStatus: 'passed' | 'inconclusive' | 'not_checked' | 'failed';
  reasonCode?: MetricReasonCode | DryRunInconclusiveReason | DataCheckNotRunReason | typeof CROSS_SOURCE_METRIC;
  evidence: MetricEvidence;
  /** The Ossie fragment (in the model when kept, the proposal when rejected). */
  metric: OSIMetric;
  /** Normalised expression (duplicate check); in memory only, never stored or logged. */
  normalised?: string;
}

export interface MetricCheckContext {
  datasets: OSIDataset[];
  /** Relationships currently in the model (the proven ones once SMQ.7 lands). */
  relationships: OSIRelationship[];
  profiles: TableProfile[];
  foreignKeys?: (ForeignKeyInfo & SourceScope)[];
  /** Dataset that an unqualified column belongs to (a metric declared on a dataset). */
  defaultDataset?: string;
  /**
   * The sources of the model (#673). With them the dry run reads a query
   * dataset through its query; without them it cannot tell the engine of the
   * query or check its tables, and stays `inconclusive`.
   */
  sources?: readonly RunSource[];
}

/**
 * Result of one dry run, without any value. `error` is for the repair prompt
 * only: never store or log it. `errorCode` is the code the driver set on the
 * error (SQLSTATE or a number), never text.
 */
export type MetricDryRunResult =
  | { ok: true; rows: number; firstValueNull: boolean; ms: number }
  | {
      ok: false;
      stage: 'validate' | 'execute';
      transient: boolean;
      ms: number;
      error?: string;
      errorCode?: string | number;
      /** Why nothing judged the formula, when the runner can tell (`transient`). */
      reason?: DryRunInconclusiveReason;
      /** #676: the table the reason is about (`input_too_large`): its source key and name, never a value. */
      input?: { sourceKey: string; table: string };
    };

/** `datasets` are the names of those the SQL reads, all of one source; `onRow` gets the values of the one row, for a statement that only counts. */
export type MetricDryRunner = (sql: string, datasets: string[], onRow?: MetricRowReader) => Promise<MetricDryRunResult>;
export type MetricRowReader = (values: readonly unknown[]) => void;

export interface CheckMetricsOptions {
  dryRunEnabled: boolean;
  /** Absent: the dry run is `inconclusive` (`dry_run_unavailable`). */
  dryRun?: MetricDryRunner;
  /**
   * #676: runs a statement over datasets whose query reads several sources, written with the
   * names of those datasets as its relations (`createEngineMetricDryRunner`). Absent: a metric
   * over such a dataset is `inconclusive`, `QUERY_DATASET_NOT_SUPPORTED_YET`.
   */
  dryRunInEngine?: MetricDryRunner;
  /**
   * Gets the warehouse error of a metric whose formula the warehouse refused
   * (`query_failed`, not transient). In memory only: the text can quote a
   * value, so it never enters an outcome, a log or the run report.
   *
   * #673: for a metric whose statement read a query dataset, `error` is not
   * the message of the database, which can quote the person's query: it is
   * the kind and the code of the error alone (`dryRunErrorKind`).
   */
  onQueryFailed?: (metricName: string, error: string) => void;
  /**
   * `dataAgent.valueIndex.denyPatterns`: no value of a column they name is looked up (#1345).
   * Absent: no value of any column is.
   */
  denyPatterns?: readonly string[];
  /** Default `fail`. */
  plainAggregate?: PlainAggregateRule;
  /** `dryRunMetric` runs this statement over the groups in place of the formula (#883, Ontology Doctor). */
  byGroup?: MetricByGroup;
}

// ─── Model lookups ───────────────────────────────────────────────────────────

const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

const tableOf = (ds: OSIDataset): string => lc(sourceNames(ds.source)?.at(-1) ?? ds.name);

interface Resolved {
  dataset: OSIDataset;
  field: string;
}

class ModelIndex {
  private readonly byName = new Map<string, OSIDataset>();
  /** The first dataset of a table name; null when datasets of several sources have a table of that name. */
  private readonly byTable = new Map<string, OSIDataset | null>();
  private readonly keys: TableKeys;
  private readonly profileOf: (dataset: unknown) => TableProfile | undefined;

  constructor(private readonly ctx: MetricCheckContext) {
    for (const d of ctx.datasets) this.byName.set(lc(d.name), d);
    this.keys = new TableKeys(ctx.datasets);
    this.profileOf = byDataset(ctx.datasets, ctx.profiles ?? [], this.keys);
    const scopeOf = (d: OSIDataset) => this.keys.scopeOf(datasetTable(d) ?? {});
    for (const d of ctx.datasets) {
      const first = this.byTable.get(tableOf(d));
      if (first === undefined) this.byTable.set(tableOf(d), d);
      else if (first !== null && (scopeOf(first) === null || scopeOf(first) !== scopeOf(d))) this.byTable.set(tableOf(d), null);
    }
  }

  /** The keys of the sources these datasets name; one at most while the model has one source. */
  sourcesOf(names: string[]): string[] {
    // A query dataset states the sources it reads, not one source of its own
    const keysOf = (d: OSIDataset | undefined) => (isQueryDataset(d) ? statedSourceKeys(d) : [statedSourceKey(d)]);
    return [...new Set(names.flatMap((n) => keysOf(this.byName.get(lc(n)))).filter((k): k is string => k !== null))];
  }

  /**
   * Where a statement over these datasets can run: the key of a source, or the engine for a
   * dataset whose query reads several (#676). One place: one statement can read them all.
   */
  placesOf(names: string[]): string[] {
    const placeOf = (d: OSIDataset | undefined) => {
      if (!isQueryDataset(d)) return statedSourceKey(d);
      const keys = statedSourceKeys(d);
      return keys.length > 1 ? CROSS_SOURCE_ENGINE_KEY : (keys[0] ?? null);
    };
    return [...new Set(names.map((n) => placeOf(this.byName.get(lc(n)))).filter((k): k is string => k !== null))];
  }

  dataset(name: string): OSIDataset | undefined {
    return this.byName.get(lc(name)) ?? this.byTable.get(lc(name)) ?? undefined;
  }

  /** `[.., qualifier, column]` → dataset and field; null when it names no field. */
  resolve(parts: string[]): Resolved | null {
    const qualifier = parts.length < 2 ? this.ctx.defaultDataset : parts[parts.length - 2];
    if (!qualifier) return null;
    const ds = this.dataset(qualifier);
    if (!ds) return null;
    const column = lc(parts[parts.length - 1]);
    const field = (ds.fields ?? []).find((f) => lc(f?.name) === column);
    if (field) return { dataset: ds, field: field.name };
    if ((ds.primary_key ?? []).some((k) => lc(k) === column)) return { dataset: ds, field: parts[parts.length - 1] };
    return null;
  }

  profileColumn(r: Resolved): ColumnProfile | undefined {
    return this.profileOf(r.dataset)?.columns.find((c) => lc(c.name) === lc(r.field));
  }

  dataType(r: Resolved): string {
    const field = (r.dataset.fields ?? []).find((f) => lc(f.name) === lc(r.field));
    const t = knectaValue(field, 'data_type');
    return lc(typeof t === 'string' ? t : this.profileColumn(r)?.dataType);
  }

  /** Why a field is a key (primary, unique, foreign or profiled unique), or null. */
  keyBasis(r: Resolved): string | null {
    const f = lc(r.field);
    const ds = r.dataset;
    if ((ds.primary_key ?? []).some((k) => lc(k) === f)) return 'primary_key';
    if ((ds.unique_keys ?? []).some((uk) => uk.some((k) => lc(k) === f))) return 'unique_key';
    for (const rel of this.ctx.relationships ?? []) {
      if (lc(rel.from) === lc(ds.name) && rel.from_columns.some((c) => lc(c) === f)) return 'foreign_key';
      if (lc(rel.to) === lc(ds.name) && rel.to_columns.some((c) => lc(c) === f)) return 'referenced_key';
    }
    const table = this.keys.ofDataset(ds);
    const profile = this.profileOf(ds);
    // The keys of a profile are in the source of its table
    const ofProfile = (profile?.foreignKeys ?? []).map((fk) => ({ ...fk, sourceKey: profile!.sourceKey, database: profile!.database }));
    const foreignKeys: (ForeignKeyInfo & SourceScope)[] = [...(this.ctx.foreignKeys ?? []), ...ofProfile];
    for (const fk of table ? foreignKeys : []) {
      if (this.keys.ofName(`${fk.fromSchema}.${fk.fromTable}`, fk) === table && fk.fromColumns.some((c) => lc(c) === f)) return 'foreign_key';
    }
    const col = this.profileColumn(r);
    if (col?.isPrimaryKey) return 'primary_key';
    // Uniqueness proves a key only for discrete types: amounts and ratios are
    // often all distinct on a sample without being identifiers.
    if (col?.isUnique === true && isDiscreteType(this.dataType(r) || col.dataType)) return 'profiled_unique';
    return null;
  }

  /**
   * A field that looked like a key in the sample and is no unique key (#775):
   * a ticket number that repeats in the table is still nothing to add up. Not
   * in `keyBasis`, since a count of its rows does not count entities.
   */
  sampledKeyBasis(r: Resolved): string | null {
    const leftOut = this.profileOf(r.dataset)?.uniqueKeysLeftOut ?? [];
    return leftOut.some((k) => lc(k.column) === lc(r.field)) ? 'profiled_unique' : null;
  }

  /** Why a field is code-like (by name or by profile), or null. */
  codeBasis(r: Resolved): string | null {
    if (CODE_NAME.test(r.field) || CAMEL_ID.test(r.field)) return 'name';
    const t = this.dataType(r);
    if (TEXT_TYPE.test(t)) return 'text_type';
    return null;
  }
}

const INTEGER_TYPE = /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|hugeint|ubigint|uinteger|serial|bigserial|smallserial|uuid)\b/;
const TEXT_TYPE = /^(character varying|varchar|nvarchar|text|ntext|citext|character|char|nchar|bpchar|string|varchar2|nvarchar2)\b/;
function isDiscreteType(t: string | undefined): boolean {
  const s = lc(t);
  return INTEGER_TYPE.test(s) || TEXT_TYPE.test(s);
}

/** Code-like names: identifiers, codes, postcodes, phone numbers, years. */
export const CODE_NAME =
  /(^|_)(id|ids|uuid|guid|key|code|zip|zipcode|zip_code|postal|postcode|post_code|phone|telephone|mobile|fax|year|yr|sku|ean|upc|isbn|ssn|identifier|account_number|acct_no)(_|$)/i;
const CAMEL_ID = /[a-z](Id|ID|Code|Year)$/;

// ─── Expression helpers ──────────────────────────────────────────────────────

const WRAPPERS = new Set(['coalesce', 'nullif', 'abs', 'round', 'trunc', 'floor', 'ceil', 'ceiling']);

/** The node under casts, unary minus and value-preserving wrappers. */
function unwrap(n: MetricAst): MetricAst {
  if (n.t === 'cast') return unwrap(n.e);
  if (n.t === 'un' && n.op === '-') return unwrap(n.e);
  if (n.t === 'fn' && !AGGREGATE_FUNCTIONS.has(n.name) && WRAPPERS.has(n.name) && n.args.length > 0) return unwrap(n.args[0]);
  return n;
}

/** The values an aggregate reads: the branches of a CASE, else the argument itself. */
function valueNodes(n: MetricAst): MetricAst[] {
  const u = unwrap(n);
  if (u.t !== 'case') return [u];
  return [...u.whens.map((w) => w.then), ...(u.else ? [u.else] : [])].flatMap(valueNodes);
}

const PLAIN_AGGREGATES = new Set(['sum', 'avg', 'min', 'max', 'count']);

function defaultAggregationOf(fn: Extract<MetricAst, { t: 'fn' }>): DefaultAggregation | null {
  if (fn.name === 'sum') return 'sum';
  if (fn.name === 'avg') return 'avg';
  if (fn.name === 'count' && fn.distinct) return 'count_distinct';
  return null;
}

function connectedGroups(datasets: string[], relationships: OSIRelationship[]): string[][] {
  const names = datasets.map(lc);
  const adj = new Map<string, Set<string>>();
  for (const r of relationships) {
    const a = lc(r.from);
    const b = lc(r.to);
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }
  const seen = new Set<string>();
  const reach = (start: string) => {
    const out = new Set([start]);
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const n of adj.get(cur) ?? []) {
        if (!out.has(n)) {
          out.add(n);
          stack.push(n);
        }
      }
    }
    return out;
  };
  const groups: string[][] = [];
  for (const [i, n] of names.entries()) {
    if (seen.has(n)) continue;
    const r = reach(n);
    const group = datasets.filter((_, j) => r.has(names[j]));
    group.forEach((g) => seen.add(lc(g)));
    groups.push(group);
    void i;
  }
  return groups;
}

// ─── The checks ──────────────────────────────────────────────────────────────

export function metricFragment(p: ProposedMetric): OSIMetric {
  const ai: Record<string, unknown> = {};
  if (p.synonyms.length > 0) ai.synonyms = [...p.synonyms];
  if (p.question) ai.examples = [p.question];
  const metric: OSIMetric = {
    name: p.name,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: p.expression }] },
    ...(p.description ? { description: p.description } : {}),
    ...(Object.keys(ai).length > 0 ? { ai_context: ai } : {}),
  };
  if (p.numberFormat) setKnectaValues(metric as unknown as Record<string, unknown>, { [NUMBER_FORMAT_VALUE]: p.numberFormat });
  return metric;
}

function emptyChecks(): Record<MetricCheckName, CheckOutcome> {
  return Object.fromEntries(METRIC_CHECKS.map((c) => [c, 'not_run'])) as Record<MetricCheckName, CheckOutcome>;
}

/**
 * The deterministic checks of one metric (everything but the dry run). Pure.
 * `kept` maps the normalised expression of each metric kept so far to its name.
 */
export function checkMetricStatic(
  p: ProposedMetric,
  ctx: MetricCheckContext,
  kept: ReadonlyMap<string, string> = new Map(),
  plainAggregate: PlainAggregateRule = 'fail',
): { evidence: MetricEvidence; reasonCode?: MetricReasonCode; normalised?: string } {
  const index = new ModelIndex(ctx);
  const checks = emptyChecks();
  const evidence: MetricEvidence = { checks, datasetsUsed: [] };
  if (p.renamedFrom) evidence.renamedFrom = p.renamedFrom;
  const first = (): MetricReasonCode | undefined => {
    for (const c of Object.keys(CHECK_REASON) as (keyof typeof CHECK_REASON)[]) if (checks[c] === 'failed') return CHECK_REASON[c];
    return undefined;
  };

  const parsed = tryParseMetricExpression(p.expression);
  if ('error' in parsed) {
    checks.parses = 'failed';
    evidence.parseReason = parsed.error;
    return { evidence, reasonCode: 'parse_error' };
  }
  checks.parses = 'passed';
  const ast = parsed.ast;

  // Every column names a field of a dataset of the model
  const cols = columnsOf(ast);
  const missing: string[] = [];
  const used: string[] = [];
  for (const c of cols) {
    const r = index.resolve(c.parts);
    if (!r) {
      missing.push(c.parts.length >= 2 ? `${c.parts[c.parts.length - 2]}.${c.parts[c.parts.length - 1]}` : `(unqualified).${c.parts[0]}`);
    } else if (!used.includes(r.dataset.name)) {
      used.push(r.dataset.name);
    }
  }
  evidence.datasetsUsed = used;
  const listedNotUsed = p.datasets.filter((d) => !used.some((u) => lc(u) === lc(d)));
  if (listedNotUsed.length > 0) evidence.datasetsListedNotUsed = listedNotUsed;
  if (missing.length > 0) {
    checks.columns_exist = 'failed';
    evidence.missingColumns = [...new Set(missing)].slice(0, 20);
  } else {
    checks.columns_exist = 'passed';
  }

  // Datasets connected by relationships of the model
  if (index.placesOf(used).length > 1) {
    evidence.sourcesUsed = index.sourcesOf(used);
  } else if (used.length <= 1) {
    checks.join_path = 'passed';
  } else {
    const groups = connectedGroups(used, ctx.relationships ?? []);
    if (groups.length > 1) {
      checks.join_path = 'failed';
      evidence.disconnected = groups.slice(1).flat();
    } else {
      checks.join_path = 'passed';
    }
  }

  // SUM / AVG of a key or a code
  let keyFail: { field: string; basis: string } | null = null;
  let codeFail: { field: string; basis: string } | null = null;
  for (const agg of aggregatesOf(ast)) {
    if (agg.name !== 'sum' && agg.name !== 'avg') continue;
    for (const target of agg.args.length === 1 ? valueNodes(agg.args[0]) : []) {
      if (target.t !== 'col') continue;
      const r = index.resolve(target.parts);
      if (!r) continue;
      const label = `${r.dataset.name}.${r.field}`;
      const kb = index.keyBasis(r) ?? index.sampledKeyBasis(r);
      if (kb && !keyFail) keyFail = { field: label, basis: kb };
      const cb = kb ? null : index.codeBasis(r);
      if (cb && !codeFail) codeFail = { field: label, basis: cb };
    }
  }
  checks.not_key = keyFail ? 'failed' : 'passed';
  checks.not_code = codeFail ? 'failed' : 'passed';
  const aggFail = keyFail ?? codeFail;
  if (aggFail) {
    evidence.field = aggFail.field;
    evidence.basis = aggFail.basis;
  }

  // A plain single-column aggregate is a default aggregation, not a metric
  const top = unwrap(ast);
  let plain = false;
  if (top.t === 'fn' && PLAIN_AGGREGATES.has(top.name) && !top.filter && top.args.length === 1) {
    const arg = unwrap(top.args[0]);
    if (arg.t === 'col') {
      const r = index.resolve(arg.parts);
      // Counting a key counts entities (orders, customers): a measure.
      const entityCount = top.name === 'count' && r !== null && index.keyBasis(r) !== null;
      if (!entityCount) {
        plain = true;
        if (r) evidence.defaultAggregation = { field: `${r.dataset.name}.${r.field}`, aggregation: defaultAggregationOf(top) };
      }
    }
  }
  checks.not_plain_aggregate = !plain ? 'passed' : plainAggregate === 'warn' ? 'warning' : 'failed';
  if (checks.not_plain_aggregate === 'warning') evidence.warnings = ['plain_aggregate'];

  // Same normalised expression as a metric already kept
  const normalised = normaliseMetricAst(ast, (parts) => {
    const r = index.resolve(parts);
    return r ? `${lc(r.dataset.name)}.${lc(r.field)}` : parts.map(lc).join('.');
  });
  const dupOf = kept.get(normalised);
  if (dupOf !== undefined) {
    checks.not_duplicate = 'failed';
    evidence.duplicateOf = dupOf;
  } else {
    checks.not_duplicate = 'passed';
  }

  const reasonCode = first();
  if (reasonCode !== 'plain_aggregate') delete evidence.defaultAggregation;
  return { evidence, reasonCode, normalised };
}

/**
 * Names and comments of the fields and columns an expression reads: what may
 * state the currency of the metric (NF.6). Empty when it does not parse.
 */
export function columnTextsOf(expression: string, ctx: MetricCheckContext): string[] {
  const parsed = tryParseMetricExpression(portableMetricExpression(expression));
  if ('error' in parsed) return [];
  const index = new ModelIndex(ctx);
  const profileOf = byDataset(ctx.datasets, ctx.profiles ?? []);
  return columnsOf(parsed.ast).flatMap((c) => {
    const r = index.resolve(c.parts);
    if (!r) return [];
    const comment = profileOf(r.dataset)?.columns.find((column) => lc(column.name) === lc(r.field))?.comment;
    return [c.parts[c.parts.length - 1], r.field, ...(comment ? [comment] : [])];
  });
}

/**
 * The columns an expression uses, as sorted `dataset.field` (lower case), or
 * null when it does not parse or names a column that is not in the model.
 */
export function resolvedColumns(expression: string, ctx: MetricCheckContext): string[] | null {
  const parsed = tryParseMetricExpression(expression);
  if ('error' in parsed) return null;
  const index = new ModelIndex(ctx);
  const out = new Set<string>();
  for (const c of columnsOf(parsed.ast)) {
    const r = index.resolve(c.parts);
    if (!r) return null;
    out.add(`${lc(r.dataset.name)}.${lc(r.field)}`);
  }
  return [...out].sort();
}

/**
 * Check one metric: the portable form of its expression (#563), the static
 * checks, then the dry run when they passed. `kept` holds the normalised
 * expressions it may not repeat. The fragment holds the portable form.
 */
export async function checkMetric(
  proposed: ProposedMetric,
  ctx: MetricCheckContext,
  opts: CheckMetricsOptions,
  kept: ReadonlyMap<string, string> = new Map(),
): Promise<MetricOutcome> {
  const p = { ...proposed, expression: portableMetricExpression(proposed.expression) };
  const metric = metricFragment(p);
  const { evidence, reasonCode, normalised } = checkMetricStatic(p, ctx, kept, opts.plainAggregate);
  const failed = (code: MetricReasonCode): MetricOutcome => ({
    name: p.name, kept: false, checkStatus: 'failed', reasonCode: code, evidence, metric, normalised,
  });
  if (reasonCode) return failed(reasonCode);
  if (evidence.sourcesUsed) {
    return { name: p.name, kept: true, checkStatus: 'not_checked', reasonCode: CROSS_SOURCE_METRIC, evidence, metric, normalised };
  }
  const dry = await dryRunMetric(metric, ctx, opts, evidence.datasetsUsed);
  evidence.checks.dry_run = dry.outcome;
  evidence.dryRun = dry;
  const noValue = dry.reason === 'returns_null' || dry.reason === 'no_rows';
  if (dry.outcome === 'failed' && !noValue) return failed('dry_run_failed');

  const parsed = tryParseMetricExpression(p.expression);
  const ran = dry.outcome === 'passed' || noValue;
  const used = evidence.datasetsUsed;
  if (ran && !('error' in parsed)) {
    const values = await checkFilterValues(parsed.ast, ctx, opts, used);
    if (values) evidence.filterValues = values;
    evidence.checks.filter_values = values?.outcome ?? 'passed';
    if (dry.outcome === 'passed') {
      if (used.length > 1) evidence.fanOut = await checkFanOut(parsed.ast, metric, ctx, opts, used);
      evidence.checks.fan_out = evidence.fanOut?.outcome ?? 'passed';
    }
  }
  const unknownValue = (evidence.filterValues?.unknown ?? 0) > 0;
  if (noValue) return failed(unknownValue ? 'filter_value_unknown' : 'returns_null');
  if (evidence.checks.fan_out === 'failed') return failed('fan_out');

  const reason: MetricOutcome['reasonCode'] =
    dry.outcome !== 'passed'
      ? ((dry.reason as DryRunInconclusiveReason) ?? 'dry_run_error')
      : unknownValue
        ? 'filter_value_unknown'
        : evidence.checks.fan_out === 'inconclusive'
          ? 'fan_out_not_checked'
          : evidence.checks.filter_values === 'inconclusive'
            ? 'filter_values_not_checked'
            : undefined;
  if (dry.outcome === 'passed' && p.expression !== proposed.expression) evidence.repaired = true;
  return {
    name: p.name,
    kept: true,
    checkStatus: reason ? 'inconclusive' : 'passed',
    ...(reason ? { reasonCode: reason } : {}),
    evidence,
    metric,
    normalised,
  };
}

/**
 * Check every proposal in order. A metric is compared for duplicates with the
 * metrics kept before it. The dry run runs only after every other check passed.
 */
export async function checkMetrics(
  proposals: ProposedMetric[],
  ctx: MetricCheckContext,
  opts: CheckMetricsOptions,
  /** After each one, with the number checked. */
  onChecked?: (checked: number) => void,
): Promise<MetricOutcome[]> {
  const kept = new Map<string, string>();
  const out: MetricOutcome[] = [];
  for (const p of proposals) {
    const outcome = await checkMetric(p, ctx, opts, kept);
    if (outcome.kept && outcome.normalised) kept.set(outcome.normalised, outcome.name);
    out.push(outcome);
    onChecked?.(out.length);
  }
  return out;
}

/**
 * A statement over the datasets of a metric and the runner it goes to, or why
 * there is none. Every statement of a metric check is built here.
 */
function metricStatement(
  ctx: MetricCheckContext,
  opts: CheckMetricsOptions,
  /** The datasets the metric uses. */
  used: readonly string[],
  build: (model: unknown, relationOf: NonNullable<MetricSqlOptions['relationOf']>, dialect: string | undefined) => MetricSql,
): { sql: string; run: MetricDryRunner; readsQuery: boolean } | { reason: DryRunInconclusiveReason } {
  const model = {
    semantic_model: [{ name: 'check', datasets: ctx.datasets, relationships: ctx.relationships ?? [], metrics: [] }],
  };
  // #673: a query dataset is read through its query, in brackets where a table would be named.
  // Its rules are checked while the statement is built: one that no longer passes sends nothing
  type Obstacle = NonNullable<ReturnType<typeof queryDatasetObstacle>>;
  const obstacles: Obstacle[] = [];
  const sources = ctx.sources;
  /** Whether the statement holds the query of a dataset: its error text then goes nowhere. */
  let readsQuery = false;
  /** #676: the datasets of the statement whose query reads several sources, and the others. */
  let inEngine = 0;
  let onConnection = 0;
  const relationOf = (dataset: OSIDataset): string | null => {
    if (!isQueryDataset(dataset, sources ?? [])) {
      onConnection += 1;
      return null;
    }
    readsQuery = true;
    if (sources && opts.dryRunInEngine && isCrossSourceQueryDataset(dataset, sources)) {
      // Named, not written out: the runner puts the checked query in front and loads its tables
      const refused = queryDatasetObstacle(dataset, sources, { acrossSources: true });
      if (refused) obstacles.push(refused);
      inEngine += 1;
      return datasetRelationName(dataset.name, CROSS_SOURCE_ENGINE_TYPE);
    }
    onConnection += 1;
    const found = queryDatasetObstacle(dataset, sources);
    const dialect = found ? null : datasetQueryDialect(engineOfDataset(dataset, sources!));
    if (found || !dialect) {
      obstacles.push(found ?? 'unsupported_engine');
      // Never sent: the statement is dropped below
      return '(SELECT 1)';
    }
    return checkedDatasetRef({ dataset, sources: sources! }, dialect);
  };
  // The first dataset tells the engine: a statement reads one connection, or DuckDB
  const first = ctx.datasets.find((d) => d.name === used[0]) ?? ctx.datasets[0];
  const dialect = sources && first ? (sqlDialectOf(formulaEngineOfDataset(first, sources)) ?? undefined) : undefined;
  let built: MetricSql;
  try {
    built = build(model, relationOf, dialect);
  } catch {
    return { reason: QUERY_NOT_READ_ONLY };
  }
  if (obstacles.length > 0) return { reason: obstacles[0] };
  if ('error' in built) return { reason: 'dry_run_not_built' };
  // One statement reads no warehouse table next to a dataset that runs in DuckDB
  if (inEngine > 0 && onConnection > 0) return { reason: QUERY_DATASET_NOT_SUPPORTED_YET };
  return { sql: built.sql, run: inEngine > 0 ? opts.dryRunInEngine! : opts.dryRun!, readsQuery };
}

/** The one row of whole numbers a counting statement returns, or why it could not be read. */
async function readCounts(
  built: ReturnType<typeof metricStatement>,
  datasets: string[],
  expected: number,
): Promise<{ counts: number[]; ms: number } | { reason: DryRunInconclusiveReason }> {
  if ('reason' in built) return built;
  let counts: number[] = [];
  let res: MetricDryRunResult;
  try {
    res = await built.run(built.sql, datasets, (values) => (counts = values.map((v) => (v === null || v === undefined ? NaN : Number(v)))));
  } catch {
    return { reason: 'dry_run_error' };
  }
  if (!res.ok) return { reason: res.reason ?? 'dry_run_error' };
  return counts.length === expected && counts.every(Number.isFinite) ? { counts, ms: res.ms } : { reason: 'dry_run_error' };
}

/** Most different values of one metric that are looked up. */
export const MAX_FILTER_VALUES_CHECKED = 40;

/**
 * Whether the values a formula filters on occur in their columns (#1345). The
 * whole table is read, never a sample, so a value that is not there is not
 * there. A column the value index may not hold (`denyPatterns`), one that is
 * not text and one of a query dataset are not looked up: `notChecked`.
 */
async function checkFilterValues(ast: MetricAst, ctx: MetricCheckContext, opts: CheckMetricsOptions, used: string[]): Promise<MetricEvidence['filterValues'] | null> {
  const found = filterValuesOf(ast);
  if (found.length === 0) return null;
  const index = new ModelIndex(ctx);
  const deny = opts.denyPatterns ? compileDenyPatterns(opts.denyPatterns) : null;
  const wanted = new Map<string, ColumnValue>();
  const skipped = new Set<string>();
  for (const { parts, wrappers, value } of found) {
    const r = index.resolve(parts);
    if (!r) continue;
    const id = JSON.stringify([r.dataset.name, r.field, wrappers, value]);
    // A backslash is an escape on some warehouses and a character on others
    const readable = deny && !deny.name(r.field) && !isQueryDataset(r.dataset) && TEXT_TYPE.test(index.dataType(r)) && !value.includes('\\');
    if (readable && (wanted.has(id) || wanted.size < MAX_FILTER_VALUES_CHECKED)) wanted.set(id, { dataset: r.dataset.name, column: r.field, wrappers, value });
    else skipped.add(id);
  }
  const notChecked = skipped.size > 0 ? { notChecked: skipped.size } : {};
  const values = [...wanted.values()];
  if (values.length === 0) return { outcome: 'not_run', checked: 0, unknown: 0, ...notChecked };
  const read = await readCounts(metricStatement(ctx, opts, used, (model, _relationOf, dialect) => buildFilterValuesSql(model, values, dialect)), used, values.length);
  if ('reason' in read) return { outcome: 'inconclusive', reason: read.reason, checked: 0, unknown: 0, notChecked: values.length + skipped.size };
  const unknown = values.filter((_, i) => read.counts[i] === 0);
  return {
    outcome: unknown.length > 0 ? 'inconclusive' : 'passed',
    checked: values.length,
    unknown: unknown.length,
    ...(unknown.length > 0 ? { fields: [...new Set(unknown.map((v) => `${v.dataset}.${v.column}`))] } : {}),
    ...notChecked,
    ms: read.ms,
  };
}

/**
 * Whether the joins of a formula repeat the rows it adds up (#1345): joined
 * from the measured dataset, without dropping a row, there are more rows than
 * the dataset has. An aggregate over columns of several datasets is right when
 * one of them is not repeated: that one gives the rows the formula is about.
 * An aggregate a repeated row does not change (`COUNT(DISTINCT ...)`, `MIN`,
 * `MAX`) is left out, and with no other nothing is sent.
 */
async function checkFanOut(ast: MetricAst, metric: OSIMetric, ctx: MetricCheckContext, opts: CheckMetricsOptions, used: string[]): Promise<MetricEvidence['fanOut']> {
  const index = new ModelIndex(ctx);
  const groups = measuredDatasets(ast, (parts) => index.resolve(parts)?.dataset.name ?? null, used);
  if (groups.length === 0) return { outcome: 'passed' };
  const measured = [...new Set(groups.flat())];
  const read = await readCounts(metricStatement(ctx, opts, used, (model, relationOf, dialect) => buildFanOutSql(model, metric, measured, { relationOf }, dialect)), used, measured.length * 2);
  if ('reason' in read) return { outcome: 'inconclusive', reason: read.reason };
  const counted = (dataset: string) => {
    const at = measured.indexOf(dataset) * 2;
    return { dataset, joinedRows: read.counts[at], measuredRows: read.counts[at + 1] };
  };
  const repeat = (c: ReturnType<typeof counted>) => c.joinedRows / Math.max(1, c.measuredRows);
  // The least repeated dataset of each aggregate; of those, the one repeated most is told
  const [worst] = groups.map((g) => g.map(counted).reduce((a, b) => (repeat(b) < repeat(a) ? b : a))).sort((a, b) => repeat(b) - repeat(a));
  return { outcome: worst.joinedRows > worst.measuredRows ? 'failed' : 'passed', ...worst, ms: read.ms };
}

/**
 * The dry run alone, on the formula as the fragment has it: no portable form
 * and no static check (the Ontology Doctor runs it on the stored formula).
 */
export async function dryRunMetric(
  metric: OSIMetric,
  ctx: MetricCheckContext,
  opts: CheckMetricsOptions,
  /** The datasets the formula uses, for a runner that chooses the source. */
  datasetsUsed: string[] = [],
): Promise<NonNullable<MetricEvidence['dryRun']>> {
  if (!opts.dryRunEnabled) return { outcome: 'inconclusive', reason: 'dry_run_disabled' };
  if (!opts.dryRun) return { outcome: 'inconclusive', reason: 'dry_run_unavailable' };
  const built = metricStatement(ctx, opts, datasetsUsed, (model, relationOf, dialect) => buildMetricSql(model, metric, { relationOf }, opts.byGroup, dialect));
  if ('reason' in built) return { outcome: 'inconclusive', reason: built.reason, stage: 'build' };
  const { readsQuery } = built;
  let res: MetricDryRunResult;
  try {
    res = await built.run(built.sql, datasetsUsed);
  } catch {
    return { outcome: 'inconclusive', reason: 'dry_run_error' };
  }
  if (!res.ok) {
    if (!res.transient && res.error) opts.onQueryFailed?.(metric.name, readsQuery ? dryRunErrorKind(res.error, res.errorCode) : res.error);
    return res.transient
      ? { outcome: 'inconclusive', reason: res.reason ?? 'dry_run_error', stage: res.stage, ms: res.ms, ...(res.input ? { input: res.input } : {}) }
      : { outcome: 'failed', reason: 'query_failed', stage: res.stage, ms: res.ms };
  }
  if (res.rows !== 1) return { outcome: 'failed', reason: res.rows === 0 ? 'no_rows' : 'query_failed', rows: res.rows, ms: res.ms };
  if (res.firstValueNull) return { outcome: 'failed', reason: 'returns_null', rows: 1, ms: res.ms };
  return { outcome: 'passed', rows: 1, ms: res.ms };
}

/** Errors that say nothing about the expression: the dry run is `inconclusive`. */
const TRANSIENT_ERROR = /time(d)?\s?out|timeout|canceling statement|cancelled|permission denied|insufficient privilege|not authorized|connection|ECONN|ETIMEDOUT|terminat|too many clients|pool|unavailable/i;

/**
 * The dry runner of a generation run: the metric SELECT goes through
 * `runValidatedQuery` (read-only validator, EXPLAIN dry run, then one row
 * pushed to the warehouse) and never around it. No repair here: `check_metrics`
 * asks for one for all failed metrics together (`repair-metrics.ts`). Returns
 * no value; the error text goes to the caller's memory only.
 */
export function createValidatedMetricDryRunner(
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>,
  connectionId: string,
  databaseName?: string,
  /** Gets the values of the one row: for a caller whose statement returns counts only (#883). */
  onRow?: MetricRowReader,
): (sql: string) => Promise<MetricDryRunResult> {
  return async (sql: string) => {
    const started = Date.now();
    let errorCode: string | number | undefined;
    const outcome = await runValidatedQuery({
      discoveryService,
      connectionId,
      databaseName,
      sql,
      maxRows: 1,
      repair: async () => null,
      onFailure: (failure) => {
        if (failure.attempt === 'final') errorCode = failure.code;
      },
    });
    const ms = Date.now() - started;
    if (!outcome.ok) {
      return { ok: false, stage: outcome.stage, transient: TRANSIENT_ERROR.test(outcome.error), ms, error: outcome.error, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    const rows = outcome.result.rows ?? [];
    const first = rows[0] as unknown;
    const values: readonly unknown[] = Array.isArray(first) ? first : first && typeof first === 'object' ? Object.values(first as object) : [];
    const value = values[0];
    if (rows.length > 0) onRow?.(values);
    return { ok: true, rows: rows.length, firstValueNull: value === null || value === undefined, ms };
  };
}

/**
 * #676: the dry runner of a statement over datasets whose query reads several
 * sources. The statement names those datasets; the wrapped discovery service
 * puts each checked query in front, reads its tables with one read-only
 * statement each (zero rows for the dry run, at most `rowCap` for the one
 * row), and runs the statement in a locked DuckDB session. Still through
 * `runValidatedQuery`. A table over the cap is `input_too_large`: the formula
 * is never computed over a part of the rows.
 */
export function createEngineMetricDryRunner(
  discoveryService: CrossSourceDiscovery & Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>,
  model: unknown,
  sources: readonly RunSource[],
  options: CrossSourceStatementOptions = {},
  onRow?: MetricRowReader,
): (sql: string) => Promise<MetricDryRunResult> {
  return async (sql: string) => {
    /** What the wrapped service threw last says why nothing judged the formula. */
    const watched = rememberingFailure(withQueryDatasets(discoveryService, new QueryDatasets(model, sources), options));
    const res = await createValidatedMetricDryRunner(watched.client, CROSS_SOURCE_ENGINE_CONNECTION, undefined, onRow)(sql);
    const thrown = watched.lastFailure();
    if (res.ok || thrown === undefined) return res;
    const { error: _error, errorCode: _code, ...rest } = res;
    if (isDatasetStatementRefused(thrown)) {
      // The datasets are at fault, or too large: the formula was not judged
      const reason: DryRunInconclusiveReason =
        thrown.code === QUERY_DATASET_INPUT_TOO_LARGE
          ? INPUT_TOO_LARGE
          : thrown.code === QUERY_DATASET_INPUT_TYPE_NOT_SUPPORTED
            ? INPUT_TYPE_NOT_SUPPORTED
            : thrown.code === QUERY_NOT_READ_ONLY
              ? QUERY_NOT_READ_ONLY
              : 'dry_run_error';
      return { ...rest, transient: true, reason, ...(thrown.input ? { input: thrown.input } : {}) };
    }
    // A connection, a time limit, a permission: the reduced error of the wrapped service
    return /^The database did not judge the statement/.test(res.error ?? '') ? { ...rest, transient: true } : res;
  };
}

/**
 * Record the default aggregation of each field whose metric was rejected as a
 * plain aggregate, in the field's Knecta extension (`default_aggregation`,
 * exported in Ossie 0.3 as `extended_metadata.default_aggregation`). A field
 * that already has one keeps it. Returns copies of the changed datasets.
 */
export function applyDefaultAggregations(
  datasets: OSIDataset[],
  outcomes: MetricOutcome[],
): { datasets: OSIDataset[]; recorded: string[] } {
  const wanted = new Map<string, DefaultAggregation>();
  for (const o of outcomes) {
    const d = o.reasonCode === 'plain_aggregate' ? o.evidence.defaultAggregation : undefined;
    if (d?.aggregation && !wanted.has(lc(d.field))) wanted.set(lc(d.field), d.aggregation);
  }
  if (wanted.size === 0) return { datasets, recorded: [] };
  const recorded: string[] = [];
  const out = datasets.map((ds) => {
    const hits = (ds.fields ?? []).filter((f) => wanted.has(lc(`${ds.name}.${f.name}`)));
    if (hits.length === 0) return ds;
    const copy: OSIDataset = JSON.parse(JSON.stringify(ds));
    for (const f of copy.fields ?? []) {
      const agg = wanted.get(lc(`${ds.name}.${f.name}`));
      if (!agg || readKnectaExtension(f).default_aggregation !== undefined) continue;
      setKnectaValues(f as unknown as Record<string, unknown>, { default_aggregation: agg });
      recorded.push(`${ds.name}.${f.name}`);
    }
    return copy;
  });
  return { datasets: out, recorded };
}

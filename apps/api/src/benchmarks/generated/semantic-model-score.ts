/**
 * Semantic model against gold (BM.19, #256; docs/specs/BENCHMARKS.md §7 and
 * §4.3): precision, recall and F1 of a generated semantic model against the
 * suite's gold model, for three kinds of element, with the missed and extra
 * elements listed.
 *
 * - **Relationships** match on the unordered pair of `table.column` endpoints
 *   (one pair per column of a composite key). Direction and name do not
 *   count: `orders.customer_id = customers.customer_id` is the same join
 *   whichever side the model calls `from`.
 * - **Primary keys** match on the table and the set of key columns.
 * - **Metrics** match on the *result* of their expression on the suite data,
 *   not on its text: each metric is evaluated once (`SELECT <expression>
 *   FROM <its datasets joined along that model's relationships>`) on the
 *   suite's read-only connection, and a generated metric matches a gold one
 *   when the normalised results are equal. A gold metric that cannot be
 *   evaluated makes the metric score `inconclusive` (never a pass); a
 *   generated metric that cannot be evaluated matches nothing and is listed
 *   as extra with the reason.
 *
 * Tables are named by the last part of the dataset `source`
 * (`schema.orders` → `orders`), lower case, so the generated model's dataset
 * names do not have to match the gold ones.
 *
 * SMQ.10 (#318) adds, as pure functions over the same documents:
 *
 * - **Unique keys** match on the table and the set of key columns, like
 *   primary keys (`unique_keys` of a dataset; the primary key is not a
 *   unique key).
 * - **Time dimensions** match on `table.field` of every field marked
 *   `dimension.is_time`.
 * - **Datatype accuracy**: the share of generated fields whose recorded
 *   column type (Knecta `data_type`) is in the same type family as the
 *   reference type of that column. The reference is the gold model's own
 *   `data_type` where it records one, else the suite's schema (`schema.sql`,
 *   `parseSchemaColumnTypes`). No reference, or a generated model that
 *   records no type at all, is `inconclusive`, never a pass.
 * - **Metric precision** (the headline): kept metrics that match a gold
 *   metric by evaluated value, over kept metrics. Without a runner (no
 *   warehouse) metrics are matched structurally on their normalised
 *   expression instead, and the score says so (`basis: 'structural'`).
 * - **Plain aggregates of gold** (`SUM(order_items.line_total)`): SMQ.8
 *   rejects a plain single-column aggregate as a metric by design and records
 *   it as the field's default aggregation (Knecta `default_aggregation`). A
 *   gold plain-aggregate metric that no generated metric matches counts as
 *   matched when the generated model records the same default aggregation on
 *   the same column. It counts towards recall (and so F1), never towards
 *   precision, and is reported on its own (`matchedViaDefaultAggregation`).
 * - **Rejected proposals by reason code**: counts of the element rows (SMQ.5)
 *   that are proposals outside the document, per kind and reason code.
 *
 * The score holds table, column, dataset and metric names, counts and
 * reasons: never a metric value or any other warehouse value.
 */
import { isQueryDataset, sourceNames } from '../../semantic-models/sources/dataset-source';
import type { OSIDataset, OSIMetric, OSIRelationship, OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { knectaValue } from '../../semantic-models/agent/osi/knecta-extensions';
import { AGGREGATE_FUNCTIONS, type MetricAst, normaliseMetricAst, tryParseMetricExpression } from '../../semantic-models/agent/metrics/metric-expression';

export interface ElementScore {
  /** Elements in the gold model. */
  gold: number;
  /** Elements in the generated model. */
  generated: number;
  matched: number;
  /** matched / generated; null when the generated model has none (and gold has some). */
  precision: number | null;
  /** matched / gold; null when the gold model has none (and generated has some). */
  recall: number | null;
  f1: number | null;
  /** Gold elements the generated model lacks. */
  missed: string[];
  /** Generated elements gold does not have. */
  extra: string[];
}

export interface MetricScore extends ElementScore {
  status: 'scored' | 'inconclusive';
  /** Why the metrics could not be scored (a gold metric did not evaluate). */
  reason?: string;
  /** Generated (or gold) metrics that could not be evaluated, with the reason. */
  unevaluated: Array<{ side: 'gold' | 'generated'; name: string; reason: string }>;
  /** Matched pairs: gold metric name → generated metric name. */
  pairs: Array<{ gold: string; generated: string }>;
  /**
   * SMQ.10: how metrics were compared. `value`: each evaluated once on the
   * suite data; `structural`: no runner, the normalised expressions compared.
   * Absent on scores stored before SMQ.10 (they were all by value).
   */
  basis?: 'value' | 'structural';
  /**
   * SMQ.10: gold plain single-column aggregates matched by the generated
   * field's default aggregation (`gold metric → table.column:aggregation`).
   * Counted in `matched`, recall and F1, not in precision.
   */
  matchedViaDefaultAggregation?: Array<{ gold: string; field: string; aggregation: string }>;
}

/** SMQ.10: datatype accuracy against the reference column types. */
export interface DatatypeScore {
  status: 'scored' | 'inconclusive';
  reason?: string;
  /** Where the reference types came from. */
  reference: 'gold' | 'schema' | 'none';
  /** Generated fields that have a reference type. */
  compared: number;
  /** Of those, fields whose recorded type is in the reference type family. */
  correct: number;
  /** correct / compared; null when inconclusive or nothing compared. */
  accuracy: number | null;
  /** `table.column: generated → reference` (type names only), at most 50. */
  mismatches: string[];
  /** Fields with a reference type but no recorded type, at most 50. */
  missingType: string[];
  /** Generated fields with no reference type (not in the accuracy). */
  unreferenced: number;
}

/** SMQ.10: rejected proposals (element rows outside the document) by kind and reason code. */
export interface RejectedProposalsScore {
  /** Null when no element rows were available (a model stored before SMQ.5, or not asked). */
  total: number | null;
  byKind: Record<string, Record<string, number>>;
}

export interface SemanticModelScore {
  relationships: ElementScore;
  primaryKeys: ElementScore;
  metrics: MetricScore;
  /** SMQ.10 */
  uniqueKeys?: ElementScore;
  /** SMQ.10 */
  timeDimensions?: ElementScore;
  /** SMQ.10 */
  datatypes?: DatatypeScore;
  /** SMQ.10 */
  rejected?: RejectedProposalsScore;
}

/** Runs one read-only SELECT and returns the first column of the first row. */
export type MetricQueryRunner = (sql: string) => Promise<unknown>;

// ─── Shared ──────────────────────────────────────────────────────────────────

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Precision, recall and F1 from counts. Both sides empty is a perfect score. */
export function prf(gold: number, generated: number, matched: number): Pick<ElementScore, 'precision' | 'recall' | 'f1'> {
  if (gold === 0 && generated === 0) return { precision: 1, recall: 1, f1: 1 };
  const precision = generated > 0 ? round4(matched / generated) : null;
  const recall = gold > 0 ? round4(matched / gold) : null;
  const p = precision ?? 0;
  const r = recall ?? 0;
  const f1 = p + r > 0 ? round4((2 * p * r) / (p + r)) : 0;
  return { precision, recall, f1 };
}

function definitions(model: unknown) {
  return ((model as OSISemanticModel | null)?.semantic_model ?? []).filter(Boolean);
}

function stripQuotes(s: string): string {
  return s.trim().replace(/^[`"[]|[`"\]]$/g, '');
}

/** `db.schema.Orders` → `orders`. */
export function tableOf(dataset: Pick<OSIDataset, 'name' | 'source'>): string {
  return (sourceNames(dataset.source)?.at(-1) ?? dataset.name ?? '').toLowerCase();
}

const col = (c: string) => stripQuotes(String(c)).toLowerCase();

function datasetsOf(model: unknown): OSIDataset[] {
  return definitions(model).flatMap((d) => (d.datasets ?? []).filter((x) => x && x.name));
}

function scoreSets(gold: Map<string, string>, generated: Map<string, string>): ElementScore {
  const matched = [...gold.keys()].filter((k) => generated.has(k)).length;
  return {
    gold: gold.size,
    generated: generated.size,
    matched,
    ...prf(gold.size, generated.size, matched),
    missed: [...gold.entries()].filter(([k]) => !generated.has(k)).map(([, label]) => label).sort(),
    extra: [...generated.entries()].filter(([k]) => !gold.has(k)).map(([, label]) => label).sort(),
  };
}

// ─── Relationships ───────────────────────────────────────────────────────────

/** Key → label of every relationship, matched on unordered endpoint pairs. */
export function relationshipKeys(model: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const def of definitions(model)) {
    const table = new Map((def.datasets ?? []).filter((d) => d?.name).map((d) => [d.name, tableOf(d)]));
    for (const r of (def.relationships ?? []) as OSIRelationship[]) {
      if (!r?.from || !r?.to) continue;
      const fromT = table.get(r.from) ?? r.from.toLowerCase();
      const toT = table.get(r.to) ?? r.to.toLowerCase();
      const fc = r.from_columns ?? [];
      const tc = r.to_columns ?? [];
      if (fc.length === 0 || fc.length !== tc.length) continue;
      const pairs = fc
        .map((c, i) => [`${fromT}.${col(c)}`, `${toT}.${col(tc[i])}`].sort().join(' = '))
        .sort();
      const key = pairs.join(' & ');
      if (!out.has(key)) out.set(key, key);
    }
  }
  return out;
}

export function scoreRelationships(gold: unknown, generated: unknown): ElementScore {
  return scoreSets(relationshipKeys(gold), relationshipKeys(generated));
}

// ─── Primary keys ────────────────────────────────────────────────────────────

/** `orders(order_id)` for every dataset that declares a primary key. */
export function primaryKeyKeys(model: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of datasetsOf(model)) {
    const pk = (d.primary_key ?? []).map(col).filter(Boolean);
    if (pk.length === 0) continue;
    const key = `${tableOf(d)}(${[...new Set(pk)].sort().join(', ')})`;
    out.set(key, key);
  }
  return out;
}

export function scorePrimaryKeys(gold: unknown, generated: unknown): ElementScore {
  return scoreSets(primaryKeyKeys(gold), primaryKeyKeys(generated));
}

// ─── Unique keys (SMQ.10) ────────────────────────────────────────────────────

/** `promotions(promo_code)` for every unique key of every dataset (the primary key excluded). */
export function uniqueKeyKeys(model: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of datasetsOf(model)) {
    const pk = [...new Set((d.primary_key ?? []).map(col))].sort().join(', ');
    for (const uk of d.unique_keys ?? []) {
      const cols = [...new Set((Array.isArray(uk) ? uk : []).map(col).filter(Boolean))].sort();
      if (cols.length === 0 || cols.join(', ') === pk) continue;
      const key = `${tableOf(d)}(${cols.join(', ')})`;
      out.set(key, key);
    }
  }
  return out;
}

export function scoreUniqueKeys(gold: unknown, generated: unknown): ElementScore {
  return scoreSets(uniqueKeyKeys(gold), uniqueKeyKeys(generated));
}

// ─── Time dimensions (SMQ.10) ────────────────────────────────────────────────

/** `orders.order_date` for every field marked `dimension.is_time`. */
export function timeDimensionKeys(model: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of datasetsOf(model)) {
    for (const f of d.fields ?? []) {
      if (!f?.name || f.dimension?.is_time !== true) continue;
      const key = `${tableOf(d)}.${col(f.name)}`;
      out.set(key, key);
    }
  }
  return out;
}

export function scoreTimeDimensions(gold: unknown, generated: unknown): ElementScore {
  return scoreSets(timeDimensionKeys(gold), timeDimensionKeys(generated));
}

// ─── Datatypes (SMQ.10) ──────────────────────────────────────────────────────

/** Reference column types: `table.column` (lower case) → the warehouse type name. */
export type ColumnTypeMap = Map<string, string>;

/**
 * The type family of a column type name, so that the spellings of one type
 * on different engines and drivers compare equal (`INTEGER`, `int4`,
 * `bigint` → `integer`; `VARCHAR`, `character varying`, `text` → `text`;
 * `NUMERIC(10, 2)`, `decimal` → `decimal`). Unknown names keep their base
 * name, lower case.
 */
export function typeFamily(type: unknown): string | null {
  if (typeof type !== 'string' || type.trim() === '') return null;
  const t = type.trim().toLowerCase().replace(/\(.*\)/, '').replace(/\s+/g, ' ').trim();
  if (/^(int|integer|int2|int4|int8|smallint|bigint|tinyint|mediumint|hugeint|serial|bigserial|smallserial|long|short|byte)$/.test(t)) return 'integer';
  if (/^(numeric|decimal|number|money|dec|fixed)$/.test(t)) return 'decimal';
  if (/^(real|float|float4|float8|double|double precision|binary_float|binary_double)$/.test(t)) return 'float';
  if (/^(varchar|character varying|text|char|character|bpchar|string|nvarchar|nchar|ntext|clob|varchar2|nvarchar2|citext|name|uuid)$/.test(t)) return 'text';
  if (/^(bool|boolean|bit)$/.test(t)) return 'boolean';
  if (t === 'date') return 'date';
  if (/^(timestamp|timestamptz|datetime|datetime2|smalldatetime|timestamp with(out)? time zone|timestamp_ntz|timestamp_ltz|timestamp_tz)$/.test(t)) return 'timestamp';
  if (/^(time|timetz|time with(out)? time zone)$/.test(t)) return 'time';
  return t.split(' ')[0];
}

/**
 * The column types of `CREATE TABLE` statements (the suite's `schema.sql`):
 * `table.column` → type name, lower case. Constraint lines (`PRIMARY KEY (…)`,
 * `FOREIGN KEY`, `UNIQUE (…)`, `CONSTRAINT`, `CHECK`) are skipped. Pure.
 */
export function parseSchemaColumnTypes(sql: string): ColumnTypeMap {
  const out: ColumnTypeMap = new Map();
  const text = String(sql ?? '').replace(/--[^\n]*/g, '');
  const create = /create\s+table\s+(?:if\s+not\s+exists\s+)?([\w."]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = create.exec(text)) !== null) {
    const table = stripQuotes(m[1].split('.').pop() ?? '').toLowerCase();
    // The body up to the matching close parenthesis
    let depth = 1;
    let i = create.lastIndex;
    const start = i;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') depth--;
    }
    const body = text.slice(start, i - 1);
    // Split on top-level commas
    const parts: string[] = [];
    let cur = '';
    depth = 0;
    for (const ch of body) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(cur);
        cur = '';
      } else cur += ch;
    }
    parts.push(cur);
    for (const raw of parts) {
      const line = raw.trim();
      if (!line || /^(primary\s+key|foreign\s+key|unique|constraint|check|exclude)\b/i.test(line)) continue;
      const cm = /^("(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s+([A-Za-z][\w ]*?(?:\([^)]*\))?)(?=\s+(?:not|null|primary|references|unique|default|check|constraint|generated)\b|\s*$)/i.exec(line);
      if (!cm) continue;
      out.set(`${table}.${stripQuotes(cm[1]).toLowerCase()}`, cm[2].trim().toLowerCase());
    }
  }
  return out;
}

/** Recorded column types of a model: `table.column` → type, from each field's Knecta `data_type`. */
export function recordedColumnTypes(model: unknown): ColumnTypeMap {
  const out: ColumnTypeMap = new Map();
  for (const d of datasetsOf(model)) {
    for (const f of d.fields ?? []) {
      const t = f?.name ? knectaValue(f, 'data_type') : undefined;
      if (typeof t === 'string' && t.trim() !== '') out.set(`${tableOf(d)}.${col(f.name)}`, t);
    }
  }
  return out;
}

/**
 * Datatype accuracy of the generated model. The reference is the gold
 * model's recorded types when it records any, else `schemaTypes` (the suite
 * schema). Inconclusive (never a pass) without a reference, or when the
 * generated model records no type at all.
 */
export function scoreDatatypes(gold: unknown, generated: unknown, schemaTypes?: ColumnTypeMap | null): DatatypeScore {
  const goldTypes = recordedColumnTypes(gold);
  const reference: DatatypeScore['reference'] = goldTypes.size > 0 ? 'gold' : schemaTypes && schemaTypes.size > 0 ? 'schema' : 'none';
  const refTypes = reference === 'gold' ? goldTypes : reference === 'schema' ? schemaTypes! : new Map<string, string>();
  const empty = { compared: 0, correct: 0, accuracy: null, mismatches: [], missingType: [], unreferenced: 0 };
  if (reference === 'none') return { status: 'inconclusive', reason: 'no_reference_types', reference, ...empty };
  const genTypes = recordedColumnTypes(generated);
  if (genTypes.size === 0) return { status: 'inconclusive', reason: 'generated_model_has_no_data_types', reference, ...empty };
  let compared = 0;
  let correct = 0;
  let unreferenced = 0;
  const mismatches: string[] = [];
  const missingType: string[] = [];
  for (const d of datasetsOf(generated)) {
    for (const f of d.fields ?? []) {
      if (!f?.name) continue;
      const key = `${tableOf(d)}.${col(f.name)}`;
      const ref = refTypes.get(key);
      if (ref === undefined) {
        unreferenced++;
        continue;
      }
      compared++;
      const got = genTypes.get(key);
      if (got === undefined) missingType.push(key);
      else if (typeFamily(got) === typeFamily(ref)) correct++;
      else mismatches.push(`${key}: ${typeFamily(got)} → ${typeFamily(ref)}`);
    }
  }
  return {
    status: 'scored',
    reference,
    compared,
    correct,
    accuracy: compared > 0 ? round4(correct / compared) : null,
    mismatches: mismatches.sort().slice(0, 50),
    missingType: missingType.sort().slice(0, 50),
    unreferenced,
  };
}

// ─── Rejected proposals (SMQ.10) ─────────────────────────────────────────────

/** An element row (SMQ.5), only the columns the count needs. */
export interface ElementRow {
  kind: string;
  inModel: boolean;
  reasonCode: string | null;
}

/** Rejected proposals (rows outside the document) per kind and reason code; `null` rows → total null. */
export function countRejectedByReason(elements: readonly ElementRow[] | null | undefined): RejectedProposalsScore {
  if (!elements) return { total: null, byKind: {} };
  const byKind: Record<string, Record<string, number>> = {};
  let total = 0;
  for (const e of elements) {
    if (e.inModel) continue;
    total++;
    const code = e.reasonCode || 'unspecified';
    byKind[e.kind] ??= {};
    byKind[e.kind][code] = (byKind[e.kind][code] ?? 0) + 1;
  }
  return { total, byKind };
}

// ─── Metrics ─────────────────────────────────────────────────────────────────

const SQL_WORDS = new Set(
  (
    'select from where and or not case when then else end as is null in like between distinct over partition by order ' +
    'asc desc filter true false interval date timestamp numeric decimal integer int float real double precision text varchar ' +
    'cast nulls first last rows range unbounded preceding following current row'
  ).split(' '),
);

/** The expression a metric is evaluated with: ANSI SQL first, else the first dialect. */
export function metricExpression(metric: Pick<OSIMetric, 'expression'>): string | null {
  const dialects = metric?.expression?.dialects ?? [];
  const pick = dialects.find((d) => d?.dialect === 'ANSI_SQL') ?? dialects[0];
  const text = typeof pick?.expression === 'string' ? pick.expression.trim() : '';
  return text.length > 0 ? text : null;
}

function withoutStrings(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

/** A text in Databricks SQL: in single or double quotes, with backslash escapes. */
const DATABRICKS_TEXT = /('(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*")/;

/**
 * Rewrite the column references of an expression to `<dataset alias>.<column>`
 * and list the datasets they name, in order of appearance. A qualifier is
 * matched on its last part, first against dataset names, then against the
 * table of each dataset's source, so `orders.status`,
 * `knecta_fixture.orders.status` and `db.knecta_fixture.orders.status` all
 * become `orders.status` (the agent writes `schema.table.column`, and
 * PostgreSQL only accepts the alias once a table is aliased). String
 * literals are left as they are; a qualifier that names no dataset is kept.
 * `dialect`: the engine the expression is for, where Databricks differs.
 */
export function rewriteReferences(expression: string, datasets: readonly OSIDataset[], dialect?: string): { expression: string; used: string[] } {
  const byName = new Map(datasets.map((d) => [d.name.toLowerCase(), d]));
  const byTable = new Map<string, OSIDataset>();
  for (const d of datasets) if (!byTable.has(tableOf(d))) byTable.set(tableOf(d), d);
  const used: string[] = [];
  // Backticks quote a name in Databricks SQL and stand in no expression of the other engines
  const part = '(?:"(?:[^"]|"")+"|`(?:[^`]|``)+`|[A-Za-z_][A-Za-z0-9_$]*)';
  const chain = new RegExp(`${part}(?:\\s*\\.\\s*${part})+`, 'g');
  const rewritten = expression
    .split(dialect === 'databricks' ? DATABRICKS_TEXT : /('(?:[^']|'')*')/)
    .map((segment, i) => {
      if (i % 2 === 1) return segment; // a string literal
      return segment.replace(chain, (match) => {
        const parts = match.split(/\s*\.\s*/);
        const column = parts[parts.length - 1];
        const qualifier = stripQuotes(parts[parts.length - 2]).toLowerCase();
        const d = byName.get(qualifier) ?? byTable.get(qualifier);
        if (!d) return match;
        if (!used.includes(d.name)) used.push(d.name);
        return `${ident(d.name, dialect)}.${column}`;
      });
    })
    .join('');
  return { expression: rewritten, used };
}

/** Dataset names the expression qualifies a column with, in order of appearance. */
export function referencedDatasets(expression: string, datasets: readonly OSIDataset[]): string[] {
  return rewriteReferences(expression, datasets).used;
}

/** Bare column names an unqualified expression uses (not functions, keywords or literals). */
function bareIdentifiers(expression: string): string[] {
  const text = withoutStrings(expression);
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b(\s*\()?/g)) {
    if (m[2]) continue; // a function call
    const w = m[1].toLowerCase();
    if (!SQL_WORDS.has(w)) out.add(w);
  }
  return [...out];
}

function fieldNames(d: OSIDataset): Set<string> {
  return new Set([...(d.fields ?? []).map((f) => f?.name?.toLowerCase()), ...(d.primary_key ?? []).map(col)].filter(Boolean) as string[]);
}

function ident(name: string, dialect?: string): string {
  if (/^[a-z_][a-z0-9_]*$/.test(name)) return name;
  return dialect === 'databricks' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}

/** A value as a text literal. Databricks reads a backslash in one as an escape, and that is how it writes a quote. */
function textLiteral(value: string, dialect?: string): string {
  return dialect === 'databricks' ? `'${value.replace(/[\\']/g, '\\$&')}'` : `'${value.replace(/'/g, "''")}'`;
}

/** `schema.table` of a dataset source (last two parts; with its catalog in Databricks), each part quoted when needed. */
function sourceRef(d: OSIDataset, dialect?: string): string {
  return (sourceNames(d.source) ?? [d.name]).slice(dialect === 'databricks' ? -3 : -2).map((name) => ident(name, dialect)).join('.');
}

export type MetricSql = { sql: string } | { error: string };

export interface MetricSqlOptions {
  /**
   * What stands after FROM for a dataset, without an alias (#673): the query
   * of a query dataset in brackets. Null or absent: the dataset is named by
   * the table of its `source`. A query dataset without it is an error
   * (`query_dataset`): its name is never taken for a table.
   */
  relationOf?: (dataset: OSIDataset) => string | null;
}

/** A SELECT over one row per value of `dataset.column`, rows without a value left out. */
export interface MetricByGroup {
  /** Joined to the datasets of the metric when it is not one of them. */
  dataset: string;
  column: string;
  /** Aggregate expressions over the datasets of the metric, computed per group as `v1`, `v2`, ... */
  expressions: readonly string[];
  /** What is selected over the groups; names `v1`, `v2`, ... only. */
  select: string;
}

/**
 * The SELECT that evaluates `metric` in `model`: its datasets joined along
 * that model's relationships (the shortest connection, inner joins), the
 * expression as the only column; with `byGroup` (#883), what it selects over
 * the values of one column instead. An error when the datasets cannot be found
 * or connected.
 */
export function buildMetricSql(
  model: unknown,
  metric: OSIMetric,
  options: MetricSqlOptions = {},
  byGroup?: MetricByGroup,
  /** The engine the statement runs on, where it writes names, tables or texts in its own way (Databricks). So in the builders below. */
  dialect?: string,
): MetricSql {
  const parts = metricFrom(model, metric, options, byGroup, dialect);
  if ('error' in parts) return parts;
  const { from, datasets, expression } = parts;
  if (byGroup) {
    const column = `${ident(byGroup.dataset, dialect)}.${ident(byGroup.column, dialect)}`;
    const values = byGroup.expressions.map((e, i) => `(${rewriteReferences(e, datasets, dialect).expression}) AS v${i + 1}`);
    return { sql: `SELECT ${byGroup.select} FROM (SELECT ${values.join(', ')} FROM ${from} WHERE ${column} IS NOT NULL GROUP BY ${column}) AS metric_groups` };
  }
  return { sql: `SELECT (${expression}) AS metric_value FROM ${from}` };
}

/**
 * The SELECT of one row that tells whether the joins of `metric` repeat rows
 * (#1345): for each of `measured` (names of its datasets), the rows of that
 * dataset once the others are joined to it along the joins the metric is
 * evaluated on, and then its own rows. The joins of this count are left joins
 * from the measured dataset, so a row without a match stays: the first number
 * is larger than the second exactly when a row is repeated, however many rows
 * the inner joins of the metric drop.
 */
export function buildFanOutSql(model: unknown, metric: OSIMetric, measured: readonly string[], options: MetricSqlOptions = {}, dialect?: string): MetricSql {
  const parts = metricFrom(model, metric, options, undefined, dialect);
  if ('error' in parts) return parts;
  if (measured.some((d) => !parts.relations.has(d))) return { error: 'measured_dataset_not_joined' };
  const relation = (name: string) => `${parts.relations.get(name)} AS ${ident(name, dialect)}`;
  const counts = measured.flatMap((start, i) => {
    let from = relation(start);
    const joined = new Set([start]);
    const left = [...parts.joins];
    // The joins form a tree, so from any of its datasets one of them always reaches a new one
    while (left.length > 0) {
      const at = left.findIndex((j) => joined.has(j.rel.from) !== joined.has(j.rel.to));
      if (at < 0) break;
      const [{ rel, on }] = left.splice(at, 1);
      const next = joined.has(rel.from) ? rel.to : rel.from;
      joined.add(next);
      from += ` LEFT JOIN ${relation(next)} ON ${on}`;
    }
    return [`(SELECT COUNT(*) FROM ${from}) AS joined_${i + 1}`, `(SELECT COUNT(*) FROM ${relation(start)}) AS measured_${i + 1}`];
  });
  return { sql: `SELECT ${counts.join(', ')}` };
}

/** A text value a metric compares a column with; `wrappers` are functions around the column, outermost first. */
export interface ColumnValue {
  dataset: string;
  column: string;
  wrappers: readonly string[];
  value: string;
}

/** The SELECT of one row that counts, for each value, the rows of its dataset that hold it (#1345). */
export function buildFilterValuesSql(model: unknown, values: readonly ColumnValue[], dialect?: string): MetricSql {
  const byName = new Map(datasetsOf(model).map((d) => [d.name, d]));
  const counts: string[] = [];
  for (const [i, v] of values.entries()) {
    const dataset = byName.get(v.dataset);
    if (!dataset || isQueryDataset(dataset)) return { error: `not_a_table: ${v.dataset}` };
    const column = v.wrappers.reduceRight((inner, fn) => `${fn.toUpperCase()}(${inner})`, ident(v.column, dialect));
    counts.push(`(SELECT COUNT(*) FROM ${sourceRef(dataset, dialect)} WHERE ${column} = ${textLiteral(v.value, dialect)}) AS value_${i + 1}`);
  }
  return counts.length > 0 ? { sql: `SELECT ${counts.join(', ')}` } : { error: 'no_values' };
}

interface MetricFrom {
  /** What stands after FROM: the datasets of the metric, joined. */
  from: string;
  /** What each of them is read from, by its name. */
  relations: Map<string, string>;
  /** The joins of `from`: a tree over its datasets. */
  joins: Array<{ rel: OSIRelationship; on: string }>;
  datasets: OSIDataset[];
  /** The formula with the names of the datasets as aliases. */
  expression: string;
}

function metricFrom(model: unknown, metric: OSIMetric, options: MetricSqlOptions, byGroup?: MetricByGroup, dialect?: string): MetricFrom | { error: string } {
  const original = metricExpression(metric);
  if (!original) return { error: 'no_expression' };
  if (original.includes(';')) return { error: 'not_a_single_expression' };
  const defs = definitions(model);
  const datasets = datasetsOf(model);
  const relationships = defs.flatMap((d) => (d.relationships ?? []) as OSIRelationship[]).filter((r) => r?.from && r?.to);
  const rewritten = rewriteReferences(original, datasets, dialect);
  const expression = rewritten.expression;
  let used = rewritten.used;
  if (used.length === 0) {
    const ids = bareIdentifiers(expression);
    const candidates = ids.length > 0 ? datasets.filter((d) => ids.every((i) => fieldNames(d).has(i))) : [];
    if (candidates.length !== 1) return { error: candidates.length === 0 ? 'no_dataset_reference' : 'ambiguous_dataset' };
    used = [candidates[0].name];
  }
  const byName = new Map(datasets.map((d) => [d.name, d]));
  if (byGroup && !used.includes(byGroup.dataset)) {
    if (!byName.has(byGroup.dataset)) return { error: 'unknown_group_dataset' };
    used = [...used, byGroup.dataset];
  }
  const name = (id: string) => ident(id, dialect);
  const root = used[0];

  // Breadth-first search over the relationships, undirected
  const prev = new Map<string, { from: string; rel: OSIRelationship }>();
  const seen = new Set([root]);
  const queue = [root];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const r of relationships) {
      const next = r.from === cur ? r.to : r.to === cur ? r.from : null;
      if (!next || seen.has(next) || !byName.has(next)) continue;
      seen.add(next);
      prev.set(next, { from: cur, rel: r });
      queue.push(next);
    }
  }
  const joins: Array<{ name: string; rel: OSIRelationship }> = [];
  const inTree = new Set([root]);
  for (const target of used.slice(1)) {
    if (!seen.has(target)) return { error: `datasets_not_connected: ${root} and ${target}` };
    const path: Array<{ name: string; rel: OSIRelationship }> = [];
    let node = target;
    while (!inTree.has(node)) {
      const step = prev.get(node)!;
      path.unshift({ name: node, rel: step.rel });
      node = step.from;
    }
    for (const p of path) {
      inTree.add(p.name);
      joins.push(p);
    }
  }
  const inTreeDatasets = [root, ...joins.map((j) => j.name)].map((n) => byName.get(n)!);
  const relations = new Map<string, string>();
  for (const d of inTreeDatasets) {
    const relation = options.relationOf?.(d) ?? null;
    if (relation === null && isQueryDataset(d)) return { error: `query_dataset: ${d.name}` };
    relations.set(d.name, relation ?? sourceRef(d, dialect));
  }
  let from = `${relations.get(root)} AS ${name(root)}`;
  const conditions: MetricFrom['joins'] = [];
  for (const j of joins) {
    const on = j.rel.from_columns
      .map((c, i) => `${name(j.rel.from)}.${name(stripQuotes(c))} = ${name(j.rel.to)}.${name(stripQuotes(j.rel.to_columns[i] ?? ''))}`)
      .join(' AND ');
    if (!on) return { error: `relationship_without_columns: ${j.rel.name}` };
    from += ` JOIN ${relations.get(j.name)} AS ${name(j.name)} ON ${on}`;
    conditions.push({ rel: j.rel, on });
  }
  return { from, relations, joins: conditions, datasets, expression };
}

/**
 * A result as a comparable string: numbers (and numeric strings) to six
 * significant digits, so `12.5`, `'12.50'` and `12.500000001` are equal;
 * null as `null`; anything else as text.
 */
export function normaliseMetricValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return normaliseMetricValue(Number(value));
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (Number.isFinite(num)) {
    if (num === 0) return '0';
    return String(Number(num.toPrecision(6)));
  }
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

interface Evaluated {
  name: string;
  value?: string;
  error?: string;
}

/** The metrics of a model, first of each name. */
function metricsOf(model: unknown): OSIMetric[] {
  const out: OSIMetric[] = [];
  const seen = new Set<string>();
  for (const def of definitions(model)) {
    for (const m of (def.metrics ?? []) as OSIMetric[]) {
      if (!m?.name || seen.has(m.name)) continue;
      seen.add(m.name);
      out.push(m);
    }
  }
  return out;
}

async function evaluateAll(model: unknown, run: MetricQueryRunner): Promise<Evaluated[]> {
  const out: Evaluated[] = [];
  for (const m of metricsOf(model)) {
    const built = buildMetricSql(model, m);
    if ('error' in built) {
      out.push({ name: m.name, error: built.error });
      continue;
    }
    try {
      out.push({ name: m.name, value: normaliseMetricValue(await run(built.sql)) });
    } catch (error) {
      out.push({ name: m.name, error: `query_failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) });
    }
  }
  return out;
}

/** A column reference resolved to `table.column` of a dataset of the model, else null. */
function columnResolver(model: unknown): (parts: string[]) => string | null {
  const datasets = datasetsOf(model);
  const byName = new Map(datasets.map((d) => [d.name.toLowerCase(), d]));
  const byTable = new Map<string, OSIDataset>();
  for (const d of datasets) if (!byTable.has(tableOf(d))) byTable.set(tableOf(d), d);
  return (parts: string[]) => {
    const column = col(parts[parts.length - 1] ?? '');
    if (parts.length >= 2) {
      const q = col(parts[parts.length - 2]);
      const d = byName.get(q) ?? byTable.get(q);
      return d ? `${tableOf(d)}.${column}` : null;
    }
    const owners = datasets.filter((d) => fieldNames(d).has(column));
    return owners.length === 1 ? `${tableOf(owners[0])}.${column}` : null;
  };
}

/**
 * The structural key of a metric (SMQ.10): its expression parsed and
 * normalised (`metric-expression.ts`, the same normal form as SMQ.8's
 * duplicate check), every column as `table.column`. Used when no warehouse
 * can evaluate metrics. An error when the expression does not parse.
 */
export function structuralMetricKey(model: unknown, metric: OSIMetric): { key: string } | { error: string } {
  const text = metricExpression(metric);
  if (!text) return { error: 'no_expression' };
  const parsed = tryParseMetricExpression(text);
  if ('error' in parsed) return { error: `parse_error: ${parsed.error}` };
  const resolve = columnResolver(model);
  return { key: normaliseMetricAst(parsed.ast, (parts) => resolve(parts) ?? parts.map(col).join('.')) };
}

function evaluateStructural(model: unknown): Evaluated[] {
  return metricsOf(model).map((m) => {
    const r = structuralMetricKey(model, m);
    return 'error' in r ? { name: m.name, error: r.error } : { name: m.name, value: r.key };
  });
}

const DEFAULT_AGGREGATION_FUNCTIONS = new Set(['sum', 'avg', 'count']);

function unwrapCast(n: MetricAst): MetricAst {
  return n.t === 'cast' ? unwrapCast(n.e) : n;
}

/**
 * The default aggregation a plain single-column aggregate stands for
 * (SMQ.10), in the vocabulary SMQ.8 records on a field (`sum`, `avg`,
 * `count_distinct`): `SUM(order_items.line_total)` →
 * `{ field: 'order_items.line_total', aggregation: 'sum' }`. Null for any
 * other expression (a ratio, a filter, a CASE, `MIN`, `MAX`, a plain `COUNT`).
 */
export function plainAggregateOf(model: unknown, metric: OSIMetric): { field: string; aggregation: string } | null {
  const text = metricExpression(metric);
  if (!text) return null;
  const parsed = tryParseMetricExpression(text);
  if ('error' in parsed) return null;
  const top = unwrapCast(parsed.ast);
  if (top.t !== 'fn' || !AGGREGATE_FUNCTIONS.has(top.name) || !DEFAULT_AGGREGATION_FUNCTIONS.has(top.name)) return null;
  if (top.filter || top.args.length !== 1) return null;
  if (top.name === 'count' && !top.distinct) return null;
  const arg = unwrapCast(top.args[0]);
  if (arg.t !== 'col') return null;
  const field = columnResolver(model)(arg.parts);
  if (!field) return null;
  return { field, aggregation: top.name === 'count' ? 'count_distinct' : top.name };
}

/** Default aggregations a model records on its fields: `table.column` → aggregation (lower case). */
export function defaultAggregations(model: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of datasetsOf(model)) {
    for (const f of d.fields ?? []) {
      const agg = f?.name ? knectaValue(f, 'default_aggregation') : undefined;
      if (typeof agg === 'string' && agg.trim() !== '') out.set(`${tableOf(d)}.${col(f.name)}`, agg.trim().toLowerCase());
    }
  }
  return out;
}

/**
 * Match generated metrics to gold ones (one to one; a same-name candidate is
 * preferred when several share a result). With a runner, on the evaluated
 * result of each metric on the suite data; with `run` null (no warehouse),
 * on the normalised expression (`basis: 'structural'`). Then (SMQ.10) a
 * gold plain single-column aggregate still unmatched counts as matched when
 * the generated model records the same default aggregation on that column:
 * SMQ.8 keeps those out of the metric list by design.
 *
 * Precision (the headline) = kept metrics matched to a gold metric by value
 * (or structure) / kept metrics; a default-aggregation match adds to recall
 * only, because it is not a kept metric.
 */
export async function scoreMetrics(gold: unknown, generated: unknown, run: MetricQueryRunner | null): Promise<MetricScore> {
  const basis: MetricScore['basis'] = run ? 'value' : 'structural';
  const goldEval = run ? await evaluateAll(gold, run) : evaluateStructural(gold);
  const genEval = run ? await evaluateAll(generated, run) : evaluateStructural(generated);
  const unevaluated: MetricScore['unevaluated'] = [
    ...goldEval.filter((g) => g.error).map((g) => ({ side: 'gold' as const, name: g.name, reason: g.error! })),
    ...genEval.filter((g) => g.error).map((g) => ({ side: 'generated' as const, name: g.name, reason: g.error! })),
  ];
  const goldFailed = goldEval.filter((g) => g.error);
  if (goldFailed.length > 0) {
    return {
      status: 'inconclusive',
      reason: `gold_metric_not_evaluated: ${goldFailed.map((g) => g.name).join(', ')}`.slice(0, 500),
      basis,
      gold: goldEval.length,
      generated: genEval.length,
      matched: 0,
      precision: null,
      recall: null,
      f1: null,
      missed: [],
      extra: [],
      unevaluated,
      pairs: [],
      matchedViaDefaultAggregation: [],
    };
  }
  const free = new Set(genEval.filter((g) => !g.error).map((g) => g.name));
  const valueOf = new Map(genEval.map((g) => [g.name, g.value]));
  const pairs: MetricScore['pairs'] = [];
  const unmatched: string[] = [];
  for (const g of goldEval) {
    const candidates = [...free].filter((name) => valueOf.get(name) === g.value);
    const pick = candidates.find((c) => c.toLowerCase() === g.name.toLowerCase()) ?? candidates[0];
    if (pick) {
      free.delete(pick);
      pairs.push({ gold: g.name, generated: pick });
    } else {
      unmatched.push(g.name);
    }
  }
  // SMQ.10: gold plain aggregates against the generated default aggregations
  const goldMetrics = new Map(metricsOf(gold).map((m) => [m.name, m]));
  const recorded = defaultAggregations(generated);
  const viaDefault: NonNullable<MetricScore['matchedViaDefaultAggregation']> = [];
  const missed: string[] = [];
  for (const name of unmatched) {
    const plain = plainAggregateOf(gold, goldMetrics.get(name)!);
    if (plain && recorded.get(plain.field) === plain.aggregation) viaDefault.push({ gold: name, ...plain });
    else missed.push(name);
  }
  const matchedGenerated = new Set(pairs.map((p) => p.generated));
  const matched = pairs.length + viaDefault.length;
  const counts = prf(goldEval.length, genEval.length, matched);
  // Precision counts kept metrics only (pairs), never a default aggregation
  const precision = genEval.length > 0 ? round4(pairs.length / genEval.length) : counts.precision;
  const p = precision ?? 0;
  const r = counts.recall ?? 0;
  const f1 = goldEval.length === 0 && genEval.length === 0 ? 1 : p + r > 0 ? round4((2 * p * r) / (p + r)) : 0;
  return {
    status: 'scored',
    basis,
    gold: goldEval.length,
    generated: genEval.length,
    matched,
    precision,
    recall: counts.recall,
    f1,
    missed: missed.sort(),
    extra: genEval.filter((g) => !matchedGenerated.has(g.name)).map((g) => g.name).sort(),
    unevaluated,
    pairs,
    matchedViaDefaultAggregation: viaDefault,
  };
}

export interface ScoreOptions {
  /** Reference column types (the suite schema) for datatype accuracy, when gold records none. */
  schemaTypes?: ColumnTypeMap | null;
  /** Element rows of the generated model (SMQ.5) for the rejected-proposal counts. */
  elements?: readonly ElementRow[] | null;
}

/**
 * Every score. `run` evaluates metric SQL on the suite's read-only
 * connection; null scores metrics structurally (no warehouse).
 */
export async function scoreSemanticModel(
  gold: unknown,
  generated: unknown,
  run: MetricQueryRunner | null,
  options: ScoreOptions = {},
): Promise<SemanticModelScore> {
  return {
    relationships: scoreRelationships(gold, generated),
    primaryKeys: scorePrimaryKeys(gold, generated),
    metrics: await scoreMetrics(gold, generated, run),
    uniqueKeys: scoreUniqueKeys(gold, generated),
    timeDimensions: scoreTimeDimensions(gold, generated),
    datatypes: scoreDatatypes(gold, generated, options.schemaTypes ?? null),
    rejected: countRejectedByReason(options.elements ?? null),
  };
}

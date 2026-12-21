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
 * The score holds table, column, dataset and metric names, counts and
 * reasons: never a metric value or any other warehouse value.
 */
import type { OSIDataset, OSIMetric, OSIRelationship, OSISemanticModel } from '../../semantic-models/agent/osi/types';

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
}

export interface SemanticModelScore {
  relationships: ElementScore;
  primaryKeys: ElementScore;
  metrics: MetricScore;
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
  const parts = (dataset.source || dataset.name || '').split('.').map(stripQuotes).filter(Boolean);
  return (parts[parts.length - 1] ?? dataset.name ?? '').toLowerCase();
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

/**
 * Rewrite the column references of an expression to `<dataset alias>.<column>`
 * and list the datasets they name, in order of appearance. A qualifier is
 * matched on its last part, first against dataset names, then against the
 * table of each dataset's source, so `orders.status`,
 * `knecta_fixture.orders.status` and `db.knecta_fixture.orders.status` all
 * become `orders.status` (the agent writes `schema.table.column`, and
 * PostgreSQL only accepts the alias once a table is aliased). String
 * literals are left as they are; a qualifier that names no dataset is kept.
 */
export function rewriteReferences(expression: string, datasets: readonly OSIDataset[]): { expression: string; used: string[] } {
  const byName = new Map(datasets.map((d) => [d.name.toLowerCase(), d]));
  const byTable = new Map<string, OSIDataset>();
  for (const d of datasets) if (!byTable.has(tableOf(d))) byTable.set(tableOf(d), d);
  const used: string[] = [];
  const part = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
  const chain = new RegExp(`${part}(?:\\s*\\.\\s*${part})+`, 'g');
  const rewritten = expression
    .split(/('(?:[^']|'')*')/)
    .map((segment, i) => {
      if (i % 2 === 1) return segment; // a string literal
      return segment.replace(chain, (match) => {
        const parts = match.split(/\s*\.\s*/);
        const column = parts[parts.length - 1];
        const qualifier = stripQuotes(parts[parts.length - 2]).toLowerCase();
        const d = byName.get(qualifier) ?? byTable.get(qualifier);
        if (!d) return match;
        if (!used.includes(d.name)) used.push(d.name);
        return `${ident(d.name)}.${column}`;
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

function ident(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** `schema.table` of a dataset source (last two parts), each part quoted when needed. */
function sourceRef(d: OSIDataset): string {
  const parts = (d.source || d.name).split('.').map(stripQuotes).filter(Boolean);
  return parts.slice(-2).map(ident).join('.');
}

export type MetricSql = { sql: string } | { error: string };

/**
 * The SELECT that evaluates `metric` in `model`: its datasets joined along
 * that model's relationships (the shortest connection, inner joins), the
 * expression as the only column. An error when the datasets cannot be found
 * or connected.
 */
export function buildMetricSql(model: unknown, metric: OSIMetric): MetricSql {
  const original = metricExpression(metric);
  if (!original) return { error: 'no_expression' };
  if (original.includes(';')) return { error: 'not_a_single_expression' };
  const defs = definitions(model);
  const datasets = datasetsOf(model);
  const relationships = defs.flatMap((d) => (d.relationships ?? []) as OSIRelationship[]).filter((r) => r?.from && r?.to);
  const rewritten = rewriteReferences(original, datasets);
  const expression = rewritten.expression;
  let used = rewritten.used;
  if (used.length === 0) {
    const ids = bareIdentifiers(expression);
    const candidates = ids.length > 0 ? datasets.filter((d) => ids.every((i) => fieldNames(d).has(i))) : [];
    if (candidates.length !== 1) return { error: candidates.length === 0 ? 'no_dataset_reference' : 'ambiguous_dataset' };
    used = [candidates[0].name];
  }
  const byName = new Map(datasets.map((d) => [d.name, d]));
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
  let from = `${sourceRef(byName.get(root)!)} AS ${ident(root)}`;
  for (const j of joins) {
    const on = j.rel.from_columns
      .map((c, i) => `${ident(j.rel.from)}.${ident(stripQuotes(c))} = ${ident(j.rel.to)}.${ident(stripQuotes(j.rel.to_columns[i] ?? ''))}`)
      .join(' AND ');
    if (!on) return { error: `relationship_without_columns: ${j.rel.name}` };
    from += ` JOIN ${sourceRef(byName.get(j.name)!)} AS ${ident(j.name)} ON ${on}`;
  }
  return { sql: `SELECT (${expression}) AS metric_value FROM ${from}` };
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

async function evaluateAll(model: unknown, run: MetricQueryRunner): Promise<Evaluated[]> {
  const out: Evaluated[] = [];
  const seen = new Set<string>();
  for (const def of definitions(model)) {
    for (const m of (def.metrics ?? []) as OSIMetric[]) {
      if (!m?.name || seen.has(m.name)) continue;
      seen.add(m.name);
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
  }
  return out;
}

/**
 * Match generated metrics to gold ones on their evaluated result (one to
 * one; a same-name candidate is preferred when several share a result).
 */
export async function scoreMetrics(gold: unknown, generated: unknown, run: MetricQueryRunner): Promise<MetricScore> {
  const goldEval = await evaluateAll(gold, run);
  const genEval = await evaluateAll(generated, run);
  const unevaluated: MetricScore['unevaluated'] = [
    ...goldEval.filter((g) => g.error).map((g) => ({ side: 'gold' as const, name: g.name, reason: g.error! })),
    ...genEval.filter((g) => g.error).map((g) => ({ side: 'generated' as const, name: g.name, reason: g.error! })),
  ];
  const goldFailed = goldEval.filter((g) => g.error);
  if (goldFailed.length > 0) {
    return {
      status: 'inconclusive',
      reason: `gold_metric_not_evaluated: ${goldFailed.map((g) => g.name).join(', ')}`.slice(0, 500),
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
    };
  }
  const free = new Set(genEval.filter((g) => !g.error).map((g) => g.name));
  const valueOf = new Map(genEval.map((g) => [g.name, g.value]));
  const pairs: MetricScore['pairs'] = [];
  const missed: string[] = [];
  for (const g of goldEval) {
    const candidates = [...free].filter((name) => valueOf.get(name) === g.value);
    const pick = candidates.find((c) => c.toLowerCase() === g.name.toLowerCase()) ?? candidates[0];
    if (pick) {
      free.delete(pick);
      pairs.push({ gold: g.name, generated: pick });
    } else {
      missed.push(g.name);
    }
  }
  const matchedGenerated = new Set(pairs.map((p) => p.generated));
  return {
    status: 'scored',
    gold: goldEval.length,
    generated: genEval.length,
    matched: pairs.length,
    ...prf(goldEval.length, genEval.length, pairs.length),
    missed: missed.sort(),
    extra: genEval.filter((g) => !matchedGenerated.has(g.name)).map((g) => g.name).sort(),
    unevaluated,
    pairs,
  };
}

/** All three scores. `run` evaluates metric SQL on the suite's read-only connection. */
export async function scoreSemanticModel(gold: unknown, generated: unknown, run: MetricQueryRunner): Promise<SemanticModelScore> {
  return {
    relationships: scoreRelationships(gold, generated),
    primaryKeys: scorePrimaryKeys(gold, generated),
    metrics: await scoreMetrics(gold, generated, run),
  };
}

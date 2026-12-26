/**
 * Finds a ratio that is empty for a group that has rows, because no row of the
 * group meets the condition of its numerator (#883). Pure: it only prepares
 * what `metric-dry-runs.ts` runs and reads its counts.
 *
 * `SUM(CASE WHEN c THEN x END) / NULLIF(d, 0)` is null, not 0, for a group in
 * which no row meets `c`. What counts is narrow on purpose, since a null is
 * often right:
 *
 * - Only a conditional SUM in the numerator of a division. AVG, MIN and MAX of
 *   nothing have no value, and COUNT is never null.
 * - The group must have no row that meets the condition. A sum over rows that
 *   meet it and have no value is missing data, not 0.
 * - The formula must give a value once that sum is 0, so a group whose
 *   denominator is 0 or empty does not count.
 * - The dimension must have a group in which some rows meet the condition and
 *   some do not. Otherwise it only repeats the condition (return reason, for a
 *   share of returns), and an empty group says nothing.
 */
import type { OSIDataset } from '../../../../semantic-models/agent/osi/types';
import { knectaValue } from '../../../../semantic-models/agent/osi/knecta-extensions';
import { resolvedColumns, type MetricCheckContext } from '../../../../semantic-models/agent/metrics/metric-checks';
import { childrenOf, isAggregate, parseMetricWithSpans, type MetricAst, type TextSpan } from '../../../../semantic-models/agent/metrics/metric-expression';
import { portableMetricExpression } from '../../../../semantic-models/agent/metrics/portable-expression';
import { documentDatasets } from '../../../../semantic-models/elements/relationship-recheck';
import { sourceColumnOf } from '../../../../semantic-models/elements/source-columns';
import type { ValueIndexFieldStat } from '../ontology-checks';

/** Most dimensions one metric is tested by: one statement each. */
export const MAX_DIMENSIONS = 3;
/** Most values a field may have to be one. */
export const MAX_GROUPS = 100;

export interface GroupTest {
  /** The portable form of the formula. */
  expression: string;
  /** Per group: the formula, the formula with 0 for a sum that no row is in, and 1 when every such sum has some rows but not all. */
  expressions: [string, string, string];
}

/** Counts only: groups, groups that are empty for this reason, groups that show the condition varies inside a group. */
export const groupTestSelect = 'COUNT(*) AS n1, SUM(CASE WHEN v1 IS NULL AND v2 IS NOT NULL THEN 1 ELSE 0 END) AS n2, SUM(v3) AS n3';

export function readGroupCounts(row: readonly unknown[]): { groups: number; emptyGroups: number; comparable: boolean } {
  const [groups, emptyGroups, mixed] = [0, 1, 2].map((i) => {
    const n = Number(row[i] ?? 0);
    return Number.isFinite(n) ? n : 0;
  });
  return { groups, emptyGroups, comparable: mixed > 0 };
}

/** What gives another value than null by itself: a sum inside is not what makes the formula empty. */
const NULL_HANDLERS = new Set(['coalesce', 'ifnull', 'nvl', 'nvl2', 'isnull', 'zeroifnull']);

type Case = Extract<MetricAst, { t: 'case' }>;

/** The CASE of `SUM(CASE WHEN ... THEN ... END)`, when a row that meets no condition adds nothing. */
function conditionOf(n: MetricAst): Case | null {
  if (n.t !== 'fn' || n.name !== 'sum' || n.filter || n.args.length !== 1) return null;
  let arg = n.args[0];
  while (arg.t === 'cast') arg = arg.e;
  if (arg.t !== 'case') return null;
  return !arg.else || (arg.else.t === 'lit' && arg.else.v === 'null') ? arg : null;
}

function collect(n: MetricAst, inNumerator: boolean, out: { sums: { sum: MetricAst; when: Case }[]; divisors: MetricAst[] }): void {
  const aggregate: boolean = isAggregate(n);
  if (aggregate) {
    const when = inNumerator ? conditionOf(n) : null;
    if (when) out.sums.push({ sum: n, when });
    return;
  }
  if (n.t === 'bin' && (n.op === '/' || n.op === '%')) {
    out.divisors.push(n.r);
    collect(n.l, inNumerator || n.op === '/', out);
    // Below the line a null is left alone; its own divisions are still guarded
    collect(n.r, false, { sums: [], divisors: out.divisors });
    return;
  }
  const handled = n.t === 'fn' && NULL_HANDLERS.has(n.name);
  for (const child of childrenOf(n)) collect(child, inNumerator, handled ? { sums: [], divisors: out.divisors } : out);
}

/** The text with each piece replaced; pieces inside another one are not given. */
function replaced(text: string, pieces: readonly { span: TextSpan; by: string }[]): string {
  let out = '';
  let at = 0;
  for (const { span, by } of [...pieces].sort((a, b) => a.span.start - b.span.start)) {
    out += text.slice(at, span.start) + by;
    at = span.end;
  }
  return out + text.slice(at);
}

/** Null when the formula has no numerator that can be empty in this way, or cannot be read. */
export function groupTestOf(formula: string): GroupTest | null {
  const expression = portableMetricExpression(formula);
  let parsed: ReturnType<typeof parseMetricWithSpans>;
  try {
    parsed = parseMetricWithSpans(expression);
  } catch {
    return null;
  }
  const { ast, spans } = parsed;
  const found = { sums: [] as { sum: MetricAst; when: Case }[], divisors: [] as MetricAst[] };
  collect(ast, false, found);
  if (found.sums.length === 0) return null;

  // Both forms divide by NULLIF(divisor, 0): a group with a zero divisor is null in both, where the
  // warehouse would stop the whole statement
  const inserts: { at: number; text: string }[] = [];
  for (const divisor of found.divisors) {
    const { start, end } = spans.get(divisor)!;
    inserts.push({ at: start, text: 'NULLIF(' }, { at: end, text: ', 0)' });
  }
  const withInserts = (all: typeof inserts) => replaced(expression, all.map(({ at, text }) => ({ span: { start: at, end: at }, by: text })));

  const rowsIn = found.sums.map(({ when }) => {
    const { start, end } = spans.get(when)!;
    const shifted = when.whens.map(({ then }) => {
      const s = spans.get(then)!;
      return { span: { start: s.start - start, end: s.end - start }, by: '1' };
    });
    return `COUNT(${replaced(expression.slice(start, end), shifted)})`;
  });
  const zeros = found.sums.flatMap(({ sum }, i) => {
    const { start, end } = spans.get(sum)!;
    return [
      { at: start, text: `(CASE WHEN ${rowsIn[i]} = 0 THEN 0 ELSE ` },
      { at: end, text: ' END)' },
    ];
  });
  const mixed = `CASE WHEN ${rowsIn.map((n) => `${n} > 0 AND ${n} < COUNT(*)`).join(' AND ')} THEN 1 ELSE 0 END`;
  return { expression, expressions: [withInserts(inserts), withInserts([...inserts, ...zeros]), mixed] };
}

export interface TestDimension {
  dataset: string;
  /** The source column. */
  column: string;
  /** `dataset.field`, as a finding names it. */
  name: string;
}

export interface DimensionInput {
  /** The stored document. */
  model: unknown;
  context: MetricCheckContext;
  expression: string;
  fieldStats: readonly ValueIndexFieldStat[];
  /** Whether a dataset beside those of the formula is where the formula runs. */
  reachable: (dataset: string) => boolean;
}

const lc = (s: string) => s.trim().toLowerCase();
const listOf = <T>(v: readonly T[] | undefined | null): readonly T[] => (Array.isArray(v) ? v : []);

/** Fields that only name a row or join two datasets. */
function keysOf(dataset: OSIDataset, { relationships }: MetricCheckContext): Set<string> {
  return new Set(
    [
      ...listOf(dataset.primary_key),
      ...listOf(dataset.unique_keys).flatMap(listOf),
      ...relationships.flatMap((r) => [...(r.from === dataset.name ? r.from_columns : []), ...(r.to === dataset.name ? r.to_columns : [])]),
    ].map(lc),
  );
}

/**
 * The fields to test by, best first: fields the value index counted as having
 * 2 to 100 values, and yes/no fields. Of the datasets of the formula first,
 * then of those one declared many-to-one relationship away. Never a field the
 * formula reads, a key, a computed field or one an administrator keeps out of
 * the value index.
 */
export function testDimensions({ model, context, expression, fieldStats, reachable }: DimensionInput): TestDimension[] {
  const inFormula = resolvedColumns(expression, context);
  if (!inFormula) return [];
  const used = new Set(inFormula);
  const datasets = documentDatasets(model);
  const own = datasets.filter((d) => inFormula.some((c) => c.startsWith(`${lc(d.name)}.`)));
  const ownNames = new Set(own.map((d) => d.name));
  const nextNames = new Set(context.relationships.filter((r) => ownNames.has(r.from) && !ownNames.has(r.to)).map((r) => r.to));
  // A column without a dataset in front could be read from the joined one
  const qualified = !context.defaultDataset || resolvedColumns(expression, { ...context, defaultDataset: undefined }) !== null;
  const next = qualified ? datasets.filter((d) => nextNames.has(d.name) && reachable(d.name)) : [];

  const stats = new Map(fieldStats.map((s) => [`${lc(s.dataset)}.${lc(s.field)}`, s]));
  const candidates = (dataset: OSIDataset) => {
    const keys = keysOf(context.datasets.find((d) => d.name === dataset.name) ?? dataset, context);
    return listOf(dataset.fields).flatMap((field) => {
      const column = sourceColumnOf(field);
      if (!column || keys.has(lc(column)) || used.has(`${lc(dataset.name)}.${lc(column)}`)) return [];
      const stat = stats.get(`${lc(dataset.name)}.${lc(field.name)}`);
      if (stat?.reasonSkipped === 'deny_pattern') return [];
      const yesNo = /^bool(ean)?$/i.test(String(knectaValue(field, 'data_type') ?? '').trim());
      const values = stat?.distinctCount ?? (yesNo ? 2 : 0);
      return values >= 2 && values <= MAX_GROUPS ? [{ dataset: dataset.name, column, name: `${dataset.name}.${field.name}`, values }] : [];
    });
  };
  // More groups are more likely to show an empty one; the name keeps the order the same in every run
  const ranked = (of: readonly OSIDataset[]) => of.flatMap(candidates).sort((a, b) => b.values - a.values || (a.name < b.name ? -1 : 1));
  return [...ranked(own), ...ranked(next)].slice(0, MAX_DIMENSIONS).map(({ dataset, column, name }) => ({ dataset, column, name }));
}

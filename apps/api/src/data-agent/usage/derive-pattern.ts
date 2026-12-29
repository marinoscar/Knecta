import { normalizeSql } from '../../ontologies/verified-queries/verified-query-match';
import { datasetsIn, sqlDialectOf, tableKey, type DatasetTableRef, type SqlDialect } from '../../common/sql/sql-analysis';
import { columnPlaces, datasetOfKey } from './column-places';
import { formulaUses, hasExtraCalculation, type Source } from './extra-calculation';
import { readGrouping, type Grain, type GroupKey, type StatementGrouping } from './read-grouping';
import { list, record, text, texts, type Meta } from './read-metadata';
import type { FieldRole, MetricRole, UsageGap } from './usage-codes';
import type { UsageElement, UsageModelFacts, UsagePattern } from './usage.types';

/**
 * The pattern, its gaps and the elements of a data answer (QU.2, #1053), from
 * its evidence and the parse of its final SQL. Pure. Of a filter only the
 * column and the operator are read.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "The pattern".
 */

/** What `build-evidence.ts` writes for a join that is no declared relationship. */
const UNDECLARED_JOIN = '(not a declared relationship)';
/** What it adds to the operator of a HAVING condition. */
const AFTER_AGGREGATION = '(after aggregation)';
/** The operators that name a period of a date. `IS NULL` or `!=` name none. */
const PERIOD_OPERATORS = new Set(['=', '<', '<=', '>', '>=', 'BETWEEN', 'IN']);
/** The operators that compare a date as a date. */
const DATE_OPERATORS = new Set([...PERIOD_OPERATORS, '!=', 'NOT IN', 'NOT BETWEEN', 'IS', 'IS NOT']);
/** One spelling for the operator that has two. */
const operatorOf = (operator: string): string => operator.replace('<>', '!=');
const SHA256 = /^[0-9a-f]{64}$/;

export interface PatternResult {
  pattern: UsagePattern | null;
  gaps: UsageGap[];
  elements: UsageElement[];
}

export function derivePattern(meta: Meta, statementCount: number, sql: string | null, model: UsageModelFacts | null): PatternResult {
  const gaps = new Set<UsageGap>();
  if (statementCount === 0) gaps.add('no_sql');
  if (statementCount > 1) gaps.add('several_statements');
  if (meta.crossSource) gaps.add('several_connections');

  const evidence = record(meta.evidence);
  const ran = list(meta.executedQueries).length > 0 || list(evidence?.queries).length > 0;
  // A conversational answer: nothing ran, so there is nothing to describe
  if (!ran) return { pattern: null, gaps: [...gaps], elements: [] };
  if (!evidence) return { pattern: null, gaps: [...gaps, 'unreadable'], elements: [] };

  const datasets = sorted(texts(evidence.datasets));
  const metrics = readMetrics(evidence, sql, datasets, model, gaps);
  const relationships = sorted(readJoins(evidence, gaps));
  const fields = new FieldReader(datasets, model, gaps);
  const { sourceKey, grouping } = readFinalStatement(evidence, sql, model);
  // The unit of `DATEADD(month, …)` and the alias of `ORDER BY total` are no columns of the dataset
  const notColumns = [...(grouping?.notColumns ?? [])].map((name) => `.${name}`);
  const columns = texts(evidence.columns).filter((c) => !notColumns.some((name) => c.toLowerCase().endsWith(name)));
  const written = columns.map((c) => fields.read(c));

  const filters = list(evidence.filters)
    .map(record)
    // A declared filter has no column: its text is in `value`, which is never read
    .flatMap((f) => (text(f?.column) !== null && text(f?.operator) !== null ? [{ field: fields.read(f!.column as string), op: operatorOf(f!.operator as string) }] : []));
  if (filters.some((f) => f.op.includes(AFTER_AGGREGATION))) gaps.add('filter_after_aggregation');

  // `LIKE '%-12-%'` on a date is another question than `LIKE '2024%'`
  if (filters.some((f) => fields.isTime(f.field) && !DATE_OPERATORS.has(f.op.replace(AFTER_AGGREGATION, '').trim().toUpperCase()))) gaps.add('sql_not_parsed');

  const grouped = readGroupBy(grouping, datasetsIn(model?.datasets ?? [], sourceKey), fields, gaps);
  if (evidence.source !== 'parsed_sql') gaps.add('sql_not_parsed');
  if (!model) gaps.add('time_fields_unknown');

  const isPeriod = (f: { op: string }) => PERIOD_OPERATORS.has(f.op.toUpperCase());
  const { time, groupBy } = splitTime(grouped, filters.filter(isPeriod).map((f) => f.field), fields, gaps);
  // Ranges of the date of the pattern are its period; every other condition is a filter
  const rowFilters = filters.filter((f) => f.field !== time?.field || !isPeriod(f));

  const pattern: UsagePattern | null =
    datasets.length === 0
      ? null
      : {
          v: 1,
          metrics: sorted(metrics.filter((m) => m.role === 'verbatim').map((m) => m.name)),
          adaptedMetrics: sorted(metrics.flatMap((m) => (m.role === 'adapted' && m.fingerprint ? [m.fingerprint] : []))),
          groupBy: sorted(groupBy),
          filters: sortedFilters(rowFilters),
          time,
          datasets,
          relationships,
        };

  const roles: Array<[string, FieldRole]> = [
    ...grouped.map((g): [string, FieldRole] => [g.field, 'group_by']),
    ...rowFilters.map((f): [string, FieldRole] => [f.field, 'filter']),
    ...written.map((f): [string, FieldRole] => [f, 'other']),
  ];
  const elements: UsageElement[] = [
    ...datasets.map((name) => ({ kind: 'dataset' as const, name, role: '' as const })),
    ...fieldElements(roles, filters.map((f) => f.field), fields),
    ...metrics.map((m) => ({ kind: 'metric' as const, name: m.name, role: m.role })),
    ...list(evidence.concepts).flatMap((c) => {
      const name = text(record(c)?.name);
      return name ? [{ kind: 'concept' as const, name, role: '' as const }] : [];
    }),
    ...relationships.map((name) => ({ kind: 'relationship' as const, name, role: '' as const })),
  ];
  return { pattern, gaps: [...gaps], elements: distinctElements(elements) };
}

// ─── Metrics and joins ───

interface UsedMetric {
  name: string;
  role: MetricRole;
  fingerprint: string | null;
  /** Only compared with the SQL, never returned. */
  expression: string;
}

/**
 * The metrics of the evidence, without one that is only a part of another (an
 * average order value does not also use its revenue) and without one whose
 * formula is not in the SQL as it is written: the evidence compares neither
 * literals nor datasets.
 */
function readMetrics(evidence: Meta, sql: string | null, datasets: string[], model: UsageModelFacts | null, gaps: Set<UsageGap>): UsedMetric[] {
  const named = list(evidence.metrics).flatMap((m): UsedMetric[] => {
    const metric = record(m);
    const name = text(metric?.name);
    if (!metric || !name) return [];
    const fingerprint = typeof metric.fingerprint === 'string' && SHA256.test(metric.fingerprint) ? metric.fingerprint : null;
    // Anything but "verbatim" is not the metric as defined
    return [{ name, role: metric.usage === 'verbatim' ? 'verbatim' : 'adapted', fingerprint, expression: text(metric.expression) ?? '' }];
  });
  const places = model ? columnPlaces(model, datasets, texts(evidence.columns)) : null;
  const formula = (m: UsedMetric): Source => ({ sql: m.expression, placeOf: places?.metric });
  const statement = (text: string, query: Meta | null): Source => {
    const { sourceKey, dialect } = connectionOf(query, model);
    return { sql: text, placeOf: places?.statement(text, dialect, sourceKey) };
  };
  const queries = list(evidence.queries).map(record).filter((q) => text(q?.sql) !== null);
  const final = sql === null ? null : statement(sql, queries[queries.length - 1] ?? null);
  const statements = queries.length > 0 ? queries.map((q) => statement(q!.sql as string, q)) : final ? [final] : [];

  const { uses, certain } = formulaUses(statements, named.map(formula));
  if (!certain) gaps.add('unmapped_column');
  const metrics = named.flatMap((m, i): UsedMetric[] => {
    // Also one the evidence calls adapted only for the zero guard of its denominator
    if (uses[i] === 'used') return [{ ...m, role: 'verbatim' }];
    if (m.role === 'adapted') return [m];
    // Under the name of the metric it is the metric computed differently, as the evidence has it for any other formula
    return uses[i] === 'differs' && statements.some((s) => namesResult(s.sql, m.name)) ? [{ ...m, role: 'adapted' }] : [];
  });

  const applied = metrics.filter((m) => m.role === 'verbatim');
  if (applied.length === 0) gaps.add('no_model_metric');
  if (applied.length < metrics.length) gaps.add('adapted_metric');
  // Without a metric as defined, `no_model_metric` says it already
  if (final && applied.length > 0 && hasExtraCalculation(final, applied.map(formula))) gaps.add('extra_calculation');
  return metrics;
}

/** Whether a statement gives a result this name, read as the evidence reads it. */
const namesResult = (sql: string, name: string): boolean => ` ${normalizeSql(sql)} `.includes(` as ${name.toLowerCase()} `);

/** The declared relationships; a join through several is written `a + b`. */
function readJoins(evidence: Meta, gaps: Set<UsageGap>): string[] {
  const names = list(evidence.joins).map((j) => text(record(j)?.relationship) ?? UNDECLARED_JOIN);
  if (names.includes(UNDECLARED_JOIN)) gaps.add('undeclared_join');
  return names.filter((n) => n !== UNDECLARED_JOIN).flatMap((n) => n.split(' + ').filter((p) => p.trim()));
}

// ─── Fields ───

/** Turns `dataset.column` into `dataset.field`. A column with no field stays as written and is a gap. */
class FieldReader {
  /** Columns without a field, by lower case: one spelling per column. */
  private readonly asWritten = new Map<string, string>();

  constructor(
    private readonly datasets: string[],
    private readonly model: UsageModelFacts | null,
    private readonly gaps: Set<UsageGap>,
  ) {}

  read(column: string): string {
    const key = column.toLowerCase();
    const field = this.model?.columns.get(key);
    if (field) return field;
    // Without the model it is not known which columns are fields
    if (this.model) this.gaps.add('unmapped_column');
    if (!this.asWritten.has(key)) this.asWritten.set(key, column);
    return this.asWritten.get(key)!;
  }

  isTime(field: string): boolean {
    return this.model?.timeFields.has(field) === true;
  }

  /** Whether a name is a column of a dataset: a filter on a calculated column names only the column. */
  isOfDataset(name: string): boolean {
    return this.datasets.some((d) => name.toLowerCase().startsWith(`${d.toLowerCase()}.`));
  }
}

function fieldElements(roles: Array<[string, FieldRole]>, filtered: string[], fields: FieldReader): UsageElement[] {
  const byName = new Map<string, Set<FieldRole>>();
  const add = (name: string, role: FieldRole) => byName.set(name, (byName.get(name) ?? new Set<FieldRole>()).add(role));
  for (const [name, role] of roles) if (fields.isOfDataset(name)) add(name, role);
  for (const name of filtered) if (fields.isTime(name)) add(name, 'time');
  return [...byName].flatMap(([name, found]) => {
    const used: FieldRole[] = fields.isTime(name) ? ['time'] : found.size > 1 ? [...found].filter((r) => r !== 'other') : [...found];
    return used.map((role) => ({ kind: 'field' as const, name, role }));
  });
}

// ─── Group-by and time ───

interface GroupedField {
  field: string;
  grain: GroupKey['grain'];
}

/** The connection a query of the evidence ran on. The dialect is null without the model, whose connection gives it. */
function connectionOf(query: Meta | null, model: UsageModelFacts | null): { sourceKey: string | null; dialect: SqlDialect | null } {
  const sourceKey = text(query?.sourceKey);
  if (!model) return { sourceKey, dialect: null };
  const { common, bySourceKey } = model.databaseTypes;
  return { sourceKey, dialect: sqlDialectOf(query?.engine === 'duckdb' ? 'duckdb' : ((sourceKey ? bySourceKey[sourceKey] : null) ?? common)) };
}

/** The parse of the final SQL, on the connection it ran on. */
function readFinalStatement(evidence: Meta, sql: string | null, model: UsageModelFacts | null): { sourceKey: string | null; grouping: StatementGrouping | null } {
  const last = list(evidence.queries).map(record).filter((q) => text(q?.sql) !== null).pop();
  const { sourceKey, dialect } = connectionOf(last ?? null, model);
  return { sourceKey, grouping: sql && dialect ? readGrouping(sql, dialect) : null };
}

/** The group-by of the final SQL as fields. What cannot be read or traced is a gap, never an empty group-by in silence. */
function readGroupBy(grouping: StatementGrouping | null, refs: DatasetTableRef[], fields: FieldReader, gaps: Set<UsageGap>): GroupedField[] {
  if (!grouping) {
    gaps.add('sql_not_parsed');
    return [];
  }
  if (!grouping.certain) gaps.add('unmapped_column');
  if (!grouping.conditionsRead || grouping.rowsCutBefore) gaps.add('sql_not_parsed');
  // Which of the two a key or a condition is of is not in the pattern
  if (grouping.repeatsRelation) gaps.add('repeated_dataset');
  if (grouping.filtersAfterAggregation) gaps.add('filter_after_aggregation');

  return grouping.keys.flatMap((key) => {
    const read = datasetOfKey(key.table, grouping.tables, refs);
    if (!read || !key.column) {
      gaps.add('unmapped_column');
      return [];
    }
    const field = fields.read(`${read.dataset ?? tableKey(read.table)}.${key.column}`);
    // Only a date is read through a time step; any other computed key is not the field
    if (!fields.isTime(field) && key.grain !== 'raw') gaps.add('unmapped_column');
    return [{ field, grain: key.grain }];
  });
}

/** The date of the pattern: a grouped one before a filtered one, then the first by name. Another grouped date stays in the group-by. */
function splitTime(grouped: GroupedField[], filtered: string[], fields: FieldReader, gaps: Set<UsageGap>): { time: UsagePattern['time']; groupBy: string[] } {
  const dates = sorted(grouped.map((g) => g.field).filter((f) => fields.isTime(f)));
  if (dates.length === 0) {
    const [field] = sorted(filtered.filter((f) => fields.isTime(f)));
    return { time: field ? { field, grain: null } : null, groupBy: grouped.map((g) => g.field) };
  }
  /** The one step a date is grouped by; null when it is not recognised, is a part of a date alone or there are several. */
  const grainOf = (field: string): Grain | null => {
    const grains = new Set(grouped.filter((g) => g.field === field).map((g) => g.grain));
    // The year and the month of one date are its month
    if (grains.size === 2 && grains.has('year')) return grains.has('month_of_year') ? 'month' : grains.has('quarter_of_year') ? 'quarter' : null;
    const [grain] = grains;
    return grains.size > 1 || grain === 'month_of_year' || grain === 'quarter_of_year' ? null : grain;
  };
  const [field, ...others] = dates;
  const grain = grainOf(field);
  // The pattern has one step: that of a second date can only be the date itself
  if (grain === null || others.some((f) => grainOf(f) !== 'raw')) gaps.add('grain_untyped');
  return { time: { field, grain }, groupBy: grouped.map((g) => g.field).filter((f) => f !== field) };
}

// ─── Order ───

/** Code point order, the same on every server: the pattern is hashed. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values: string[]): string[] => [...new Set(values)].sort(compare);

function sortedFilters(filters: UsagePattern['filters']): UsagePattern['filters'] {
  const distinct = new Map(filters.map((f) => [`${f.field}\n${f.op}`, { field: f.field, op: f.op }]));
  return [...distinct.values()].sort((a, b) => compare(a.field, b.field) || compare(a.op, b.op));
}

function distinctElements(elements: UsageElement[]): UsageElement[] {
  const distinct = new Map(elements.map((e) => [`${e.kind}\n${e.name}\n${e.role}`, e]));
  return [...distinct.values()].sort((a, b) => compare(a.kind, b.kind) || compare(a.name, b.name) || compare(a.role, b.role));
}

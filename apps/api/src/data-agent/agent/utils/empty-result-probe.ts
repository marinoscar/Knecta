/**
 * The empty-result probe (DA3.2, #169).
 *
 * After a SQL step returns no rows (or one aggregate row of 0/NULL), each
 * literal filter of the query is run alone on its table. A filter that
 * matches nothing on its own gets evidence (stored values close to its
 * literal, from the value index in the context pack or a DISTINCT probe; or
 * the stored range), and the query goes back to the model once to change
 * only those literals. The outcome is recorded on the step result and becomes
 * the `empty_result_probe` verification check and a caveat.
 *
 * A filter on a period (a date, a year) is never offered for a change (#855):
 * the period is what was asked for, and moving it to one the data has would
 * answer another question. Its stored range is kept instead, for the caveat
 * and the period coverage.
 *
 * Every probe and evidence query, and the repaired query, goes through
 * `runValidatedQuery` (read-only validator, dry run, row cap) with no repair.
 * Nothing here logs: literals and stored values stay in the message's own
 * metadata and the repair prompt (traces are sensitive already).
 *
 * Ported idea: NVIDIA Auto Ontology `auto_ontology/retrieval/text_to_sql/react/empty_result.py`
 * (Apache-2.0, NVIDIA/auto-ontology commit 6fd52f0); the code is Knecta's own.
 */
import type { QueryResult } from '../../../connections/drivers';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import { toTimeRange } from '../../../ontologies/value-index/time-range';
import type { FieldTimeRange, FieldValueList, ValueMatch } from '../../../ontologies/value-index/value-index.types';
import type { EmptyResultProbeInfo } from '../types';
import { buildEmptyResultRepairPrompt, EmptyResultRepairFilter } from '../prompts/empty-result.prompt';
import { plausibleEnds, type RequestedPeriod } from './period-coverage';
import { QueryExecutionRecord, runValidatedQuery, RunValidatedQueryOptions, WarehouseQueryMetrics } from './validated-query';
import {
  buildCaseInsensitiveSql,
  buildContainsSql,
  buildProbeSql,
  buildRangeSql,
  buildSampleSql,
  closestStoredValues,
  evidenceKindFor,
  extractLiteralFilters,
  filterConditionSql,
  isEmptyResult,
  isPeriodFilter,
  literalOnlyChanges,
  MAX_EVIDENCE_VALUES,
  ProbeDataset,
  ResolvedFilter,
  resolveFilters,
} from './filter-probe';

export interface EmptyResultProbeOptions {
  discoveryService: RunValidatedQueryOptions['discoveryService'];
  connectionId: string;
  databaseName?: string;
  /** Where each statement runs, for a model with several connections (#649); see `runValidatedQuery`. */
  route?: RunValidatedQueryOptions['route'];
  /** Connection type (`postgresql`, `sqlserver`, ...): row limit syntax and text cast. */
  databaseType: string;
  /** The SQL that ran and returned nothing. */
  sql: string;
  /** Literals code filled into `sql` from earlier steps (#558). */
  filledLiterals?: ReadonlySet<string>;
  maxFilters: number;
  /** `dataAgent.valueIndex.denyPatterns`: a matching field gets no value evidence. */
  denyPatterns: string[];
  /** The step's datasets with their YAML (context pack). */
  datasets: ProbeDataset[];
  /** Value index lists of the pack's small fields. */
  fieldValues?: FieldValueList[];
  /** Value index matches of the question. */
  valueMatches?: ValueMatch[];
  /** Result group-by columns (an aggregate row of zeros counts as empty only without a group-by). */
  groupByColumns?: string[];
  /** Row cap of the repaired query. */
  maxRows: number;
  /** The UTC date of the run (#855): dates far beyond it are placeholders. */
  today: string;
  /** Periods the query asks for on fields whose range is not known (#855): their range is read here. */
  periods?: RequestedPeriod[];
  /** The one repair LLM call: gets the prompt, returns SQL or null. */
  repair: (prompt: string) => Promise<string | null>;
  /**
   * Called for each statement that ran (DA4.20, `metadata.executedQueries`):
   * `probe` for the code-built probe and evidence queries, `repair` for the
   * model's literal-only repair of the query.
   */
  onExecuted?: (role: 'probe' | 'repair', record: QueryExecutionRecord) => void;
}

export interface EmptyResultProbeRun {
  info: EmptyResultProbeInfo;
  /** The repaired query and its result, when kept. */
  repaired: { sql: string; result: QueryResult; metrics: WarehouseQueryMetrics } | null;
  /** The ranges read from the warehouse just now (#855), for the period coverage of the step. Never logged. */
  timeRanges: FieldTimeRange[];
}

/** Warehouse time of one validated query. */
export function warehouseMs(m: WarehouseQueryMetrics): number {
  return m.validateMs + (m.connectMs ?? 0) + m.executeMs;
}

const stripFences = (text: string) =>
  text.trim().replace(/^```(?:sql)?\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();

/** A stored value as plain text for the prompt. */
function asText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  return String(v);
}

interface Evidence {
  values?: string[];
  range?: { min: string | null; max: string | null };
}

/**
 * Probe the filters of an empty result and repair once. Returns null when the
 * query has no WHERE or HAVING clause (nothing to probe).
 */
export async function runEmptyResultProbe(opts: EmptyResultProbeOptions): Promise<EmptyResultProbeRun | null> {
  const extraction = extractLiteralFilters(opts.sql, opts.maxFilters);
  if (!extraction.hasFilterClause) return null;

  let probeMs = 0;
  const run = async (sql: string, maxRows: number, role: 'probe' | 'repair' = 'probe') => {
    const outcome = await runValidatedQuery({
      discoveryService: opts.discoveryService,
      connectionId: opts.connectionId,
      databaseName: opts.databaseName,
      ...(opts.route ? { route: opts.route } : {}),
      sql,
      maxRows,
      repair: async () => null, // probes are never repaired
      ...(opts.filledLiterals ? { filledLiterals: opts.filledLiterals } : {}),
      ...(opts.onExecuted ? { onExecuted: (record: QueryExecutionRecord) => opts.onExecuted!(role, record) } : {}),
    });
    probeMs += warehouseMs(outcome.metrics);
    return outcome;
  };

  const { resolved, unresolved } = resolveFilters(extraction, opts.datasets);
  const unparsed = extraction.unparsed + unresolved.length;
  const info: EmptyResultProbeInfo = {
    filters: resolved.length,
    unmatched: [],
    repaired: false,
    outcome: 'inconclusive',
    unparsed,
    overCap: extraction.overCap,
    probeErrors: [],
    probeMs: 0,
  };
  const timeRanges: FieldTimeRange[] = [];
  const finish = (repaired: EmptyResultProbeRun['repaired'] = null): EmptyResultProbeRun => {
    info.probeMs = probeMs;
    return { info, repaired, timeRanges };
  };

  const deny = compileDenyPatterns(opts.denyPatterns);
  const restrictedField = (r: { sensitive: boolean; field: string }, column: string) => r.sensitive || deny.name(r.field) || deny.name(column);

  /** Reads the dates a column holds, once; kept only when they are dates. */
  const readRange = async (r: { dataset: string; field: string; tableSql: string }, column: string, columnSql: string): Promise<void> => {
    if (timeRanges.some((t) => t.dataset === r.dataset && t.field === r.field)) return;
    const outcome = await run(buildRangeSql({ tableSql: r.tableSql, filter: { columnSql } }), 1);
    const row = outcome.ok ? outcome.result.rows[0] : undefined;
    const range = row ? toTimeRange(row[0], row[1]) : null;
    if (!range?.min || !range.max) return;
    timeRanges.push({ dataset: r.dataset, field: r.field, min: range.min, max: range.max, refreshedAt: new Date().toISOString() });
    const ends = plausibleEnds({ min: range.min, max: range.max }, opts.today);
    if (ends.min || ends.max) (info.ranges ??= []).push({ column, ...ends });
  };
  for (const p of (opts.periods ?? []).slice(0, opts.maxFilters)) {
    const column = p.columnSql.replace(/^["`[]|["`\]]$/g, '');
    if (!restrictedField(p, column)) await readRange(p, column, p.columnSql);
  }

  if (resolved.length === 0) {
    info.reason = unparsed > 0 ? `${unparsed} condition(s) could not be read as a literal filter on one table` : 'no literal filter';
    return finish();
  }

  // ── Probe each filter alone, sequentially ──
  const unmatched: ResolvedFilter[] = [];
  for (const r of resolved) {
    const outcome = await run(buildProbeSql(r, opts.databaseType), 1);
    if (!outcome.ok) info.probeErrors.push(r.filter.column);
    else if (outcome.result.rowCount === 0 || outcome.result.rows.length === 0) unmatched.push(r);
  }
  info.unmatched = unmatched.map((r) => r.filter.column);

  if (unmatched.length === 0) {
    const reasons: string[] = [];
    if (unparsed > 0) reasons.push(`${unparsed} condition(s) could not be checked`);
    if (extraction.overCap > 0) reasons.push(`${extraction.overCap} filter(s) over the limit of ${opts.maxFilters}`);
    if (info.probeErrors.length > 0) reasons.push(`the probe failed for ${info.probeErrors.join(', ')}`);
    if (reasons.length === 0) info.outcome = 'genuine_empty';
    else info.reason = reasons.join('; ');
    return finish();
  }

  // ── Evidence for each filter that matches nothing ──
  info.outcome = 'unmatched';
  const withEvidence: Array<{ r: ResolvedFilter; evidence: Evidence }> = [];
  let restricted = 0;
  let periods = 0;
  for (const r of unmatched) {
    if (restrictedField(r, r.filter.column)) {
      restricted++; // no values for a denied or sensitive field: only "no row matches this filter"
      continue;
    }
    if (isPeriodFilter(r)) {
      periods++;
      if (evidenceKindFor(r) === 'range') await readRange(r, r.filter.column, r.filter.columnSql);
      continue;
    }
    const evidence = await gatherEvidence(r, opts, run);
    if (evidence) withEvidence.push({ r, evidence });
  }
  if (withEvidence.length === 0) {
    info.reason =
      restricted > 0 ? 'the field is not open to value lookups' : periods > 0 ? 'the period asked for is not changed to match the data' : 'no stored values to compare with';
    return finish();
  }

  // ── One repair: only the unmatched filters' literals may change ──
  const prompt = buildEmptyResultRepairPrompt(
    opts.sql,
    withEvidence.map(({ r, evidence }): EmptyResultRepairFilter => ({
      condition: filterConditionSql(r.filter),
      column: r.filter.column,
      ...evidence,
    })),
    opts.databaseType,
  );
  let fixed: string | null = null;
  try {
    fixed = await opts.repair(prompt);
  } catch {
    fixed = null;
  }
  fixed = fixed ? stripFences(fixed) : null;
  if (!fixed) {
    info.reason = 'the repair returned no query';
    return finish();
  }
  const allowed = new Set<number>();
  const byToken = new Map<number, ResolvedFilter>();
  for (const { r } of withEvidence) {
    for (const lit of r.filter.literals) {
      allowed.add(lit.tokenIndex);
      byToken.set(lit.tokenIndex, r);
    }
  }
  const diff = literalOnlyChanges(opts.sql, fixed, allowed);
  if (!diff.ok) {
    info.reason = `repair discarded: ${diff.reason}`;
    return finish();
  }
  const outcome = await run(fixed, opts.maxRows, 'repair');
  if (!outcome.ok) {
    info.reason = 'the repaired query failed';
    return finish();
  }
  if (isEmptyResult(fixed, outcome.result.rows, opts.groupByColumns ?? [])) {
    info.reason = 'the repaired query also returned no rows';
    return finish();
  }
  // Kept: its own warehouse time is reported as the step's, not as probe time
  probeMs -= warehouseMs(outcome.metrics);
  info.outcome = 'repaired';
  info.repaired = true;
  info.reason = undefined;
  info.originalSql = opts.sql;
  info.repairedSql = outcome.sql;
  info.changes = diff.changes.map((c) => {
    const r = byToken.get(c.tokenIndex)!;
    return { column: r.filter.column, operator: r.filter.operator, from: c.from, to: c.to };
  });
  return finish({ sql: outcome.sql, result: outcome.result, metrics: outcome.metrics });
}

/** Stored values (value index first, then DISTINCT probes) or the stored range. Null when none. */
async function gatherEvidence(
  r: ResolvedFilter,
  opts: EmptyResultProbeOptions,
  run: (sql: string, maxRows: number) => Promise<Awaited<ReturnType<typeof runValidatedQuery>>>,
): Promise<Evidence | null> {
  const kind = evidenceKindFor(r);
  const literals = r.filter.literals.map((l) => l.value);

  if (kind === 'values') {
    // Value index: the pack's stored values of this field
    const indexed = [
      ...(opts.fieldValues ?? []).filter((f) => f.dataset === r.dataset && f.field === r.field).flatMap((f) => f.values),
      ...(opts.valueMatches ?? []).filter((m) => m.dataset === r.dataset && m.field === r.field).map((m) => m.value),
    ];
    if (indexed.length > 0) {
      const close = [...new Set(literals.flatMap((l) => closestStoredValues(l, indexed)))].slice(0, MAX_EVIDENCE_VALUES);
      return { values: close.length > 0 ? close : [...new Set(indexed)].slice(0, MAX_EVIDENCE_VALUES) };
    }
    // Warehouse: equal ignoring case, then containing, then a sample
    for (const sql of [buildCaseInsensitiveSql(r, opts.databaseType), buildContainsSql(r, opts.databaseType), buildSampleSql(r, opts.databaseType)]) {
      if (!sql) continue;
      const outcome = await run(sql, MAX_EVIDENCE_VALUES);
      if (!outcome.ok) continue;
      const values = outcome.result.rows.map((row) => asText(row[0])).filter((v): v is string => v !== null);
      if (values.length > 0) return { values: [...new Set(values)].slice(0, MAX_EVIDENCE_VALUES) };
    }
    return null;
  }

  const outcome = await run(buildRangeSql(r), 1);
  if (!outcome.ok || outcome.result.rows.length === 0) return null;
  const [min, max] = outcome.result.rows[0];
  if ((min === null || min === undefined) && (max === null || max === undefined)) return null;
  return { range: { min: asText(min), max: asText(max) } };
}

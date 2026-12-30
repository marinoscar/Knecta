import { createHash } from 'crypto';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import type { JoinTreeEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { normalizeSql } from '../../../ontologies/verified-queries/verified-query-match';
import type { JoinPlanArtifact, PlanArtifact, QuerySpec, StepResult, VerificationReport } from '../types';
import { analyzeSql, datasetOfTable, datasetsIn, sqlDialectOf, tableKey, tableRef } from '../../../common/sql/sql-analysis';
import type { DatasetTableRef, SqlAnalysis, SqlAnalysisResult } from '../../../common/sql/sql-analysis';
import { matchingEdges } from '../utils/join-check';
import { METRIC_CONFORMANCE_CHECK } from '../verification/metric-conformance-check';
import { canonicalMetricSql } from './metric-equivalence';
import type { Evidence, EvidenceMetric, MetricConformanceOutcome } from './types';

/**
 * The evidence receipt of a data answer (DA4.4, #337). Pure: no I/O, no
 * logging (the object can hold literals and SQL; it is message metadata).
 *
 * Spec: docs/specs/DATA_AGENT_RESEARCH.md sections 3 and 8,
 * docs/specs/DATA_AGENT.md section 8.
 */

const lower = (s: string) => s.toLowerCase();

/** One statement an answer ran, as the evidence reads it. */
export interface ExecutedStatement {
  stepId: number;
  /** The text that ran: the empty-result repair's, else the dry-run repair's, else the generated SQL. */
  sql: string;
  result: StepResult;
}

/** The statements the SQL steps ran, in step order. A step that returned no result ran nothing that answered. */
export function executedStatements(stepResults: StepResult[] | null | undefined, querySpecs: QuerySpec[] | null | undefined): ExecutedStatement[] {
  const specById = new Map((querySpecs ?? []).map((q) => [q.stepId, q]));
  return (stepResults ?? [])
    .filter((r) => r.sqlResult)
    .map((r) => {
      const probe = r.emptyResultProbe;
      const sql = (probe?.repaired && probe.repairedSql) || r.repairedSql || specById.get(r.stepId)?.fullSql || '';
      return { stepId: r.stepId, sql, result: r };
    })
    .filter((s) => s.sql.trim().length > 0);
}

// ─── Metrics ───

/** Drops table qualifiers (`orders . amount` → `amount`) from a normalized statement. */
function unqualify(normalized: string): string {
  return normalized.replace(/(?:[a-z_][a-z0-9_$]* \. )+/g, '');
}

/** SHA-256 (hex) of a metric expression after `normalizeSql`. */
export function metricFingerprint(expression: string): string {
  return createHash('sha256').update(normalizeSql(expression)).digest('hex');
}

/**
 * The pack metrics a set of statements uses (DA4.4):
 * - `verbatim`: the expression, in one spelling (`canonicalMetricSql`) and
 *   normalized with `normalizeSql`, is in a statement (also compared with table qualifiers dropped on both sides, so
 *   `SUM(orders.amount)` matches `SUM(o.amount)`);
 * - `adapted`: no statement holds the expression, but one names the metric
 *   (an output column `AS <metric name>`).
 * A metric neither applied nor named is not listed.
 */
export function metricUsage(
  statements: ReadonlyArray<string>,
  metrics: ReadonlyArray<{ name: string; expression: string }> | null | undefined,
): EvidenceMetric[] {
  const norms = statements.map((s) => ` ${normalizeSql(canonicalMetricSql(s))} `).filter((s) => s.trim().length > 0);
  if (norms.length === 0) return [];
  const unqualified = norms.map(unqualify);
  const out: EvidenceMetric[] = [];
  const seen = new Set<string>();
  for (const m of metrics ?? []) {
    if (!m?.name || !m.expression || seen.has(m.name)) continue;
    const expr = normalizeSql(canonicalMetricSql(m.expression));
    if (!expr) continue;
    const verbatim =
      norms.some((n) => n.includes(` ${expr} `)) || unqualified.some((n) => n.includes(` ${unqualify(` ${expr} `).trim()} `));
    const named = !verbatim && norms.some((n) => n.includes(` as ${lower(m.name)} `));
    if (!verbatim && !named) continue;
    seen.add(m.name);
    out.push({
      name: m.name,
      expression: m.expression,
      fingerprint: metricFingerprint(m.expression),
      usage: verbatim ? 'verbatim' : 'adapted',
    });
  }
  return out;
}

/**
 * The metrics whose datasets the steps read. Asked with several connections
 * (#649), where two may hold a table of the same name and a formula alone
 * does not tell them apart; no join plan keeps every metric.
 */
export function metricsInReach<T extends { datasets?: string[] }>(
  metrics: readonly T[] | null | undefined,
  joinPlan: Pick<JoinPlanArtifact, 'steps'> | null | undefined,
): T[] {
  const steps = joinPlan?.steps ?? [];
  if (steps.length === 0) return [...(metrics ?? [])];
  const read = new Set(steps.flatMap((s) => [...s.datasets, ...s.bridgeDatasets]));
  return (metrics ?? []).filter((m) => (m.datasets ?? []).every((d) => read.has(d)));
}

/**
 * The metrics of a single statement that it names but does not apply as
 * defined (the metric conformance repair, DA4.4). Empty when none.
 */
export function adaptedMetrics(
  sql: string,
  metrics: ReadonlyArray<{ name: string; expression: string }> | null | undefined,
): Array<{ name: string; expression: string }> {
  return metricUsage([sql], metrics)
    .filter((m) => m.usage === 'adapted')
    .map(({ name, expression }) => ({ name, expression }));
}

/** The metric conformance outcome of an evidence receipt (DA4.4): never a pass when a statement was not parsed. */
export function metricConformanceOutcome(evidence: Pick<Evidence, 'source' | 'metrics' | 'queries'>, repairRequested?: string[]): MetricConformanceOutcome {
  const extra = repairRequested?.length ? { repairRequested: [...repairRequested] } : {};
  if (evidence.queries.length === 0) {
    return { checked: false, verbatim: 0, adapted: [], reason: 'no_statement: no SQL statement ran', ...extra };
  }
  if (evidence.source !== 'parsed_sql') {
    return { checked: false, verbatim: 0, adapted: [], reason: 'not_parsed: a statement could not be parsed', ...extra };
  }
  return {
    checked: true,
    verbatim: evidence.metrics.filter((m) => m.usage === 'verbatim').length,
    adapted: evidence.metrics.filter((m) => m.usage === 'adapted').map((m) => m.name),
    ...extra,
  };
}

/** The conformance outcome as a check of the evidence receipt: `inconclusive` when it could not be decided. */
export function conformanceEvidenceCheck(outcome: MetricConformanceOutcome): Evidence['checks'][number] {
  return {
    name: METRIC_CONFORMANCE_CHECK,
    outcome: !outcome.checked ? 'inconclusive' : outcome.adapted.length > 0 ? 'finding' : 'ok',
    ...(outcome.reason ? { detail: reasonText(outcome.reason) } : {}),
  };
}

// ─── The receipt ───

export interface BuildEvidenceInput {
  contextPack: Pick<ContextPack, 'datasets' | 'metrics' | 'relationships' | 'valueMatches' | 'concepts' | 'conceptRelationships'> | null | undefined;
  plan: Pick<PlanArtifact, 'timeWindow' | 'filters' | 'grain' | 'steps'> | null | undefined;
  querySpecs: QuerySpec[] | null | undefined;
  stepResults: StepResult[] | null | undefined;
  verificationReport: VerificationReport | null | undefined;
  joinPlan: JoinPlanArtifact | null | undefined;
  verifiedQueryUsed?: { id: string; question: string; verifiedBy?: string | null; verifiedAt?: string | null } | null;
  caveats: string[];
  /** Connection type (`DatabaseType`): picks the parser dialect. */
  databaseType: string | null | undefined;
  /** Per step, when the steps ran on several connections (#649). */
  databaseTypeOf?: (stepId: number) => string;
  /**
   * Statement analyses by step id, when the caller already has them; missing
   * steps are analysed here.
   */
  analysis?: Map<number, SqlAnalysisResult>;
  /**
   * Fill `concepts`, `path` and `mappings`: a research run passes true.
   * Defaults to whether the pack carries business concepts (it does whenever
   * the ontology has a business layer that could be read).
   */
  includeConcepts?: boolean;
  /** Fallback `executedAt` for a step that did not record one. */
  now?: string;
}

/** Datasets SQL tables map to: the pack's, then the join plan's. */
function datasetRefs(input: BuildEvidenceInput): DatasetTableRef[] {
  return [
    ...(input.contextPack?.datasets ?? []).map(tableRef),
    ...(input.joinPlan?.relevantDatasets ?? []).map(tableRef),
  ];
}

/** Declared relationships a step may join through: its tree and alternatives, then every pack relationship. */
function edgesFor(input: BuildEvidenceInput, stepId: number): JoinTreeEdge[] {
  const step = (input.joinPlan?.steps ?? []).find((s) => s.stepId === stepId);
  const stepEdges = step ? [...(step.tree?.edges ?? []), ...step.alternatives.flatMap((a) => a.edges)] : [];
  const pathEdges = (input.joinPlan?.joinPaths ?? []).flatMap((p) => p.edges) as JoinTreeEdge[];
  return [...stepEdges, ...pathEdges, ...(input.contextPack?.relationships ?? [])];
}

const add = <T>(list: T[], seen: Set<string>, key: string, value: T) => {
  if (seen.has(key)) return;
  seen.add(key);
  list.push(value);
};

const unquoteLiteral = (text: string) => text.replace(/^'|'$/g, '').replace(/''/g, "'");

/** Literals of a filter value (`'EU'`, `('a', 'b')`), unquoted. */
function literalsOf(value: string): string[] {
  const out: string[] = [];
  const re = /'((?:[^']|'')*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) out.push(m[1].replace(/''/g, "'"));
  if (out.length === 0 && value) out.push(unquoteLiteral(value.trim()));
  return out;
}

export function buildEvidence(input: BuildEvidenceInput): Evidence {
  const statements = executedStatements(input.stepResults, input.querySpecs);
  const parsed: Array<{ stmt: ExecutedStatement; analysis: SqlAnalysis }> = [];
  const unparsed: Array<{ stepId: number; reason: string }> = [];
  for (const stmt of statements) {
    const dialect = sqlDialectOf(input.databaseTypeOf ? input.databaseTypeOf(stmt.stepId) : input.databaseType);
    const a: SqlAnalysisResult =
      input.analysis?.get(stmt.stepId) ??
      (dialect ? analyzeSql(stmt.sql, dialect) : { parsed: false, reason: 'unsupported_dialect: the SQL parser does not support this database' });
    if (a.parsed) parsed.push({ stmt, analysis: a });
    else unparsed.push({ stepId: stmt.stepId, reason: a.reason });
  }
  // `parsed_sql` only when every statement parsed (a mixed answer is declared as a whole)
  const source: Evidence['source'] = statements.length > 0 && unparsed.length === 0 ? 'parsed_sql' : 'declared';

  const datasets: string[] = [];
  const columns: string[] = [];
  const joins: Evidence['joins'] = [];
  const filters: Evidence['filters'] = [];
  const seen = { datasets: new Set<string>(), columns: new Set<string>(), joins: new Set<string>(), filters: new Set<string>() };
  let grain: string | null = null;
  /** A combine joins results in memory (#649): only the relationships between the connections, and its own filters, are of the data. */
  const addCombine = (stmt: ExecutedStatement, analysis: SqlAnalysis) => {
    const edges = edgesFor(input, stmt.stepId);
    for (const l of stmt.result.combine!.links) {
      const e = edges.find((x) => x.relationshipName === l.relationship && x.fromDataset === l.from && x.toDataset === l.to);
      const on = e ? e.fromColumns.map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? ''}`).join(' AND ') : '';
      add(joins, seen.joins, `${l.relationship}|${l.from}|${l.to}|${on}`, { relationship: l.relationship, from: l.from, to: l.to, on });
    }
    for (const f of analysis.filters) {
      const operator = f.clause === 'having' ? `${f.operator} (after aggregation)` : f.operator;
      const value = f.value ?? '(expression)';
      add(filters, seen.filters, `${f.column}|${operator}|${value}`, { column: f.column, operator, value });
    }
  };

  if (source === 'parsed_sql') {
    const allRefs = datasetRefs(input);
    for (const { stmt, analysis } of parsed) {
      if (stmt.result.combine) {
        addCombine(stmt, analysis);
        continue;
      }
      const refs = datasetsIn(allRefs, stmt.result.sourceKey);
      const nameOf = new Map<string, string>();
      for (const t of analysis.tables) {
        const name = datasetOfTable(t, refs) ?? tableKey(t);
        nameOf.set(lower(tableKey(t)), name);
        add(datasets, seen.datasets, name, name);
      }
      const display = (key: string | null) => (key ? nameOf.get(lower(key)) ?? key : null);
      for (const c of analysis.columns) {
        // A column the parser could not tie to a table (an output alias, an expression) is not cited
        const table = display(c.table);
        if (!table) continue;
        add(columns, seen.columns, lower(`${table}.${c.column}`), `${table}.${c.column}`);
      }
      const edges = edgesFor(input, stmt.stepId);
      for (const j of analysis.joins) {
        const from = display(j.left)!;
        const to = display(j.right)!;
        const on = j.on.length > 0
          ? j.on.map((p) => `${from}.${p.leftColumn} = ${to}.${p.rightColumn}`).join(' AND ')
          : '(no column equality)';
        const match = matchingEdges(from, to, j.on, edges)[0];
        const relationship = match ? [...new Set(match.map((e) => e.relationshipName))].join(' + ') : '(not a declared relationship)';
        add(joins, seen.joins, `${relationship}|${from}|${to}|${on}`, { relationship, from, to, on });
      }
      for (const f of analysis.filters) {
        const table = display(f.table);
        const column = table ? `${table}.${f.column}` : f.column;
        const value = f.value ?? '(expression)';
        const operator = f.clause === 'having' ? `${f.operator} (after aggregation)` : f.operator;
        const resolvedFrom = filterOrigin(input, stmt.result, table, f.column, f.value);
        add(filters, seen.filters, `${column}|${operator}|${value}`, { column, operator, value, ...(resolvedFrom ? { resolvedFrom } : {}) });
      }
    }
    // Grain: the GROUP BY of the last statement, with table keys mapped to datasets
    const last = parsed[parsed.length - 1]?.analysis;
    if (last && parsed[parsed.length - 1].stmt.result.combine) {
      const keys = last.groupBy.map((g) => g.slice(g.lastIndexOf('.') + 1));
      grain = keys.length > 0 ? keys.join(', ') : last.hasAggregate ? 'single total' : null;
    } else if (last) {
      const refs = datasetsIn(allRefs, parsed[parsed.length - 1].stmt.result.sourceKey);
      const keys = last.tables.map((t) => ({ key: lower(tableKey(t)), alias: t.alias ? lower(t.alias) : null, name: datasetOfTable(t, refs) ?? tableKey(t) }));
      const mapped = last.groupBy.map((g) => {
        const lg = lower(g);
        const hit = keys.find((k) => lg.startsWith(`${k.key}.`) || (k.alias && lg.startsWith(`${k.alias}.`)));
        if (!hit) return g;
        const prefix = lg.startsWith(`${hit.key}.`) ? hit.key : hit.alias!;
        return `${hit.name}.${g.slice(prefix.length + 1)}`;
      });
      grain = mapped.length > 0 ? mapped.join(', ') : last.hasAggregate ? 'single total' : null;
    }
  } else {
    // Declared: what the plan and the model's declaration say (section 8)
    for (const spec of input.querySpecs ?? []) for (const d of spec.datasetsUsed ?? []) add(datasets, seen.datasets, d, d);
    for (const step of input.plan?.steps ?? []) for (const d of step.datasets) add(datasets, seen.datasets, d, d);
    for (const spec of input.querySpecs ?? []) {
      const edges = edgesFor(input, spec.stepId);
      for (const name of spec.relationshipsUsed ?? []) {
        const e = edges.find((x) => x.relationshipName === name);
        if (!e) continue;
        const on = e.fromColumns.map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? ''}`).join(' AND ');
        add(joins, seen.joins, `${name}|${e.fromDataset}|${e.toDataset}`, { relationship: name, from: e.fromDataset, to: e.toDataset, on });
      }
    }
    for (const text of input.plan?.filters ?? []) add(filters, seen.filters, text, { column: '', operator: 'declared', value: text });
    grain = input.plan?.grain || null;
  }

  const metrics = metricUsage(
    statements.map((s) => s.sql),
    metricsInReach(input.contextPack?.metrics, input.databaseTypeOf ? input.joinPlan : null).map((m) => ({ name: m.name, expression: m.expression })),
  );

  const now = input.now ?? new Date(0).toISOString();
  const queries: Evidence['queries'] = statements.map((s) => ({
    // DA4.20: the id of the statement in `metadata.executedQueries`; `step-<id>` only when none was recorded
    queryId: s.result.queryId ?? `step-${s.stepId}`,
    sql: s.sql,
    engine: s.result.combine ? ('duckdb' as const) : ('warehouse' as const),
    ...(s.result.sourceKey ? { sourceKey: s.result.sourceKey } : {}),
    rowCount: s.result.sqlResult?.rowCount ?? 0,
    truncated: s.result.sqlResult?.truncated === true,
    executedAt: s.result.executedAt ?? now,
  }));

  const evidence: Evidence = {
    concepts: [],
    path: [],
    mappings: [],
    metrics,
    datasets,
    columns,
    joins,
    filters,
    timeWindow: input.plan?.timeWindow ?? null,
    grain,
    queries,
    checks: buildChecks(input, source, unparsed),
    caveats: [...input.caveats],
    source,
  };
  if (input.verifiedQueryUsed) {
    evidence.verifiedQuery = {
      id: input.verifiedQueryUsed.id,
      question: input.verifiedQueryUsed.question,
      verifiedBy: input.verifiedQueryUsed.verifiedBy ?? null,
      verifiedAt: input.verifiedQueryUsed.verifiedAt ?? null,
    };
  }

  const includeConcepts = input.includeConcepts ?? input.contextPack?.concepts !== undefined;
  if (includeConcepts) addConcepts(evidence, input);
  return evidence;
}

/** Where a filter's literal came from: an empty-result repair changed it, or the value index matched it. */
function filterOrigin(
  input: BuildEvidenceInput,
  result: StepResult,
  dataset: string | null,
  column: string,
  value: string | null,
): Evidence['filters'][number]['resolvedFrom'] | undefined {
  if (!value) return undefined;
  const changes = result.emptyResultProbe?.repaired ? result.emptyResultProbe.changes ?? [] : [];
  if (changes.some((c) => lower(c.column) === lower(column) && value.includes(c.to))) return 'empty_result_repair';
  const literals = new Set(literalsOf(value));
  const fromIndex = (input.contextPack?.valueMatches ?? []).some(
    (m) => lower(m.field) === lower(column) && (!dataset || lower(m.dataset) === lower(dataset)) && literals.has(m.value),
  );
  return fromIndex ? 'value_index' : undefined;
}

/** Checks of the answer: the verification report's, the join check per step and the metric conformance. */
function buildChecks(input: BuildEvidenceInput, source: Evidence['source'], unparsed: Array<{ stepId: number; reason: string }>): Evidence['checks'] {
  const checks: Evidence['checks'] = [];
  const report = input.verificationReport;
  for (const c of report?.checks ?? []) {
    if (c.name === METRIC_CONFORMANCE_CHECK && report?.metricConformance) {
      checks.push(conformanceEvidenceCheck(report.metricConformance));
      continue;
    }
    const outcome = c.outcome ?? (report?.status === 'inconclusive' ? 'inconclusive' : c.passed ? 'ok' : 'failed');
    checks.push({ name: c.stepId !== undefined ? `${c.name} (step ${c.stepId})` : c.name, outcome, ...(c.message ? { detail: c.message } : {}) });
  }
  for (const s of input.joinPlan?.steps ?? []) {
    if (!s.joinCheckSource) continue;
    checks.push(
      s.joinCheckSource === 'parsed_sql'
        ? { name: `join_check (step ${s.stepId})`, outcome: 'ok', detail: 'Every join of the statement is a declared relationship of the step.' }
        : { name: `join_check (step ${s.stepId})`, outcome: 'inconclusive', detail: `Checked against the declaration only: ${reasonText(s.joinCheckReason)}.` },
    );
  }
  if (source === 'declared') {
    for (const u of unparsed) {
      checks.push({ name: `sql_analysis (step ${u.stepId})`, outcome: 'inconclusive', detail: reasonText(u.reason) });
    }
  }
  return checks;
}

function reasonText(reason: string | null | undefined): string {
  if (!reason) return 'the statement was not analysed';
  const i = reason.indexOf(': ');
  return i >= 0 ? reason.slice(i + 2) : reason;
}

/**
 * Concepts, mappings and path (business layer on, or a research run): a
 * concept is cited only when the query read a dataset it maps to. A business
 * relationship is a sentence in `path`, never a join.
 */
function addConcepts(evidence: Evidence, input: BuildEvidenceInput): void {
  const used = new Set(evidence.datasets.map(lower));
  const cited = new Set<string>();
  for (const c of input.contextPack?.concepts ?? []) {
    const mapped = c.mapsTo.filter((d) => used.has(lower(d)));
    if (mapped.length === 0) continue;
    cited.add(c.name);
    evidence.concepts.push({ name: c.name, definition: c.description ?? null, rulesApplied: [...(c.rules ?? [])] });
    for (const dataset of mapped) {
      const prefix = `${lower(dataset)}.`;
      const fields = evidence.columns.filter((col) => lower(col).startsWith(prefix)).map((col) => col.slice(prefix.length));
      evidence.mappings.push({ concept: c.name, dataset, fields });
    }
  }
  const seen = new Set<string>();
  for (const r of input.contextPack?.conceptRelationships ?? []) {
    if (r.concepts.length === 0 || !r.concepts.every((n) => cited.has(n))) continue;
    for (const s of r.sentences) add(evidence.path, seen, s, s);
  }
}

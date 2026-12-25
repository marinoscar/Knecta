/**
 * What a trial reads from the agent's events, message metadata and LLM
 * traces (BM.8, #245; docs/specs/BENCHMARKS.md §8.3). Pure functions.
 *
 * Nothing here copies a result value: guards are reduced to whether they
 * fired plus counts and outcome codes.
 */
import type { JoinPlanArtifact, QuerySpec } from '../../data-agent/agent/types';
import { checkAllQueryJoins } from '../../data-agent/agent/utils/join-check';
import { combineSpecsOf } from '../grading/across-sources';
import type { TimedEvent } from '../grading/types';

/** One recorded answer-time guard (the scorecard reads `fired`). */
export interface TrialGuardOutcome {
  fired: boolean;
  [key: string]: unknown;
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The guard outcomes of an answer, from its message metadata:
 * `routing.conceptCoverage`, `routing.ambiguousDate`, `routing.competingMeasures`, `requirements`,
 * `answerCheck`, `periodCoverage`, `guards.sourceChanges`, `guards.datasetsOnly` and the empty-result probe of the step results. A guard that
 * is absent (switched off, or did not run on this path) is not recorded.
 */
export function guardOutcomes(metadata: unknown): Record<string, TrialGuardOutcome> {
  const guards: Record<string, TrialGuardOutcome> = {};
  if (!isObject(metadata)) return guards;
  const routing = isObject(metadata.routing) ? metadata.routing : null;

  const cc = routing && isObject(routing.conceptCoverage) ? routing.conceptCoverage : null;
  if (cc) {
    const missing = Array.isArray(cc.missing) ? cc.missing.length : 0;
    guards.conceptCoverage = { fired: cc.checked === true && missing > 0, checked: cc.checked === true, missing };
  }

  const ad = routing && isObject(routing.ambiguousDate) ? routing.ambiguousDate : null;
  if (ad) {
    guards.ambiguousDate = {
      fired: ad.clarified === true || ad.roundLimitReached === true,
      checked: ad.checked === true,
      clarified: ad.clarified === true,
      roundLimitReached: ad.roundLimitReached === true,
    };
  }

  const cm = routing && isObject(routing.competingMeasures) ? routing.competingMeasures : null;
  if (cm) {
    guards.competingMeasures = {
      fired: cm.clarified === true || cm.roundLimitReached === true,
      checked: cm.checked === true,
      clarified: cm.clarified === true,
      roundLimitReached: cm.roundLimitReached === true,
    };
  }

  const req = isObject(metadata.requirements) ? metadata.requirements : null;
  if (req) {
    const checked = Array.isArray(req.checked) ? req.checked : [];
    const unmet = checked.filter((c: any) => isObject(c) && c.outcome === 'unmet').length;
    guards.requirements = {
      fired: req.sentBack === true,
      extracted: typeof req.extracted === 'number' ? req.extracted : checked.length,
      checked: checked.length,
      unmet,
      sentBack: req.sentBack === true,
    };
  }

  const ac = isObject(metadata.answerCheck) ? metadata.answerCheck : null;
  if (ac) {
    guards.answerCheck = {
      fired: ac.outcome === 'rewritten' || ac.outcome === 'fallback',
      outcome: typeof ac.outcome === 'string' ? ac.outcome : null,
    };
  }

  const sc = isObject(metadata.guards) && isObject(metadata.guards.sourceChanges) ? metadata.guards.sourceChanges : null;
  if (sc) {
    const matched = Array.isArray(sc.matched) ? sc.matched.length : 0;
    guards.sourceChanges = { fired: sc.checked === true && matched > 0, checked: sc.checked === true, matched };
  }

  const only = isObject(metadata.guards) && isObject(metadata.guards.datasetsOnly) ? metadata.guards.datasetsOnly : null;
  if (only) {
    const refused = typeof only.refusedStatements === 'number' ? only.refusedStatements : 0;
    guards.datasetsOnly = { fired: refused > 0, checked: only.checked === true, refused };
  }

  const period = isObject(metadata.periodCoverage) ? metadata.periodCoverage : null;
  if (period) {
    guards.periodCoverage = {
      fired: period.overlap === 'none' || period.overlap === 'partial',
      outcome: typeof period.overlap === 'string' ? period.overlap : null,
    };
  }

  const probes = (Array.isArray(metadata.stepResults) ? metadata.stepResults : [])
    .map((s: any) => (isObject(s) && isObject(s.emptyResultProbe) ? s.emptyResultProbe : null))
    .filter((p: any): p is Record<string, any> => p !== null);
  if (probes.length > 0) {
    const last = probes[probes.length - 1];
    guards.emptyResultProbe = {
      fired: true,
      probes: probes.length,
      outcome: typeof last.outcome === 'string' ? last.outcome : null,
      repaired: probes.some((p: any) => p.repaired === true),
    };
  }

  return guards;
}

/** Number of caveats shown with the answer. */
export function caveatCount(metadata: unknown): number {
  return isObject(metadata) && Array.isArray(metadata.caveats) ? metadata.caveats.length : 0;
}

/** The models that served a trial, from its traces: one entry per provider and model. */
export function modelsOf(traces: ReadonlyArray<{ provider: string; model: string }>): Array<{ provider: string; model: string; calls: number }> {
  const byKey = new Map<string, { provider: string; model: string; calls: number }>();
  for (const t of traces) {
    const key = `${t.provider}/${t.model}`;
    const entry = byKey.get(key) ?? { provider: t.provider, model: t.model, calls: 0 };
    entry.calls += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
}

/**
 * The final queries and their join plan, from the events: the last query
 * specs of the SQL Builder (analytical tier) or of `validate` (simple tier),
 * and the join plan of the message metadata, else of the last grounding or
 * validate artifact.
 */
export function finalQueries(
  events: readonly TimedEvent[],
  metadata: unknown,
): { querySpecs: QuerySpec[] | null; joinPlan: JoinPlanArtifact | null } {
  let querySpecs: QuerySpec[] | null = null;
  let eventJoinPlan: JoinPlanArtifact | null = null;
  for (const { event } of events) {
    if (event.type !== 'phase_artifact') continue;
    const artifact = event.artifact;
    if (event.phase === 'sql_builder' && Array.isArray(artifact)) {
      querySpecs = artifact as QuerySpec[];
    } else if (event.phase === 'validate' && isObject(artifact) && Array.isArray(artifact.querySpecs)) {
      querySpecs = artifact.querySpecs as QuerySpec[];
      eventJoinPlan = artifact as unknown as JoinPlanArtifact;
    } else if (event.phase === 'grounding' && isObject(artifact) && Array.isArray(artifact.steps)) {
      eventJoinPlan = artifact as unknown as JoinPlanArtifact;
    }
  }
  const metaPlan = isObject(metadata) && isObject(metadata.joinPlan) ? (metadata.joinPlan as JoinPlanArtifact) : null;
  return { querySpecs, joinPlan: metaPlan?.steps?.length ? metaPlan : eventJoinPlan };
}

/**
 * `declared_joins` input: the `checkAllQueryJoins` violations of the final
 * queries, or null when the queries or their join plan were not recorded. The
 * combine of an answer over several connections is one of them (#649): its
 * relationships must be declared ones between those connections.
 */
export function joinViolationsOf(events: readonly TimedEvent[], metadata: unknown): string[] | null {
  const { querySpecs, joinPlan } = finalQueries(events, metadata);
  if (!querySpecs || querySpecs.length === 0 || !joinPlan?.steps?.length) return null;
  return checkAllQueryJoins([...querySpecs, ...combineSpecsOf(events, joinPlan)], joinPlan);
}

// ─── Deep research (DA4.17, #350) ───────────────────────────────────────────

/**
 * The parts of a research report (`metadata.research.report`,
 * docs/specs/DATA_AGENT_RESEARCH.md §3) the benchmark reads. Never a row.
 */
export interface TrialResearchReport {
  findings: Array<{
    id: string;
    subQuestionId: string | null;
    status: string;
    primary: boolean;
    /** The finding's statements in run order (`evidence.queries`): SQL and engine only. */
    queries: Array<{ sql: string; engine: string }>;
  }>;
  unanswered: Array<{ what: string; reason: string }>;
  stoppedBy: string | null;
  totals: { subQuestions: number | null; queries: number | null };
}

/** Per-trial research metrics (stored in `result_summary.research`; figures only). */
export interface TrialResearchMetrics {
  subQuestions: number | null;
  queries: number | null;
  stoppedBy: string | null;
  findings: number;
  answeredFindings: number;
  unanswered: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The research report of a Deep research answer, or null for a Standard
 * answer (a Standard message has no `metadata.research`). A report whose
 * `findings` is not a list is treated as absent.
 */
export function researchReportOf(metadata: unknown): TrialResearchReport | null {
  if (!isObject(metadata) || !isObject(metadata.research) || !isObject(metadata.research.report)) return null;
  const report = metadata.research.report;
  if (!Array.isArray(report.findings)) return null;
  const findings = report.findings.filter(isObject).map((f: Record<string, any>, i: number) => ({
    id: str(f.id) ?? `f${i + 1}`,
    subQuestionId: str(f.subQuestionId),
    status: str(f.status) ?? 'not_answerable',
    primary: f.primary === true,
    queries: (isObject(f.evidence) && Array.isArray(f.evidence.queries) ? f.evidence.queries : [])
      .filter(isObject)
      .map((q: Record<string, any>) => ({ sql: str(q.sql) ?? '', engine: str(q.engine) ?? 'warehouse' }))
      .filter((q: { sql: string }) => q.sql.trim().length > 0),
  }));
  const unanswered = (Array.isArray(report.unanswered) ? report.unanswered : [])
    .filter(isObject)
    .map((u: Record<string, any>) => ({ what: str(u.what) ?? '', reason: str(u.reason) ?? '' }));
  const totals = isObject(report.totals) ? report.totals : {};
  return {
    findings,
    unanswered,
    stoppedBy: str(report.stoppedBy),
    totals: { subQuestions: int(totals.subQuestions), queries: int(totals.queries) },
  };
}

/** The finding marked primary (at most one by the spec; the first if a report has several). */
export function primaryFinding(report: TrialResearchReport): TrialResearchReport['findings'][number] | null {
  return report.findings.find((f) => f.primary) ?? null;
}

/**
 * The SQL the benchmark re-runs for the primary finding: its last statement.
 * `rerunnable` is false when that statement ran in DuckDB (over earlier
 * findings), which the suite database cannot run.
 */
export function primaryFindingSql(report: TrialResearchReport): { sql: string | null; rerunnable: boolean } {
  const primary = primaryFinding(report);
  const last = primary?.queries[primary.queries.length - 1];
  if (!last) return { sql: null, rerunnable: true };
  return { sql: last.sql, rerunnable: last.engine !== 'duckdb' };
}

/** The events of one sub-question (`subQuestionId`), for `declared_joins` of the primary finding. */
export function eventsOfSubQuestion(events: readonly TimedEvent[], subQuestionId: string | null): TimedEvent[] {
  if (!subQuestionId) return [];
  return events.filter((e) => e.event.subQuestionId === subQuestionId);
}

/** Figures of a research trial: sub-questions, queries, the stop reason, findings. */
export function researchMetricsOf(report: TrialResearchReport): TrialResearchMetrics {
  return {
    subQuestions: report.totals.subQuestions,
    queries: report.totals.queries,
    stoppedBy: report.stoppedBy,
    findings: report.findings.length,
    answeredFindings: report.findings.filter((f) => f.status !== 'not_answerable').length,
    unanswered: report.unanswered.length,
  };
}

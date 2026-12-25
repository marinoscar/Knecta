import {
  DIAGNOSTIC_SIGNAL_CODES,
  type DiagnosticFallbackName,
  type DiagnosticGuardName,
  type DiagnosticSignal,
  type DiagnosticSignalCode,
  type DiagnosticTraceSummary,
} from './types';

/** An `activity` event as the run recorded it (`utils/activity.ts`): phase, kind and a detail of names and counts. */
export interface ActivityEventLike {
  phase?: unknown;
  kind?: unknown;
  detail?: unknown;
}

/** Plain inputs of `deriveSignals`: no service, no database. */
export interface DeriveSignalsInput {
  /** The message metadata being stored (`DataAgentMessageMetadata`, or the smaller object of a failed run). */
  metadata: unknown;
  /** The status the message is stored with. */
  status?: 'complete' | 'failed' | 'clarification_needed' | 'cancelled' | string | null;
  /** The run's `activity` events; may be empty (activity off) or capped. */
  activity?: readonly ActivityEventLike[] | null;
  /** One summary per model call of the run (`summarizeTraces`). */
  traces?: readonly DiagnosticTraceSummary[] | null;
  /** `dataAgent.activity.slowCallSeconds`: a call at least this long is a `slow_call`. 0 or absent: not derived from traces. */
  slowCallSeconds?: number | null;
}

type Rec = Record<string, any>;

const rec = (value: unknown): Rec | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const stepIdOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const phaseOf = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : undefined;

/** `cannotAnswer.reason` values that are codes; any other reason is free text and is never copied. */
const CANNOT_ANSWER_CODES: ReadonlySet<string> = new Set([
  'sql_generation_failed',
  'no_matching_data',
  'no_data_yet',
  'source_changed',
  // A request to change data (#856)
  'read_only',
  // Data in several connections (#649)
  'several_connections',
  'connections_not_related',
  'connection_link_not_checked',
  'connection_unknown',
  'cross_source_metric',
  'input_truncated',
  'combine_failed',
  // A query dataset the statement names cannot be read (#674)
  'dataset_query_refused',
]);

/** `research.report.stoppedBy` values that are caps of `dataAgent.research` (not `user`, `enough_evidence` or `refused`). */
const RESEARCH_CAPS: ReadonlySet<string> = new Set([
  'maxSubQuestions',
  'maxQueries',
  'maxLlmCalls',
  'maxConceptToolCalls',
  'maxDurationSeconds',
  'budgetUsd',
]);

/** Collects signals, adding the counts of two that share code, phase, step and name. */
class SignalList {
  private readonly byKey = new Map<string, DiagnosticSignal & { n: number }>();

  add(
    code: DiagnosticSignalCode,
    at: { phase?: string; stepId?: number; name?: string } = {},
    count = 1,
  ): void {
    if (!(count > 0)) return;
    const key = `${code}|${at.phase ?? ''}|${at.stepId ?? ''}|${at.name ?? ''}`;
    const existing = this.byKey.get(key);
    if (existing) {
      existing.n += count;
      return;
    }
    this.byKey.set(key, {
      code,
      ...(at.phase !== undefined ? { phase: at.phase } : {}),
      ...(at.stepId !== undefined ? { stepId: at.stepId } : {}),
      ...(at.name !== undefined ? { name: at.name } : {}),
      n: count,
    });
  }

  has(code: DiagnosticSignalCode, phase?: string): boolean {
    for (const s of this.byKey.values()) if (s.code === code && (phase === undefined || s.phase === phase)) return true;
    return false;
  }

  /** In the order of `DIAGNOSTIC_SIGNAL_CODES`, then as added. */
  list(): DiagnosticSignal[] {
    const order = new Map<string, number>(DIAGNOSTIC_SIGNAL_CODES.map((c, i) => [c, i]));
    return [...this.byKey.values()]
      .map(({ n, ...signal }, i) => ({ signal: n > 1 ? { ...signal, count: n } : signal, i }))
      .sort((a, b) => (order.get(a.signal.code) ?? 0) - (order.get(b.signal.code) ?? 0) || a.i - b.i)
      .map((e) => e.signal as DiagnosticSignal);
  }
}

const guard = (name: DiagnosticGuardName) => name;
const fallback = (name: DiagnosticFallbackName) => name;

/**
 * `metadata.diagnostics.signals` (DIAG.1, #515): what happened during a run,
 * derived from what the run already records. Pure. Every signal holds a code,
 * and at most a phase, a step id, a count and a name defined in code: never a
 * phrase, a value, SQL or an error text.
 *
 * Sources (field names of `DataAgentMessageMetadata`):
 * - `repair_used`: `routing.repairs` (simple tier), `stepResults[].repaired`;
 *   Deep research: `executedQueries[]` of kind `answer` or `combine` with
 *   origin `repaired`.
 * - `fallback_taken`: `routing.escalated`, `discovery.retrievalMode ===
 *   'lexical'`, `answerCheck.outcome === 'fallback'`,
 *   `research.report.writer === 'rows'`, `research.reflections[].fallback`,
 *   `research.scope.toolsUnavailable`, `research.subQuestions[].investigation.fallback`.
 * - `stream_fallback`, `llm_retry`, `slow_call`: the trace summaries
 *   (`streamFallback`, `attempts` and `invalidOutputRetry`, `durationMs`);
 *   without traces, the `llm_retry` and `llm_slow` activity events.
 * - `llm_timeout`: trace summaries marked `timedOut`, `llm_timeout` activity
 *   events, and `error === 'llm_timeout'` with `failedPhase`.
 * - `degenerate_output`: the trace summaries' `degenerateOutput`; without
 *   traces, `llm_retry` with that reason and `llm_timeout` of kind `degenerate`.
 * - `result_truncated`: `stepResults[].sqlResult.truncated`; Deep research:
 *   `research.report.findings[].truncated`.
 * - `guard_fired`: `routing.conceptCoverage`, `routing.ambiguousDate`,
 *   `routing.competingMeasures`,
 *   `stepResults[].emptyResultProbe`, `periodCoverage.overlap`, `requirements`, `answerCheck`,
 *   `guards.metricConformance` and `stepResults[].metricRepair`,
 *   `guards.sourceChanges.matched`, `guards.datasetsOnly.refusedStatements`, `fanOut[]`.
 * - `check_inconclusive`: `verificationReport.status`, `evidence.checks[]`
 *   (and each finding's), `guards.metricConformance.checked`,
 *   `guards.sourceChanges.checked`, `guards.datasetsOnly.checked`,
 *   `routing.conceptCoverage.checked`, `requirements.checked[]`,
 *   `stepResults[].emptyResultProbe.outcome`, `periodCoverage.overlap`, `joinPlan.steps[].joinCheckSource`,
 *   `research.corroboration[]`.
 * - `clarification_asked`: the `clarification_needed` status or
 *   `clarificationQuestions`.
 * - `cannot_answer`: `cannotAnswer`, `research.scopeOutcome`.
 * - `budget_exhausted`: `research.report.stoppedBy`.
 * - `submit_rejected`: `research.subQuestions[].investigation.rejected[]` (#859).
 */
export function deriveSignals(input: DeriveSignalsInput): DiagnosticSignal[] {
  const out = new SignalList();
  const m = rec(input.metadata) ?? {};
  const research = rec(m.research);
  const deepResearch = m.mode === 'deep_research';
  const routing = rec(m.routing);
  const stepResults = list(m.stepResults).map(rec).filter((r): r is Rec => !!r);
  const traces = list(input.traces as unknown).map(rec).filter((t): t is Rec => !!t);
  const activity = list(input.activity as unknown).map(rec).filter((e): e is Rec => !!e);
  const report = rec(research?.report);
  const findings = list(report?.findings).map(rec).filter((f): f is Rec => !!f);

  // ── repair_used ──
  if (typeof routing?.repairs === 'number' && routing.repairs > 0) {
    out.add('repair_used', { phase: 'validate' }, routing.repairs);
  }
  for (const r of stepResults) {
    if (r.repaired === true) out.add('repair_used', { phase: 'executor', stepId: stepIdOf(r.stepId) });
  }
  if (deepResearch) {
    // Sub-run step results stay in graph state: the statements that ran say which were repaired
    for (const q of list(m.executedQueries).map(rec)) {
      if (q?.origin !== 'repaired') continue;
      if (q.kind === 'combine') out.add('repair_used', { phase: 'research_combine' });
      else if (q.kind === 'answer') out.add('repair_used', { phase: 'executor' });
    }
  }

  // ── fallback_taken ──
  if (routing?.escalated === true) out.add('fallback_taken', { phase: 'router', name: fallback('route_escalated') });
  if (rec(m.discovery)?.retrievalMode === 'lexical') {
    out.add('fallback_taken', { phase: 'grounding', name: fallback('lexical_retrieval') });
  }
  if (rec(m.answerCheck)?.outcome === 'fallback') {
    out.add('fallback_taken', { phase: 'explainer', name: fallback('answer_rows') });
  }
  if (report?.writer === 'rows') out.add('fallback_taken', { phase: 'research_report', name: fallback('report_rows') });
  if (rec(rec(research?.scope)?.toolsUnavailable)) {
    out.add('fallback_taken', { phase: 'research_scope', name: fallback('concept_tools_unavailable') });
  }
  const investigations = list(research?.subQuestions).map((s) => rec(rec(s)?.investigation));
  out.add(
    'fallback_taken',
    { phase: 'research_investigate', name: fallback('investigation_pipeline') },
    investigations.filter((i) => i?.fallback === 'pipeline').length,
  );
  for (const r of list(research?.reflections).map(rec)) {
    if (r?.fallback === true) out.add('fallback_taken', { phase: 'research_reflect', name: fallback('reflection') });
  }

  // ── Model calls: stream_fallback, llm_retry, llm_timeout, degenerate_output, slow_call ──
  const slowMs = typeof input.slowCallSeconds === 'number' && input.slowCallSeconds > 0 ? input.slowCallSeconds * 1000 : 0;
  for (const t of traces) {
    const phase = phaseOf(t.phase);
    if (t.streamFallback === 'not_streamed' || t.streamFallback === 'stream_error') {
      out.add('stream_fallback', { phase, name: t.streamFallback });
    }
    if (typeof t.attempts === 'number' && t.attempts > 1) out.add('llm_retry', { phase }, Math.floor(t.attempts) - 1);
    if (t.invalidOutputRetry === true) out.add('llm_retry', { phase });
    if (t.timedOut === true) out.add('llm_timeout', { phase });
    if (typeof t.degenerateOutput === 'number') out.add('degenerate_output', { phase }, Math.floor(t.degenerateOutput));
    if (slowMs > 0 && typeof t.durationMs === 'number' && t.durationMs >= slowMs) out.add('slow_call', { phase });
  }
  if (traces.length === 0) {
    // No trace summaries (a caller that only has the stored activity)
    const slowCalls = new Set<string>();
    for (const e of activity) {
      const phase = phaseOf(e.phase);
      if (e.kind === 'llm_retry') out.add('llm_retry', { phase });
      if (
        (e.kind === 'llm_retry' && rec(e.detail)?.reason === 'degenerate_output') ||
        (e.kind === 'llm_timeout' && rec(e.detail)?.kind === 'degenerate')
      ) {
        out.add('degenerate_output', { phase });
      }
      if (e.kind === 'llm_slow') {
        const call = `${phase ?? ''}|${String(rec(e.detail)?.callIndex ?? slowCalls.size)}`;
        if (!slowCalls.has(call)) {
          slowCalls.add(call);
          out.add('slow_call', { phase });
        }
      }
    }
  }
  // A timeout the traces did not mark: the activity event, then the failed message itself
  for (const e of activity) {
    if (e.kind !== 'llm_timeout') continue;
    const phase = phaseOf(e.phase);
    if (!out.has('llm_timeout', phase)) out.add('llm_timeout', { phase });
  }
  if (m.error === 'llm_timeout' || m.reason === 'llm_timeout') {
    const phase = phaseOf(m.failedPhase);
    if (!out.has('llm_timeout', phase) && !(phase === undefined && out.has('llm_timeout'))) out.add('llm_timeout', { phase });
  }

  // ── result_truncated ──
  for (const r of stepResults) {
    if (rec(r.sqlResult)?.truncated === true) out.add('result_truncated', { phase: 'executor', stepId: stepIdOf(r.stepId) });
  }
  out.add('result_truncated', {}, findings.filter((f) => f.truncated === true).length);

  // ── guard_fired ──
  const coverage = rec(routing?.conceptCoverage);
  if (coverage) {
    const missing = list(coverage.missing).length + list(coverage.noDataYet).length;
    if (coverage.checked === true && missing > 0) out.add('guard_fired', { name: guard('conceptCoverage') }, missing);
  }
  const ambiguousDate = rec(routing?.ambiguousDate);
  const competingMeasures = rec(routing?.competingMeasures);
  // #853: on the analytical tier the Planner runs both guards
  const ambiguityPhase = routing?.tier === 'analytical' || routing?.fastPath === false ? 'planner' : 'router';
  for (const [name, outcome] of [['ambiguousDate', ambiguousDate], ['competingMeasures', competingMeasures]] as const) {
    if (outcome?.clarified === true || outcome?.roundLimitReached === true) out.add('guard_fired', { phase: ambiguityPhase, name: guard(name) });
  }
  for (const r of stepResults) {
    // The probe runs only when a query returned no rows
    if (rec(r.emptyResultProbe)) out.add('guard_fired', { phase: 'executor', stepId: stepIdOf(r.stepId), name: guard('emptyResultProbe') });
    if (rec(r.metricRepair)) out.add('guard_fired', { phase: 'executor', stepId: stepIdOf(r.stepId), name: guard('metricConformance') });
  }
  // Period coverage (#855): the overlap only, never a date
  const period = rec(m.periodCoverage);
  if (period?.overlap === 'none' || period?.overlap === 'partial') out.add('guard_fired', { name: guard('periodCoverage') });
  const requirements = rec(m.requirements);
  const requirementChecks = list(requirements?.checked).map(rec);
  const unmet = requirementChecks.filter((c) => c?.outcome === 'unmet').length;
  if (unmet > 0) out.add('guard_fired', { name: guard('requirementsCheck') }, unmet);
  else if (requirements?.sentBack === true) out.add('guard_fired', { name: guard('requirementsCheck') });
  const answerCheck = rec(m.answerCheck);
  if (answerCheck?.outcome === 'rewritten' || answerCheck?.outcome === 'fallback') {
    out.add('guard_fired', { phase: 'explainer', name: guard('answerNumbers') });
  }
  const reportAnswerCheck = rec(report?.answerCheck);
  if (reportAnswerCheck?.outcome === 'rewritten' || reportAnswerCheck?.outcome === 'fallback') {
    out.add('guard_fired', { phase: 'research_report', name: guard('answerNumbers') });
  }
  const conformance = rec(rec(m.guards)?.metricConformance);
  if (conformance?.checked === true && list(conformance.adapted).length > 0) {
    out.add('guard_fired', { name: guard('metricConformance') }, list(conformance.adapted).length);
  }
  const sourceChanges = rec(rec(m.guards)?.sourceChanges);
  if (sourceChanges?.checked === true) out.add('guard_fired', { name: guard('sourceChanges') }, list(sourceChanges.matched).length);
  const datasetsOnly = rec(rec(m.guards)?.datasetsOnly);
  out.add('guard_fired', { name: guard('datasetsOnly') }, Number(datasetsOnly?.refusedStatements) || 0);
  for (const f of list(m.fanOut).map(rec)) {
    if (f && (f.classification === 'fan_out' || f.classification === 'multi_fact')) {
      out.add('guard_fired', { stepId: stepIdOf(f.stepId), name: guard('fanOut') });
    }
  }

  // ── check_inconclusive ──
  const verification = rec(m.verificationReport);
  if (verification?.status === 'inconclusive') out.add('check_inconclusive', { phase: 'verifier', name: 'verification' });
  if (verification?.status === 'skipped') out.add('check_inconclusive', { phase: 'verifier', name: 'verification_skipped' });
  // Check names can be model text (acceptance checks): only their number is kept
  const inconclusiveChecks = (evidence: unknown) =>
    list(rec(evidence)?.checks).filter((c) => ['inconclusive', 'not_checked'].includes(String(rec(c)?.outcome))).length;
  out.add('check_inconclusive', { name: 'evidence_check' }, inconclusiveChecks(m.evidence));
  out.add(
    'check_inconclusive',
    { name: 'evidence_check' },
    findings.reduce((sum, f) => sum + inconclusiveChecks(f.evidence), 0),
  );
  if (conformance && conformance.checked === false) out.add('check_inconclusive', { name: guard('metricConformance') });
  if (sourceChanges?.checked === false) out.add('check_inconclusive', { name: guard('sourceChanges') });
  if (datasetsOnly?.checked === false) out.add('check_inconclusive', { name: guard('datasetsOnly') }, Number(datasetsOnly.inconclusive) || 1);
  if (competingMeasures?.checked === false) out.add('check_inconclusive', { name: guard('competingMeasures') });
  if (coverage && coverage.checked === false) out.add('check_inconclusive', { name: guard('conceptCoverage') });
  out.add(
    'check_inconclusive',
    { name: guard('requirementsCheck') },
    requirementChecks.filter((c) => c?.outcome === 'inconclusive').length,
  );
  if (period?.overlap === 'inconclusive') out.add('check_inconclusive', { name: guard('periodCoverage') });
  for (const r of stepResults) {
    if (rec(r.emptyResultProbe)?.outcome === 'inconclusive') {
      out.add('check_inconclusive', { phase: 'executor', stepId: stepIdOf(r.stepId), name: guard('emptyResultProbe') });
    }
  }
  for (const s of list(rec(m.joinPlan)?.steps).map(rec)) {
    if (s?.joinCheckSource === 'declared') {
      out.add('check_inconclusive', { phase: 'sql_builder', stepId: stepIdOf(s.stepId), name: 'join_check' });
    }
  }
  for (const c of list(research?.corroboration).map(rec)) {
    if (rec(c?.totalCheck)?.outcome === 'inconclusive') out.add('check_inconclusive', { name: 'total_check' });
    if (rec(c?.secondRoute)?.outcome === 'inconclusive') out.add('check_inconclusive', { name: 'second_route' });
  }

  // ── clarification_asked ──
  const questions = list(m.clarificationQuestions).length;
  if (input.status === 'clarification_needed' || questions > 0) {
    const phase = deepResearch ? 'research_scope' : routing?.route === 'clarify' || ((ambiguousDate?.clarified === true || competingMeasures?.clarified === true) && ambiguityPhase === 'router') ? 'router' : 'planner';
    out.add('clarification_asked', { phase }, Math.max(1, questions));
  }

  // ── cannot_answer ──
  const cannotAnswer = rec(m.cannotAnswer);
  if (cannotAnswer || research?.scopeOutcome === 'cannot_answer') {
    const reason = cannotAnswer?.reason;
    out.add('cannot_answer', typeof reason === 'string' && CANNOT_ANSWER_CODES.has(reason) ? { name: reason } : {});
  }

  // ── budget_exhausted (Deep research) ──
  if (typeof report?.stoppedBy === 'string' && RESEARCH_CAPS.has(report.stoppedBy)) {
    out.add('budget_exhausted', { name: report.stoppedBy });
  }

  // ── submit_rejected (Deep research, investigation loop) ──
  out.add(
    'submit_rejected',
    { phase: 'research_investigate' },
    investigations.reduce((sum, i) => sum + list(i?.rejected).length, 0),
  );

  return out.list();
}

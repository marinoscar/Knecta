/**
 * What a trial reads from the agent's events, message metadata and LLM
 * traces (BM.8, #245; docs/specs/BENCHMARKS.md §8.3). Pure functions.
 *
 * Nothing here copies a result value: guards are reduced to whether they
 * fired plus counts and outcome codes.
 */
import type { JoinPlanArtifact, QuerySpec } from '../../data-agent/agent/types';
import { checkAllQueryJoins } from '../../data-agent/agent/utils/join-check';
import type { TimedEvent } from '../grading/types';

/** One recorded answer-time guard (the scorecard reads `fired`). */
export interface TrialGuardOutcome {
  fired: boolean;
  [key: string]: unknown;
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The guard outcomes of an answer, from its message metadata:
 * `routing.conceptCoverage`, `routing.ambiguousDate`, `requirements`,
 * `answerCheck` and the empty-result probe of the step results. A guard that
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
 * queries, or null when the queries or their join plan were not recorded.
 */
export function joinViolationsOf(events: readonly TimedEvent[], metadata: unknown): string[] | null {
  const { querySpecs, joinPlan } = finalQueries(events, metadata);
  if (!querySpecs || querySpecs.length === 0 || !joinPlan?.steps?.length) return null;
  return checkAllQueryJoins(querySpecs, joinPlan);
}

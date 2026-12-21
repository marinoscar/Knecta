/**
 * Effective trial timeout of an arm (DRD.2, #448; docs/specs/BENCHMARKS.md).
 *
 * A Deep research run is bounded by its own wall-time cap
 * (`dataAgent.research.maxDurationSeconds`) and then writes its report, so a
 * trial of a `deep_research` arm gets `max(trialTimeoutSeconds,
 * maxDurationSeconds + RESEARCH_REPORT_GRACE_SECONDS)`. A standard or
 * schema-only arm keeps `trialTimeoutSeconds`.
 */
import type { BenchmarkArm } from '../benchmarks.schemas';

/** Time a research run gets after `maxDurationSeconds` to write its report. */
export const RESEARCH_REPORT_GRACE_SECONDS = 60;

export function armTrialTimeoutSeconds(
  trialTimeoutSeconds: number,
  arm: Pick<BenchmarkArm, 'mode' | 'agentMode'>,
  researchMaxDurationSeconds: number | null | undefined,
): number {
  if (arm.agentMode !== 'deep_research' || arm.mode === 'schema_only') return trialTimeoutSeconds;
  if (typeof researchMaxDurationSeconds !== 'number' || !Number.isFinite(researchMaxDurationSeconds)) {
    return trialTimeoutSeconds;
  }
  return Math.max(trialTimeoutSeconds, Math.ceil(researchMaxDurationSeconds) + RESEARCH_REPORT_GRACE_SECONDS);
}

/** `dataAgent.research.maxDurationSeconds` of a settings snapshot, or null when it has none. */
export function snapshotResearchMaxDuration(snapshot: unknown): number | null {
  const dataAgent = isObject(snapshot) ? snapshot.dataAgent : undefined;
  const research = isObject(dataAgent) ? dataAgent.research : undefined;
  const value = isObject(research) ? research.maxDurationSeconds : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

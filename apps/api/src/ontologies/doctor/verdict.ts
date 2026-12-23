/** Counts and verdict of a check-up (OD.6, #574). Pure. Design record: docs/research/ontology-doctor.md, 6.4 and 6.7. */
import type { DoctorLayerSummary, DoctorSeverity, RawFinding } from './doctor.types';

/** The severities, the worst first: the order findings are listed in. */
export const DOCTOR_SEVERITIES: readonly DoctorSeverity[] = ['breaking', 'degraded', 'inconclusive', 'info'];

export type DoctorVerdict = 'healthy' | 'needs_attention' | 'needs_treatment';

export type DoctorCounts = Record<DoctorSeverity, number>;

export const emptyCounts = (): DoctorCounts => ({ breaking: 0, degraded: 0, inconclusive: 0, info: 0 });

/** Counts by severity. The caller passes the open findings: not folded, not acknowledged. */
export function countFindings(open: readonly Pick<RawFinding, 'severity'>[]): DoctorCounts {
  const counts = emptyCounts();
  for (const f of open) counts[f.severity] += 1;
  return counts;
}

/** A layer with its open findings by severity: what the run stores and returns. */
export interface DoctorLayerResult extends DoctorLayerSummary {
  openFindings: DoctorCounts;
}

export function layerResults(layers: readonly DoctorLayerSummary[], open: readonly Pick<RawFinding, 'layer' | 'severity'>[]): DoctorLayerResult[] {
  return layers.map((l) => ({ ...l, openFindings: countFindings(open.filter((f) => f.layer === l.layer)) }));
}

/** How many business concepts the open findings belong to. */
export function countAffectedConcepts(open: readonly Pick<RawFinding, 'concepts'>[]): number {
  return new Set(open.flatMap((f) => f.concepts)).size;
}

/**
 * True when a layer was not fully examined and no finding of it says so. Pass
 * every finding, folded and acknowledged ones included: a gap that a finding
 * reports is judged by that finding.
 */
export function hasUnreportedGap(layers: readonly DoctorLayerSummary[], findings: readonly Pick<RawFinding, 'layer' | 'severity'>[]): boolean {
  return layers.some(
    (l) =>
      (l.status === 'inconclusive' || l.status === 'skipped') && !findings.some((f) => f.layer === l.layer && f.severity === 'inconclusive'),
  );
}

/** What could not be checked is never healthy: `unreportedGap` (see `hasUnreportedGap`) needs attention too. */
export function verdictOf(counts: DoctorCounts, unreportedGap = false): DoctorVerdict {
  if (counts.breaking > 0) return 'needs_treatment';
  return counts.degraded > 0 || counts.inconclusive > 0 || unreportedGap ? 'needs_attention' : 'healthy';
}

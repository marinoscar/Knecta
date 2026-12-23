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
 * Layer notes that leave the layer examined, as they are written. Any other
 * note is a gap, so one that is missing here never makes a layer healthy.
 * `full_results_stale:<n>` is a gap: n known failures were not tested again.
 */
const INFORMATIVE_NOTES: ReadonlySet<string> = new Set(['full_results_stale']);

/** Informative with any count: `stored_checks_not_run:<n>` says what a full examination would add. */
const INFORMATIVE_COUNT = /^stored_checks_not_run:\d+$/;

/** True when a note of the layer says that something in it was not examined. */
export const hasGapNote = ({ notes = [] }: Pick<DoctorLayerSummary, 'notes'>): boolean =>
  notes.some((note) => !INFORMATIVE_NOTES.has(note) && !INFORMATIVE_COUNT.test(note));

/**
 * True when something could not be checked. Pass every finding, folded and
 * acknowledged ones included: acknowledging a finding does not check anything.
 * The status of a layer alone does not tell: one with issues can have a gap too.
 */
export function hasGap(layers: readonly DoctorLayerSummary[], findings: readonly Pick<RawFinding, 'severity'>[]): boolean {
  return (
    findings.some((f) => f.severity === 'inconclusive') ||
    layers.some((l) => l.status === 'inconclusive' || l.status === 'skipped' || hasGapNote(l))
  );
}

/** `counts` are of the open findings. With a gap (see `hasGap`) a run needs attention at best. */
export function verdictOf(counts: DoctorCounts, gap: boolean): DoctorVerdict {
  if (counts.breaking > 0) return 'needs_treatment';
  return counts.degraded > 0 || gap ? 'needs_attention' : 'healthy';
}

export interface DoctorJudgement {
  verdict: DoctorVerdict;
  counts: DoctorCounts;
  affectedConcepts: number;
  layers: DoctorLayerResult[];
}

/** The result of a run. Pass every finding: folded and acknowledged ones are not counted, but an inconclusive one is still a gap. */
export function judgeRun(
  layers: readonly DoctorLayerSummary[],
  findings: readonly (Pick<RawFinding, 'severity' | 'layer' | 'concepts'> & { fingerprint: string; causedBy: string | null })[],
  isAcknowledged: (fingerprint: string) => boolean = () => false,
): DoctorJudgement {
  const open = findings.filter((f) => f.causedBy === null && !isAcknowledged(f.fingerprint));
  const counts = countFindings(open);
  return {
    verdict: verdictOf(counts, hasGap(layers, findings)),
    counts,
    affectedConcepts: countAffectedConcepts(open),
    layers: layerResults(layers, open),
  };
}

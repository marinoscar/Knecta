/** Shared by the Ontology Doctor's check modules (OD.4, #572). Pure. */
import { DoctorCheckResult, DoctorSeverity, DoctorLayer, DoctorLayerStatus, RawFinding, Affects, Ref, emptyAffects } from '../doctor.types';

/** Names an evidence list holds at most; the count beside it is always the full one. */
export const MAX_EVIDENCE_NAMES = 50;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const sortedNames = (names: Iterable<string>): string[] => [...new Set(names)].sort(byText);

export const firstNames = (names: Iterable<string>): string[] => sortedNames(names).slice(0, MAX_EVIDENCE_NAMES);

/** The union of several impacts, deduplicated and sorted by key. */
export function mergeAffects(all: readonly Affects[]): Affects {
  if (all.length === 1) return all[0];
  const out = emptyAffects();
  for (const list of Object.keys(out) as (keyof Affects)[]) {
    const refs = new Map<string, Ref>();
    for (const affects of all) for (const ref of affects[list]) refs.set(ref.key, ref);
    out[list] = [...refs.values()].sort((a, b) => byText(a.key, b.key));
  }
  return out;
}

/**
 * A layer has `issues` with a breaking or degraded finding; it is
 * `inconclusive` when something in it could not be checked (`incomplete`, or an
 * inconclusive finding); `info` findings alone leave it `ok`.
 */
export function layerStatus(findings: readonly RawFinding[], incomplete: boolean): DoctorLayerStatus {
  if (findings.some((f) => f.severity === 'breaking' || f.severity === 'degraded')) return 'issues';
  return incomplete || findings.some((f) => f.severity === 'inconclusive') ? 'inconclusive' : 'ok';
}

const SEVERITIES: readonly DoctorSeverity[] = ['breaking', 'degraded', 'inconclusive', 'info'];

const STATUSES: readonly DoctorLayerStatus[] = ['issues', 'inconclusive', 'ok', 'skipped'];

/** Notes with one count per code: `code:2` and `code:1` are `code:3`. A note without a count is kept once. */
function mergeNotes(all: readonly string[]): string[] {
  const counts = new Map<string, number | null>();
  for (const note of all) {
    const [code, n] = note.split(':', 2);
    counts.set(code, n === undefined ? (counts.get(code) ?? null) : (counts.get(code) ?? 0) + Number(n));
  }
  return [...counts].map(([code, n]) => (n === null ? code : `${code}:${n}`));
}

/** Two results of one layer as one: the worse status, and the findings, notes and checked counts of both. */
export function mergeCheckResults(a: DoctorCheckResult, b: DoctorCheckResult): DoctorCheckResult {
  const notes = mergeNotes([...(a.layer.notes ?? []), ...(b.layer.notes ?? [])]);
  return {
    findings: [...a.findings, ...b.findings],
    layer: {
      layer: a.layer.layer,
      status: STATUSES[Math.min(STATUSES.indexOf(a.layer.status), STATUSES.indexOf(b.layer.status))],
      checked: a.layer.checked + b.layer.checked,
      ...(notes.length > 0 ? { notes } : {}),
    },
  };
}

/**
 * Findings in a stable order (code, then subject) with their layer summary. A
 * code and a subject key make one finding: where a malformed model has two
 * elements of one name, the worst is kept.
 */
export function checkResult(
  layer: DoctorLayer,
  findings: RawFinding[],
  summary: { checked: number; incomplete: boolean; notes: string[] },
): DoctorCheckResult {
  const sorted = [...findings].sort(
    (a, b) =>
      byText(a.code, b.code) ||
      byText(a.subject.key, b.subject.key) ||
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
  );
  return {
    findings: sorted.filter((f, i) => i === 0 || f.code !== sorted[i - 1].code || f.subject.key !== sorted[i - 1].subject.key),
    layer: {
      layer,
      status: layerStatus(sorted, summary.incomplete),
      checked: summary.checked,
      ...(summary.notes.length > 0 ? { notes: summary.notes } : {}),
    },
  };
}

/**
 * A reason code as a finding holds it. The codes of the authoring routes for a
 * dataset query (`QUERY_NOT_READ_ONLY`, `QUERY_DATASET_NOT_SUPPORTED_YET`) are
 * written in capitals; a finding's reason is in lower case, like every other.
 */
export const doctorReason = <T extends string | null | undefined>(code: T): T => (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? (code.toLowerCase() as T) : code);

/**
 * From what the checks raised to what is stored (OD.6, #574): identity,
 * folding, first-seen date and treatment. Pure.
 */
import type { CarriedFinding } from './carry-forward';
import type { DoctorEvidence, RawFinding, Treatment } from './doctor.types';
import { findingFingerprint } from './fingerprint';
import { foldFindings } from './fold-findings';
import { buildTreatment, type TreatmentContext } from './treatments';

/** A finding of the run: raised by it, or carried from the last full examination. */
export type RunFinding = RawFinding & Partial<Pick<CarriedFinding, 'firstSeenAt' | 'carriedFromRunId' | 'carriedFromCheckedAt'>>;

/** A finding of the run, before it has a row id. */
export interface PreparedFinding extends RunFinding {
  fingerprint: string;
  causedBy: string | null;
  treatment: Treatment;
  firstSeenAt: Date;
}

export interface PrepareFindingsInput {
  findings: readonly RunFinding[];
  /** When the previous completed run's findings were first seen, by fingerprint. */
  firstSeen: ReadonlyMap<string, Date>;
  now: Date;
  /** Of the model the checks read; null when the run loaded none, and no treatment can then be told. */
  treatment: TreatmentContext | null;
}

export const NO_TREATMENT: Treatment = { action: 'none', params: {}, alternatives: [] };

/**
 * The treatment of every finding is decided here and nowhere else. A folded
 * finding has none of its own: treating its cause treats it.
 */
function treatmentOf(finding: RawFinding & { causedBy: string | null }, ctx: TreatmentContext | null): Treatment {
  if (ctx && finding.causedBy === null) return buildTreatment(finding, ctx);
  return { ...NO_TREATMENT, params: {}, alternatives: [] };
}

/**
 * `reason` is a code. A parser's message after it (`parse_error: ...`) can
 * quote an expression, so only the code is kept, and nothing when it is none.
 */
function evidenceOf({ reason, ...evidence }: DoctorEvidence): DoctorEvidence {
  const code = typeof reason === 'string' ? reason.split(':', 1)[0].trim() : '';
  return /^[a-z0-9_]+$/.test(code) ? { ...evidence, reason: code } : evidence;
}

export function prepareFindings({ findings, firstSeen, now, treatment }: PrepareFindingsInput): PreparedFinding[] {
  return foldFindings(findings.map((f) => ({ ...f, evidence: evidenceOf(f.evidence), fingerprint: findingFingerprint(f) }))).map((f) => ({
    ...f,
    treatment: treatmentOf(f, treatment),
    firstSeenAt: f.firstSeenAt ?? firstSeen.get(f.fingerprint) ?? now,
  }));
}

/**
 * Findings of the last full examination that a quick check-up keeps (OD.10,
 * #578; design record, section 6.4.1). Pure. A full examination never carries:
 * it tests again.
 */
import { extractElements } from '../../semantic-models/elements/element-document';
import { FINDING_CATALOGUE, type RawFinding } from './doctor.types';

/**
 * Layer note: the model changed since the last full examination, so its results
 * are not kept. With a count, `full_results_stale:<n>`, they held n open
 * breaking or degraded findings that nothing has tested since: a gap in the
 * verdict (`verdict.ts`), so an edit alone never makes a known failure healthy.
 */
export const FULL_RESULTS_STALE = 'full_results_stale';

/** The latest completed full run of the ontology. */
export interface LastFullRun {
  id: string;
  modelHash: string | null;
  /** What changed after this it did not see. */
  startedAt?: Date;
  finishedAt: Date;
}

/** A finding as the full run stored it. */
export interface StoredFinding extends RawFinding {
  fingerprint: string;
  firstSeenAt: Date;
  /** The finding that explained it in that run. */
  causedBy?: string | null;
}

/**
 * `causedBy` is not carried: the quick check-up folds again, because the cause
 * the full run found on the warehouse may be gone.
 */
export interface CarriedFinding extends Omit<StoredFinding, 'causedBy'> {
  carriedFromRunId: string;
  carriedFromCheckedAt: Date;
}

/** What exists now. */
export interface CurrentSubjects {
  /** The stored document; never changed. */
  model: unknown;
  verifiedQueries: readonly { id: string; status: string; updatedAt: Date }[];
}

export interface CarryForwardInput {
  /** Null when the ontology never had a full examination. */
  fullRun: LastFullRun | null;
  /** Every finding of that run; only the full-tier ones are carried. */
  findings: readonly StoredFinding[];
  /** Hash of the model this check-up reads. */
  modelHash: string;
  current: CurrentSubjects;
  /** By fingerprint, at the time of this check-up. An acknowledged finding does not count, as in the verdict. */
  isAcknowledged?: (fingerprint: string) => boolean;
}

export interface CarryForwardResult {
  carried: CarriedFinding[];
  /** For the notes of the semantic model layer. */
  staleNote: typeof FULL_RESULTS_STALE | `${typeof FULL_RESULTS_STALE}:${number}` | null;
}

export function carryForward({ fullRun, findings, modelHash, current, isAcknowledged = () => false }: CarryForwardInput): CarryForwardResult {
  if (!fullRun) return { carried: [], staleNote: null };

  // The model hash says nothing about a verified query: one saved again since then has other SQL or a newer result
  const queries = new Set(
    current.verifiedQueries.filter((q) => q.status === 'active' && q.updatedAt.getTime() <= fullRun.finishedAt.getTime()).map((q) => q.id),
  );
  // #675: only the full examination reads rows of a dataset query, so only it sees a write the read-only
  // session refuses, and a query that fails once rows are read. Both codes are quick ones (the rules and
  // the run of zero rows raise them too), and these findings of them are kept
  const ofFullTier = findings.filter(
    (f) =>
      FINDING_CATALOGUE[f.code]?.tier === 'full' ||
      (f.code === 'query_not_read_only' && f.evidence.reason === 'write_refused') ||
      (f.code === 'query_dry_run_failed' && f.evidence.reason === 'fails_on_rows'),
  );

  if (fullRun.modelHash !== modelHash) {
    // An element that is gone still counts: under another name it may fail as before
    const known = ofFullTier.filter(
      (f) =>
        (f.severity === 'breaking' || f.severity === 'degraded') &&
        !f.causedBy &&
        !isAcknowledged(f.fingerprint) &&
        (f.subject.kind !== 'verified_query' || queries.has(f.subject.key)),
    ).length;
    return { carried: [], staleNote: known > 0 ? `${FULL_RESULTS_STALE}:${known}` : FULL_RESULTS_STALE };
  }

  const elements = new Set(extractElements(current.model).map((e) => `${e.kind}:${e.key}`));
  const exists = ({ subject }: RawFinding): boolean => {
    if (subject.kind === 'verified_query') return queries.has(subject.key);
    // `examination_incomplete` is about the examination, not about an element
    return subject.kind === 'ontology' || elements.has(`${subject.kind}:${subject.key}`);
  };

  return {
    carried: ofFullTier
      .filter(exists)
      .map(({ code, severity, layer, subject, concepts, affects, evidence, fingerprint, firstSeenAt }) => ({
        code,
        severity,
        layer,
        subject,
        concepts,
        affects,
        evidence,
        fingerprint,
        firstSeenAt,
        carriedFromRunId: fullRun.id,
        carriedFromCheckedAt: fullRun.finishedAt,
      })),
    staleNote: null,
  };
}

export interface SupersededInput extends Pick<CarryForwardInput, 'fullRun' | 'findings' | 'modelHash'> {
  /** The element rows this check-up read. */
  elements: readonly { kind: string; key: string; updatedAt: Date }[];
}

/**
 * Relationships whose stored failed check the last full examination replaced by
 * a proof of its own. It raises `relationship_check_failed` itself for every
 * one it could not decide on, so one it does not list was decided:
 *
 * - The proof failed too: one finding is enough, and the proof says more.
 * - It passed, or found orphan rows: that counts only when the row did not
 *   change since, because a newer check may have failed.
 */
export function relationshipsJudgedByFullRun({ fullRun, findings, modelHash, elements }: SupersededInput): Set<string> {
  if (!fullRun || fullRun.modelHash !== modelHash) return new Set();
  const keysOf = (code: RawFinding['code']) => new Set(findings.filter((f) => f.code === code).map((f) => f.subject.key));
  const undecided = keysOf('relationship_check_failed');
  const failed = keysOf('relationship_proof_failed');
  const seenUntil = (fullRun.startedAt ?? fullRun.finishedAt).getTime();
  return new Set(
    elements
      .filter((e) => e.kind === 'relationship' && !undecided.has(e.key) && (failed.has(e.key) || e.updatedAt.getTime() <= seenUntil))
      .map((e) => e.key),
  );
}

/** Codes of a stored check without a result, by the kind of element it is on. */
const INCONCLUSIVE_CHECK = { relationship: 'relationship_check_inconclusive', metric: 'metric_check_inconclusive' } as const;

export type InconclusiveChecks = Record<(typeof INCONCLUSIVE_CHECK)[keyof typeof INCONCLUSIVE_CHECK], Set<string>>;

/**
 * Elements whose stored check without a result (#627) the last full examination
 * replaced. It repeats that finding for every element it did not reach, so one
 * it does not list was tested:
 *
 * - It reported the element, whatever it found: one finding is enough, and a
 *   later check without a result adds nothing to it.
 * - The element passed: that counts only when the row did not change since.
 */
export function inconclusiveChecksReplaced({ fullRun, findings, modelHash, elements }: SupersededInput): InconclusiveChecks {
  const replaced = (kind: keyof typeof INCONCLUSIVE_CHECK): Set<string> => {
    if (!fullRun || fullRun.modelHash !== modelHash) return new Set();
    const ofKind = findings.filter((f) => f.subject.kind === kind);
    const notReached = new Set(ofKind.filter((f) => f.code === INCONCLUSIVE_CHECK[kind]).map((f) => f.subject.key));
    const reported = new Set(ofKind.filter((f) => FINDING_CATALOGUE[f.code]?.tier === 'full').map((f) => f.subject.key));
    const seenUntil = (fullRun.startedAt ?? fullRun.finishedAt).getTime();
    return new Set(
      elements
        .filter((e) => e.kind === kind && !notReached.has(e.key) && (reported.has(e.key) || e.updatedAt.getTime() <= seenUntil))
        .map((e) => e.key),
    );
  };
  return { relationship_check_inconclusive: replaced('relationship'), metric_check_inconclusive: replaced('metric') };
}

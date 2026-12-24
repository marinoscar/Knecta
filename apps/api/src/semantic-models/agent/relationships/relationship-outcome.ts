/**
 * What happens to a proposed relationship after its proof (SMQ.7, #315). Pure.
 *
 * - `passed`: in the model; `accepted` when it is a declared key that fully
 *   matches (every distinct value found, no orphan rows), else `needs_review`.
 * - `inconclusive`: in the model, `needs_review`, with the reason.
 * - `failed`: not in the model; kept as a rejected proposal (`in_model`
 *   false) with its Ossie fragment, so a person can still accept it.
 * - `not_checked` (`semanticModel.proveRelationships.enabled` off): in the
 *   model, `needs_review`, as before SMQ.7.
 *
 * Cardinality from the proof (`one_to_one` when the `from` side is unique,
 * else `many_to_one`) goes in the Knecta extension of the relationship.
 */
import type { OSIDataset, OSIRelationship } from '../osi/types';
import { AnyRelationshipProof, isCrossSourceProof } from './cross-source/prove-between';
import type { CheckedRelationship } from './relationship-progress';
import { ProposedRelationship, relationshipFragment } from './relationship-proposals';
import { readKnectaExtension } from '../osi/knecta-extensions';

export type RelationshipCheckStatus = 'passed' | 'failed' | 'inconclusive' | 'not_checked';

export interface RelationshipOutcome {
  /** Element key: the relationship name. */
  key: string;
  origin: ProposedRelationship['origin'];
  checkStatus: RelationshipCheckStatus;
  reasonCode?: string;
  reviewStatus: 'accepted' | 'needs_review' | 'rejected';
  inModel: boolean;
  /** Numbers and outcomes only. */
  evidence: Record<string, unknown>;
  fragment: OSIRelationship;
}

/** Selection and proof detail of the run report's `relationships` section. Counts only. */
export interface RunRelationshipsDetail {
  proofEnabled?: boolean;
  candidates?: number;
  declared?: number;
  picked?: number;
  modelProposed?: number;
  unknownIds?: number;
  droppedNames?: number;
  duplicateProposals?: number;
  notPicked?: number;
  /** The selection call answered nothing despite candidates and was retried once at temperature 0.2. */
  retried?: boolean;
  /** The selection call failed (after the retry): only declared keys went on to the proof. */
  selectionFailed?: boolean;
  /** Type-only naming candidates dropped because the target is not a declared unique key. */
  typeOnlyDropped?: number;
  /** Junction tables detected among the candidates. */
  junctions?: number;
  /** Junction datasets flagged `junction: true` (two or more of their relationships kept). */
  junctionDatasets?: number;
  checks?: { passed: number; inconclusive: number; failed: number; notChecked: number };
  reasons?: Record<string, number>;
  /** #645: the step for relationships between connections; absent when it did not run. */
  crossSource?: CrossSourceDetail;
}

/** Names, codes, counts and ratios. */
export interface CrossSourceDetail {
  /** Pairs that were proven: found in code, linked in the generation context, proposed by the model. */
  candidates: number;
  fromCode: number;
  fromContext: number;
  modelProposed: number;
  /** Pairs of the model's answer with a name that does not exist or cannot be a key. */
  dropped: number;
  /** Candidates over `semanticModel.crossSource.maxCandidates`: not checked. */
  overLimit: number;
  /** Candidates that the context says are not the same key. */
  excluded: Array<Pick<CheckedRelationship, 'fromDataset' | 'fromColumns' | 'toDataset' | 'toColumns'> & { reasonCode: string }>;
  /** Candidates whose proof failed, with their match rate. */
  rejected: CheckedRelationship[];
  /** The model call failed: the context was not read for links, and only candidates of code were proven. */
  selectionFailed: boolean;
  checks: NonNullable<RunRelationshipsDetail['checks']>;
  reasons: Record<string, number>;
}

export function outcomeOf(r: ProposedRelationship, proof: AnyRelationshipProof | null): RelationshipOutcome {
  if (!proof) {
    return {
      key: r.name,
      origin: r.origin,
      checkStatus: 'not_checked',
      reviewStatus: 'needs_review',
      inModel: true,
      evidence: { origin: r.origin, ...(r.candidateSource ? { candidateSource: r.candidateSource } : {}), nameEvidence: r.nameEvidence },
      fragment: relationshipFragment(r),
    };
  }
  const inModel = proof.checkStatus !== 'failed';
  const accepted = proof.checkStatus === 'passed' && r.origin === 'declared' && proof.fullyMatching;
  return {
    key: r.name,
    origin: r.origin,
    checkStatus: proof.checkStatus,
    ...(proof.reasonCode ? { reasonCode: proof.reasonCode } : {}),
    reviewStatus: !inModel ? 'rejected' : accepted ? 'accepted' : 'needs_review',
    inModel,
    evidence: { ...proof.evidence, ...(proof.cardinality ? { cardinality: proof.cardinality } : {}), fullyMatching: proof.fullyMatching },
    fragment: relationshipFragment(r, { cardinality: proof.cardinality, checkStatus: proof.checkStatus, crossSource: isCrossSourceProof(proof) }),
  };
}

export function countChecks(outcomes: RelationshipOutcome[]): { checks: NonNullable<RunRelationshipsDetail['checks']>; reasons: Record<string, number> } {
  const checks = { passed: 0, inconclusive: 0, failed: 0, notChecked: 0 };
  const reasons: Record<string, number> = {};
  for (const o of outcomes) {
    if (o.checkStatus === 'not_checked') checks.notChecked += 1;
    else checks[o.checkStatus] += 1;
    if (o.reasonCode) reasons[o.reasonCode] = (reasons[o.reasonCode] ?? 0) + 1;
  }
  return { checks, reasons };
}

/**
 * Mark junction datasets in their Knecta extension (`junction: true`) when at
 * least two of their relationships stayed in the model. Returns copies of the
 * datasets; the input is not changed.
 */
export function markJunctionDatasets(datasets: OSIDataset[], kept: ProposedRelationship[]): { datasets: OSIDataset[]; marked: string[] } {
  const counts = new Map<string, number>();
  for (const r of kept) if (r.junction) counts.set(r.from, (counts.get(r.from) ?? 0) + 1);
  const marked = [...counts.entries()].filter(([, n]) => n >= 2).map(([name]) => name);
  if (marked.length === 0) return { datasets, marked };
  return {
    marked,
    datasets: datasets.map((d) => {
      if (!marked.includes(d.name)) return d;
      const ext = { ...readKnectaExtension(d), junction: true };
      const others = (d.custom_extensions ?? []).filter((e) => Object.keys(readKnectaExtension({ custom_extensions: [e] })).length === 0);
      return { ...d, custom_extensions: [...others, { vendor_name: 'COMMON', data: JSON.stringify({ knecta: ext }) }] };
    }),
  };
}

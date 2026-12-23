/**
 * Proves the relationships of the stored model again on the warehouse (OD.10,
 * #578). It calls the proof itself and not the recheck service, which writes
 * to the model: nothing is stored here.
 */
import type { OSIDataset } from '../../../../semantic-models/agent/osi/types';
import {
  DEFAULT_PROOF_TIMEOUT_MS,
  proveRelationship,
  type ProofReasonCode,
  type RelationshipProof,
} from '../../../../semantic-models/agent/relationships/prove-relationship';
import type { ProposedRelationship } from '../../../../semantic-models/agent/relationships/relationship-proposals';
import { documentDatasets, proposalFromFragment } from '../../../../semantic-models/elements/relationship-recheck';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type DoctorEvidence, type DoctorFindingCode, type DoctorSeverity, type RawFinding } from '../../doctor.types';
import type { CrossSourceRelationshipProver } from './cross-source-prover';
import { examineElements, testedOn, warehouseOfDatasets, type ElementOutcome, type FullCheckContext, type FullCheckResult, type NoWarehouse } from './examination';
import { elementsToExamine, type ExaminedElementRow } from './model-elements';

export interface RelationshipProofInput {
  /** The stored document; never changed. */
  model: unknown;
  elements: readonly ExaminedElementRow[];
  index: DependencyIndex;
  /** Relationships whose failure is known (`knownFailures`): not proved, and not counted as unchecked. */
  known: ReadonlySet<string>;
  /** `ontologyDoctor.full.maxRelationships`. */
  max: number;
  /** `ontologyDoctor.full.orphanWarnPercent`. */
  orphanWarnPercent: number;
  /** Proves the relationships between two sources. */
  crossSource: CrossSourceRelationshipProver;
}

/** The proof ran and speaks against the join. Every other reason means it could not decide. */
const FAILED: Partial<Record<ProofReasonCode, DoctorSeverity>> = {
  join_empty: 'breaking',
  target_not_unique: 'degraded',
  low_containment: 'degraded',
  no_better_than_chance: 'degraded',
};

const percent = (part: number, whole: number): number => Math.round((part / whole) * 10_000) / 100;

/** Counts of the steps that ran. */
function evidenceOf({ evidence: e }: RelationshipProof): DoctorEvidence {
  const c = e.containment;
  return {
    ...(c ? { fromRows: c.fromRows, fromDistinct: c.fromDistinct, matchedDistinct: c.matchedDistinct } : {}),
    ...(c && e.orphanRows !== null ? { orphanRows: e.orphanRows } : {}),
    ...(c && e.orphanRows !== null && c.fromRows > 0 ? { orphanPercent: percent(e.orphanRows, c.fromRows) } : {}),
    ...(e.uniqueness.keyRows !== undefined ? { toKeyRows: e.uniqueness.keyRows } : {}),
    ...(e.uniqueness.keyDistinct !== undefined ? { toKeyDistinct: e.uniqueness.keyDistinct } : {}),
    ...(e.decoys.status === 'failed' && e.decoys.bestContainment !== undefined ? { otherColumnMatchPercent: percent(e.decoys.bestContainment, 1) } : {}),
    ...(e.castUsed ? { comparedAsText: true } : {}),
  };
}

/** `fromRows` leaves out rows with an empty key: they join nothing by design and are no orphans. */
function hasOrphans({ evidence }: RelationshipProof, warnPercent: number): boolean {
  const fromRows = evidence.containment?.fromRows ?? 0;
  const orphans = evidence.orphanRows ?? 0;
  return orphans > 0 && orphans * 100 >= warnPercent * fromRows;
}

/** Keys of relationships. `judged`: the proof decided on them, whichever way; `examined`: it ran, also without deciding. */
export async function runRelationshipProofs(
  ctx: FullCheckContext,
  input: RelationshipProofInput,
): Promise<FullCheckResult & { judged: string[]; examined: string[] }> {
  // A key that is only declared proves nothing about the rows: without it the proof counts them
  const datasets = documentDatasets(input.model).map((ds): OSIDataset => ({ ...ds, primary_key: undefined }));
  const elements = elementsToExamine(input.model, input.elements, 'relationship', input.known);

  const findingOf = (key: string, code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence): RawFinding => {
    const subject = doctorSubject.relationship(key);
    return { code, severity, layer: 'semantic_model', subject, concepts: input.index.conceptsOf(subject), affects: emptyAffects(), evidence };
  };

  /** Between two sources, or with an end whose source cannot be told. */
  const unplaced = async (key: string, relationship: ProposedRelationship, why: NoWarehouse): Promise<ElementOutcome> => {
    const [from, to] = [relationship.from, relationship.to].map((name) => ({
      dataset: datasets.find((d) => d.name === name),
      warehouse: ctx.warehouseOf?.(name) ?? null,
    }));
    if (why === 'source_unresolved' || !from.dataset || !from.warehouse || !to.dataset || !to.warehouse) {
      return { finding: findingOf(key, 'relationship_proof_inconclusive', 'inconclusive', { reason: 'source_unresolved' }) };
    }
    const verdict = await input.crossSource.prove({
      relationship,
      from: { dataset: from.dataset, warehouse: from.warehouse },
      to: { dataset: to.dataset, warehouse: to.warehouse },
      signal: ctx.gate.signal,
    });
    if (verdict.status === 'passed') return { finding: null };
    const evidence: DoctorEvidence = {
      ...verdict.evidence,
      reason: verdict.reason,
      sourceKeys: [from.warehouse.sourceKey!, to.warehouse.sourceKey!],
    };
    return {
      finding:
        verdict.status === 'failed'
          ? findingOf(key, 'relationship_proof_failed', verdict.severity, evidence)
          : findingOf(key, 'relationship_proof_inconclusive', 'inconclusive', evidence),
    };
  };

  const result = await examineElements(ctx, {
    layer: 'semantic_model',
    elements,
    max: input.max,
    place: ({ element, origin }) => {
      const { from, to } = proposalFromFragment(element.key, origin, element.fragment, datasets);
      return warehouseOfDatasets(ctx, [from, to]);
    },
    unplaced: ({ element, origin }, why) => unplaced(element.key, proposalFromFragment(element.key, origin, element.fragment, datasets), why),
    examine: async ({ element, origin }, { warehouse, client, lastFailure }) => {
      const proof = await proveRelationship(
        proposalFromFragment(element.key, origin, element.fragment, datasets),
        { connectionId: warehouse.connectionId, database: warehouse.databaseName, datasets, profiles: [], timeoutMs: DEFAULT_PROOF_TIMEOUT_MS },
        client,
      );
      const finding = (code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence) =>
        findingOf(element.key, code, severity, { ...evidence, ...testedOn(warehouse) });

      if (proof.checkStatus === 'passed') {
        return { finding: hasOrphans(proof, input.orphanWarnPercent) ? finding('relationship_orphan_rows', 'degraded', evidenceOf(proof)) : null };
      }
      const severity = proof.reasonCode && FAILED[proof.reasonCode];
      if (severity) return { finding: finding('relationship_proof_failed', severity, { reason: proof.reasonCode!, ...evidenceOf(proof) }) };
      // The proof takes a lost connection for a failed query
      const connectionFailed = lastFailure()?.class === 'connection';
      const reason = connectionFailed ? 'connection_failed' : (proof.reasonCode ?? 'query_failed');
      return { finding: finding('relationship_proof_inconclusive', 'inconclusive', { reason, ...evidenceOf(proof) }), connectionFailed };
    },
  });
  const keysAt = (positions: number[]) => positions.map((i) => elements[i].element.key);
  return { ...result, judged: keysAt(result.judged), examined: keysAt(result.examined) };
}

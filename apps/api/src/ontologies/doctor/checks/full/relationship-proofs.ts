/**
 * Proves the relationships of the stored model again on the warehouse (OD.10,
 * #578). It calls the proof itself and not the recheck service, which writes
 * to the model: nothing is stored here.
 */
import type { OSIDataset } from '../../../../semantic-models/agent/osi/types';
import type { CrossSourceProof, CrossSourceReasonCode } from '../../../../semantic-models/agent/relationships/cross-source/prove-across-sources';
import { isCrossSourceProof, type AnyRelationshipProof } from '../../../../semantic-models/agent/relationships/cross-source/prove-between';
import { DEFAULT_PROOF_TIMEOUT_MS, proveRelationship, type RelationshipProof } from '../../../../semantic-models/agent/relationships/prove-relationship';
import { documentDatasets, proposalFromFragment } from '../../../../semantic-models/elements/relationship-recheck';
import type { RunSource } from '../../../../semantic-models/sources/run-sources';
import { doctorReason } from '../check-helpers';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type DoctorEvidence, type DoctorFindingCode, type DoctorSeverity, type RawFinding } from '../../doctor.types';
import type { CrossSourceProver } from './cross-source-prover';
import { statedSourceKeys } from '../../../../semantic-models/sources/dataset-source';
import { examineElements, isEngineWarehouse, testedOn, warehouseOfDatasets, type FullCheckContext, type FullCheckResult, type WatchedWarehouse } from './examination';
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
  /** The sources of the model: with them a query dataset at either end is read through its query (#675). */
  sources?: readonly RunSource[];
  /** Proves the relationships between two sources. */
  crossSource: Pick<CrossSourceProver, 'prove'>;
}

/** The proof ran and speaks against the join. Every other reason means it could not decide. */
const FAILED: Partial<Record<CrossSourceReasonCode, DoctorSeverity>> = {
  join_empty: 'breaking',
  target_not_unique: 'degraded',
  low_containment: 'degraded',
  no_better_than_chance: 'degraded',
};

const percent = (part: number, whole: number): number => Math.round((part / whole) * 10_000) / 100;

/** Counts and ratios of the steps that ran. */
function evidenceOf(proof: AnyRelationshipProof): DoctorEvidence {
  const { uniqueness, decoys } = proof.evidence;
  return {
    ...(isCrossSourceProof(proof) ? keyCounts(proof) : rowCounts(proof)),
    ...(uniqueness.keyRows !== undefined ? { toKeyRows: uniqueness.keyRows } : {}),
    ...(uniqueness.keyDistinct !== undefined ? { toKeyDistinct: uniqueness.keyDistinct } : {}),
    ...(decoys.status === 'failed' && decoys.bestContainment !== undefined ? { otherColumnMatchPercent: percent(decoys.bestContainment, 1) } : {}),
  };
}

/** Between two sources the unit is a distinct key of the sample, not a row. */
function keyCounts({ evidence: e }: CrossSourceProof): DoctorEvidence {
  return {
    ...(e.sampledKeys !== null ? { sampledKeys: e.sampledKeys } : {}),
    ...(e.matchedKeys !== null ? { matchedKeys: e.matchedKeys } : {}),
    ...(e.matchRate !== null ? { matchRate: e.matchRate } : {}),
    ...(e.decoys.denseLeftOut ? { denseLeftOut: e.decoys.denseLeftOut } : {}),
    ...(e.zeroPaddingMatchRate !== undefined ? { zeroPaddingMatchRate: e.zeroPaddingMatchRate } : {}),
    // #676: the table of a dataset over several sources the proof stopped at
    ...(e.input ? { tables: [e.input.table], tableSources: [e.input.sourceKey] } : {}),
  };
}

function rowCounts({ evidence: e }: RelationshipProof): DoctorEvidence {
  const c = e.containment;
  return {
    ...(c ? { fromRows: c.fromRows, fromDistinct: c.fromDistinct, matchedDistinct: c.matchedDistinct } : {}),
    ...(c && e.orphanRows !== null ? { orphanRows: e.orphanRows } : {}),
    ...(c && e.orphanRows !== null && c.fromRows > 0 ? { orphanPercent: percent(e.orphanRows, c.fromRows) } : {}),
    ...(e.castUsed ? { comparedAsText: true } : {}),
  };
}

/** Rows, or sampled keys between two sources. Those with an empty key are left out: they join nothing by design and are no orphans. */
function hasOrphans(proof: AnyRelationshipProof, warnPercent: number): boolean {
  const [orphans, all] = isCrossSourceProof(proof)
    ? [(proof.evidence.sampledKeys ?? 0) - (proof.evidence.matchedKeys ?? 0), proof.evidence.sampledKeys ?? 0]
    : [proof.evidence.orphanRows ?? 0, proof.evidence.containment?.fromRows ?? 0];
  return orphans > 0 && orphans * 100 >= warnPercent * all;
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

  const result = await examineElements(ctx, {
    layer: 'semantic_model',
    elements,
    max: input.max,
    place: ({ element, origin }) => {
      const { from, to } = proposalFromFragment(element.key, origin, element.fragment, datasets);
      const [a, b] = [from, to].map((name) => ctx.warehouseOf?.(name));
      // One source can cover several databases of its connection, and a statement reads one.
      // #676: a dataset whose query reads several sources is always proven across sources, each
      // statement reading one dataset (as `proveBetween` does)
      if (a && b && (isEngineWarehouse(a) || isEngineWarehouse(b) || a.sourceKey !== b.sourceKey || a.databaseName.toLowerCase() !== b.databaseName.toLowerCase())) return [a, b];
      return warehouseOfDatasets(ctx, [from, to]);
    },
    unplaced: ({ element }) => ({ finding: findingOf(element.key, 'relationship_proof_inconclusive', 'inconclusive', { reason: 'source_unresolved' }) }),
    examine: async ({ element, origin }, from, to) => {
      const relationship = proposalFromFragment(element.key, origin, element.fragment, datasets);
      const { warehouse, client } = from;
      const proof: AnyRelationshipProof = to
        ? await input.crossSource.prove({ relationship, datasets, sources: input.sources, from, to, signal: AbortSignal.any([from, to].map((w) => ctx.gate.signalOf(w.warehouse))) })
        : await proveRelationship(
            relationship,
            { connectionId: warehouse.connectionId, database: warehouse.databaseName, datasets, profiles: [], timeoutMs: DEFAULT_PROOF_TIMEOUT_MS, sources: input.sources },
            client,
          );
      // The sources of each end: its own, or those the query of a dataset over several reads (#676)
      const keysOf = (w: WatchedWarehouse, name: string): string[] =>
        isEngineWarehouse(w.warehouse) ? statedSourceKeys(datasets.find((d) => d.name === name)) : [w.warehouse.sourceKey!];
      const where: DoctorEvidence = to ? { sourceKeys: [...new Set([...keysOf(from, relationship.from), ...keysOf(to, relationship.to)])] } : testedOn(warehouse);
      const finding = (code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence) => findingOf(element.key, code, severity, { ...evidence, ...where });

      if (proof.checkStatus === 'passed') {
        return { finding: hasOrphans(proof, input.orphanWarnPercent) ? finding('relationship_orphan_rows', 'degraded', evidenceOf(proof)) : null };
      }
      const severity = proof.reasonCode && FAILED[proof.reasonCode];
      if (severity) return { finding: finding('relationship_proof_failed', severity, { reason: proof.reasonCode!, ...evidenceOf(proof) }) };
      // The proof takes a lost connection for a failed query
      const connectionFailed = [from, to].some((w) => w?.lastFailure()?.class === 'connection');
      const reason = connectionFailed ? 'connection_failed' : doctorReason(proof.reasonCode ?? 'query_failed');
      const failed = to && [from, to].find((w) => w.lastFailure() !== null);
      return {
        // Between two sources, `sourceKey` is the one that could not be read
        finding: finding('relationship_proof_inconclusive', 'inconclusive', {
          reason,
          ...evidenceOf(proof),
          ...(failed ? testedOn(failed.warehouse) : {}),
          ...(isCrossSourceProof(proof) && proof.evidence.input ? { sourceKey: proof.evidence.input.sourceKey } : {}),
        }),
        connectionFailed,
      };
    },
  });
  const keysAt = (positions: number[]) => positions.map((i) => elements[i].element.key);
  return { ...result, judged: keysAt(result.judged), examined: keysAt(result.examined) };
}

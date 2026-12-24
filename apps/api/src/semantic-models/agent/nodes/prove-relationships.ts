import { Logger } from '@nestjs/common';
import { AgentStateType } from '../state';
import { SemanticModelsService } from '../../semantic-models.service';
import { SourceReads } from '../utils/source-reads';
import { isCrossSourceQueryDataset } from '../../sources/dataset-relation';
import { connectionOfDataset, namedSource, severalSources } from '../../sources/run-sources';
import { ProofRunner, ProveContext, proveRelationship, RelationshipProof } from '../relationships/prove-relationship';
import { RELATIONSHIP_CHECKED, checkedRelationship } from '../relationships/relationship-progress';
import { countChecks, markJunctionDatasets, outcomeOf, RelationshipOutcome } from '../relationships/relationship-outcome';

const logger = new Logger('ProveRelationships');

export interface ProveRelationshipsOptions {
  /** `semanticModel.proveRelationships.enabled`; off: every relationship `not_checked`, as before SMQ.7. */
  enabled: boolean;
  /** Time limit of one proof statement. */
  timeoutMs?: number;
  /** Relationships proven at once on one connection (default `SEMANTIC_MODEL_CONCURRENCY`, else 5). */
  concurrency?: number;
}

/**
 * `prove_relationships` (SMQ.7, #315): every proposed relationship, whatever
 * its origin, is checked against the data in code (`prove-relationship.ts`).
 * Passed and inconclusive relationships go in the model; failed ones stay out
 * and become rejected proposals (element rows written at persist). Logs hold
 * relationship names, outcomes and reason codes; never a value or SQL.
 */
export function createProveRelationshipsNode(
  runner: ProofRunner,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  options: ProveRelationshipsOptions,
) {
  return async (state: AgentStateType) => {
    const proposals = state.relationshipProposals ?? [];
    emitProgress({ type: 'step_start', step: 'prove_relationships', label: 'Proving Relationships' });

    const reads = new SourceReads(options.concurrency);
    let proofs: Array<RelationshipProof | null>;
    if (!options.enabled || proposals.length === 0) {
      proofs = proposals.map(() => null);
      if (!options.enabled && proposals.length > 0) {
        emitProgress({ type: 'text', content: `Relationship proof is switched off: ${proposals.length} relationships kept unchecked` });
      }
    } else {
      const ctx: Omit<ProveContext, 'connectionId' | 'database'> = {
        datasets: state.datasets,
        profiles: state.tableProfiles ?? [],
        timeoutMs: options.timeoutMs,
        sources: state.sources,
      };
      proofs = await Promise.all(
        proposals.map(async (r) => {
          // Both ends are in one source: candidates and proposals are made inside each
          const at = connectionOfDataset(state.datasets.find((d) => d.name === r.from), state.sources);
          if (!at) {
            // #676: a dataset whose query reads several sources is on no connection. The proof says why it
            // cannot be read here (before any statement), so the relationship is `inconclusive`, not silently unchecked
            const across = [r.from, r.to].some((name) => isCrossSourceQueryDataset(state.datasets.find((d) => d.name === name), state.sources ?? []));
            if (!across) return null;
            const proof = await proveRelationship(r, { ...ctx, connectionId: '', database: '' }, runner);
            logger.log(`Relationship ${r.name} (${r.origin}): ${proof.checkStatus}${proof.reasonCode ? ` ${proof.reasonCode}` : ''}`);
            emitProgress({ type: 'text', content: `Relationship ${r.name}: ${proof.checkStatus}${proof.reasonCode ? ` (${proof.reasonCode})` : ''}` });
            return proof;
          }
          return reads.run({ key: at.sourceKey, connectionId: at.connectionId }, async () => {
            const proof = await proveRelationship(r, { ...ctx, connectionId: at.connectionId, database: at.database }, runner);
            logger.log(`Relationship ${r.name} (${r.origin}): ${proof.checkStatus}${proof.reasonCode ? ` ${proof.reasonCode}` : ''}`);
            emitProgress({
              type: 'text',
              content: `Relationship ${r.name}: ${proof.checkStatus}${proof.reasonCode ? ` (${proof.reasonCode})` : ''}`,
              ...namedSource(at.sourceKey, state.sources),
            });
            // A run over several connections lists what it checked in each and between them (#645)
            if (severalSources(state.sources)) {
              emitProgress({ type: RELATIONSHIP_CHECKED, relationship: checkedRelationship(outcomeOf(r, proof)) });
            }
            return proof;
          });
        }),
      );
    }

    const outcomes: RelationshipOutcome[] = proposals.map((r, i) => outcomeOf(r, proofs[i]));
    const kept = proposals.filter((_, i) => outcomes[i].inModel);
    const relationships = outcomes.filter((o) => o.inModel).map((o) => o.fragment);
    const { datasets, marked } = markJunctionDatasets(state.datasets, kept);
    const { checks, reasons } = countChecks(outcomes);

    logger.log(
      `Relationships of run ${runId}: ${relationships.length} kept, ${checks.failed} rejected ` +
        `(${checks.passed} passed, ${checks.inconclusive} inconclusive, ${checks.notChecked} not checked)`,
    );

    await semanticModelsService
      .updateRunProgress(runId, {
        currentStep: 'prove_relationships',
        currentStepLabel: 'Proving Relationships',
        completedTables: state.datasets.length,
        totalTables: state.selectedTables.length,
        failedTables: state.failedTables,
        percentComplete: 88,
        tokensUsed: state.tokensUsed,
        tableStatus: [],
        steps: [],
      })
      .catch(() => {});

    emitProgress({ type: 'step_end', step: 'prove_relationships' });

    return {
      relationships,
      relationshipOutcomes: outcomes,
      datasets,
      sourceDurations: reads.durations(),
      ...(options.enabled ? { rejectedRelationshipCandidates: checks.failed } : {}),
      relationshipDetail: { proofEnabled: options.enabled, checks, reasons, junctionDatasets: marked.length },
    };
  };
}

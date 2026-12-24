import { AgentStateType } from '../state';
import { SemanticModelsService } from '../../semantic-models.service';
import { OSISemanticModel } from '../osi/types';
import { Logger } from '@nestjs/common';
import { injectRelationshipDataTypes } from '../utils/inject-field-data-types';
import { validateAndFixModel } from '../validation/structural-validator';
import { contextDatasets } from '../../regeneration/regeneration-graph';
import { mergeCounts, mergeRegeneration } from '../../regeneration/merge-regeneration';
import { liveColumnsOf } from '../../regeneration/persist-regeneration';
import { databasesLabel, fallbackModelName, severalSources } from '../../sources/run-sources';
import { readDomains, writeDomains } from '../../domains/domain-document';

const logger = new Logger('AssembleModel');

export function createAssembleModelNode(
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
) {
  return async (state: AgentStateType) => {
    const modelName = state.modelName || fallbackModelName(state.sources);

    // Flatten per-table metrics into a single array
    const allMetrics = [
      ...state.tableMetrics.flat(),
      ...state.modelMetrics,
    ];

    // Enrich relationship ai_context with join column data types
    injectRelationshipDataTypes(state.relationships, state.regeneration ? [...state.datasets, ...contextDatasets(state)] : state.datasets);

    // SMQ.16: a regeneration merges its partial document into the stored model
    if (state.regeneration) {
      const ctx = state.regeneration;
      let partial = JSON.parse(JSON.stringify({
        semantic_model: [{ name: modelName, datasets: state.datasets, relationships: state.relationships, metrics: allMetrics }],
      }));
      // SMQ.19: the run's domain suggestions travel on the partial document; the merge keeps
      // every domain and assignment the model already has
      if (state.domainProposal && Object.keys(state.domainProposal.assignments).length > 0) {
        // The list holds the model's own domains too, so an assignment to one of them is written
        partial = writeDomains(partial, [...readDomains(ctx.base).domains, ...state.domainProposal.domains], state.domainProposal.assignments);
      }
      // The validator's auto-fixes (missing ai_context, expressions) on the run's
      // own elements, so they compare with stored elements on content only
      validateAndFixModel(partial);
      const merge = mergeRegeneration({
        current: ctx.base,
        rows: ctx.baseRows,
        generated: partial,
        scope: { datasets: ctx.datasets, includeMetrics: ctx.includeMetrics },
        liveColumns: liveColumnsOf(state.tableProfiles ?? [], ctx.base, partial),
      });
      logger.log(`Regeneration of model ${ctx.semanticModelId} merged: ${JSON.stringify(mergeCounts(merge))}`);
      return {
        semanticModel: merge.document,
        regenerationGenerated: partial as unknown as Record<string, unknown>,
        regenerationOwned: merge.owned,
      };
    }

    // Build the full OSI semantic model
    let semanticModel: OSISemanticModel = {
      semantic_model: [{
        name: modelName,
        description: `Semantic model for ${databasesLabel(state.sources)}`,
        ai_context: state.modelAiContext || { synonyms: [], instructions: `Semantic model for the ${databasesLabel(state.sources)} ${severalSources(state.sources) ? 'databases' : 'database'}` },
        datasets: state.datasets,
        relationships: state.relationships,
        metrics: allMetrics,
      }],
    };

    // SMQ.19: suggested domains and the domain of each dataset (Knecta extension data)
    if (state.domainProposal && state.domainProposal.domains.length > 0) {
      semanticModel = writeDomains(semanticModel, state.domainProposal.domains, state.domainProposal.assignments) as unknown as OSISemanticModel;
    }

    // Update progress
    await semanticModelsService.updateRunProgress(runId, {
      currentStep: 'assemble_model',
      currentStepLabel: 'Assembling Model',
      completedTables: state.datasets.length,
      totalTables: state.selectedTables.length,
      failedTables: state.failedTables,
      percentComplete: 90,
      tokensUsed: state.tokensUsed,
      steps: [],
    }).catch(() => {});

    logger.log(`Assembled model "${modelName}" with ${state.datasets.length} datasets, ${state.relationships.length} relationships, ${allMetrics.length} metrics`);

    return {
      semanticModel: semanticModel as unknown as Record<string, unknown>,
    };
  };
}

import { StateGraph, END, START } from '@langchain/langgraph';
import { AgentState, AgentStateType } from './state';
import { createDiscoverAndGenerateNode } from './nodes/discover-and-generate';
import { createDiscoverRelationshipsNode } from './nodes/discover-relationships';
import { createGenerateRelationshipsNode } from './nodes/generate-relationships';
import { createAssembleModelNode } from './nodes/assemble-model';
import { createValidateModelNode } from './nodes/validate-model';
import { createPersistNode } from './nodes/persist-model';
import { createFailRunNode } from './nodes/fail-run';
import { PhaseTracker } from './report/phase-tracker';
import type { RunPhaseStatus } from './report/run-report';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SemanticModelsService } from '../semantic-models.service';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { SemanticModelPhaseModelMap, resolveGenerationModels } from './phase-models';

type NodeFn = (state: AgentStateType) => Promise<Partial<AgentStateType> & Record<string, unknown>>;

/**
 * Status of a finished phase for the run report (SMQ.2). Pure.
 */
export function phaseStatus(name: string, state: AgentStateType, out: Record<string, any>): RunPhaseStatus {
  switch (name) {
    case 'discover_and_generate': {
      const generated = (out.datasets ?? []).length;
      const failed = (out.failedTables ?? []).length;
      if (generated === 0 && (state.selectedTables?.length ?? 0) > 0) return 'failed';
      return failed > 0 ? 'partial' : 'done';
    }
    case 'discover_relationships':
    case 'generate_relationships':
      return state.datasets.length === 0 ? 'skipped' : 'done';
    case 'validate_model':
      if (out.validation?.fatal?.length > 0 || out.error) return 'failed';
      return out.review && !out.review.ran ? 'partial' : 'done';
    default:
      return 'done';
  }
}

/** Route after validation: a fatal issue (or no model) fails the run; nothing is saved as ready. */
export function routeAfterValidation(state: AgentStateType): 'persist_model' | 'fail_run' {
  if (!state.semanticModel) return 'fail_run';
  if (!state.validation || state.validation.fatal.length > 0) return 'fail_run';
  return 'persist_model';
}

export function buildAgentGraph(
  /** One model for every node, or one per phase (SMQ.3). */
  llm: BaseChatModel | SemanticModelPhaseModelMap,
  discoveryService: DiscoveryService,
  prisma: PrismaService,
  semanticModelsService: SemanticModelsService,
  connectionId: string,
  userId: string,
  databaseName: string,
  selectedSchemas: string[],
  selectedTables: string[],
  runId: string,
  emitProgress: (event: object) => void,
) {
  // SMQ.2: per-phase model calls, tokens, warehouse queries and time
  const tracker = new PhaseTracker();
  const models = resolveGenerationModels(llm);
  for (const model of new Set([models.describe, models.relationships, models.verifier])) tracker.attachTo(model);
  const discovery = tracker.countingProxy(discoveryService);

  const phase = (name: string, node: NodeFn) => async (state: AgentStateType) => {
    const started = Date.now();
    tracker.begin(name);
    try {
      const out = await node(state);
      const entry = tracker.end(name, phaseStatus(name, state, out ?? {}), Date.now() - started);
      return { ...out, phases: [entry] };
    } catch (error) {
      tracker.end(name, 'failed', Date.now() - started);
      throw error;
    }
  };

  const workflow = new StateGraph(AgentState)
    .addNode('discover_and_generate', phase('discover_and_generate', createDiscoverAndGenerateNode(
      models.describe, discovery, semanticModelsService, connectionId, userId, databaseName, runId, emitProgress,
    ) as NodeFn))
    .addNode('discover_relationships', phase('discover_relationships', createDiscoverRelationshipsNode(
      discovery, connectionId, databaseName, semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('generate_relationships', phase('generate_relationships', createGenerateRelationshipsNode(
      models.relationships, semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('assemble_model', phase('assemble_model', createAssembleModelNode(
      semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('validate_model', phase('validate_model', createValidateModelNode(
      models.verifier, semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('persist_model', createPersistNode(prisma))
    .addNode('fail_run', createFailRunNode(prisma))
    .addEdge(START, 'discover_and_generate')
    .addEdge('discover_and_generate', 'discover_relationships')
    .addEdge('discover_relationships', 'generate_relationships')
    .addEdge('generate_relationships', 'assemble_model')
    .addEdge('assemble_model', 'validate_model')
    .addConditionalEdges('validate_model', routeAfterValidation, ['persist_model', 'fail_run'])
    .addEdge('persist_model', END)
    .addEdge('fail_run', END);

  return workflow.compile();
}

import { StateGraph, END, START } from '@langchain/langgraph';
import { AgentState, AgentStateType } from './state';
import { createProfileTablesNode } from './nodes/profile-tables';
import { createDescribeDatasetsNode } from './nodes/describe-datasets';
import { createDiscoverRelationshipsNode } from './nodes/discover-relationships';
import { createGenerateRelationshipsNode } from './nodes/generate-relationships';
import { createProveRelationshipsNode } from './nodes/prove-relationships';
import { createAssembleModelNode } from './nodes/assemble-model';
import { createProposeMetricsNode } from './nodes/propose-metrics';
import { createCheckMetricsNode } from './nodes/check-metrics';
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
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS, semanticModelSettingsSchema } from '../../common/schemas/settings.schema';

/** Settings of the profile and describe steps (SMQ.6, #314). */
export interface GenerationSettings {
  sampleRows: number;
  maxSampleValues: number;
  columnsPerCall: number;
  /** `dataAgent.valueIndex.denyPatterns`: matching columns get no sample values */
  denyPatterns: string[];
  /** SMQ.7: `semanticModel.proveRelationships.enabled` */
  proveRelationships: boolean;
  /** SMQ.8: `semanticModel.metrics.maxPerModel` */
  metricsMaxPerModel: number;
  /** SMQ.8: `semanticModel.metrics.dryRun.enabled` */
  metricsDryRunEnabled: boolean;
}

export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  sampleRows: semanticModelSettingsSchema.parse({}).profiling.sampleRows,
  maxSampleValues: semanticModelSettingsSchema.parse({}).profiling.maxSampleValues,
  columnsPerCall: semanticModelSettingsSchema.parse({}).describe.columnsPerCall,
  denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS,
  proveRelationships: semanticModelSettingsSchema.parse({}).proveRelationships.enabled,
  metricsMaxPerModel: semanticModelSettingsSchema.parse({}).metrics.maxPerModel,
  metricsDryRunEnabled: semanticModelSettingsSchema.parse({}).metrics.dryRun.enabled,
};

type NodeFn = (state: AgentStateType) => Promise<Partial<AgentStateType> & Record<string, unknown>>;

/**
 * Status of a finished phase for the run report (SMQ.2). Pure.
 */
export function phaseStatus(name: string, state: AgentStateType, out: Record<string, any>): RunPhaseStatus {
  switch (name) {
    case 'profile_tables': {
      const profiles: any[] = out.tableProfiles ?? [];
      if (profiles.length === 0 && (state.selectedTables?.length ?? 0) > 0) return 'failed';
      const partial = (out.failedTables ?? []).length > 0 || profiles.some((p) => p.status !== 'profiled');
      return partial ? 'partial' : 'done';
    }
    case 'describe_datasets': {
      const generated = (out.datasets ?? []).length;
      const failed = (out.failedTables ?? []).length;
      if (generated === 0 && (state.selectedTables?.length ?? 0) > 0) return 'failed';
      return failed > 0 ? 'partial' : 'done';
    }
    case 'discover_relationships':
    case 'generate_relationships':
      return state.datasets.length === 0 ? 'skipped' : 'done';
    case 'prove_relationships':
      // SMQ.7: off, or nothing to prove: skipped; a statement that could not run: partial
      if (!state.relationshipProposals?.length || out.relationshipDetail?.proofEnabled === false) return 'skipped';
      return (out.relationshipOutcomes ?? []).some((o: any) => ['timeout', 'permission_denied', 'unsupported_engine', 'query_failed'].includes(o.reasonCode))
        ? 'partial'
        : 'done';
    case 'propose_metrics': {
      const answer = out.metricsProposal?.answer;
      if (answer === 'failed') return 'failed';
      return answer === 'skipped' ? 'skipped' : 'done';
    }
    case 'check_metrics': {
      const outcomes: any[] = out.metricOutcomes ?? [];
      if (outcomes.length === 0) return 'skipped';
      return outcomes.some((o) => o.kept && o.checkStatus === 'inconclusive') ? 'partial' : 'done';
    }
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
  /** SMQ.6: profiling and describe settings; defaults when omitted */
  generationSettings: Partial<GenerationSettings> = {},
) {
  const settings: GenerationSettings = { ...DEFAULT_GENERATION_SETTINGS, ...generationSettings };
  // SMQ.2: per-phase model calls, tokens, warehouse queries and time
  const tracker = new PhaseTracker();
  const models = resolveGenerationModels(llm);
  for (const model of new Set([models.describe, models.relationships, models.metrics, models.verifier])) tracker.attachTo(model);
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
    .addNode('profile_tables', phase('profile_tables', createProfileTablesNode(
      discovery, semanticModelsService, connectionId, databaseName, runId, emitProgress,
      { sampleRows: settings.sampleRows, maxSampleValues: settings.maxSampleValues, denyPatterns: settings.denyPatterns },
    ) as NodeFn))
    .addNode('describe_datasets', phase('describe_datasets', createDescribeDatasetsNode(
      models.describe, semanticModelsService, databaseName, runId, emitProgress,
      { columnsPerCall: settings.columnsPerCall },
    ) as NodeFn))
    .addNode('discover_relationships', phase('discover_relationships', createDiscoverRelationshipsNode(
      discovery, connectionId, databaseName, semanticModelsService, runId, emitProgress,
      { proveRelationships: settings.proveRelationships },
    ) as NodeFn))
    .addNode('generate_relationships', phase('generate_relationships', createGenerateRelationshipsNode(
      models.relationships, semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('prove_relationships', phase('prove_relationships', createProveRelationshipsNode(
      discovery, semanticModelsService, connectionId, databaseName, runId, emitProgress,
      { enabled: settings.proveRelationships },
    ) as NodeFn))
    // SMQ.8: one metrics call per model, then deterministic checks and a dry run
    .addNode('propose_metrics', phase('propose_metrics', createProposeMetricsNode(
      models.metrics, semanticModelsService, runId, emitProgress,
      { maxPerModel: settings.metricsMaxPerModel },
    ) as NodeFn))
    .addNode('check_metrics', phase('check_metrics', createCheckMetricsNode(
      discovery, connectionId, databaseName, semanticModelsService, runId,
      { dryRunEnabled: settings.metricsDryRunEnabled },
    ) as NodeFn))
    .addNode('assemble_model', phase('assemble_model', createAssembleModelNode(
      semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('validate_model', phase('validate_model', createValidateModelNode(
      models.verifier, semanticModelsService, runId, emitProgress,
    ) as NodeFn))
    .addNode('persist_model', createPersistNode(prisma))
    .addNode('fail_run', createFailRunNode(prisma))
    .addEdge(START, 'profile_tables')
    .addEdge('profile_tables', 'describe_datasets')
    .addEdge('describe_datasets', 'discover_relationships')
    .addEdge('discover_relationships', 'generate_relationships')
    .addEdge('generate_relationships', 'prove_relationships')
    // SMQ.8 runs after the proof: metrics see only the relationships that were kept
    .addEdge('prove_relationships', 'propose_metrics')
    .addEdge('propose_metrics', 'check_metrics')
    .addEdge('check_metrics', 'assemble_model')
    .addEdge('assemble_model', 'validate_model')
    .addConditionalEdges('validate_model', routeAfterValidation, ['persist_model', 'fail_run'])
    .addEdge('persist_model', END)
    .addEdge('fail_run', END);

  return workflow.compile();
}

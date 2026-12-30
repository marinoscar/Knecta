import { StateGraph, END, START } from '@langchain/langgraph';
import { AgentState, AgentStateType } from './state';
import { createReadContextNode, type RunContextReader } from './nodes/read-context';
import { createProfileTablesNode } from './nodes/profile-tables';
import { createCollectEvidenceNode, type RunEvidence } from './nodes/collect-evidence';
import { createDescribeDatasetsNode } from './nodes/describe-datasets';
import { describeFailure } from './describe/describe-failure';
import { createDiscoverRelationshipsNode } from './nodes/discover-relationships';
import { createGenerateRelationshipsNode } from './nodes/generate-relationships';
import { createProveRelationshipsNode } from './nodes/prove-relationships';
import { createAssembleModelNode } from './nodes/assemble-model';
import { createProposeMetricsNode } from './nodes/propose-metrics';
import { createSuggestDomainsNode } from './nodes/suggest-domains';
import { createCheckMetricsNode } from './nodes/check-metrics';
import { createVerifyModelNode } from './nodes/verify-model';
import { createRepairModelNode, routeAfterRepair } from './nodes/repair-model';
import { isRepairable } from './verify/verify-findings';
import { createPersistNode } from './nodes/persist-model';
import { createFailRunNode } from './nodes/fail-run';
import { createRegenerationPersistNode } from '../regeneration/persist-regeneration';
import { limitFindingsToRun, scopedNode } from '../regeneration/regeneration-graph';
import { createCrossSourceRelationshipsNode } from './nodes/cross-source-relationships';
import { severalSources } from '../sources/run-sources';
import { PhaseTracker } from './report/phase-tracker';
import type { RunPhaseStatus } from './report/run-report';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { RunProgress } from './run-progress';
import { stepEnd } from './step-end';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { checkRunPrompts } from './context-check';
import type { PhaseWindows } from '../context/phase-windows';
import type { ContextShares } from '../context/context-selection';
import { SemanticModelPhaseModelMap, resolveGenerationModels } from './phase-models';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS, resolveDataAgentSettings, semanticModelSettingsSchema } from '../../common/schemas/settings.schema';

/** Settings of the profile and describe steps (SMQ.6, #314). */
export interface GenerationSettings {
  sampleRows: number;
  maxSampleValues: number;
  /** #1345: `semanticModel.profiling.randomSample` */
  randomSample?: boolean;
  columnsPerCall: number;
  /** `dataAgent.valueIndex.denyPatterns`: matching columns get no sample values */
  denyPatterns: string[];
  /** `semanticModel.queryDatasets.testTimeoutSeconds`: time limit of a statement over a query dataset (#673). */
  queryTimeoutSeconds?: number;
  /** SMQ.7: `semanticModel.proveRelationships.enabled` */
  proveRelationships: boolean;
  /** SMQ.8: `semanticModel.metrics.maxPerModel` */
  metricsMaxPerModel: number;
  /** SMQ.8: `semanticModel.metrics.dryRun.enabled` */
  metricsDryRunEnabled: boolean;
  /** SMQ.9: `semanticModel.verifier.enabled` */
  verifierEnabled: boolean;
  /** SMQ.9: `semanticModel.verifier.tokenBudget` */
  verifierTokenBudget: number;
  /** SMQ.19: `semanticModel.domains.enabled` */
  domainsEnabled: boolean;
  /** SMQ.19: `semanticModel.domains.max` */
  domainsMax: number;
  /** SMC.10: `semanticModel.crossSource` */
  crossSource: { enabled: boolean; sampleKeys: number; maxCandidates: number };
  /** SCE.13: `semanticModel.evidence`, with `dataAgent.valueIndex.maxValuesPerField` */
  evidence: { enabled: boolean; views: { enabled: boolean }; queryHistory: { maxStatements: number }; minFingerprints: number; maxValuesPerField: number };
  /** SMC.7: the model of each phase and its context window; an absent or unknown one is not checked */
  windows: PhaseWindows;
  /** SCE.5: `semanticModel.context.wholeShare` and `callShare` */
  context: ContextShares;
}

export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  sampleRows: semanticModelSettingsSchema.parse({}).profiling.sampleRows,
  maxSampleValues: semanticModelSettingsSchema.parse({}).profiling.maxSampleValues,
  columnsPerCall: semanticModelSettingsSchema.parse({}).describe.columnsPerCall,
  denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS,
  proveRelationships: semanticModelSettingsSchema.parse({}).proveRelationships.enabled,
  metricsMaxPerModel: semanticModelSettingsSchema.parse({}).metrics.maxPerModel,
  metricsDryRunEnabled: semanticModelSettingsSchema.parse({}).metrics.dryRun.enabled,
  verifierEnabled: semanticModelSettingsSchema.parse({}).verifier.enabled,
  verifierTokenBudget: semanticModelSettingsSchema.parse({}).verifier.tokenBudget,
  domainsEnabled: semanticModelSettingsSchema.parse({}).domains.enabled,
  domainsMax: semanticModelSettingsSchema.parse({}).domains.max,
  crossSource: semanticModelSettingsSchema.parse({}).crossSource,
  evidence: { ...semanticModelSettingsSchema.parse({}).evidence, maxValuesPerField: resolveDataAgentSettings(undefined).valueIndex.maxValuesPerField },
  windows: {},
  context: semanticModelSettingsSchema.parse({}).context,
};

type NodeFn = (state: AgentStateType, config?: { signal?: AbortSignal }) => Promise<Partial<AgentStateType> & Record<string, unknown>>;

/** Reasons of a relationship proof whose statements could not run. */
const COULD_NOT_RUN = ['timeout', 'permission_denied', 'unsupported_engine', 'query_failed', 'duckdb_failed'];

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
    case 'read_context':
      if (!out.context) return 'skipped';
      return out.context.report().files.notRead.length > 0 ? 'partial' : 'done';
    case 'collect_evidence':
      if (!out.evidence) return 'skipped';
      return out.evidence.sources.some((s: { status: string }) => s.status === 'failed' || s.status === 'partial') ? 'partial' : 'done';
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
      return (out.relationshipOutcomes ?? []).some((o: any) => COULD_NOT_RUN.includes(o.reasonCode)) ? 'partial' : 'done';
    case 'cross_source_relationships': {
      const detail = out.relationshipDetail?.crossSource;
      if (!detail) return 'skipped';
      return detail.selectionFailed || Object.keys(detail.reasons).some((r) => COULD_NOT_RUN.includes(r)) ? 'partial' : 'done';
    }
    case 'suggest_domains': {
      // SMQ.19: a fallback to the schema domains is partial; nothing usable is failed
      const answer = out.domainProposal?.report?.answer;
      if (answer === 'failed') return 'failed';
      if (answer === 'schema_only') return 'partial';
      return answer === 'skipped' ? 'skipped' : 'done';
    }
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
    case 'verify_model': {
      if (out.validation?.fatal?.length > 0 || out.error) return 'failed';
      // SMQ.9: this pass's reviewer; switched off counts as skipped
      if (out.review?.skippedReason === 'verifier_disabled') return 'skipped';
      const passes: any[] = out.review?.passes ?? [];
      const last = passes[passes.length - 1];
      return !last || last.reviewer !== 'ran' ? 'partial' : 'done';
    }
    case 'repair_model': {
      const repairs = out.repairs;
      if (!repairs || !repairs.ran) return 'failed';
      return repairs.notApplied > 0 ? 'partial' : 'done';
    }
    default:
      return 'done';
  }
}

/**
 * Route after verification (SMQ.9): a fatal issue fails the run; open
 * findings with a suggested fix on the first pass go to the single repair;
 * otherwise the model is saved (findings left open are recorded). A second
 * verify pass never triggers a second repair.
 */
export function routeAfterVerify(state: AgentStateType): 'persist_model' | 'fail_run' | 'repair_model' {
  const route = routeAfterValidation(state);
  if (route === 'fail_run') return route;
  if (!state.repairAttempted && (state.verifyPasses ?? 0) <= 1 && (state.verifyFindings ?? []).some(isRepairable)) {
    return 'repair_model';
  }
  return 'persist_model';
}

/** Route after validation: a fatal issue (or no model) fails the run; nothing is saved as ready. */
export function routeAfterValidation(state: AgentStateType): 'persist_model' | 'fail_run' {
  if (!state.semanticModel) return 'fail_run';
  if (!state.validation || state.validation.fatal.length > 0) return 'fail_run';
  return 'persist_model';
}

/** Route after describing: without a dataset there is nothing to go on with (#1370). */
export function routeAfterDescribe(state: AgentStateType): 'discover_relationships' | 'fail_run' {
  return describeFailure(state) ? 'fail_run' : 'discover_relationships';
}

/** Route after the proof inside each source: the step across sources runs only when there are several (#644). */
export function routeAfterProof(state: AgentStateType): 'cross_source_relationships' | 'suggest_domains' {
  return severalSources(state.sources ?? []) ? 'cross_source_relationships' : 'suggest_domains';
}

/** The graph of a run. Its sources and tables are in the state (`runScope`), so one graph serves any number of them. */
export function buildAgentGraph(
  /** One model for every node, or one per phase (SMQ.3). */
  llm: BaseChatModel | SemanticModelPhaseModelMap,
  discoveryService: DiscoveryService,
  prisma: PrismaService,
  progress: RunProgress,
  runId: string,
  emitProgress: (event: object) => void,
  /** SMQ.6: profiling and describe settings; defaults when omitted */
  generationSettings: Partial<GenerationSettings> = {},
  /** SCE.13: where the claims from SQL go, and where the SQL files of the run are */
  evidence?: RunEvidence,
  /** Called once a regeneration run has merged into its model (OD.13) */
  onModelMerged?: (semanticModelId: string) => void,
  /** SCE.5: where the parts of the context are; without it a run has its `instructions` only */
  contextReader?: RunContextReader,
) {
  const settings: GenerationSettings = { ...DEFAULT_GENERATION_SETTINGS, ...generationSettings };
  // SMQ.2: per-phase model calls, tokens, warehouse queries and time
  const tracker = new PhaseTracker();
  const models = resolveGenerationModels(llm);
  for (const model of new Set([models.describe, models.relationships, models.metrics, models.verifier, models.repair, models.domains])) tracker.attachTo(model);
  const discovery = tracker.countingProxy(discoveryService);
  const { windows } = settings;
  const describeNode = createDescribeDatasetsNode(
    models.describe, progress, emitProgress,
    { columnsPerCall: settings.columnsPerCall, window: windows.describe },
  );

  // SMQ.16: a regeneration limits each node to the tables in scope (no-op for a new model)
  const phase = (name: string, node: NodeFn) => async (state: AgentStateType, config?: { signal?: AbortSignal }) => {
    await progress.nodeStarted(name);
    const started = Date.now();
    tracker.begin(name);
    let entry: ReturnType<PhaseTracker['end']>;
    let out: Awaited<ReturnType<NodeFn>>;
    try {
      out = await scopedNode(name, node)(state, config);
      if (name === 'verify_model') out = limitFindingsToRun(out ?? {}, state);
      entry = tracker.end(name, phaseStatus(name, state, out ?? {}), Date.now() - started);
    } catch (error) {
      tracker.end(name, 'failed', Date.now() - started);
      throw error;
    }
    await progress.nodeEnded(name, stepEnd(name, entry.status, state, out ?? {}, settings));
    return { ...out, phases: [entry] };
  };
  /** The nodes that end the run: outside the phases of the report. */
  const last = <T>(name: string, node: (state: AgentStateType) => Promise<T>) => async (state: AgentStateType) => {
    await progress.nodeStarted(name);
    const out = await node(state);
    await progress.nodeEnded(name, null);
    return out;
  };

  const workflow = new StateGraph(AgentState)
    // SCE.5: before the warehouse is read, so that a context that does not fit ends the run at once
    .addNode('read_context', phase('read_context', createReadContextNode(progress, runId, settings, contextReader) as NodeFn))
    .addNode('profile_tables', phase('profile_tables', createProfileTablesNode(
      discovery, progress, emitProgress,
      {
        sampleRows: settings.sampleRows,
        maxSampleValues: settings.maxSampleValues,
        randomSample: settings.randomSample,
        denyPatterns: settings.denyPatterns,
        queryTimeoutSeconds: settings.queryTimeoutSeconds,
      },
    ) as NodeFn))
    // SCE.13: views, SQL files and query history; its claims are stored, and the steps below use them
    .addNode('collect_evidence', phase('collect_evidence', createCollectEvidenceNode(
      discovery, progress, runId,
      { ...settings.evidence, denyPatterns: settings.denyPatterns },
      evidence,
    ) as NodeFn))
    .addNode('describe_datasets', phase('describe_datasets', (async (state) => {
      // SMC.7: the first model call comes next; a context that does not fit fails the run here
      checkRunPrompts(state, settings);
      return describeNode(state);
    }) as NodeFn))
    .addNode('discover_relationships', phase('discover_relationships', createDiscoverRelationshipsNode(
      discovery, emitProgress,
      { proveRelationships: settings.proveRelationships, minFingerprints: settings.evidence.minFingerprints },
    ) as NodeFn))
    .addNode('generate_relationships', phase('generate_relationships', createGenerateRelationshipsNode(
      models.relationships, emitProgress, windows.relationships,
    ) as NodeFn))
    .addNode('prove_relationships', phase('prove_relationships', createProveRelationshipsNode(
      discovery, progress, runId, emitProgress,
      { enabled: settings.proveRelationships },
    ) as NodeFn))
    // SMC.10: only with several sources; keys are compared in DuckDB
    .addNode('cross_source_relationships', phase('cross_source_relationships', createCrossSourceRelationshipsNode(
      models.relationships, discovery, progress, runId, emitProgress,
      { ...settings.crossSource, minFingerprints: settings.evidence.minFingerprints, window: windows.relationships },
    ) as NodeFn))
    // SMQ.19: a business domain per dataset (schemas, then one model call)
    .addNode('suggest_domains', phase('suggest_domains', createSuggestDomainsNode(
      models.domains, runId, emitProgress,
      { enabled: settings.domainsEnabled, max: settings.domainsMax, window: windows.domains },
    ) as NodeFn))
    // SMQ.8: one metrics call per model, then deterministic checks and a dry run
    .addNode('propose_metrics', phase('propose_metrics', createProposeMetricsNode(
      models.metrics, runId, emitProgress,
      { maxPerModel: settings.metricsMaxPerModel, window: windows.metrics },
    ) as NodeFn))
    .addNode('check_metrics', phase('check_metrics', createCheckMetricsNode(
      discovery, progress, runId,
      { dryRunEnabled: settings.metricsDryRunEnabled, denyPatterns: settings.denyPatterns },
      // #563: one call for the metrics the warehouse refused
      { llm: models.metrics, emitProgress, window: windows.metrics },
    ) as NodeFn))
    .addNode('assemble_model', phase('assemble_model', createAssembleModelNode(
      emitProgress,
    ) as NodeFn))
    // SMQ.9: verify (structural, Ossie, consistency, reviewer), then at most one repair
    .addNode('verify_model', phase('verify_model', createVerifyModelNode(
      models.verifier, runId, emitProgress,
      { enabled: settings.verifierEnabled, tokenBudget: settings.verifierTokenBudget, window: windows.verifier },
    ) as NodeFn))
    .addNode('repair_model', phase('repair_model', createRepairModelNode(
      models.repair, runId, emitProgress, windows.repair,
    ) as NodeFn))
    // SMQ.16: a regeneration merges into its model instead of creating one
    .addNode('persist_model', last('persist_model', async (state): Promise<Partial<AgentStateType>> =>
      state.regeneration ? createRegenerationPersistNode(prisma, onModelMerged)(state, evidence?.store) : createPersistNode(prisma, evidence?.store)(state)))
    .addNode('fail_run', last('fail_run', createFailRunNode(prisma)))
    .addEdge(START, 'read_context')
    .addEdge('read_context', 'profile_tables')
    .addEdge('profile_tables', 'collect_evidence')
    .addEdge('collect_evidence', 'describe_datasets')
    .addConditionalEdges('describe_datasets', routeAfterDescribe, ['discover_relationships', 'fail_run'])
    .addEdge('discover_relationships', 'generate_relationships')
    .addEdge('generate_relationships', 'prove_relationships')
    // SMQ.19 and SMQ.8 run after the proof: both see only the relationships that were kept
    .addConditionalEdges('prove_relationships', routeAfterProof, ['cross_source_relationships', 'suggest_domains'])
    .addEdge('cross_source_relationships', 'suggest_domains')
    .addEdge('suggest_domains', 'propose_metrics')
    .addEdge('propose_metrics', 'check_metrics')
    .addEdge('check_metrics', 'assemble_model')
    .addEdge('assemble_model', 'verify_model')
    .addConditionalEdges('verify_model', routeAfterVerify, ['repair_model', 'persist_model', 'fail_run'])
    .addConditionalEdges('repair_model', routeAfterRepair, ['verify_model', 'persist_model'])
    .addEdge('persist_model', END)
    .addEdge('fail_run', END);

  return workflow.compile();
}

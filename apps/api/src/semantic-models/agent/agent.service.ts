import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { LlmNotConfiguredException } from '../../llm/provider-failure';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { announceModelChange } from '../semantic-model-events';
import type { RunProgress } from './run-progress';
import { buildAgentGraph } from './graph';
import { OsiSpecService } from './osi/osi-spec.service';
import { SemanticModelTracer } from './utils/semantic-model-tracer';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { loadRunScope, queryRunTables, runTableName, severalSources, withSourceKeys } from '../sources/run-sources';
import type { TableReference } from '../sources/run-selection';
import type { RegenerationContext } from '../regeneration/regeneration-types';
import { resolveSemanticModelAgentConfig } from '../domains/domains-llm';
import { EvidenceStore } from '../evidence/evidence-store';
import { RunContextService } from '../context/run-context.service';
import { RunHistoryService } from '../evidence/run-history.service';
import { SchemaTablesService } from '../context/schema-tables.service';
import { phaseWindow, type PhaseWindows } from '../context/phase-windows';

@Injectable()
export class AgentService {
  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly osiSpecService: OsiSpecService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly evidenceStore?: EvidenceStore,
    @Optional() private readonly runContext?: RunContextService,
    @Optional() private readonly runHistory?: RunHistoryService,
    @Optional() private readonly schemaTables?: SchemaTablesService,
  ) {}

  /**
   * The provider type and model a run with `llmProvider` answers on (the
   * default provider when none is given), for recording and pricing its
   * tokens (BM.19). Reads settings only; makes no model call.
   */
  async describeLlm(llmProvider?: string): Promise<{ provider: string; model: string }> {
    const { provider, agentConfig } = await this.resolveAgentConfig(llmProvider);
    const model = await this.llmService.resolveModelName(provider, agentConfig);
    return { provider, model };
  }

  /** What an administrator stated about the models of a run's provider, for the cost of its calls (BM.19). */
  modelFacts(provider: string) {
    return this.llmService.modelFacts(provider);
  }

  /**
   * The provider a run answers on and its `agentConfigs.semanticModel` entry
   * (SMQ.3, #311). The provider is resolved first (the default provider when
   * none is given), so the entry of the default provider applies; before, the
   * lookup used the empty key and the settings were never read.
   */
  async resolveAgentConfig(llmProvider?: string) {
    return resolveSemanticModelAgentConfig(this.llmService, this.systemSettingsService, llmProvider);
  }

  /** 409 `LLM_NOT_CONFIGURED` when a run could not build its models. Reads settings only; makes no model call. */
  async assertLlmConfigured(): Promise<void> {
    await this.phaseModels();
  }

  /**
   * One model per phase (SMQ.3): the phase entry of `agentConfigs.semanticModel`
   * wins over the provider-level values. `callTimeoutSeconds` is for a call
   * inside a request (#828): a run in the background has none.
   */
  private async phaseModels(llmProvider?: string) {
    const { provider, agentConfig, client, facts } = await this.resolveAgentConfig(llmProvider);
    try {
      return { provider, facts, maxOutputTokens: client.maxOutputTokens, ...(await this.llmService.getSemanticModelPhaseModels(provider, agentConfig, { ...client, timeoutMs: undefined })) };
    } catch (error) {
      // What `LlmService` throws for a provider that is missing or lacks a setting
      if (error instanceof BadRequestException) throw new LlmNotConfiguredException('semantic model generation');
      throw error;
    }
  }

  /**
   * The graph of a run and its first state. `selection` is what the run reads
   * (`selectionOfRun`), in one source or several.
   */
  async createAgentGraph(
    selection: readonly TableReference[],
    userId: string,
    runId: string,
    progress: RunProgress,
    emitProgress: (event: object) => void,
    llmProvider?: string,
    modelName?: string,
    instructions?: string,
    /** SMQ.16: regenerate part of an existing model (merged into it, never a new model) */
    regeneration?: RegenerationContext | null,
  ) {
    const scope = await loadRunScope(this.prisma, selection, regeneration?.semanticModelId);
    const { sources, added } = scope;
    // The query datasets a regeneration describes again are read through their query, after the tables (#673)
    const tables = [...scope.tables, ...queryRunTables(regeneration?.queryDatasets ?? [], regeneration?.base, sources)];
    if (regeneration && severalSources(sources)) {
      // The stored datasets name their source from the start, as they will when the run is merged
      const modelSources = sources.filter((s) => !added.includes(s));
      regeneration = { ...regeneration, base: withSourceKeys(regeneration.base, modelSources) };
    }
    const selectedTables = tables.map(runTableName);

    const { provider, facts, models, info, maxOutputTokens } = await this.phaseModels(llmProvider);

    // One llm_traces row per LLM call of the run, written as each call ends.
    const tracer = new SemanticModelTracer(runId, provider, info, (row) =>
      this.prisma.llmTrace.create({ data: row, select: { id: true } }),
    );

    // Profiling and describe settings (SMQ.6); deny patterns of the value index
    const systemSettings = await this.systemSettingsService.getSettings();
    const semanticModelSettings = resolveSemanticModelSettings(systemSettings?.semanticModel);
    const windows = Object.fromEntries(
      Object.entries(info ?? {}).map(([phase, i]) => [phase, phaseWindow(phase, { provider, info: i, facts }, maxOutputTokens)]),
    ) as PhaseWindows;
    const { denyPatterns, maxValuesPerField } = resolveDataAgentSettings(systemSettings?.dataAgent).valueIndex;
    const generationSettings = {
      sampleRows: semanticModelSettings.profiling.sampleRows,
      maxSampleValues: semanticModelSettings.profiling.maxSampleValues,
      randomSample: semanticModelSettings.profiling.randomSample,
      columnsPerCall: semanticModelSettings.describe.columnsPerCall,
      denyPatterns,
      queryTimeoutSeconds: semanticModelSettings.queryDatasets.testTimeoutSeconds,
      proveRelationships: semanticModelSettings.proveRelationships.enabled,
      // SMQ.8: propose_metrics limit and check_metrics dry run
      metricsMaxPerModel: semanticModelSettings.metrics.maxPerModel,
      metricsDryRunEnabled: semanticModelSettings.metrics.dryRun.enabled,
      // SMQ.9: verify_model reviewer and its single repair pass
      verifierEnabled: semanticModelSettings.verifier.enabled,
      verifierTokenBudget: semanticModelSettings.verifier.tokenBudget,
      // SMQ.19: suggest_domains switch and the most domains it may suggest
      domainsEnabled: semanticModelSettings.domains.enabled,
      domainsMax: semanticModelSettings.domains.max,
      // SMC.10: relationships between connections
      crossSource: semanticModelSettings.crossSource,
      // SCE.13: what the run learns from views, SQL files and query history
      evidence: { ...semanticModelSettings.evidence, maxValuesPerField },
      // SMC.7: checked before the first model call and at each call
      windows,
      // SCE.5: when a call reads the whole context, and how much of a larger one
      context: semanticModelSettings.context,
    };

    // Fetch OSI spec text before building graph
    const osiSpecText = await this.osiSpecService.getSpecText();

    const graph = buildAgentGraph(
      models,
      this.discoveryService,
      this.prisma,
      progress,
      runId,
      emitProgress,
      generationSettings,
      this.evidenceStore && this.runContext ? { store: this.evidenceStore, context: this.runContext, history: this.runHistory } : undefined,
      (semanticModelId) => announceModelChange(this.events, semanticModelId, userId),
      this.runContext && { parts: this.runContext, schemaTables: this.schemaTables },
    );

    const initialState = {
      userId,
      sources,
      tables,
      selectedTables,
      runId,
      modelName: modelName || null,
      instructions: instructions || null,
      osiSpecText,
      datasets: [],
      foreignKeys: [],
      tableMetrics: [],
      failedTables: [],
      relationships: [],
      modelMetrics: [],
      modelAiContext: null,
      semanticModel: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      semanticModelId: regeneration?.semanticModelId ?? null,
      error: null,
      regeneration: regeneration ?? null,
    };

    // The tracer rides along on every stream/invoke of the graph, so each
    // caller's run is traced without passing it itself.
    return { graph: withCallbacks(graph, [tracer]), initialState, tracer };
  }
}

/**
 * The graph with `handlers` added to the callbacks of every `stream` and
 * `invoke` call. (`withConfig({ callbacks })` is not enough: LangGraph drops
 * the bound callbacks when the caller passes its own.)
 */
export function withCallbacks<G extends object>(graph: G, handlers: BaseCallbackHandler[]): G {
  const add = (options?: any) => {
    const own = options?.callbacks;
    if (own && !Array.isArray(own)) {
      // A CallbackManager: add the handlers to a copy
      const manager = own.copy();
      for (const h of handlers) manager.addHandler(h, true);
      return { ...options, callbacks: manager };
    }
    return { ...(options ?? {}), callbacks: [...(own ?? []), ...handlers] };
  };
  return new Proxy(graph, {
    get(target, prop, receiver) {
      if (prop === 'stream' || prop === 'invoke') {
        const fn = (target as any)[prop];
        return (input: unknown, options?: unknown) => fn.call(target, input, add(options));
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService, LlmModelConfig } from '../../llm/llm.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import { buildDataAgentGraph } from './graph';
import { createWebSearchTool } from './tools';
import { DataAgentMessageMetadata, DiscoveryResult, JoinPlanArtifact, RoutingInfo, ConceptCoverageInfo } from './types';
import { DataAgentTracer } from './utils/data-agent-tracer';
import type { SemanticContext } from './prompts/metrics.prompt';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import type { ContextPack } from '../../ontologies/grounding/grounding.types';
import { detectVerifiedQueryUsed } from './utils/verified-query-label';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { GuardSettings, resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import {
  buildConversationContext,
  DEFAULT_CONVERSATION_BUDGET_TOKENS,
} from './conversation/conversation-context';
import { buildTurnSummary } from './conversation/turn-summary';
import { requirementsMetadata } from './utils/question-requirements';
import { preferencesFromClarification } from './utils/clarification-preferences';
import { buildFollowUps } from './suggestions/follow-ups';

/**
 * Routing metadata of a message (DA2.13). With the fast path off the Planner
 * was the entry point and the tier follows the plan.
 */
export function routingMetadata(
  routing: RoutingInfo | null | undefined,
  plan: { complexity?: string; shouldClarify?: boolean } | null | undefined,
  /** Concept coverage check of the run (DA3.1); absent when the guard is off. */
  conceptCoverage?: ConceptCoverageInfo | null,
): RoutingInfo {
  if (routing) return conceptCoverage ? { ...routing, conceptCoverage } : routing;
  const tier: RoutingInfo['tier'] = plan?.shouldClarify
    ? 'clarify'
    : plan?.complexity === 'conversational'
      ? 'conversational'
      : plan?.complexity === 'information'
        ? 'information'
        : 'analytical';
  // The router always records routing, so none means the fast path was off
  return {
    fastPath: false,
    route: null,
    tier,
    escalated: false,
    repairs: 0,
    ...(conceptCoverage ? { conceptCoverage } : {}),
  };
}

export interface AgentStreamEvent {
  type: string;
  [key: string]: any;
}

/** Fan-out classification per SQL step (DA2.8), for the message metadata; undefined when none. */
export function fanOutSummary(
  joinPlan: JoinPlanArtifact | null | undefined,
): DataAgentMessageMetadata['fanOut'] {
  const steps = (joinPlan?.steps ?? []).filter((s) => s.fanOut);
  if (steps.length === 0) return undefined;
  return steps.map((s) => ({
    stepId: s.stepId,
    classification: s.fanOut!.classification,
    measureDatasets: [...s.fanOut!.measureDatasets],
    reasons: [...s.fanOut!.reasons],
  }));
}

@Injectable()
export class DataAgentAgentService {
  private readonly logger = new Logger(DataAgentAgentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly groundingService: GroundingService,
    private readonly joinPathResolver: JoinPathResolverService,
    private readonly neoOntologyService: NeoOntologyService,
    private readonly discoveryService: DiscoveryService,
    private readonly sandboxService: SandboxService,
    private readonly dataAgentService: DataAgentService,
    @Optional() private readonly systemSettingsService?: SystemSettingsService,
  ) {}

  /**
   * Execute the multi-phase data agent for a given message.
   * Streams events via the onEvent callback.
   *
   * `options.excludeVerifiedQueryIds` (BM.20): verified queries left out of
   * this run's verified examples, so a benchmark trial never sees the query
   * it is tested on. Chats never pass it; without it grounding is unchanged.
   */
  async executeAgent(
    chatId: string,
    messageId: string,
    userQuestion: string,
    userId: string,
    onEvent: (event: AgentStreamEvent) => void,
    provider?: string,
    providerConfig?: LlmModelConfig,
    webSearchEnabled: boolean = false,
    options: { excludeVerifiedQueryIds?: string[] } = {},
  ): Promise<void> {
    // ── Step 1: Load the chat and related data ──
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
      include: {
        ontology: {
          include: {
            semanticModel: {
              select: {
                id: true,
                connectionId: true,
                databaseName: true,
                connection: {
                  select: {
                    id: true,
                    dbType: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!chat) throw new NotFoundException('Chat not found');

    const ontology = chat.ontology;
    if (!ontology) throw new NotFoundException('Ontology not found');
    if (ontology.status !== 'ready') throw new Error('Ontology is not ready');

    const semanticModel = ontology.semanticModel;
    if (!semanticModel) throw new NotFoundException('Semantic model not found');

    const connectionId = semanticModel.connectionId;
    const databaseName = semanticModel.databaseName;
    const databaseType = semanticModel.connection.dbType;
    if (!connectionId) throw new Error('No connection associated with this semantic model');

    const startedAt = Date.now();
    onEvent({ type: 'message_start', startedAt });
    onEvent({ type: 'discovery_start' });

    // ── Step 2: Load conversation history (last 10 messages) ──
    const previousMessages = await this.prisma.dataChatMessage.findMany({
      where: { chatId, status: { in: ['complete', 'clarification_needed'] } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    previousMessages.reverse();

    // Count clarification rounds in this conversation
    const clarificationRound = previousMessages.filter(
      (m) => m.status === 'clarification_needed'
    ).length;

    // Conversation context v2 (DA2.16): the last data turns as structured
    // summaries (full SQL of the most recent one), message text, clarification
    // exchanges in full, all within a token budget.
    const agentSettings = await this.agentSettings();
    const conversation = buildConversationContext(
      previousMessages.map((m) => ({ role: m.role, content: m.content, status: m.status, metadata: m.metadata })),
      agentSettings.contextBudgetTokens,
    );
    const conversationContext = conversation.text;
    const previousTurn = conversation.previousTurn;
    this.logger.log(
      `Conversation context: ${conversation.stats.dataTurns} data turns, ${conversation.stats.messages} messages, ` +
        `~${conversation.stats.estimatedTokens}/${conversation.stats.budgetTokens} tokens`,
    );

    // ── Step 3: Load user preferences for this ontology ──
    const effectivePreferences = await this.dataAgentService.getEffectivePreferences(
      userId,
      ontology.id,
    );
    this.logger.log(`Loaded ${effectivePreferences.length} user preferences`);

    // ── Step 4: Ground the question: the context pack (DA2.6) ──
    // Scoped retrieval of fields, metrics and datasets, join resolution with
    // bridge datasets, metrics and model context, all without an LLM call.
    const contextPack = await this.groundingService.buildContextPack(
      ontology.id,
      userQuestion,
      previousMessages.map((m) => ({ role: m.role, content: m.content, metadata: m.metadata })),
      effectivePreferences,
      options.excludeVerifiedQueryIds?.length
        ? { databaseType, excludeVerifiedQueryIds: options.excludeVerifiedQueryIds }
        : { databaseType },
    );

    if (contextPack.ontologyDatasetCount === 0) {
      const errorMsg = 'No datasets found in the ontology. Please check that the ontology has been created correctly.';
      await this.dataAgentService.updateAssistantMessage(
        messageId,
        errorMsg,
        { error: 'no_datasets' },
        'complete',
      );
      onEvent({ type: 'text', content: errorMsg });
      onEvent({ type: 'message_complete', content: errorMsg, metadata: { error: 'no_datasets' } });
      return;
    }
    if (contextPack.datasets.length === 0) {
      this.logger.log(
        `No retrieval matches but ontology has ${contextPack.ontologyDatasetCount} datasets; the Planner sees their names only`,
      );
    } else {
      this.logger.log(`Context pack has ${contextPack.datasets.length} datasets`);
    }

    const datasetNames = contextPack.datasets.map((ds) => ds.name);
    const relevantDatasetDetails = contextPack.datasets.map((ds) => ({
      name: ds.name,
      description: ds.description,
      source: ds.source,
      yaml: ds.yaml,
    }));
    const semanticContext = this.semanticContextFromPack(contextPack);
    // Every dataset name of the ontology (cached topology, no YAML): the Planner may
    // name a dataset outside the pack, and grounding validates every name against it.
    const ontologyDatasetNames = await this.loadOntologyDatasetNames(ontology.id);

    const discoveryResult = this.discoveryResultFromPack(contextPack, effectivePreferences.length);
    onEvent({ type: 'discovery_complete', ...discoveryResult });

    // ── Step 5: Build and invoke multi-phase graph ──
    // One model per phase (DA2.9): each phase gets its own model and reasoning
    // effort from agentConfigs.dataAgent[provider].phases, else the code defaults.
    const { models: phaseModels, info: phaseInfo } = await this.llmService.getPhaseModels(
      provider,
      providerConfig,
    );

    // Create tracer for LLM interaction diagnostics
    const providerName = provider || 'default';
    const modelName = phaseInfo.default?.model || await this.llmService.resolveModelName(provider, providerConfig);
    const tracer = new DataAgentTracer(messageId, providerName, modelName, providerConfig?.temperature, onEvent, phaseInfo);

    // Create web search tool when enabled; resolve the effective provider name for tool config
    const resolvedProvider = provider || await this.llmService.getDefaultProvider();
    const webSearchTool = webSearchEnabled ? createWebSearchTool(resolvedProvider) : null;

    const graph = buildDataAgentGraph({
      llm: phaseModels.default,
      structuredLlm: phaseModels.default,
      phaseModels,
      neoOntologyService: this.neoOntologyService,
      joinPathResolver: this.joinPathResolver,
      discoveryService: this.discoveryService,
      sandboxService: this.sandboxService,
      ontologyId: ontology.id,
      connectionId,
      databaseName,
      databaseType,
      emit: onEvent,
      tracer,
      webSearchTool,
      // Fast path (DA2.13): router first, simple questions in two LLM calls
      fastPath: agentSettings.fastPathEnabled,
      // Answer-time guards (epic #166): one switch per guard (concept coverage: DA3.1)
      guards: agentSettings.guards,
      // Empty-result probe (DA3.2): no stored values of a denied field
      valueIndexDenyPatterns: agentSettings.valueIndexDenyPatterns,
      // "Definitions used" block in the Explainer prompt (DA4.4)
      evidenceInPrompt: agentSettings.evidenceInPrompt,
    });

    try {
      const finalState = await graph.invoke({
        userQuestion,
        chatId,
        messageId,
        userId,
        ontologyId: ontology.id,
        connectionId,
        databaseName,
        databaseType,
        conversationContext,
        previousTurn,
        relevantDatasets: datasetNames,
        relevantDatasetDetails,
        semanticContext,
        contextPack,
        ontologyDatasetNames,
        userPreferences: effectivePreferences,
        clarificationRound,
      });

      // ── Check if clarification was requested (graph terminated early at planner) ──
      if (finalState.plan?.shouldClarify && finalState.plan.clarificationQuestions?.length > 0) {
        const questions = finalState.plan.clarificationQuestions;

        // Build human-readable content
        const clarificationContent =
          'I have a few questions before I can answer accurately:\n\n' +
          questions.map((q: { question: string; assumption: string }, i: number) => `${i + 1}. **${q.question}**\n   *If not specified, I\u2019ll assume: ${q.assumption}*`).join('\n\n');

        // Persist traces
        const traces = tracer.getTraces();
        if (traces.length > 0) {
          this.dataAgentService.persistTraces(messageId, traces)
            .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
        }

        const metadata: DataAgentMessageMetadata = {
          toolCalls: finalState.toolCalls || [],
          tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
          datasetsUsed: datasetNames,
          plan: finalState.plan,
          clarificationQuestions: questions,
          revisionsUsed: 0,
          durationMs: Date.now() - startedAt,
          startedAt,
          llmCallCount: traces.length,
          discovery: discoveryResult,
          routing: routingMetadata(finalState.routing, finalState.plan, finalState.conceptCoverage),
        };

        await this.dataAgentService.updateAssistantMessage(
          messageId,
          clarificationContent,
          metadata,
          'clarification_needed',
        );

        onEvent({ type: 'clarification_requested', questions });
        onEvent({
          type: 'message_complete',
          content: clarificationContent,
          metadata,
          status: 'clarification_needed',
        });

        return;  // Early exit — don't process explainer output
      }

      // ── Planner failed (after its retry): end the run with a clear error, no invented plan ──
      if (!finalState.plan && finalState.error) {
        const planningError =
          'I could not work out how to answer this question: the language model did not return a usable plan, even after a retry. ' +
          'No data was queried. Please try again, or rephrase the question.';
        this.logger.warn(`Data Agent planning failed for message ${messageId}: ${finalState.error}`);

        const failedTraces = tracer.getTraces();
        if (failedTraces.length > 0) {
          this.dataAgentService.persistTraces(messageId, failedTraces)
            .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
        }

        await this.dataAgentService.updateAssistantMessage(
          messageId,
          planningError,
          {
            error: 'planning_failed',
            tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
            durationMs: Date.now() - startedAt,
            startedAt,
            llmCallCount: failedTraces.length,
          },
          'failed',
        );

        onEvent({ type: 'message_error', message: planningError, code: 'planning_failed' });
        return;
      }

      // ── Step 6: Persist final response ──
      const explainerOutput = finalState.explainerOutput;
      const finalContent = explainerOutput?.narrative || 'I was unable to generate a response. Please try again.';

      // Persist LLM traces (fire-and-forget, don't block SSE response)
      const traces = tracer.getTraces();
      if (traces.length > 0) {
        this.dataAgentService.persistTraces(messageId, traces)
          .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
      }

      // Label the answer when its SQL matches a retrieved verified query (DA2.15)
      const verifiedQueryUsed = detectVerifiedQueryUsed(contextPack.verifiedExamples, [
        ...(finalState.querySpecs ?? []).map((q: { fullSql?: string }) => q.fullSql),
        ...(finalState.stepResults ?? []).map((r: { repairedSql?: string }) => r.repairedSql),
      ]);

      const metadata: DataAgentMessageMetadata = {
        toolCalls: finalState.toolCalls || [],
        tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
        datasetsUsed: datasetNames,
        plan: finalState.plan || undefined,
        joinPlan: finalState.joinPlan || undefined,
        stepResults: finalState.stepResults || undefined,
        verificationReport: finalState.verificationReport
          ? {
              status: finalState.verificationReport.status,
              passed: finalState.verificationReport.passed,
              checks: finalState.verificationReport.checks,
            }
          : undefined,
        caveats: explainerOutput?.caveats?.length ? explainerOutput.caveats : undefined,
        dataLineage: explainerOutput?.dataLineage || undefined,
        cannotAnswer: finalState.cannotAnswer || undefined,
        ...(fanOutSummary(finalState.joinPlan) ? { fanOut: fanOutSummary(finalState.joinPlan) } : {}),
        revisionsUsed: finalState.revisionCount || 0,
        durationMs: Date.now() - startedAt,
        startedAt,
        llmCallCount: traces.length,
        discovery: discoveryResult,
        routing: routingMetadata(finalState.routing, finalState.plan, finalState.conceptCoverage),
        ...(requirementsMetadata(finalState.requirementsReport, finalState.questionRequirements)
          ? { requirements: requirementsMetadata(finalState.requirementsReport, finalState.questionRequirements) }
          : {}),
        ...(explainerOutput?.answerCheck ? { answerCheck: explainerOutput.answerCheck } : {}),
        ...(verifiedQueryUsed ? { verifiedQueryUsed } : {}),
        // Evidence receipt (DA4.4): data answers only (the Explainer's data path builds it)
        ...(explainerOutput?.evidence
          ? { evidence: explainerOutput.evidence }
          : {}),
        ...(explainerOutput?.metricConformance ? { guards: { metricConformance: explainerOutput.metricConformance } } : {}),
        ...(contextPack.verifiedExamples?.length
          ? { verifiedExamples: contextPack.verifiedExamples.map((e) => ({ id: e.id, score: e.score })) }
          : {}),
      };

      // Structured summary of this turn for the next question's context (DA2.16).
      // SQL and names only, never result rows.
      const turnSummary = buildTurnSummary({
        question: userQuestion,
        plan: finalState.plan,
        joinPlan: finalState.joinPlan,
        querySpecs: finalState.querySpecs,
        stepResults: finalState.stepResults,
        dataLineage: explainerOutput?.dataLineage,
        metrics: contextPack.metrics,
      });
      if (turnSummary) metadata.turnSummary = turnSummary;

      // Follow-up questions (DA4.22): built in code from the evidence and the pack, data answers only
      if (agentSettings.suggestionsEnabled && explainerOutput?.evidence && !finalState.cannotAnswer) {
        const followUps = buildFollowUps({
          evidence: explainerOutput.evidence,
          packDatasets: contextPack.datasets,
          resultData: finalState.resultData,
          denyPatterns: agentSettings.valueIndexDenyPatterns,
        });
        if (followUps.length > 0) metadata.followUps = followUps;
        // Kinds and counts only: a follow-up can hold a value of a result row
        this.logger.log(`follow_ups count=${followUps.length} kinds=${followUps.map((f) => f.kind).join(',') || 'none'} messageId=${messageId}`);
      }

      await this.dataAgentService.updateAssistantMessage(
        messageId,
        finalContent,
        metadata,
        'complete',
      );

      onEvent({
        type: 'message_complete',
        content: finalContent,
        metadata,
      });

      // ── Step 7: Auto-capture preference from clarification follow-ups (#188) ──
      // Only when the assistant message just before this turn asked for clarification,
      // so the current user message is the reply to it. An answer stores what the user
      // said; proceeding with the assumptions stores them as 'auto_assumed'.
      const prevAssistant = await this.prisma.dataChatMessage.findMany({
        where: { chatId, role: 'assistant', id: { not: messageId } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      const prevClarification = prevAssistant[0];
      const prevMeta = prevClarification?.metadata as any;

      if (
        prevClarification?.status === 'clarification_needed' &&
        Array.isArray(prevMeta?.clarificationQuestions) &&
        prevMeta.clarificationQuestions.length > 0
      ) {
        const prefs = preferencesFromClarification(prevMeta.clarificationQuestions, userQuestion);
        const autoCapturePref = effectivePreferences.find((p) => p.key === 'auto_capture_mode');
        const autoCaptureMode = autoCapturePref?.value || 'auto';

        if (prefs.length > 0 && autoCaptureMode === 'auto') {
          for (const pref of prefs) {
            try {
              await this.dataAgentService.createPreference(userId, {
                ontologyId: ontology.id,
                key: pref.key,
                value: pref.value,
                source: pref.source,
              });
            } catch (err) {
              this.logger.warn(`Failed to auto-capture preference: ${(err as Error).message}`);
            }
          }
          onEvent({
            type: 'preference_auto_saved',
            preferences: prefs.map(({ key, value, source }) => ({ key, value, source })),
          });
        } else if (prefs.length > 0 && autoCaptureMode === 'ask') {
          onEvent({
            type: 'preference_suggested',
            suggestions: prefs.map((p) => ({
              key: p.key,
              value: p.value,
              source: p.source,
              question: p.key,
            })),
          });
        }
        // 'off' → do nothing
      }

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Agent execution failed';
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Agent execution failed: ${errorMessage}`, errorStack);

      // Persist any traces collected before the error
      const errorTraces = tracer.getTraces();
      if (errorTraces.length > 0) {
        this.dataAgentService.persistTraces(messageId, errorTraces)
          .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
      }

      await this.dataAgentService.updateAssistantMessage(
        messageId,
        '',
        { error: errorMessage },
        'failed',
      );

      onEvent({
        type: 'message_error',
        message: errorMessage,
      });
    }
  }

  /**
   * `dataAgent.conversation.contextBudgetTokens`, `dataAgent.fastPath.enabled`
   * and `dataAgent.guards` (epic #166), or their defaults when the settings
   * cannot be read.
   */
  private async agentSettings(): Promise<{
    contextBudgetTokens: number;
    fastPathEnabled: boolean;
    guards: GuardSettings;
    valueIndexDenyPatterns: string[];
    evidenceInPrompt: boolean;
    suggestionsEnabled: boolean;
  }> {
    const defaults = resolveDataAgentSettings(undefined);
    const fallback = {
      contextBudgetTokens: DEFAULT_CONVERSATION_BUDGET_TOKENS,
      fastPathEnabled: defaults.fastPath.enabled,
      guards: defaults.guards,
      valueIndexDenyPatterns: defaults.valueIndex.denyPatterns,
      evidenceInPrompt: defaults.evidence.inPrompt,
      suggestionsEnabled: defaults.suggestions.enabled,
    };
    if (!this.systemSettingsService) {
      return fallback;
    }
    try {
      const settings: any = await this.systemSettingsService.getSettings();
      const dataAgent = resolveDataAgentSettings(settings?.dataAgent);
      return {
        contextBudgetTokens: dataAgent.conversation.contextBudgetTokens,
        fastPathEnabled: dataAgent.fastPath.enabled,
        guards: dataAgent.guards,
        valueIndexDenyPatterns: dataAgent.valueIndex.denyPatterns,
        evidenceInPrompt: dataAgent.evidence.inPrompt,
        suggestionsEnabled: dataAgent.suggestions.enabled,
      };
    } catch (error) {
      this.logger.warn(`Could not read Data Agent settings, using defaults: ${(error as Error).message}`);
      return fallback;
    }
  }

  /**
   * Dataset names of the ontology from the join path resolver's cached
   * topology. A failure leaves the list empty (the Planner then sees the
   * context pack only; grounding loads the topology again and reports its
   * own error).
   */
  private async loadOntologyDatasetNames(ontologyId: string): Promise<string[]> {
    try {
      const topology = await this.joinPathResolver.getTopology(ontologyId);
      return topology.datasets;
    } catch (error) {
      this.logger.warn(
        `Could not load the dataset names of ontology ${ontologyId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /**
   * Metrics and model context for the Planner and SQL Builder prompts, from
   * the context pack. Only a version 2 graph has them; null otherwise (unless
   * the value index has values for the pack), so the prompts stay as they
   * were for older ontologies.
   */
  private semanticContextFromPack(pack: ContextPack): SemanticContext | null {
    // Stored column values (value index, DA2.14) apply to any graph version
    const values =
      pack.valueMatches.length > 0 || (pack.fieldValues?.length ?? 0) > 0
        ? { matches: pack.valueMatches, fieldValues: pack.fieldValues ?? [] }
        : undefined;
    // Business terms (BO.13): only in the pack while dataAgent.businessOntology.enabled is on
    const businessTerms =
      (pack.concepts?.length ?? 0) > 0 || (pack.conceptRelationships?.length ?? 0) > 0
        ? { concepts: pack.concepts ?? [], relationships: pack.conceptRelationships ?? [] }
        : undefined;
    const extra = { ...(values ? { values } : {}), ...(businessTerms ? { businessTerms } : {}) };
    if (!pack.model) return values || businessTerms ? { metrics: [], modelContext: null, ...extra } : null;
    return { metrics: pack.metrics, modelContext: pack.model, ...extra };
  }

  /**
   * The `discovery_complete` payload. The original fields are kept for the
   * web panel; the pack's timings, retrieval list and datasets are added.
   */
  private discoveryResultFromPack(pack: ContextPack, preferencesLoaded: number): DiscoveryResult {
    return {
      embeddingDurationMs: pack.timings.embeddingMs,
      vectorSearchDurationMs: pack.timings.retrievalMs - pack.timings.yamlFetchMs,
      yamlFetchDurationMs: pack.timings.yamlFetchMs,
      matchedDatasets: pack.datasets
        .filter((d) => d.role === 'candidate')
        .map((d) => ({ name: d.name, score: d.score })),
      datasetsWithYaml: pack.datasets.length,
      preferencesLoaded,
      timings: pack.timings,
      retrieval: pack.retrieval,
      retrievalMode: pack.retrievalMode,
      packDatasets: pack.datasets.map((d) => ({
        name: d.name,
        source: d.source,
        role: d.role,
        trimmed: d.trimmed,
      })),
      joinStatus: pack.joins.status,
      trimmed: pack.trimming.applied,
      warnings: pack.warnings,
    };
  }
}

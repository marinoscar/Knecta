import { modelUnavailableSentence } from '../../llm/anthropic-chat';
import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ANSWER_INTERRUPTED, AnswerEndedError, CHAT_DELETED, ChatDeletedError } from '../chat-deleted';
import { type AnswerEndStatus, AnswerStoppedError, refuseWhenStopped, throwIfStopped, untilStopped } from '../answer-end';
import { LiveAnswersService } from '../live-answers.service';
import type { ModelChoice } from '../../llm/model-choice.service';
import { answerModelMetadata, namedAnswerModel, resolveAnswerModel } from './answer-model';
import { ActivityProgress } from './utils/activity-progress';
import { withAiUsageDefault } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService, type AnswerModel, type LlmModelConfig } from '../../llm/llm.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import { MESSAGES_NEWEST_FIRST } from '../message-order';
import { buildDataAgentGraph } from './graph';
import { packState } from './utils/pack-state';
import type { CoverageRetry } from './utils/coverage-retry';
import type { MeasureCatalogReader } from './utils/competing-measures';
import { routingMetadata } from './utils/routing-metadata';
import { createWebSearchTool, webSearchRefused } from './tools';
import { ConversationUse, DataAgentMessageMetadata, DiscoveryResult, JoinPlanArtifact } from './types';
import { SOURCE_CHANGED, SourceChangeGuard } from './utils/source-changes';
import { conversationCaveats, datasetsOnlyCaveats, sourceChangesCaveats, webSearchCaveats, webSearchNotUsed } from './utils/result-caveats';
import { datasetsOnlyRecorder } from './utils/datasets-only';
import { DoctorReadService } from '../../ontologies/doctor/doctor-read.service';
import { DataAgentTracer } from './utils/data-agent-tracer';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import type { ContextPack, GroundingOptions } from '../../ontologies/grounding/grounding.types';
import { detectVerifiedQueryUsed } from './utils/verified-query-label';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { GuardSettings, resolveDataAgentSettings } from '../../common/schemas/settings.schema';
import {
  buildConversationContext,
  conversationUse,
  DEFAULT_CONVERSATION_BUDGET_TOKENS,
} from './conversation/conversation-context';
import { resolveQuestion, type ResolvedQuestion } from './conversation/resolve-question';
import { buildTurnSummary } from './conversation/turn-summary';
import { requirementsMetadata } from './utils/question-requirements';
import { preferencesFromClarification } from './utils/clarification-preferences';
import { coverageOfSteps } from './utils/period-coverage';
import { askerToday, type AskerToday } from './utils/asker-today';
import { isValidTimeZone } from '../../common/time/time-zone';
import { buildFollowUps } from './suggestions/follow-ups';
import { DEFAULT_RESEARCH_SETTINGS, type ResearchSettings } from '../../common/schemas/settings.schema';
import type { PriceOverride } from '../../llm/pricing';
import { statedPrices, withBenchmarkPrices, withModelPrices } from '../../llm/registered-model-facts';
import { BusinessOntologyReadService } from '../../ontologies/business/business-ontology-read.service';
import { BusinessSlicesService } from '../../ontologies/business/business-slices.service';
import { BusinessSearchService } from '../../ontologies/business/business-search.service';
import { answerBusinessOnly } from './business-only/run';
import { tagSubQuestionEvents } from './research/budget';
import { buildResearchGraph, type ResearchRunResult } from './research/graph';
import { buildResearchTurnSummary } from './research/turn-summary';
import { type AgentMode, type MessageResearchMetadata, type ResearchLimits } from './research/types';
import { ActivityRecorder, ActivityOptions, createActivityEmitter, llmTimeoutMessage, type LlmTimeoutFailure, namesSummary } from './utils/activity';
import type { ChatClientOptions } from '../../llm/llm.service';
import type { ActivitySettings, DataAgentSettings } from '../../common/schemas/settings.schema';
import { parseCommit } from '../../about/about.service';
import {
  AnswerVersionReader,
  buildRunContext,
  deriveSignals,
  summarizeTraces,
  type AnswerVersions,
  type DiagnosticSqlError,
  type MessageDiagnostics,
  SqlErrorLog,
} from '../diagnostics';
import type { CollectedTrace } from './types';
import { DataGapsService, neededConcepts } from './partial-answer/data-gaps.service';
import type { UnresolvedConcepts } from './partial-answer/partial-answer';
import type { PhaseModelInfoMap, ToolModelMap } from './phase-models';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../../semantic-models/sources/source-rows';
import { loadAnswerSources } from '../../ontologies/sources/load-answer-sources';
import type { AnswerSources } from '../../ontologies/sources/answer-sources';
import { queryDatasetFields } from './utils/dataset-queries';
import { QueryDatasets } from '../../semantic-models/sources/dataset-statement';
import { withQueryDatasets } from '../../semantic-models/sources/dataset-statement-discovery';
import { traceErrorText } from '../../llm/credential-redaction';
import { modelFormats, type ModelFormats } from './utils/model-formats';

/** Adds `diagnostics` to the metadata a run stores (DIAG.1, #515); returns the metadata unchanged when it cannot be built. */
type WithDiagnostics = <M extends object>(metadata: M, status: AnswerEndStatus, traces?: CollectedTrace[]) => M;

/** The caps of a research run from `dataAgent.research`, read once at its start. */
export function researchLimitsOf(settings: ResearchSettings): ResearchLimits {
  return {
    maxSubQuestions: settings.maxSubQuestions,
    maxQueries: settings.maxQueries,
    maxLlmCalls: settings.maxLlmCalls,
    maxConceptToolCalls: settings.maxConceptToolCalls,
    maxDurationSeconds: settings.maxDurationSeconds,
    maxParallel: settings.maxParallel,
    budgetUsd: settings.budgetUsd,
    intermediateRowCap: settings.intermediateRowCap,
    investigation: { ...settings.investigation },
  };
}

/** `metadata.sourcesUsed` and `crossSource` (#649): from the statements that ran; empty while the model has one connection. */
export function sourcesMetadata(
  sources: AnswerSources | null | undefined,
  executed: ReadonlyArray<{ sourceKey?: string }> | null | undefined,
): Pick<DataAgentMessageMetadata, 'sourcesUsed' | 'crossSource'> {
  const keys = sources ? [...new Set((executed ?? []).flatMap((q) => (q.sourceKey ? [q.sourceKey] : [])))] : [];
  if (keys.length === 0) return {};
  return {
    sourcesUsed: keys.map((sourceKey) => ({ sourceKey, label: sources!.label(sourceKey) ?? sourceKey })),
    ...(keys.length > 1 ? { crossSource: true } : {}),
  };
}

/**
 * One run of the agent as its end needs it when the owner stops the answer
 * (#817): what was written so far, and what to store beside it.
 */
class AnswerRun {
  readonly startedAt = Date.now();
  /** The answer as the chat shows it: streamed text, replaced by a full one. */
  written = '';
  progress?: ActivityProgress;
  tracer?: DataAgentTracer;
  withActivity: <M extends object>(metadata: M) => M = (metadata) => metadata;
  withDiagnostics: WithDiagnostics = (metadata) => ({ ...metadata, ...answerModelMetadata(this.model) });

  constructor(
    readonly signal: AbortSignal,
    readonly model: AnswerModel,
    private readonly send: (event: AgentStreamEvent) => void,
    /** Aborts when the owner asks for the report now (#1422). Deep research only: Standard never reads it. */
    readonly answerNow: AbortSignal,
  ) {}

  /** Forwards an event. After a stop only the end of the answer passes, not what a step still under way reports. */
  readonly emit = (event: AgentStreamEvent): void => {
    if (this.signal.aborted && event.type !== 'message_complete' && event.type !== 'message_error') return;
    if (event.type === 'message_chunk') this.written += event.content ?? '';
    else if (event.type === 'text') this.written = event.content ?? '';
    this.send(event);
    this.progress?.note(event);
  };
}

/** Options of `executeAgent`. */
export interface ExecuteAgentOptions {
  /** BM.20: verified queries left out of this run's verified examples (benchmark trials only). */
  excludeVerifiedQueryIds?: string[];
  /** DA4.15 (#348): `deep_research` runs the research graph; absent or `standard` runs today's graph, unchanged. */
  mode?: AgentMode;
  /**
   * #1160: benchmarks count `today` in UTC whatever the asker saved, so results
   * compare. Absent: the asker's profile zone, else UTC.
   */
  todayZone?: 'UTC';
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

/**
 * The scope stage's concept tool calls as `metadata.toolCalls` entries: the
 * tool name and outcome only (never search text or a description).
 */
function researchToolCalls(records: ResearchRunResult['scope']['toolCalls']): DataAgentMessageMetadata['toolCalls'] {
  return records.map((r) => ({
    phase: 'research_scope',
    name: r.tool,
    args: {},
    result: `${r.outcome}: ${r.concepts.length} concepts`,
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
    // The business read services of the Deep research scope stage (DA4.15), never the write service;
    // Standard mode takes only the field names of its follow-up questions from them (#856)
    @Optional() private readonly businessReadService?: BusinessOntologyReadService,
    @Optional() private readonly businessSlicesService?: BusinessSlicesService,
    @Optional() private readonly businessSearchService?: BusinessSearchService,
    // Source changes guard (OD.17): the only thing the agent reads of the Ontology Doctor
    @Optional() private readonly doctorReadService?: DoctorReadService,
    // Signs of life of a running answer (#819)
    @Optional() private readonly liveAnswers?: LiveAnswersService,
    // Attributes without data that a question needs (BF.6): read here in mode `on` only
    @Optional() private readonly dataGaps?: DataGapsService,
  ) {
    this.answerVersions = new AnswerVersionReader(prisma, businessReadService);
  }

  /** Reads the versions an answer is grounded on (DIAG2.1). */
  private readonly answerVersions: AnswerVersionReader;

  /**
   * The model decided for a question (#1393), as `executeAgent` takes it;
   * `dataAgentConfigs` is `agentConfigs.dataAgent`.
   */
  resolveAnswerModel(choice: ModelChoice, dataAgentConfigs: unknown): Promise<AnswerModel> {
    return resolveAnswerModel(this.llmService, choice, dataAgentConfigs);
  }

  /**
   * Refuses a benchmark arm on a registered model whose provider is off, gone
   * or at another address since the benchmark started (#1395).
   */
  async assertProviderUsable({ ref, config }: AnswerModel): Promise<void> {
    await this.llmService.getChatModel(ref, config);
  }

  /** The provider and configuration a benchmark arm names; no registered model takes part. */
  namedAnswerModel(provider: string, config: LlmModelConfig): Promise<AnswerModel> {
    return namedAnswerModel(this.llmService, provider, config);
  }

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
    onStreamEvent: (event: AgentStreamEvent) => void,
    model: AnswerModel,
    webSearchEnabled: boolean = false,
    options: ExecuteAgentOptions = {},
  ): Promise<void> {
    const work = async (signal: AbortSignal, answerNow: AbortSignal) => {
      const run = new AnswerRun(signal, model, onStreamEvent, answerNow);
      try {
        // Stopped before it began: nothing is read and no model is called
        throwIfStopped(signal);
        await this.runAgent(chatId, messageId, userQuestion, userId, run, webSearchEnabled, options);
      } catch (error) {
        if (this.endOnEndedAnswer(error, messageId, onStreamEvent)) return;
        if (signal.aborted) return await this.endStopped(messageId, run, options.mode);
        // It threw before it could store an end (an ontology that is not ready): without this the sweep would call it interrupted (#819)
        await this.dataAgentService.failAnswer(messageId, 'setup_failed');
        throw error;
      } finally {
        run.progress?.close();
      }
    };
    // A benchmark trial has set its own (#989)
    return withAiUsageDefault(
      {
        userId,
        feature: options.mode === 'deep_research' ? 'deep_research' : 'data_agent',
        sourceType: 'data_chat_message',
        sourceId: messageId,
      },
      () => (this.liveAnswers ? this.liveAnswers.whileAnswering(messageId, work) : work(new AbortController().signal, new AbortController().signal)),
    );
  }

  private async runAgent(
    chatId: string,
    messageId: string,
    userQuestion: string,
    userId: string,
    run: AnswerRun,
    webSearchEnabled: boolean,
    options: ExecuteAgentOptions,
  ): Promise<void> {
    const deepResearch = options.mode === 'deep_research';
    const modelMetadata = answerModelMetadata(run.model);
    // DA5.1: every activity event of the answer is also kept for metadata.activity
    const activityLog = new ActivityRecorder();
    const onEvent = activityLog.wrap(run.emit);
    // ── Step 1: Load the chat and related data ──
    const chat = await this.prisma.dataChat.findFirst({
      where: { id: chatId, ownerId: userId },
      include: {
        ontology: {
          include: {
            semanticModel: {
              select: {
                id: true,
                modelVersion: true,
                updatedAt: true,
                // The stored document: the query datasets of the model are read from it (#674)
                model: true,
                sources: MODEL_SOURCES_INCLUDE,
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
    if (!semanticModel) {
      // BF.5 (#1232): business concepts and no data. Its own module answers; nothing below runs
      if (!this.businessReadService || !this.businessSearchService) throw new NotFoundException('Semantic model not found');
      const startedAt = Date.now();
      onEvent({ type: 'message_start', startedAt });
      const settings = await this.agentSettings();
      const profileZone = options.todayZone ? null : await this.profileTimeZone(userId);
      const today = { day: askerToday(new Date(startedAt), options.todayZone ?? profileZone).today, source: profileZone ? 'profile' : 'utc' };
      const history = await this.prisma.dataChatMessage.findMany({
        where: { chatId, status: { in: ['complete', 'clarification_needed'] } },
        orderBy: MESSAGES_NEWEST_FIRST,
        take: settings.historyMessages,
      });
      const activityOptions = this.activityOptions(settings, startedAt);
      const mode = deepResearch ? 'deep_research' : 'standard';
      return answerBusinessOnly({
        ontologyId: ontology.id,
        messageId,
        question: userQuestion,
        history: history.reverse(),
        mode,
        model: run.model,
        startedAt,
        suggestionsEnabled: settings.suggestionsEnabled,
        activityOptions,
        storeActivity: !chat.benchmarkId,
        run,
        activityLog,
        emit: onEvent,
        diagnose: (metadata, status, answered) =>
          this.attachDiagnostics({ ...metadata, ...modelMetadata, today }, status, {
            messageId, mode, model: run.model, agentSettings: settings, activity: activityLog.list(), sqlErrors: [], ...answered,
          }),
        deps: {
          reads: this.businessReadService,
          search: this.businessSearchService,
          phaseModels: () => this.llmService.getPhaseModels(run.model.ref, run.model.config, this.clientOptions(activityOptions, settings.maxOutputTokens)),
          llm: this.llmService,
          messages: this.dataAgentService,
          logger: this.logger,
          errorText: traceErrorText,
        },
      });
    }

    // The connections the answer reads (#649). With one, the run has it from the start. With several the
    // three stay empty until the steps are routed to one, so nothing can run on a connection nobody chose.
    const modelSources = sourcesToRead(semanticModel);
    const sources = await loadAnswerSources(this.prisma, this.joinPathResolver, {
      ontologyId: ontology.id,
      semanticModelId: semanticModel.id,
      sources: modelSources,
    });
    // Query datasets (#674): the model names each as a relation, and the statement is completed with its
    // checked query at the moment it is sent. Of a model with none, a statement goes as written once every
    // relation it reads is a dataset (#736, `guards.datasetsOnly`).
    const queryDatasets = new QueryDatasets(semanticModel.model, modelSources);
    // NF.4: the number formats the model states now; no rebuild of the ontology is needed for them
    const formats = modelFormats(semanticModel.model, modelSources);
    // #676: a statement over datasets whose query reads several connections runs in DuckDB; the row cap of
    // its tables is that of a cross-connection input (#649), known once the settings are read below
    const datasetsOnly = datasetsOnlyRecorder();
    const engineOptions: { rowCap?: number; datasetsOnly?: boolean; onDatasetsOnly?: typeof datasetsOnly.record } = { onDatasetsOnly: datasetsOnly.record };
    const discoveryService = refuseWhenStopped(withQueryDatasets(this.discoveryService, queryDatasets, engineOptions), run.signal);
    const connectionId = sources ? '' : modelSources[0].connectionId;
    const databaseName = sources ? '' : (modelSources[0].databaseName ?? '');
    const databaseType = sources ? sources.commonDatabaseType : modelSources[0].dbType;

    const startedAt = Date.now();
    onEvent({ type: 'message_start', startedAt });
    onEvent({ type: 'discovery_start' });

    // #855, #1160: one "today" for every prompt and check of the run, on the asker's calendar
    const profileZone = options.todayZone ? null : await this.profileTimeZone(userId);
    const asker = askerToday(new Date(startedAt), options.todayZone ?? profileZone);
    // Stored with the answer so a difference can be explained; never the zone's name
    const todayMetadata: NonNullable<DataAgentMessageMetadata['today']> = { day: asker.today, source: profileZone ? 'profile' : 'utc' };

    // ── Step 2: Load conversation history (the last `conversation.historyMessages` messages, 10 by default) ──
    const agentSettings = await this.agentSettings();
    const historyWhere = { chatId, status: { in: ['complete', 'clarification_needed'] } };
    const previousMessages = await this.prisma.dataChatMessage.findMany({
      where: historyWhere,
      orderBy: MESSAGES_NEWEST_FIRST,
      take: agentSettings.historyMessages,
    });
    previousMessages.reverse();
    // #1107: how many messages the same read could have returned. Counted, never read, and only
    // when the read came back full: a shorter one has every message of the chat.
    const historyTotal =
      previousMessages.length >= agentSettings.historyMessages
        ? await this.prisma.dataChatMessage.count({ where: historyWhere })
        : previousMessages.length;

    // #850: a reply to a clarification is answered as the question that was clarified plus the reply.
    // The rounds are those of the current chain, not of every clarification in the chat.
    const resolved = resolveQuestion(userQuestion, previousMessages);
    const clarificationRound = resolved.rounds;
    const resolvedQuestion = { isReply: resolved.reply !== null, rounds: resolved.rounds };

    // Conversation context v2 (DA2.16): the last data turns as structured
    // summaries (full SQL of the most recent one), message text, clarification
    // exchanges in full, all within a token budget.
    engineOptions.rowCap = agentSettings.research.intermediateRowCap;
    engineOptions.datasetsOnly = agentSettings.guards.datasetsOnly?.enabled !== false;
    // DA5.1: activity events, the model call time limit and visible retries
    const activityOptions = this.activityOptions(agentSettings, startedAt);
    const activity = createActivityEmitter(onEvent, activityOptions);
    // Benchmark trials store no metadata.activity
    const keepActivity = activityOptions.enabled && !chat.benchmarkId;
    const withActivity = <M extends object>(metadata: M): M => {
      const list = keepActivity ? activityLog.list() : [];
      return list.length ? { ...metadata, activity: list } : metadata;
    };
    run.withActivity = withActivity;
    if (keepActivity) {
      const mode = deepResearch ? 'deep_research' : 'standard';
      run.progress = new ActivityProgress(async () => this.dataAgentService.storeActivity(messageId, mode, activityLog.latest()));
    }
    // DIAG.1 (#515): the run context and derived signals, stored with every metadata this run writes
    // (benchmark trials included). The models of the phases are filled in once they are resolved.
    const diagnosticsRun: { phaseInfo: PhaseModelInfoMap | null; versions: AnswerVersions | null } = {
      phaseInfo: null,
      versions: null,
    };
    // DIAG2.2 (#544): safe descriptions of the SQL errors of the run, stored with its diagnostics only
    const sqlErrors = new SqlErrorLog();
    const withDiagnostics: WithDiagnostics = (metadata, status, traces) =>
      this.attachDiagnostics({ ...metadata, ...modelMetadata, today: todayMetadata }, status, {
        messageId,
        mode: deepResearch ? 'deep_research' : 'standard',
        phaseInfo: diagnosticsRun.phaseInfo,
        versions: diagnosticsRun.versions,
        model: run.model,
        agentSettings,
        activity: activityLog.list(),
        traces: traces ?? [],
        sqlErrors: sqlErrors.list(),
      });
    run.withDiagnostics = withDiagnostics;
    const conversation = buildConversationContext(
      previousMessages.map((m) => ({ role: m.role, content: m.content, status: m.status, metadata: m.metadata })),
      agentSettings.contextBudgetTokens,
    );
    const conversationContext = conversation.text;
    const previousTurn = conversation.previousTurn;
    activity('grounding', 'context_read', { followUp: !!previousTurn, turns: conversation.stats.dataTurns });
    // #1107: what of the conversation this answer does not use, or null; counts only
    const conversationNotUsed = conversationUse(conversation.stats, previousMessages.length, historyTotal);
    this.logger.log(
      `Conversation context: ${conversation.stats.dataTurns} data turns, ${conversation.stats.messages} messages, ` +
        `~${conversation.stats.estimatedTokens}/${conversation.stats.budgetTokens} tokens, ` +
        `read=${previousMessages.length} droppedMessages=${conversation.stats.droppedMessages} ` +
        `droppedTurns=${conversation.stats.droppedTurns} olderMessages=${conversationNotUsed?.olderMessages ?? 0}`,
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
    // DIAG2.1: the versions this answer reads, captured now and never waited for
    const versions = this.answerVersions.start({
      ontologyId: ontology.id,
      sourceModelHash: ontology.sourceModelHash,
      semanticModel,
    });
    diagnosticsRun.versions = versions;
    const groundingOptions: GroundingOptions = {
      databaseType,
      ...(sources ? { sources } : {}),
      ...(options.excludeVerifiedQueryIds?.length ? { excludeVerifiedQueryIds: options.excludeVerifiedQueryIds } : {}),
    };
    const contextPack = await untilStopped(run.signal, this.groundingService.buildContextPack(
      ontology.id,
      resolved.question,
      previousMessages.map((m) => ({ role: m.role, content: m.content, metadata: m.metadata })),
      effectivePreferences,
      groundingOptions,
    ));
    const coverageRetry = this.coverageRetry(ontology.id, agentSettings.guards, groundingOptions);
    const measureCatalog = this.measureCatalog(ontology.id, agentSettings.guards);

    versions.graphVersion = contextPack.graphVersion ?? null;

    if (contextPack.ontologyDatasetCount === 0) {
      const errorMsg = 'No datasets found in the ontology. Please check that the ontology has been created correctly.';
      await this.dataAgentService.updateAssistantMessage(
        messageId,
        errorMsg,
        withDiagnostics({ error: 'no_datasets' }, 'complete'),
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
    // DA5.1: what grounding found (dataset names and counts only)
    activity('grounding', 'datasets_found', namesSummary(datasetNames));
    activity('grounding', 'joins_resolved', { count: contextPack.relationships?.length ?? 0 });
    activity('grounding', 'examples_matched', { count: contextPack.verifiedExamples?.length ?? 0 });
    // Every dataset name of the ontology (cached topology, no YAML): the Planner may
    // name a dataset outside the pack, and grounding validates every name against it.
    const ontologyDatasetNames = await this.loadOntologyDatasetNames(ontology.id);

    const discoveryResult = this.discoveryResultFromPack(contextPack, effectivePreferences.length);
    onEvent({ type: 'discovery_complete', ...discoveryResult });
    // DIAG2.1: the grounding decisions are stored with the message, not streamed with the event above
    const storedDiscoveryOf = (pack: ContextPack): DiscoveryResult => ({
      ...this.discoveryResultFromPack(pack, effectivePreferences.length),
      ...(pack.decisions ? { decisions: pack.decisions } : {}),
    });

    // ── Step 5: Build and invoke multi-phase graph ──
    // One model per phase (DA2.9): the model of the answer with its
    // settings per step, else those of agentConfigs.dataAgent[type], else the code defaults.
    // DA5.1: the clients get the call time limit; their own retries are off and the tracer retries
    // (same total attempts as llm.maxRetries) so each retry is visible.
    const { models: phaseModels, info: phaseInfo } = await this.llmService.getPhaseModels(
      run.model.ref,
      run.model.config,
      this.clientOptions(activityOptions, agentSettings.maxOutputTokens),
    );

    // Create tracer for LLM interaction diagnostics
    const providerType = run.model.provider.type;
    const modelName = phaseInfo.default?.model || await this.llmService.resolveModelName(run.model.ref, run.model.config);
    const tracer = new DataAgentTracer(messageId, providerType, modelName, run.model.config?.temperature, onEvent, phaseInfo, activityOptions, run.signal);
    run.tracer = tracer;

    // The web search tool is the provider's own: which one depends on its type
    const webSearchTool = webSearchEnabled ? createWebSearchTool(providerType) : null;
    diagnosticsRun.phaseInfo = phaseInfo;

    throwIfStopped(run.signal);

    // ── Deep research (DA4.15, #348): the research graph; Standard below is unchanged ──
    if (deepResearch) {
      await this.executeResearch({
        chatId,
        messageId,
        resolved,
        turnQuestion: resolved.original ?? userQuestion,
        userId,
        run,
        onEvent,
        modelName,
        phaseModels,
        toolModels: {
          research_scope: await this.llmService.getToolCallingModel(
            run.model.ref,
            run.model.config,
            'research_scope',
            this.clientOptions(activityOptions, agentSettings.maxOutputTokens),
          ),
          research_investigate: await this.llmService.getToolCallingModel(
            run.model.ref,
            run.model.config,
            'research_investigate',
            this.clientOptions(activityOptions, agentSettings.maxOutputTokens),
          ),
        },
        phaseInfo,
        webSearchEnabled,
        webSearchTool,
        discoveryService,
        ontologyId: ontology.id,
        connectionId,
        databaseName,
        databaseType,
        sources,
        modelFormats: formats,
        datasetsOnly,
        agentSettings,
        conversationContext,
        conversationNotUsed,
        effectivePreferences,
        clarificationRound,
        ontologyDatasetNames,
        datasetNames,
        asker,
        todayMetadata,
        discoveryResult: storedDiscoveryOf(contextPack),
        coverageRetry,
        measureCatalog,
        startedAt,
        activityOptions,
        withActivity,
        withDiagnostics,
        sqlErrors,
      });
      return;
    }

    const sourceChanges = this.sourceChangeGuard(ontology.id, agentSettings.guards);
    const partialAnswerMode = agentSettings.guards.conceptCoverage.enabled ? agentSettings.guards.partialAnswer?.mode ?? 'observe' : 'off';
    const graph = buildDataAgentGraph({
      llm: phaseModels.default,
      structuredLlm: phaseModels.default,
      phaseModels,
      neoOntologyService: this.neoOntologyService,
      joinPathResolver: this.joinPathResolver,
      discoveryService,
      sandboxService: this.sandboxService,
      ontologyId: ontology.id,
      connectionId,
      databaseName,
      databaseType,
      modelFormats: formats,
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
      sqlErrors,
      ...(sourceChanges ? { sourceChanges } : {}),
      coverageRetry,
      measureCatalog,
      ...(partialAnswerMode === 'on' && this.dataGaps
        ? { partialAnswer: { gapsFor: (asked: UnresolvedConcepts) => this.dataGaps!.gapsFor(ontology.id, messageId, asked) } }
        : {}),
      // #649: results of several connections are complete or refused
      ...(sources ? { combineInputRowCap: agentSettings.research.intermediateRowCap } : {}),
    });

    // A failed run's metadata: its activity, then its diagnostics
    const withFailure = <M extends object>(metadata: M): M =>
      withDiagnostics(withActivity(metadata), 'failed', tracer.getTraces());

    try {
      const finalState = await untilStopped(run.signal, graph.invoke({
        userQuestion: resolved.question,
        chatId,
        messageId,
        userId,
        ontologyId: ontology.id,
        connectionId,
        databaseName,
        databaseType,
        ...(sources ? { sources } : {}),
        conversationContext,
        previousTurn,
        ...packState(contextPack),
        ontologyDatasetNames,
        userPreferences: effectivePreferences,
        clarificationRound,
        ...asker,
      }));

      // The pack the run ended with: a second look for missing data may have made it larger (#852)
      const finalPack: ContextPack = finalState.contextPack ?? contextPack;
      const storedDiscovery = storedDiscoveryOf(finalPack);
      const finalDatasetNames = finalPack.datasets.map((d) => d.name);

      // ── A model call timed out after its retries (DA5.1): the message fails, naming the step and the limit ──
      const timedOut = tracer.timeoutFailure();
      if (timedOut) {
        await this.failOnTimeout(messageId, onEvent, timedOut, tracer, startedAt, withFailure, finalState.tokensUsed);
        return;
      }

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

        const metadata: DataAgentMessageMetadata = withDiagnostics(
          withActivity({
            toolCalls: finalState.toolCalls || [],
            tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
            datasetsUsed: finalDatasetNames,
            plan: finalState.plan,
            clarificationQuestions: questions,
            resolvedQuestion,
            revisionsUsed: 0,
            durationMs: Date.now() - startedAt,
            startedAt,
            llmCallCount: traces.length,
            discovery: storedDiscovery,
            routing: routingMetadata(finalState.routing, finalState.plan, finalState.conceptCoverage),
          }),
          'clarification_needed',
          traces,
        );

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
        const unavailable = modelUnavailableSentence(finalState.error);
        const planningError = unavailable
          ? `I could not work out how to answer this question. ${unavailable} No data was queried.`
          : 'I could not work out how to answer this question: the language model did not return a usable plan, even after a retry. ' +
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
          withFailure({
            error: 'planning_failed',
            tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
            durationMs: Date.now() - startedAt,
            startedAt,
            llmCallCount: failedTraces.length,
          }),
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
      const verifiedQueryUsed = detectVerifiedQueryUsed(finalPack.verifiedExamples, [
        ...(finalState.querySpecs ?? []).map((q: { fullSql?: string }) => q.fullSql),
        ...(finalState.stepResults ?? []).map((r: { repairedSql?: string }) => r.repairedSql),
      ]);

      const periodCoverage = coverageOfSteps(finalState.stepResults);
      const sourceChangesOutcome = sourceChanges?.outcome() ?? null;
      const datasetsOnlyOutcome = datasetsOnly.outcome();
      const webSearchCode = webSearchNotUsed(webSearchEnabled, webSearchTool, webSearchRefused(webSearchTool));
      const caveats = [
        ...new Set([
          ...(explainerOutput?.caveats ?? []),
          ...sourceChangesCaveats(sourceChangesOutcome),
          ...datasetsOnlyCaveats(datasetsOnlyOutcome),
          ...conversationCaveats(conversationNotUsed),
          ...webSearchCaveats(webSearchCode),
        ]),
      ];
      const metadata: DataAgentMessageMetadata = {
        ...modelMetadata,
        today: todayMetadata,
        toolCalls: finalState.toolCalls || [],
        tokensUsed: finalState.tokensUsed || { prompt: 0, completion: 0, total: 0 },
        datasetsUsed: finalDatasetNames,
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
        caveats: caveats.length ? caveats : undefined,
        ...(webSearchCode ? { webSearch: { code: webSearchCode } } : {}),
        dataLineage: explainerOutput?.dataLineage || undefined,
        cannotAnswer: finalState.cannotAnswer || undefined,
        ...(finalState.partialAnswer && !finalState.cannotAnswer ? { partialGaps: finalState.partialAnswer.gaps } : {}),
        ...(fanOutSummary(finalState.joinPlan) ? { fanOut: fanOutSummary(finalState.joinPlan) } : {}),
        resolvedQuestion,
        ...(conversationNotUsed ? { conversation: conversationNotUsed } : {}),
        revisionsUsed: finalState.revisionCount || 0,
        durationMs: Date.now() - startedAt,
        startedAt,
        llmCallCount: traces.length,
        discovery: storedDiscovery,
        routing: routingMetadata(finalState.routing, finalState.plan, finalState.conceptCoverage),
        ...(requirementsMetadata(finalState.requirementsReport, finalState.questionRequirements)
          ? { requirements: requirementsMetadata(finalState.requirementsReport, finalState.questionRequirements) }
          : {}),
        // Period coverage (#855): the dates asked for and the dates the data has (never logged)
        ...(periodCoverage ? { periodCoverage } : {}),
        ...(explainerOutput?.answerCheck ? { answerCheck: explainerOutput.answerCheck } : {}),
        ...(verifiedQueryUsed ? { verifiedQueryUsed } : {}),
        // Evidence receipt (DA4.4): data answers only (the Explainer's data path builds it)
        ...(explainerOutput?.evidence
          ? { evidence: explainerOutput.evidence }
          : {}),
        ...(explainerOutput?.metricConformance || sourceChangesOutcome || datasetsOnlyOutcome
          ? {
              guards: {
                ...(explainerOutput?.metricConformance ? { metricConformance: explainerOutput.metricConformance } : {}),
                ...(sourceChangesOutcome ? { sourceChanges: sourceChangesOutcome } : {}),
                ...(datasetsOnlyOutcome ? { datasetsOnly: datasetsOnlyOutcome } : {}),
              },
            }
          : {}),
        // Executed queries (DA4.20): every statement that ran, in run order (never logged)
        ...(finalState.executedQueries?.length ? { executedQueries: finalState.executedQueries } : {}),
        ...sourcesMetadata(sources, finalState.executedQueries),
        ...(finalPack.verifiedExamples?.length
          ? { verifiedExamples: finalPack.verifiedExamples.map((e) => ({ id: e.id, score: e.score })) }
          : {}),
      };

      // Structured summary of this turn for the next question's context (DA2.16).
      // SQL and names only, never result rows.
      const turnSummary = buildTurnSummary({
        question: resolved.original ?? userQuestion,
        plan: finalState.plan,
        joinPlan: finalState.joinPlan,
        querySpecs: finalState.querySpecs,
        stepResults: finalState.stepResults,
        dataLineage: explainerOutput?.dataLineage,
        metrics: finalPack.metrics,
      });
      if (turnSummary) metadata.turnSummary = turnSummary;

      // Follow-up questions (DA4.22): built in code from the evidence and the pack, data answers only
      if (agentSettings.suggestionsEnabled && explainerOutput?.evidence && !finalState.cannotAnswer) {
        const followUps = buildFollowUps({
          evidence: explainerOutput.evidence,
          packDatasets: finalPack.datasets,
          resultData: finalState.resultData,
          denyPatterns: agentSettings.valueIndexDenyPatterns,
          periodCoverage,
          today: asker.today,
          fieldNames: await this.fieldNames(ontology.id, explainerOutput.evidence.datasets),
        });
        if (followUps.length > 0) metadata.followUps = followUps;
        // Kinds and counts only: a follow-up can hold a value of a result row
        this.logger.log(`follow_ups count=${followUps.length} kinds=${followUps.map((f) => f.kind).join(',') || 'none'} messageId=${messageId}`);
      }

      // The answer's activity (DA5.1): the events of the run, for the log after a reload
      const storedActivity = (withActivity({}) as { activity?: DataAgentMessageMetadata['activity'] }).activity;
      if (storedActivity) metadata.activity = storedActivity;

      // Diagnostics (DIAG.1): the run context and the signals derived from the metadata above
      const diagnostics = withDiagnostics(metadata, 'complete', traces).diagnostics;
      if (diagnostics) metadata.diagnostics = diagnostics;

      // BF.6: what the question needed and has no data is looked up after the answer is stored, beside this run
      const needed = partialAnswerMode === 'off' || chat.benchmarkId
        ? null
        : neededConcepts(finalState, finalPack, resolved.question);
      await this.dataAgentService.updateAssistantMessage(
        messageId,
        finalContent,
        metadata,
        'complete',
        ...(needed ? [needed] : []),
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
      if (this.endOnEndedAnswer(error, messageId, onEvent)) return;
      if (run.signal.aborted) throw error;
      // A model call timed out after its retries (DA5.1)
      const timedOut = tracer.timeoutFailure();
      if (timedOut) {
        await this.failOnTimeout(messageId, onEvent, timedOut, tracer, startedAt, withFailure);
        return;
      }
      const errorMessage = error instanceof Error ? traceErrorText(error) : 'Agent execution failed';
      const errorStack = error instanceof Error && error.stack ? traceErrorText(error.stack) : undefined;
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
        withDiagnostics({ error: errorMessage }, 'failed', errorTraces),
        'failed',
      );

      onEvent({
        type: 'message_error',
        message: errorMessage,
      });
    }
  }

  /**
   * A Deep research run (DA4.15, #348; docs/specs/DATA_AGENT_RESEARCH.md):
   * builds the research graph, stores `metadata.mode`, `metadata.research`,
   * the evidence, caveats and executed queries, and sends `message_complete`.
   * "Answer now" reaches it as `run.answerNow`. Logs hold ids and counts only.
   */
  private async executeResearch(ctx: {
    chatId: string;
    messageId: string;
    /** What the run works on: the question, or the clarified question with the replies (#850). */
    resolved: ResolvedQuestion;
    /** The user's question as the next turn's context keeps it. */
    turnQuestion: string;
    userId: string;
    run: AnswerRun;
    onEvent: (event: AgentStreamEvent) => void;
    modelName: string;
    phaseModels: any;
    /** Clients of the phases that bind function tools (#848). */
    toolModels: ToolModelMap;
    phaseInfo: any;
    /** Web search is on for this answer; without a tool its provider has none. */
    webSearchEnabled: boolean;
    webSearchTool: Record<string, unknown> | null;
    ontologyId: string;
    connectionId: string;
    databaseName: string;
    databaseType: string;
    /** The connections of the model, when it has several (#649). */
    sources?: AnswerSources | null;
    /** The number formats the semantic model states (NF.4). */
    modelFormats: ModelFormats;
    /** The warehouse calls of the run, completing statements over query datasets (#674). */
    discoveryService: DiscoveryService;
    /** What the datasets-only guard said of the statements sent through `discoveryService` (#736). */
    datasetsOnly: ReturnType<typeof datasetsOnlyRecorder>;
    agentSettings: Awaited<ReturnType<DataAgentAgentService['agentSettings']>>;
    conversationContext: string;
    /** What of the conversation the answer does not use (#1107), or null. */
    conversationNotUsed: ConversationUse | null;
    effectivePreferences: Array<{ key: string; value: string; source: string }>;
    clarificationRound: number;
    ontologyDatasetNames: string[];
    datasetNames: string[];
    /** The date of the run (#855), in the asker's zone (#1160). */
    asker: AskerToday;
    /** What the answer's metadata says of that date. */
    todayMetadata: NonNullable<DataAgentMessageMetadata['today']>;
    discoveryResult: DiscoveryResult;
    startedAt: number;
    /** DA5.1: activity, time limit and visible retries of the run. */
    activityOptions?: ActivityOptions;
    /** DA5.1: adds `activity` to stored metadata (never on benchmark trials). */
    withActivity?: <M extends object>(metadata: M) => M;
    /** DIAG.1: adds `diagnostics` to stored metadata. */
    withDiagnostics?: WithDiagnostics;
    /** DIAG2.2: collects safe descriptions of the run's SQL errors. */
    sqlErrors?: SqlErrorLog;
    /** The second look for a missing concept (#852); null when it is off. */
    coverageRetry?: CoverageRetry | null;
    /** The names the competing measures guard reads (#853); null when it is off. */
    measureCatalog?: MeasureCatalogReader | null;
  }): Promise<void> {
    const { chatId, messageId, resolved, userId, run, onEvent, startedAt, agentSettings } = ctx;
    const withActivity = ctx.withActivity ?? (<M extends object>(m: M) => m);
    const withDiagnostics: WithDiagnostics = ctx.withDiagnostics ?? ((m) => m);
    // llm_call_* of a sub-run carry its subQuestionId (section 5)
    const tracer = new DataAgentTracer(
      messageId,
      run.model.provider.type,
      ctx.modelName,
      run.model.config?.temperature,
      tagSubQuestionEvents(onEvent),
      ctx.phaseInfo,
      ctx.activityOptions,
      run.signal,
    );
    run.tracer = tracer;
    const persistTraces = () => {
      const traces = tracer.getTraces();
      if (traces.length > 0) {
        this.dataAgentService.persistTraces(messageId, traces)
          .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
      }
      return traces;
    };

    if (!this.businessReadService || !this.businessSlicesService || !this.businessSearchService) {
      const message = 'Deep research is not available on this server (the business ontology services are missing). No data was queried.';
      await this.dataAgentService.updateAssistantMessage(
        messageId,
        message,
        withDiagnostics({ error: 'research_unavailable', mode: 'deep_research' }, 'failed'),
        'failed',
      );
      onEvent({ type: 'message_error', message, code: 'research_unavailable' });
      return;
    }

    const limits = researchLimitsOf(agentSettings.research);
    const sourceChanges = this.sourceChangeGuard(ctx.ontologyId, agentSettings.guards);
    // A failed run's metadata: its activity, then its diagnostics
    const withFailure = <M extends object>(metadata: M): M =>
      withDiagnostics(withActivity(metadata), 'failed', tracer.getTraces());
    // A stop ends the loop as "Answer now" does; its report is then never written, since every model call is refused
    const signal = AbortSignal.any([run.answerNow, run.signal]);
    try {
      // A benchmark arm on a registered model brings the prices it started with. Without the id of one it is an arm that names provider and model, or the environment, which has no stated price
      const facts = run.model.priceOverrides ? [] : await this.llmService.modelFacts(run.model.ref);
      const priceOverrides =
        run.model.priceOverrides ??
        (run.model.id
          ? withModelPrices(agentSettings.priceOverrides, facts)
          : withBenchmarkPrices(agentSettings.priceOverrides, statedPrices(facts)));
      const research = buildResearchGraph({
        graph: {
          llm: ctx.phaseModels.default,
          structuredLlm: ctx.phaseModels.default,
          phaseModels: ctx.phaseModels,
          toolModels: ctx.toolModels,
          neoOntologyService: this.neoOntologyService,
          joinPathResolver: this.joinPathResolver,
          discoveryService: ctx.discoveryService,
          sandboxService: this.sandboxService,
          ontologyId: ctx.ontologyId,
          connectionId: ctx.connectionId,
          databaseName: ctx.databaseName,
          databaseType: ctx.databaseType,
          modelFormats: ctx.modelFormats,
          ...(ctx.sources ? { sources: ctx.sources, combineInputRowCap: agentSettings.research.intermediateRowCap } : {}),
          emit: onEvent,
          tracer,
          webSearchTool: ctx.webSearchTool,
          fastPath: true,
          guards: agentSettings.guards,
          valueIndexDenyPatterns: agentSettings.valueIndexDenyPatterns,
          evidenceInPrompt: agentSettings.evidenceInPrompt,
          sqlErrors: ctx.sqlErrors,
          ...(sourceChanges ? { sourceChanges } : {}),
          coverageRetry: ctx.coverageRetry ?? null,
          measureCatalog: ctx.measureCatalog ?? null,
        },
        limits,
        business: {
          readService: this.businessReadService,
          slices: this.businessSlicesService,
          search: this.businessSearchService,
        },
        grounding: this.groundingService,
        groundingSettings: { databaseType: ctx.databaseType, ...(ctx.sources ? { sources: ctx.sources } : {}) },
        signal,
        startedAt,
        callMaxMs: agentSettings.callMaxSeconds * 1000,
        priceOverrides,
      });

      const result = await untilStopped(run.signal, research.invoke({
        question: resolved.question,
        searchText: resolved.original ?? resolved.question,
        ...(resolved.reply
          ? { clarificationReply: resolved.reply.answer || ['use your assumptions', ...resolved.assumptions].join('; ') }
          : {}),
        // #961: the reading the reply picked, matched in code, and what was already shown
        ...(resolved.choice ? { chosenReading: resolved.choice.option, chosenHow: resolved.choice.how } : {}),
        ...(resolved.shownOptions.length ? { shownOptions: resolved.shownOptions } : {}),
        chatId,
        messageId,
        userId,
        userPreferences: ctx.effectivePreferences,
        ontologyDatasetNames: ctx.ontologyDatasetNames,
        conversationContext: ctx.conversationContext,
        clarificationRound: ctx.clarificationRound,
        ...ctx.asker,
      }));
      // A model call of the run itself (scope, reflection, combine, report) timed out after its retries (DA5.1)
      const timedOut = tracer.timeoutFailure();
      if (timedOut) {
        await this.failOnTimeout(messageId, onEvent, timedOut, tracer, startedAt, withFailure, result.tokensUsed, {
          mode: 'deep_research',
        });
        return;
      }
      const traces = persistTraces();
      const researchMeta = this.researchMetadata(result, limits);
      const common = {
        ...answerModelMetadata(run.model),
        mode: 'deep_research' as const,
        today: ctx.todayMetadata,
        toolCalls: researchToolCalls(result.scope.toolCalls),
        tokensUsed: result.tokensUsed,
        datasetsUsed: ctx.datasetNames,
        resolvedQuestion: { isReply: resolved.reply !== null, rounds: resolved.rounds },
        revisionsUsed: 0,
        durationMs: Date.now() - startedAt,
        startedAt,
        llmCallCount: traces.length,
        discovery: ctx.discoveryResult,
      };

      if (result.outcome === 'failed') {
        const message =
          result.error === 'business_layer_unavailable'
            ? 'The research could not start: the business model of this ontology could not be read. No data was queried.'
            : modelUnavailableSentence(result.error)
              ? `The research could not start. ${modelUnavailableSentence(result.error)} No data was queried.`
              : 'The research could not start: no usable research plan was written, even after a retry. No data was queried.';
        this.logger.warn(`Research run failed at scope for message ${messageId}: ${result.error ?? 'unknown'}`);
        await this.dataAgentService.updateAssistantMessage(
          messageId,
          message,
          withFailure({ ...common, error: 'research_failed', research: researchMeta }),
          'failed',
        );
        onEvent({ type: 'message_error', message, code: 'research_failed' });
        return;
      }

      if (result.outcome === 'clarification') {
        const questions = result.clarificationQuestions ?? [];
        const content =
          'I have a question before I start the research:\n\n' +
          questions
            .map((q, i) =>
              `${i + 1}. **${q.question}**\n` +
              q.options.map((o) => `   - **${o.label}**: ${o.interpretation}`).join('\n') +
              `\n   *If not specified, I\u2019ll assume: ${q.assumption}*`,
            )
            .join('\n\n');
        const metadata = withDiagnostics(
          withActivity({ ...common, clarificationQuestions: questions, research: researchMeta }),
          'clarification_needed',
          traces,
        );
        await this.dataAgentService.updateAssistantMessage(messageId, content, metadata, 'clarification_needed');
        onEvent({ type: 'clarification_requested', questions });
        onEvent({ type: 'message_complete', content, metadata, status: 'clarification_needed' });
        return;
      }

      const report = result.report;
      const content = report?.report.answer ?? result.answer ?? '';
      const sourceChangesOutcome = sourceChanges?.outcome() ?? null;
      const datasetsOnlyOutcome = ctx.datasetsOnly.outcome();
      const webSearchCode = webSearchNotUsed(ctx.webSearchEnabled, ctx.webSearchTool, webSearchRefused(ctx.webSearchTool));
      const caveats = [
        ...new Set([
          ...(report?.caveats.length ? report.caveats : result.scope.caveats),
          ...sourceChangesCaveats(sourceChangesOutcome),
          ...datasetsOnlyCaveats(datasetsOnlyOutcome),
          ...conversationCaveats(ctx.conversationNotUsed),
          ...webSearchCaveats(webSearchCode),
        ]),
      ];
      const metadata: DataAgentMessageMetadata = {
        ...common,
        research: researchMeta,
        ...(ctx.conversationNotUsed ? { conversation: ctx.conversationNotUsed } : {}),
        ...(result.periodCoverage ? { periodCoverage: result.periodCoverage } : {}),
        ...(report?.evidence ? { evidence: report.evidence } : {}),
        ...(caveats.length ? { caveats } : {}),
        ...(webSearchCode ? { webSearch: { code: webSearchCode } } : {}),
        ...(result.cannotAnswer
          ? {
              cannotAnswer:
                sourceChanges && result.cannotAnswer.reason === SOURCE_CHANGED
                  ? { ...result.cannotAnswer, changedElements: sourceChanges.changedElements() }
                  : result.cannotAnswer,
            }
          : {}),
        ...(sourceChangesOutcome || datasetsOnlyOutcome
          ? {
              guards: {
                ...(sourceChangesOutcome ? { sourceChanges: sourceChangesOutcome } : {}),
                ...(datasetsOnlyOutcome ? { datasetsOnly: datasetsOnlyOutcome } : {}),
              },
            }
          : {}),
        ...(result.executedQueries.length ? { executedQueries: result.executedQueries } : {}),
        ...sourcesMetadata(ctx.sources, result.executedQueries),
        ...(report?.evidence?.datasets?.length ? { datasetsUsed: report.evidence.datasets } : {}),
      };
      // A Standard follow-up after a research answer keeps its context (section 1)
      const turnSummary = report ? buildResearchTurnSummary(ctx.turnQuestion, report.report) : null;
      if (turnSummary) metadata.turnSummary = turnSummary;
      const storedActivity = (withActivity({}) as { activity?: DataAgentMessageMetadata['activity'] }).activity;
      if (storedActivity) metadata.activity = storedActivity;
      const diagnostics = withDiagnostics(metadata, 'complete', traces).diagnostics;
      if (diagnostics) metadata.diagnostics = diagnostics;

      await this.dataAgentService.updateAssistantMessage(messageId, content, metadata, 'complete');
      onEvent({ type: 'message_complete', content, metadata });
    } catch (error) {
      if (this.endOnEndedAnswer(error, messageId, onEvent)) return;
      if (run.signal.aborted) throw error;
      const timedOut = tracer.timeoutFailure();
      if (timedOut) {
        await this.failOnTimeout(messageId, onEvent, timedOut, tracer, startedAt, withFailure, undefined, { mode: 'deep_research' });
        return;
      }
      const errorMessage = error instanceof Error ? traceErrorText(error) : 'Research run failed';
      this.logger.error(`Research run failed for message ${messageId}: ${error instanceof Error ? error.name : 'error'}`);
      const errorTraces = persistTraces();
      await this.dataAgentService.updateAssistantMessage(
        messageId,
        '',
        withDiagnostics({ error: errorMessage, mode: 'deep_research' }, 'failed', errorTraces),
        'failed',
      );
      onEvent({ type: 'message_error', message: errorMessage });
    }
  }

  /**
   * The chat was deleted while the answer ran (#747), or the answer was ended
   * as interrupted (#819): tells the browser, writes nothing. False for any other error.
   */
  private endOnEndedAnswer(error: unknown, messageId: string, onEvent: (event: AgentStreamEvent) => void): boolean {
    if (error instanceof AnswerEndedError) {
      this.logger.warn(`Message ${messageId} had already ended (${error.status}): nothing written over it`);
      // Any other status is this run's own answer, already stored and sent
      if (error.status === 'failed') onEvent({ type: 'message_error', message: error.message, code: ANSWER_INTERRUPTED });
      return true;
    }
    if (!(error instanceof ChatDeletedError)) return false;
    this.logger.log(`Answer ${messageId} ended: its chat was deleted`);
    onEvent({ type: 'message_error', message: error.message, code: CHAT_DELETED });
    return true;
  }

  /**
   * The owner stopped the answer (#817): it ends `cancelled` with the text
   * written so far, its activity and the traces of its model calls.
   */
  private async endStopped(messageId: string, run: AnswerRun, mode?: AgentMode): Promise<void> {
    // The call that was cut off records its trace first
    await new Promise((resolve) => setImmediate(resolve));
    const traces = run.tracer?.getTraces() ?? [];
    this.dataAgentService.persistTraces(messageId, traces)
      .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
    const tokens = (of: 'promptTokens' | 'completionTokens' | 'totalTokens') => traces.reduce((sum, trace) => sum + trace[of], 0);
    const metadata = run.withDiagnostics(
      run.withActivity({
        ...(mode === 'deep_research' ? { mode } : {}),
        tokensUsed: { prompt: tokens('promptTokens'), completion: tokens('completionTokens'), total: tokens('totalTokens') },
        durationMs: Date.now() - run.startedAt,
        startedAt: run.startedAt,
        llmCallCount: traces.length,
      }),
      'cancelled',
      traces,
    );
    try {
      await this.dataAgentService.updateAssistantMessage(messageId, run.written, metadata, 'cancelled');
    } catch (error) {
      if (this.endOnEndedAnswer(error, messageId, run.emit)) return;
      throw error;
    }
    this.logger.log(`Answer ${messageId} was stopped by its owner`);
    run.emit({ type: 'message_complete', content: run.written, metadata, status: 'cancelled' });
  }

  /**
   * `metadata.diagnostics` of a run (DIAG.1, #515): the run context and the
   * signals derived from the metadata being stored, the run's activity events
   * and a summary of its model calls. Built from what the run already holds:
   * it sends nothing to a model and reads no database. A failure never fails
   * the answer: the metadata is returned unchanged and the log holds the
   * message id only.
   */
  private attachDiagnostics<M extends object>(
    metadata: M,
    status: AnswerEndStatus,
    run: {
      messageId: string;
      mode: AgentMode;
      model: AnswerModel;
      phaseInfo: PhaseModelInfoMap | null;
      versions: AnswerVersions | null;
      agentSettings: Awaited<ReturnType<DataAgentAgentService['agentSettings']>>;
      activity: ReadonlyArray<{ phase: string; kind: string; detail: Record<string, unknown> }>;
      traces: CollectedTrace[];
      sqlErrors: DiagnosticSqlError[];
    },
  ): M & { diagnostics?: MessageDiagnostics } {
    try {
      const diagnostics: MessageDiagnostics = {
        context: buildRunContext({
          commit: parseCommit(process.env.KNECTA_GIT_SHA),
          mode: run.mode,
          provider: run.model.provider.type,
          phaseInfo: run.phaseInfo,
          dataAgentSettings: run.agentSettings.dataAgent,
          // `pinned` belongs to the benchmark, which keeps it in its own snapshot
          agentConfig: run.model.config ? { ...run.model.config, pinned: undefined } : null,
          versions: run.versions,
        }),
        signals: deriveSignals({
          metadata,
          status,
          activity: run.activity,
          traces: summarizeTraces(run.traces),
          slowCallSeconds: run.agentSettings.activity.slowCallSeconds,
        }),
        ...(run.sqlErrors.length > 0 ? { sqlErrors: run.sqlErrors } : {}),
      };
      return { ...metadata, diagnostics };
    } catch {
      this.logger.warn(`Diagnostics could not be built for message ${run.messageId}`);
      return metadata;
    }
  }

  /** The run's activity options (DA5.1) from `dataAgent.activity`, `dataAgent.llm` and `llm.maxRetries`. */
  private activityOptions(
    settings: Pick<Awaited<ReturnType<DataAgentAgentService['agentSettings']>>, 'activity' | 'callTimeoutSeconds' | 'callMaxSeconds' | 'degenerateOutputChars'>,
    startedAt: number,
  ): ActivityOptions {
    const maxRetries =
      typeof (this.llmService as Partial<LlmService>).getMaxRetries === 'function' ? this.llmService.getMaxRetries() : 3;
    return {
      enabled: settings.activity.enabled,
      startedAt,
      slowCallMs: settings.activity.slowCallSeconds * 1000,
      callTimeoutMs: settings.callTimeoutSeconds * 1000,
      callMaxMs: settings.callMaxSeconds * 1000,
      degenerateOutputChars: settings.degenerateOutputChars,
      maxRetries,
      reasoningSummary: settings.activity.reasoningSummary.enabled,
    };
  }

  /**
   * Request options of the run's provider clients (DA5.1): the call time
   * limit (the total one when there is no idle one, so that a client's own
   * default does not end the call first), the output-token limit (DA6.1), no client retries (the tracer retries with the same total
   * attempts, each one visible) and, when switched on, reasoning summaries.
   */
  private clientOptions(activity: ActivityOptions, maxOutputTokens: number): ChatClientOptions {
    const timeoutMs = activity.callTimeoutMs > 0 ? activity.callTimeoutMs : activity.callMaxMs;
    return {
      maxRetries: 0,
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
      ...(maxOutputTokens > 0 ? { maxOutputTokens } : {}),
      ...(activity.reasoningSummary ? { reasoningSummary: true } : {}),
    };
  }

  /**
   * A model call's last attempt was stopped: it passed `callTimeoutSeconds`
   * (DA5.1) or `callMaxSeconds`, or stopped making progress (DA6.2). The
   * message fails with a text naming the step and what happened, its metadata
   * records the failed phase and `reason: "llm_timeout"`, and `message_error`
   * carries the same text. Logs hold ids, phase, kind and limit.
   */
  private async failOnTimeout(
    messageId: string,
    onEvent: (event: AgentStreamEvent) => void,
    timedOut: LlmTimeoutFailure,
    tracer: DataAgentTracer,
    startedAt: number,
    withActivity: <M extends object>(metadata: M) => M,
    tokensUsed?: { prompt: number; completion: number; total: number },
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const message = `${llmTimeoutMessage(timedOut.phase, timedOut.limitMs, timedOut.kind)} No answer was produced. Please try again.`;
    this.logger.warn(`Data Agent model call timed out for message ${messageId}: phase=${timedOut.phase} kind=${timedOut.kind} limitMs=${timedOut.limitMs}`);
    const traces = tracer.getTraces();
    if (traces.length > 0) {
      this.dataAgentService.persistTraces(messageId, traces)
        .catch((err) => this.logger.error(`Failed to persist LLM traces: ${err.message}`));
    }
    await this.dataAgentService.updateAssistantMessage(
      messageId,
      message,
      withActivity({
        ...extra,
        error: 'llm_timeout',
        reason: 'llm_timeout',
        failedPhase: timedOut.phase,
        ...(timedOut.limitMs > 0 ? { limitSeconds: Math.round(timedOut.limitMs / 1000) } : {}),
        tokensUsed: tokensUsed ?? { prompt: 0, completion: 0, total: 0 },
        durationMs: Date.now() - startedAt,
        startedAt,
        llmCallCount: traces.length,
      }),
      'failed',
    );
    onEvent({ type: 'message_error', message, code: 'llm_timeout', phase: timedOut.phase });
  }

  /** `metadata.research` of a run (never result rows). */
  private researchMetadata(run: ResearchRunResult, limits: ResearchLimits): MessageResearchMetadata {
    const { maxParallel: _maxParallel, ...stored } = limits;
    // In the order of the plan: they run in parallel, so `findingsRaw` is in the order they ended; one the plan lacks goes last
    const planned = (run.brief?.subQuestions ?? []).map((sq) => sq.id);
    const place = (id: string) => (planned.includes(id) ? planned.indexOf(id) : planned.length);
    const subQuestions = run.findingsRaw
      .flatMap((f) => (f.investigation ? [{ subQuestionId: f.subQuestionId, investigation: f.investigation, ...(f.nearest ? { nearest: f.nearest } : {}) }] : []))
      .sort((a, b) => place(a.subQuestionId) - place(b.subQuestionId));
    return {
      brief: run.brief,
      located: run.located,
      ...(run.report ? { report: run.report.report } : {}),
      reflections: run.reflections,
      limits: stored,
      ...(run.corroboration.length ? { corroboration: run.corroboration } : {}),
      ...(run.droppedSubQuestions.length ? { droppedSubQuestions: run.droppedSubQuestions } : {}),
      scopeOutcome: run.scope.outcome,
      ...(run.scope.toolsUnavailable || run.scope.clarificationResolved || run.scope.periodDropped
        ? {
            scope: {
              ...(run.scope.toolsUnavailable ? { toolsUnavailable: run.scope.toolsUnavailable } : {}),
              ...(run.scope.clarificationResolved ? { clarificationResolved: run.scope.clarificationResolved } : {}),
              // #962: a period the model added to a question that names none was removed
              ...(run.scope.periodDropped ? { periodDropped: true as const } : {}),
            },
          }
        : {}),
      budget: run.budget.snapshot(),
      ...(subQuestions.length ? { subQuestions } : {}),
      // #1140: a measure used in place of the one asked for, and sub-questions restated around a result that was not found
      ...(run.substitutedMeasure?.length ? { substitutedMeasure: run.substitutedMeasure } : {}),
      ...(run.restatedSubQuestions?.length ? { restatedSubQuestions: run.restatedSubQuestions } : {}),
    };
  }

  /** The second look for a missing concept (#852), with the grounding options of the answer; null when it is switched off. */
  private coverageRetry(ontologyId: string, guards: GuardSettings, options: GroundingOptions): CoverageRetry | null {
    if (!guards.conceptCoverage.enabled || guards.conceptCoverage.lookAgain?.enabled === false) return null;
    return {
      lookAgain: (phrases) => this.groundingService.buildContextPack(ontologyId, phrases.join(' '), [], [], options),
      extendPack: (pack, addition) => this.groundingService.extendContextPack(pack, addition, options),
    };
  }

  /** The names of the whole ontology for the competing measures guard (#853), from the caches grounding uses; null when it is off. */
  private measureCatalog(ontologyId: string, guards: GuardSettings): MeasureCatalogReader | null {
    if (!guards.competingMeasures?.enabled) return null;
    return async () => {
      const [catalog, topology] = await Promise.all([
        this.groundingService.getCatalog(ontologyId),
        this.joinPathResolver.getTopology(ontologyId),
      ]);
      return { datasets: catalog.datasets, metrics: catalog.metrics, relationships: topology.edges };
    };
  }

  /** Display names of the fields of these datasets in the business model (#856); none when they cannot be read. */
  private async fieldNames(ontologyId: string, datasets: string[]): Promise<ReadonlyMap<string, string> | undefined> {
    try {
      return await this.businessReadService?.attributeDisplayNames(ontologyId, datasets);
    } catch (error) {
      this.logger.warn(`follow_ups ontology=${ontologyId} business names not read: ${error instanceof Error ? error.name : 'error'}`);
      return undefined;
    }
  }

  /** The source changes guard of one answer (OD.17), or null when `dataAgent.guards.sourceChanges` is off: then nothing is read. */
  private sourceChangeGuard(ontologyId: string, guards: GuardSettings): SourceChangeGuard | null {
    if (!guards.sourceChanges?.enabled) return null;
    return new SourceChangeGuard({
      ontologyId,
      maxAgeHours: guards.sourceChanges.maxAgeHours,
      // Without the service the read fails and the check is recorded as not run
      read: async (id) => {
        if (!this.doctorReadService) throw new Error('DoctorReadService is not available');
        return this.doctorReadService.openBreakingSubjects(id);
      },
    });
  }

  /**
   * `dataAgent.conversation.contextBudgetTokens`, `dataAgent.fastPath.enabled`
   * and `dataAgent.guards` (epic #166), or their defaults when the settings
   * cannot be read.
   */
  /**
   * #1160: the zone saved in the asker's profile, or null. A read that fails
   * counts the run in UTC; the warning holds the user id only.
   */
  private async profileTimeZone(userId: string): Promise<string | null> {
    try {
      const settings = await this.prisma.userSettings.findUnique({ where: { userId }, select: { value: true } });
      const zone = (settings?.value as { timeZone?: unknown } | null | undefined)?.timeZone;
      return typeof zone === 'string' && isValidTimeZone(zone) ? zone : null;
    } catch {
      this.logger.warn(`Could not read the time zone of user ${userId}; today is counted in UTC`);
      return null;
    }
  }

  private async agentSettings(): Promise<{
    contextBudgetTokens: number;
    /** `dataAgent.conversation.historyMessages` (#1107): messages read as history. */
    historyMessages: number;
    fastPathEnabled: boolean;
    guards: GuardSettings;
    valueIndexDenyPatterns: string[];
    evidenceInPrompt: boolean;
    suggestionsEnabled: boolean;
    research: ResearchSettings;
    priceOverrides: PriceOverride[];
    activity: ActivitySettings;
    callTimeoutSeconds: number;
    /** `dataAgent.llm.callMaxSeconds` and `degenerateOutputChars` (DA6.2, #846); 0 = off. */
    callMaxSeconds: number;
    degenerateOutputChars: number;
    /** `dataAgent.llm.maxOutputTokens` (DA6.1); 0 = no limit. */
    maxOutputTokens: number;
    /** The whole effective `dataAgent` block, for the diagnostics snapshot (DIAG.1). */
    dataAgent: DataAgentSettings;
  }> {
    const defaults = resolveDataAgentSettings(undefined);
    const fallback = {
      contextBudgetTokens: DEFAULT_CONVERSATION_BUDGET_TOKENS,
      historyMessages: defaults.conversation.historyMessages,
      fastPathEnabled: defaults.fastPath.enabled,
      guards: defaults.guards,
      valueIndexDenyPatterns: defaults.valueIndex.denyPatterns,
      evidenceInPrompt: defaults.evidence.inPrompt,
      suggestionsEnabled: defaults.suggestions.enabled,
      research: defaults.research ?? DEFAULT_RESEARCH_SETTINGS,
      priceOverrides: [] as PriceOverride[],
      activity: defaults.activity,
      callTimeoutSeconds: defaults.llm.callTimeoutSeconds,
      callMaxSeconds: defaults.llm.callMaxSeconds,
      degenerateOutputChars: defaults.llm.degenerateOutputChars,
      maxOutputTokens: defaults.llm.maxOutputTokens,
      dataAgent: defaults,
    };
    if (!this.systemSettingsService) {
      return fallback;
    }
    try {
      const settings: any = await this.systemSettingsService.getSettings();
      const dataAgent = resolveDataAgentSettings(settings?.dataAgent);
      return {
        contextBudgetTokens: dataAgent.conversation.contextBudgetTokens,
        historyMessages: dataAgent.conversation.historyMessages,
        fastPathEnabled: dataAgent.fastPath.enabled,
        guards: dataAgent.guards,
        valueIndexDenyPatterns: dataAgent.valueIndex.denyPatterns,
        evidenceInPrompt: dataAgent.evidence.inPrompt,
        suggestionsEnabled: dataAgent.suggestions.enabled,
        research: dataAgent.research ?? DEFAULT_RESEARCH_SETTINGS,
        // For the budgetUsd of Deep research
        priceOverrides: Array.isArray(settings?.benchmarks?.prices) ? settings.benchmarks.prices : [],
        // DA5.1: live activity and the model call time limit
        activity: dataAgent.activity,
        callTimeoutSeconds: dataAgent.llm.callTimeoutSeconds,
        callMaxSeconds: dataAgent.llm.callMaxSeconds,
        degenerateOutputChars: dataAgent.llm.degenerateOutputChars,
        maxOutputTokens: dataAgent.llm.maxOutputTokens,
        dataAgent,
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
        ...queryDatasetFields(d),
      })),
      joinStatus: pack.joins.status,
      trimmed: pack.trimming.applied,
      warnings: pack.warnings,
    };
  }
}

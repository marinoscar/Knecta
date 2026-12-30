/**
 * An answer on an ontology that has business concepts and no semantic model
 * (BF.5, #1232; docs/specs/BUSINESS-FIRST-ONTOLOGY.md). It shares the
 * lifecycle of every answer (start, activity, stop, traces, diagnostics, end)
 * and nothing else: no graph, no grounding, no connection, no SQL.
 *
 * One model call says what the question asks and which things it needs; code
 * finds them in the business model and writes the refusal. A definition gets a
 * second call that sees only the terms found. Nothing here is logged but ids,
 * codes and counts.
 */
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { Logger } from '@nestjs/common';
import { TokenBudgetExceededException } from '../../../ai-usage/token-budget.exception';
import type { LlmModelConfig, LlmService } from '../../../llm/llm.service';
import type { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';
import { type AnswerEndStatus, throwIfStopped, untilStopped } from '../../answer-end';
import { AnswerEndedError, ChatDeletedError } from '../../chat-deleted';
import type { DataAgentService } from '../../data-agent.service';
import type { AnswerVersions } from '../../diagnostics';
import type { PhaseModelInfoMap } from '../phase-models';
import type { CollectedTrace, DataAgentMessageMetadata, RoutingInfo } from '../types';
import { type ActivityOptions, type ActivityRecorder, createActivityEmitter } from '../utils/activity';
import { ActivityProgress } from '../utils/activity-progress';
import { DataAgentTracer, traceStructured } from '../utils/data-agent-tracer';
import { INFORMATION_CAVEAT } from '../utils/information';
import { outputLimitCaveats } from '../utils/result-caveats';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { isWriteRequest, READ_ONLY_ANSWER, readOnlyArtifact } from '../utils/write-request';
import {
  BY_WORDS_CAVEAT,
  closestLines,
  CONVERSATIONAL_ANSWER,
  DEFINITIONS_CAVEAT,
  definitionFollowUps,
  definitionLines,
  noDataAnswer,
  noMatchAnswer,
  notDefined,
  overviewAnswer,
  relatedLine,
  SOURCE_LINE,
  type CodeAnswer,
} from './answers';
import { matchNeeds, type MatchResult, matchWords } from './match';
import { CLASSIFY_PURPOSE, classifyInput, classifyPrompt, clip, EXPLAIN_PURPOSE, explainInput, explainPrompt } from './prompts';
import { type BusinessQuestion, BusinessQuestionSchema } from './schema';
import { type BusinessReads, type BusinessSearch, type BusinessTerms, readTerms, searchConcepts, termsFor } from './terms';

/** Messages of the conversation the first call sees, and their length. */
const CONVERSATION_MESSAGES = 4;
const CONVERSATION_CHARS = 500;
/** Longest question given to a model call and to the search. */
const QUESTION_CHARS = 8000;

export type BusinessOnlyMetadata = DataAgentMessageMetadata & { businessOnly: true };

type Diagnose = <M extends object>(
  metadata: M,
  status: AnswerEndStatus,
  run: { provider: string | null; phaseInfo: PhaseModelInfoMap | null; versions: AnswerVersions; traces: CollectedTrace[] },
) => M & Pick<DataAgentMessageMetadata, 'diagnostics'>;

export interface BusinessOnlyAnswer {
  ontologyId: string;
  messageId: string;
  question: string;
  /** Messages of the chat, oldest first; the question can be the last. */
  history: ReadonlyArray<{ role: string; content: string }>;
  mode: 'standard' | 'deep_research';
  provider: string | undefined;
  providerConfig: LlmModelConfig | undefined;
  startedAt: number;
  suggestionsEnabled: boolean;
  activityOptions: ActivityOptions;
  /** False for a benchmark chat. */
  storeActivity: boolean;
  /** The run as the end of a stopped answer reads it (`AnswerRun`). */
  run: {
    readonly signal: AbortSignal;
    progress?: ActivityProgress;
    tracer?: DataAgentTracer;
    withActivity: <M extends object>(metadata: M) => M;
    withDiagnostics: <M extends object>(metadata: M, status: AnswerEndStatus, traces?: CollectedTrace[]) => M;
  };
  activityLog: ActivityRecorder;
  emit: (event: { type: string; [key: string]: any }) => void;
  diagnose: Diagnose;
  deps: {
    reads: BusinessReads & Pick<BusinessOntologyReadService, 'getLayerVersion'>;
    search: BusinessSearch;
    /** The models of the phases. The service gets them, inside the usage context it set. */
    phaseModels: () => ReturnType<LlmService['getPhaseModels']>;
    llm: Pick<LlmService, 'resolveModelName' | 'getDefaultProvider'>;
    messages: Pick<DataAgentService, 'updateAssistantMessage' | 'persistTraces' | 'storeActivity'>;
    logger: Pick<Logger, 'log' | 'warn' | 'error'>;
    /** The message of an error without credentials: it is stored and sent. */
    errorText: (error: Error) => string;
  };
}

/** What a step throws that ends the answer: a model failure never does. */
function endsAnswer(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || error instanceof TokenBudgetExceededException || error instanceof AnswerEndedError || error instanceof ChatDeletedError;
}

interface Written extends CodeAnswer {
  routing: Pick<RoutingInfo, 'route' | 'tier'>;
  caveats: string[];
  match: MatchResult;
}

export async function answerBusinessOnly(answer: BusinessOnlyAnswer): Promise<void> {
  const { run, emit, messageId, ontologyId, startedAt, activityLog, deps } = answer;
  const { signal } = run;
  const deepResearch = answer.mode === 'deep_research';
  const question = answer.question.slice(0, QUESTION_CHARS);

  const activity = createActivityEmitter(emit as Parameters<typeof createActivityEmitter>[0], answer.activityOptions);
  const keepActivity = answer.storeActivity && answer.activityOptions.enabled;
  const withActivity = (run.withActivity = <M extends object>(metadata: M): M => {
    const list = keepActivity ? activityLog.list() : [];
    return list.length ? { ...metadata, activity: list } : metadata;
  });
  if (keepActivity) {
    run.progress = new ActivityProgress(async () => deps.messages.storeActivity(messageId, answer.mode, activityLog.latest()));
  }

  const versions: AnswerVersions = {
    semanticModelId: null,
    semanticModelVersion: null,
    ontologySourceModelHash: null,
    ontologyOutOfDate: null,
    businessLayerVersion: null,
    graphVersion: null,
  };
  let provider: string | null = answer.provider ?? null;
  let phaseInfo: PhaseModelInfoMap | null = null;
  const diagnosed = <M extends object>(metadata: M, status: AnswerEndStatus, traces: CollectedTrace[] = []) =>
    answer.diagnose(metadata, status, { provider, phaseInfo, versions, traces });
  run.withDiagnostics = diagnosed;

  const { models, info } = await deps.phaseModels();
  phaseInfo = info;
  const modelName = info.default?.model || (await deps.llm.resolveModelName(answer.provider, answer.providerConfig));
  provider = answer.provider || (await deps.llm.getDefaultProvider()) || 'default';
  const tracer = new DataAgentTracer(
    messageId,
    answer.provider || 'default',
    modelName,
    answer.providerConfig?.temperature,
    emit as ConstructorParameters<typeof DataAgentTracer>[4],
    info,
    answer.activityOptions,
    signal,
  );
  run.tracer = tracer;
  throwIfStopped(signal);

  let tokens = { prompt: 0, completion: 0, total: 0 };
  const count = (response: unknown) => {
    tokens = mergeTokenUsage(tokens, extractTokenUsage(response));
  };

  /** What the question asks, from the first model call; null when it gave no usable reply. */
  const classify = async (terms: BusinessTerms, conversation: string): Promise<BusinessQuestion | null> => {
    try {
      const { response } = await traceStructured<any>(
        tracer,
        { phase: 'router', purpose: CLASSIFY_PURPOSE, structuredOutput: true },
        [new SystemMessage(classifyPrompt()), new HumanMessage(classifyInput({ ...terms, conversation, question }))],
        models.router.withStructuredOutput(BusinessQuestionSchema, { name: 'classify_business_question', includeRaw: true }),
      );
      count(response?.raw);
      const parsed = BusinessQuestionSchema.safeParse(response?.parsed);
      return parsed.success ? parsed.data : null;
    } catch (error) {
      if (endsAnswer(error, signal)) throw error;
      return null;
    }
  };

  /** The explanation of the matched terms, streamed; null when the model wrote none. */
  const explain = async (match: MatchResult): Promise<{ text: string; caveats: string[] } | null> => {
    const messages = [new SystemMessage(explainPrompt()), new HumanMessage(explainInput(match.items, question))];
    const model = models.explainer;
    try {
      const { response, text, trace } = await tracer.traceStream(
        { phase: 'explainer', purpose: EXPLAIN_PURPOSE, structuredOutput: false },
        messages,
        (o) => (o?.signal ? model.stream(messages, { signal: o.signal }) : model.stream(messages)),
        (delta) => emit({ type: 'message_chunk', content: delta }),
      );
      count(response);
      return text.trim() ? { text: text.trimEnd(), caveats: outputLimitCaveats(trace) } : null;
    } catch (error) {
      if (endsAnswer(error, signal)) throw error;
      return null;
    }
  };

  const write = async (terms: BusinessTerms, asked: BusinessQuestion | null, match: MatchResult): Promise<Written> => {
    if (asked === null) {
      if (isWriteRequest(question)) {
        return { text: READ_ONLY_ANSWER, cannotAnswer: readOnlyArtifact(), routing: { route: null, tier: 'write_request' }, caveats: [], match };
      }
      return { ...noDataAnswer(match, terms), routing: { route: null, tier: 'simple' }, caveats: [BY_WORDS_CAVEAT], match };
    }
    if (asked.kind === 'write_request' || (asked.kind === 'conversational' && isWriteRequest(question))) {
      return { text: READ_ONLY_ANSWER, cannotAnswer: readOnlyArtifact(), routing: { route: 'write_request', tier: 'write_request' }, caveats: [], match };
    }
    if (asked.kind === 'conversational' && match.items.length === 0) {
      return { text: CONVERSATIONAL_ANSWER, routing: { route: 'conversational', tier: 'conversational' }, caveats: [], match };
    }
    if (asked.kind !== 'definition') {
      return { ...noDataAnswer(match, terms), routing: { route: 'simple', tier: 'simple' }, caveats: [], match };
    }
    const routing = { route: 'information', tier: 'information' } as const;
    const aside = [closestLines(match.closest), notDefined(match.unmatched), relatedLine(match.related)];
    if (match.items.length === 0 && match.closest.length > 0) {
      return { text: [...aside, SOURCE_LINE].filter(Boolean).join('\n\n'), routing, caveats: [INFORMATION_CAVEAT], match };
    }
    if (match.items.length === 0) {
      return match.unmatched.length > 0
        ? { ...noMatchAnswer(match.unmatched, terms, match.related), routing, caveats: [], match }
        : { ...overviewAnswer(terms), routing, caveats: [INFORMATION_CAVEAT], match };
    }
    const explained = await explain(match);
    const text = [explained?.text ?? definitionLines(match.items), ...aside, SOURCE_LINE].filter(Boolean).join('\n\n');
    return { text, routing, caveats: [INFORMATION_CAVEAT, ...(explained?.caveats ?? [DEFINITIONS_CAVEAT])], match };
  };

  let tracesStored = false;
  const persistTraces = async (traces: CollectedTrace[]) => {
    if (traces.length === 0 || tracesStored) return;
    tracesStored = true;
    await deps.messages.persistTraces(messageId, traces).catch((err: Error) => deps.logger.error(`Failed to persist LLM traces: ${err.message}`));
  };

  try {
    const earlier = [...answer.history];
    const last = earlier[earlier.length - 1];
    if (last?.role === 'user' && last.content === answer.question) earlier.pop();
    activity('grounding', 'context_read', { followUp: earlier.length > 0, turns: earlier.filter((m) => m.role === 'assistant').length });
    const recent = earlier.slice(-CONVERSATION_MESSAGES);
    const conversation = recent.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${clip(m.content, CONVERSATION_CHARS)}`).join('\n');
    const lastAsked = [...recent].reverse().find((m) => m.role === 'user')?.content ?? '';

    versions.businessLayerVersion = await untilStopped(signal, deps.reads.getLayerVersion(ontologyId));
    let terms = await untilStopped(
      signal,
      termsFor(deps.reads, deps.search, ontologyId, `${question.slice(0, 1500)} ${clip(lastAsked, CONVERSATION_CHARS)}`),
    );
    const asked = await classify(terms, conversation);
    throwIfStopped(signal);

    const matched = (): MatchResult =>
      asked ? matchNeeds(asked, question, conversation, terms.concepts) : { items: matchWords(question, terms.concepts), unmatched: [], closest: [], related: [] };
    let match = matched();
    // A large business model: what the first call named is searched for among the terms it did not see
    const missed = [...match.unmatched, ...match.closest.map((c) => c.phrase)];
    if (terms.more && missed.length > 0) {
      const have = new Set(terms.concepts.map((c) => c.key));
      const found = (await untilStopped(signal, searchConcepts(deps.search, ontologyId, missed.join(' ')))).filter((n) => !have.has(n));
      const added = await untilStopped(signal, readTerms(deps.reads, ontologyId, found.slice(0, 20)));
      if (added.length > 0) {
        terms = { ...terms, concepts: [...terms.concepts, ...added] };
        match = matched();
      }
    }

    const written = await write(terms, asked, match);
    throwIfStopped(signal);
    emit({ type: 'text', content: written.text });

    const traces = tracer.getTraces();
    await persistTraces(traces);
    const followUps = answer.suggestionsEnabled ? definitionFollowUps([...match.items, ...match.closest.map((c) => c.item)], terms) : [];
    const base: BusinessOnlyMetadata = withActivity({
      ...(deepResearch ? { mode: 'deep_research' as const } : {}),
      businessOnly: true as const,
      toolCalls: [],
      tokensUsed: tokens,
      datasetsUsed: [],
      ...(written.cannotAnswer ? { cannotAnswer: written.cannotAnswer } : {}),
      ...(written.dataGaps ? { dataGaps: written.dataGaps } : {}),
      ...(written.caveats.length ? { caveats: written.caveats } : {}),
      revisionsUsed: 0,
      durationMs: Date.now() - startedAt,
      startedAt,
      llmCallCount: traces.length,
      routing: { fastPath: true, ...written.routing, escalated: false, repairs: 0 },
      ...(followUps.length ? { followUps } : {}),
    });
    const metadata = diagnosed(base, 'complete', traces);
    await deps.messages.updateAssistantMessage(messageId, written.text, metadata, 'complete');
    emit({ type: 'message_complete', content: written.text, metadata });
    deps.logger.log(
      `Business-only answer message=${messageId} tier=${written.routing.tier} reason=${written.cannotAnswer?.reason ?? 'none'} ` +
        `terms=${terms.concepts.length} matched=${match.items.length} unmatched=${match.unmatched.length} llmCalls=${traces.length}`,
    );
  } catch (error) {
    // A stop, a deleted chat and an answer that has ended are the service's to finish
    if (signal.aborted || error instanceof AnswerEndedError || error instanceof ChatDeletedError) throw error;
    const message = error instanceof Error ? deps.errorText(error) : 'Agent execution failed';
    deps.logger.error(`Business-only answer failed for message ${messageId} (${error instanceof Error ? error.name : 'unknown'})`);
    const traces = tracer.getTraces();
    await persistTraces(traces);
    await deps.messages.updateAssistantMessage(messageId, '', diagnosed(withActivity({ error: message, businessOnly: true }), 'failed', traces), 'failed');
    emit({ type: 'message_error', message });
  }
}

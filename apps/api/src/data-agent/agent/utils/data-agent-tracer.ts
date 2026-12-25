import { BaseMessage } from '@langchain/core/messages';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { concat } from '@langchain/core/utils/stream';
import { extractTokenUsage } from './token-tracker';
import { EmitFn } from '../graph';
import { LlmTraceInput, CollectedTrace } from '../types';
import { extractTextContent } from './content-extractor';
import { PhaseModelInfoMap, phaseForTrace } from '../phase-models';
import { AnswerStoppedError, throwIfStopped } from '../../answer-end';
import {
  ACTIVITY_OFF,
  createActivityEmitter,
  ActivityKind,
  ActivityOptions,
  LlmTimeoutError,
  TopLevelFieldReader,
  isRetryableLlmError,
  reasoningFragmentOf,
  structuredFragmentOf,
  summarizeField,
} from './activity';
import { currentSubQuestionId } from './sub-question-context';

/** Options of one traced call. */
export interface TraceCallOptions {
  /**
   * Called before each extra model request of the call (a retry, or the
   * fallback from streaming to `invoke`). Throwing refuses it: the research
   * budget (`budget.ts`) counts each extra request as a model call here.
   */
  beforeExtraAttempt?: () => void;
}

/** What a model call receives from the tracer: the attempt's abort signal (set when a time limit applies). */
export interface TracedCallOptions {
  signal?: AbortSignal;
}

/** Minimum gap between two `llm_thinking` events of one call. */
export const THINKING_THROTTLE_MS = 500;
/** `llm_thinking.text` is cut to this many characters (the latest part). */
export const THINKING_MAX_CHARS = 280;

/** The scope of a time-limit failure outside a research sub-question. */
const RUN_SCOPE = '__run__';

class AttemptTimeout extends Error {
  constructor() {
    super('attempt timed out');
    this.name = 'AttemptTimeout';
  }
}

/** State of one traced call (all attempts). */
interface CallState {
  callIndex: number;
  phase: string;
  startedAt: number;
  lastActivityAt: number;
  firstTokenAt?: number;
  watchdog?: ReturnType<typeof setTimeout>;
  /** Re-arms the current attempt's time limit (a fragment arrived). */
  rearm?: () => void;
  attempts: number;
  /** Reasoning summary text (only with `reasoningSummary` on). */
  reasoning: string;
  thinkingSentAt: number;
  thinkingTimer?: ReturnType<typeof setTimeout>;
  thinkingPending: boolean;
  fieldsSent: Set<string>;
  ended: boolean;
}

export class DataAgentTracer {
  private callCounter = 0;
  private traces: CollectedTrace[] = [];
  private readonly activity: ActivityOptions;
  /** Time-limit failures by scope: a sub-question id, or the run. */
  private readonly timeouts = new Map<string, { phase: string; limitMs: number }>();

  constructor(
    private readonly messageId: string,
    private readonly provider: string,
    private readonly model: string,
    private readonly temperature: number | undefined,
    private readonly emit: EmitFn,
    /** DA2.9: model, effort and temperature each phase's model sends. */
    private readonly phaseInfo?: PhaseModelInfoMap,
    /** DA5.1: activity events, time limit and visible retries. Absent: off, as before. */
    activity?: Partial<ActivityOptions>,
    /** #817: aborts when the owner stops the answer. The call under way ends and no other starts. */
    private readonly stopSignal?: AbortSignal,
  ) {
    this.activity = { ...ACTIVITY_OFF, startedAt: Date.now(), ...(activity ?? {}) };
  }

  /** `dataAgent.activity.enabled` for this run. */
  get activityEnabled(): boolean {
    return this.activity.enabled;
  }

  /**
   * Emits one `activity` event (DA5.1). Does nothing when activity is off.
   * `detail` must hold only names, counts, enum values and timings.
   */
  emitActivity(phase: string, kind: ActivityKind, detail: Record<string, unknown>): void {
    this.activityEmitter(phase, kind, detail);
  }

  private readonly activityEmitter = (phase: string, kind: ActivityKind, detail: Record<string, unknown>) =>
    createActivityEmitter(this.emit, this.activity)(phase, kind, detail);

  /**
   * The time-limit failure of a scope: the run (no argument, or outside a
   * sub-question) or a research sub-question. Null when none timed out.
   */
  timeoutFailure(subQuestionId?: string | null): { phase: string; limitMs: number } | null {
    return this.timeouts.get(subQuestionId ?? RUN_SCOPE) ?? null;
  }

  /** Throws when a call of the current scope already timed out: the run (or sub-question) is ending. */
  assertNotTimedOut(): void {
    const failure = this.timeouts.get(currentSubQuestionId() ?? RUN_SCOPE);
    if (failure) throw new LlmTimeoutError(failure.phase, failure.limitMs, 0);
  }

  /** Model, effort and temperature of the model that makes this call. */
  private callSettings(input: LlmTraceInput): {
    model: string;
    temperature: number | undefined;
    reasoningEffort: string | null;
  } {
    const info = this.phaseInfo?.[phaseForTrace(input)] ?? this.phaseInfo?.default;
    if (!info) {
      return { model: this.model, temperature: this.temperature, reasoningEffort: null };
    }
    return {
      model: info.model || this.model,
      temperature: info.temperature,
      reasoningEffort: info.reasoningEffort,
    };
  }

  // ─── Shared call machinery (DA5.1) ───

  private begin(
    input: LlmTraceInput,
    messages: BaseMessage[],
    streaming: boolean,
  ): { call: CallState; settings: ReturnType<DataAgentTracer['callSettings']>; promptMessages: Array<{ role: string; content: string }> } {
    if (this.stopSignal) throwIfStopped(this.stopSignal);
    this.assertNotTimedOut();
    const callIndex = this.callCounter++;
    const startedAt = Date.now();
    const settings = this.callSettings(input);
    const promptMessages = messages.map((msg) => ({
      role: msg._getType(),
      content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
    }));
    const totalChars = promptMessages.reduce((sum, m) => sum + m.content.length, 0);

    // Emit SSE event: llm_call_start (summary only, not full prompts)
    this.emit({
      type: 'llm_call_start',
      phase: input.phase,
      callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      structuredOutput: input.structuredOutput,
      ...(streaming ? { streaming: true } : {}),
      promptSummary: {
        messageCount: promptMessages.length,
        totalChars,
      },
    });
    this.emitActivity(input.phase, 'llm_sent', {
      callIndex,
      model: settings.model,
      effort: settings.reasoningEffort,
      // An estimate (characters / 4); the provider's count is on llm_call_end
      promptTokens: Math.round(totalChars / 4),
    });

    const call: CallState = {
      callIndex,
      phase: input.phase,
      startedAt,
      lastActivityAt: startedAt,
      attempts: 0,
      reasoning: '',
      thinkingSentAt: 0,
      thinkingPending: false,
      fieldsSent: new Set(),
      ended: false,
    };
    this.startWatchdog(call);
    return { call, settings, promptMessages };
  }

  private end(call: CallState): void {
    call.ended = true;
    if (call.watchdog) clearTimeout(call.watchdog);
    if (call.thinkingTimer) clearTimeout(call.thinkingTimer);
    // The last summary text, unless it would break the 500 ms cadence (the trace row keeps it all)
    if (call.thinkingPending && Date.now() - call.thinkingSentAt >= THINKING_THROTTLE_MS) this.sendThinking(call);
  }

  /** `llm_slow` when nothing arrived for `slowCallMs`, then again every further `slowCallMs`. */
  private startWatchdog(call: CallState): void {
    if (!this.activity.enabled || !(this.activity.slowCallMs > 0)) return;
    const period = this.activity.slowCallMs;
    const check = () => {
      if (call.ended) return;
      const idle = Date.now() - call.lastActivityAt;
      if (idle >= period) {
        this.emitActivity(call.phase, 'llm_slow', { callIndex: call.callIndex, waitedMs: idle });
        call.watchdog = setTimeout(check, period);
      } else {
        call.watchdog = setTimeout(check, period - idle);
      }
    };
    call.watchdog = setTimeout(check, period);
  }

  /** A fragment arrived: the watchdog and the attempt's time limit start again. */
  private touch(call: CallState): void {
    const now = Date.now();
    call.lastActivityAt = now;
    if (call.firstTokenAt === undefined) {
      call.firstTokenAt = now;
      this.emitActivity(call.phase, 'llm_first_token', { callIndex: call.callIndex, waitedMs: now - call.startedAt });
    }
    call.rearm?.();
  }

  private addReasoning(call: CallState, text: string): void {
    if (!this.activity.reasoningSummary || !text) return;
    call.reasoning += text;
    call.thinkingPending = true;
    const since = Date.now() - call.thinkingSentAt;
    if (since >= THINKING_THROTTLE_MS) {
      this.sendThinking(call);
    } else if (!call.thinkingTimer) {
      call.thinkingTimer = setTimeout(() => {
        call.thinkingTimer = undefined;
        if (!call.ended && call.thinkingPending) this.sendThinking(call);
      }, THINKING_THROTTLE_MS - since);
    }
  }

  private sendThinking(call: CallState): void {
    call.thinkingPending = false;
    call.thinkingSentAt = Date.now();
    const text = call.reasoning.trim();
    if (!text) return;
    const cut = text.length > THINKING_MAX_CHARS ? `…${text.slice(text.length - (THINKING_MAX_CHARS - 1))}` : text;
    this.emitActivity(call.phase, 'llm_thinking', { callIndex: call.callIndex, text: cut });
  }

  private sendField(call: CallState, field: string, value: unknown): void {
    if (call.fieldsSent.has(field)) return;
    const summary = summarizeField(field, value);
    if (summary === null || summary === undefined) return;
    call.fieldsSent.add(field);
    this.emitActivity(call.phase, 'llm_field', { callIndex: call.callIndex, field, summary });
  }

  /**
   * One attempt under the time limit: idle time since the last fragment (or the start) may not exceed `callTimeoutMs`.
   * It also ends when the answer is stopped.
   */
  private runAttempt<R>(call: CallState, run: (options: TracedCallOptions) => Promise<R>): Promise<R> {
    const limit = this.activity.callTimeoutMs;
    const stopSignal = this.stopSignal;
    if (!(limit > 0) && !stopSignal) {
      call.rearm = undefined;
      return run({});
    }
    const controller = new AbortController();
    return new Promise<R>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        if (settled || !(limit > 0)) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => abandon(new AttemptTimeout()), limit);
      };
      const stop = () => abandon(new AnswerStoppedError());
      const settle = () => {
        settled = true;
        if (timer) clearTimeout(timer);
        stopSignal?.removeEventListener('abort', stop);
      };
      const abandon = (error: Error) => {
        if (settled) return;
        settle();
        controller.abort();
        reject(error);
      };
      stopSignal?.addEventListener('abort', stop, { once: true });
      if (stopSignal?.aborted) return stop();
      call.rearm = arm;
      arm();
      Promise.resolve()
        .then(() => run({ signal: controller.signal }))
        .then(
          (value) => {
            if (settled) return;
            settle();
            resolve(value);
          },
          (error) => {
            if (settled) return;
            settle();
            reject(error);
          },
        );
    });
  }

  /**
   * Runs a call's attempts: the first, then up to `maxRetries` retries on a
   * timeout or a retryable error, each announced with `llm_retry`. The last
   * timeout emits `llm_timeout`, records the failure for the scope and throws
   * `LlmTimeoutError`.
   */
  private async attempts<R>(
    call: CallState,
    opts: TraceCallOptions | undefined,
    run: (options: TracedCallOptions, attempt: number) => Promise<R>,
    canRetry: () => boolean = () => true,
  ): Promise<R> {
    const maxAttempts = 1 + Math.max(0, this.activity.maxRetries);
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1) opts?.beforeExtraAttempt?.();
      call.attempts = attempt;
      try {
        return await this.runAttempt(call, (o) => run(o, attempt));
      } catch (error) {
        if (error instanceof AnswerStoppedError) throw error;
        if (error instanceof AttemptTimeout) {
          if (attempt < maxAttempts && canRetry()) {
            this.emitActivity(call.phase, 'llm_retry', { callIndex: call.callIndex, attempt: attempt + 1, maxAttempts, reason: 'timeout' });
            await this.backoff(attempt);
            continue;
          }
          const limitMs = this.activity.callTimeoutMs;
          this.emitActivity(call.phase, 'llm_timeout', { callIndex: call.callIndex, limitMs });
          const scope = currentSubQuestionId() ?? RUN_SCOPE;
          if (!this.timeouts.has(scope)) this.timeouts.set(scope, { phase: call.phase, limitMs });
          throw new LlmTimeoutError(call.phase, limitMs, attempt);
        }
        if (attempt < maxAttempts && canRetry() && isRetryableLlmError(error)) {
          this.emitActivity(call.phase, 'llm_retry', { callIndex: call.callIndex, attempt: attempt + 1, maxAttempts, reason: 'error' });
          await this.backoff(attempt);
          continue;
        }
        throw error;
      }
    }
  }

  private backoff(attempt: number): Promise<void> {
    const base = this.activity.retryBackoffMs ?? 1000;
    if (!(base > 0)) return Promise.resolve();
    const ms = Math.min(base * 2 ** (attempt - 1), 30_000);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private record(trace: CollectedTrace): void {
    this.traces.push(trace);
  }

  // ─── trace: one invoke ───

  async trace<T>(
    input: LlmTraceInput,
    messages: BaseMessage[],
    invokeFn: (options?: TracedCallOptions) => Promise<T>,
    extractResponse?: (result: T) => { content: string; toolCalls?: any[]; raw?: any },
    opts?: TraceCallOptions,
  ): Promise<{ response: T; trace: CollectedTrace }> {
    const { call, settings, promptMessages } = this.begin(input, messages, false);
    const base = {
      phase: input.phase,
      callIndex: call.callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      temperature: settings.temperature,
      reasoningEffort: settings.reasoningEffort,
      structuredOutput: input.structuredOutput,
      promptMessages,
    };

    try {
      const response = await this.attempts(call, opts, (o) => invokeFn(o));
      this.end(call);
      const completedAt = Date.now();

      // Extract response details
      const extracted = extractResponse
        ? extractResponse(response)
        : this.defaultExtract(response);

      const tokenUsage = extracted.raw
        ? extractTokenUsage(extracted.raw)
        : extractTokenUsage(response);
      const reasoning = this.activity.reasoningSummary
        ? reasoningFragmentOf((response as any)?.raw ?? response).trim()
        : '';

      const trace: CollectedTrace = {
        ...base,
        responseContent: extracted.content,
        toolCalls: extracted.toolCalls?.map((tc: any) => ({
          name: tc.name,
          args: tc.args,
        })),
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(reasoning ? { reasoningSummary: reasoning } : {}),
      };

      // Emit SSE event: llm_call_end
      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex: call.callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        promptTokens: trace.promptTokens,
        completionTokens: trace.completionTokens,
        totalTokens: trace.totalTokens,
        responsePreview: trace.responseContent.substring(0, 200),
        toolCallCount: trace.toolCalls?.length ?? 0,
      });

      this.record(trace);
      return { response, trace };
    } catch (error) {
      this.end(call);
      throw this.recordFailure(input, call, base, error, '');
    }
  }

  private recordFailure(
    input: LlmTraceInput,
    call: CallState,
    base: Omit<CollectedTrace, 'responseContent' | 'promptTokens' | 'completionTokens' | 'totalTokens' | 'startedAt' | 'completedAt' | 'durationMs'>,
    error: unknown,
    responseContent: string,
    extra: Partial<CollectedTrace> = {},
  ): unknown {
    const completedAt = Date.now();
    const errorMsg = error instanceof Error ? error.message : String(error);
    const trace: CollectedTrace = {
      ...base,
      responseContent,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      startedAt: call.startedAt,
      completedAt,
      durationMs: completedAt - call.startedAt,
      ...(call.firstTokenAt !== undefined ? { timeToFirstTokenMs: call.firstTokenAt - call.startedAt } : {}),
      ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
      ...(call.reasoning.trim() ? { reasoningSummary: call.reasoning.trim() } : {}),
      ...extra,
      error: errorMsg,
    };
    this.emit({
      type: 'llm_call_end',
      phase: input.phase,
      callIndex: call.callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      durationMs: trace.durationMs,
      error: errorMsg,
    });
    this.record(trace);
    return error;
  }

  // ─── traceStream: streamed text ───

  /**
   * Streaming variant of `trace`.
   *
   * Consumes the model's stream, forwards each text delta to `onText` (only
   * text blocks: reasoning and tool-result blocks are dropped), aggregates the
   * chunks into the final message, and records token usage and time to first
   * token. Token usage comes from the aggregated chunks' `usage_metadata`
   * (OpenAI sends it in the stream because `streamUsage` defaults to true in
   * `@langchain/openai`; Anthropic always sends it).
   *
   * DA5.1: `llm_sent`, `llm_first_token`, `llm_slow` and, with reasoning
   * summaries on, `llm_thinking`. A retry happens only before the first text
   * delta (text already sent cannot be taken back).
   *
   * On a stream error the trace is recorded with the error and the error is
   * rethrown, so the caller can fall back to a single `invoke`.
   */
  async traceStream(
    input: LlmTraceInput,
    messages: BaseMessage[],
    streamFn: (options?: TracedCallOptions) => Promise<AsyncIterable<any>>,
    onText: (delta: string) => void,
    opts?: TraceCallOptions,
  ): Promise<{ response: any; text: string; trace: CollectedTrace }> {
    const { call, settings, promptMessages } = this.begin(input, messages, true);
    const base = {
      phase: input.phase,
      callIndex: call.callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      temperature: settings.temperature,
      reasoningEffort: settings.reasoningEffort,
      structuredOutput: input.structuredOutput,
      promptMessages,
    };

    let aggregate: any;
    let text = '';
    let firstTextAt: number | undefined;

    try {
      await this.attempts(
        call,
        opts,
        async (o) => {
          aggregate = undefined;
          const stream = await streamFn(o);
          for await (const chunk of stream) {
            // Leaving the loop closes the stream, also of a caller that passes no signal on
            if (this.stopSignal) throwIfStopped(this.stopSignal);
            this.touch(call);
            aggregate = aggregate === undefined ? chunk : concat(aggregate, chunk);
            this.addReasoning(call, reasoningFragmentOf(chunk));
            const delta = extractTextContent(chunk?.content);
            if (delta) {
              if (firstTextAt === undefined) firstTextAt = Date.now();
              text += delta;
              onText(delta);
            }
          }
        },
        () => text === '',
      );
      this.end(call);
      const completedAt = Date.now();
      const tokenUsage = extractTokenUsage(aggregate);

      const trace: CollectedTrace = {
        ...base,
        responseContent: text,
        toolCalls: aggregate?.tool_calls?.length
          ? aggregate.tool_calls.map((tc: any) => ({ name: tc.name, args: tc.args }))
          : undefined,
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        timeToFirstTokenMs: firstTextAt !== undefined ? firstTextAt - call.startedAt : undefined,
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(call.reasoning.trim() ? { reasoningSummary: call.reasoning.trim() } : {}),
      };

      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex: call.callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        timeToFirstTokenMs: trace.timeToFirstTokenMs,
        promptTokens: trace.promptTokens,
        completionTokens: trace.completionTokens,
        totalTokens: trace.totalTokens,
        responsePreview: trace.responseContent.substring(0, 200),
        toolCallCount: trace.toolCalls?.length ?? 0,
      });

      this.record(trace);
      return { response: aggregate, text, trace };
    } catch (error) {
      this.end(call);
      throw this.recordFailure(input, call, base, error, text, {
        timeToFirstTokenMs: firstTextAt !== undefined ? firstTextAt - call.startedAt : undefined,
      });
    }
  }

  // ─── traceStructuredStream: a structured call, streamed for activity (DA5.1) ───

  /**
   * A `withStructuredOutput(schema, { includeRaw: true })` call, streamed so
   * the run can report its progress. Returns what `invoke` returns
   * (`{ raw, parsed }`) and records the same trace row.
   *
   * The call is the runnable's own `invoke` with a callback that prefers
   * streaming: a model that can stream does so internally and aggregates the
   * chunks into the same final message; each chunk reaches the callback,
   * which emits `llm_first_token`, `llm_thinking` (throttled) and `llm_field`
   * once per top-level field of the reply. The fields are summarized in code
   * (`summarizeField`), never sent as text.
   *
   * Fallback: a model that cannot stream answers through its normal call
   * (`streamFallback: 'not_streamed'`); a stream that fails before its first
   * fragment is replaced by one plain `invoke` (`streamFallback:
   * 'stream_error'`). Either way only `llm_sent` is emitted and the fallback
   * is on the trace row.
   *
   * With `dataAgent.activity.enabled` off this is `trace` with a plain
   * `invoke`: nothing is streamed.
   */
  async traceStructuredStream<T = any>(
    input: LlmTraceInput,
    messages: BaseMessage[],
    runnable: { invoke: (input: BaseMessage[], options?: any) => Promise<T> },
    opts?: TraceCallOptions,
  ): Promise<{ response: T; trace: CollectedTrace }> {
    if (!this.activity.enabled) {
      return this.trace<T>(
        input,
        messages,
        (o) => (o?.signal ? runnable.invoke(messages, { signal: o.signal }) : runnable.invoke(messages)),
        undefined,
        opts,
      );
    }

    const { call, settings, promptMessages } = this.begin(input, messages, true);
    const base = {
      phase: input.phase,
      callIndex: call.callIndex,
      stepId: input.stepId,
      purpose: input.purpose,
      provider: this.provider,
      model: settings.model,
      temperature: settings.temperature,
      reasoningEffort: settings.reasoningEffort,
      structuredOutput: input.structuredOutput,
      promptMessages,
    };

    let streamFallback: CollectedTrace['streamFallback'] | undefined;
    let chunks = 0;
    let fallbackUsed = false;

    const handler = () => {
      const toolReader = new TopLevelFieldReader();
      const textReader = new TopLevelFieldReader();
      const h = BaseCallbackHandler.fromMethods({
        handleLLMNewToken: (_token: string, _idx: unknown, _runId: string, _parent?: string, _tags?: string[], fields?: any) => {
          const message = fields?.chunk?.message;
          if (!message) return;
          chunks += 1;
          this.touch(call);
          this.addReasoning(call, reasoningFragmentOf(message));
          const toolChunks = message.tool_call_chunks;
          const fragment = structuredFragmentOf(message);
          const reader = Array.isArray(toolChunks) && toolChunks.length > 0 ? toolReader : textReader;
          for (const { field, value } of reader.push(fragment)) this.sendField(call, field, value);
        },
      });
      // Ask the chat model to stream inside invoke, and run this callback in order
      Object.assign(h, { lc_prefer_streaming: true, awaitHandlers: true });
      return h;
    };

    try {
      const response = await this.attempts(call, opts, async (o) => {
        if (!fallbackUsed) {
          const before = chunks;
          try {
            const result = await runnable.invoke(messages, { ...(o.signal ? { signal: o.signal } : {}), callbacks: [handler()] });
            if (chunks === before && streamFallback === undefined) streamFallback = 'not_streamed';
            return result;
          } catch (error) {
            // Streaming refused before its first fragment (a client error such as "streaming not supported"):
            // one plain invoke. A server error or an overload is retried as usual; never after a timeout or an abort.
            if (o.signal?.aborted || chunks > before || !isStreamRefusal(error)) throw error;
            fallbackUsed = true;
            streamFallback = 'stream_error';
            opts?.beforeExtraAttempt?.();
          }
        }
        return o.signal ? runnable.invoke(messages, { signal: o.signal }) : runnable.invoke(messages);
      });
      this.end(call);
      const completedAt = Date.now();
      const extracted = this.defaultExtract(response);
      const tokenUsage = extracted.raw ? extractTokenUsage(extracted.raw) : extractTokenUsage(response);
      // A reply that was not streamed may still carry a summary
      const reasoning = call.reasoning.trim() || (this.activity.reasoningSummary ? reasoningFragmentOf((response as any)?.raw).trim() : '');

      const trace: CollectedTrace = {
        ...base,
        responseContent: extracted.content,
        toolCalls: extracted.toolCalls?.map((tc: any) => ({ name: tc.name, args: tc.args })),
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        ...(call.firstTokenAt !== undefined ? { timeToFirstTokenMs: call.firstTokenAt - call.startedAt } : {}),
        streamed: streamFallback === undefined,
        ...(streamFallback ? { streamFallback } : {}),
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(reasoning ? { reasoningSummary: reasoning } : {}),
      };

      this.emit({
        type: 'llm_call_end',
        phase: input.phase,
        callIndex: call.callIndex,
        stepId: input.stepId,
        purpose: input.purpose,
        durationMs: trace.durationMs,
        ...(trace.timeToFirstTokenMs !== undefined ? { timeToFirstTokenMs: trace.timeToFirstTokenMs } : {}),
        promptTokens: trace.promptTokens,
        completionTokens: trace.completionTokens,
        totalTokens: trace.totalTokens,
        responsePreview: trace.responseContent.substring(0, 200),
        toolCallCount: trace.toolCalls?.length ?? 0,
        ...(streamFallback ? { streamFallback } : {}),
      });

      this.record(trace);
      return { response, trace };
    } catch (error) {
      this.end(call);
      throw this.recordFailure(input, call, base, error, '', {
        streamed: streamFallback === undefined && chunks > 0,
        ...(streamFallback ? { streamFallback } : {}),
      });
    }
  }

  getTraces(): CollectedTrace[] {
    return this.traces;
  }

  private defaultExtract(response: any): { content: string; toolCalls?: any[]; raw?: any } {
    // withStructuredOutput response has {parsed, raw}
    if (response?.parsed !== undefined && response?.raw) {
      return {
        content: extractTextContent(response.raw.content) || JSON.stringify(response.parsed),
        toolCalls: response.raw.tool_calls,
        raw: response.raw,
      };
    }
    // Regular AIMessage
    return {
      content: extractTextContent(response?.content),
      toolCalls: response?.tool_calls,
      raw: response,
    };
  }
}

/**
 * A streaming failure a plain `invoke` may get past: a client error (a 4xx
 * the provider client would not retry, e.g. a model that refuses to stream
 * structured output). Not an abort, a timeout, a budget stop, or an error
 * worth a retry (those go through the retry path).
 */
function isStreamRefusal(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  if (!e) return false;
  if (e.name === 'AbortError' || (typeof e.message === 'string' && e.message.startsWith('AbortError'))) return false;
  if (e.name === 'ResearchBudgetStopError' || e.name === 'LlmTimeoutError') return false;
  return !isRetryableLlmError(error);
}

export { isRetryableLlmError };

/**
 * A structured call through the tracer (DA5.1): `traceStructuredStream` when
 * the tracer has it, else `trace` with a plain `invoke` (a stub tracer). With
 * `dataAgent.activity.enabled` off both make the same single `invoke`.
 */
export function traceStructured<T = any>(
  tracer: Pick<DataAgentTracer, 'trace'> & Partial<Pick<DataAgentTracer, 'traceStructuredStream'>>,
  input: LlmTraceInput,
  messages: BaseMessage[],
  runnable: { invoke: (input: BaseMessage[], options?: any) => Promise<T> },
  opts?: TraceCallOptions,
): Promise<{ response: T; trace: CollectedTrace }> {
  if (typeof tracer.traceStructuredStream === 'function') {
    return tracer.traceStructuredStream<T>(input, messages, runnable, opts);
  }
  return tracer.trace<T>(input, messages, () => runnable.invoke(messages), undefined, opts);
}

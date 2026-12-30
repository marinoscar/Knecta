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
  LlmOutputLimitError,
  LlmStopKind,
  LlmTimeoutError,
  LlmTimeoutFailure,
  TopLevelFieldReader,
  endsNodeRetries,
  isRetryableLlmError,
  reasoningFragmentOf,
  structuredFragmentOf,
  summarizeField,
} from './activity';
import { traceErrorText } from '../../../llm/credential-redaction';
import { isOutputLimitError, outputLimitReached } from '../../../llm/output-limit';
import { currentSubQuestionId } from './sub-question-context';

/** Options of one traced call. */
export interface TraceCallOptions {
  /**
   * Called before each extra model request of the call (a retry, or the
   * fallback from streaming to `invoke`). Throwing refuses it: the research
   * budget (`budget.ts`) counts each extra request as a model call here.
   */
  beforeExtraAttempt?: () => void;
  /** Called with the recorded trace of a call that failed (DA6.2, #846): the research budget counts what it spent. */
  onFailure?: (trace: CollectedTrace) => void;
  /**
   * The caller's own end of the call, over all its attempts and the waits
   * between them (DA6.3, #847): the research budget's deadline, the report's
   * limit. When it aborts, the request is aborted and the call throws the
   * signal's reason: no retry, and not a model that timed out (`llm_timeout`).
   */
  signal?: AbortSignal;
}

/** What a model call receives from the tracer: the attempt's abort signal (set when a limit applies). Every call site passes it on. */
export interface TracedCallOptions {
  signal?: AbortSignal;
}

/** Minimum gap between two `llm_thinking` events of one call. */
export const THINKING_THROTTLE_MS = 500;
/** `llm_thinking.text` is cut to this many characters (the latest part). */
export const THINKING_MAX_CHARS = 280;

/** The scope of a time-limit failure outside a research sub-question. */
const RUN_SCOPE = '__run__';

/** The tracer stopped an attempt: a time limit, or a reply of blank text only. */
class AttemptTimeout extends Error {
  constructor(readonly kind: LlmStopKind) {
    super('attempt timed out');
    this.name = 'AttemptTimeout';
  }
}

/** `llm_retry.reason` of a stopped attempt. */
const STOP_REASONS: Record<LlmStopKind, string> = {
  idle: 'timeout',
  total: 'total_timeout',
  degenerate: 'degenerate_output',
};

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
  /** Stops the current attempt: aborts its request and rejects it (set while a limit applies). */
  abort?: (kind: LlmStopKind) => void;
  /** Consecutive blank characters at the end of the current attempt's streamed reply. */
  blankRun: number;
  /** Characters of the reply the current attempt streamed so far, and the usage its fragments reported. */
  streamedChars: number;
  streamedUsage: { prompt: number; completion: number };
  /** What the failed attempts of the call spent. */
  spent: { prompt: number; completion: number; estimated: boolean };
  /** Attempts stopped with kind `degenerate`. */
  degenerate: number;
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
  private readonly timeouts = new Map<string, LlmTimeoutFailure>();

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
  timeoutFailure(subQuestionId?: string | null): LlmTimeoutFailure | null {
    return this.timeouts.get(subQuestionId ?? RUN_SCOPE) ?? null;
  }

  /** Throws when a call of the current scope already timed out: the run (or sub-question) is ending. */
  assertNotTimedOut(): void {
    const failure = this.timeouts.get(currentSubQuestionId() ?? RUN_SCOPE);
    if (failure) throw new LlmTimeoutError(failure.phase, failure.limitMs, 0, failure.kind);
  }

  /** Model, effort and temperature of the model that makes this call. */
  private callSettings(input: LlmTraceInput): {
    model: string;
    temperature: number | undefined;
    reasoningEffort: string | null;
  } {
    const info = this.phaseInfo?.[phaseForTrace(input)] ?? this.phaseInfo?.default;
    if (!info) {
      return { model: this.model, temperature: this.temperature, reasoningEffort: input.reasoningEffort ?? null };
    }
    return {
      model: info.model || this.model,
      temperature: info.temperature,
      reasoningEffort: input.reasoningEffort !== undefined ? input.reasoningEffort : info.reasoningEffort,
    };
  }

  // ─── Shared call machinery (DA5.1) ───

  /** What ends a call from outside: the caller's `signal`, the owner's stop (#817), or either. */
  private signalOf(opts: TraceCallOptions | undefined): AbortSignal | undefined {
    if (!this.stopSignal || !opts?.signal) return this.stopSignal ?? opts?.signal;
    return AbortSignal.any([this.stopSignal, opts.signal]);
  }

  /** What a call that `signal` ended throws. The stop of the answer goes first: a caller's signal may follow it. */
  private endReason(signal: AbortSignal): unknown {
    return this.stopSignal?.aborted ? new AnswerStoppedError() : signal.reason;
  }

  private begin(
    input: LlmTraceInput,
    messages: BaseMessage[],
    streaming: boolean,
    signal: AbortSignal | undefined,
  ): { call: CallState; settings: ReturnType<DataAgentTracer['callSettings']>; promptMessages: Array<{ role: string; content: string }> } {
    if (this.stopSignal) throwIfStopped(this.stopSignal);
    this.assertNotTimedOut();
    // Nothing is sent, and no trace is written, for a call whose caller has already ended
    signal?.throwIfAborted();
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
      blankRun: 0,
      streamedChars: 0,
      streamedUsage: { prompt: 0, completion: 0 },
      spent: { prompt: 0, completion: 0, estimated: false },
      degenerate: 0,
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

  /** A fragment arrived: the watchdog and the attempt's idle limit start again (never its total limit). */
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
   * The reply text of a streamed fragment (DA6.2, #846): counted for the usage
   * estimate, and watched for a reply that has stopped making progress. A run
   * of `degenerateOutputChars` blank characters stops the attempt: no valid
   * reply holds one, and a model that repeats line breaks inside a structured
   * reply does so until its output limit. Reasoning text does not count.
   */
  private trackOutput(call: CallState, chunk: any, fragment: string): void {
    const usage = extractTokenUsage(chunk);
    call.streamedUsage.prompt += usage.prompt;
    call.streamedUsage.completion += usage.completion;
    if (!fragment) return;
    call.streamedChars += fragment.length;
    const trailing = fragment.length - fragment.trimEnd().length;
    call.blankRun = trailing === fragment.length ? call.blankRun + trailing : trailing;
    const limit = this.activity.degenerateOutputChars;
    if (limit > 0 && call.blankRun >= limit) call.abort?.('degenerate');
  }

  /**
   * One attempt under its limits: idle time since the last fragment (or the
   * start) up to `callTimeoutMs`, total time up to `callMaxMs` (never started
   * again by a fragment), and `call.abort` for `trackOutput`. A stop aborts the
   * request's signal and rejects at once, whether or not the client reacts.
   * So does `signal`: the caller's own end (DA6.3, #847), or the owner's stop (#817).
   */
  private runAttempt<R>(call: CallState, signal: AbortSignal | undefined, run: (options: TracedCallOptions) => Promise<R>): Promise<R> {
    call.blankRun = 0;
    call.streamedChars = 0;
    call.streamedUsage = { prompt: 0, completion: 0 };
    const { callTimeoutMs, callMaxMs, degenerateOutputChars } = this.activity;
    if (!signal && !(callTimeoutMs > 0 || callMaxMs > 0 || degenerateOutputChars > 0)) {
      call.rearm = undefined;
      call.abort = undefined;
      return run({});
    }
    const controller = new AbortController();
    return new Promise<R>((resolve, reject) => {
      let settled = false;
      let idle: ReturnType<typeof setTimeout> | undefined;
      let total: ReturnType<typeof setTimeout> | undefined;
      const settle = (): boolean => {
        if (settled) return false;
        settled = true;
        clearTimeout(idle);
        clearTimeout(total);
        signal?.removeEventListener('abort', onAbort);
        return true;
      };
      const end = (reason: unknown) => {
        if (!settle()) return;
        controller.abort();
        reject(reason);
      };
      const onAbort = () => end(this.endReason(signal!));
      const stop = (kind: LlmStopKind) => end(new AttemptTimeout(kind));
      const arm = () => {
        if (settled || !(callTimeoutMs > 0)) return;
        clearTimeout(idle);
        idle = setTimeout(() => stop('idle'), callTimeoutMs);
      };
      call.rearm = arm;
      call.abort = stop;
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      arm();
      if (callMaxMs > 0) total = setTimeout(() => stop('total'), callMaxMs);
      Promise.resolve()
        .then(() => run({ signal: controller.signal }))
        .then(
          (value) => {
            if (settle()) resolve(value);
          },
          (error) => {
            if (settle()) reject(error);
          },
        );
    });
  }

  /**
   * Runs a call's attempts: the first, then up to `maxRetries` retries on a
   * stop or a retryable error, each announced with `llm_retry` and its reason.
   * The last stop emits `llm_timeout`, records the failure for the scope and
   * throws `LlmTimeoutError`.
   *
   * A structured reply cut at the output-token limit (`cutReply`, or the
   * OpenAI client's own refusal to parse one) is asked for once more, whatever
   * `maxRetries` says: a partial reply cannot be trusted, and a reply that ran
   * away rarely does so twice (DA6.2, #846). Cut again, it throws
   * `LlmOutputLimitError`.
   *
   * Once the caller's `signal` has aborted, the call ends with its reason,
   * whatever the attempt ended with, a wait between attempts included
   * (DA6.3, #847). The owner's stop ends it the same way, with
   * `AnswerStoppedError` (#817).
   */
  private async attempts<R>(
    call: CallState,
    opts: TraceCallOptions | undefined,
    run: (options: TracedCallOptions, attempt: number) => Promise<R>,
    { canRetry = () => true, cutReply }: { canRetry?: () => boolean; cutReply?: (result: R) => { prompt: number; completion: number } | null } = {},
  ): Promise<R> {
    let maxAttempts = 1 + Math.max(0, this.activity.maxRetries);
    let cutBefore = false;
    const signal = this.signalOf(opts);
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1) opts?.beforeExtraAttempt?.();
      call.attempts = attempt;
      let cut: { prompt: number; completion: number } | null = null;
      let reason: string | null = null;
      let failure: unknown;
      try {
        const result = await this.runAttempt(call, signal, (o) => run(o, attempt));
        cut = cutReply?.(result) ?? null;
        if (!cut) return result;
        failure = new LlmOutputLimitError(call.phase);
      } catch (error) {
        failure = isOutputLimitError(error) ? new LlmOutputLimitError(call.phase) : error;
      }
      this.addSpent(call, cut);
      if (signal?.aborted) throw this.endReason(signal);

      if (failure instanceof LlmOutputLimitError) {
        if (!cutBefore) {
          reason = 'output_limit';
          maxAttempts = Math.max(maxAttempts, attempt + 1);
        }
        cutBefore = true;
      } else if (failure instanceof AttemptTimeout) {
        if (failure.kind === 'degenerate') call.degenerate += 1;
        if (attempt < maxAttempts) reason = STOP_REASONS[failure.kind];
      } else if (attempt < maxAttempts && isRetryableLlmError(failure)) {
        reason = 'error';
      }
      if (reason && canRetry()) {
        this.emitActivity(call.phase, 'llm_retry', { callIndex: call.callIndex, attempt: attempt + 1, maxAttempts, reason });
        if (reason !== 'output_limit') await this.backoff(attempt, signal);
        continue;
      }
      if (!(failure instanceof AttemptTimeout)) throw failure;

      const { kind } = failure;
      const limitMs = kind === 'idle' ? this.activity.callTimeoutMs : kind === 'total' ? this.activity.callMaxMs : 0;
      this.emitActivity(call.phase, 'llm_timeout', { callIndex: call.callIndex, limitMs, kind });
      const scope = currentSubQuestionId() ?? RUN_SCOPE;
      if (!this.timeouts.has(scope)) this.timeouts.set(scope, { phase: call.phase, limitMs, kind });
      throw new LlmTimeoutError(call.phase, limitMs, attempt, kind);
    }
  }

  /**
   * Adds what a failed attempt spent to its call: the usage of the reply when
   * there is one (`reported`), else the usage its fragments reported or, when
   * more was streamed than that, an estimate of one token per 4 characters.
   */
  private addSpent(call: CallState, reported: { prompt: number; completion: number } | null): void {
    const { prompt, completion } = reported ?? call.streamedUsage;
    const estimate = reported ? 0 : Math.ceil(call.streamedChars / 4);
    call.spent.prompt += prompt;
    call.spent.completion += Math.max(completion, estimate);
    if (estimate > completion) call.spent.estimated = true;
  }

  /** The token fields of a trace: every attempt of the call, `last` being the usage of the one that answered. */
  private tokensOf(
    call: CallState,
    last: { prompt: number; completion: number; total: number } = { prompt: 0, completion: 0, total: 0 },
  ): Pick<CollectedTrace, 'promptTokens' | 'completionTokens' | 'totalTokens' | 'tokensEstimated'> {
    const { prompt, completion, estimated } = call.spent;
    return {
      promptTokens: last.prompt + prompt,
      completionTokens: last.completion + completion,
      totalTokens: last.total + prompt + completion,
      ...(estimated ? { tokensEstimated: true as const } : {}),
    };
  }

  /** The usage of a structured call's reply when it was cut at the output limit, else null (`attempts`). */
  private cutReply(input: LlmTraceInput): ((response: any) => { prompt: number; completion: number } | null) | undefined {
    if (!input.structuredOutput) return undefined;
    return (response) => {
      const raw = response?.raw ?? response;
      return outputLimitReached(raw) ? extractTokenUsage(raw) : null;
    };
  }

  /** The wait before a retry; ends with the reason of `signal` when that aborts first. */
  private backoff(attempt: number, signal: AbortSignal | undefined): Promise<void> {
    const base = this.activity.retryBackoffMs ?? 1000;
    if (!(base > 0)) return Promise.resolve();
    const ms = Math.min(base * 2 ** (attempt - 1), 30_000);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(this.endReason(signal!));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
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
    const { call, settings, promptMessages } = this.begin(input, messages, false, opts?.signal);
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
      const response = await this.attempts(call, opts, (o) => invokeFn(o), { cutReply: this.cutReply(input) });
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
        ...this.tokensOf(call, tokenUsage),
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(call.degenerate ? { degenerateOutput: call.degenerate } : {}),
        ...(reasoning ? { reasoningSummary: reasoning } : {}),
        ...(outputLimitReached((response as any)?.raw ?? response) ? { outputLimit: true as const } : {}),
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
      throw this.recordFailure(input, call, base, error, '', opts);
    }
  }

  private recordFailure(
    input: LlmTraceInput,
    call: CallState,
    base: Omit<CollectedTrace, 'responseContent' | 'promptTokens' | 'completionTokens' | 'totalTokens' | 'startedAt' | 'completedAt' | 'durationMs'>,
    error: unknown,
    responseContent: string,
    opts: TraceCallOptions | undefined,
    extra: Partial<CollectedTrace> = {},
  ): unknown {
    const completedAt = Date.now();
    const errorMsg = traceErrorText(error);
    const trace: CollectedTrace = {
      ...base,
      responseContent,
      ...this.tokensOf(call),
      startedAt: call.startedAt,
      completedAt,
      durationMs: completedAt - call.startedAt,
      ...(call.firstTokenAt !== undefined ? { timeToFirstTokenMs: call.firstTokenAt - call.startedAt } : {}),
      ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
      ...(call.degenerate ? { degenerateOutput: call.degenerate } : {}),
      ...(error instanceof LlmTimeoutError ? { timeout: error.kind } : {}),
      ...(call.reasoning.trim() ? { reasoningSummary: call.reasoning.trim() } : {}),
      ...(error instanceof LlmOutputLimitError ? { outputLimit: true as const } : {}),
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
      ...(trace.totalTokens > 0
        ? { promptTokens: trace.promptTokens, completionTokens: trace.completionTokens, totalTokens: trace.totalTokens }
        : {}),
      error: errorMsg,
    });
    this.record(trace);
    opts?.onFailure?.(trace);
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
    const { call, settings, promptMessages } = this.begin(input, messages, true, opts?.signal);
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
            if (o.signal?.aborted) return;
            this.touch(call);
            aggregate = aggregate === undefined ? chunk : concat(aggregate, chunk);
            this.addReasoning(call, reasoningFragmentOf(chunk));
            const delta = extractTextContent(chunk?.content);
            this.trackOutput(call, chunk, delta);
            if (o.signal?.aborted) return;
            if (delta) {
              if (firstTextAt === undefined) firstTextAt = Date.now();
              text += delta;
              onText(delta);
            }
          }
        },
        { canRetry: () => text === '' },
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
        ...this.tokensOf(call, tokenUsage),
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        timeToFirstTokenMs: firstTextAt !== undefined ? firstTextAt - call.startedAt : undefined,
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(call.degenerate ? { degenerateOutput: call.degenerate } : {}),
        ...(call.reasoning.trim() ? { reasoningSummary: call.reasoning.trim() } : {}),
        ...(outputLimitReached(aggregate) ? { outputLimit: true as const } : {}),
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
      throw this.recordFailure(input, call, base, error, text, opts, {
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

    const { call, settings, promptMessages } = this.begin(input, messages, true, opts?.signal);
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

    const handler = (signal?: AbortSignal) => {
      const toolReader = new TopLevelFieldReader();
      const textReader = new TopLevelFieldReader();
      const h = BaseCallbackHandler.fromMethods({
        handleLLMNewToken: (_token: string, _idx: unknown, _runId: string, _parent?: string, _tags?: string[], fields?: any) => {
          const message = fields?.chunk?.message;
          // A fragment that arrives after the attempt was stopped belongs to no attempt
          if (!message || signal?.aborted) return;
          chunks += 1;
          this.touch(call);
          this.addReasoning(call, reasoningFragmentOf(message));
          const toolChunks = message.tool_call_chunks;
          const fragment = structuredFragmentOf(message);
          this.trackOutput(call, message, fragment);
          if (signal?.aborted) return;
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
            const result = await runnable.invoke(messages, { ...(o.signal ? { signal: o.signal } : {}), callbacks: [handler(o.signal)] });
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
      }, { cutReply: this.cutReply(input) });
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
        ...this.tokensOf(call, tokenUsage),
        startedAt: call.startedAt,
        completedAt,
        durationMs: completedAt - call.startedAt,
        ...(call.firstTokenAt !== undefined ? { timeToFirstTokenMs: call.firstTokenAt - call.startedAt } : {}),
        streamed: streamFallback === undefined,
        ...(streamFallback ? { streamFallback } : {}),
        ...(call.attempts > 1 ? { attempts: call.attempts } : {}),
        ...(call.degenerate ? { degenerateOutput: call.degenerate } : {}),
        ...(reasoning ? { reasoningSummary: reasoning } : {}),
        ...(outputLimitReached((response as any)?.raw ?? response) ? { outputLimit: true as const } : {}),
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
      throw this.recordFailure(input, call, base, error, '', opts, {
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
 * structured output). Not an abort, a stop, a budget stop, a cut reply, or an
 * error worth a retry (those go through the retry path).
 */
function isStreamRefusal(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  if (!e) return false;
  if (endsNodeRetries(error) || isOutputLimitError(error)) return false;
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
  return tracer.trace<T>(
    input,
    messages,
    (o) => (o?.signal ? runnable.invoke(messages, { signal: o.signal }) : runnable.invoke(messages)),
    undefined,
    opts,
  );
}

/**
 * Announces a node's own second request after a reply that did not match its
 * schema (DA6.2, #846): the Router, the Planner, the SQL Builder, the research
 * brief and the reflection. Does nothing on a tracer without activity (a stub).
 */
export function emitInvalidOutputRetry(
  tracer: Partial<Pick<DataAgentTracer, 'emitActivity' | 'getTraces'>>,
  phase: string,
  attempt: number,
  maxAttempts: number,
): void {
  if (typeof tracer.emitActivity !== 'function') return;
  // The call that returned the unusable reply is the last trace of its node
  const callIndex = tracer.getTraces?.().filter((t) => t.phase === phase).at(-1)?.callIndex ?? null;
  tracer.emitActivity(phase, 'llm_retry', { callIndex, attempt, maxAttempts, reason: 'invalid_output' });
}

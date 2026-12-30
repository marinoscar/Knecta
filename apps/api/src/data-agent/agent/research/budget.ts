import { currentSubQuestionId, runInSubQuestion, runInSubQuestionSync } from '../utils/sub-question-context';
import { costOfCall, type PriceOverride } from '../../../llm/pricing';
import type { EmitFn } from '../graph';
import type { CollectedTrace } from '../types';
import type { DataAgentTracer, TraceCallOptions } from '../utils/data-agent-tracer';
import { orAborted } from '../../../semantic-models/catalog/catalog-listing';
import type { ResearchBudgetSnapshot, ResearchCap, ResearchLimits, ResearchStop } from './types';

/**
 * The budget of a Deep research run (DA4.11, #344;
 * docs/specs/DATA_AGENT_RESEARCH.md sections 6 and 7). One object tracks
 * sub-questions, warehouse statements (probes, reconcile and corroboration
 * queries included), model calls, spend (`llm/pricing.ts`) and elapsed time
 * against `dataAgent.research.*`, and the run's abort signal ("Answer now").
 *
 * The loop asks it before each sub-run (`check('sub_question')`). The
 * wrappers ask it before each statement (`wrapDiscovery`) and each model call
 * (`wrapTracer`), so a cap reached inside a sub-run refuses the next
 * statement or call: the node that made it fails as on any error and the
 * sub-run ends with what it has.
 *
 * Time and "Answer now" also stop what is in flight (DA6.3, #847):
 * `deadlineSignal()` aborts when the run's signal does or when
 * `maxDurationSeconds` is reached, and both wrappers pass it on. The other
 * caps are counts: they refuse the next statement or call only.
 *
 * The first stop is latched: once a cap is reached (or the signal aborts),
 * every later check returns the same stop and the loop emits
 * `research_stopped` once.
 */

/** Thrown by the wrappers when a cap refuses a statement or a model call. */
export class ResearchBudgetStopError extends Error {
  constructor(readonly stop: ResearchStop) {
    super(`Research budget reached: ${stop.cap}`);
    this.name = 'ResearchBudgetStopError';
  }
}

/** What is about to happen: decides which count caps it. */
export type BudgetCheckKind = 'sub_question' | 'query' | 'llm_call';

/** Per sub-run counts, fed by that sub-run's wrappers. */
export interface BudgetCounter {
  queries: number;
  llmCalls: number;
}

export interface ResearchBudgetOptions {
  /** Start of the run (ms); default now. The scope stage counts against the same wall time. */
  startedAt?: number;
  /** Clock (tests). */
  now?: () => number;
  /** The run's abort signal ("Answer now"). */
  signal?: AbortSignal;
  /** `benchmarks.prices` with the stated prices of the models, when the caller has them. */
  priceOverrides?: readonly PriceOverride[];
}

/** One model call's usage, as a trace records it. */
export interface BudgetCallUsage {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

const CAP_WORDS: Record<Exclude<ResearchCap, 'user'>, string> = {
  maxSubQuestions: 'sub-questions',
  maxQueries: 'queries',
  maxLlmCalls: 'model calls',
  maxDurationSeconds: 'seconds',
  budgetUsd: 'USD of spend',
};

const USER_STOP: ResearchStop = { cap: 'user', limit: null, used: null, message: 'Stopped at your request.' };

export class ResearchBudget {
  subQuestions = 0;
  queries = 0;
  llmCalls = 0;
  /** Spend of the priced calls. */
  costUsd = 0;
  /** False once a call had no price: `costUsd` is then a lower bound and cannot trip `budgetUsd` for that call. */
  costKnown = true;
  private stop: ResearchStop | null = null;
  private readonly deadline = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly startedAt: number;
  private readonly now: () => number;

  constructor(
    readonly limits: ResearchLimits,
    private readonly options: ResearchBudgetOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.startedAt = options.startedAt ?? this.now();
    if (options.signal?.aborted) {
      this.onUserAbort();
      return;
    }
    options.signal?.addEventListener('abort', this.onUserAbort, { once: true });
    this.timer = setTimeout(() => {
      // The timer can fire a millisecond before the clock says so: the time is up either way
      const { maxDurationSeconds } = this.limits;
      this.end(capStop('maxDurationSeconds', maxDurationSeconds, Math.max(maxDurationSeconds, Math.round(this.elapsedSeconds()))));
    }, this.remainingMs());
    this.timer.unref?.();
  }

  /**
   * Aborts when "Answer now" is pressed or `maxDurationSeconds` is reached,
   * whichever comes first (#847). Its reason is a `ResearchBudgetStopError`
   * with the latched stop.
   */
  deadlineSignal(): AbortSignal {
    return this.deadline.signal;
  }

  /** Ends the timer of `maxDurationSeconds` and lets go of the run's signal. Called when the run ends. */
  dispose(): void {
    clearTimeout(this.timer);
    this.options.signal?.removeEventListener('abort', this.onUserAbort);
  }

  private readonly onUserAbort = () => this.end(USER_STOP);

  /** Latches `stop`, unless a cap was reached before, and stops what is in flight. */
  private end(stop: ResearchStop): void {
    this.stop ??= stop;
    this.dispose();
    this.deadline.abort(new ResearchBudgetStopError(this.stop));
  }

  /** The stop reached so far, or null. */
  get stopped(): ResearchStop | null {
    return this.stop;
  }

  elapsedSeconds(): number {
    return Math.max(0, (this.now() - this.startedAt) / 1000);
  }

  /** What is left of `maxDurationSeconds`; 0 when the time is up. */
  remainingMs(): number {
    return Math.max(0, (this.limits.maxDurationSeconds - this.elapsedSeconds()) * 1000);
  }

  /**
   * Whether `kind` may happen now. Returns the stop (and latches it) when a
   * cap is reached or the signal aborted; null when it may go ahead.
   */
  check(kind: BudgetCheckKind): ResearchStop | null {
    if (this.stop) return this.stop;
    const l = this.limits;
    let stop: ResearchStop | null = null;
    if (this.options.signal?.aborted) {
      stop = USER_STOP;
    } else if (this.elapsedSeconds() >= l.maxDurationSeconds) {
      stop = capStop('maxDurationSeconds', l.maxDurationSeconds, Math.round(this.elapsedSeconds()));
    } else if (this.costUsd >= l.budgetUsd) {
      stop = capStop('budgetUsd', l.budgetUsd, round4(this.costUsd));
    } else if (kind === 'sub_question' && this.subQuestions >= l.maxSubQuestions) {
      stop = capStop('maxSubQuestions', l.maxSubQuestions, this.subQuestions);
    } else if ((kind === 'sub_question' || kind === 'query') && this.queries >= l.maxQueries) {
      // A sub-run needs at least one statement: none left stops before it starts
      stop = capStop('maxQueries', l.maxQueries, this.queries);
    } else if ((kind === 'sub_question' || kind === 'llm_call') && this.llmCalls >= l.maxLlmCalls) {
      stop = capStop('maxLlmCalls', l.maxLlmCalls, this.llmCalls);
    }
    if (stop) this.stop = stop;
    return stop;
  }

  /** Throws `ResearchBudgetStopError` when `kind` may not happen. */
  require(kind: BudgetCheckKind): void {
    const stop = this.check(kind);
    if (stop) throw new ResearchBudgetStopError(stop);
  }

  recordSubQuestion(): void {
    this.subQuestions += 1;
  }

  recordQuery(counter?: BudgetCounter): void {
    this.queries += 1;
    if (counter) counter.queries += 1;
  }

  /**
   * One model call. `usage` null (a failed call) counts the call with no
   * spend. A model with no price makes `costKnown` false.
   */
  recordLlmCall(usage: BudgetCallUsage | null, counter?: BudgetCounter): void {
    this.llmCalls += 1;
    if (counter) counter.llmCalls += 1;
    if (usage) this.recordSpend(usage);
  }

  private recordSpend(usage: BudgetCallUsage): void {
    const cost = costOfCall(
      { provider: usage.provider, model: usage.model, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens },
      this.options.priceOverrides ?? [],
    );
    if (cost.known) this.costUsd += cost.usd;
    else this.costKnown = false;
  }

  /**
   * Calls made outside the wrappers (for example a scope stage run with the
   * plain tracer): counted from their traces. A failed call counts what it
   * spent before it ended (DA6.2, #846).
   */
  recordTraces(traces: ReadonlyArray<Pick<CollectedTrace, 'provider' | 'model' | 'promptTokens' | 'completionTokens' | 'error'>>): void {
    for (const t of traces) this.recordLlmCall(spendOf(t));
  }

  snapshot(): ResearchBudgetSnapshot {
    return {
      subQuestions: this.subQuestions,
      maxSubQuestions: this.limits.maxSubQuestions,
      queries: this.queries,
      maxQueries: this.limits.maxQueries,
      llmCalls: this.llmCalls,
      maxLlmCalls: this.limits.maxLlmCalls,
      elapsedSeconds: Math.round(this.elapsedSeconds()),
      costUsd: this.costKnown || this.costUsd > 0 ? round4(this.costUsd) : null,
      costKnown: this.costKnown,
      budgetUsd: this.limits.budgetUsd,
    };
  }

  /**
   * The discovery service of a sub-run (or of corroboration): every
   * `executeQuery` (a statement: the full query, an empty-result probe, a
   * reconcile query) asks the budget first and is counted. Dry runs
   * (`validateQuery`) are part of their statement and are not counted.
   *
   * #847: a statement gets no more time than the run has left, and the run
   * does not wait for one in flight once the deadline signal aborts (no
   * driver takes a signal: the statement ends on its own limit).
   */
  wrapDiscovery<T extends { executeQuery: (...args: any[]) => Promise<any>; validateQuery: (...args: any[]) => Promise<any> }>(
    discovery: T,
    counter?: BudgetCounter,
  ): T {
    const budget = this;
    const signal = this.deadline.signal;
    // A little past the end of the run, so that its time is up when the limit of the statement fires
    const limits = () => ({ timeoutMs: Math.ceil(budget.remainingMs()) + 5, signal });
    return new Proxy(discovery, {
      get(target, prop, receiver) {
        if (prop === 'executeQuery') {
          return async (connectionId: string, sql: string, maxRows?: number, databaseName?: string) => {
            budget.require('query');
            budget.recordQuery(counter);
            return orAborted(target.executeQuery(connectionId, sql, maxRows, databaseName, limits()), signal);
          };
        }
        if (prop === 'validateQuery') {
          return async (connectionId: string, sql: string, databaseName?: string) => {
            // A dry run after a stop would only lead to a statement the budget refuses
            budget.require('query');
            return orAborted(target.validateQuery(connectionId, sql, databaseName, limits()), signal);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  /**
   * The tracer of a sub-run or a research stage: each model call asks the
   * budget first and is counted with its spend. Traces still go to the run's
   * tracer (one trace list per message). The deadline signal ends a call in
   * flight, its retries included, with the latched stop (#847).
   */
  wrapTracer(tracer: DataAgentTracer, counter?: BudgetCounter): DataAgentTracer {
    const budget = this;
    const count = (trace: CollectedTrace | undefined) => budget.recordLlmCall(trace ? spendOf(trace) : null, counter);
    // DA5.1: a retry (or the streaming fallback) is one more model request. The attempt that
    // came before it is counted then, and the new one must pass the caps; the last attempt is
    // counted with the call's spend (all attempts, DA6.2) when it ends. A request the caps refuse
    // is never counted, but what the attempts before it spent is.
    const run = async <R extends { trace?: CollectedTrace }>(
      call: (opts: (o?: TraceCallOptions) => TraceCallOptions) => Promise<R>,
    ): Promise<R> => {
      budget.require('llm_call');
      let refused = false;
      let failed: CollectedTrace | undefined;
      const extraAttempt = (opts?: TraceCallOptions): TraceCallOptions => ({
        ...(opts ?? {}),
        signal: opts?.signal ? AbortSignal.any([opts.signal, budget.deadline.signal]) : budget.deadline.signal,
        beforeExtraAttempt: () => {
          opts?.beforeExtraAttempt?.();
          budget.recordLlmCall(null, counter);
          try {
            budget.require('llm_call');
          } catch (err) {
            refused = true;
            throw err;
          }
        },
        onFailure: (trace) => {
          opts?.onFailure?.(trace);
          failed = trace;
        },
      });
      try {
        const result = await call(extraAttempt);
        count(result.trace);
        return result;
      } catch (err) {
        if (!refused) count(failed);
        else if (failed && spendOf(failed)) budget.recordSpend(failed);
        throw err;
      }
    };
    const wrapped = {
      trace: <T>(...args: Parameters<DataAgentTracer['trace']>) => {
        const [input, messages, invokeFn, extract, opts] = args;
        return run((extra) => tracer.trace<T>(input, messages, invokeFn as any, extract as any, extra(opts)));
      },
      traceStream: (...args: Parameters<DataAgentTracer['traceStream']>) => {
        const [input, messages, streamFn, onText, opts] = args;
        return run((extra) => tracer.traceStream(input, messages, streamFn, onText, extra(opts)));
      },
      traceStructuredStream: <T>(...args: Parameters<DataAgentTracer['traceStructuredStream']>) => {
        const [input, messages, runnable, opts] = args;
        return run((extra) => tracer.traceStructuredStream<T>(input, messages, runnable as any, extra(opts)));
      },
      emitActivity: (...args: Parameters<DataAgentTracer['emitActivity']>) => tracer.emitActivity(...args),
      timeoutFailure: (...args: Parameters<DataAgentTracer['timeoutFailure']>) => tracer.timeoutFailure(...args),
      assertNotTimedOut: () => tracer.assertNotTimedOut(),
      get activityEnabled() {
        return tracer.activityEnabled;
      },
      getTraces: () => tracer.getTraces(),
    };
    return wrapped as unknown as DataAgentTracer;
  }
}

/** What a trace spent; null for a failed call that spent nothing (or is not known to have). */
function spendOf<T extends Pick<CollectedTrace, 'promptTokens' | 'completionTokens' | 'error'>>(trace: T): T | null {
  return trace.error && !(trace.promptTokens + trace.completionTokens > 0) ? null : trace;
}

function capStop(cap: Exclude<ResearchCap, 'user'>, limit: number, used: number): ResearchStop {
  return {
    cap,
    limit,
    used,
    message: `Stopped at the ${cap} cap: ${used} of ${limit} ${CAP_WORDS[cap]} used.`,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

// ─── subQuestionId on events ───

export { runInSubQuestion, currentSubQuestionId };

/**
 * An emit function that adds `subQuestionId` to every event sent while a
 * sub-run is in progress (section 5, "Reused events carry subQuestionId").
 * The research graph (#348) builds the run's `DataAgentTracer` with it, so
 * `llm_call_start` and `llm_call_end` of a sub-run are tagged too; events
 * outside a sub-run are sent unchanged.
 */
export function tagSubQuestionEvents(emit: EmitFn): EmitFn {
  return (event) => {
    const id = currentSubQuestionId();
    emit(id && event.subQuestionId === undefined ? { ...event, subQuestionId: id } : event);
  };
}

/**
 * Emits one `activity` event (DA5.1) through the run's tracer, tagged with a
 * sub-question when one is given. Does nothing when activity is off or the
 * tracer has no activity (a test stub).
 */
export function emitResearchActivity(
  tracer: Pick<DataAgentTracer, 'emitActivity'> | undefined,
  subQuestionId: string | null,
  phase: string,
  kind: Parameters<DataAgentTracer['emitActivity']>[1],
  detail: Record<string, unknown>,
): void {
  if (typeof tracer?.emitActivity !== 'function') return;
  if (subQuestionId) runInSubQuestionSync(subQuestionId, () => tracer.emitActivity(phase, kind, detail));
  else tracer.emitActivity(phase, kind, detail);
}

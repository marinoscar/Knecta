/**
 * DA6.3 (#847): the deadline signal of the research budget, with a fake
 * clock: it aborts at `maxDurationSeconds` or on "Answer now", the first stop
 * stays, `dispose()` ends the timer, and the two wrappers pass it on.
 */
import { HumanMessage } from '@langchain/core/messages';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { StubChatModel } from '../utils/__tests__/stub-chat-model';
import { ResearchBudget, ResearchBudgetStopError } from './budget';
import type { ResearchLimits } from './types';

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

/** The outcome of a promise and the time it took on the fake clock. */
function timed<T>(promise: Promise<T>) {
  const started = Date.now();
  const out: { error?: unknown; value?: T; ms?: number } = {};
  promise.then(
    (value) => Object.assign(out, { value, ms: Date.now() - started }),
    (error) => Object.assign(out, { error, ms: Date.now() - started }),
  );
  return out;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('ResearchBudget.deadlineSignal (#847)', () => {
  it('aborts at maxDurationSeconds, and latches that cap', () => {
    const budget = new ResearchBudget(LIMITS);
    const signal = budget.deadlineSignal();
    jest.advanceTimersByTime(299_999);
    expect(signal.aborted).toBe(false);
    expect(budget.stopped).toBeNull();
    jest.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(ResearchBudgetStopError);
    expect(budget.stopped).toMatchObject({ cap: 'maxDurationSeconds', limit: 300, used: 300 });
    expect(signal.reason.stop).toBe(budget.stopped);
  });

  it('counts from the start of the run, not from its own creation', () => {
    const budget = new ResearchBudget(LIMITS, { startedAt: Date.now() - 200_000 });
    jest.advanceTimersByTime(100_000);
    expect(budget.deadlineSignal().aborted).toBe(true);
  });

  it('"Answer now" aborts it at once and latches user, also when the time is up later', () => {
    const run = new AbortController();
    const budget = new ResearchBudget(LIMITS, { signal: run.signal });
    run.abort();
    expect(budget.deadlineSignal().aborted).toBe(true);
    expect(budget.stopped?.cap).toBe('user');
    jest.advanceTimersByTime(400_000);
    expect(budget.stopped?.cap).toBe('user');
    expect(budget.check('query')?.cap).toBe('user');
  });

  it('the time that came first stays when "Answer now" follows', () => {
    const run = new AbortController();
    const budget = new ResearchBudget(LIMITS, { signal: run.signal });
    jest.advanceTimersByTime(300_000);
    run.abort();
    expect(budget.stopped?.cap).toBe('maxDurationSeconds');
  });

  it('is aborted from the start when the run was stopped before', () => {
    const budget = new ResearchBudget(LIMITS, { signal: AbortSignal.abort() });
    expect(budget.deadlineSignal().aborted).toBe(true);
    expect(budget.stopped?.cap).toBe('user');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a cap that is a count does not abort it, and stays the stop when the time is up', () => {
    const budget = new ResearchBudget(LIMITS);
    budget.queries = LIMITS.maxQueries;
    expect(budget.check('query')?.cap).toBe('maxQueries');
    expect(budget.deadlineSignal().aborted).toBe(false);
    jest.advanceTimersByTime(300_000);
    expect(budget.deadlineSignal().reason.stop.cap).toBe('maxQueries');
  });

  it('dispose() clears the timer and lets go of the run signal', () => {
    const run = new AbortController();
    const budget = new ResearchBudget(LIMITS, { signal: run.signal });
    expect(jest.getTimerCount()).toBe(1);
    budget.dispose();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(400_000);
    run.abort();
    expect(budget.deadlineSignal().aborted).toBe(false);
  });
});

describe('ResearchBudget.wrapTracer: a model call in flight (#847)', () => {
  const INPUT = { phase: 'research_scope', purpose: 'brief', structuredOutput: false } as const;
  const MESSAGES = [new HumanMessage('q')];

  function setup(model: StubChatModel, options: Record<string, number> = {}) {
    const events: any[] = [];
    const inner = new DataAgentTracer('m-1', 'openai', 'stub', undefined, (e) => events.push(e), undefined, {
      enabled: true, startedAt: Date.now(), slowCallMs: 0, callTimeoutMs: 0, maxRetries: 0, reasoningSummary: false, retryBackoffMs: 0, ...options,
    });
    const budget = new ResearchBudget(LIMITS);
    return { events, inner, budget, tracer: budget.wrapTracer(inner), model };
  }
  const call = (s: ReturnType<typeof setup>) => s.tracer.trace(INPUT as any, MESSAGES, (o: any) => s.model.invoke(MESSAGES, o));

  it('field case: with a 300 s cap, a call that would run 900 s ends at the cap', async () => {
    const s = setup(new StubChatModel({ replies: {}, text: 'late', firstDelayMs: 900_000 }));
    const out = timed(call(s));
    await jest.advanceTimersByTimeAsync(900_000);
    expect(out.ms).toBe(300_000);
    expect(out.error).toBeInstanceOf(ResearchBudgetStopError);
    expect((out.error as ResearchBudgetStopError).stop.cap).toBe('maxDurationSeconds');
    expect(s.model.aborted).toBe(1);
    // One attempt, not a model that timed out
    expect(s.model.requests.generate).toBe(1);
    expect(s.inner.timeoutFailure()).toBeNull();
    expect(JSON.stringify(s.events)).not.toContain('llm_timeout');
  });

  it('the same for streamed and structured streamed calls', async () => {
    for (const method of ['traceStream', 'traceStructuredStream'] as const) {
      const s = setup(new StubChatModel({ replies: {}, hang: true }));
      const out = timed(
        method === 'traceStream'
          ? s.tracer.traceStream(INPUT as any, MESSAGES, (o: any) => s.model.stream(MESSAGES, o), jest.fn())
          : s.tracer.traceStructuredStream(INPUT as any, MESSAGES, s.model as any),
      );
      await jest.advanceTimersByTimeAsync(300_000);
      expect(out.error).toBeInstanceOf(ResearchBudgetStopError);
      expect(out.ms).toBe(300_000);
      expect(s.model.aborted).toBe(1);
      expect(s.inner.timeoutFailure()).toBeNull();
    }
  });

  it('bounds the whole call: its attempts together end at the cap, and so does a wait between two', async () => {
    const attempts = setup(new StubChatModel({ replies: {}, hang: true }), { callMaxMs: 120_000, maxRetries: 3 });
    const a = timed(call(attempts));
    await jest.advanceTimersByTimeAsync(600_000);
    expect(a.ms).toBe(300_000);
    expect(a.error).toBeInstanceOf(ResearchBudgetStopError);
    expect(attempts.model.requests.generate).toBe(3);
    expect(attempts.inner.timeoutFailure()).toBeNull();

    const waiting = setup(new StubChatModel({ replies: {}, hang: true }), { callMaxMs: 280_000, maxRetries: 3, retryBackoffMs: 30_000 });
    const b = timed(call(waiting));
    await jest.advanceTimersByTimeAsync(600_000);
    expect(b.ms).toBe(300_000);
    expect(b.error).toBeInstanceOf(ResearchBudgetStopError);
    expect(waiting.model.requests.generate).toBe(1);
  });

  it('a call after the end is refused without a request', async () => {
    const s = setup(new StubChatModel({ replies: {} }));
    jest.advanceTimersByTime(300_000);
    await expect(call(s)).rejects.toBeInstanceOf(ResearchBudgetStopError);
    expect(s.model.requests.generate).toBe(0);
  });
});

describe('ResearchBudget.wrapDiscovery: a statement in flight (#847)', () => {
  it('gives a statement no more time than the run has left, and stops waiting for it at the end', async () => {
    const budget = new ResearchBudget(LIMITS);
    const never = (..._args: unknown[]) => new Promise(() => undefined);
    const discovery = { executeQuery: jest.fn(never), validateQuery: jest.fn(never), other: () => 'kept' };
    const wrapped = budget.wrapDiscovery(discovery);
    jest.advanceTimersByTime(290_000);
    const run = timed(wrapped.executeQuery('c1', 'SELECT 1', 10, 'shop') as Promise<unknown>);
    const dry = timed(wrapped.validateQuery('c1', 'SELECT 1', 'shop') as Promise<unknown>);
    const limits = { timeoutMs: 10_005, signal: budget.deadlineSignal() };
    expect(discovery.executeQuery).toHaveBeenCalledWith('c1', 'SELECT 1', 10, 'shop', limits);
    expect(discovery.validateQuery).toHaveBeenCalledWith('c1', 'SELECT 1', 'shop', limits);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(run.error).toBeInstanceOf(ResearchBudgetStopError);
    expect(dry.error).toBeInstanceOf(ResearchBudgetStopError);
    expect(wrapped.other()).toBe('kept');
  });
});

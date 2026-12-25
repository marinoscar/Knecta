/**
 * DA5.1 (#471): streamed structured calls, activity events, the model call
 * time limit and visible retries, at the tracer.
 */
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { DataAgentTracer, THINKING_MAX_CHARS, emitInvalidOutputRetry } from '../data-agent-tracer';
import { ActivityOptions, ActivityRecorder, LlmOutputLimitError, LlmTimeoutError, TopLevelFieldReader, llmTimeoutMessage, summarizeField } from '../activity';
import { ResearchBudget } from '../../research/budget';
import { OUTPUT_MAX_CHARS, StubChatModel } from './stub-chat-model';
import type { LlmTraceInput } from '../../types';

const SQL = 'SELECT c."state", SUM(o."amount") AS "revenue"\nFROM shop.orders o\nJOIN shop.customers c ON o."customer_id" = c."customer_id"\nGROUP BY c."state"';

const ROUTE_REPLY = {
  route: 'simple',
  intent: 'Revenue by state',
  confidenceLevel: 'high',
  followUpOf: null,
  query: { sql: SQL, datasetsUsed: ['orders', 'customers'], description: 'Revenue by customer state' },
  ambiguities: [],
};

const RouteSchema = z.object({
  route: z.enum(['conversational', 'clarify', 'simple', 'analytical']),
  intent: z.string(),
  confidenceLevel: z.enum(['high', 'medium', 'low']),
  followUpOf: z.enum(['previous']).nullable(),
  query: z.object({ sql: z.string(), datasetsUsed: z.array(z.string()), description: z.string() }).nullable(),
  ambiguities: z.array(z.string()),
});

const MESSAGES = [new SystemMessage('Route the question.'), new HumanMessage('Revenue by customer state')];
const INPUT: LlmTraceInput = { phase: 'router', purpose: 'route', structuredOutput: true };

function activityOptions(overrides: Partial<ActivityOptions> = {}): Partial<ActivityOptions> {
  return {
    enabled: true,
    startedAt: Date.now(),
    slowCallMs: 30_000,
    callTimeoutMs: 0,
    maxRetries: 0,
    reasoningSummary: false,
    retryBackoffMs: 0,
    ...overrides,
  };
}

function setup(model: StubChatModel, options: Partial<ActivityOptions> | undefined = activityOptions()) {
  const events: any[] = [];
  const tracer = new DataAgentTracer('msg-1', 'openai', 'stub-model', undefined, (e) => events.push(e), undefined, options);
  const runnable = model.withStructuredOutput(RouteSchema, { name: 'route_question', includeRaw: true });
  const activity = () => events.filter((e) => e.type === 'activity');
  return { tracer, events, runnable, activity };
}

describe('traceStructuredStream (DA5.1)', () => {
  it('streams a structured call: llm_sent, llm_first_token, one llm_field per field, in order; output equals invoke', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY } });
    const { tracer, runnable, activity, events } = setup(model);

    const { response, trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);

    expect(model.requests).toEqual({ generate: 0, stream: 1 });
    const kinds = activity().map((e) => e.kind);
    expect(kinds[0]).toBe('llm_sent');
    expect(kinds[1]).toBe('llm_first_token');
    const fields = activity().filter((e) => e.kind === 'llm_field').map((e) => e.detail.field);
    // Free text (intent) is never reported; each other field exactly once
    expect(fields).toEqual(['route', 'confidenceLevel', 'query', 'ambiguities']);
    expect(activity().find((e) => e.detail.field === 'route').detail.summary).toBe('simple');
    expect(activity().find((e) => e.detail.field === 'query').detail.summary).toEqual({
      lines: 4,
      datasets: { count: 2, names: ['orders', 'customers'], more: 0 },
    });
    expect(activity()[0]).toMatchObject({ phase: 'router', detail: { callIndex: 0, model: 'stub-model' } });
    for (const e of activity()) expect(typeof e.atMs).toBe('number');
    // The llm_call_start / llm_call_end pair is unchanged around them
    expect(events[0].type).toBe('llm_call_start');
    expect(events.at(-1).type).toBe('llm_call_end');
    expect(trace).toMatchObject({ streamed: true, phase: 'router', purpose: 'route', promptTokens: 10, completionTokens: 5 });
    expect(trace.streamFallback).toBeUndefined();

    // The final output is the same as a plain invoke's
    const plain = await new StubChatModel({ replies: { route_question: ROUTE_REPLY } })
      .withStructuredOutput(RouteSchema, { name: 'route_question', includeRaw: true })
      .invoke(MESSAGES);
    expect(response.parsed).toEqual(plain.parsed);
    expect(response.raw.tool_calls.map((t: any) => ({ name: t.name, args: t.args }))).toEqual(
      (plain.raw as any).tool_calls.map((t: any) => ({ name: t.name, args: t.args })),
    );
  });

  it('llm_field never carries SQL text, a field value or a fragment', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, pieceSize: 3 });
    const { tracer, runnable, activity } = setup(model);
    await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    const serialized = JSON.stringify(activity());
    expect(serialized).not.toContain('SELECT');
    expect(serialized).not.toContain('GROUP BY');
    expect(serialized).not.toContain('Revenue by state');
    expect(serialized).not.toContain('Revenue by customer state');
  });

  it('a model that cannot stream answers through its normal call: same output, recorded as not_streamed, only llm_sent', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, streaming: false });
    const { tracer, runnable, activity, events } = setup(model);
    const { response, trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);

    expect(model.requests).toEqual({ generate: 1, stream: 0 });
    expect(response.parsed).toEqual(ROUTE_REPLY);
    expect(trace).toMatchObject({ streamed: false, streamFallback: 'not_streamed' });
    expect(activity().map((e) => e.kind)).toEqual(['llm_sent']);
    expect(events.at(-1)).toMatchObject({ type: 'llm_call_end', streamFallback: 'not_streamed' });
  });

  it('a stream that fails before its first fragment falls back to one plain invoke (stream_error)', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, streamError: Object.assign(new Error('streaming not supported'), { status: 400 }) });
    const { tracer, runnable } = setup(model);
    const { response, trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(response.parsed).toEqual(ROUTE_REPLY);
    expect(trace).toMatchObject({ streamed: false, streamFallback: 'stream_error' });
    expect(model.requests).toEqual({ generate: 1, stream: 1 });
  });

  it('streaming on and off give deep-equal parsed output', async () => {
    const on = setup(new StubChatModel({ replies: { route_question: ROUTE_REPLY } }));
    const off = setup(new StubChatModel({ replies: { route_question: ROUTE_REPLY } }), undefined);
    const a = await on.tracer.traceStructuredStream<any>(INPUT, MESSAGES, on.runnable);
    const b = await off.tracer.traceStructuredStream<any>(INPUT, MESSAGES, off.runnable);
    expect(a.response.parsed).toEqual(b.response.parsed);
    expect(a.trace.toolCalls).toEqual(b.trace.toolCalls);
  });

  it('with activity off nothing is streamed and no activity event is emitted (as before)', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY } });
    const { tracer, runnable, events } = setup(model, activityOptions({ enabled: false }));
    await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(model.requests).toEqual({ generate: 1, stream: 0 });
    expect(events.map((e) => e.type)).toEqual(['llm_call_start', 'llm_call_end']);
    expect(events[0].streaming).toBeUndefined();
  });

  it('a slow model gets llm_slow after slowCallSeconds without a fragment', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, firstDelayMs: 120 });
    const { tracer, runnable, activity } = setup(model, activityOptions({ slowCallMs: 40 }));
    await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    const kinds = activity().map((e) => e.kind);
    expect(kinds).toContain('llm_slow');
    expect(kinds.indexOf('llm_slow')).toBeLessThan(kinds.indexOf('llm_first_token'));
    const slow = activity().find((e) => e.kind === 'llm_slow');
    expect(slow.detail).toMatchObject({ callIndex: 0 });
    expect(slow.detail.waitedMs).toBeGreaterThanOrEqual(40);
  });

  it('a model that never replies: llm_retry (timeout), then llm_timeout and LlmTimeoutError; later calls fail fast', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, hang: true });
    const { tracer, runnable, activity, events } = setup(model, activityOptions({ callTimeoutMs: 60, maxRetries: 1 }));

    await expect(tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toBeInstanceOf(LlmTimeoutError);

    expect(activity().map((e) => ({ kind: e.kind, detail: e.detail }))).toEqual([
      { kind: 'llm_sent', detail: expect.objectContaining({ callIndex: 0 }) },
      { kind: 'llm_retry', detail: { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'timeout' } },
      { kind: 'llm_timeout', detail: { callIndex: 0, limitMs: 60, kind: 'idle' } },
    ]);
    expect(model.requests.stream).toBe(2);
    expect(tracer.timeoutFailure()).toEqual({ phase: 'router', limitMs: 60, kind: 'idle' });
    expect(tracer.getTraces()[0]).toMatchObject({ attempts: 2, error: expect.stringContaining('did not reply within') });
    expect(events.at(-1)).toMatchObject({ type: 'llm_call_end', error: expect.any(String) });

    // The run is ending: the next call does not reach the model
    await expect(tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toBeInstanceOf(LlmTimeoutError);
    expect(model.requests.stream).toBe(2);
  });

  it('a timed-out first attempt is retried and the retry answers', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, hang: true, hangCalls: 1 });
    const { tracer, runnable, activity } = setup(model, activityOptions({ callTimeoutMs: 60, maxRetries: 2 }));
    const { response, trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(response.parsed).toEqual(ROUTE_REPLY);
    expect(trace.attempts).toBe(2);
    expect(activity().filter((e) => e.kind === 'llm_retry')).toEqual([
      expect.objectContaining({ detail: { callIndex: 0, attempt: 2, maxAttempts: 3, reason: 'timeout' } }),
    ]);
    expect(tracer.timeoutFailure()).toBeNull();
  });

  it('a retryable error is retried visibly (reason error); a 400 is not retried', async () => {
    const { tracer, activity } = setup(new StubChatModel({ replies: {} }), activityOptions({ maxRetries: 1 }));
    let calls = 0;
    const flaky = { invoke: async () => { calls += 1; if (calls === 1) throw Object.assign(new Error('overloaded'), { status: 529 }); return { parsed: { route: 'simple' }, raw: { content: '' } }; } };
    // An overload is retried, not taken for a model that cannot stream
    await tracer.traceStructuredStream<any>(INPUT, MESSAGES, flaky);
    expect(calls).toBe(2);
    expect(activity().filter((e) => e.kind === 'llm_retry')[0].detail).toEqual({ callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'error' });

    const bad = { invoke: jest.fn(async () => { throw Object.assign(new Error('bad request'), { status: 400 }); }) };
    await expect(tracer.trace(INPUT, MESSAGES, () => bad.invoke())).rejects.toThrow('bad request');
    expect(bad.invoke).toHaveBeenCalledTimes(1);
  });

  it('reasoning summaries (switch on): llm_thinking at most once per 500 ms, at most 280 characters, stored on the trace', async () => {
    const parts = Array.from({ length: 12 }, (_, i) => `Thinking step ${i} about which tables hold revenue and state. `);
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, reasoning: parts });
    const { tracer, runnable, activity } = setup(model, activityOptions({ reasoningSummary: true }));
    const { trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    const thinking = activity().filter((e) => e.kind === 'llm_thinking');
    expect(thinking.length).toBe(1); // all fragments arrived within 500 ms
    for (const t of thinking) expect(t.detail.text.length).toBeLessThanOrEqual(THINKING_MAX_CHARS);
    expect(trace.reasoningSummary).toBe(parts.join('').trim());
  });

  it('reasoning summaries (switch off): no llm_thinking and nothing stored', async () => {
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, reasoning: ['secret reasoning'] });
    const { tracer, runnable, activity } = setup(model);
    const { trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(activity().some((e) => e.kind === 'llm_thinking')).toBe(false);
    expect(trace.reasoningSummary).toBeUndefined();
  });

  it('logs never hold thinking text, a summary, a prompt or SQL', async () => {
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      }),
    );
    const staticSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      }),
    );
    try {
      const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, reasoning: ['SECRET_THINKING_TEXT'] });
      const { tracer, runnable } = setup(model, activityOptions({ reasoningSummary: true }));
      await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
      const hanging = setup(new StubChatModel({ replies: {}, hang: true, reasoning: ['SECRET_THINKING_TEXT'] }), activityOptions({ callTimeoutMs: 30 }));
      await expect(hanging.tracer.traceStructuredStream<any>(INPUT, MESSAGES, hanging.runnable)).rejects.toBeInstanceOf(LlmTimeoutError);
    } finally {
      [...spies, ...staticSpies].forEach((s) => s.mockRestore());
    }
    const all = lines.join('\n');
    expect(all).not.toContain('SECRET_THINKING_TEXT');
    expect(all).not.toContain('SELECT');
    expect(all).not.toContain('Revenue by customer state');
  });
});

describe('research budget covers streamed calls and retries (DA5.1)', () => {
  const limits = {
    maxSubQuestions: 8,
    maxQueries: 20,
    maxLlmCalls: 40,
    maxConceptToolCalls: 15,
    maxDurationSeconds: 300,
    maxParallel: 3,
    budgetUsd: 2,
    intermediateRowCap: 10000,
  } as any;

  it('one streamed call counts once toward maxLlmCalls', async () => {
    const budget = new ResearchBudget(limits);
    const { tracer, runnable } = setup(new StubChatModel({ replies: { route_question: ROUTE_REPLY } }));
    const counter = { queries: 0, llmCalls: 0 };
    await budget.wrapTracer(tracer, counter).traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(budget.llmCalls).toBe(1);
    expect(counter.llmCalls).toBe(1);
  });

  it('a retry counts as one more call', async () => {
    const budget = new ResearchBudget(limits);
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, hang: true, hangCalls: 1 });
    const { tracer, runnable } = setup(model, activityOptions({ callTimeoutMs: 50, maxRetries: 1 }));
    const counter = { queries: 0, llmCalls: 0 };
    await budget.wrapTracer(tracer, counter).traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(budget.llmCalls).toBe(2);
    expect(counter.llmCalls).toBe(2);
  });

  it('a retry the cap refuses ends the call with the budget stop', async () => {
    const budget = new ResearchBudget({ ...limits, maxLlmCalls: 1 });
    const model = new StubChatModel({ replies: { route_question: ROUTE_REPLY }, hang: true, hangCalls: 1 });
    const { tracer, runnable } = setup(model, activityOptions({ callTimeoutMs: 50, maxRetries: 1 }));
    await expect(budget.wrapTracer(tracer).traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toMatchObject({
      name: 'ResearchBudgetStopError',
    });
    expect(model.requests.stream).toBe(1);
  });
});

describe('stopping a model request (DA6.2, #846)', () => {
  const replies = { route_question: ROUTE_REPLY };
  const retries = (activity: () => any[]) => activity().filter((e) => e.kind === 'llm_retry').map((e) => e.detail);

  it('the reported case: 128,000 tokens of line breaks before, stopped within 4,000 blank characters now', async () => {
    const options = { replies, whitespaceAfter: 40, whitespaceCalls: 1, pieceSize: 500 };
    // Before: the idle limit is re-armed by every fragment, so the reply runs to the provider's maximum
    const before = new StubChatModel(options);
    const off = setup(before, activityOptions({ callTimeoutMs: 120_000 }));
    await off.tracer.traceStructuredStream<any>(INPUT, MESSAGES, off.runnable);
    expect(before.streamedChars[0]).toBe(OUTPUT_MAX_CHARS);
    expect(before.aborted).toBe(0);

    const after = new StubChatModel(options);
    const on = setup(after, activityOptions({ callTimeoutMs: 120_000, callMaxMs: 300_000, degenerateOutputChars: 4000, maxRetries: 3 }));
    const { response, trace } = await on.tracer.traceStructuredStream<any>(INPUT, MESSAGES, on.runnable);
    expect(after.streamedChars[0]).toBeLessThanOrEqual(40 + 4000 + 500);
    expect(after.aborted).toBe(1);
    // The retry answers
    expect(response.parsed).toEqual(ROUTE_REPLY);
    expect(retries(on.activity)).toEqual([{ callIndex: 0, attempt: 2, maxAttempts: 4, reason: 'degenerate_output' }]);
    expect(trace).toMatchObject({ attempts: 2, degenerateOutput: 1, tokensEstimated: true });
    // The stopped attempt's estimate is part of the call's tokens
    expect(trace.completionTokens).toBeGreaterThanOrEqual(1000 + 5);
    expect(trace.completionTokens).toBeLessThan(1200);
    expect(on.tracer.timeoutFailure()).toBeNull();
  });

  it('a reply that never makes progress again fails with kind degenerate, and its spend is on the trace', async () => {
    const model = new StubChatModel({ replies, whitespaceAfter: 40, pieceSize: 500 });
    const { tracer, runnable, activity, events } = setup(model, activityOptions({ degenerateOutputChars: 4000, maxRetries: 1 }));
    const error = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable).catch((e) => e);
    expect(error).toBeInstanceOf(LlmTimeoutError);
    expect(error).toMatchObject({ kind: 'degenerate', attempts: 2 });
    expect(error.message).toBe(llmTimeoutMessage('router', 0, 'degenerate'));
    expect(activity().at(-1)).toMatchObject({ kind: 'llm_timeout', detail: { callIndex: 0, limitMs: 0, kind: 'degenerate' } });
    expect(tracer.timeoutFailure()).toEqual({ phase: 'router', limitMs: 0, kind: 'degenerate' });
    expect(model.aborted).toBe(2);
    const [trace] = tracer.getTraces();
    expect(trace).toMatchObject({ timeout: 'degenerate', degenerateOutput: 2, tokensEstimated: true });
    expect(trace.completionTokens).toBeGreaterThanOrEqual(2000);
    expect(events.at(-1)).toMatchObject({ type: 'llm_call_end', completionTokens: trace.completionTokens });
  });

  it('blank characters between text do not add up', async () => {
    const model = new StubChatModel({ replies: {}, text: `${' '.repeat(400)}a`.repeat(20), pieceSize: 50 });
    const { tracer } = setup(model, activityOptions({ degenerateOutputChars: 500 }));
    const { trace } = await tracer.traceStream({ ...INPUT, structuredOutput: false }, MESSAGES, (o) => model.stream(MESSAGES, o), () => undefined);
    expect(trace.attempts).toBeUndefined();
    expect(model.aborted).toBe(0);
  });

  it('a streamed text is stopped too, and not asked for again once text was sent', async () => {
    const model = new StubChatModel({ replies: {}, text: 'The answer', whitespaceAfter: 10, pieceSize: 100 });
    const { tracer, activity } = setup(model, activityOptions({ degenerateOutputChars: 500, maxRetries: 3 }));
    let sent = '';
    await expect(
      tracer.traceStream({ ...INPUT, structuredOutput: false }, MESSAGES, (o) => model.stream(MESSAGES, o), (d) => (sent += d)),
    ).rejects.toMatchObject({ kind: 'degenerate' });
    expect(sent.length).toBeLessThanOrEqual(610);
    expect(retries(activity)).toEqual([]);
    expect(model.requests.stream).toBe(1);
  });

  it('valid fragments that keep arriving past callMaxMs are stopped with kind total', async () => {
    const model = new StubChatModel({ replies, chunkDelayMs: 15, pieceSize: 4 });
    const { tracer, runnable, activity } = setup(model, activityOptions({ callTimeoutMs: 1000, callMaxMs: 100, maxRetries: 1 }));
    const error = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable).catch((e) => e);
    expect(error).toMatchObject({ code: 'llm_timeout', kind: 'total', limitMs: 100, attempts: 2 });
    expect(retries(activity)).toEqual([{ callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'total_timeout' }]);
    expect(activity().at(-1).detail).toEqual({ callIndex: 0, limitMs: 100, kind: 'total' });
    expect(model.aborted).toBe(2);
    expect(tracer.getTraces()[0].completionTokens).toBeGreaterThan(0);
  });

  it('callMaxMs holds with no idle limit, for a call that is not streamed', async () => {
    const model = new StubChatModel({ replies, hang: true });
    const { tracer } = setup(model, activityOptions({ enabled: false, callMaxMs: 40 }));
    await expect(tracer.trace(INPUT, MESSAGES, (o) => model.invoke(MESSAGES, o))).rejects.toMatchObject({ kind: 'total', limitMs: 40 });
    expect(model.aborted).toBe(1);
  });

  it('a structured reply cut at the output limit is asked for once more, whatever maxRetries says', async () => {
    const model = new StubChatModel({ replies, finishReason: 'length', finishReasonCalls: 1 });
    const { tracer, runnable, activity } = setup(model);
    const { trace } = await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    expect(retries(activity)).toEqual([{ callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'output_limit' }]);
    // Both replies reported their usage: no estimate
    expect(trace).toMatchObject({ attempts: 2, promptTokens: 20, completionTokens: 10, totalTokens: 30 });
    expect(trace).not.toHaveProperty('tokensEstimated');
    expect(trace).not.toHaveProperty('outputLimit');
  });

  it('cut twice, it fails without a third request, even when retries are left', async () => {
    const model = new StubChatModel({ replies, finishReason: 'length' });
    const { tracer, runnable, activity } = setup(model, activityOptions({ maxRetries: 3 }));
    await expect(tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toBeInstanceOf(LlmOutputLimitError);
    expect(model.requests.stream).toBe(2);
    expect(retries(activity).map((d) => d.reason)).toEqual(['output_limit']);
    expect(tracer.getTraces()[0]).toMatchObject({ outputLimit: true, attempts: 2, completionTokens: 10 });
    expect(tracer.timeoutFailure()).toBeNull();
  });

  it('the client error for a cut reply is retried as output_limit only, never as error', async () => {
    const { tracer, activity } = setup(new StubChatModel({ replies: {} }), activityOptions({ maxRetries: 3 }));
    const invoke = jest.fn(async () => {
      throw new Error('Could not parse response content as the length limit was reached');
    });
    await expect(tracer.traceStructuredStream<any>(INPUT, MESSAGES, { invoke })).rejects.toBeInstanceOf(LlmOutputLimitError);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(retries(activity).map((d) => d.reason)).toEqual(['output_limit']);
  });

  it("a cut plain text is returned as it is: the caller shows the caveat", async () => {
    const model = new StubChatModel({ replies: {}, text: 'half', finishReason: 'length' });
    const { tracer } = setup(model);
    const { trace } = await tracer.trace({ ...INPUT, structuredOutput: false }, MESSAGES, (o) => model.invoke(MESSAGES, o));
    expect(trace).toMatchObject({ outputLimit: true, responseContent: 'half' });
    expect(model.requests.generate).toBe(1);
  });

  it('emitInvalidOutputRetry names the last call of its phase, and does nothing on a stub tracer', async () => {
    const { tracer, runnable, activity } = setup(new StubChatModel({ replies }));
    await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable);
    emitInvalidOutputRetry(tracer, 'router', 2, 2);
    expect(activity().at(-1)).toMatchObject({ kind: 'llm_retry', detail: { callIndex: 0, attempt: 2, maxAttempts: 2, reason: 'invalid_output' } });
    expect(() => emitInvalidOutputRetry({}, 'router', 2, 2)).not.toThrow();
  });

  it('the message says what happened', () => {
    expect(llmTimeoutMessage('router', 300_000, 'total')).toBe('The model did not finish its reply within 300 s while understanding the question.');
    expect(llmTimeoutMessage('router', 0, 'degenerate')).toBe(
      'The model stopped making progress while understanding the question: its reply went on with blank text only.',
    );
  });

  describe('what a stopped call spent counts toward budgetUsd', () => {
    const limits = {
      maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15,
      maxDurationSeconds: 300, maxParallel: 3, budgetUsd: 2, intermediateRowCap: 10000,
    };
    const priced = { priceOverrides: [{ provider: 'openai', model: 'stub-model', inputPerMTok: 1, outputPerMTok: 1000 }] as any };
    const failing = () =>
      setup(new StubChatModel({ replies, whitespaceAfter: 0, pieceSize: 500 }), activityOptions({ degenerateOutputChars: 4000, maxRetries: 1 }));

    it('through the wrapped tracer: two requests, both attempts priced', async () => {
      const budget = new ResearchBudget(limits, priced);
      const { tracer, runnable } = failing();
      await expect(budget.wrapTracer(tracer).traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toBeInstanceOf(LlmTimeoutError);
      expect(budget.llmCalls).toBe(2);
      expect(budget.costUsd).toBeCloseTo(2, 1);
    });

    it('when the cap refuses the retry: one request, its attempt priced', async () => {
      const budget = new ResearchBudget({ ...limits, maxLlmCalls: 1 }, priced);
      const { tracer, runnable } = failing();
      await expect(budget.wrapTracer(tracer).traceStructuredStream<any>(INPUT, MESSAGES, runnable)).rejects.toMatchObject({ name: 'ResearchBudgetStopError' });
      expect(budget.llmCalls).toBe(1);
      expect(budget.costUsd).toBeCloseTo(1, 1);
    });

    it('from the traces of the plain tracer', async () => {
      const budget = new ResearchBudget(limits, priced);
      const { tracer, runnable } = failing();
      await tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable).catch(() => undefined);
      budget.recordTraces(tracer.getTraces());
      expect(budget.costUsd).toBeCloseTo(2, 1);
    });
  });
});

describe('activity helpers (DA5.1)', () => {
  it('TopLevelFieldReader reports each top-level field once, whatever the fragment boundaries', () => {
    const text = JSON.stringify({ a: 'x,"}', b: { c: [1, 2, { d: '{' }] }, e: null, f: [] });
    for (const size of [1, 2, 5, 100]) {
      const reader = new TopLevelFieldReader();
      const seen: Array<{ field: string; value: unknown }> = [];
      for (let i = 0; i < text.length; i += size) seen.push(...reader.push(text.slice(i, i + size)));
      expect(seen.map((s) => s.field)).toEqual(['a', 'b', 'e', 'f']);
      expect(seen.find((s) => s.field === 'b')!.value).toEqual({ c: [1, 2, { d: '{' }] });
    }
  });

  it('summarizeField: enum values, names and counts, SQL as lines only, free text not reported', () => {
    expect(summarizeField('route', 'analytical')).toBe('analytical');
    expect(summarizeField('route', 'DROP TABLE x')).toBeNull();
    expect(summarizeField('fullSql', SQL)).toEqual({ lines: 4 });
    expect(summarizeField('intent', 'Revenue by state')).toBeNull();
    expect(summarizeField('datasetsUsed', ['a', 'b', 'c', 'd', 'e'])).toEqual({ count: 5, names: ['a', 'b', 'c', 'd'], more: 1 });
    expect(summarizeField('steps', [{ datasets: ['orders'] }, { datasets: ['customers'] }])).toEqual({
      count: 2,
      datasets: { count: 2, names: ['orders', 'customers'], more: 0 },
    });
  });

  it('ActivityRecorder keeps the last llm_thinking per call and at most 200 entries', () => {
    const r = new ActivityRecorder();
    const ev = (kind: any, detail: any) => ({ type: 'activity' as const, phase: 'router', kind, detail, atMs: 0 });
    r.add(ev('llm_thinking', { callIndex: 0, text: 'one' }));
    r.add(ev('llm_thinking', { callIndex: 0, text: 'two' }));
    r.add(ev('llm_thinking', { callIndex: 1, text: 'three' }));
    expect(r.list().map((e) => e.detail.text)).toEqual(['two', 'three']);
    for (let i = 0; i < 300; i++) r.add(ev('llm_sent', { callIndex: i }));
    expect(r.list()).toHaveLength(200);
  });
});

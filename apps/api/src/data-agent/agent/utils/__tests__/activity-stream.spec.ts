/**
 * DA5.1 (#471): streamed structured calls, activity events, the model call
 * time limit and visible retries, at the tracer.
 */
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { DataAgentTracer, THINKING_MAX_CHARS } from '../data-agent-tracer';
import { ActivityOptions, ActivityRecorder, LlmTimeoutError, TopLevelFieldReader, summarizeField } from '../activity';
import { ResearchBudget } from '../../research/budget';
import { StubChatModel } from './stub-chat-model';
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
      { kind: 'llm_timeout', detail: { callIndex: 0, limitMs: 60 } },
    ]);
    expect(model.requests.stream).toBe(2);
    expect(tracer.timeoutFailure()).toEqual({ phase: 'router', limitMs: 60 });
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

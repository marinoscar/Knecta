/**
 * #1562: the tracer over a real OpenAI client on the Responses API, against a
 * fake `fetch`. A stream that fails or breaks off is never a finished answer,
 * and a structured reply cut at the output limit is asked for once more.
 */
import { HumanMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { json, responseObject, sse, textDelta } from '../../../../../test/helpers/openai-wire';
import { LlmService } from '../../../../llm/llm.service';
import { DataAgentTracer } from '../data-agent-tracer';
import { ActivityOptions, LlmOutputLimitError } from '../activity';
import type { LlmTraceInput } from '../../types';

const Shape = z.object({ a: z.string() });
const INPUT: LlmTraceInput = { phase: 'router', purpose: 'route', structuredOutput: true };
const MESSAGES = [new HumanMessage('q')];
const GOOD = '{"a":"x"}';
const PART = '{"a":';

const realFetch = globalThis.fetch;
let requests: any[] = [];

function reply(...replies: Array<() => Response>) {
  requests = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    requests.push(JSON.parse(init.body));
    return replies[Math.min(requests.length, replies.length) - 1]();
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function setup(activity: Partial<ActivityOptions> = {}) {
  const llm = new LlmService(
    { get: () => undefined } as any,
    { getDecryptedConfig: async () => ({ apiKey: 'k', model: 'gpt-5.2' }), getDefaultProviderType: async () => 'openai', getModelFacts: async () => [] } as any,
  );
  // The Data Agent's clients retry nothing by themselves
  const model: any = await llm.getChatModel('openai', undefined, { maxRetries: 0 });
  const runnable = model.withStructuredOutput(Shape as never, { name: 'x', includeRaw: true });
  const events: any[] = [];
  const tracer = new DataAgentTracer('message-1', 'openai', 'gpt-5.2', undefined, (e: any) => events.push(e), undefined, {
    enabled: true,
    startedAt: Date.now(),
    slowCallMs: 0,
    callTimeoutMs: 0,
    maxRetries: 0,
    reasoningSummary: false,
    retryBackoffMs: 0,
    ...activity,
  });
  const retries = () => events.filter((e) => e.type === 'activity' && e.kind === 'llm_retry').map((e) => e.detail);
  return { tracer, runnable, events, retries, call: () => tracer.traceStructuredStream<any>(INPUT, MESSAGES, runnable) };
}

const good = () => sse([textDelta(PART), textDelta('"x"}'), { type: 'response.completed', response: responseObject(GOOD) }]);
const failed = (code: string) => () =>
  sse([textDelta(PART), { type: 'response.failed', response: responseObject('', { status: 'failed', error: { code, message: `refused: ${code}` } }) }]);
const broken = () => sse([textDelta(PART)]);
const cutObject = responseObject(PART, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });

describe('DataAgentTracer over the Responses API (#1562)', () => {
  it('a streamed structured reply answers in one streamed request', async () => {
    reply(good);
    const { call } = await setup();
    const { response, trace } = await call();
    expect(response.parsed).toEqual({ a: 'x' });
    expect(requests.map((r) => r.stream)).toEqual([true]);
    expect(trace).toMatchObject({ promptTokens: 100, completionTokens: 50, totalTokens: 150 });
  });

  it.each([
    ['fails (response.failed)', failed('invalid_prompt'), 'refused: invalid_prompt'],
    ['ends early', broken, 'The connection ended before the response was complete.'],
    ['reports an error', () => sse([textDelta(PART), { type: 'error', code: 'server_error', message: 'boom', param: null }]), 'boom'],
  ])('a stream that %s is not a finished answer', async (_how, stream, message) => {
    reply(stream);
    const { call, tracer, events } = await setup();
    await expect(call()).rejects.toThrow(message);
    expect(requests).toHaveLength(1);
    expect(tracer.getTraces()).toEqual([expect.objectContaining({ error: expect.stringContaining(message) })]);
    expect(events.at(-1)).toMatchObject({ type: 'llm_call_end', error: expect.any(String) });
  });

  it.each([
    ['failed on the side of the provider', failed('server_error')],
    ['ended early', broken],
  ])('a stream that %s is asked for again, and the second reply answers', async (_how, stream) => {
    reply(stream, good);
    const { call, retries } = await setup({ maxRetries: 1 });
    const { response } = await call();
    expect(response.parsed).toEqual({ a: 'x' });
    expect(requests).toHaveLength(2);
    expect(retries()).toEqual([expect.objectContaining({ reason: 'error' })]);
  });

  it('a streamed reply cut at the limit is asked for once more, whatever maxRetries says', async () => {
    reply(() => sse([textDelta(PART), { type: 'response.incomplete', response: cutObject }]), good);
    const { call, retries } = await setup();
    const { response, trace } = await call();
    expect(response.parsed).toEqual({ a: 'x' });
    expect(retries()).toEqual([expect.objectContaining({ reason: 'output_limit' })]);
    // What the cut attempt spent is part of the call
    expect(trace).toMatchObject({ promptTokens: 200, completionTokens: 100 });
  });

  it('with activity off, a cut reply that is not streamed is asked for once more', async () => {
    reply(() => json(cutObject), () => json(responseObject(GOOD)));
    const { call } = await setup({ enabled: false });
    const { response, trace } = await call();
    expect(response.parsed).toEqual({ a: 'x' });
    expect(requests.map((r) => r.stream)).toEqual([false, false]);
    expect(trace).toMatchObject({ attempts: 2, promptTokens: 200, completionTokens: 100 });
  });

  it('cut twice, the call fails with the output limit', async () => {
    reply(() => json(cutObject));
    const { call } = await setup({ enabled: false, maxRetries: 2 });
    await expect(call()).rejects.toBeInstanceOf(LlmOutputLimitError);
    expect(requests).toHaveLength(2);
  });
});

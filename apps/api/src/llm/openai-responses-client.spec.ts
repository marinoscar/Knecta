/**
 * #1562: how a call on the Responses API ends, invoked and streamed. A failed,
 * broken, cut or refused reply ends as it does on Chat Completions, and each
 * call records the tokens the provider reported. The installed clients run as
 * they are, against a fake `fetch`.
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { z } from 'zod';
import { httpError, json, responseObject, RESPONSES_USAGE, sse, textDelta } from '../../test/helpers/openai-wire';
import { startAiUsage } from '../ai-usage/ai-usage-context';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { extractTextContent } from '../data-agent/agent/utils/content-extractor';
import { isRetryableLlmError } from '../data-agent/agent/utils/activity';
import { extractTokenUsage } from '../data-agent/agent/utils/token-tracker';
import { classifyEmbeddingError } from '../embedding/embed-in-batches';
import { isPromptTooLongError } from '../semantic-models/context/context-window';
import { LlmService, type ChatClientOptions } from './llm.service';
import { outputLimitReached } from './output-limit';
import { isRefusedKey } from './provider-failure';
import { isToolCallShapeError } from './tool-calling-errors';

/** A field with a default shows that the value was checked by the schema, not only parsed. */
const Shape = z.object({ a: z.string(), n: z.number().nullish().transform((value) => value ?? 7) });
const GOOD = '{"a":"x"}';

const completed = (response: unknown) => ({ type: 'response.completed', response });
const incomplete = (response: unknown) => ({ type: 'response.incomplete', response });
const failed = (error: unknown) => ({ type: 'response.failed', response: responseObject('', { status: 'failed', error }) });

/** The provider's answer to one request, invoked or streamed. */
type Reply = () => Response;

const realFetch = globalThis.fetch;
const fetchMock = jest.fn();
const create = jest.fn();
let requests: any[] = [];

function reply(...replies: Reply[]) {
  fetchMock.mockImplementation(async (_url: any, init: any) => {
    requests.push(JSON.parse(init.body));
    return replies[Math.min(requests.length, replies.length) - 1]();
  });
}

beforeEach(() => {
  requests = [];
  fetchMock.mockReset();
  create.mockReset().mockResolvedValue({ id: 'row' });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function chatModel(client: ChatClientOptions = { maxRetries: 0 }, enabled = true) {
  const llm = new LlmService(
    { get: () => undefined } as any,
    { getDecryptedConfig: async () => ({ apiKey: 'k', model: 'gpt-5.2' }), getDefaultProviderType: async () => 'openai', getModelFacts: async () => [] } as any,
    new AiUsageRecorder({ aiUsageEvent: { create } } as any),
    { getLlmSettings: async () => ({ openaiResponsesApi: { enabled } }) } as any,
  );
  return llm.getChatModel('openai', undefined, client);
}

/** The final message of a plain call, streamed or not. */
async function plain(call: 'invoke' | 'stream', options: { signal?: AbortSignal } = {}, client?: ChatClientOptions, enabled?: boolean) {
  const model = await chatModel(client, enabled);
  if (call === 'invoke') return model.invoke('q', options) as Promise<any>;
  let message: any;
  for await (const chunk of await model.stream('q', options)) message = message ? message.concat(chunk) : chunk;
  return message;
}

/**
 * The parsed value and the final message of a structured call. A streamed one is
 * made as `DataAgentTracer` makes it: `invoke`, with a handler that asks the
 * model to stream (DA5.1).
 */
async function structured(call: 'invoke' | 'stream', enabled?: boolean) {
  const runnable: any = ((await chatModel(undefined, enabled)) as any).withStructuredOutput(Shape as never, { name: 'x', includeRaw: true });
  if (call === 'invoke') return runnable.invoke('q') as Promise<{ raw: any; parsed: unknown }>;
  const handler = BaseCallbackHandler.fromMethods({ handleLLMNewToken: () => undefined });
  Object.assign(handler, { lc_prefer_streaming: true, awaitHandlers: true });
  return runnable.invoke('q', { callbacks: [handler] }) as Promise<{ raw: any; parsed: unknown }>;
}

const caught = async (call: Promise<unknown>): Promise<any> => {
  let error: unknown;
  await call.then(
    (value) => {
      throw new Error(`The call ended well: ${JSON.stringify(value)}`);
    },
    (reason) => (error = reason),
  );
  return error;
};

/** What the code that reads a model error decides about it. */
const verdict = (error: unknown) => ({
  retried: isRetryableLlmError(error),
  kind: classifyEmbeddingError(error),
  refusedKey: isRefusedKey(error),
  tooLong: isPromptTooLongError(error),
  toolShape: isToolCallShapeError(error),
});

const CALLS = ['invoke', 'stream'] as const;
const rows = () => create.mock.calls.map(([{ data }]) => data);
const asked = <T>(run: () => Promise<T>) => startAiUsage({ userId: 'user-1', feature: 'data_agent' }, run);
const USAGE_ROW = { provider: 'openai', model: 'gpt-5.2', inputTokens: 70, cachedInputTokens: 30, outputTokens: 30, reasoningTokens: 20, totalTokens: 150, estimated: false };

/** One reply of the provider, as the body of a call and as its stream. */
const answered = (call: 'invoke' | 'stream', response: any, events: any[]): Reply => (call === 'invoke' ? () => json(response) : () => sse(events));

describe.each(CALLS)('how a Responses reply ends (%s)', (call) => {
  const whole = answered(call, responseObject(GOOD), [textDelta('{"a":'), textDelta('"x"}'), completed(responseObject(GOOD))]);

  it('completed: the text, the value checked by the schema, and the four counts in the ledger', async () => {
    reply(whole);
    const { raw, parsed } = await asked(() => structured(call));
    expect(parsed).toEqual({ a: 'x', n: 7 });
    expect(extractTextContent(raw.content)).toBe(GOOD);
    expect(raw.additional_kwargs.refusal).toBeUndefined();
    expect(outputLimitReached(raw)).toBe(false);
    expect(extractTokenUsage(raw)).toEqual({ prompt: 100, completion: 50, total: 150 });
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  it('completed, plain: the text of its content blocks', async () => {
    reply(whole);
    const message = await asked(() => plain(call));
    expect(extractTextContent(message.content)).toBe(GOOD);
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  const cut = responseObject('{"a":"x', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });

  it('cut at the output limit: known as cut, no value, usage kept', async () => {
    reply(answered(call, cut, [textDelta('{"a":"x'), incomplete(cut)]));
    const { raw, parsed } = await asked(() => structured(call));
    expect(outputLimitReached(raw)).toBe(true);
    expect(parsed).toBeNull();
    expect(extractTextContent(raw.content)).toBe('{"a":"x');
    expect(extractTokenUsage(raw)).toEqual({ prompt: 100, completion: 50, total: 150 });
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  it('cut at the output limit, plain', async () => {
    reply(answered(call, cut, [textDelta('{"a":"x'), incomplete(cut)]));
    const message = await asked(() => plain(call));
    expect(outputLimitReached(message)).toBe(true);
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  it('cut with a reply that reads as a whole value: still no value', async () => {
    const whole = responseObject(GOOD, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } });
    reply(answered(call, whole, [textDelta(GOOD), incomplete(whole)]));
    const { parsed } = await structured(call);
    expect(parsed).toBeNull();
  });

  it('refused: no value, the refusal of the model, usage kept', async () => {
    reply(answered(call, responseObject(null), [{ type: 'response.refusal.done', refusal: 'I cannot help with that.', item_id: 'msg', output_index: 0, content_index: 0 }, completed(responseObject(null))]));
    const { raw, parsed } = await asked(() => structured(call));
    expect(parsed).toBeNull();
    expect(raw.additional_kwargs.refusal).toBe('I cannot help with that.');
    expect(outputLimitReached(raw)).toBe(false);
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  it('stopped by the content filter: no value, not taken for a cut at the limit', async () => {
    const filtered = responseObject('{"a":', { status: 'incomplete', incomplete_details: { reason: 'content_filter' } });
    reply(answered(call, filtered, [textDelta('{"a":'), incomplete(filtered)]));
    const { raw, parsed } = await asked(() => structured(call));
    expect(parsed).toBeNull();
    expect(raw.response_metadata.incomplete_details).toEqual({ reason: 'content_filter' });
    expect(outputLimitReached(raw)).toBe(false);
    expect(rows()).toEqual([expect.objectContaining(USAGE_ROW)]);
  });

  it.each([
    ['does not fit the schema', '{"b":1}'],
    ['is no JSON', 'Lima'],
  ])('a reply that %s: no value, and no error', async (_why, text) => {
    reply(answered(call, responseObject(text), [textDelta(text), completed(responseObject(text))]));
    const { raw, parsed } = await structured(call);
    expect(parsed).toBeNull();
    expect(extractTextContent(raw.content)).toBe(text);
  });
});

const RETRIED = { retried: true, refusedKey: false, tooLong: false, toolShape: false };
const NOT_RETRIED = { ...RETRIED, retried: false };
const TOOL_SHAPE = 'Function tools with reasoning_effort are not supported with this model.';

/** What `response.failed` and an `error` event report, with what has to be decided about it. */
const FAILURES: Array<[string, { code: string | null; type?: string; message: string } | null, number, object]> = [
  ['rate_limit_exceeded', { code: 'rate_limit_exceeded', message: 'Rate limit reached' }, 429, { ...RETRIED, kind: 'rate_limit' }],
  ['server_error', { code: 'server_error', message: 'Something broke' }, 500, { ...RETRIED, kind: 'server_error' }],
  ['server_is_overloaded', { code: 'server_is_overloaded', message: 'Overloaded' }, 500, { ...RETRIED, kind: 'server_error' }],
  ['no error object', null, 500, { ...RETRIED, kind: 'server_error' }],
  ['invalid_prompt', { code: 'invalid_prompt', message: 'Invalid prompt' }, 400, { ...NOT_RETRIED, kind: 'invalid_request' }],
  ['insufficient_quota', { code: 'insufficient_quota', message: 'You exceeded your quota' }, 429, { ...NOT_RETRIED, kind: 'quota_exhausted' }],
  [
    'context_length_exceeded',
    { code: 'context_length_exceeded', message: 'The input is over the context window' },
    400,
    { ...NOT_RETRIED, kind: 'invalid_request', tooLong: true },
  ],
  ['tools with an effort', { code: 'unsupported_parameter', message: TOOL_SHAPE }, 400, { ...NOT_RETRIED, kind: 'invalid_request', toolShape: true }],
];

describe('a Responses call that fails after it was accepted (#1562)', () => {
  const events: Array<[string, (error: any) => any]> = [
    ['response.failed', (error) => failed(error)],
    ['a flat error event', (error) => ({ type: 'error', param: null, ...error })],
    ['a nested error event', (error) => ({ type: 'error', error })],
  ];

  describe.each(events)('streamed, as %s', (shape, event) => {
    // An `error` event always says something; only a failed response can come without an error
    const cases = FAILURES.filter(([, error]) => error !== null || shape === 'response.failed');

    it.each(cases)('%s', async (_name, error, status, expected) => {
      reply(() => sse([textDelta('{"a":'), event(error)]));
      const thrown = await caught(plain('stream'));
      expect(thrown.status).toBe(status);
      expect(thrown.message).toContain(error?.message ?? 'could not complete the response');
      expect(thrown.code ?? null).toBe(error?.code ?? null);
      expect(verdict(thrown)).toEqual(expected);
    });

    it('also in a structured call', async () => {
      reply(() => sse([textDelta(GOOD), event({ code: 'server_error', message: 'Something broke' })]));
      expect((await caught(structured('stream'))).status).toBe(500);
    });
  });

  it.each(FAILURES)('invoked, as a reply with status failed: %s', async (_name, error, status, expected) => {
    reply(() => json(responseObject('', { status: 'failed', error })));
    for (const call of [() => plain('invoke'), () => structured('invoke')]) {
      const thrown = await caught(call());
      // The library's retry rule renames an exhausted quota and drops its status, as for an HTTP 429
      if (error?.code === 'insufficient_quota') expect(thrown.name).toBe('InsufficientQuotaError');
      else expect(thrown.status).toBe(status);
      expect(thrown.message).toContain(error?.message ?? 'could not complete the response');
      expect(verdict(thrown)).toEqual(expected);
    }
  });

  it.each([
    ['server_error', 2],
    ['rate_limit_exceeded', 2],
    ['invalid_prompt', 1],
    ['insufficient_quota', 1],
  ])('invoked, the client retries %s as it retries the same refusal (%i requests)', async (code, expected) => {
    reply(() => json(responseObject('', { status: 'failed', error: { code, message: 'no' } })));
    await caught(plain('invoke', {}, { maxRetries: 1 }));
    expect(requests).toHaveLength(expected);
  });

  it('a retry after a failed reply gives the answer', async () => {
    reply(
      () => json(responseObject('', { status: 'failed', error: { code: 'server_error', message: 'no' } })),
      () => json(responseObject('yes')),
    );
    expect(extractTextContent((await plain('invoke', {}, { maxRetries: 1 })).content)).toBe('yes');
  });
});

/** A request the provider refuses outright ends the same whichever API it went to. */
describe('a refused request, on the Responses API and on Chat Completions', () => {
  it.each([
    [401, { code: 'invalid_api_key', message: 'Incorrect API key provided' }, { ...NOT_RETRIED, kind: 'refused_key', refusedKey: true }],
    [429, { code: 'rate_limit_exceeded', message: 'Rate limit reached' }, { ...RETRIED, kind: 'rate_limit' }],
    [429, { code: 'insufficient_quota', message: 'You exceeded your quota' }, { ...NOT_RETRIED, kind: 'quota_exhausted' }],
    [500, { code: 'server_error', message: 'Something broke' }, { ...RETRIED, kind: 'server_error' }],
    [400, { code: 'context_length_exceeded', message: 'Too long' }, { ...NOT_RETRIED, kind: 'invalid_request', tooLong: true }],
  ])('HTTP %i %j', async (status, error, expected) => {
    reply(() => httpError(status, error));
    for (const enabled of [true, false]) {
      for (const call of CALLS) {
        expect(verdict(await caught(plain(call, {}, undefined, enabled)))).toEqual(expected);
      }
    }
  });
});

describe('a stream that stops before its end (#1562)', () => {
  it.each([
    ['after some text', [textDelta('He')]],
    ['before any event', []],
  ])('is an interrupted call, %s', async (_when, events) => {
    reply(() => sse(events));
    for (const call of [() => plain('stream'), () => structured('stream')]) {
      const thrown = await caught(call());
      expect(thrown.message).toBe('The connection ended before the response was complete.');
      expect(verdict(thrown)).toEqual({ ...RETRIED, kind: 'connection' });
    }
  });

  /** A stream that gives one fragment and then stays open until its request is aborted, or breaks at once. */
  const open = (abort?: AbortSignal) => () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(textDelta('He'))}\n\n`));
          abort?.addEventListener('abort', () => controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        },
        pull(controller) {
          if (!abort) controller.error(new TypeError('terminated'));
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );

  it('a broken connection is an error that is retried', async () => {
    reply(open());
    expect(isRetryableLlmError(await caught(plain('stream')))).toBe(true);
  });

  /** What a caller sees when it aborts after the first fragment. */
  async function aborted(enabled: boolean) {
    const controller = new AbortController();
    reply(
      enabled
        ? open(controller.signal)
        : () =>
            new Response(
              new ReadableStream({
                start(stream) {
                  stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { role: 'assistant', content: 'He' }, finish_reason: null }] })}\n\n`));
                  controller.signal.addEventListener('abort', () => stream.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
                },
              }),
              { headers: { 'content-type': 'text/event-stream' } },
            ),
    );
    const model = await chatModel({ maxRetries: 0 }, enabled);
    const seen: string[] = [];
    let error: any;
    try {
      for await (const chunk of await model.stream('q', { signal: controller.signal })) {
        seen.push(extractTextContent(chunk.content));
        if (seen.join('')) controller.abort();
      }
    } catch (reason) {
      error = reason;
    }
    return { text: seen.join(''), error: error?.name, interrupted: /before the response was complete/.test(error?.message ?? '') };
  }

  it('an abort is not an interrupted stream, and ends as on Chat Completions', async () => {
    const responses = await aborted(true);
    expect(responses).toMatchObject({ text: 'He', interrupted: false });
    expect(responses).toEqual(await aborted(false));
  });
});

it('a non-streamed request past its time limit ends with a TimeoutError', async () => {
  fetchMock.mockImplementation(
    (_url: any, init: any) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
  );
  const thrown = await caught(plain('invoke', {}, { maxRetries: 0, timeoutMs: 20 }));
  expect(thrown.name).toBe('TimeoutError');
});

it('the usage of a call without reasoning or cache details is recorded as input and output', async () => {
  const { input_tokens_details: _cached, output_tokens_details: _reasoning, ...usage } = RESPONSES_USAGE;
  for (const call of CALLS) {
    reply(answered(call, responseObject('hi', { usage }), [textDelta('hi'), completed(responseObject('hi', { usage }))]));
    await asked(() => plain(call));
  }
  expect(rows()).toHaveLength(2);
  for (const row of rows()) expect(row).toMatchObject({ inputTokens: 100, cachedInputTokens: 0, outputTokens: 50, reasoningTokens: 0, totalTokens: 150 });
});

/**
 * #1569: the usage of a streamed Anthropic call is counted once. The usage of a
 * `message_delta` is the total of the call so far, not what to add to the usage
 * of `message_start`. The installed client runs as it is, against a fake `fetch`.
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { AIMessageChunk } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { AnthropicStub } from '../../test/helpers/anthropic-wire';
import { reportedTokenUsage } from '../ai-usage/token-usage';
import { LlmService } from './llm.service';

interface Usage {
  input_tokens?: number | null;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

const START: Usage = { input_tokens: 2233, output_tokens: 21, cache_creation_input_tokens: 5, cache_read_input_tokens: 10 };
const FINAL: Usage = { input_tokens: 12526, output_tokens: 115, cache_creation_input_tokens: 5, cache_read_input_tokens: 30 };

interface Expected {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

const GREW: Expected = { input: 12526, cacheCreation: 5, cacheRead: 30, output: 115 };
const UNCHANGED_INPUT: Expected = { input: 2233, cacheCreation: 5, cacheRead: 10, output: 115 };

const CASES: Array<[name: string, start: Usage, deltas: Usage[], expected: Expected]> = [
  ['one delta with a larger input, output and cache read', START, [FINAL], GREW],
  [
    'two deltas, each a running total',
    START,
    [{ input_tokens: 6000, output_tokens: 60, cache_creation_input_tokens: 5, cache_read_input_tokens: 20 }, FINAL],
    GREW,
  ],
  ['a delta without the input fields', START, [{ output_tokens: 115 }], UNCHANGED_INPUT],
  [
    'a delta with null input fields',
    START,
    [{ input_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null, output_tokens: 115 }],
    UNCHANGED_INPUT,
  ],
  ['a delta without the input fields after one with them', START, [{ ...FINAL, output_tokens: 60 }, { output_tokens: 115 }], GREW],
  ['a delta that repeats the usage of the start', FINAL, [FINAL], GREW],
];

function reply(model: string, start: Usage, deltas: Usage[]): Response {
  const events: any[] = [
    {
      type: 'message_start',
      message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: start },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Lima.' } },
    { type: 'content_block_stop', index: 0 },
    ...deltas.map((usage, i) => ({
      type: 'message_delta',
      delta: { stop_reason: i === deltas.length - 1 ? 'end_turn' : null, stop_sequence: null },
      usage,
    })),
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

const stub = new AnthropicStub();
const baseUrlBefore = process.env.ANTHROPIC_BASE_URL;

beforeEach(() => {
  delete process.env.ANTHROPIC_BASE_URL;
  stub.install();
});
afterEach(() => stub.uninstall());
afterAll(() => {
  if (baseUrlBefore === undefined) delete process.env.ANTHROPIC_BASE_URL;
  else process.env.ANTHROPIC_BASE_URL = baseUrlBefore;
});

const chatModel = (name: string): Promise<any> =>
  new LlmService(
    { get: () => undefined } as any,
    { getDecryptedConfig: async () => ({ apiKey: 'k' }), getDefaultProviderType: async () => 'anthropic', getModelFacts: async () => [] } as any,
    undefined,
    undefined,
  ).getChatModel('anthropic', { model: name }, { maxRetries: 0 });

/** The two ways a call is streamed: `.stream()`, and `invoke` with the callback of the Data Agent's tracer. */
const WAYS: Record<string, (model: any, handler: BaseCallbackHandler) => Promise<AIMessageChunk>> = {
  stream: async (model, handler) => {
    let all: AIMessageChunk | undefined;
    for await (const chunk of await model.stream('q', { callbacks: [handler] })) all = all ? all.concat(chunk) : chunk;
    return all!;
  },
  'invoke that prefers streaming': (model, handler) => model.invoke('q', { callbacks: [handler] }),
};

describe.each(Object.keys(WAYS))('the usage of a streamed Anthropic call, %s', (way) => {
  it.each(CASES)('%s: is counted once', async (_name, start, deltas, expected) => {
    stub.reply = (body) => reply(body.model, start, deltas);
    let ended: LLMResult | undefined;
    const handler = BaseCallbackHandler.fromMethods({
      handleLLMNewToken: () => undefined,
      handleLLMEnd: (output) => {
        ended = output;
      },
    });
    Object.assign(handler, { lc_prefer_streaming: true, awaitHandlers: true });

    const message = await WAYS[way](await chatModel('claude-sonnet-4-6'), handler);

    expect(stub.sent).toHaveLength(1);
    expect(stub.sent[0].body.stream).toBe(true);
    const input = expected.input + expected.cacheCreation + expected.cacheRead;
    // What the call returns, and what `handleLLMEnd` gets and the usage ledger reads
    const counted = (ended!.generations[0][0] as any).message as AIMessageChunk;
    for (const result of [message, counted]) {
      expect(result.usage_metadata).toMatchObject({
        input_tokens: input,
        output_tokens: expected.output,
        total_tokens: input + expected.output,
        input_token_details: { cache_creation: expected.cacheCreation, cache_read: expected.cacheRead },
      });
      expect(result.additional_kwargs).not.toHaveProperty('knecta_usage_added');
    }
    expect(reportedTokenUsage(ended)).toEqual({
      inputTokens: expected.input + expected.cacheCreation,
      cachedInputTokens: expected.cacheRead,
      outputTokens: expected.output,
      reasoningTokens: 0,
      estimated: false,
    });
  });
});

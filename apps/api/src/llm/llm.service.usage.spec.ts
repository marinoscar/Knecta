import { capReached } from '../../test/helpers/budget-gate';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatAnthropic } from '@langchain/anthropic';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { awaitAllCallbacks } from '@langchain/core/callbacks/promises';
import { CallbackManager } from '@langchain/core/callbacks/manager';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import { setAiBudgetGate, startAiUsage, type AiUsageContext } from '../ai-usage/ai-usage-context';
import { AiUsageCallbackHandler } from '../ai-usage/ai-usage-callback';
import { TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { PrismaService } from '../prisma/prisma.service';
import { PhaseTracker } from '../semantic-models/agent/report/phase-tracker';
import { LlmProviderService } from './llm-provider.service';
import { LlmService } from './llm.service';
import { extractTextContent } from '../data-agent/agent/utils/content-extractor';

/**
 * One usage row per chat model call (#989). The installed clients run as they
 * are, against a fake `fetch`, because each builds its bound and streamed calls
 * in its own way.
 */
const CONFIGS: Record<string, Record<string, unknown>> = {
  openai: { apiKey: 'k', model: 'gpt-4o' },
  anthropic: { apiKey: 'k', model: 'claude-sonnet-4-6' },
  azure_openai: { apiKey: 'k', endpoint: 'https://saved.openai.azure.com', deployment: 'prod', apiVersion: '2025-04-01-preview' },
  snowflake_cortex: { account: 'saved-account', pat: 'k', model: 'claude-sonnet-4-6' },
  databricks: { host: 'saved.cloud.databricks.com', token: 'k', endpoint: 'my-endpoint' },
};
const MODELS: Array<[string, string]> = [
  ['openai', 'gpt-4o'],
  ['anthropic', 'claude-sonnet-4-6'],
  ['azure_openai', 'prod'],
  ['snowflake_cortex', 'claude-sonnet-4-6'],
  ['databricks', 'my-endpoint'],
];
const ANSWER = '{"city":"Lima"}';
const PROMPT = 'Which city is the capital?';
const City = z.object({ city: z.string() });
const TOOL = { type: 'function' as const, function: { name: 'extract', description: 'd', parameters: { type: 'object', properties: { city: { type: 'string' } } } } };

const OPENAI_USAGE = {
  prompt_tokens: 100, completion_tokens: 50, total_tokens: 150,
  prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 20 },
};
const RESPONSES_USAGE = {
  input_tokens: 100, output_tokens: 50, total_tokens: 150,
  input_tokens_details: { cached_tokens: 30 }, output_tokens_details: { reasoning_tokens: 20 },
};
const ANTHROPIC_USAGE = { input_tokens: 60, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 30 };

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const events = (list: any[], tail = '') =>
  new Response(list.map((e) => `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') + tail, {
    headers: { 'content-type': 'text/event-stream' },
  });

let usageReported = true;

function reply(url: string, body: any): Response {
  if (url.endsWith('/messages')) return anthropicReply(body);
  if (url.includes('/responses')) {
    const text = { type: 'message', id: 'msg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: ANSWER, annotations: [] }] };
    const message = body.tools ? { type: 'function_call', id: 'fc', call_id: 'call', name: 'extract', arguments: ANSWER, status: 'completed' } : text;
    const response = { id: 'resp', object: 'response', model: body.model, status: 'completed', output: [message], ...(usageReported ? { usage: RESPONSES_USAGE } : {}) };
    if (!body.stream) return json(response);
    return events([
      { type: 'response.output_text.delta', delta: ANSWER, item_id: 'msg', output_index: 0, content_index: 0 },
      { type: 'response.completed', response },
    ]);
  }
  const tool_calls = body.tools && [{ index: 0, id: 'call', type: 'function', function: { name: 'extract', arguments: ANSWER } }];
  const message = { role: 'assistant', content: tool_calls ? null : ANSWER, ...(tool_calls ? { tool_calls } : {}) };
  const usage = usageReported ? { usage: OPENAI_USAGE } : {};
  if (!body.stream) return json({ id: 'c', model: body.model, choices: [{ index: 0, finish_reason: 'stop', message }], ...usage });
  return events(
    [
      { id: 'c', choices: [{ index: 0, delta: { ...message, content: message.content ?? '' }, finish_reason: null }] },
      { id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      // OpenAI sends it only when the request asks for it
      ...(body.stream_options?.include_usage ? [{ id: 'c', choices: [], ...usage }] : []),
    ],
    'data: [DONE]\n\n',
  );
}

function anthropicReply(body: any, failure = ''): Response {
  const block = body.tools ? { type: 'tool_use', id: 'call', name: 'extract', input: { city: 'Lima' } } : { type: 'text', text: ANSWER };
  const message = { id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn' };
  if (!body.stream) return json({ ...message, content: [block], usage: ANTHROPIC_USAGE });
  const start = { type: 'message_start', message: { ...message, content: [], usage: { ...ANTHROPIC_USAGE, output_tokens: 0 } } };
  if (failure) return events([start], failure);
  const { input_tokens: _input, ...rest } = ANTHROPIC_USAGE;
  return events([
    start,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ANSWER } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: rest },
    { type: 'message_stop' },
  ]);
}

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const chunk of stream) void chunk;
}

const WAYS: Array<[string, (model: BaseChatModel) => Promise<unknown>]> = [
  ['invoke', (model) => model.invoke(PROMPT)],
  ['stream', async (model) => drain(await model.stream(PROMPT))],
  ['withStructuredOutput', async (model) => expect(await model.withStructuredOutput(City, { name: 'extract', method: 'functionCalling' }).invoke(PROMPT)).toEqual({ city: 'Lima' })],
  ['bindTools', (model) => model.bindTools!([TOOL]).invoke(PROMPT)],
  ['withConfig', (model) => model.withConfig({ tags: ['t'] }).invoke(PROMPT)],
];

describe('the usage of the models LlmService builds (#989)', () => {
  const realFetch = globalThis.fetch;
  const context: AiUsageContext = { userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1' };
  const create = jest.fn();
  const fetchMock = jest.fn();
  let warn: jest.SpyInstance;

  const rows = () => create.mock.calls.map(([{ data }]) => data);
  const service = (config: Record<string, unknown> = {}, saved: Record<string, Record<string, unknown>> | null = CONFIGS) =>
    new LlmService(
      { get: (key: string) => config[key] } as unknown as ConfigService,
      { getDecryptedConfig: async (type: string) => saved?.[type] ?? null, getDefaultProviderType: async () => null } as unknown as LlmProviderService,
      new AiUsageRecorder({ aiUsageEvent: { create } } as unknown as PrismaService),
    );

  beforeEach(() => {
    usageReported = true;
    create.mockReset().mockResolvedValue({ id: 'row' });
    fetchMock.mockReset().mockImplementation(async (url: any, init: any) => reply(String(url).split('?')[0], JSON.parse(init.body)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    setAiBudgetGate(null);
    warn.mockRestore();
  });

  describe.each(MODELS)('%s', (provider, name) => {
    it.each(WAYS)('%s writes one row with the tokens the provider reported', async (_way, call) => {
      const model = service().getChatModelFromConfig(provider, CONFIGS[provider]);
      await startAiUsage(context, async () => {
        await call(model);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows()).toEqual([
        expect.objectContaining({
          userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1', countsTowardCap: true,
          kind: 'chat', provider, model: name, inputTokens: 70, cachedInputTokens: 30, estimated: false,
          // Anthropic counts its thinking as output and does not say how much it was
          ...(provider === 'anthropic' ? { outputTokens: 50, reasoningTokens: 0 } : { outputTokens: 30, reasoningTokens: 20 }),
          totalTokens: 150,
        }),
      ]);
    });

    it.each(WAYS)('%s in a background job is refused at the daily cap: no request and no row (#991)', async (_way, call) => {
      capReached(1);
      const model = service().getChatModelFromConfig(provider, CONFIGS[provider]);
      const refused = startAiUsage({ ...context, checkEachCall: true }, async () => {
        await call(model);
        await call(model);
      });
      await expect(refused).rejects.toBeInstanceOf(TokenBudgetExceededException);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows()).toHaveLength(1);
    });
  });

  it('work that started in a request makes all its calls (#991)', async () => {
    const gate = capReached(1);
    const model = service().getChatModelFromConfig('openai', CONFIGS.openai);
    await startAiUsage(context, async () => {
      await model.invoke(PROMPT);
      await model.invoke(PROMPT);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['openai', 'by default', undefined, 'completions'],
    ['azure_openai', 'by default', undefined, 'completions'],
    ['azure_openai', 'at its v1 address (#1563)', true, 'responses'],
  ])('%s: the Responses API reports the same, streamed or not, %s', async (provider, _name, responsesApi, fallback) => {
    const { model, withoutReasoning } = await service().getToolCallingModel(provider, { model: 'gpt-5.2', reasoningLevel: 'low' }, 'research_scope', { responsesApi });
    await startAiUsage(context, async () => {
      await model.bindTools!([TOOL]).invoke(PROMPT);
      await drain(await model.stream(PROMPT));
      await withoutReasoning!.bindTools!([TOOL]).invoke(PROMPT);
    });
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').pop())).toEqual(['responses', 'responses', fallback]);
    expect(rows()).toHaveLength(3);
    for (const row of rows()) {
      expect(row).toMatchObject({ provider, model: 'gpt-5.2', inputTokens: 70, cachedInputTokens: 30, outputTokens: 30, reasoningTokens: 20, estimated: false });
    }
  });

  it.each([
    ['openai', 'openai', 'gpt-5.2'],
    ['anthropic', 'anthropic', 'claude-sonnet-4-6'],
    ['azure', 'azure_openai', 'prod'],
  ])('%s of the environment records its calls as %s', async (type, provider, model) => {
    const config = {
      'llm.openai.apiKey': 'k', 'llm.openai.model': 'gpt-5.2', 'llm.anthropic.apiKey': 'k', 'llm.anthropic.model': 'claude-sonnet-4-6',
      'llm.azure.apiKey': 'k', 'llm.azure.endpoint': 'https://saved.openai.azure.com', 'llm.azure.deployment': 'prod',
    };
    const chatModel = await service(config, null).getChatModel(type);
    await startAiUsage(context, () => chatModel.invoke(PROMPT));
    expect(rows()).toEqual([expect.objectContaining({ provider, model, totalTokens: 150 })]);
  });

  it.each(['invoke', 'stream'])('a provider that reports no usage is estimated (%s)', async (way) => {
    usageReported = false;
    const model = service().getChatModelFromConfig('databricks', CONFIGS.databricks);
    await startAiUsage(context, async () => {
      await WAYS.find(([name]) => name === way)![1](model);
    });
    expect(rows()).toEqual([
      expect.objectContaining({ estimated: true, inputTokens: Math.ceil(PROMPT.length / 4), outputTokens: Math.ceil(ANSWER.length / 4) }),
    ]);
  });

  it('records each call of a model two phases share once, for whoever makes it, and PhaseTracker sees them too', async () => {
    const { models } = await service().getPhaseModels('openai', {});
    expect(models.default).toBe(models.explainer);
    const tracker = new PhaseTracker();
    tracker.attachTo(models.default);
    tracker.attachTo(models.explainer);
    tracker.begin('phase');
    await Promise.all([
      startAiUsage(context, () => models.default.invoke(PROMPT)),
      startAiUsage({ userId: 'user-2', feature: 'benchmarks', countsTowardCap: false }, () => models.explainer.invoke(PROMPT)),
    ]);
    expect(rows().map((r) => [r.userId, r.feature, r.countsTowardCap]).sort()).toEqual([
      ['user-1', 'data_agent', true],
      ['user-2', 'benchmarks', false],
    ]);
    expect(tracker.end('phase', 'done', 1)).toMatchObject({ llmCalls: 2, promptTokens: 200, completionTokens: 100 });
  });

  it('keeps a PhaseTracker that was attached first', async () => {
    const model = service().getChatModelFromConfig('openai', CONFIGS.openai);
    (model as any).callbacks = undefined;
    const tracker = new PhaseTracker();
    tracker.attachTo(model);
    new AiUsageCallbackHandler('openai', 'gpt-4o', new AiUsageRecorder({ aiUsageEvent: { create } } as unknown as PrismaService)).attachTo(model);
    tracker.begin('phase');
    await startAiUsage(context, () => model.invoke(PROMPT));
    expect(rows()).toHaveLength(1);
    expect(tracker.end('phase', 'done', 1)).toMatchObject({ llmCalls: 1 });
  });

  it('a row that cannot be written does not fail the call', async () => {
    create.mockRejectedValue(new Error('no database'));
    const model = service().getChatModelFromConfig('openai', CONFIGS.openai);
    const answer = await startAiUsage(context, () => model.invoke(PROMPT));
    expect(extractTextContent(answer.content)).toBe(ANSWER);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a failed attempt is a row only when the provider reported its usage', async () => {
    fetchMock.mockImplementation(async () => new Response('{"error":{"message":"stub"}}', { status: 400 }));
    const llm = service();
    await expect(startAiUsage(context, () => llm.getChatModelFromConfig('openai', CONFIGS.openai).invoke(PROMPT))).rejects.toThrow();
    expect(rows()).toEqual([]);

    const failure = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"stub"}}\n\n';
    fetchMock.mockImplementation(async (_url: any, init: any) => anthropicReply(JSON.parse(init.body), failure));
    const model = llm.getChatModelFromConfig('anthropic', CONFIGS.anthropic);
    await expect(startAiUsage(context, async () => drain(await model.stream(PROMPT)))).rejects.toThrow();
    expect(rows()).toEqual([expect.objectContaining({ inputTokens: 70, cachedInputTokens: 30, outputTokens: 0, estimated: false })]);
  });

  it('the models of the provider test record too', async () => {
    const models = service().getProviderTestModels('openai', CONFIGS.openai, undefined, { maxRetries: 0 });
    await startAiUsage({ userId: 'user-1', feature: 'provider_test' }, async () => {
      await (await models.connection()).invoke(PROMPT);
      await (await models.structuredOutput()).invoke(PROMPT);
      await (await models.toolCalling()).model.invoke(PROMPT);
    });
    expect(rows().map((r) => r.feature)).toEqual(['provider_test', 'provider_test', 'provider_test']);
  });

  it('no row or log line holds the prompt or the answer', async () => {
    const model = service().getChatModelFromConfig('openai', CONFIGS.openai);
    await model.invoke(PROMPT);
    expect(rows()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    const written = JSON.stringify([create.mock.calls, warn.mock.calls]);
    expect(written).not.toContain('capital');
    expect(written).not.toContain('Lima');
  });

  /** The phases of a generation run report (#1009): what `PhaseTracker` counts. */
  describe('what PhaseTracker counts', () => {
    const ONE = { llmCalls: 1, promptTokens: 100, completionTokens: 50 };
    const NONE = { llmCalls: 0, promptTokens: 0, completionTokens: 0 };
    // `ChatAnthropic.withConfig` returns a binding without `bindTools` and `withStructuredOutput`
    const OPENAI_MODELS = MODELS.filter(([provider]) => provider !== 'anthropic');
    const way = (name: string) => WAYS.find(([n]) => n === name)![1];
    const AFTER_CONFIG = ['withStructuredOutput', 'bindTools'].map(
      (name): [string, (model: BaseChatModel) => Promise<unknown>] => [
        `withConfig then ${name}`,
        (model) => way(name)(model.withConfig({ tags: ['t'] }) as unknown as BaseChatModel),
      ],
    );

    const built = (provider: string) => service().getChatModelFromConfig(provider, CONFIGS[provider]);
    const tracking = (...models: BaseChatModel[]) => {
      const tracker = new PhaseTracker();
      for (const model of models) tracker.attachTo(model);
      tracker.begin('phase');
      return tracker;
    };
    const counted = (tracker: PhaseTracker) => tracker.end('phase', 'done', 1);

    async function expectOneCall(model: BaseChatModel, tracker: PhaseTracker, call: (model: BaseChatModel) => Promise<unknown>) {
      await startAiUsage(context, async () => {
        await call(model);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(counted(tracker)).toMatchObject(ONE);
      expect(rows()).toHaveLength(1);
    }

    describe.each(MODELS)('%s', (provider) => {
      it.each(WAYS)('%s counts one call and its tokens', async (_way, call) => {
        const model = built(provider);
        await expectOneCall(model, tracking(model), call);
      });

      it.each(WAYS)('%s counts once when attached twice', async (_way, call) => {
        const model = built(provider);
        await expectOneCall(model, tracking(model, model), call);
      });
    });

    describe.each(OPENAI_MODELS)('%s', (provider) => {
      it.each(AFTER_CONFIG)('%s counts one call and its tokens', async (_way, call) => {
        const model = built(provider);
        await expectOneCall(model, tracking(model), call);
      });

      it('attached to a withConfig model leaves the base model uncounted', async () => {
        const base = built(provider);
        const configured = base.withConfig({ tags: ['t'] }) as unknown as BaseChatModel;
        const tracker = tracking(configured);
        await startAiUsage(context, () => base.invoke(PROMPT));
        await startAiUsage(context, () => base.bindTools!([TOOL]).invoke(PROMPT));
        expect(counted(tracker)).toMatchObject(NONE);
        tracker.begin('phase');
        await startAiUsage(context, () => configured.invoke(PROMPT));
        expect(counted(tracker)).toMatchObject(ONE);
        expect(rows()).toHaveLength(3);
      });
    });

    const BARE: Array<[string, string, (fields?: Record<string, unknown>) => BaseChatModel]> = [
      ['openai', 'gpt-4o', (fields = { apiKey: 'k', model: 'gpt-4o' }) => new ChatOpenAI(fields)],
      ['anthropic', 'claude-sonnet-4-6', (fields = { apiKey: 'k', model: 'claude-sonnet-4-6' }) => new ChatAnthropic(fields)],
    ];
    const usageHandler = (provider: string, name: string) =>
      new AiUsageCallbackHandler(provider, name, new AiUsageRecorder({ aiUsageEvent: { create } } as unknown as PrismaService));

    describe.each(BARE)('%s with the usage handler attached after the tracker', (provider, name, make) => {
      it.each(WAYS)('%s writes one row and counts one call', async (_way, call) => {
        const model = make();
        const tracker = tracking(model);
        usageHandler(provider, name).attachTo(model);
        await expectOneCall(model, tracker, call);
      });
    });

    describe.each(BARE)('%s: two models built from the same fields', (_provider, name, make) => {
      const seen = jest.fn();
      const own = () => BaseCallbackHandler.fromMethods({ handleLLMEnd: seen });
      const manager = () => {
        const callbacks = new CallbackManager();
        callbacks.addHandler(own(), true);
        return callbacks;
      };
      const handlersOf = (callbacks: unknown) => [...(Array.isArray(callbacks) ? callbacks : (callbacks as CallbackManager).handlers)];

      it.each([
        ['a list of callbacks', () => [own()]],
        ['a CallbackManager', manager],
      ])('sharing %s count apart, and the shared objects are left as they were', async (_kind, shared) => {
        seen.mockClear();
        const callbacks = shared();
        const before = handlersOf(callbacks);
        const fields = { apiKey: 'k', model: name, callbacks };
        const first = make(fields);
        const second = make(fields);
        const firstTracker = tracking(first);
        const secondTracker = tracking(second);
        for (const [, call] of WAYS) await call(first);
        await second.invoke(PROMPT);
        await second.bindTools!([TOOL]).invoke(PROMPT);
        await awaitAllCallbacks();
        expect(counted(firstTracker)).toMatchObject({ llmCalls: WAYS.length });
        expect(counted(secondTracker)).toMatchObject({ llmCalls: 2 });
        expect(seen).toHaveBeenCalledTimes(WAYS.length + 2);
        expect(fields.callbacks).toBe(callbacks);
        expect(handlersOf(callbacks)).toEqual(before);
      });
    });

    it.each(['invoke', 'bindTools', 'withStructuredOutput'])(
      'a call is counted before the phase ends, behind a slow background handler (%s)',
      async (name) => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const slow = BaseCallbackHandler.fromMethods({ handleLLMEnd: () => held });
        slow.awaitHandlers = false;
        const model = new ChatOpenAI({ apiKey: 'k', model: 'gpt-4o', callbacks: [slow] });
        const tracker = tracking(model);
        try {
          await way(name)(model);
          expect(counted(tracker)).toMatchObject(ONE);
        } finally {
          release();
          await awaitAllCallbacks();
        }
      },
    );
  });
});

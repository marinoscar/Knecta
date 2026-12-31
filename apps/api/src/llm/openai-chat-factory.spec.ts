import { tools } from '@langchain/openai';
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { azureResponsesFields, azureSupportsResponsesApi, createOpenAiChatModel, type ToolCallingMode } from './openai-chat-factory';
import { outputLimitReached } from './output-limit';

/**
 * These tests build real ChatOpenAI clients (no network) and read the
 * request parameters the client would send, for both the Chat Completions
 * and the Responses API paths.
 */
function build(model: string, reasoningLevel?: string, temperature?: number, effortIsDefault?: boolean, azure = false) {
  return createOpenAiChatModel({
    fields: azure
      ? {
          apiKey: 'sk-test',
          maxRetries: 0,
          configuration: {
            baseURL: 'https://example.openai.azure.com/openai/deployments/prod',
            defaultQuery: { 'api-version': '2025-01-01' },
            defaultHeaders: { 'api-key': 'sk-test' },
          },
        }
      : { apiKey: 'sk-test', modelName: model, maxRetries: 0 },
    capabilityModel: model,
    reasoningLevel,
    temperature,
    effortIsDefault,
  });
}

function completionsParams(m: any) {
  return m.completions.invocationParams({});
}
function responsesParams(m: any) {
  return m.responses.invocationParams({});
}

describe('createOpenAiChatModel', () => {
  it.each([
    ['gpt-5', 'high', 'high'],
    ['gpt-5-mini', 'low', 'low'],
    ['gpt-5.1', 'none', 'none'],
    ['gpt-5.2', 'xhigh', 'xhigh'],
    ['gpt-5.5', 'medium', 'medium'],
    ['gpt-6.3-astra', 'max', 'max'],
    ['gpt-6-luna', 'high', 'high'],
    ['gpt-6.2-sol', 'low', 'low'],
    ['o3', 'medium', 'medium'],
  ])('%s: sends an explicit effort on both APIs (%s)', (model, level, expected) => {
    const { model: chat } = build(model, level);
    expect(completionsParams(chat).reasoning_effort).toBe(expected);
    expect(responsesParams(chat).reasoning).toEqual({ effort: expected });
  });

  it('sends the effort for GPT-6 models that @langchain/openai does not recognise as reasoning models', () => {
    const { model: chat } = build('gpt-6.1-terra', 'high');
    expect(completionsParams(chat).reasoning_effort).toBe('high');
    expect(responsesParams(chat).reasoning).toEqual({ effort: 'high' });
  });

  it('sends the effort on Azure, where the client has no model name', () => {
    const { model: chat } = build('gpt-5.2', 'low', undefined, false, true);
    expect(completionsParams(chat).reasoning_effort).toBe('low');
  });

  it('sends the model default effort explicitly when nothing is configured', () => {
    expect(completionsParams(build('gpt-5').model).reasoning_effort).toBe('medium');
    expect(completionsParams(build('gpt-5.2').model).reasoning_effort).toBe('none');
    expect(completionsParams(build('gpt-6.3-astra').model).reasoning_effort).toBe('medium');
  });

  it('maps an effort the model does not accept to the nearest accepted one', () => {
    expect(completionsParams(build('gpt-6.3-astra', 'none').model).reasoning_effort).toBe('low');
    expect(completionsParams(build('gpt-5', 'none').model).reasoning_effort).toBe('minimal');
    expect(completionsParams(build('gpt-5.1', 'xhigh').model).reasoning_effort).toBe('high');
  });

  it('does not send temperature to GPT-5 class models at any effort', () => {
    for (const model of ['gpt-5', 'gpt-5.1', 'gpt-5.5', 'gpt-6.3-astra', 'gpt-6-luna', 'o3']) {
      const { model: chat } = build(model, 'low', 0);
      expect(completionsParams(chat).temperature).toBeUndefined();
      expect(responsesParams(chat).temperature).toBeUndefined();
    }
  });

  it('sends temperature to GPT-5.2 only at effort none', () => {
    expect(completionsParams(build('gpt-5.2', 'none', 0).model).temperature).toBe(0);
    expect(completionsParams(build('gpt-5.2', 'low', 0).model).temperature).toBeUndefined();
  });

  it('sends temperature and no effort to non-reasoning models', () => {
    const { model: chat } = build('gpt-4o', 'high', 0.3);
    const params = completionsParams(chat);
    expect(params.temperature).toBe(0.3);
    expect(params.reasoning_effort).toBeUndefined();
  });

  it('sends neither effort nor temperature to an unknown model unless the admin set an effort', () => {
    const unknownDefault = completionsParams(build('my-deployment', 'low', 0, true).model);
    expect(unknownDefault.reasoning_effort).toBeUndefined();
    expect(unknownDefault.temperature).toBeUndefined();

    const unknownExplicit = completionsParams(build('my-deployment', 'high', 0, false).model);
    expect(unknownExplicit.reasoning_effort).toBe('high');
    expect(unknownExplicit.temperature).toBeUndefined();
  });

  describe('output-token limit (DA6.1)', () => {
    const limited = (model: string, maxTokens?: number, azureVersion?: string) =>
      createOpenAiChatModel({
        fields: {
          apiKey: 'sk-test',
          maxRetries: 0,
          ...(maxTokens ? { maxTokens } : {}),
          ...(azureVersion
            ? { configuration: { baseURL: 'https://x/openai/deployments/d', defaultQuery: { 'api-version': azureVersion } } }
            : { modelName: model }),
        },
        capabilityModel: model,
      }).model as any;

    it.each(['gpt-5.2', 'gpt-6.3-astra', 'o3'])('%s: max_completion_tokens on Chat Completions, max_output_tokens on Responses', (name) => {
      const m = limited(name, 16000);
      expect(completionsParams(m).max_completion_tokens).toBe(16000);
      expect(completionsParams(m)).not.toHaveProperty('max_tokens');
      expect(responsesParams(m).max_output_tokens).toBe(16000);
    });

    it('the request body of a reasoning model', () => {
      const body = (p: any) => JSON.parse(JSON.stringify(p));
      const m = limited('gpt-6.3-astra', 16000);
      expect(body(completionsParams(m))).toEqual({
        model: 'gpt-6.3-astra',
        stream: false,
        reasoning_effort: 'medium',
        max_completion_tokens: 16000,
      });
      expect(body(responsesParams(m))).toMatchObject({ model: 'gpt-6.3-astra', max_output_tokens: 16000, reasoning: { effort: 'medium' } });
    });

    it.each(['gpt-5.2', 'gpt-6.3-astra', 'gpt-4o'])('%s: no limit, no field', (name) => {
      const m = limited(name);
      expect(completionsParams(m).max_completion_tokens).toBeUndefined();
      expect(completionsParams(m).max_tokens).toBeUndefined();
      expect(responsesParams(m).max_output_tokens).toBeUndefined();
    });

    it('Azure: the name the API version takes; a reasoning model always gets the new one', () => {
      expect(completionsParams(limited('my-deployment', 16000, '2024-12-01-preview')).max_completion_tokens).toBe(16000);
      const old = completionsParams(limited('my-deployment', 16000, '2024-02-01'));
      expect(old.max_tokens).toBe(16000);
      expect(old.max_completion_tokens).toBeUndefined();
      expect(completionsParams(limited('gpt-5.2', 16000, '2024-02-01')).max_completion_tokens).toBe(16000);
    });

    it('a streamed Responses reply cut at the limit keeps its reason and usage', async () => {
      const m = limited('gpt-5.2', 16000);
      const response = {
        id: 'r', model: 'gpt-5.2', status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' },
        usage: { input_tokens: 5, output_tokens: 16000, total_tokens: 16005 },
        text: { format: { type: 'json_schema' } },
      };
      m.responses._getClientOptions = () => ({});
      m.responses.client = {
        responses: {
          create: async () =>
            (async function* () {
              yield { type: 'response.output_text.delta', delta: '{"a":', content_index: 0 };
              yield { type: 'response.incomplete', response };
            })(),
        },
      };
      let last: any;
      for await (const chunk of m.responses._streamResponseChunks([new HumanMessage('q')], {})) last = last ? last.concat(chunk) : chunk;
      expect(outputLimitReached(last.message)).toBe(true);
      expect(last.message.usage_metadata.output_tokens).toBe(16000);
    });
  });
});

/**
 * #848: what a model bound to a function tool puts on the wire. The client's
 * `fetch` is replaced, so the address and the body are the ones the installed
 * `@langchain/openai` and `openai` packages really send.
 */
describe('createOpenAiChatModel for function tools', () => {
  const getConcept = new DynamicStructuredTool({
    name: 'get_concept',
    description: 'Read one concept',
    schema: z.object({ name: z.string() }),
    func: async () => 'x',
    // Erased config, as in concept-tools.ts: the inferred type is too deep for the compiler
  } as never) as unknown as StructuredToolInterface;

  const RESPONSES_REPLY = {
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'gpt-6.3-astra',
    status: 'completed',
    output: [
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
      { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'get_concept', arguments: '{"name":"Order"}', status: 'completed' },
      { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'get_concept', arguments: '{"name":"Store"}', status: 'completed' },
    ],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  };
  const CHAT_REPLY = {
    id: 'chatcmpl_1',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-6.3-astra',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ready' } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };

  /** A reply with text only, also what a structured reply is read from. */
  const TEXT = '{"name":"Order"}';
  const TEXT_REPLY = {
    ...RESPONSES_REPLY,
    output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: TEXT, annotations: [] }] }],
  };

  const sse = (events: unknown[]) =>
    new Response(events.map((e: any) => `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });

  function replyTo(url: string, body: any): Response {
    const responses = url.includes('/responses');
    if (body.stream) {
      return responses
        ? sse([
            { type: 'response.output_text.delta', delta: TEXT, content_index: 0, output_index: 0 },
            // As the API does: the completed response repeats the asked text format
            { type: 'response.completed', response: { ...TEXT_REPLY, text: body.text } },
          ])
        : sse([{ ...CHAT_REPLY, object: 'chat.completion.chunk', choices: [{ index: 0, finish_reason: 'stop', delta: { role: 'assistant', content: TEXT } }] }]);
    }
    const functionCalls = body.tools?.some((t: any) => t.type === 'function');
    const chat = body.response_format
      ? { ...CHAT_REPLY, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: TEXT } }] }
      : CHAT_REPLY;
    const reply = responses ? (functionCalls ? RESPONSES_REPLY : TEXT_REPLY) : chat;
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  }

  function client(options: { model: string; toolCalling?: ToolCallingMode; level?: string; azureVersion?: string; reasoningSummary?: boolean }) {
    const requests: Array<{ url: string; body: any }> = [];
    const fetch = async (url: any, init: any) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      return replyTo(String(url), requests[requests.length - 1].body);
    };
    const azure = options.azureVersion
      ? { endpoint: 'https://example.openai.azure.com', deployment: 'prod', apiVersion: options.azureVersion }
      : null;
    const fields: Record<string, any> = {
      apiKey: 'sk-test',
      maxRetries: 0,
      ...(azure ? {} : { modelName: options.model }),
      configuration: azure
        ? {
            baseURL: `${azure.endpoint}/openai/deployments/${azure.deployment}`,
            defaultQuery: { 'api-version': azure.apiVersion },
            defaultHeaders: { 'api-key': 'sk-test' },
            fetch,
          }
        : { fetch },
    };
    const { model } = createOpenAiChatModel({
      fields,
      capabilityModel: options.model,
      reasoningLevel: options.level,
      reasoningSummary: options.reasoningSummary,
      toolCalling: options.toolCalling,
      ...(azure ? { responsesFields: azureResponsesFields(fields, azure) } : {}),
    });
    return { model, bound: model.bindTools([getConcept]), requests };
  }

  const start = [new SystemMessage('scope'), new HumanMessage('question')];

  it('sends the tools and the effort together through the Responses API, storing nothing', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'reasoning' });
    const reply = (await bound.invoke(start)) as AIMessage;

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://api.openai.com/v1/responses');
    expect(requests[0].body).toMatchObject({
      model: 'gpt-6.3-astra',
      reasoning: { effort: 'medium' },
      tools: [{ type: 'function', name: 'get_concept', parameters: { type: 'object', required: ['name'] } }],
      store: false,
      include: ['reasoning.encrypted_content'],
    });
    expect(requests[0].body.reasoning_effort).toBeUndefined();
    expect(reply.tool_calls?.map((c) => [c.id, c.args])).toEqual([
      ['call_1', { name: 'Order' }],
      ['call_2', { name: 'Store' }],
    ]);
  });

  it('sends the calls, their results and the encrypted reasoning back on the next turn, without stored item ids', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'reasoning' });
    const reply = (await bound.invoke(start)) as AIMessage;
    await bound.invoke([
      ...start,
      reply,
      new ToolMessage({ content: 'An order', tool_call_id: 'call_1', name: 'get_concept' }),
      new ToolMessage({ content: 'A store', tool_call_id: 'call_2', name: 'get_concept' }),
    ]);

    expect(requests[1].url).toBe('https://api.openai.com/v1/responses');
    expect(requests[1].body.input).toEqual([
      { type: 'message', role: 'system', content: 'scope' },
      { type: 'message', role: 'user', content: 'question' },
      { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
      { type: 'function_call', name: 'get_concept', arguments: '{"name":"Order"}', call_id: 'call_1' },
      { type: 'function_call', name: 'get_concept', arguments: '{"name":"Store"}', call_id: 'call_2' },
      { type: 'function_call_output', call_id: 'call_1', output: 'An order' },
      { type: 'function_call_output', call_id: 'call_2', output: 'A store' },
    ]);
  });

  it('keeps Chat Completions for a model that takes no effort', async () => {
    const { bound, requests } = client({ model: 'gpt-4o', level: 'medium', toolCalling: 'reasoning' });
    await bound.invoke(start);
    expect(requests[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(requests[0].body.tools).toHaveLength(1);
    expect(requests[0].body.reasoning_effort).toBeUndefined();
  });

  it('falls back to Chat Completions with effort none, also with reasoning summaries on', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'no_reasoning', reasoningSummary: true });
    await bound.invoke(start);
    expect(requests[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(requests[0].body.reasoning_effort).toBe('none');
    expect(requests[0].body.tools).toHaveLength(1);
  });

  it('uses the Responses address of Azure OpenAI, with the deployment as model', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'reasoning', azureVersion: '2025-04-01-preview' });
    await bound.invoke(start);
    expect(requests[0].url).toBe('https://example.openai.azure.com/openai/responses?api-version=2025-04-01-preview');
    expect(requests[0].body).toMatchObject({ model: 'prod', reasoning: { effort: 'medium' }, tools: [{ name: 'get_concept' }] });
  });

  it('keeps the deployment address of Azure OpenAI for the fallback', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'no_reasoning', azureVersion: '2025-04-01-preview' });
    await bound.invoke(start);
    expect(requests[0].url).toBe('https://example.openai.azure.com/openai/deployments/prod/chat/completions?api-version=2025-04-01-preview');
    expect(requests[0].body.reasoning_effort).toBe('none');
  });

  // #1560: no OpenAI or Azure OpenAI call leaves a stored response at the provider
  type Options = Parameters<typeof client>[0];
  type Model = ReturnType<typeof client>['model'];
  type Call = 'invoke' | 'stream';
  const question = [new HumanMessage('q')];

  const plain = (m: Model) => m;
  const webSearch = (m: Model) => m.bindTools([tools.webSearch()]);
  // Erased schema type, as for getConcept above
  const structured = (m: Model) => m.withStructuredOutput(z.object({ name: z.string() }) as never);

  async function send(options: Options, wrap: (m: Model) => any, call: Call) {
    const { model, requests } = client(options);
    const runnable = wrap(model);
    if (call === 'invoke') await runnable.invoke(question);
    else for await (const _chunk of await runnable.stream(question)) void _chunk;
    expect(requests).toHaveLength(1);
    return requests[0];
  }

  const summary: Options = { model: 'gpt-6.3-astra', level: 'medium', reasoningSummary: true };

  it.each(
    (
      [
        ['a reasoning summary', summary, plain],
        ['web search with an effort', { model: 'gpt-6.3-astra', level: 'medium' }, webSearch],
        ['web search without an effort', { model: 'gpt-4o' }, webSearch],
        ['a reasoning summary and web search', summary, webSearch],
        ['a reasoning summary and a structured reply', summary, structured],
        ['a model name the library sends there itself', { model: 'gpt-5.2-codex' }, plain],
      ] as Array<[string, Options, (m: Model) => any]>
    ).flatMap(([name, options, wrap]) => (['invoke', 'stream'] as Call[]).map((call) => [name, call, options, wrap] as const)),
  )('stores nothing on the Responses API: %s (%s)', async (_name, call, options, wrap) => {
    const request = await send(options, wrap, call);
    expect(request.url).toBe('https://api.openai.com/v1/responses');
    expect(request.body.store).toBe(false);
    expect(request.body).not.toHaveProperty('include');
  });

  // The whole body, so that a field the factory adds to Chat Completions shows up
  const base = { messages: [{ role: 'user', content: 'q' }], stream: false };
  const gpt4o = { ...base, model: 'gpt-4o', temperature: 0 };
  const nameSchema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
    additionalProperties: false,
  };

  it.each([
    ['plain', { model: 'gpt-4o' }, plain, 'invoke', gpt4o],
    ['streamed', { model: 'gpt-4o' }, plain, 'stream', { ...gpt4o, stream: true, stream_options: { include_usage: true } }],
    ['with an effort', { model: 'gpt-6.3-astra', level: 'high' }, plain, 'invoke', { ...base, model: 'gpt-6.3-astra', reasoning_effort: 'high' }],
    [
      'structured',
      { model: 'gpt-4o' },
      structured,
      'invoke',
      { ...gpt4o, response_format: { type: 'json_schema', json_schema: { name: 'extract', strict: true, schema: nameSchema } } },
    ],
  ] as Array<[string, Options, (m: Model) => any, Call, object]>)('leaves a Chat Completions body as it was: %s', async (_name, options, wrap, call, expected) => {
    const request = await send(options, wrap, call);
    expect(request.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request.body).toEqual(expected);
  });

  it('leaves the body of the fallback without reasoning as it was', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'no_reasoning' });
    await bound.invoke(question);
    expect(requests[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(requests[0].body).toEqual({
      ...base,
      model: 'gpt-6.3-astra',
      reasoning_effort: 'none',
      tools: [{ type: 'function', function: { name: 'get_concept', description: 'Read one concept', parameters: nameSchema } }],
    });
  });

  it('sends no store in an Azure OpenAI Chat Completions call', async () => {
    const request = await send({ model: 'gpt-6.3-astra', level: 'medium', azureVersion: '2025-03-01-preview' }, plain, 'invoke');
    expect(request.url).toContain('/openai/deployments/prod/chat/completions');
    expect(request.body).not.toHaveProperty('store');
  });

  it('stores nothing for function tools on the first Azure OpenAI version with the Responses API', async () => {
    const { bound, requests } = client({ model: 'gpt-6.3-astra', level: 'medium', toolCalling: 'reasoning', azureVersion: '2025-03-01-preview' });
    await bound.invoke(question);
    expect(requests[0].url).toBe('https://example.openai.azure.com/openai/responses?api-version=2025-03-01-preview');
    expect(requests[0].body).toMatchObject({ store: false, include: ['reasoning.encrypted_content'] });
  });

  it.each([
    ['2024-02-01', false],
    ['2025-02-01-preview', false],
    ['2025-03-01-preview', true],
    ['2025-04-01-preview', true],
    ['preview', false],
    [undefined, false],
  ])('Azure API version %s has the Responses API: %s', (version, expected) => {
    expect(azureSupportsResponsesApi(version)).toBe(expected);
  });
});

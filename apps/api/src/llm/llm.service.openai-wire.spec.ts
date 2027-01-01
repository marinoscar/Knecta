/**
 * #1562: the address and the whole body of each call of the models LlmService
 * builds, with the switches `llm.openaiResponsesApi.enabled` and
 * `llm.azureOpenaiResponsesApi.enabled` (#1563) on and off. The
 * installed clients run as they are, against a fake `fetch` (a local server for
 * a model server of one's own), which refuses every request after recording it.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tools as openAiTools } from '@langchain/openai';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { json, responseObject, sse, textDelta } from '../../test/helpers/openai-wire';
import { LlmService, type LlmModelConfig } from './llm.service';
import { DEFAULT_MODELS } from './types/provider-config.types';

type Sent = { url: string; body: any };

const TOOL = { type: 'function' as const, function: { name: 'look', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] } } };
const Shape = z.object({ a: z.string() });
const drain = async (stream: AsyncIterable<unknown>) => {
  for await (const chunk of stream) void chunk;
};
const structured = (m: any) => m.withStructuredOutput(Shape, { name: 'x', includeRaw: true });

const CALLS = {
  plain: (m: any) => m.invoke([new SystemMessage('s'), new HumanMessage('q')]),
  stream: async (m: any) => drain(await m.stream('q')),
  structured: (m: any) => structured(m).invoke('q'),
  structuredStream: async (m: any) => drain(await structured(m).stream('q')),
  tools: (m: any) => m.bindTools([TOOL]).invoke('q'),
  toolsStream: async (m: any) => drain(await m.bindTools([TOOL]).stream('q')),
  web: (m: any) => m.bindTools([openAiTools.webSearch()]).invoke('q'),
  webStream: async (m: any) => drain(await m.bindTools([openAiTools.webSearch()]).stream('q')),
};
type CallName = keyof typeof CALLS;

// The pieces the expected bodies are made of, written out as the provider reads them
const USER = { role: 'user', content: 'q' };
const INPUT = [{ type: 'message', role: 'user', content: 'q' }];
const SCHEMA = { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false };
const PARAMETERS = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
const CHAT_TOOLS = [{ type: 'function', function: { name: 'look', description: 'd', parameters: PARAMETERS } }];
const responsesTools = (strict: boolean | null) => [{ type: 'function', name: 'look', description: 'd', parameters: PARAMETERS, strict }];
const CHAT_FORMAT = { type: 'json_schema', json_schema: { name: 'x', strict: true, schema: SCHEMA } };
const WEB = [{ type: 'web_search' }];
const STREAMED = { stream: true, stream_options: { include_usage: true } };
const EXTRACT = {
  tools: [{ type: 'function', function: { name: 'x', parameters: SCHEMA } }],
  tool_choice: { type: 'function', function: { name: 'x' } },
};

let sent: Sent[] = [];
const realFetch = globalThis.fetch;
const realBaseUrl = process.env.OPENAI_BASE_URL;
let server: Server;
let serverUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (part) => (raw += part));
    req.on('end', () => {
      sent.push({ url: `${serverUrl}${req.url}`, body: JSON.parse(raw) });
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"stub"}}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  sent = [];
  delete process.env.OPENAI_BASE_URL;
  globalThis.fetch = (async (url: any, init: any) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return json({ error: { message: 'stub' } }, 400);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
  else process.env.OPENAI_BASE_URL = realBaseUrl;
});

const ENVIRONMENT: Record<string, string> = {
  'llm.openai.apiKey': 'k',
  'llm.openai.model': 'gpt-5.2',
  'llm.azure.apiKey': 'k',
  'llm.azure.endpoint': 'https://env.openai.azure.com',
  'llm.azure.deployment': 'gpt-5.2',
  'llm.azure.apiVersion': '2025-04-01-preview',
};

/** `saved` null: the provider of the environment. `enabled` undefined: a service without settings, so the default. */
function service(saved: Record<string, unknown> | null, type: string, enabled: boolean | undefined, azure = enabled, environment: Record<string, string | undefined> = ENVIRONMENT) {
  return new LlmService(
    { get: (key: string) => (saved ? undefined : environment[key]) } as any,
    { getDecryptedConfig: async () => saved, getDefaultProviderType: async () => type, getModelFacts: async () => [] } as any,
    undefined,
    enabled === undefined ? undefined : ({ getLlmSettings: async () => ({ openaiResponsesApi: { enabled }, azureOpenaiResponsesApi: { enabled: azure } }) } as any),
  );
}

const CLIENT = { maxRetries: 0, maxOutputTokens: 16_000 };
const CONFIG: LlmModelConfig = { temperature: 0.2, reasoningLevel: 'low' };

/** The one request a call sends; the call ends with the refusal of the fake. */
async function request(call: Promise<unknown>): Promise<Sent> {
  sent = [];
  await expect(call).rejects.toThrow();
  expect(sent).toHaveLength(1);
  return sent[0];
}

const chatModel = (llm: LlmService, type: string, config: LlmModelConfig = CONFIG) => llm.getChatModel(type, config, CLIENT);
const toolClient = (llm: LlmService, type: string) => llm.getToolCallingModel(type, CONFIG, 'research_scope', CLIENT);
const send = async (llm: LlmService, type: string, name: CallName, config?: LlmModelConfig) =>
  request(CALLS[name](await chatModel(llm, type, config)));

const RESPONSES = 'https://api.openai.com/v1/responses';
const CHAT = 'https://api.openai.com/v1/chat/completions';
const OPENAI = { apiKey: 'k', model: 'gpt-5.2' };

describe.each([
  ['a saved OpenAI provider', OPENAI],
  ['the OpenAI provider of the environment', null],
])('%s with the switch on', (_name, saved) => {
  const base = { model: 'gpt-5.2', store: false, max_output_tokens: 16_000, reasoning: { effort: 'low' } };
  const format = { type: 'json_schema', name: 'x', strict: true, schema: SCHEMA };
  const EXPECTED: Record<CallName, object> = {
    plain: { ...base, stream: false, text: {}, input: [{ type: 'message', role: 'developer', content: 's' }, ...INPUT] },
    stream: { ...base, stream: true, text: {}, input: INPUT },
    structured: { ...base, stream: false, text: { format }, input: INPUT },
    structuredStream: { ...base, stream: true, text: { format }, input: INPUT },
    tools: { ...base, stream: false, text: {}, input: INPUT, tools: responsesTools(false) },
    toolsStream: { ...base, stream: true, text: {}, input: INPUT, tools: responsesTools(false) },
    web: { ...base, stream: false, text: {}, input: INPUT, tools: WEB },
    webStream: { ...base, stream: true, text: {}, input: INPUT, tools: WEB },
  };

  it.each(Object.keys(CALLS) as CallName[])('%s goes to the Responses API, storing nothing', async (name) => {
    expect(await send(service(saved, 'openai', true), 'openai', name)).toStrictEqual({ url: RESPONSES, body: EXPECTED[name] });
  });

  it.each(['tools', 'toolsStream'] as const)('the client for function tools asks for the encrypted reasoning, and only it (%s)', async (name) => {
    const { model } = await toolClient(service(saved, 'openai', true), 'openai');
    expect(await request(CALLS[name](model))).toStrictEqual({
      url: RESPONSES,
      body: { ...EXPECTED[name], include: ['reasoning.encrypted_content'] },
    });
  });

  it('the default, without a settings service, is on', async () => {
    expect((await send(service(saved, 'openai', undefined), 'openai', 'plain')).url).toBe(RESPONSES);
  });
});

describe('with the switch on', () => {
  it('a strict flag the caller states is sent as stated', async () => {
    const model: any = await chatModel(service(OPENAI, 'openai', true), 'openai');
    const { body } = await request(model.bindTools([TOOL], { strict: true }).invoke('q'));
    expect(body.tools[0].strict).toBe(true);
  });

  it('a model without an effort sends its temperature and no include, also in the client for function tools', async () => {
    const llm = service({ apiKey: 'k', model: 'gpt-4o' }, 'openai', true);
    const { model, withoutReasoning } = await llm.getToolCallingModel('openai', { temperature: 0.2 }, 'research_scope', CLIENT);
    expect(withoutReasoning).toBeNull();
    expect(await request(CALLS.tools(model))).toStrictEqual({
      url: RESPONSES,
      body: { model: 'gpt-4o', temperature: 0.2, store: false, max_output_tokens: 16_000, stream: false, text: {}, input: INPUT, tools: responsesTools(false) },
    });
  });

  it('a loop of two turns sends the calls, their results and the encrypted reasoning back, without item ids', async () => {
    const reply = responseObject(null, {
      output: [
        { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
        { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'look', arguments: '{"a":"1"}', status: 'completed' },
        { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'look', arguments: '{"a":"2"}', status: 'completed' },
      ],
    });
    globalThis.fetch = (async (url: any, init: any) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return json(reply);
    }) as typeof fetch;
    const { model } = await toolClient(service(OPENAI, 'openai', true), 'openai');
    const bound: any = model.bindTools!([TOOL]);
    const start = [new SystemMessage('s'), new HumanMessage('q')];

    const first: AIMessage = await bound.invoke(start);
    expect(first.tool_calls?.map((c) => [c.id, c.args])).toEqual([['call_1', { a: '1' }], ['call_2', { a: '2' }]]);
    await bound.invoke([
      ...start,
      first,
      new ToolMessage({ content: 'one', tool_call_id: 'call_1', name: 'look' }),
      new ToolMessage({ content: 'two', tool_call_id: 'call_2', name: 'look' }),
    ]);

    expect(sent.map((s) => s.url)).toEqual([RESPONSES, RESPONSES]);
    expect(sent[1].body).toStrictEqual({
      model: 'gpt-5.2',
      store: false,
      stream: false,
      text: {},
      max_output_tokens: 16_000,
      reasoning: { effort: 'low' },
      include: ['reasoning.encrypted_content'],
      tools: responsesTools(false),
      input: [
        { type: 'message', role: 'developer', content: 's' },
        { type: 'message', role: 'user', content: 'q' },
        { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' },
        { type: 'function_call', name: 'look', arguments: '{"a":"1"}', call_id: 'call_1' },
        { type: 'function_call', name: 'look', arguments: '{"a":"2"}', call_id: 'call_2' },
        { type: 'function_call_output', call_id: 'call_1', output: 'one' },
        { type: 'function_call_output', call_id: 'call_2', output: 'two' },
      ],
    });
  });
});

describe('calls that stay on Chat Completions with the switch on', () => {
  const chatBase = { model: 'gpt-5.2', max_completion_tokens: 16_000 };

  it.each(['tools', 'toolsStream'] as const)('the fallback without reasoning, as before (%s)', async (name) => {
    const { withoutReasoning } = await toolClient(service(OPENAI, 'openai', true), 'openai');
    expect(await request(CALLS[name](withoutReasoning!))).toStrictEqual({
      url: CHAT,
      body: { ...chatBase, reasoning_effort: 'none', messages: [USER], tools: CHAT_TOOLS, ...(name === 'tools' ? { stream: false } : STREAMED) },
    });
  });

  it.each([
    'gpt-4o-search-preview',
    'gpt-4o-search-preview-2025-03-11',
    'gpt-4o-mini-search-preview',
    'gpt-4o-mini-search-preview-2025-03-11',
    'gpt-5-search-api',
    'gpt-5-search-api-2025-10-14',
  ])('%s has no Responses API, saved or of the environment', async (name) => {
    for (const saved of [{ apiKey: 'k', model: name }, null]) {
      for (const call of ['plain', 'stream'] as const) {
        const { url } = await send(service(saved, 'openai', true), 'openai', call, { model: name });
        expect(url).toBe(CHAT);
      }
    }
  });

  it.each(['gpt-4o', 'gpt-4o-mini', 'gpt-5-search', 'gpt-4o-search-previews'])('%s is not taken for a search model', async (name) => {
    expect((await send(service({ apiKey: 'k', model: name }, 'openai', true), 'openai', 'plain')).url).toBe(RESPONSES);
  });

  describe('OPENAI_BASE_URL', () => {
    it.each(['https://gw.example/v1', 'https://api.openai.com.evil.example/v1', 'https://notopenai.com/v1'])(
      'a gateway (%s) keeps the environment provider on Chat Completions',
      async (address) => {
        process.env.OPENAI_BASE_URL = address;
        const llm = service(null, 'openai', true);
        for (const call of ['plain', 'stream', 'structured', 'tools'] as const) {
          expect((await send(llm, 'openai', call)).url).toBe(`${address}/chat/completions`);
        }
      },
    );

    it.each(['https://eu.api.openai.com/v1', 'https://api.openai.com/v1', '  '])('OpenAI (%j) goes to /responses', async (address) => {
      process.env.OPENAI_BASE_URL = address;
      const { url } = await send(service(null, 'openai', true), 'openai', 'plain');
      expect(url).toBe(`${address.trim() || 'https://api.openai.com/v1'}/responses`);
    });

    it('an address that cannot be read counts as a gateway', async () => {
      process.env.OPENAI_BASE_URL = 'not an address';
      expect(((await chatModel(service(null, 'openai', true), 'openai')) as any).useResponsesApi).toBe(false);
    });

    it('a saved provider does not read it', async () => {
      process.env.OPENAI_BASE_URL = 'https://gw.example/v1';
      expect((await send(service(OPENAI, 'openai', true), 'openai', 'plain')).url).toBe(RESPONSES);
    });
  });
});

// #1573: the default model takes function tools on the Responses API only
describe.each([true, false])('the default model, with the switch %s', (enabled) => {
  const name = DEFAULT_MODELS.openai;
  const environment = { 'llm.openai.apiKey': 'k' };

  it.each([
    ['saved without a model', { apiKey: 'k' }],
    ['of the environment without a model', null],
  ])('%s: function tools and the provider test use the Responses API', async (_kind, saved) => {
    const llm = service(saved, 'openai', enabled, enabled, environment);
    const { model } = await llm.getToolCallingModel('openai', undefined, 'research_scope', CLIENT);
    const tools = await request(CALLS.tools(model));
    expect(tools.url).toBe(RESPONSES);
    expect(tools.body).toMatchObject({ model: name, reasoning: { effort: 'medium' }, tools: [{ type: 'function', name: 'look' }] });
    expect(tools.body).not.toHaveProperty('temperature');
  });

  it('a structured reply is asked for with a JSON schema, not with a tool', async () => {
    const { url, body } = await send(service({ apiKey: 'k' }, 'openai', enabled), 'openai', 'structured', {});
    expect(url).toBe(enabled ? RESPONSES : CHAT);
    expect((enabled ? body.text.format : body.response_format).type).toBe('json_schema');
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('temperature');
  });
});

/** As on main before #1562, field by field. */
describe.each([
  ['a saved OpenAI provider', OPENAI],
  ['the OpenAI provider of the environment', null],
])('%s with the switch off', (_name, saved) => {
  const base = { model: 'gpt-5.2', reasoning_effort: 'low', max_completion_tokens: 16_000 };
  const EXPECTED: Array<[CallName, object]> = [
    ['plain', { ...base, stream: false, messages: [{ role: 'developer', content: 's' }, USER] }],
    ['stream', { ...base, ...STREAMED, messages: [USER] }],
    ['structured', { ...base, stream: false, messages: [USER], response_format: CHAT_FORMAT }],
    ['structuredStream', { ...base, ...STREAMED, messages: [USER], response_format: CHAT_FORMAT }],
    ['tools', { ...base, stream: false, messages: [USER], tools: CHAT_TOOLS }],
    ['toolsStream', { ...base, ...STREAMED, messages: [USER], tools: CHAT_TOOLS }],
  ];

  it.each(EXPECTED)('%s goes to Chat Completions', async (name, body) => {
    expect(await send(service(saved, 'openai', false), 'openai', name)).toStrictEqual({ url: CHAT, body });
  });

  const responses = { model: 'gpt-5.2', store: false, max_output_tokens: 16_000, reasoning: { effort: 'low' }, text: {}, input: INPUT };

  it.each(['web', 'webStream'] as const)('%s used the Responses API before, and still does', async (name) => {
    expect(await send(service(saved, 'openai', false), 'openai', name)).toStrictEqual({
      url: RESPONSES,
      body: { ...responses, stream: name === 'webStream', tools: WEB },
    });
  });

  it('the client for function tools used the Responses API before, its tools without a strict flag', async () => {
    const { model } = await toolClient(service(saved, 'openai', false), 'openai');
    expect(await request(CALLS.tools(model))).toStrictEqual({
      url: RESPONSES,
      body: { ...responses, stream: false, include: ['reasoning.encrypted_content'], tools: responsesTools(null) },
    });
  });
});

describe('the other providers, and Azure OpenAI with its own switch off, send the same with the switch on and off, and without settings (#1562, #1563)', () => {
  const CALLED = ['plain', 'stream', 'structured', 'structuredStream', 'tools'] as const;
  const MESSAGES = [{ role: 'system', content: 's' }, USER];

  /** The five calls of one client on Chat Completions; `extra` is what every body of the provider holds. */
  const chat = (url: string, extra: object, structuredFields: object): Record<(typeof CALLED)[number], Sent> => ({
    plain: { url, body: { ...extra, stream: false, messages: MESSAGES } },
    stream: { url, body: { ...extra, ...STREAMED, messages: [USER] } },
    structured: { url, body: { ...extra, stream: false, messages: [USER], ...structuredFields } },
    structuredStream: { url, body: { ...extra, ...STREAMED, messages: [USER], ...structuredFields } },
    tools: { url, body: { ...extra, stream: false, messages: [USER], tools: CHAT_TOOLS } },
  });

  const toolResponses = (url: string, model: string): Sent => ({
    url,
    body: { model, store: false, stream: false, text: {}, input: INPUT, max_output_tokens: 16_000, reasoning: { effort: 'low' }, include: ['reasoning.encrypted_content'], tools: responsesTools(null) },
  });
  const azureChat = (endpoint: string, deployment: string, version: string) => `${endpoint}/openai/deployments/${deployment}/chat/completions?api-version=${version}`;

  const NEW = azureChat('https://x.openai.azure.com', 'prod', '2025-04-01-preview');
  const OLD = azureChat('https://x.openai.azure.com', 'prod', '2024-02-01');
  const ENV = azureChat('https://env.openai.azure.com', 'gpt-5.2', '2025-04-01-preview');
  // The deployment is in the address; the client names its own default model, which Azure does not read
  const azureReasoning = { model: 'gpt-3.5-turbo', reasoning_effort: 'low', max_completion_tokens: 16_000 };
  const azureOld = { model: 'gpt-3.5-turbo', temperature: 0.2, max_tokens: 16_000 };
  const azureConfig = (apiVersion: string, model: string) => ({ apiKey: 'k', endpoint: 'https://x.openai.azure.com', deployment: 'prod', model, apiVersion });

  const PROVIDERS: Array<[string, string, () => Record<string, unknown> | null, () => Record<string, Sent>]> = [
    [
      'Azure OpenAI',
      'azure_openai',
      () => azureConfig('2025-04-01-preview', 'gpt-5.2'),
      () => ({
        ...chat(NEW, azureReasoning, EXTRACT),
        toolClient: toolResponses('https://x.openai.azure.com/openai/responses?api-version=2025-04-01-preview', 'prod'),
        noReasoning: { url: NEW, body: { ...azureReasoning, reasoning_effort: 'none', stream: false, messages: [USER], tools: CHAT_TOOLS } },
      }),
    ],
    [
      'Azure OpenAI on an API version without the Responses API',
      'azure_openai',
      () => azureConfig('2024-02-01', 'gpt-4o'),
      () => ({ ...chat(OLD, azureOld, EXTRACT), toolClient: chat(OLD, azureOld, EXTRACT).tools }),
    ],
    [
      'Azure OpenAI of the environment',
      'azure',
      () => null,
      () => ({
        ...chat(ENV, azureReasoning, EXTRACT),
        toolClient: toolResponses('https://env.openai.azure.com/openai/responses?api-version=2025-04-01-preview', 'gpt-5.2'),
      }),
    ],
    [
      'Snowflake Cortex',
      'snowflake_cortex',
      () => ({ account: 'a', pat: 'k', model: 'mistral-large' }),
      () => {
        const calls = chat(
          'https://a.snowflakecomputing.com/api/v2/cortex/v1/chat/completions',
          { model: 'mistral-large', temperature: 0.2, max_completion_tokens: 16_000 },
          { response_format: CHAT_FORMAT },
        );
        return { ...calls, toolClient: calls.tools };
      },
    ],
    [
      'Databricks',
      'databricks',
      () => ({ host: 'h.example', token: 'k', endpoint: 'e' }),
      () => {
        const calls = chat('https://h.example/serving-endpoints/chat/completions', { model: 'e', temperature: 0.2, max_tokens: 16_000 }, { response_format: CHAT_FORMAT });
        return { ...calls, toolClient: calls.tools };
      },
    ],
    [
      'a model server of one’s own',
      'openai_compatible',
      () => ({ baseUrl: `${serverUrl}/v1`, apiKey: 'k', model: 'm' }),
      () => {
        const calls = chat(`${serverUrl}/v1/chat/completions`, { model: 'm', temperature: 0.2, max_tokens: 16_000 }, { response_format: CHAT_FORMAT });
        return { ...calls, toolClient: calls.tools };
      },
    ],
  ];

  describe.each(PROVIDERS)('%s', (_name, type, saved, expected) => {
    // undefined: no settings service, so the default
    it.each([true, false, undefined])('switch %s', async (enabled) => {
      const llm = service(saved(), type, enabled, type.startsWith('azure') ? false : enabled);
      const wanted = expected();
      const got: Record<string, Sent> = {};
      for (const name of CALLED) got[name] = await send(llm, type, name);
      const { model, withoutReasoning } = await toolClient(llm, type);
      got.toolClient = await request(CALLS.tools(model));
      if (wanted.noReasoning) got.noReasoning = await request(CALLS.tools(withoutReasoning!));
      expect(got).toStrictEqual(wanted);
    });
  });
});

/** #1563: every chat call goes to the v1 address, whatever API version is saved. */
describe('Azure OpenAI with its switch on', () => {
  const SAVED = { apiKey: 'k', endpoint: 'https://x.openai.azure.com', deployment: 'prod', model: 'gpt-5.2' };
  const version = (apiVersion?: string) => ({ ...ENVIRONMENT, 'llm.azure.deployment': 'gpt-5.2', 'llm.azure.apiVersion': apiVersion });
  const V1 = 'https://x.openai.azure.com/openai/v1/responses';
  const ENV_V1 = 'https://env.openai.azure.com/openai/v1/responses';

  describe.each([
    ['saved, no API version', V1, 'prod', () => service(SAVED, 'azure_openai', false, true)],
    ['saved, 2024-02-01', V1, 'prod', () => service({ ...SAVED, apiVersion: '2024-02-01' }, 'azure_openai', false, true)],
    ['saved, 2025-03-01-preview', V1, 'prod', () => service({ ...SAVED, apiVersion: '2025-03-01-preview' }, 'azure_openai', false, true)],
    ['environment, no API version', ENV_V1, 'gpt-5.2', () => service(null, 'azure_openai', false, true, version())],
    ['environment, 2024-02-01', ENV_V1, 'gpt-5.2', () => service(null, 'azure_openai', false, true, version('2024-02-01'))],
    ['environment, 2025-03-01-preview', ENV_V1, 'gpt-5.2', () => service(null, 'azure_openai', false, true, version('2025-03-01-preview'))],
  ])('%s', (_name, url, model, make) => {
    const base = { model, store: false, max_output_tokens: 16_000, reasoning: { effort: 'low' }, text: {} };
    // Named by the deployment, so the library writes `system` for `prod`
    const role = model === 'prod' ? 'system' : 'developer';
    const extract = { tools: [{ type: 'function', name: 'x', parameters: SCHEMA, strict: false }], tool_choice: { type: 'function', name: 'x' } };
    const EXPECTED: Record<CallName, object> = {
      plain: { ...base, stream: false, input: [{ type: 'message', role, content: 's' }, ...INPUT] },
      stream: { ...base, stream: true, input: INPUT },
      structured: { ...base, stream: false, input: INPUT, ...extract },
      structuredStream: { ...base, stream: true, input: INPUT, ...extract },
      tools: { ...base, stream: false, input: INPUT, tools: responsesTools(false) },
      toolsStream: { ...base, stream: true, input: INPUT, tools: responsesTools(false) },
      web: { ...base, stream: false, input: INPUT, tools: WEB },
      webStream: { ...base, stream: true, input: INPUT, tools: WEB },
    };

    it('every call, the two clients for function tools included', async () => {
      const llm = make();
      const got: Record<string, Sent> = {};
      for (const name of Object.keys(CALLS) as CallName[]) got[name] = await send(llm, 'azure_openai', name);
      const { model: withEffort, withoutReasoning } = await toolClient(llm, 'azure_openai');
      got.toolClient = await request(CALLS.tools(withEffort));
      got.noReasoning = await request(CALLS.tools(withoutReasoning!));

      const wanted: Record<string, object> = {
        ...EXPECTED,
        toolClient: { ...EXPECTED.tools, include: ['reasoning.encrypted_content'] },
        noReasoning: { ...EXPECTED.tools, reasoning: { effort: 'none' } },
      };
      expect(got).toStrictEqual(Object.fromEntries(Object.entries(wanted).map(([name, body]) => [name, { url, body }])));
    });
  });

  it('a reasoning summary is not requested', async () => {
    const model = await service(SAVED, 'azure_openai', true).getChatModel('azure_openai', CONFIG, { ...CLIENT, reasoningSummary: true });
    expect((await request(CALLS.plain(model))).body.reasoning).toEqual({ effort: 'low' });
  });

  it('a deployment with the name of a search model or of a gpt-4 goes there too', async () => {
    for (const deployment of ['gpt-4o-search-preview', 'gpt-4-prod']) {
      const llm = service({ ...SAVED, deployment }, 'azure_openai', true);
      for (const call of ['plain', 'structured', 'tools'] as const) {
        const { url, body } = await send(llm, 'azure_openai', call);
        expect([url, body.model]).toEqual([V1, deployment]);
      }
    }
  });

  it.each(['invoke', 'stream'] as const)('a structured reply is read from the forced function call (%s)', async (way) => {
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'x', arguments: '{"a":"1"}', status: 'completed' };
    const response = responseObject(null, { output: [call] });
    const events = [
      { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc_1', delta: '{"a":' },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc_1', delta: '"1"}' },
      { type: 'response.completed', response },
    ];
    globalThis.fetch = (async (_url: any, init: any) => (JSON.parse(init.body).stream ? sse(events) : json(response))) as typeof fetch;
    const model = structured(await service(SAVED, 'azure_openai', true).getChatModel('azure_openai', CONFIG, CLIENT));
    let reply: any;
    if (way === 'invoke') reply = await model.invoke('q');
    else for await (const part of await model.stream('q')) reply = { ...reply, ...part };
    expect(reply.parsed).toEqual({ a: '1' });
  });

  it('a stream that carries an error after status 200 ends with that error', async () => {
    globalThis.fetch = (async () => sse([textDelta('he'), { type: 'error', code: 'server_error', message: 'broke off' }])) as unknown as typeof fetch;
    const model = await chatModel(service(SAVED, 'azure_openai', true), 'azure_openai');
    await expect(CALLS.stream(model)).rejects.toMatchObject({ status: 500, code: 'server_error' });
  });
});

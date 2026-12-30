import { inspect } from 'node:util';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { LlmService } from '../llm.service';
import {
  PUBLIC_ENVIRONMENT,
  recordConnections,
  startModelServer,
  structuredReply,
  useEnvironment,
  type ModelServerStub,
  type StubReply,
  type StubRequest,
} from '../../../test/helpers/model-server.stub';

const KEY = 'own-server-key-1234';
const HEADER = 'own-header-value-5678';
const schema = z.object({ city: z.string(), people: z.number() });
const VALUE = { city: 'Austin', people: 3 };

describe('the chat client of a model server of one\'s own (#1389)', () => {
  let stub: ModelServerStub;
  let reply: (request: StubRequest) => StubReply;
  let connections: ReturnType<typeof recordConnections>;
  let restoreEnvironment: () => void;
  let printed: string[];

  beforeEach(async () => {
    reply = () => ({ text: 'Hello there' });
    stub = await startModelServer((request) => reply(request));
    connections = recordConnections();
    restoreEnvironment = useEnvironment(PUBLIC_ENVIRONMENT);
    printed = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...args) => void printed.push(inspect(args, { depth: 8 })));
    }
  });
  afterEach(async () => {
    connections.stop();
    restoreEnvironment();
    jest.restoreAllMocks();
    // In every case: one host, and no key or header value printed
    expect([...connections.hosts].filter((host) => host !== `127.0.0.1:${stub.port}`)).toEqual([]);
    expect(printed.join()).not.toMatch(new RegExp(`${KEY}|${HEADER}`));
    await stub.close();
  });

  const settings = (config: Record<string, unknown>) => ({ baseUrl: stub.baseUrl, apiKey: KEY, headers: { 'X-Team': HEADER }, model: 'local-model', ...config });
  /** `chat` first resolves the provider, as every caller does. */
  const service = (config: Record<string, unknown> = {}, maxRetries = 0) => {
    const provider = { id: 'p1', type: 'openai_compatible', config: settings(config) };
    const providers = {
      resolveProvider: async () => provider,
      getDecryptedConfig: async () => provider.config,
      getDefaultProviderInfo: async () => provider,
      getModelFacts: async () => [],
    };
    return new LlmService({ get: (key: string) => (key === 'llm.maxRetries' ? maxRetries : undefined) } as any, providers as any);
  };
  const chat = (config: Record<string, unknown> = {}, run: Record<string, unknown> = {}, client: Record<string, unknown> = {}, maxRetries = 0) =>
    service(config, maxRetries).getChatModel('openai_compatible', run, client);
  const build = (config: Record<string, unknown> = {}) => service(config).getChatModelFromConfig('openai_compatible', settings(config));
  const sent = () => stub.completions().at(-1)!;

  it('answers a plain question over Chat Completions', async () => {
    const answer = await build().invoke([new SystemMessage('Be brief'), new HumanMessage('Hi')]);
    expect(answer.content).toBe('Hello there');
    expect(answer.usage_metadata).toMatchObject({ input_tokens: 7, output_tokens: 3 });
    expect(sent().path).toBe('/v1/chat/completions');
    expect(sent().body).toMatchObject({ model: 'local-model', temperature: 0, messages: [{ role: 'system' }, { role: 'user' }] });
    expect(sent().headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'x-team': HEADER });
    expect([...connections.hosts]).toEqual([`127.0.0.1:${stub.port}`]);
  });

  it('streams', async () => {
    const parts: string[] = [];
    for await (const part of await build().stream('Hi')) parts.push(part.content as string);
    expect(parts.filter(Boolean)).toEqual(['Hello ', 'there']);
    expect(sent().body.stream).toBe(true);
  });

  it('sends no key when there is none', async () => {
    await build({ apiKey: undefined, headers: undefined }).invoke('Hi');
    expect(sent().headers.authorization).toBeUndefined();
    expect(JSON.stringify(sent())).not.toMatch(/sk-env|org-env|proj-env/);
  });

  it.each([
    ['json_schema', (body: any) => expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'place' } })],
    ['tool', (body: any) => expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'place' } })],
    [
      'json_object',
      (body: any) => {
        expect(body.response_format).toEqual({ type: 'json_object' });
        expect(body.tools).toBeUndefined();
        expect(body.messages.at(-1).content).toMatch(/JSON schema:\n.*"people"/s);
      },
    ],
  ] as const)('asks for a structured reply with %s, whole and streamed', async (way, check) => {
    reply = (request) => structuredReply(request, VALUE);
    // A name of a public model changes nothing
    for (const model of ['local-model', 'gpt-4', 'o1-mini', 'gpt-5-codex']) {
      const structured = build({ structuredOutput: way, model }).withStructuredOutput(schema, { name: 'place', includeRaw: true });
      await expect(structured.invoke('Where?')).resolves.toMatchObject({ parsed: VALUE });
      check(sent().body);
      let last: any;
      for await (const part of await structured.stream([new SystemMessage('s'), new HumanMessage('Where?')])) last = { ...last, ...part };
      expect(last.parsed).toEqual(VALUE);
      check(sent().body);
      expect(sent().body.messages[0].role).toBe('system');
    }
  });

  it('keeps the reply that is not in the structure', async () => {
    reply = () => ({ text: 'I would rather talk', finishReason: 'length' });
    const result: any = await build().withStructuredOutput(schema, { name: 'place', includeRaw: true }).invoke('Where?');
    expect(result.parsed).toBeNull();
    expect(result.raw.content).toBe('I would rather talk');
  });

  it('calls a tool', async () => {
    reply = () => ({ tool: { name: 'look_up', args: { q: 'a' } } });
    const tool = { type: 'function' as const, function: { name: 'look_up', description: 'd', parameters: { type: 'object', properties: { q: { type: 'string' } } } } };
    const answer: any = await (build() as any).bindTools([tool]).invoke('Hi');
    expect(answer.tool_calls).toEqual([expect.objectContaining({ name: 'look_up', args: { q: 'a' } })]);
    expect(sent().body.tools).toHaveLength(1);
  });

  it('sends the output limit under the configured name, and the effort only when told to', async () => {
    const limits = { maxOutputTokens: 500 };
    for (const model of ['local-model', 'gpt-5', 'o3']) {
      await (await chat({ model }, { reasoningLevel: 'high', temperature: 0.4 }, limits)).invoke('Hi');
      expect(sent().body).toMatchObject({ max_tokens: 500, temperature: 0.4 });
      expect(sent().body).not.toHaveProperty('max_completion_tokens');
      expect(sent().body).not.toHaveProperty('reasoning_effort');
      await (await chat({ model, maxTokensField: 'max_completion_tokens', sendsReasoningEffort: true }, { reasoningLevel: 'high' }, limits)).invoke('Hi');
      expect(sent().body).toMatchObject({ max_completion_tokens: 500, reasoning_effort: 'high' });
      expect(sent().body).not.toHaveProperty('max_tokens');
    }
  });

  it.each([
    ['a refused key', { status: 401, body: { error: { message: `bad key ${KEY}` } } }, 'key_refused', 1],
    ['an unknown model', { status: 404, body: {} }, 'not_found', 1],
    ['a refused request', { status: 400, body: { error: { message: `prompt SECRET` } } }, 'request_refused', 1],
    ['a redirect', { status: 302, headers: { location: 'https://public.example.com/' } }, 'redirect', 1],
    ['tools with an effort', { status: 400, body: { error: { message: 'tools and reasoning_effort cannot be combined' } } }, 'tools_with_effort', 1],
    ['a long prompt', { status: 400, body: { error: { message: 'maximum context length is 4096 tokens' } } }, 'prompt_too_long', 1],
    ['another service', { raw: '{"ok":true}', contentType: 'application/json' }, 'not_openai', 1],
    ['a server that fails', { status: 500, body: {} }, 'server_error', 3],
  ] as Array<[string, StubReply, string, number]>)('%s: says so, and tries again only when that can help', async (_name, answer, kind, attempts) => {
    reply = () => answer;
    const error: any = await (await chat({}, {}, {}, 2)).invoke('Hi').catch((e) => e);
    expect(error).toMatchObject({ kind });
    expect(inspect(error, { depth: 8 })).not.toMatch(new RegExp(`${KEY}|${HEADER}|SECRET`));
    expect(stub.completions()).toHaveLength(attempts);
  }, 20_000);

  it.each([
    ['an error in the stream', { streamError: { message: `out of memory ${KEY}` } }, 'failed_while_answering'],
    ['a connection that ends', { cutAfter: 'Hel' }, 'connection_lost'],
    ['no event at all', { raw: '', contentType: 'text/event-stream' }, 'not_openai'],
  ] as Array<[string, StubReply, string]>)('%s is never an answer that ends early', async (_name, answer, kind) => {
    reply = () => answer;
    const read = async () => {
      for await (const _part of await build().stream('Hi')) void _part;
    };
    const error: any = await read().catch((e) => e);
    expect(error).toMatchObject({ kind });
    expect(inspect(error, { depth: 8 })).not.toContain(KEY);
  });

  it('stops at the time limit and with the signal, under the names the agent knows', async () => {
    reply = () => new Promise<StubReply>(() => undefined) as never;
    await expect((await chat({}, {}, { timeoutMs: 50 })).invoke('Hi')).rejects.toMatchObject({ name: 'TimeoutError' });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await expect(build().invoke('Hi', { signal: controller.signal })).rejects.toThrow(/abort/i);
  });

  it('refuses a link-local address in the chat client itself', async () => {
    for (const host of ['169.254.169.254', '2852039166', '[::ffff:a9fe:a9fe]']) {
      await expect(build({ baseUrl: `http://${host}/v1` }).invoke('Hi')).rejects.toMatchObject({ kind: 'address_refused' });
    }
    expect([...connections.hosts]).toEqual([]);
  });

  it('counts tokens without downloading a word list', async () => {
    await expect(build().getNumTokens('12345678')).resolves.toBe(2);
    expect([...connections.hosts]).toEqual([]);
  });

  it('the client object does not hold the key where a library would write it out', () => {
    expect(JSON.stringify(build())).not.toMatch(new RegExp(`${KEY}|${HEADER}`));
  });

  it.each([
    [{ baseUrl: undefined }, 'The address of the model server is not configured'],
    [{ baseUrl: '' }, 'The address of the model server is not configured'],
    [{ model: undefined }, 'The model server has no model yet'],
  ])('with a setting missing (%j) it is an error, never a public address', (config, message) => {
    expect(() => build(config)).toThrow(message);
  });

  it('there is no provider of this type from the environment', async () => {
    const none = new LlmService({ get: (key: string) => (key === 'llm.openai.apiKey' ? 'sk-env' : undefined) } as any, { resolveProvider: async () => null, getDecryptedConfig: async () => null, getDefaultProviderInfo: async () => null } as any);
    await expect(none.getChatModel('openai_compatible')).rejects.toThrow();
    expect([...connections.hosts]).toEqual([]);
  });
});

import { ConfigService } from '@nestjs/config';
import { tools } from '@langchain/openai';
import { resolveLlmSettings } from '../common/schemas/settings.schema';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';

/**
 * #1554: what an Azure OpenAI client sends when the web search tool is bound.
 * Real LangChain and OpenAI clients; only `fetch` is replaced. Not tried
 * against a real Azure resource.
 */
describe('web search on Azure OpenAI', () => {
  const ENDPOINT = 'https://res.openai.azure.com/';
  const ENV: Record<string, string> = {
    'llm.azure.apiKey': 'az-key',
    'llm.azure.endpoint': ENDPOINT,
    'llm.azure.deployment': 'prod-gpt',
    'llm.azure.apiVersion': '2025-04-01-preview',
  };
  const service = (stored: object | null, environment: Record<string, string> = {}, enabled?: boolean) =>
    new LlmService(
      { get: (key: string) => environment[key] } as unknown as ConfigService,
      {
        getDecryptedConfig: async () => stored,
        getDefaultProviderType: async () => 'azure_openai',
        getModelFacts: async () => [],
      } as unknown as LlmProviderService,
      undefined,
      { getLlmSettings: async () => resolveLlmSettings(enabled === undefined ? undefined : { azureOpenaiResponsesApi: { enabled } }) } as any,
    );
  const DB = { apiKey: 'az-key', endpoint: ENDPOINT, deployment: 'prod-gpt' };

  const RESPONSE = {
    id: 'resp_1',
    object: 'response',
    model: 'prod-gpt',
    status: 'completed',
    output: [
      { type: 'web_search_call', id: 'ws_1', status: 'completed' },
      { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Found it.', annotations: [] }] },
    ],
    usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
  };
  const CHAT = { id: 'c', object: 'chat.completion', model: 'prod-gpt', choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] };

  let requests: { url: string; headers: Headers; body: any }[];
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    requests = [];
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input?.url ?? input);
      requests.push({ url, headers: new Headers(init?.headers), body: JSON.parse(init.body) });
      return new Response(JSON.stringify(url.includes('/responses') ? RESPONSE : CHAT), { status: 200, headers: { 'content-type': 'application/json' } });
    });
  });
  afterEach(() => fetchSpy.mockRestore());

  it.each(
    [true, false, undefined].flatMap((enabled) => [
      [`a stored provider, switch ${enabled}`, () => service(DB, {}, enabled)] as const,
      [`a stored provider with a dated API version without the Responses API, switch ${enabled}`, () => service({ ...DB, apiVersion: '2024-02-01' }, {}, enabled)] as const,
      [`the environment, switch ${enabled}`, () => service(null, ENV, enabled)] as const,
    ]),
  )('%s sends a bound web search to the v1 Responses address, stateless', async (_name, make) => {
    const model: any = await make().getChatModel('azure_openai', undefined, { maxOutputTokens: 1000, timeoutMs: 20000 });
    const reply = await model.bindTools([tools.webSearch()]).invoke('What happened?');

    expect(requests).toHaveLength(1);
    const [{ url, headers, body }] = requests;
    expect(url).toBe('https://res.openai.azure.com/openai/v1/responses');
    expect(headers.get('api-key')).toBe('az-key');
    expect(body).toMatchObject({ model: 'prod-gpt', store: false, max_output_tokens: 1000, tools: [{ type: 'web_search' }] });
    expect(reply.content).toEqual([expect.objectContaining({ type: 'text', text: 'Found it.' })]);
  });

  it.each([undefined, false])('with the switch off (%s), a call without the tool stays on Chat Completions of the deployment', async (enabled) => {
    const model: any = await service({ ...DB, apiVersion: '2025-04-01-preview' }, {}, enabled).getChatModel('azure_openai');
    await model.invoke('hi');
    expect(requests[0].url).toMatch(/\/openai\/deployments\/prod-gpt\/chat\/completions\?api-version=2025-04-01-preview$/);
  });

  it.each([undefined, false])('with the switch off (%s), function tools with an effort keep the dated Responses address (#848)', async (enabled) => {
    const { model } = await service({ ...DB, apiVersion: '2025-04-01-preview', deployment: 'gpt-5' }, {}, enabled).getToolCallingModel(
      'azure_openai',
      { reasoningLevel: 'low' },
      'research_scope',
    );
    await (model as any).bindTools([{ type: 'function', function: { name: 'echo', parameters: { type: 'object', properties: {} } } }]).invoke('hi');
    expect(requests[0].url).toMatch(/\/openai\/responses\?api-version=2025-04-01-preview$/);
  });
});

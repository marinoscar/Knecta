import { ConfigService } from '@nestjs/config';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { runProviderChecks } from './provider-test';

/** #849: real LangChain clients (no network), so what the provider test would send can be read back. */
describe('getProviderTestModels', () => {
  // The provider is disabled: the shared service finds no config of its type
  const service = new LlmService(
    { get: (key: string) => ({ 'llm.openai.apiKey': 'env-key', 'llm.maxRetries': 0 })[key] } as unknown as ConfigService,
    { getDecryptedConfig: async () => null, getDefaultProviderType: async () => null } as unknown as LlmProviderService,
  );
  const client = { timeoutMs: 30_000, maxOutputTokens: 2_000 };
  const config = { apiKey: 'own-key', model: 'gpt-4.1' };

  it('uses the Data Agent model and effort of each phase, on the given config', async () => {
    const models = service.getProviderTestModels(
      'openai',
      config,
      {
        phases: {
          router: { model: 'gpt-6.3-astra', reasoningLevel: 'low' },
          research_scope: { model: 'gpt-6.3-astra', reasoningLevel: 'high' },
        },
      },
      client,
    );
    const connection: any = await models.connection();
    const structured: any = await models.structuredOutput();
    const { model: tools, withoutReasoning }: any = await models.toolCalling();

    expect(connection.invocationParams({})).toMatchObject({ model: 'gpt-4.1', max_output_tokens: 2_000 });
    expect(structured.model).toBe('gpt-6.3-astra');
    expect(structured.reasoning).toEqual({ effort: 'low' });
    expect(tools.reasoning).toEqual({ effort: 'high' });
    expect(tools.useResponsesApi).toBe(true);
    expect(withoutReasoning.reasoning).toEqual({ effort: 'none' });
    for (const model of [connection, structured, tools, withoutReasoning]) {
      expect(model.maxTokens).toBe(2_000);
      expect(model.timeout).toBe(30_000);
    }
  });

  it('tests a disabled provider itself, never the environment', async () => {
    const models = service.getProviderTestModels('openai', config, undefined, client);
    const built: any[] = [await models.connection(), await models.structuredOutput(), (await models.toolCalling()).model];
    expect(built.map((model) => model.model)).toEqual(['gpt-4.1', 'gpt-4.1', 'gpt-4.1']);
  });

  it('sends each check in the shape the agents use, and reads the replies', async () => {
    const chat = (message: object) => ({
      id: 'c1',
      object: 'chat.completion',
      created: 1,
      model: 'gpt-6.3-astra',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: null, ...message } }],
    });
    const response = (text: string) => ({
      id: 'r1',
      object: 'response',
      model: 'gpt-6.3-astra',
      status: 'completed',
      output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
    });
    const requests: Array<{ url: string; body: any }> = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      const body = JSON.parse(init.body);
      requests.push({ url: String(url), body });
      const responses = String(url).endsWith('/responses');
      // Tools with an effort are refused there, so that the fallback runs
      const refused = responses && body.tools;
      const reply = refused
        ? { error: { message: 'The Responses API is not enabled' } }
        : responses
          ? response(body.text?.format ? '{"ok":true}' : 'hello')
          : chat({ tool_calls: [{ id: 't1', type: 'function', function: { name: 'echo', arguments: '{"text":"hello"}' } }] });
      return new Response(JSON.stringify(reply), {
        status: refused ? 400 : 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    try {
      const models = service.getProviderTestModels('openai', { ...config, model: 'gpt-6.3-astra' }, { reasoningLevel: 'medium' }, client);
      const { checks } = await runProviderChecks(models, (text) => text);

      expect(checks).toEqual({
        connection: { status: 'passed' },
        structuredOutput: { status: 'passed' },
        toolCalling: { status: 'passed', message: expect.stringMatching(/without reasoning/) },
      });
      expect(requests.map((r) => r.url.replace('https://api.openai.com/v1', ''))).toEqual([
        '/responses',
        '/responses',
        '/responses',
        '/chat/completions',
      ]);
      expect(requests.map((r) => r.body.max_completion_tokens ?? r.body.max_output_tokens)).toEqual([2_000, 2_000, 2_000, 2_000]);
      expect(requests[2].body).toMatchObject({ reasoning: { effort: 'medium' }, tools: [{ type: 'function', name: 'echo' }] });
      expect(requests[3].body.reasoning_effort).toBe('none');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('a model that cannot be built fails when its check asks for it', async () => {
    const models = service.getProviderTestModels('openai', {}, undefined, client);
    await expect(models.connection()).rejects.toThrow('OpenAI API key not configured');
  });
});

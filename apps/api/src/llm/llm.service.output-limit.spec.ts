import { ConfigService } from '@nestjs/config';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';

/** DA6.1 (#845): real LangChain clients (no network), so what is sent can be read back. */
describe('output-token limit in the request', () => {
  const service = new LlmService(
    { get: () => undefined } as unknown as ConfigService,
    {
      getDecryptedConfig: async (type: string) =>
        ({
          openai: { apiKey: 'k', model: 'gpt-6.3-astra' },
          azure_openai: { apiKey: 'k', endpoint: 'https://x', deployment: 'prod', apiVersion: '2025-01-01-preview' },
          anthropic: { apiKey: 'k', model: 'claude-sonnet-4-6' },
          snowflake_cortex: { account: 'a', pat: 'p', model: 'claude-sonnet-4-6' },
          databricks: { host: 'h', token: 't', endpoint: 'my-endpoint' },
        })[type] ?? null,
      getDefaultProviderType: async () => 'openai',
      getModelFacts: async () => [],
    } as unknown as LlmProviderService,
  );

  // The third entry: the switch of Azure OpenAI (#1563), undefined for the default
  it.each<[string, string, boolean | undefined]>([
    ['openai', 'max_output_tokens', undefined],
    ['azure_openai', 'max_completion_tokens', undefined],
    ['azure_openai', 'max_output_tokens', true],
    ['anthropic', 'max_tokens', undefined],
    ['snowflake_cortex', 'max_completion_tokens', undefined],
    ['databricks', 'max_tokens', undefined],
  ])('%s sends %s, also from a bound model, and nothing extra without a limit (switch %s)', async (provider: string, name: string, responsesApi: boolean | undefined) => {
    const other = name === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
    const model: any = await service.getChatModel(provider, undefined, { maxOutputTokens: 16000, responsesApi });
    expect(model.invocationParams({})[name]).toBe(16000);
    expect(model.invocationParams({})[other]).toBeUndefined();
    if (provider !== 'anthropic') {
      expect(model.withConfig({ stop: ['x'] }).invocationParams({})[name]).toBe(16000);
      const unlimited: any = await service.getChatModel(provider, undefined, { maxOutputTokens: 0, responsesApi });
      expect(unlimited.invocationParams({}).max_tokens).toBeUndefined();
      expect(unlimited.invocationParams({}).max_completion_tokens).toBeUndefined();
      expect(unlimited.invocationParams({}).max_output_tokens).toBeUndefined();
    }
  });

  it('semantic model phases take the limit of their client options', async () => {
    const { models } = await service.getSemanticModelPhaseModels('openai', undefined, { maxOutputTokens: 9000 });
    expect((models.describe as any).invocationParams({}).max_output_tokens).toBe(9000);
    expect(models.describe).toBe(models.default);
  });
});

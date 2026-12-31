import type { ConfigService } from '@nestjs/config';
import { LlmService } from './llm.service';
import type { LlmProviderService } from './llm-provider.service';
import { ProviderNotAvailableException } from './provider-ref';

/** A provider named by its id (#1387): two of one type, and one that is gone while the environment has a key. */
describe('LlmService with the id of a provider', () => {
  const [ONE, TWO, GONE] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  const azure = (deployment: string) => ({ apiKey: 'az', endpoint: 'https://example.openai.azure.com', deployment });
  const stored: Record<string, any> = { [ONE]: azure('first'), [TWO]: azure('second'), azure_openai: azure('first') };

  const resolveProvider = async (ref: string) => {
    if (stored[ref]) return { id: ref, type: 'azure_openai', config: stored[ref] };
    if (ref === GONE) throw new ProviderNotAvailableException();
    return null;
  };
  const env: Record<string, string> = {
    'llm.azure.apiKey': 'env-key',
    'llm.azure.endpoint': 'https://env.example.com',
    'llm.azure.deployment': 'env-deployment',
  };
  const service = new LlmService(
    { get: (key: string) => env[key] } as unknown as ConfigService,
    {
      resolveProvider,
      getDecryptedConfig: async (ref: string) => (await resolveProvider(ref))?.config ?? null,
      getDefaultProviderType: async () => 'azure_openai',
    } as unknown as LlmProviderService,
  );
  const address = async (ref: string) => ((await service.getChatModel(ref)) as any).clientConfig.baseURL;
  /** With the switch of Azure OpenAI on (#1563) the deployment is in the body, not in the address. */
  const v1Deployment = async (ref: string) => ((await service.getChatModel(ref, undefined, { responsesApi: true })) as any).model;

  it('reaches that provider, and a type the one it reached before', async () => {
    expect(await address(ONE)).toMatch(/deployments\/first$/);
    expect(await address(TWO)).toMatch(/deployments\/second$/);
    expect(await address('azure')).toMatch(/deployments\/first$/);
    expect(await v1Deployment(ONE)).toBe('first');
    expect(await v1Deployment(TWO)).toBe('second');
    expect(await v1Deployment('azure')).toBe('first');
    expect(await service.resolveModelName(TWO)).toBe('second');
    expect(await service.resolveProviderType(TWO)).toBe('azure_openai');
    expect((await service.resolvePhaseConfig(TWO, undefined, 'sql')).info.model).toBe('second');
  });

  it('keeps the deployment and looks a step up by its own name', async () => {
    const steps = { phases: { sql: { lookupModel: 'gpt-4o', temperature: 0.4 } } };
    const { config, info } = await service.resolvePhaseConfig(TWO, steps, 'sql');
    expect(info).toEqual({ model: 'gpt-4o', reasoningEffort: null, temperature: 0.4 });
    const model = (await service.getChatModel(TWO, config)) as any;
    expect(model.clientConfig.baseURL).toMatch(/deployments\/second$/);
    expect(model.temperature).toBe(0.4);
    const v1 = (await service.getChatModel(TWO, config, { responsesApi: true })) as any;
    expect(v1.model).toBe('second');
    expect(v1.temperature).toBe(0.4);
  });

  it('never falls back to the environment for an id', async () => {
    await expect(service.getChatModel(GONE)).rejects.toBeInstanceOf(ProviderNotAvailableException);
    await expect(service.resolveModelName(GONE)).rejects.toBeInstanceOf(ProviderNotAvailableException);
    await expect(service.getPhaseModels(GONE, undefined)).rejects.toBeInstanceOf(ProviderNotAvailableException);
  });
});

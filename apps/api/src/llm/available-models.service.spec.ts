import { BadRequestException } from '@nestjs/common';
import { AvailableModelsService } from './available-models.service';
import { LlmService } from './llm.service';
import { ProviderNotAvailableException } from './provider-ref';

/** Whether a question finds something to answer with (#1394), with the real `LlmService` and what each answer depends on given. */
describe('AvailableModelsService', () => {
  const PERSON = { id: 'user-1', roles: ['contributor'] };
  const MODEL = { id: 'm', name: 'Fast', description: null, provider: { id: 'p', name: 'Main' }, isDefault: false, webSearch: true };

  interface World {
    models?: object[];
    choice?: { model: object | null; ref: string | null };
    /** The enabled providers of the database, by type. */
    stored?: Record<string, object>;
    defaultType?: string | null;
    environment?: Record<string, string>;
  }
  const make = ({ models = [], choice = { model: null, ref: null }, stored = {}, defaultType = null, environment = {} }: World) => {
    const providers = {
      getDefaultProviderType: jest.fn().mockResolvedValue(defaultType),
      getDecryptedConfig: jest.fn(async (ref: string) => stored[ref] ?? null),
    };
    const decide = jest.fn().mockResolvedValue(choice);
    const llm = new LlmService({ get: (key: string) => environment[key] } as any, providers as any);
    const service = () => new AvailableModelsService({ usableModels: async () => models } as any, { decide } as any, llm);
    return { providers, decide, of: () => service().of(PERSON), withWebSearch: () => service().withWebSearch(PERSON) };
  };
  const available = async (world: World) => (await make(world).of()).available;
  const OPENAI = { 'llm.openai.apiKey': 'k' };

  it('a model is enough: nothing else is asked', async () => {
    const world = make({ models: [MODEL] });
    expect(await world.of()).toEqual({ models: [MODEL], available: true });
    expect(world.decide).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing at all', {}, false],
    ['the environment, with the key of its default type', { environment: OPENAI }, true],
    ['the environment, whose default type has no key', { environment: { ...OPENAI, 'llm.defaultProvider': 'anthropic' } }, false],
    ['the type of the person, with a key', { choice: { model: null, ref: 'anthropic' }, environment: { 'llm.anthropic.apiKey': 'k' } }, true],
    ['a stored provider that waits for its upgrade', { stored: { openai: { apiKey: 'k', model: 'x' } }, defaultType: 'openai' }, true],
    ['a stored provider whose configuration cannot be read, whatever the environment has', { stored: { openai: {} }, defaultType: 'openai', environment: OPENAI }, false],
    ['a model server without a model that is on', { stored: { openai_compatible: { baseUrl: 'http://127.0.0.1:1' } }, defaultType: 'openai_compatible' }, false],
  ] as [string, World, boolean][])('without a model: %s', async (_name, world, expected) => {
    const sent = jest.spyOn(globalThis, 'fetch');
    expect(await available(world)).toBe(expected);
    expect(sent).not.toHaveBeenCalled();
    sent.mockRestore();
  });

  it('a provider that is off is no; a database that fails is an error, never a no', async () => {
    const world = make({ defaultType: 'openai' });
    world.providers.getDecryptedConfig.mockRejectedValue(new ProviderNotAvailableException());
    expect((await world.of()).available).toBe(false);
    world.providers.getDecryptedConfig.mockRejectedValue(new BadRequestException());
    expect((await world.of()).available).toBe(false);
    world.providers.getDecryptedConfig.mockRejectedValue(new Error('no connection'));
    await expect(world.of()).rejects.toThrow('no connection');
  });

  it.each([
    ['the model the question runs on, from its provider', { models: [MODEL], choice: { model: { id: 'm' }, ref: null } }, true],
    ['a model that cannot', { models: [{ ...MODEL, webSearch: false }], choice: { model: { id: 'm' }, ref: null } }, false],
    ['the environment, with OpenAI', { environment: OPENAI }, true],
    ['the environment, with Azure', { environment: { 'llm.defaultProvider': 'azure', 'llm.azure.apiKey': 'k', 'llm.azure.endpoint': 'https://x', 'llm.azure.deployment': 'd' } }, true],
    ['a stored Azure provider without a registered model', { stored: { azure_openai: { apiKey: 'k', endpoint: 'https://x', deployment: 'd' } }, defaultType: 'azure_openai' }, true],
    ['a stored Databricks provider', { stored: { databricks: { host: 'h', token: 't', endpoint: 'e' } }, defaultType: 'databricks' }, false],
    ['nothing that answers', {}, false],
  ] as [string, World, boolean][])('defaultWebSearch: %s', async (_name, world, expected) => {
    expect((await make(world).withWebSearch()).defaultWebSearch).toBe(expected);
  });
});

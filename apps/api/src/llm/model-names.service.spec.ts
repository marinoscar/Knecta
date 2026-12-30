import { encrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { ModelNamesService } from './model-names.service';

process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64');

const provider = (type: string, name: string, config: object, models: Array<{ model: string; name: string; steps?: object }>) => ({
  type,
  name,
  encryptedConfig: encrypt(JSON.stringify(config), getEncryptionKey()),
  models: models.map((m, i) => ({ id: `${name}-${i}`, steps: null, ...m })),
});
const namesOf = (providers: object[]) => new ModelNamesService({ llmProvider: { findMany: async () => providers } } as any).read();

describe('ModelNamesService (#1395)', () => {
  it('names the one registered model with the provider type and name of a call', async () => {
    const names = await namesOf([
      provider('openai', 'Main', {}, [{ model: 'm-1', name: 'Fast' }, { model: 'm-2', name: 'Strong' }]),
      provider('openai', 'Second', {}, [{ model: 'm-2', name: 'Strong too' }]),
      provider('anthropic', 'Other', {}, [{ model: 'm-1', name: 'Careful' }]),
    ]);
    expect(names('openai', 'm-1')).toEqual({ displayName: 'Fast', providerName: 'Main' });
    expect(names('anthropic', 'm-1')).toEqual({ displayName: 'Careful', providerName: 'Other' });
    // Two could have made the call; none is registered
    expect(names('openai', 'm-2')).toBeNull();
    expect(names('openai', 'm-3')).toBeNull();
  });

  it('knows an Azure OpenAI deployment by the name its calls are recorded by', async () => {
    const names = await namesOf([provider('azure_openai', 'Azure', { deployment: 'our-deployment', model: 'm-1' }, [{ model: 'our-deployment', name: 'Ours' }])]);
    expect(names('azure_openai', 'm-1')).toEqual({ displayName: 'Ours', providerName: 'Azure' });
  });

  it('goes on without a configuration it cannot read', async () => {
    const broken = { ...provider('azure_openai', 'Azure', {}, [{ model: 'd', name: 'D' }]), encryptedConfig: 'not encrypted' };
    const names = await namesOf([broken, provider('openai', 'Main', {}, [{ model: 'm-1', name: 'Fast' }])]);
    expect(names('openai', 'm-1')).toEqual({ displayName: 'Fast', providerName: 'Main' });
  });
});

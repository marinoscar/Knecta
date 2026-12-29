/**
 * Which `agentConfigs.dataAgent` entry an answer runs with (#1093).
 */
import { resolveDataAgentProviderConfig } from './provider-config';

describe('resolveDataAgentProviderConfig (#1093)', () => {
  const openai = { model: 'gpt-configured', phases: { sql: { model: 'gpt-sql' } } };
  const anthropic = { model: 'claude-configured' };
  const azure = { model: 'azure-configured' };

  const defaults = (type = 'openai') => ({
    getDefaultProviderType: jest.fn().mockResolvedValue(type),
    resolveProviderType: jest.fn().mockResolvedValue('anthropic'),
  });

  it('returns the entry of the named provider and does not look up the default', async () => {
    const source = defaults('openai');
    await expect(resolveDataAgentProviderConfig({ openai, anthropic }, 'anthropic', source)).resolves.toEqual(anthropic);
    expect(source.getDefaultProviderType).not.toHaveBeenCalled();
  });

  it.each([null, undefined, ''])('with provider %p returns the entry of the default provider, phases included', async (provider) => {
    const source = defaults('openai');
    await expect(resolveDataAgentProviderConfig({ openai, anthropic }, provider, source)).resolves.toEqual(openai);
    expect(source.getDefaultProviderType).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, {}, [], 'openai', { openai: undefined }, { openai: null }])(
    'with the Agent configuration %p returns undefined and does not look up the default provider',
    async (configs) => {
      const source = defaults('openai');
      await expect(resolveDataAgentProviderConfig(configs, null, source)).resolves.toBeUndefined();
      expect(source.getDefaultProviderType).not.toHaveBeenCalled();
    },
  );

  it('does not fall back to the default provider when the named one has no entry', async () => {
    const source = defaults('openai');
    await expect(resolveDataAgentProviderConfig({ openai }, 'anthropic', source)).resolves.toBeUndefined();
    expect(source.getDefaultProviderType).not.toHaveBeenCalled();
  });

  it('returns undefined when the default provider has no entry', async () => {
    await expect(resolveDataAgentProviderConfig({ openai }, null, defaults('anthropic'))).resolves.toBeUndefined();
  });

  it('reads the azure_openai entry for a chat that names azure', async () => {
    await expect(resolveDataAgentProviderConfig({ azure_openai: azure }, 'azure', defaults())).resolves.toEqual(azure);
  });

  it('reads the azure_openai entry when the default provider type is azure', async () => {
    await expect(resolveDataAgentProviderConfig({ azure_openai: azure }, null, defaults('azure'))).resolves.toEqual(azure);
  });

  it('prefers the entry under the name as given over its alias', async () => {
    const asGiven = { model: 'under-azure' };
    await expect(
      resolveDataAgentProviderConfig({ azure: asGiven, azure_openai: azure }, 'azure', defaults()),
    ).resolves.toEqual(asGiven);
  });

  it.each(['gpt-x', 5, true, ['gpt-x'], null])('returns undefined for an entry that is %p', async (entry) => {
    // Another entry is an object, so the lookup gets past the "no configuration at all" case
    await expect(resolveDataAgentProviderConfig({ openai: entry, anthropic }, 'openai', defaults())).resolves.toBeUndefined();
    await expect(resolveDataAgentProviderConfig({ openai: entry, anthropic }, null, defaults('openai'))).resolves.toBeUndefined();
  });

  it('returns undefined when the default provider type is empty', async () => {
    const source = defaults('');
    await expect(resolveDataAgentProviderConfig({ openai }, null, source)).resolves.toBeUndefined();
    expect(source.getDefaultProviderType).toHaveBeenCalledTimes(1);
  });

  const id = '6f1c2b1e-0d0f-4a55-9d43-0c8d8f3a1b2c';

  it('reads the entry of the type of a provider named by its id (#1387)', async () => {
    const source = defaults('openai');
    await expect(resolveDataAgentProviderConfig({ openai, anthropic }, id, source)).resolves.toEqual(anthropic);
    expect(source.resolveProviderType).toHaveBeenCalledWith(id);
    expect(source.getDefaultProviderType).not.toHaveBeenCalled();
  });

  it('passes on the refusal of an id that names no enabled provider', async () => {
    const source = { ...defaults('openai'), resolveProviderType: jest.fn().mockRejectedValue(new Error('not available')) };
    await expect(resolveDataAgentProviderConfig({ openai }, id, source)).rejects.toThrow('not available');
  });
});

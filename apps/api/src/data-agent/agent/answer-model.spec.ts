import { ProviderNotAvailableException } from '../../llm/provider-ref';
import type { RegisteredModel } from '../../llm/llm-provider.service';
import { answerModelMetadata, answerModelRecord, namedAnswerModel, resolveAnswerModel } from './answer-model';

/** Which model a question runs on (#1388). */
describe('the model of an answer', () => {
  const PROVIDER = '00000000-0000-4000-8000-000000000001';
  const registered = (patch: Partial<RegisteredModel> = {}): RegisteredModel => ({
    modelId: 'm1',
    providerId: PROVIDER,
    providerType: 'openai',
    providerName: 'Main account',
    model: 'gpt-4.1',
    name: 'Fast',
    steps: { sql: { model: 'gpt-step', reasoningLevel: 'high' } },
    ...patch,
  });
  const configs = { openai: { model: 'gpt-configured', reasoningLevel: 'low' }, anthropic: { model: 'claude-configured' } };

  const DEFAULT = { model: null, ref: null };

  const setup = (models: { byDefault?: RegisteredModel | null; byProvider?: RegisteredModel | null; byId?: RegisteredModel | null } = {}) => ({
    resolveModel: jest.fn().mockResolvedValue(models.byId ?? null),
    resolveDefaultModel: jest.fn().mockResolvedValue(models.byDefault ?? null),
    resolveProviderModel: jest.fn().mockResolvedValue(models.byProvider ?? null),
    resolveProviderType: jest.fn().mockResolvedValue('azure_openai'),
    resolveModelName: jest.fn(async (_provider, config) => config?.model ?? 'env-model'),
    getDefaultProvider: jest.fn().mockResolvedValue('openai'),
    getProviderName: jest.fn(async (provider) => `name of ${provider ?? 'the default'}`),
  });

  describe('decided for a question (#1393)', () => {
    const choice = { model: { id: 'm1', name: 'Fast' }, ref: null };

    it('is read by its id alone, with its steps', async () => {
      const llm = setup({ byId: registered(), byDefault: registered({ modelId: 'other' }) });
      const model = await resolveAnswerModel(llm, choice, configs);
      expect(model).toMatchObject({ id: 'm1', ref: PROVIDER, config: { model: 'gpt-4.1', phases: { sql: { model: 'gpt-step' } } } });
      expect(llm.resolveModel.mock.calls).toEqual([['m1']]);
      expect(answerModelMetadata(model)).toEqual({ answerModel: { id: 'm1', name: 'Fast', provider: 'Main account' } });
    });

    it('is refused when it went off since: never another one in its place', async () => {
      const llm = setup({ byDefault: registered(), byProvider: registered() });
      await expect(resolveAnswerModel(llm, choice, configs)).rejects.toBeInstanceOf(ProviderNotAvailableException);
      expect(llm.resolveDefaultModel).not.toHaveBeenCalled();
      expect(llm.resolveProviderModel).not.toHaveBeenCalled();
    });

    it('carries the notice that it took the place of another into the metadata', async () => {
      const notice = { code: 'model_unavailable' as const, from: 'Gone', to: 'The default model' };
      const model = await resolveAnswerModel(setup({ byDefault: registered() }), { model: null, ref: null, notice }, {});
      expect(answerModelMetadata(model)).toMatchObject({ modelNotice: { code: 'model_unavailable', from: 'Gone', to: 'Fast' } });
    });
  });

  it('a question that names no provider: the default model, with its steps and not the model of the Agent configuration', async () => {
    const llm = setup({ byDefault: registered() });
    const model = await resolveAnswerModel(llm, DEFAULT, configs);
    expect(model).toMatchObject({
      id: 'm1',
      name: 'Fast',
      provider: { type: 'openai', name: 'Main account' },
      ref: PROVIDER,
      config: { model: 'gpt-4.1', phases: { sql: { model: 'gpt-step', reasoningLevel: 'high' } } },
    });
    expect(JSON.stringify(model)).not.toContain('gpt-configured');
    expect(answerModelRecord(model)).toEqual({ id: 'm1', name: 'Fast', provider: 'Main account' });
  });

  it('the record holds the names of that moment: a later rename does not reach it', async () => {
    const row = registered();
    const record = answerModelRecord(await resolveAnswerModel(setup({ byDefault: row }), DEFAULT, {}));
    row.name = 'Renamed';
    expect(record.name).toBe('Fast');
  });

  it('a chat that names a provider: a model of that provider', async () => {
    const llm = setup({ byDefault: registered(), byProvider: registered({ modelId: 'm2', name: 'Other' }) });
    expect(await resolveAnswerModel(llm, { model: null, ref: 'anthropic' }, configs)).toMatchObject({ id: 'm2', name: 'Other' });
    expect(llm.resolveProviderModel).toHaveBeenCalledWith('anthropic');
    expect(llm.resolveDefaultModel).not.toHaveBeenCalled();
  });

  it('an Azure OpenAI model names its deployment, for a step too, and never a plain model', async () => {
    const llm = setup({
      byDefault: registered({ providerType: 'azure_openai', model: 'prod', steps: { sql: { model: 'cheap', lookupModel: 'gpt-4o' } } }),
    });
    const { config } = await resolveAnswerModel(llm, DEFAULT, {});
    expect(config).toMatchObject({ deployment: 'prod', phases: { sql: { deployment: 'cheap', lookupModel: 'gpt-4o' } } });
    expect(config).not.toHaveProperty('model');
    expect(config?.phases?.sql).not.toHaveProperty('model');
  });

  it.each([
    [null, 'openai', 'gpt-configured', 'name of the default', undefined],
    ['anthropic', 'anthropic', 'claude-configured', 'name of anthropic', 'anthropic'],
  ])('no provider in the database, the chat names %p: the environment, with the Agent configuration as a whole', async (provider, type, name, providerName, ref) => {
    const model = await resolveAnswerModel(setup(), { model: null, ref: provider }, configs);
    expect(model).toEqual({ id: null, name, provider: { type, name: providerName }, ref, config: configs[type as keyof typeof configs] });
    expect(answerModelRecord(model)).toEqual({ id: null, name, provider: providerName });
  });

  it('a benchmark arm names provider and model: no registered model is read', async () => {
    const llm = setup({ byDefault: registered(), byProvider: registered() });
    const config = { model: 'arm-model' };
    expect(await namedAnswerModel(llm, 'openai', config)).toEqual({
      id: null,
      name: 'arm-model',
      provider: { type: 'openai', name: 'name of openai' },
      ref: 'openai',
      config,
    });
    expect(llm.resolveDefaultModel).not.toHaveBeenCalled();
    expect(llm.resolveProviderModel).not.toHaveBeenCalled();
  });

  it('a provider given by its id is recorded by its type', async () => {
    expect((await namedAnswerModel(setup(), PROVIDER, undefined)).provider.type).toBe('azure_openai');
  });
});

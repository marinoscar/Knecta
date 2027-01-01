import type { ConfigService } from '@nestjs/config';
import { LlmProviderService, type RegisteredModel } from './llm-provider.service';
import { LlmService, type LlmModelConfig } from './llm.service';
import type { PinnedModel } from './pinned-model';
import { modelFactsOf, type StatedModel } from './registered-model-facts';
import { pinnedAnswerModel, registeredAnswerModel } from '../data-agent/agent/answer-model';
import { startModelServer, type ModelServerStub } from '../../test/helpers/model-server.stub';

/**
 * #1455: no request asks for more output than a quarter of the context window
 * an administrator stated for the model it goes to. The installed clients run
 * as they are, and the body of the request is what is tested.
 */
const PROVIDER = '00000000-0000-4000-8000-000000000001';
const LIMIT = { maxRetries: 0, maxOutputTokens: 16_000 };

const stated = (model: string, contextWindow: number | null, steps: StatedModel['steps'] = null): StatedModel => ({ model, contextWindow, steps, prices: null });

describe('the output limit of a model with a stated window (#1455)', () => {
  const realFetch = globalThis.fetch;
  const fetchMock = jest.fn();
  let server: ModelServerStub;

  beforeAll(async () => {
    server = await startModelServer(() => ({ text: 'ok' }));
  });
  beforeEach(() => {
    server.requests.length = 0;
    fetchMock.mockReset().mockImplementation(async () => new Response('{"error":{"message":"stub"}}', { status: 400 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  afterAll(() => server.close());

  const configs: Record<string, () => Record<string, unknown>> = {
    openai_compatible: () => ({ baseUrl: server.baseUrl, model: 'model-a' }),
    openai: () => ({ apiKey: 'k', model: 'model-a' }),
    anthropic: () => ({ apiKey: 'k', model: 'model-a' }),
    snowflake_cortex: () => ({ account: 'acct', pat: 'k', model: 'model-a' }),
    databricks: () => ({ host: 'saved.cloud.databricks.com', token: 'k', endpoint: 'model-a' }),
    azure_openai: () => ({ apiKey: 'k', endpoint: 'https://saved.openai.azure.com', deployment: 'model-a', apiVersion: '2025-04-01-preview' }),
  };
  const serviceOf = (type: string, models: StatedModel[], config = configs[type]()) => {
    const provider = { id: PROVIDER, type, name: 'Main account', config };
    return new LlmService(
      { get: () => undefined } as unknown as ConfigService,
      {
        resolveProvider: async () => provider,
        getDecryptedConfig: async () => config,
        getPinnedConfig: async () => config,
        getDefaultProviderType: async () => type,
        getModelFacts: async () => modelFactsOf(type, config, models),
      } as unknown as LlmProviderService,
    );
  };
  const answerOn = (type: string, model: string, steps: RegisteredModel['steps'] = null) =>
    registeredAnswerModel({ modelId: 'm', providerId: PROVIDER, providerType: type, providerName: 'Main account', model, name: 'Shown', steps }, {});

  /** The output limit in the one request `call` makes, under whichever name it goes. */
  async function limitSent(call: () => Promise<unknown>): Promise<number | undefined> {
    server.requests.length = 0;
    fetchMock.mockClear();
    await call().catch(() => undefined);
    const bodies = [...server.completions().map(({ body }) => body), ...fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)))];
    expect(bodies).toHaveLength(1);
    return bodies[0].max_tokens ?? bodies[0].max_completion_tokens ?? bodies[0].max_output_tokens;
  }

  describe.each(Object.keys(configs))('%s', (type) => {
    it.each([
      [16_384, 4_096],
      [200_000, 16_000],
      [null, 16_000],
    ])('a stated window of %s: %d', async (window, limit) => {
      const service = serviceOf(type, [stated('model-a', window)]);
      const { ref, config } = answerOn(type, 'model-a');
      // Every way a client is built: the steps of an answer, its function tools, the steps on a semantic model, one model
      const { models } = await service.getPhaseModels(ref, config, LIMIT);
      expect(await limitSent(() => models.planner.invoke('q'))).toBe(limit);
      const tools = await service.getToolCallingModel(ref, config, 'research_investigate', LIMIT);
      expect(await limitSent(() => tools.model.invoke('q'))).toBe(limit);
      const semantic = await service.getSemanticModelPhaseModels(type, undefined, LIMIT);
      expect(await limitSent(() => semantic.models.describe.invoke('q'))).toBe(limit);
      expect(await limitSent(async () => (await service.getChatModel(type, undefined, LIMIT)).invoke('q'))).toBe(limit);
    });

    it('a step on another model has the limit of that model', async () => {
      const service = serviceOf(type, [stated('model-a', 200_000), stated('model-b', 16_384), stated('model-c', null)]);
      const { ref, config } = answerOn(type, 'model-a', { sql: { model: 'model-b' }, router: { model: 'model-c' } });
      const { models } = await service.getPhaseModels(ref, config, LIMIT);
      expect(await limitSent(() => models.sql.invoke('q'))).toBe(4_096);
      expect(await limitSent(() => models.planner.invoke('q'))).toBe(16_000);
      expect(await limitSent(() => models.router.invoke('q'))).toBe(16_000);
    });
  });

  it('a setting of 0 sends no limit', async () => {
    for (const type of ['openai_compatible', 'openai']) {
      const service = serviceOf(type, [stated('model-a', 16_384)]);
      expect(await limitSent(async () => (await service.getChatModel(type, undefined, { ...LIMIT, maxOutputTokens: 0 })).invoke('q'))).toBeUndefined();
    }
  });

  it('an Azure OpenAI deployment is found by the name of its calls: `model` of the config, `lookupModel` of a step', async () => {
    const steps = { sql: { model: 'small', lookupModel: 'gpt-4.1-mini' } };
    const service = serviceOf('azure_openai', [stated('prod', 32_768, steps), stated('small', 16_384)], { ...configs.azure_openai(), deployment: 'prod', model: 'gpt-4.1' });
    const { ref, config } = answerOn('azure_openai', 'prod', steps);
    const { models } = await service.getPhaseModels(ref, config, LIMIT);
    expect(await limitSent(() => models.planner.invoke('q'))).toBe(8_192);
    expect(await limitSent(() => models.sql.invoke('q'))).toBe(4_096);
  });

  it('an Anthropic thinking budget still lifts the limit above it', async () => {
    // A model that takes a fixed budget
    const service = serviceOf('anthropic', [stated('claude-sonnet-4-6', 32_768)], { apiKey: 'k', model: 'claude-sonnet-4-6' });
    const model = async (reasoningLevel?: string) => (await service.getChatModel('anthropic', { reasoningLevel } as LlmModelConfig, LIMIT)).invoke('q');
    expect(await limitSent(() => model())).toBe(8_192);
    expect(await limitSent(() => model('2048'))).toBe(8_192);
    expect(await limitSent(() => model('6000'))).toBe(10_000);
  });

  it('a benchmark keeps the windows it started with, those of its steps included', async () => {
    // Since then the windows were changed
    const service = serviceOf('openai_compatible', [stated('model-a', 200_000), stated('model-b', null)]);
    const pinned = {
      provider: { id: PROVIDER, type: 'openai_compatible', name: 'Main account' },
      model: 'model-a',
      name: 'Shown',
      steps: { sql: { model: 'model-b' } },
      addressHash: 'h',
      settings: {},
      facts: [
        { provider: 'openai_compatible', model: 'model-a', contextWindow: 32_768 },
        { provider: 'openai_compatible', model: 'model-b', contextWindow: 16_384 },
      ],
    } as unknown as PinnedModel;
    const { ref, config } = pinnedAnswerModel('m', pinned, {}, undefined, []);
    const { models } = await service.getPhaseModels(ref, config, LIMIT);
    expect(await limitSent(() => models.planner.invoke('q'))).toBe(8_192);
    expect(await limitSent(() => models.sql.invoke('q'))).toBe(4_096);
  });

  it('the test of a model keeps its own small limit', async () => {
    const service = serviceOf('openai_compatible', [stated('model-a', 4_096)]);
    const checks = service.getProviderTestModels('openai_compatible', configs.openai_compatible(), undefined, { maxOutputTokens: 2_000 }, { model: 'model-a' });
    for (const model of [checks.connection, checks.structuredOutput, async () => (await checks.toolCalling()).model]) {
      expect(await limitSent(async () => (await model()).invoke('q'))).toBe(2_000);
    }
  });
});

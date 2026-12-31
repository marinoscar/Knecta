import type { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { LlmProviderService, type RegisteredModel } from './llm-provider.service';
import { LlmService, type AnswerModel } from './llm.service';
import { registeredAnswerModel } from '../data-agent/agent/answer-model';

/**
 * Which model and address an answer on a registered model calls (#1388). The
 * installed clients run as they are; only `fetch` is replaced, and the request
 * is what is tested.
 */
const PROVIDER = '00000000-0000-4000-8000-000000000001';
const AZURE = 'https://saved.openai.azure.com';

const providers: Record<string, { config: Record<string, unknown>; model: string; address: string }> = {
  openai: { config: { apiKey: 'k', model: 'gpt-5.2' }, model: 'gpt-4.1', address: 'https://api.openai.com/v1/responses' },
  anthropic: { config: { apiKey: 'k', model: 'claude-sonnet-4-6' }, model: 'claude-haiku-4-5', address: 'https://api.anthropic.com/v1/messages' },
  snowflake_cortex: {
    config: { account: 'acct', pat: 'k', model: 'claude-3-7-sonnet' },
    model: 'mistral-large',
    address: 'https://acct.snowflakecomputing.com/api/v2/cortex/v1/chat/completions',
  },
  databricks: {
    config: { host: 'saved.cloud.databricks.com', token: 'k', endpoint: 'first-endpoint' },
    model: 'second-endpoint',
    address: 'https://saved.cloud.databricks.com/serving-endpoints/chat/completions',
  },
  azure_openai: {
    config: { apiKey: 'k', endpoint: AZURE, deployment: 'prod', model: 'gpt-5.2', apiVersion: '2025-04-01-preview' },
    model: 'cheap',
    address: `${AZURE}/openai/deployments/cheap/chat/completions?api-version=2025-04-01-preview`,
  },
};

const serviceOf = (type: string, config = providers[type].config) =>
  new LlmService(
    { get: () => undefined } as unknown as ConfigService,
    {
      resolveProvider: async () => ({ id: PROVIDER, type, name: 'Main account', config }),
      getDecryptedConfig: async () => config,
      getDefaultProviderType: async () => type,
    } as unknown as LlmProviderService,
  );

const answerOn = (type: string, model: string, steps: RegisteredModel['steps'] = null, dataAgent: unknown = {}) =>
  registeredAnswerModel(
    { modelId: 'm', providerId: PROVIDER, providerType: type, providerName: 'Main account', model, name: 'Shown name', steps },
    dataAgent,
  );

describe('the request of an answer on a registered model (#1388)', () => {
  const realFetch = globalThis.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(async () => new Response('{"error":{"message":"stub"}}', { status: 400 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  /** The address, model and effort of the one request `call` makes. */
  async function sent(call: () => Promise<unknown>) {
    fetchMock.mockClear();
    await call().catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init.body));
    return { address: String(input?.url ?? input), model: body.model, temperature: body.temperature, effort: body.reasoning_effort ?? body.reasoning?.effort };
  }
  /** Azure OpenAI at the deployment address reads the deployment from it; the client then states its own default in the body. */
  const inBody = (type: string, model: string) => (type === 'azure_openai' ? expect.any(String) : model);
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream) void _;
  };

  it.each(Object.keys(providers))('%s: the registered model is called, not that of the provider', async (type) => {
    const { model, address } = providers[type];
    const { ref, config } = answerOn(type, model);
    const { models } = await serviceOf(type).getPhaseModels(ref, config, { maxRetries: 0 });
    for (const phase of ['default', 'router', 'sql', 'explainer'] as const) {
      expect(await sent(() => models[phase].invoke('q'))).toMatchObject({ address, model: inBody(type, model) });
    }
  });

  it.each(Object.keys(providers))('%s: `model` of the Agent configuration changes nothing, its temperature applies', async (type) => {
    const { model, address } = providers[type];
    const dataAgent = { [type]: { model: 'other-model', temperature: 0.3, phases: { sql: { model: 'other-step-model' } } } };
    const { ref, config } = answerOn(type, model, null, dataAgent);
    const { models } = await serviceOf(type).getPhaseModels(ref, config, { maxRetries: 0 });
    expect(await sent(() => models.sql.invoke('q'))).toMatchObject({ address, model: inBody(type, model) });
    expect(config).toMatchObject({ temperature: 0.3 });
  });

  it.each(Object.keys(providers).filter((type) => type !== 'azure_openai'))('%s: a step with a model of its own', async (type) => {
    const { model, address } = providers[type];
    const { ref, config } = answerOn(type, model, { sql: { model: 'step-model' } });
    const { models, info } = await serviceOf(type).getPhaseModels(ref, config, { maxRetries: 0 });
    expect(await sent(() => models.sql.invoke('q'))).toMatchObject({ address, model: 'step-model' });
    expect(await sent(() => models.planner.invoke('q'))).toMatchObject({ address, model });
    expect([info.sql.model, info.planner.model]).toEqual(['step-model', model]);
  });

  describe('two Azure OpenAI deployments of one provider', () => {
    const service = serviceOf('azure_openai');
    /** The switch on (#1563): one address, the deployment in the body. Off: the deployment in the address, and the client's own default in the body. */
    const v1 = (deployment: string) => ({ address: `${AZURE}/openai/v1/responses`, model: deployment });
    const chat = (deployment: string) => ({ address: `${AZURE}/openai/deployments/${deployment}/chat/completions?api-version=2025-04-01-preview` });
    const tool = { type: 'function', function: { name: 'look', parameters: { type: 'object', properties: {} } } };

    async function clients({ ref, config }: AnswerModel, responsesApi: boolean) {
      const client = { maxRetries: 0, responsesApi };
      const { models } = await service.getPhaseModels(ref, config, client);
      const tools = await service.getToolCallingModel(ref, config, 'planner', client);
      const sql = (await service.resolvePhaseConfig(ref, config, 'sql')).config;
      const single = await service.getChatModel(ref, sql, client);
      return {
        chat: await sent(() => single.invoke('q')),
        structured: await sent(() => (models.router as any).withStructuredOutput(z.object({ a: z.string() }), { name: 'a' }).invoke('q')),
        streaming: await sent(async () => drain(await models.explainer.stream('q'))),
        responses: await sent(() => (tools.model as any).bindTools([tool]).invoke('q')),
        tools: tools.withoutReasoning && (await sent(() => (tools.withoutReasoning as any).bindTools([tool]).invoke('q'))),
      };
    }

    it.each([true, false])('each is reached by every client: chat, structured, streaming, Responses and tool calling (switch %s)', async (enabled) => {
      // A name the capability table knows, so that the Responses API is used
      const requests = { prod: await clients(answerOn('azure_openai', 'prod'), enabled), 'gpt-5-mini': await clients(answerOn('azure_openai', 'gpt-5-mini'), enabled) };
      for (const [deployment, by] of Object.entries(requests)) {
        const usual = enabled ? v1(deployment) : chat(deployment);
        for (const call of [by.chat, by.structured, by.streaming, by.tools]) expect(call).toMatchObject(usual);
        expect(by.responses).toMatchObject(enabled ? usual : { address: `${AZURE}/openai/responses?api-version=2025-04-01-preview`, model: deployment });
      }
    });

    /** The usual request of a deployment, by default and with the switch on. */
    const EITHER_WAY = [
      ['by default', undefined, chat],
      ['switched on', true, v1],
    ] as const;

    it.each(EITHER_WAY)('a step with a deployment of its own, looked up by the name given for it, %s', async (_name, responsesApi, usual) => {
      const { ref, config } = answerOn('azure_openai', 'prod', { sql: { model: 'cheap', lookupModel: 'gpt-4o', temperature: 0.4 } });
      const { models, info } = await service.getPhaseModels(ref, config, { maxRetries: 0, responsesApi });
      expect(await sent(() => models.sql.invoke('q'))).toMatchObject({ ...usual('cheap'), temperature: 0.4 });
      expect(await sent(() => models.planner.invoke('q'))).toMatchObject(usual('prod'));
      expect(info.sql).toEqual({ model: 'gpt-4o', reasoningEffort: null, temperature: 0.4 });
      // `model` of the provider describes its own deployment only
      expect(info.planner.model).toBe('gpt-5.2');
    });

    it('a deployment other than that of the provider goes by its own name', async () => {
      const { ref, config } = answerOn('azure_openai', 'cheap');
      expect((await service.getPhaseModels(ref, config)).info.sql.model).toBe('cheap');
    });

    it.each(EITHER_WAY)('a plain `model` still names a model to look up and leaves the deployment (semantic model generation, benchmark arms), %s', async (_name, responsesApi, usual) => {
      const { models, info } = await service.getPhaseModels(PROVIDER, { model: 'cheap', phases: { sql: { model: 'gpt-4o' } } }, { maxRetries: 0, responsesApi });
      expect(await sent(() => models.sql.invoke('q'))).toMatchObject(usual('prod'));
      expect(await sent(() => models.default.invoke('q'))).toMatchObject(usual('prod'));
      expect(info.sql.model).toBe('gpt-4o');
    });
  });
});

describe('LlmProviderService, registered models (#1388)', () => {
  const row = { id: 'm1', model: 'gpt-4.1', name: 'Fast', steps: null, provider: { id: PROVIDER, type: 'openai', name: 'Main account' } };
  const resolved = { modelId: 'm1', providerId: PROVIDER, providerType: 'openai', providerName: 'Main account', model: 'gpt-4.1', name: 'Fast', steps: null };
  const usable = { enabled: true, provider: { enabled: true } };

  function setup(found: unknown = row) {
    const prisma = { llmModel: { findFirst: jest.fn().mockResolvedValue(found) } };
    const providers = Object.create(LlmProviderService.prototype) as LlmProviderService;
    Object.assign(providers, {
      prisma,
      CACHE_TTL_MS: 60_000,
      modelCache: new Map(),
      idByType: new Map(),
      providerCache: new Map(),
      providerListCache: null,
    });
    const service = new LlmService({ get: () => undefined } as unknown as ConfigService, providers);
    return { find: prisma.llmModel.findFirst, providers, service };
  }

  afterEach(() => jest.useRealTimers());

  it('resolveModel answers a model that is on, of a provider that is on', async () => {
    const { service, find } = setup();
    expect(await service.resolveModel('m1')).toEqual(resolved);
    expect(find.mock.calls[0][0].where).toEqual({ id: 'm1', ...usable });
  });

  it('keeps it 60 seconds, or until a provider or model changes', async () => {
    jest.useFakeTimers();
    const { service, providers, find } = setup();
    await service.resolveModel('m1');
    await service.resolveModel('m1');
    expect(find).toHaveBeenCalledTimes(1);
    providers.invalidateCache();
    await service.resolveModel('m1');
    expect(find).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(60_001);
    await service.resolveModel('m1');
    expect(find).toHaveBeenCalledTimes(3);
  });

  it('null for one that is off or gone, and asks again next time', async () => {
    const { service, find } = setup(null);
    expect(await service.resolveModel('m1')).toBeNull();
    find.mockResolvedValue(row);
    expect(await service.resolveModel('m1')).toEqual(resolved);
  });

  it('the default model, and that of a provider: its default, else the first that is on', async () => {
    const { service, providers, find } = setup();
    expect(await service.resolveDefaultModel()).toEqual(resolved);
    expect(find.mock.calls[0][0].where).toEqual({ isDefault: true, ...usable });

    const provider = jest.spyOn(providers, 'resolveProvider').mockResolvedValue({ id: PROVIDER, type: 'openai' } as never);
    expect(await service.resolveProviderModel('openai')).toEqual(resolved);
    expect(find.mock.calls[1][0]).toMatchObject({
      where: { enabled: true, provider: { enabled: true, type: 'openai' } },
      orderBy: [{ isDefault: 'desc' }, { provider: { createdAt: 'asc' } }, { providerId: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    await service.resolveProviderModel(PROVIDER);
    expect(find.mock.calls[2][0].where).toEqual({ enabled: true, provider: { enabled: true, id: PROVIDER } });
    provider.mockResolvedValue(null);
    expect(await service.resolveProviderModel('openai')).toBeNull();
  });
});

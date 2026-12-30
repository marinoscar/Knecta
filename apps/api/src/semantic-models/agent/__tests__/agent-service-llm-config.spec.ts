import { createReadContextNode } from '../nodes/read-context';
import { NO_PROGRESS } from '../run-progress';
import { ConfigService } from '@nestjs/config';
import { LlmService } from '../../../llm/llm.service';
import type { RegisteredModelFacts } from '../../../llm/registered-model-facts';
import { AgentService } from '../agent.service';
import { buildAgentGraph } from '../graph';
import { SemanticModelTracer } from '../utils/semantic-model-tracer';

jest.mock('../graph', () => ({
  buildAgentGraph: jest.fn(() => ({ stream: jest.fn(), invoke: jest.fn() })),
}));

/**
 * SMQ.3 (#311): the semantic model agent reads agentConfigs.semanticModel of
 * the resolved provider (the default one when none is passed) and gives each
 * phase its own model. Real LangChain clients are built (no network) so the
 * request parameters can be read back.
 */
describe('AgentService LLM settings (SMQ.3)', () => {
  let settings: any;
  let facts: RegisteredModelFacts[];
  let providerService: any;
  let llmService: LlmService;
  let service: AgentService;
  const prisma = {
    llmTrace: { create: jest.fn().mockResolvedValue({ id: 't' }) },
    dataConnection: { findMany: jest.fn().mockResolvedValue([{ id: 'conn', name: 'Shop', dbType: 'snowflake' }]) },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    settings = { agentConfigs: {} };
    facts = [];
    const configService = { get: jest.fn().mockReturnValue(undefined) } as unknown as ConfigService;
    providerService = {
      getDecryptedConfig: jest.fn(async (type: string) =>
        type === 'openai' ? { apiKey: 'sk-test', model: 'gpt-5.2' } : null,
      ),
      // The default provider: no provider is passed by either caller
      getDefaultProviderType: jest.fn().mockResolvedValue('openai'),
      getEnabledProviders: jest.fn().mockResolvedValue([]),
      getModelFacts: jest.fn(async () => facts),
    };
    llmService = new LlmService(configService, providerService);
    service = new AgentService(
      {} as any,
      prisma as any,
      llmService,
      { getSettings: jest.fn(async () => settings) } as any,
      { getSpecText: jest.fn().mockResolvedValue('spec') } as any,
    );
  });

  const SELECTION = [{ connectionId: 'conn', database: 'db', schema: 'public', table: 'a' }];
  const create = () =>
    service.createAgentGraph(SELECTION, 'user', 'run-1', {} as any, () => undefined);
  const modelsPassed = () => (buildAgentGraph as jest.Mock).mock.calls[0][0];
  const modelName = (m: any) => m.model ?? m.modelName;

  it('uses the provider model when nothing is configured', async () => {
    await create();
    expect(modelName(modelsPassed().describe)).toBe('gpt-5.2');
    expect(await service.describeLlm()).toEqual({ provider: 'openai', model: 'gpt-5.2' });
  });

  it('gives a run the output-token limit, and not the time limit of a call inside a request (#828, #845)', async () => {
    settings.semanticModel = { llm: { callTimeoutSeconds: 30, maxOutputTokens: 5000 } };
    await create();
    for (const model of Object.values<any>(modelsPassed())) {
      expect(model.maxTokens).toBe(5000);
      expect(model.timeout).toBeUndefined();
    }
  });

  it('a setting for the default provider changes the model of a run', async () => {
    settings.agentConfigs = { semanticModel: { openai: { model: 'gpt-5.5', temperature: 0.3 } } };
    await create();
    const models = modelsPassed();
    for (const phase of ['default', 'describe', 'relationships', 'verifier', 'metrics', 'repair']) {
      expect(modelName(models[phase])).toBe('gpt-5.5');
    }
    expect(await service.describeLlm()).toEqual({ provider: 'openai', model: 'gpt-5.5' });
  });

  it('a phase override wins over the provider-level value', async () => {
    settings.agentConfigs = {
      semanticModel: {
        openai: {
          model: 'gpt-5.5',
          reasoningLevel: 'medium',
          phases: { relationships: { model: 'gpt-5.2', reasoningLevel: 'high' }, verifier: { reasoningLevel: 'low' } },
        },
      },
    };
    const { tracer } = await create();
    const models = modelsPassed();
    expect(modelName(models.describe)).toBe('gpt-5.5');
    expect(modelName(models.relationships)).toBe('gpt-5.2');
    expect(modelName(models.verifier)).toBe('gpt-5.5');

    const info = (tracer as any).phaseInfo;
    expect(info.describe).toMatchObject({ model: 'gpt-5.5', reasoningEffort: 'medium' });
    expect(info.relationships).toMatchObject({ model: 'gpt-5.2', reasoningEffort: 'high' });
    expect(info.verifier).toMatchObject({ model: 'gpt-5.5', reasoningEffort: 'low' });
  });

  it('SMC.7, SCE.5: the graph gets the windows and shares that `read_context` refuses a context by', async () => {
    settings.agentConfigs = { semanticModel: { openai: { phases: { verifier: { model: 'gpt-4o' } } } } };
    settings.semanticModel = { context: { wholeShare: 0.3, callShare: 0.5 } };
    // 600,000 characters are about 150,000 tokens: within half of 400,000 (gpt-5.2), over half of 128,000 (gpt-4o)
    const context = 'x'.repeat(600_000);
    const { initialState } = await service.createAgentGraph(SELECTION, 'user', 'run-1', {} as any, () => undefined, undefined, undefined, context);
    expect(initialState.instructions).toBe(context);
    const generation = (buildAgentGraph as jest.Mock).mock.calls[0][6];
    expect(generation.context).toEqual({ wholeShare: 0.3, callShare: 0.5, files: { maxPdfMb: 50, maxPages: 1000 } });
    expect(generation.windows.verifier).toEqual({ phase: 'verifier', model: 'gpt-4o', windowTokens: 128_000, outputTokens: 16_000 });

    const read = createReadContextNode(NO_PROGRESS, 'run-1', generation);
    await expect(read(initialState as any)).rejects.toMatchObject({
      code: 'CONTEXT_EXCEEDS_MODEL_WINDOW',
      details: { generalTokens: 150_000, budgetTokens: 64_000, window: 128_000 },
    });
  });

  it('a stated context window wins over the built-in one, for its model only (#1390)', async () => {
    const context = 'x'.repeat(600_000);
    /** What the run knows of its windows, and why `read_context` refuses the context. */
    const run = async () => {
      (buildAgentGraph as jest.Mock).mockClear();
      const { initialState } = await service.createAgentGraph(SELECTION, 'user', 'run-1', {} as any, () => undefined, undefined, undefined, context);
      const generation = (buildAgentGraph as jest.Mock).mock.calls[0][6];
      const refusal = await createReadContextNode(NO_PROGRESS, 'run-1', generation)(initialState as any).then(() => null, (error) => error.details);
      return { windows: generation.windows, refusal };
    };
    facts = [{ provider: 'openai', model: 'another', contextWindow: 1000, prices: null }];
    expect(await run()).toMatchObject({ windows: { describe: { windowTokens: 400_000 } }, refusal: null });
    facts = [{ provider: 'openai', model: 'gpt-5.2', contextWindow: 100_000, prices: null }];
    const { windows, refusal } = await run();
    for (const phase of ['describe', 'relationships', 'verifier', 'metrics', 'repair', 'domains']) {
      expect(windows[phase]).toMatchObject({ model: 'gpt-5.2', windowTokens: 100_000, outputTokens: 16_000 });
    }
    expect(refusal).toEqual({ generalTokens: 150_000, budgetTokens: 40_000, window: 100_000 });
  });

  it('asks each model for a quarter of its stated window at most, and keeps that much for the answer (#1455)', async () => {
    settings.agentConfigs = { semanticModel: { openai: { phases: { verifier: { model: 'gpt-5.5' } } } } };
    facts = [
      { provider: 'openai', model: 'gpt-5.2', contextWindow: 16_384, prices: null },
      { provider: 'openai', model: 'gpt-5.5', contextWindow: 200_000, prices: null },
    ];
    await create();
    const { windows } = (buildAgentGraph as jest.Mock).mock.calls[0][6];
    for (const [phase, limit] of [['describe', 4_096], ['metrics', 4_096], ['verifier', 16_000]] as const) {
      expect(modelsPassed()[phase].invocationParams({}).max_completion_tokens).toBe(limit);
      expect(windows[phase].outputTokens).toBe(limit);
    }
  });

  it('ignores the Data Agent settings', async () => {
    settings.agentConfigs = { dataAgent: { openai: { model: 'gpt-5.5' } } };
    await create();
    expect(modelName(modelsPassed().describe)).toBe('gpt-5.2');
  });

  it('returns a tracer for the run and wires it into stream and invoke', async () => {
    const inner = { stream: jest.fn(), invoke: jest.fn() };
    (buildAgentGraph as jest.Mock).mockReturnValueOnce(inner);
    const { graph, tracer } = await create();
    expect(tracer).toBeInstanceOf(SemanticModelTracer);
    const own = { name: 'own' };
    await (graph as any).stream({}, { streamMode: 'updates', callbacks: [own] });
    expect(inner.stream).toHaveBeenCalledWith({}, { streamMode: 'updates', callbacks: [own, tracer] });
    await (graph as any).invoke({});
    expect(inner.invoke).toHaveBeenCalledWith({}, { callbacks: [tracer] });
  });
});

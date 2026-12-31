import { ConfigService } from '@nestjs/config';
import { ChatAnthropic } from '@langchain/anthropic';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';

/**
 * Per-phase models of semantic model generation (SMQ.3, #311). Real LangChain
 * clients are built (no network) so the request parameters can be read back.
 */
describe('LlmService semantic model phases', () => {
  let service: LlmService;

  beforeEach(() => {
    const dbConfigs: Record<string, any> = {
      openai: { apiKey: 'sk-test', model: 'gpt-5.2' },
      anthropic: { apiKey: 'sk-ant-test', model: 'claude-sonnet-4-6' },
    };
    const configService = { get: jest.fn().mockReturnValue(undefined) } as unknown as ConfigService;
    const providerService = {
      getDecryptedConfig: jest.fn(async (type: string) => dbConfigs[type] ?? null),
      getDefaultProviderType: jest.fn().mockResolvedValue('openai'),
      getEnabledProviders: jest.fn().mockResolvedValue([]),
    } as unknown as LlmProviderService;
    service = new LlmService(configService, providerService);
  });

  const params = (m: any) => m.completions.invocationParams({});

  it('builds the default model and one per phase', async () => {
    const { models, info } = await service.getSemanticModelPhaseModels('openai', undefined);
    expect(Object.keys(models).sort()).toEqual(
      ['default', 'describe', 'domains', 'metrics', 'queryDraft', 'relationships', 'repair', 'suggest', 'verifier'].sort(),
    );
    expect(info.describe.model).toBe('gpt-5.2');
  });

  it('adds no code-default effort: a phase sends what the single run model sent before', async () => {
    const before = params(await service.getChatModel('openai', { temperature: 0.2 }));
    const { models } = await service.getSemanticModelPhaseModels('openai', { temperature: 0.2 });
    for (const phase of ['describe', 'relationships', 'verifier'] as const) {
      expect(params(models[phase]).reasoning_effort).toEqual(before.reasoning_effort);
      expect(params(models[phase]).temperature).toEqual(before.temperature);
    }
    // Phases that resolve to the same settings share one instance
    expect(models.describe).toBe(models.verifier);
  });

  it('a phase entry wins over the provider-level model, effort and temperature', async () => {
    const { models, info } = await service.getSemanticModelPhaseModels('openai', {
      model: 'gpt-5.5',
      reasoningLevel: 'medium',
      phases: { describe: { model: 'gpt-5.2', reasoningLevel: 'high' } },
    });
    expect(params(models.describe).model).toBe('gpt-5.2');
    expect(params(models.describe).reasoning_effort).toBe('high');
    expect(params(models.relationships).model).toBe('gpt-5.5');
    expect(params(models.relationships).reasoning_effort).toBe('medium');
    expect(info.describe).toMatchObject({ model: 'gpt-5.2', reasoningEffort: 'high' });

    const { config } = await service.resolveSemanticModelPhaseConfig(
      'openai',
      { temperature: 0.4, phases: { verifier: { temperature: 0.9 } } },
      'verifier',
    );
    expect(config.temperature).toBe(0.9);
  });

  it('keeps thinking off for the structured relationships call on a model without structured outputs', async () => {
    const { models, info } = await service.getSemanticModelPhaseModels('anthropic', {
      model: 'claude-sonnet-4-5',
      reasoningLevel: 'adaptive',
      phases: { relationships: { reasoningLevel: '4096' } },
    });
    expect((models.relationships as ChatAnthropic).thinking?.type ?? 'disabled').toBe('disabled');
    expect(info.relationships.reasoningEffort).toBeNull();
    expect((models.describe as ChatAnthropic).thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
  });

  describe('suggest phase (SMS.2)', () => {
    it('a temperature boost raises the resolved temperature, capped at 1', async () => {
      const grounded = await service.resolveSemanticModelPhaseConfig('openai', { temperature: 0.2 }, 'suggest');
      expect(grounded.config.temperature).toBe(0.2);
      const creative = await service.resolveSemanticModelPhaseConfig('openai', { temperature: 0.2 }, 'suggest', { temperatureBoost: 0.4 });
      expect(creative.config.temperature).toBe(0.6);
      // gpt-5.2 at effort none sends a temperature
      expect(creative.info.temperature).toBe(0.6);

      const fromNothing = await service.resolveSemanticModelPhaseConfig('openai', undefined, 'suggest', { temperatureBoost: 0.4 });
      expect(fromNothing.config.temperature).toBe(0.4);
      const capped = await service.resolveSemanticModelPhaseConfig(
        'openai',
        { phases: { suggest: { temperature: 0.9 } } },
        'suggest',
        { temperatureBoost: 0.4 },
      );
      expect(capped.config.temperature).toBe(1);
    });

    it('a model that takes no temperature gets none, boost or not', async () => {
      const creative = await service.resolveSemanticModelPhaseConfig('openai', { model: 'gpt-6.1' }, 'suggest', { temperatureBoost: 0.4 });
      expect(creative.info.temperature).toBeUndefined();
      const model = await service.getChatModel('openai', creative.config);
      expect(params(model).temperature).toBeUndefined();
    });

    it('keeps thinking off for the structured suggest call on a model without structured outputs, so the temperature is sent', async () => {
      const { info } = await service.resolveSemanticModelPhaseConfig('anthropic', { model: 'claude-sonnet-4-5', reasoningLevel: 'adaptive' }, 'suggest', {
        temperatureBoost: 0.4,
      });
      expect(info.reasoningEffort).toBeNull();
      expect(info.temperature).toBe(0.4);
    });
  });
});

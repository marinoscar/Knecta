import { ConfigService } from '@nestjs/config';
import { ChatAnthropic } from '@langchain/anthropic';
import { LlmService, LlmModelConfig } from './llm.service';
import { LlmProviderService } from './llm-provider.service';

/**
 * Per-phase model and effort (DA2.9). Real LangChain clients are built (no
 * network) so the request parameters can be read back.
 */
describe('LlmService per-phase models', () => {
  let service: LlmService;
  let dbConfigs: Record<string, any>;

  beforeEach(() => {
    dbConfigs = {
      openai: { apiKey: 'sk-test', model: 'gpt-5.2' },
      anthropic: { apiKey: 'sk-ant-test', model: 'claude-sonnet-4-6' },
      azure_openai: {
        apiKey: 'az-test',
        endpoint: 'https://example.openai.azure.com',
        deployment: 'prod-deploy',
        model: 'gpt-5.5',
      },
      databricks: { host: 'db.example.com', token: 'dapi-test', endpoint: 'llama-endpoint' },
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

  describe('OpenAI defaults (nothing configured per phase)', () => {
    it('uses the lowest effort for router, repair, explainer and chart; medium for planner and sql; low for verifier', async () => {
      const { models, info } = await service.getPhaseModels('openai', undefined);

      for (const phase of ['router', 'repair', 'explainer', 'chart'] as const) {
        expect(params(models[phase]).reasoning_effort).toBe('none');
        expect(info[phase].reasoningEffort).toBe('none');
      }
      for (const phase of ['planner', 'sql'] as const) {
        expect(params(models[phase]).reasoning_effort).toBe('medium');
      }
      expect(params(models.verifier).reasoning_effort).toBe('low');
      // Provider-level model keeps the model's own default, sent explicitly
      expect(params(models.default).reasoning_effort).toBe('none');
    });

    it('sends an explicit effort on every phase model', async () => {
      const { models } = await service.getPhaseModels('openai', { model: 'gpt-6.3-astra' });
      for (const model of Object.values(models)) {
        expect(params(model).reasoning_effort).toBeDefined();
        expect(params(model).temperature).toBeUndefined();
      }
      // gpt-6.3 does not accept none: the lowest is low
      expect(params(models.explainer).reasoning_effort).toBe('low');
    });

    it('uses the provider-level effort for planner and sql when one is configured', async () => {
      const { models } = await service.getPhaseModels('openai', { reasoningLevel: 'high' });
      expect(params(models.planner).reasoning_effort).toBe('high');
      expect(params(models.sql).reasoning_effort).toBe('high');
      expect(params(models.explainer).reasoning_effort).toBe('none');
    });

    it('sends temperature only where the model and effort accept it (gpt-5.2 at none)', async () => {
      const { models, info } = await service.getPhaseModels('openai', { temperature: 0 });
      expect(params(models.explainer).temperature).toBe(0);
      expect(info.explainer.temperature).toBe(0);
      expect(params(models.sql).temperature).toBeUndefined();
      expect(info.sql.temperature).toBeUndefined();
    });
  });

  describe('phase overrides', () => {
    const config: LlmModelConfig = {
      model: 'gpt-5.2',
      reasoningLevel: 'medium',
      phases: {
        sql: { model: 'gpt-5.5', reasoningLevel: 'xhigh' },
        explainer: { reasoningLevel: 'low' },
      },
    };

    it('applies a phase model and effort, and leaves other phases on provider values', async () => {
      const { models, info } = await service.getPhaseModels('openai', config);
      expect(params(models.sql).model).toBe('gpt-5.5');
      expect(params(models.sql).reasoning_effort).toBe('xhigh');
      expect(info.sql).toEqual({ model: 'gpt-5.5', reasoningEffort: 'xhigh' });
      expect(params(models.explainer).reasoning_effort).toBe('low');
      expect(params(models.planner).model).toBe('gpt-5.2');
      expect(params(models.planner).reasoning_effort).toBe('medium');
    });

    it('getChatModelForPhase returns the phase model', async () => {
      const model: any = await service.getChatModelForPhase('openai', config, 'sql');
      expect(params(model).model).toBe('gpt-5.5');
      expect(params(model).reasoning_effort).toBe('xhigh');
    });

    it('shares one instance between phases with identical settings', async () => {
      const { models } = await service.getPhaseModels('openai', undefined);
      expect(models.router).toBe(models.explainer);
      expect(models.planner).toBe(models.sql);
      expect(models.planner).not.toBe(models.explainer);
    });

    it('a phase model without an effort the table knows gets no effort unless set for that phase', async () => {
      const { models } = await service.getPhaseModels('openai', {
        phases: { router: { model: 'custom-model' }, chart: { model: 'custom-model', reasoningLevel: 'low' } },
      });
      expect(params(models.router).reasoning_effort).toBeUndefined();
      expect(params(models.chart).reasoning_effort).toBe('low');
    });
  });

  describe('Azure OpenAI', () => {
    it('looks up capabilities by the configured model, not the deployment name', async () => {
      const { models } = await service.getPhaseModels('azure_openai', undefined);
      expect(params(models.sql).reasoning_effort).toBe('medium');
      expect(params(models.explainer).reasoning_effort).toBe('none');
      expect(params(models.explainer).temperature).toBeUndefined();
    });
  });

  describe('Anthropic', () => {
    it('keeps thinking off for structured-output phases of a model without structured outputs and applies it elsewhere', async () => {
      const { models, info } = await service.getPhaseModels('anthropic', {
        model: 'claude-sonnet-4-5',
        reasoningLevel: 'adaptive',
        phases: {
          planner: { reasoningLevel: 'adaptive' },
          explainer: { reasoningLevel: '4096' },
        },
      });
      for (const phase of ['router', 'planner', 'sql', 'chart'] as const) {
        expect((models[phase] as ChatAnthropic).thinking?.type ?? 'disabled').toBe('disabled');
        expect(info[phase].reasoningEffort).toBeNull();
      }
      expect((models.explainer as ChatAnthropic).thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
      expect(info.explainer.reasoningEffort).toBe('4096');
      // The provider-level (Navigator) model keeps the provider setting
      expect((models.default as ChatAnthropic).thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    });

    it('takes the configured level for structured-output phases of a model with structured outputs', async () => {
      const { models, info } = await service.getPhaseModels('anthropic', { reasoningLevel: 'adaptive' });
      for (const phase of ['planner', 'sql', 'research_scope'] as const) {
        expect((models[phase] as ChatAnthropic).thinking).toEqual({ type: 'adaptive' });
        expect(info[phase].reasoningEffort).toBe('adaptive');
      }
      expect((models.router as ChatAnthropic).thinking?.type ?? 'disabled').toBe('disabled');
    });
  });

  describe('other providers', () => {
    it('Databricks applies a phase model as the serving endpoint and ignores effort', async () => {
      const { models, info } = await service.getPhaseModels('databricks', {
        phases: { sql: { model: 'bigger-endpoint', reasoningLevel: 'high' } },
      });
      expect(params(models.sql).model).toBe('bigger-endpoint');
      expect(params(models.sql).reasoning_effort).toBeUndefined();
      expect(params(models.explainer).model).toBe('llama-endpoint');
      expect(info.sql.reasoningEffort).toBeNull();
    });
  });

  describe('getToolCallingModel (#848)', () => {
    const bothParams = (m: any) => ({ responses: m.useResponsesApi, effort: m.reasoning?.effort });

    it('OpenAI: the Responses API with the phase effort, and a fallback without reasoning', async () => {
      const { model, withoutReasoning } = await service.getToolCallingModel('openai', undefined, 'research_scope');
      expect(bothParams(model)).toEqual({ responses: true, effort: 'medium' });
      expect(bothParams(withoutReasoning)).toEqual({ responses: false, effort: 'none' });
      // The phase's own model, which writes the brief, uses the same API (#1562)
      const { models } = await service.getPhaseModels('openai', undefined);
      expect(bothParams(models.research_scope)).toEqual({ responses: true, effort: 'medium' });
    });

    it('takes the phase and the client options from the caller', async () => {
      const config: LlmModelConfig = { phases: { research_reflect: { model: 'gpt-6.3-astra', reasoningLevel: 'high' } } };
      const { model } = await service.getToolCallingModel('openai', config, 'research_reflect', { maxRetries: 0, timeoutMs: 5000 });
      expect(model).toMatchObject({ model: 'gpt-6.3-astra', timeout: 5000, reasoning: { effort: 'high' } });
    });

    it('OpenAI without an effort: no fallback', async () => {
      const { model, withoutReasoning } = await service.getToolCallingModel('openai', { model: 'gpt-4o' }, 'research_scope');
      expect(bothParams(model)).toEqual({ responses: true, effort: undefined });
      expect(withoutReasoning).toBeNull();
    });

    it('Azure OpenAI switched on: the Responses API at the v1 address, without an effort too (#1563)', async () => {
      const { model, withoutReasoning } = await service.getToolCallingModel('azure_openai', undefined, 'research_scope', { responsesApi: true });
      expect(bothParams(model)).toEqual({ responses: true, effort: 'medium' });
      expect(bothParams(withoutReasoning)).toEqual({ responses: true, effort: 'none' });
      for (const client of [model, withoutReasoning] as any[]) expect(client.clientConfig.baseURL).toBe('https://example.openai.azure.com/openai/v1');
    });

    it('Azure OpenAI by default: the Responses API only when the API version has it', async () => {
      const before = await service.getToolCallingModel('azure_openai', undefined, 'research_scope');
      expect(bothParams(before.model)).toEqual({ responses: false, effort: 'medium' });
      expect(bothParams(before.withoutReasoning)).toEqual({ responses: false, effort: 'none' });

      dbConfigs.azure_openai.apiVersion = '2025-04-01-preview';
      const after = await service.getToolCallingModel('azure_openai', undefined, 'research_scope');
      expect(bothParams(after.model)).toEqual({ responses: true, effort: 'medium' });
      expect((after.model as any).clientConfig.baseURL).toBe('https://example.openai.azure.com/openai');
      expect((after.withoutReasoning as any).clientConfig.baseURL).toBe('https://example.openai.azure.com/openai/deployments/prod-deploy');
    });

    it.each(['anthropic', 'databricks'])('%s: the same client as the phase, no fallback', async (provider) => {
      const { model, withoutReasoning } = await service.getToolCallingModel(provider, undefined, 'research_scope');
      const { models } = await service.getPhaseModels(provider, undefined);
      expect(JSON.stringify((model as any).invocationParams({}))).toBe(JSON.stringify((models.research_scope as any).invocationParams({})));
      expect(withoutReasoning).toBeNull();
    });
  });
});

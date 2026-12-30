import { ConflictException, HttpException } from '@nestjs/common';
import { RateLimiter } from '../../../oauth/rate-limiter';
import {
  DOMAIN_SUGGEST_RATE_LIMIT,
  domainsChatModel,
  hitDomainSuggestRateLimit,
  resolveSemanticModelAgentConfig,
} from '../domains-llm';

describe('domains-llm (shared by both domain suggestion endpoints)', () => {
  describe('resolveSemanticModelAgentConfig', () => {
    const settings = (semanticModel: Record<string, unknown>) => ({ getSettings: async () => ({ agentConfigs: { semanticModel } }) });

    it('uses the default provider when none is given', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn().mockResolvedValue('openai') };
      const r = await resolveSemanticModelAgentConfig(llm, settings({ openai: { phases: {} } }) as any);
      expect(r).toEqual({ provider: 'openai', agentConfig: { phases: {} }, client: { timeoutMs: 120_000, maxOutputTokens: 16000 }, facts: [] });
    });

    it('uses the given provider and does not ask for the default', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn() };
      const r = await resolveSemanticModelAgentConfig(llm, settings({ anthropic: { a: 1 } }) as any, 'anthropic');
      expect(r).toEqual({ provider: 'anthropic', agentConfig: { a: 1 }, client: { timeoutMs: 120_000, maxOutputTokens: 16000 }, facts: [] });
      expect(llm.getDefaultProvider).not.toHaveBeenCalled();
    });

    it('gives the time limit of a model call, and none when it is off (#828)', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn() };
      const of = async (callTimeoutSeconds: number) =>
        (await resolveSemanticModelAgentConfig(llm, { getSettings: async () => ({ semanticModel: { llm: { callTimeoutSeconds } } }) } as any, 'openai')).client;
      expect(await of(30)).toEqual({ timeoutMs: 30_000, maxOutputTokens: 16000 });
      expect(await of(0)).toEqual({ maxOutputTokens: 16000 });
    });

    it('finds the entry of an aliased provider (azure and azure_openai share one)', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn() };
      expect((await resolveSemanticModelAgentConfig(llm, settings({ azure_openai: { x: 1 } }) as any, 'azure')).agentConfig).toEqual({ x: 1 });
      expect((await resolveSemanticModelAgentConfig(llm, settings({ azure: { y: 2 } }) as any, 'azure_openai')).agentConfig).toEqual({ y: 2 });
    });

    it('carries the output-token limit of semanticModel.llm (DA6.1)', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn().mockResolvedValue('openai') };
      const get = { getSettings: async () => ({ semanticModel: { llm: { maxOutputTokens: 0 } } }) };
      expect((await resolveSemanticModelAgentConfig(llm, get as any)).client).toEqual({ timeoutMs: 120_000, maxOutputTokens: 0 });
    });

    it('has no agent config when none is stored', async () => {
      const llm = { modelFacts: jest.fn().mockResolvedValue([]), getDefaultProvider: jest.fn().mockResolvedValue('openai') };
      expect((await resolveSemanticModelAgentConfig(llm, { getSettings: async () => ({}) } as any)).agentConfig).toBeUndefined();
    });
  });

  describe('domainsChatModel', () => {
    const logger = { warn: jest.fn() };

    it('builds the chat model of the domains phase', async () => {
      const model = { model: true };
      const llm = { resolveSemanticModelPhaseConfig: jest.fn().mockResolvedValue({ config: { c: 1 } }), getChatModel: jest.fn().mockResolvedValue(model) };
      const got = await domainsChatModel(llm as any, async () => ({ provider: 'openai', agentConfig: { z: 1 }, client: { maxOutputTokens: 9 } }) as any, logger);
      expect(got).toBe(model);
      expect(llm.resolveSemanticModelPhaseConfig).toHaveBeenCalledWith('openai', { z: 1 }, 'domains');
      expect(llm.getChatModel).toHaveBeenCalledWith('openai', { c: 1 }, { maxOutputTokens: 9 });
    });

    it.each([
      ['the config cannot be resolved', async () => { throw new Error('boom'); }],
    ])('409 LLM_NOT_CONFIGURED when %s, logging the error name only', async (_why, resolve) => {
      const llm = { resolveSemanticModelPhaseConfig: jest.fn(), getChatModel: jest.fn() };
      const err = await domainsChatModel(llm as any, resolve as any, logger).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toMatchObject({ code: 'LLM_NOT_CONFIGURED' });
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('boom');
    });

    it('409 LLM_NOT_CONFIGURED when the chat model cannot be built', async () => {
      const llm = { resolveSemanticModelPhaseConfig: jest.fn().mockResolvedValue({ config: {} }), getChatModel: jest.fn().mockRejectedValue(new Error('no key')) };
      await expect(domainsChatModel(llm as any, async () => ({ provider: 'openai' }) as any, logger)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('hitDomainSuggestRateLimit', () => {
    it('allows 10 per user per window, then 429 with retryAfterSeconds', async () => {
      expect(DOMAIN_SUGGEST_RATE_LIMIT).toBe(10);
      const limiter = new RateLimiter('spec', DOMAIN_SUGGEST_RATE_LIMIT, 60_000);
      for (let i = 0; i < 10; i++) await expect(hitDomainSuggestRateLimit(limiter, 'u1')).resolves.toBeUndefined();
      let thrown: any;
      try {
        await hitDomainSuggestRateLimit(limiter, 'u1');
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(HttpException);
      expect(thrown.getStatus()).toBe(429);
      expect(thrown.getResponse().details.retryAfterSeconds).toBeGreaterThan(0);
      // Another user is not limited
      await expect(hitDomainSuggestRateLimit(limiter, 'u2')).resolves.toBeUndefined();
    });
  });
});

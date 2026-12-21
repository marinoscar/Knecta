import {
  PRICE_TABLE,
  PriceOverride,
  costOfAnswer,
  costOfCall,
  priceOf,
  priceOverrideSchema,
  priceOverridesSchema,
} from './pricing';
import { PROVIDER_TYPES } from './types/provider-config.types';

describe('pricing', () => {
  describe('PRICE_TABLE', () => {
    it('has only valid providers, non-negative prices and a source on every entry', () => {
      for (const e of PRICE_TABLE) {
        expect(PROVIDER_TYPES).toContain(e.provider);
        expect(e.inputPerMTok).toBeGreaterThanOrEqual(0);
        expect(e.outputPerMTok).toBeGreaterThanOrEqual(0);
        expect(e.source).toMatch(/^https:\/\//);
        expect(e.model).toBe(e.model.toLowerCase());
      }
    });

    it('has no duplicate provider and pattern pairs', () => {
      const keys = PRICE_TABLE.map((e) => `${e.provider}/${e.model}/${e.effectiveDate ?? ''}`);
      expect(new Set(keys).size).toBe(keys.length);
    });
  });

  describe('priceOf', () => {
    it('finds a known model by exact name', () => {
      const p = priceOf('anthropic', 'claude-opus-5-5');
      expect(p).toMatchObject({ inputPerMTok: 4, cachedInputPerMTok: 0.2, outputPerMTok: 20, origin: 'table' });
    });

    it('is case-insensitive and resolves the legacy azure alias', () => {
      expect(priceOf('OpenAI', ' GPT-4o ')?.inputPerMTok).toBe(2.5);
      expect(priceOf('azure', 'my-deploy', undefined, [
        { provider: 'azure_openai', model: 'my-deploy', inputPerMTok: 1, outputPerMTok: 2 },
      ])?.origin).toBe('override');
    });

    it('matches a dated snapshot through a wildcard pattern', () => {
      expect(priceOf('anthropic', 'claude-sonnet-4-5-20250929')).toMatchObject({ inputPerMTok: 3, outputPerMTok: 15 });
    });

    it('prefers an exact pattern over a wildcard, and the longer wildcard over a shorter one', () => {
      const overrides: PriceOverride[] = [
        { provider: 'databricks', model: '*', inputPerMTok: 1, outputPerMTok: 1 },
        { provider: 'databricks', model: 'endpoint-*', inputPerMTok: 2, outputPerMTok: 2 },
        { provider: 'databricks', model: 'endpoint-a', inputPerMTok: 3, outputPerMTok: 3 },
      ];
      expect(priceOf('databricks', 'endpoint-a', undefined, overrides)?.inputPerMTok).toBe(3);
      expect(priceOf('databricks', 'endpoint-b', undefined, overrides)?.inputPerMTok).toBe(2);
      expect(priceOf('databricks', 'other', undefined, overrides)?.inputPerMTok).toBe(1);
    });

    it('does not let a model name match a longer one', () => {
      // gpt-5.4 must not price gpt-5.4-nano with its own rates.
      expect(priceOf('openai', 'gpt-5.4-nano')?.inputPerMTok).toBe(0.2);
      expect(priceOf('openai', 'gpt-5.4-something-new')).toBeNull();
    });

    it('returns null for an unknown model or a provider with no public prices', () => {
      expect(priceOf('openai', 'gpt-99-unknown')).toBeNull();
      expect(priceOf('snowflake_cortex', 'claude-3-7-sonnet')).toBeNull();
      expect(priceOf('azure_openai', 'gpt-4o')).toBeNull();
      expect(priceOf('anthropic', '')).toBeNull();
    });

    it('lets an override replace a table price', () => {
      const p = priceOf('openai', 'gpt-4o', undefined, [
        { provider: 'openai', model: 'gpt-4o', inputPerMTok: 1, outputPerMTok: 4 },
      ]);
      expect(p).toMatchObject({ inputPerMTok: 1, outputPerMTok: 4, origin: 'override' });
    });

    it('selects the entry in effect at the given time', () => {
      const overrides: PriceOverride[] = [
        { provider: 'anthropic', model: 'claude-x', inputPerMTok: 1, outputPerMTok: 1 },
        { provider: 'anthropic', model: 'claude-x', inputPerMTok: 2, outputPerMTok: 2, effectiveDate: '2026-03-01' },
        { provider: 'anthropic', model: 'claude-x', inputPerMTok: 3, outputPerMTok: 3, effectiveDate: '2026-06-01' },
      ];
      expect(priceOf('anthropic', 'claude-x', '2026-01-15T00:00:00Z', overrides)?.inputPerMTok).toBe(1);
      expect(priceOf('anthropic', 'claude-x', new Date('2026-03-01T00:00:00Z'), overrides)?.inputPerMTok).toBe(2);
      expect(priceOf('anthropic', 'claude-x', '2026-05-31T23:59:59Z', overrides)?.inputPerMTok).toBe(2);
      expect(priceOf('anthropic', 'claude-x', '2026-07-01T00:00:00Z', overrides)?.inputPerMTok).toBe(3);
    });

    it('has no price before the first dated entry when no undated entry exists', () => {
      const overrides: PriceOverride[] = [
        { provider: 'openai', model: 'gpt-new', inputPerMTok: 1, outputPerMTok: 1, effectiveDate: '2026-06-01' },
      ];
      expect(priceOf('openai', 'gpt-new', '2026-05-01T00:00:00Z', overrides)).toBeNull();
    });
  });

  describe('costOfCall', () => {
    it('prices a known model', () => {
      // 1,000,000 in at $4 + 100,000 out at $20 = 4 + 2
      const c = costOfCall({ provider: 'anthropic', model: 'claude-opus-5-5', promptTokens: 1_000_000, completionTokens: 100_000 });
      expect(c.known).toBe(true);
      expect(c.usd).toBeCloseTo(6, 10);
    });

    it('returns usd 0 and known false for an unknown model', () => {
      expect(costOfCall({ provider: 'openai', model: 'mystery', promptTokens: 500, completionTokens: 500 })).toEqual({
        usd: 0,
        known: false,
      });
    });

    it('bills cached tokens at the cached-input price', () => {
      // gpt-4o: 400k uncached * 2.5 + 600k cached * 1.25 + 0 out = 1.0 + 0.75
      const c = costOfCall({
        provider: 'openai',
        model: 'gpt-4o',
        promptTokens: 1_000_000,
        cachedTokens: 600_000,
        completionTokens: 0,
      });
      expect(c.usd).toBeCloseTo(1.75, 10);
    });

    it('bills cached tokens at the input price when there is no cached price', () => {
      const c = costOfCall({
        provider: 'openai',
        model: 'gpt-5.2-pro',
        promptTokens: 1_000_000,
        cachedTokens: 1_000_000,
        completionTokens: 0,
      });
      expect(c.usd).toBeCloseTo(21, 10);
    });

    it('caps cached tokens at the prompt and ignores bad counts', () => {
      const c = costOfCall({
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        promptTokens: 1_000_000,
        cachedTokens: 5_000_000,
        completionTokens: -10,
      });
      expect(c.usd).toBeCloseTo(0.1, 10);
    });

    it('applies the long-context tier above the threshold', () => {
      // Haiku 5.5: 100,000 tokens is still the short tier; 100,001 is long.
      const short = costOfCall({ provider: 'anthropic', model: 'claude-haiku-5-5', promptTokens: 100_000, completionTokens: 0 });
      expect(short.usd).toBeCloseTo(0.01, 10);
      const long = costOfCall({ provider: 'anthropic', model: 'claude-haiku-5-5', promptTokens: 200_000, completionTokens: 10_000 });
      expect(long.usd).toBeCloseTo((200_000 * 0.5 + 10_000 * 2.5) / 1e6, 10);
    });

    it('uses an override price', () => {
      const overrides: PriceOverride[] = [
        { provider: 'snowflake_cortex', model: 'claude-3-7-sonnet', inputPerMTok: 2, cachedInputPerMTok: 0.5, outputPerMTok: 8 },
      ];
      const c = costOfCall(
        { provider: 'snowflake_cortex', model: 'claude-3-7-sonnet', promptTokens: 1_000_000, cachedTokens: 500_000, completionTokens: 1_000_000 },
        overrides,
      );
      expect(c).toEqual({ usd: 1 + 0.25 + 8, known: true });
    });
  });

  describe('costOfAnswer', () => {
    it('sums known calls', () => {
      const r = costOfAnswer([
        { provider: 'openai', model: 'gpt-4o', promptTokens: 1_000_000, completionTokens: 0 },
        { provider: 'openai', model: 'gpt-4o-mini', promptTokens: 0, completionTokens: 1_000_000 },
      ]);
      expect(r.known).toBe(true);
      expect(r.usd).toBeCloseTo(3.1, 10);
      expect(r).toMatchObject({ calls: 2, unpricedCalls: 0, unpricedModels: [] });
    });

    it('reports known false and a lower bound when any call has no price', () => {
      const r = costOfAnswer([
        { provider: 'openai', model: 'gpt-4o', promptTokens: 1_000_000, completionTokens: 0 },
        { provider: 'databricks', model: 'my-endpoint', promptTokens: 9_000, completionTokens: 900 },
        { provider: 'databricks', model: 'my-endpoint', promptTokens: 9_000, completionTokens: 900 },
      ]);
      expect(r.known).toBe(false);
      expect(r.usd).toBeCloseTo(2.5, 10);
      expect(r).toMatchObject({ calls: 3, unpricedCalls: 2, unpricedModels: ['databricks/my-endpoint'] });
    });

    it('is zero and known for an answer with no calls', () => {
      expect(costOfAnswer([])).toEqual({ usd: 0, known: true, calls: 0, unpricedCalls: 0, unpricedModels: [] });
    });

    it('prices each call at its own start time', () => {
      const overrides: PriceOverride[] = [
        { provider: 'openai', model: 'gpt-4o', inputPerMTok: 1, outputPerMTok: 1, effectiveDate: '2026-06-01' },
      ];
      const r = costOfAnswer(
        [
          { provider: 'openai', model: 'gpt-4o', promptTokens: 1_000_000, completionTokens: 0, startedAt: new Date('2026-05-01T00:00:00Z') },
          { provider: 'openai', model: 'gpt-4o', promptTokens: 1_000_000, completionTokens: 0, startedAt: new Date('2026-06-02T00:00:00Z') },
        ],
        overrides,
      );
      // Before the override takes effect the table's $2.50 applies.
      expect(r.usd).toBeCloseTo(3.5, 10);
      expect(r.known).toBe(true);
    });
  });

  describe('priceOverrideSchema', () => {
    it('accepts the benchmarks.prices shape', () => {
      expect(
        priceOverridesSchema.parse([
          { provider: 'azure_openai', model: 'prod-gpt-*', inputPerMTok: 2.5, cachedInputPerMTok: 1.25, outputPerMTok: 10, effectiveDate: '2026-12-01' },
          { provider: 'databricks', model: 'endpoint', inputPerMTok: 0, outputPerMTok: 0 },
        ]),
      ).toHaveLength(2);
    });

    it('rejects an unknown provider, a negative price, a bad date and extra fields', () => {
      const base = { provider: 'openai', model: 'x', inputPerMTok: 1, outputPerMTok: 1 };
      expect(priceOverrideSchema.safeParse({ ...base, provider: 'bedrock' }).success).toBe(false);
      expect(priceOverrideSchema.safeParse({ ...base, inputPerMTok: -1 }).success).toBe(false);
      expect(priceOverrideSchema.safeParse({ ...base, effectiveDate: '2026-13-45' }).success).toBe(false);
      expect(priceOverrideSchema.safeParse({ ...base, effectiveDate: '1 Dec 2026' }).success).toBe(false);
      expect(priceOverrideSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
      expect(priceOverrideSchema.safeParse({ ...base, model: '  ' }).success).toBe(false);
    });
  });
});

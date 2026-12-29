import { contextWindowOf, modelPricesSchema, withModelPrices } from './registered-model-facts';
import { costOfCall } from './pricing';

const own = { provider: 'openai_compatible', model: 'local-model', contextWindow: 32_768, prices: { inputPerMTok: 1, outputPerMTok: 2 } };

describe('what an administrator states about a registered model (#1389)', () => {
  it('the stated window wins, for this model only', () => {
    expect(contextWindowOf('openai_compatible', 'local-model')).toBeNull();
    expect(contextWindowOf('openai_compatible', 'Local-Model', own)).toBe(32_768);
    expect(contextWindowOf('openai_compatible', 'another', own)).toBeNull();
    expect(contextWindowOf('openai', 'local-model', own)).toBeNull();
    expect(contextWindowOf('openai_compatible', 'local-model', { ...own, contextWindow: null })).toBeNull();
    expect(contextWindowOf('openai_compatible', undefined, own)).toBeNull();
  });

  it('the stated prices win over the settings, and over the name of a public model', () => {
    const call = { provider: 'openai_compatible', model: 'local-model', promptTokens: 1_000_000, completionTokens: 1_000_000 };
    expect(costOfCall(call)).toEqual({ usd: 0, known: false });
    const settings = [
      { provider: 'openai_compatible' as const, model: 'local-model', inputPerMTok: 9, outputPerMTok: 9, effectiveDate: '2026-01-01' },
      { provider: 'openai_compatible' as const, model: '*', inputPerMTok: 5, outputPerMTok: 5 },
    ];
    expect(costOfCall(call, withModelPrices(settings, own))).toEqual({ usd: 3, known: true });
    expect(costOfCall({ ...call, model: 'other' }, withModelPrices(settings, own))).toEqual({ usd: 10, known: true });
    expect(withModelPrices(settings, null)).toEqual(settings);
    expect(costOfCall({ ...call, provider: 'azure' }, withModelPrices([], { ...own, provider: 'azure' }))).toEqual({ usd: 3, known: true });
  });

  it('prices are numbers of zero or more, and nothing else', () => {
    expect(modelPricesSchema.safeParse({ inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 }).success).toBe(true);
    expect(modelPricesSchema.safeParse({ inputPerMTok: -1, outputPerMTok: 0 }).success).toBe(false);
    expect(modelPricesSchema.safeParse({ inputPerMTok: 1, outputPerMTok: 0, model: 'x' }).success).toBe(false);
  });
});

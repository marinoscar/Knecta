import { contextWindowOf, modelFactsOf, modelPricesSchema, statedPrices, withBenchmarkPrices, withModelPrices } from './registered-model-facts';
import { costOfCall } from './pricing';

const own = { provider: 'openai_compatible', model: 'local-model', contextWindow: 32_768, prices: { inputPerMTok: 1, outputPerMTok: 2 } };

describe('what an administrator states about a registered model (#1389)', () => {
  it('the stated window wins, for this model only', () => {
    expect(contextWindowOf('openai_compatible', 'local-model')).toBeNull();
    expect(contextWindowOf('openai_compatible', 'Local-Model', [own])).toBe(32_768);
    expect(contextWindowOf('openai_compatible', 'another', [own])).toBeNull();
    expect(contextWindowOf('openai', 'local-model', [own])).toBeNull();
    expect(contextWindowOf('openai_compatible', 'local-model', [{ ...own, contextWindow: null }])).toBeNull();
    expect(contextWindowOf('openai_compatible', undefined, [own])).toBeNull();
  });

  it('the stated prices win over the settings, and over the name of a public model', () => {
    const call = { provider: 'openai_compatible', model: 'local-model', promptTokens: 1_000_000, completionTokens: 1_000_000 };
    expect(costOfCall(call)).toEqual({ usd: 0, known: false });
    const settings = [
      { provider: 'openai_compatible' as const, model: 'local-model', inputPerMTok: 9, outputPerMTok: 9, effectiveDate: '2026-01-01' },
      { provider: 'openai_compatible' as const, model: '*', inputPerMTok: 5, outputPerMTok: 5 },
    ];
    expect(costOfCall(call, withModelPrices(settings, [own]))).toEqual({ usd: 3, known: true });
    expect(costOfCall({ ...call, model: 'other' }, withModelPrices(settings, [own]))).toEqual({ usd: 10, known: true });
    expect(withModelPrices(settings, null)).toEqual(settings);
    expect(costOfCall({ ...call, provider: 'azure' }, withModelPrices([], [{ ...own, provider: 'azure' }]))).toEqual({ usd: 3, known: true });
  });

  it('in a benchmark the settings win over the stated prices, by pattern too, and those over the table', () => {
    const call = { provider: 'openai', model: 'gpt-4o', promptTokens: 1_000_000, completionTokens: 0 };
    const table = costOfCall(call).usd;
    const stated = statedPrices([{ ...own, provider: 'openai', model: 'gpt-4o', prices: { inputPerMTok: 77, outputPerMTok: 0 } }]);
    expect(costOfCall(call, withBenchmarkPrices([], stated)).usd).toBe(77);
    expect(costOfCall(call, withBenchmarkPrices([{ provider: 'openai', model: 'gpt-*', inputPerMTok: 5, outputPerMTok: 0 }], stated)).usd).toBe(5);
    expect(costOfCall(call, withBenchmarkPrices([], [])).usd).toBe(table);
    expect(costOfCall({ ...call, model: 'gpt-4o-mini' }, withBenchmarkPrices([], stated))).toEqual(costOfCall({ ...call, model: 'gpt-4o-mini' }));
  });

  describe('the models of a provider', () => {
    const row = (model: string, contextWindow: number | null, prices: unknown = null, steps: unknown = null) => ({ model, contextWindow, prices, steps });

    it('gives only what is stated', () => {
      expect(modelFactsOf('openai', {}, [row('a', null), row('b', 1000)])).toEqual([{ provider: 'openai', model: 'b', contextWindow: 1000, prices: null }]);
    });

    it('names an Azure OpenAI deployment as its calls do, and leaves out what two of one name do not agree on', () => {
      const config = { deployment: 'main', model: 'gpt-4o' };
      expect(modelFactsOf('azure_openai', config, [row('main', 1000)])[0].model).toBe('gpt-4o');
      const steps = { sql: { model: 'second', lookupModel: 'gpt-4.1' } };
      expect(modelFactsOf('azure_openai', config, [row('main', null, null, steps), row('second', 2000)])).toEqual([
        { provider: 'azure_openai', model: 'second', contextWindow: 2000, prices: null },
        { provider: 'azure_openai', model: 'gpt-4.1', contextWindow: 2000, prices: null },
      ]);
      const same = { sql: { model: 'second', lookupModel: 'gpt-4o' } };
      const prices = { inputPerMTok: 1, outputPerMTok: 2 };
      expect(modelFactsOf('azure_openai', config, [row('main', 1000, prices, same), row('second', 2000, prices)]).find(({ model }) => model === 'gpt-4o')).toEqual({
        provider: 'azure_openai', model: 'gpt-4o', contextWindow: null, prices,
      });
    });
  });

  it('prices are numbers of zero or more, and nothing else', () => {
    expect(modelPricesSchema.safeParse({ inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 }).success).toBe(true);
    expect(modelPricesSchema.safeParse({ inputPerMTok: -1, outputPerMTok: 0 }).success).toBe(false);
    expect(modelPricesSchema.safeParse({ inputPerMTok: 1, outputPerMTok: 0, model: 'x' }).success).toBe(false);
  });
});

import { RunUsageCounter, cachedTokensOfLlmOutput, usageOfLlmOutput } from './run-usage';

describe('usageOfLlmOutput', () => {
  it('sums the usage_metadata of every generation', () => {
    const output = {
      generations: [
        [
          { message: { usage_metadata: { input_tokens: 100, output_tokens: 20 } } },
          { message: { usage_metadata: { input_tokens: 5, output_tokens: 1 } } },
        ],
      ],
      llmOutput: { tokenUsage: { promptTokens: 999, completionTokens: 999 } },
    };
    expect(usageOfLlmOutput(output)).toEqual({ promptTokens: 105, completionTokens: 21 });
  });

  it('falls back to llmOutput.tokenUsage (OpenAI) and llmOutput.usage (Anthropic)', () => {
    expect(usageOfLlmOutput({ generations: [[{ text: 'x' }]], llmOutput: { tokenUsage: { promptTokens: 7, completionTokens: 3 } } })).toEqual({
      promptTokens: 7,
      completionTokens: 3,
    });
    expect(usageOfLlmOutput({ generations: [], llmOutput: { usage: { input_tokens: 9, output_tokens: 4 } } })).toEqual({
      promptTokens: 9,
      completionTokens: 4,
    });
  });

  it('is zero when nothing was reported, and ignores junk', () => {
    expect(usageOfLlmOutput(undefined)).toEqual({ promptTokens: 0, completionTokens: 0 });
    expect(usageOfLlmOutput({ generations: [[{ message: { usage_metadata: { input_tokens: -3, output_tokens: 'x' } } }]] })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
    });
  });
});

describe('RunUsageCounter', () => {
  it('keeps one entry per call and totals them', async () => {
    const counter = new RunUsageCounter();
    await counter.handleLLMEnd({ generations: [[{ message: { usage_metadata: { input_tokens: 10, output_tokens: 2 } } }]] });
    await counter.handleLLMEnd({ generations: [[{ message: { usage_metadata: { input_tokens: 30, output_tokens: 8 } } }]] });
    expect(counter.calls).toHaveLength(2);
    expect(counter.calls[0].at).toBeInstanceOf(Date);
    expect(counter.totals()).toEqual({ promptTokens: 40, completionTokens: 10, totalTokens: 50, cachedTokens: null, llmCalls: 2 });
  });
});

describe('cached prompt tokens (SMC.7)', () => {
  const output = (cacheRead?: unknown) => ({
    generations: [
      [
        {
          message: {
            usage_metadata: {
              input_tokens: 100,
              output_tokens: 10,
              ...(cacheRead === undefined ? {} : { input_token_details: { cache_read: cacheRead } }),
            },
          },
        },
      ],
    ],
  });

  it('is null when the provider says nothing, and 0 when it reports 0', () => {
    expect(cachedTokensOfLlmOutput(output())).toBeNull();
    expect(cachedTokensOfLlmOutput(undefined)).toBeNull();
    expect(cachedTokensOfLlmOutput(output('12'))).toBeNull();
    expect(cachedTokensOfLlmOutput(output(0))).toBe(0);
    expect(cachedTokensOfLlmOutput(output(80))).toBe(80);
  });

  it('sums over the calls that report it, without adding to the prompt tokens', async () => {
    const counter = new RunUsageCounter();
    for (const o of [output(), output(80), output(0), output(15)]) await counter.handleLLMEnd(o);
    expect(counter.calls.map((c) => c.cachedTokens)).toEqual([null, 80, 0, 15]);
    expect(counter.totals()).toMatchObject({ promptTokens: 400, totalTokens: 440, cachedTokens: 95 });
  });

  it('a run whose calls all report 0 totals 0, not null', async () => {
    const counter = new RunUsageCounter();
    await counter.handleLLMEnd(output(0));
    expect(counter.totals().cachedTokens).toBe(0);
  });
});

import { costOfCall } from '../../../llm/pricing';
import {
  DEFAULT_TRIAL_PROFILE,
  estimateBenchmark,
  profileFromTrials,
  trialCost,
  type EstimateBasis,
  type ProfileRange,
} from '../estimate';

const profile: ProfileRange = {
  median: { promptTokens: 10_000, completionTokens: 2_000, llmCalls: 4, durationMs: 30_000 },
  p90: { promptTokens: 20_000, completionTokens: 4_000, llmCalls: 5, durationMs: 60_000 },
  sampleTrials: 10,
};
const basis = (over: Partial<EstimateBasis> = {}): EstimateBasis => ({
  source: 'last_benchmark',
  benchmarkId: 'b1',
  benchmarkName: 'Nightly',
  completedAt: '2026-12-20T00:00:00.000Z',
  description: 'test',
  profile,
  schemaOnlyProfile: null,
  ...over,
});

describe('profileFromTrials', () => {
  it('median and p90 (linear interpolation) of trials that recorded every metric', () => {
    const rows = [1, 2, 3, 4, 5].map((n) => ({
      promptTokens: n * 1000,
      completionTokens: n * 100,
      llmCalls: n,
      durationMs: n * 10,
    }));
    rows.push({ promptTokens: null, completionTokens: 1, llmCalls: 1, durationMs: 1 } as any);
    const p = profileFromTrials(rows)!;
    expect(p.sampleTrials).toBe(5);
    expect(p.median).toEqual({ promptTokens: 3000, completionTokens: 300, llmCalls: 3, durationMs: 30 });
    // p90 of 1..5 at position 3.6: 4.6
    expect(p.p90).toEqual({ promptTokens: 4600, completionTokens: 460, llmCalls: 5, durationMs: 46 });
  });

  it('null when no trial recorded the metrics', () => {
    expect(profileFromTrials([])).toBeNull();
    expect(profileFromTrials([{ promptTokens: 1, completionTokens: 1, llmCalls: null, durationMs: 1 }])).toBeNull();
  });
});

describe('trialCost', () => {
  it('splits the tokens evenly over the calls and prices each call', () => {
    const perCall = costOfCall({ provider: 'openai', model: 'gpt-4o-mini', promptTokens: 2500, completionTokens: 500 });
    expect(trialCost({ provider: 'openai', model: 'gpt-4o-mini' }, profile.median)).toBeCloseTo(perCall.usd * 4, 12);
  });

  it('null for an unpriced or unresolved model; overrides price it', () => {
    expect(trialCost({ provider: 'openai', model: 'no-such-model' }, profile.median)).toBeNull();
    expect(trialCost({ provider: 'openai', model: null }, profile.median)).toBeNull();
    const usd = trialCost({ provider: 'openai', model: 'no-such-model' }, profile.median, [
      { provider: 'openai', model: 'no-such-model', inputPerMTok: 1, outputPerMTok: 10 },
    ]);
    // 10,000 input at $1/M + 2,000 output at $10/M
    expect(usd).toBeCloseTo(0.01 + 0.02, 12);
  });
});

describe('estimateBenchmark', () => {
  const overrides = [
    { provider: 'openai' as const, model: 'm-a', inputPerMTok: 1, outputPerMTok: 10 },
    { provider: 'anthropic' as const, model: 'm-b', inputPerMTok: 2, outputPerMTok: 20 },
  ];

  it('trials, spend range per arm and in total, time range, budget flag', () => {
    const e = estimateBenchmark({
      questions: 10,
      trialsPerQuestion: 3,
      arms: [
        { ref: 'a1', label: 'A', provider: 'openai', model: 'm-a', mode: 'ontology' },
        { ref: 'a2', label: 'B', provider: 'anthropic', model: 'm-b', mode: 'ontology' },
      ],
      basis: basis(),
      overrides,
      budgetUsd: 2,
    });
    expect(e.trials).toBe(60);
    // a1: median 0.01 + 0.02 = 0.03/trial, p90 0.02 + 0.04 = 0.06/trial; a2 doubles
    expect(e.perArm[0].spendUsd).toEqual({ low: 0.9, high: 1.8 });
    expect(e.perArm[1].spendUsd).toEqual({ low: 1.8, high: 3.6 });
    expect(e.spendUsd).toEqual({ low: 2.7, high: 5.4 });
    expect(e.costKnown).toBe(true);
    expect(e.durationSeconds).toEqual({ low: 60 * 30, high: 60 * 60 });
    expect(e.mayExceedBudget).toBe(true);
    expect(e.basis.source).toBe('last_benchmark');
  });

  it('an unpriced arm adds nothing and makes the estimate a lower bound', () => {
    const e = estimateBenchmark({
      questions: 1,
      trialsPerQuestion: 1,
      arms: [
        { ref: 'a1', label: 'A', provider: 'openai', model: 'm-a', mode: 'ontology' },
        { ref: 'a2', label: 'B', provider: 'openai', model: 'unknown', mode: 'ontology' },
      ],
      basis: basis(),
      overrides,
      budgetUsd: 20,
    });
    expect(e.costKnown).toBe(false);
    expect(e.perArm.map((a) => a.priced)).toEqual([true, false]);
    expect(e.spendUsd).toEqual({ low: 0.03, high: 0.06 });
    expect(e.mayExceedBudget).toBe(false);
  });

  it('a schema-only arm uses the schema-only profile when the basis has one', () => {
    const schemaOnlyProfile: ProfileRange = {
      median: { promptTokens: 1000, completionTokens: 0, llmCalls: 1, durationMs: 1000 },
      p90: { promptTokens: 1000, completionTokens: 0, llmCalls: 1, durationMs: 2000 },
      sampleTrials: 3,
    };
    const e = estimateBenchmark({
      questions: 1,
      trialsPerQuestion: 1,
      arms: [{ ref: 'c', label: 'Control', provider: 'openai', model: 'm-a', mode: 'schema_only' }],
      basis: basis({ schemaOnlyProfile }),
      overrides,
      budgetUsd: 20,
    });
    expect(e.spendUsd).toEqual({ low: 0.001, high: 0.001 });
    expect(e.durationSeconds).toEqual({ low: 1, high: 2 });
  });

  it('pack defaults are the fixture reference run, median below p90', () => {
    for (const k of ['promptTokens', 'completionTokens', 'llmCalls', 'durationMs'] as const) {
      expect(DEFAULT_TRIAL_PROFILE.median[k]).toBeLessThanOrEqual(DEFAULT_TRIAL_PROFILE.p90[k]);
    }
  });
});

import { costOfCall } from '../../../llm/pricing';
import {
  DEFAULT_TRIAL_PROFILE,
  armSemantics,
  estimateBenchmark,
  profileFromTrials,
  researchProfileFromCaps,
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
    expect(e.perArm[1].spendUsd).toBeNull();
    // At least 0.06 of 20: whether the rest passes the budget cannot be told
    expect(e.mayExceedBudget).toBeNull();
  });

  it('is unknown, not 0, when no arm has a price; the known part alone can pass the budget (#1395)', () => {
    const run = (models: string[], budgetUsd: number) =>
      estimateBenchmark({
        questions: 1,
        trialsPerQuestion: 1,
        arms: models.map((model, i) => ({ ref: `a${i}`, label: model, provider: 'openai', model, mode: 'ontology' as const })),
        basis: basis(),
        overrides,
        budgetUsd,
      });
    expect(run(['unknown'], 20)).toMatchObject({ spendUsd: null, costKnown: false, mayExceedBudget: null, perArm: [{ spendUsd: null, priced: false }] });
    expect(run(['m-a', 'unknown'], 0.05)).toMatchObject({ costKnown: false, mayExceedBudget: true });
  });

  it('prices a registered model by its own prices, and says when a step has none (#1395)', () => {
    const own = (inputPerMTok: number) => [{ provider: 'openai' as const, model: 'm-a', inputPerMTok, outputPerMTok: 0 }];
    const run = (over: object[]) =>
      estimateBenchmark({
        questions: 1,
        trialsPerQuestion: 1,
        arms: over.map((o, i) => ({ ref: `a${i}`, label: `A${i}`, provider: 'openai', model: 'm-a', mode: 'ontology' as const, ...o })),
        basis: basis(),
        overrides,
        budgetUsd: 20,
      });
    // The same name on two servers, each with its own price
    const two = run([{ overrides: own(1) }, { overrides: own(100) }]);
    expect(two.costKnown).toBe(true);
    expect(two.perArm[1].spendUsd!.low).toBeCloseTo(two.perArm[0].spendUsd!.low * 100, 6);
    expect(run([{ stepModels: ['m-a'] }]).costKnown).toBe(true);
    expect(run([{ stepModels: ['unknown'] }])).toMatchObject({ costKnown: false, spendUsd: { low: 0.03 } });
    // A deployment is priced by the name of its calls
    expect(run([{ model: 'our-deployment', pricedAs: 'm-a' }])).toMatchObject({ costKnown: true, perArm: [{ model: 'our-deployment', spendUsd: { low: 0.03 } }] });
    // A stated price of 0 is known
    expect(run([{ overrides: own(0) }])).toMatchObject({ costKnown: true, spendUsd: { low: 0, high: 0 }, mayExceedBudget: false });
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

  describe('generated semantics (BM.19)', () => {
    const arms = [
      { ref: 'gold', label: 'Gold', provider: 'openai', model: 'm-a', mode: 'ontology' as const },
      { ref: 'gen', label: 'Generated', provider: 'openai', model: 'm-a', mode: 'ontology' as const, semantics: 'generated' as const },
      { ref: 'ctl', label: 'Control', provider: 'openai', model: 'm-a', mode: 'schema_only' as const },
    ];
    const run = (generation?: Parameters<typeof estimateBenchmark>[0]['generation'], a = arms) =>
      estimateBenchmark({ questions: 1, trialsPerQuestion: 1, arms: a, basis: basis(), overrides, budgetUsd: 20, generation });

    it('no generation line without a generated arm; semantics per arm (null for schema-only)', () => {
      const e = run(undefined, [arms[0], arms[2]]);
      expect(e.generation).toBeNull();
      expect(e.perArm.map((a) => a.semantics)).toEqual(['gold', null]);
    });

    it('a separate line with the arms that use it; not part of the trial spend or the budget flag', () => {
      const generation = { cached: false, needsGeneration: true, usd: 123.456789, known: true, basis: 'last_generation' as const, lastCost: { usd: 123.456789, known: true } };
      const withLine = run(generation);
      const without = estimateBenchmark({ questions: 1, trialsPerQuestion: 1, arms, basis: basis(), overrides, budgetUsd: 20 });
      expect(withLine.perArm.map((a) => a.semantics)).toEqual(['gold', 'generated', null]);
      expect(withLine.generation).toEqual({ ...generation, usd: 123.4568, arms: ['gen'] });
      expect(withLine.spendUsd).toEqual(without.spendUsd);
      expect(withLine.mayExceedBudget).toBe(false);
    });

    it('a cached variant costs 0; with no basis the line is unknown (usd null)', () => {
      expect(run({ cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost: null }).generation).toMatchObject({
        cached: true,
        usd: 0,
        known: true,
      });
      expect(run(undefined).generation).toEqual({
        cached: false,
        needsGeneration: true,
        usd: null,
        known: false,
        basis: 'none',
        lastCost: null,
        arms: ['gen'],
      });
    });

    it('a schema-only arm marked generated has no semantics', () => {
      expect(armSemantics({ mode: 'schema_only', semantics: 'generated' })).toBeNull();
      expect(armSemantics({ mode: 'ontology' })).toBe('gold');
    });
  });

  describe('Deep research arms (DRD.2, #448)', () => {
    const caps = { maxLlmCalls: 40, maxDurationSeconds: 300, budgetUsd: 2 };
    const std = { ref: 'std', label: 'Standard', provider: 'openai', model: 'm-a', mode: 'ontology' as const };
    const res = { ...std, ref: 'res', label: 'Research', agentMode: 'deep_research' as const };

    it('the caps profile: Standard median low, maxLlmCalls calls at the p90 tokens per call and maxDurationSeconds high', () => {
      const p = researchProfileFromCaps(profile, caps);
      expect(p.median).toEqual(profile.median);
      // p90: 20,000 / 5 calls = 4,000 prompt and 800 completion per call, × 40 calls
      expect(p.p90).toEqual({ promptTokens: 160_000, completionTokens: 32_000, llmCalls: 40, durationMs: 300_000 });
      expect(p.sampleTrials).toBe(0);
    });

    const researchBasis = (spendCeilingUsd: number) =>
      basis({
        research: {
          source: 'research_caps',
          benchmarkId: null,
          benchmarkName: null,
          completedAt: null,
          description: 'caps',
          profile: researchProfileFromCaps(profile, caps),
          spendCeilingUsd,
        },
      });

    it('prices a research arm from basis.research and a standard arm as before', () => {
      const e = estimateBenchmark({ questions: 1, trialsPerQuestion: 1, arms: [std, res], basis: researchBasis(2), overrides, budgetUsd: 20 });
      expect(e.perArm[0]).not.toHaveProperty('agentMode');
      expect(e.perArm[0].spendUsd).toEqual({ low: 0.03, high: 0.06 });
      expect(e.perArm[1].agentMode).toBe('deep_research');
      // high: 160,000 × $1/M + 32,000 × $10/M
      expect(e.perArm[1].spendUsd).toEqual({ low: 0.03, high: 0.48 });
      expect(e.durationSeconds).toEqual({ low: 30 + 30, high: 60 + 300 });
      expect(e.basis.research?.source).toBe('research_caps');
    });

    it('no trial is priced above the research budget', () => {
      const e = estimateBenchmark({ questions: 2, trialsPerQuestion: 1, arms: [res], basis: researchBasis(0.25), overrides, budgetUsd: 20 });
      expect(e.perArm[0].spendUsd).toEqual({ low: 0.06, high: 0.5 });
    });

    it('without basis.research a research arm falls back to the Standard profile', () => {
      const e = estimateBenchmark({ questions: 1, trialsPerQuestion: 1, arms: [res], basis: basis(), overrides, budgetUsd: 20 });
      expect(e.perArm[0].spendUsd).toEqual({ low: 0.03, high: 0.06 });
      expect(e.perArm[0]).not.toHaveProperty('agentMode');
    });
  });

  it('pack defaults are the fixture reference run, median below p90', () => {
    for (const k of ['promptTokens', 'completionTokens', 'llmCalls', 'durationMs'] as const) {
      expect(DEFAULT_TRIAL_PROFILE.median[k]).toBeLessThanOrEqual(DEFAULT_TRIAL_PROFILE.p90[k]);
    }
  });
});

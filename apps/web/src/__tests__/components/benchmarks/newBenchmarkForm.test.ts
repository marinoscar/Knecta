// Pure helpers of the new benchmark form (issue #252): validation, body and wording.
import { describe, it, expect } from 'vitest';
import {
  effectiveArmLabel,
  formatSpendRange,
  formatTimeRange,
  formFromBenchmark,
  FALLBACK_DEFAULTS,
  generatedUnavailableReason,
  isValid,
  newArm,
  suiteHasHints,
  toCreateBody,
  toEstimateBody,
  validateForm,
  type BenchmarkFormState,
} from '../../../components/benchmarks/new/form';
import type { LLMProviderInfo } from '../../../types';
import type { BenchmarkDetail, BenchmarkGeneratedSemantics } from '../../../types/benchmarks';

const providers: LLMProviderInfo[] = [{ id: 'p1', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, model: 'gpt-5.5' }];

function state(over: Partial<BenchmarkFormState> = {}): BenchmarkFormState {
  return { name: 'Run', suite: 'knecta-fixture', categories: ['a', 'b'], arms: [newArm('p1')], trials: '3', budget: '20', timeout: '180', hints: false, ...over };
}

describe('new benchmark form helpers', () => {
  it('accepts a complete form', () => {
    expect(isValid(validateForm(state(), providers, 6))).toBe(true);
  });

  it('checks every limit the API enforces', () => {
    const e = validateForm(state({ name: ' ', categories: [], trials: '2.5', budget: '-1', timeout: '5' }), providers, 6);
    expect(e.name).toBeDefined();
    expect(e.categories).toBeDefined();
    expect(e.trials).toBe('Enter a whole number.');
    expect(e.budget).toBe('Between $0 and $100000.');
    expect(e.timeout).toBe('Between 10 and 3600.');
    expect(isValid(e)).toBe(false);
  });

  it('ignores only the name for the estimate', () => {
    const e = validateForm(state({ name: '' }), providers, 6);
    expect(isValid(e)).toBe(false);
    expect(isValid(e, true)).toBe(true);
  });

  it('refuses more than maxArms and an unknown provider', () => {
    const e = validateForm(state({ arms: [newArm('p1'), { ...newArm('gone'), label: 'x' }] }), providers, 1);
    expect(e.arms).toBe('At most 1 arms.');
    expect(e.armErrors[1].providerId).toMatch(/no longer configured/);
  });

  it('labels an arm like the API does', () => {
    expect(effectiveArmLabel(newArm('p1'), providers)).toBe('openai · gpt-5.5');
    expect(effectiveArmLabel({ ...newArm('p1', 'schema_only'), model: 'gpt-5-mini' }, providers)).toBe('openai · gpt-5-mini (control)');
  });

  it('sends categories only when the selection is narrower than the suite', () => {
    expect(toCreateBody(state(), ['a', 'b']).categories).toBeUndefined();
    expect(toCreateBody(state({ categories: ['a'] }), ['a', 'b']).categories).toEqual(['a']);
  });

  it('words spend and time', () => {
    expect(formatSpendRange(38.2, 46.1)).toBe('$38 to $46');
    expect(formatSpendRange(0.42, 1.1)).toBe('$0.42 to $1.10');
    expect(formatTimeRange(6600, 6600)).toBe('About 1 h 50 min');
    expect(formatTimeRange(1800, 3600)).toBe('30 min to 1 h');
  });
});

// ─── BM.28 (#295): semantics per arm and ontology suites ─────────────────────

function variant(over: Partial<BenchmarkGeneratedSemantics> = {}): BenchmarkGeneratedSemantics {
  return {
    key: 'knecta-fixture',
    status: 'ready',
    semanticModelId: 'gm1',
    ontology: null,
    run: null,
    generatedAt: null,
    errorMessage: null,
    stale: false,
    cacheKey: 'k',
    currentCacheKey: 'k',
    settings: null,
    usage: null,
    cost: null,
    score: null,
    ...over,
  };
}

describe('semantics and ontology suites', () => {
  it('generatedUnavailableReason: null only for a ready, current variant of a built-in suite', () => {
    expect(generatedUnavailableReason('knecta-fixture', variant())).toBeNull();
    expect(generatedUnavailableReason('knecta-fixture', variant({ stale: true }))).toMatch(/Out of date/);
    expect(generatedUnavailableReason('knecta-fixture', variant({ status: 'none' }))).toMatch(/Not generated yet/);
    expect(generatedUnavailableReason('knecta-fixture', variant({ status: 'generating' }))).toMatch(/Being generated/);
    expect(generatedUnavailableReason('knecta-fixture', variant({ status: 'failed' }))).toMatch(/failed/);
    expect(generatedUnavailableReason('knecta-fixture', undefined)).toMatch(/Checking/);
    expect(generatedUnavailableReason('knecta-fixture', null)).toMatch(/could not be read/);
    expect(generatedUnavailableReason('ontology:33333333-3333-4333-8333-333333333333', variant())).toMatch(/own semantics only/);
  });

  it('a generated arm sends semantics and gets a "(generated)" default label; schema only sends none', () => {
    const generated = { ...newArm('p1'), semantics: 'generated' as const };
    const control = { ...newArm('p1', 'schema_only'), semantics: 'generated' as const };
    expect(effectiveArmLabel(generated, providers)).toBe('openai · gpt-5.5 (generated)');
    const body = toCreateBody(state({ arms: [generated, control] }), ['a', 'b']);
    expect(body.arms).toEqual([
      { providerId: 'p1', mode: 'ontology', semantics: 'generated' },
      { providerId: 'p1', mode: 'schema_only' },
    ]);
  });

  it('refuses a generated arm while the variant is unavailable, and a schema-only arm on an ontology suite', () => {
    const generated = { ...newArm('p1'), semantics: 'generated' as const };
    const e = validateForm(state({ arms: [generated] }), providers, 6, 'Not generated yet: generate it on the suite page.');
    expect(e.armErrors[0].semantics).toBe('Not generated yet: generate it on the suite page.');
    expect(isValid(e)).toBe(false);
    expect(isValid(validateForm(state({ arms: [generated] }), providers, 6, null))).toBe(true);

    const onOntology = validateForm(state({ suite: 'ontology:33333333-3333-4333-8333-333333333333', arms: [newArm('p1', 'schema_only')] }), providers, 6);
    expect(onOntology.armErrors[0].mode).toMatch(/no schema dump/);
  });

  it('formFromBenchmark keeps each arm\'s semantics', () => {
    const source = {
      name: 'Nightly',
      suiteKey: 'knecta-fixture',
      arms: [
        { ref: 'a1', label: 'Gen', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'generated' },
        { ref: 'a2', label: 'Gold', provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
        { ref: 'a3', label: 'Control', provider: 'openai', model: 'gpt-5.5', mode: 'schema_only', semantics: null },
      ],
      trialsPerQuestion: 3,
      budgetUsd: 20,
      trialTimeoutSeconds: 180,
      questionFilter: null,
    } as unknown as BenchmarkDetail;
    const result = formFromBenchmark(source, providers, FALLBACK_DEFAULTS, 'knecta-fixture');
    expect(result.state.arms.map((a) => a.semantics)).toEqual(['generated', 'gold', 'gold']);
  });
});

describe('public pack hints (BM.29, #300)', () => {
  it('suiteHasHints: only a public pack that ships hints', () => {
    const pack = (hintsAvailable: boolean) => ({
      publicPack: { gradingRule: 'bird_ex', hintsAvailable, publisher: 'BIRD', homepage: '', licence: 'CC-BY-SA-4.0', sourceQuestions: 500, sampleSize: 150 },
    });
    expect(suiteHasHints(pack(true))).toBe(true);
    expect(suiteHasHints(pack(false))).toBe(false);
    expect(suiteHasHints({ publicPack: null })).toBe(false);
    expect(suiteHasHints({})).toBe(false);
    expect(suiteHasHints(null)).toBe(false);
  });

  it('sends hints in both bodies only for a suite with hints, off by default', () => {
    expect(toEstimateBody(state(), ['a', 'b'], true).hints).toBe(false);
    expect(toEstimateBody(state({ hints: true }), ['a', 'b'], true).hints).toBe(true);
    expect(toCreateBody(state({ hints: true }), ['a', 'b'], true).hints).toBe(true);
    // A suite without hints: never sent, whatever the state holds
    expect(toEstimateBody(state({ hints: true }), ['a', 'b'])).not.toHaveProperty('hints');
    expect(toCreateBody(state({ hints: true }), ['a', 'b'], false)).not.toHaveProperty('hints');
  });

  it('formFromBenchmark keeps hints only when the source recorded true', () => {
    const base = {
      name: 'BIRD run',
      suiteKey: 'bird-minidev',
      arms: [{ ref: 'a1', label: 'Gen', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'generated' }],
      trialsPerQuestion: 1,
      budgetUsd: 20,
      trialTimeoutSeconds: 180,
      questionFilter: null,
    };
    const run = (hints: unknown) =>
      formFromBenchmark({ ...base, hints } as unknown as BenchmarkDetail, providers, FALLBACK_DEFAULTS, 'bird-minidev').state.hints;
    expect(run(true)).toBe(true);
    expect(run(false)).toBe(false);
    expect(run(null)).toBe(false);
    expect(run(undefined)).toBe(false);
  });
});

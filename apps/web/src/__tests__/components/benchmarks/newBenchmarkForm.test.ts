// Pure helpers of the new benchmark form (issue #252): validation, body and wording.
import { describe, it, expect } from 'vitest';
import {
  effectiveArmLabel,
  formatSpendRange,
  formatTimeRange,
  isValid,
  newArm,
  toCreateBody,
  validateForm,
  type BenchmarkFormState,
} from '../../../components/benchmarks/new/form';
import type { LLMProviderInfo } from '../../../types';

const providers: LLMProviderInfo[] = [{ id: 'p1', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, model: 'gpt-5.5' }];

function state(over: Partial<BenchmarkFormState> = {}): BenchmarkFormState {
  return { name: 'Run', suite: 'knecta-fixture', categories: ['a', 'b'], arms: [newArm('p1')], trials: '3', budget: '20', timeout: '180', ...over };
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

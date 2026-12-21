// Wording of the compare page (issue #254): values, changes and the change kind.
import { describe, it, expect } from 'vitest';
import { changeKind, formatChange, formatMetricValue } from '../../../components/benchmarks/compare/compareFormat';
import { guardViews, checkView, mismatchText } from '../../../components/benchmarks/trial/trialFormat';

describe('compareFormat', () => {
  it('words each metric', () => {
    expect(formatMetricValue('accuracy', 0.867)).toBe('86.7%');
    expect(formatMetricValue('reliabilityScore', -0.2)).toBe('−0.20');
    expect(formatMetricValue('costPerCorrectUsd', 0.048, true)).toBe('at least $0.048');
    expect(formatMetricValue('latencyMedianMs', 54000)).toBe('54.0 s');
    expect(formatMetricValue('medianLlmCalls', 2.5)).toBe('2.5');
    expect(formatMetricValue('accuracy', null)).toBe('—');
  });

  it('words each change: points, signed, relative', () => {
    expect(formatChange('accuracy', { delta: 0.156, relativeChange: 0.2 })).toBe('+15.6 pts');
    expect(formatChange('reliabilityScore', { delta: 0.33, relativeChange: 0.8 })).toBe('+0.33');
    expect(formatChange('costPerCorrectUsd', { delta: -0.064, relativeChange: -0.571 })).toBe('−57%');
    expect(formatChange('latencyMedianMs', { delta: 100, relativeChange: 0.0167 })).toBe('+1.7%');
    expect(formatChange('latencyMedianMs', { delta: 500, relativeChange: null })).toBe('+500 ms');
    expect(formatChange('medianLlmCalls', { delta: -5, relativeChange: -0.7 })).toBe('−5');
    expect(formatChange('accuracy', { delta: null, relativeChange: null })).toBe('—');
  });

  it('within noise wins over the direction; same and not comparable come first', () => {
    expect(changeKind({ direction: 'better', withinNoise: false })).toBe('better');
    expect(changeKind({ direction: 'worse', withinNoise: false })).toBe('worse');
    expect(changeKind({ direction: 'worse', withinNoise: true })).toBe('noise');
    expect(changeKind({ direction: 'same', withinNoise: true })).toBe('same');
    expect(changeKind({ direction: 'not_comparable', withinNoise: false })).toBe('not_comparable');
  });
});

describe('trialFormat', () => {
  it('reads a check from pass or from an outcome', () => {
    expect(checkView({ name: 'rows', pass: false, detail: 'row count differs' })).toMatchObject({ label: 'Rows match the reference', outcome: 'failed' });
    expect(checkView({ name: 'outcome', outcome: 'passed' })).toMatchObject({ outcome: 'passed', detail: null });
    expect(checkView({ name: 'new_check' })).toMatchObject({ label: 'new check', outcome: 'unknown' });
  });

  it('words guards by what they did, never a value', () => {
    expect(guardViews({ conceptCoverage: { fired: true, checked: true, missing: 2 }, emptyResultProbe: { fired: true, probes: 1, outcome: 'still_empty', repaired: false } })).toEqual([
      { key: 'conceptCoverage', label: 'Concept coverage', fired: true, detail: '2 concepts missing' },
      { key: 'emptyResultProbe', label: 'Empty-result probe', fired: true, detail: '1 probe · outcome still empty' },
    ]);
    expect(guardViews(null)).toEqual([]);
  });

  it('words a mismatch kind', () => {
    expect(mismatchText('row_count')).toBe('The row counts differ');
    expect(mismatchText(null)).toBeNull();
  });
});

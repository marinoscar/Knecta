// MDL.9 (#1395): an arm shows the display name of its registered model, and a
// cost no price is known for reads "Unknown", never $0 or a blank.
import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { benchmarkOf, scorecardOf, type ArmSpec } from '../../utils/benchmarkFixtures';
import { BenchmarksTable } from '../../../components/benchmarks/BenchmarksTable';
import { formatMetricValue } from '../../../components/benchmarks/compare/compareFormat';
import { BenchmarkLeaderboard } from '../../../components/benchmarks/detail/BenchmarkLeaderboard';
import { BenchmarkSummaryStrip } from '../../../components/benchmarks/detail/BenchmarkSummaryStrip';
import { buildArms } from '../../../components/benchmarks/detail/arms';
import { costPoints, isPlotted, nothingPlottedText } from '../../../components/benchmarks/detail/chartData';
import { armText, costPerCorrectText, formatSpend, trialCostText } from '../../../components/benchmarks/format';
import { generationText } from '../../../components/benchmarks/new/EstimatePanel';
import type { BenchmarkDetail } from '../../../types/benchmarks';

const SPECS: ArmSpec[] = [
  { ref: 'a1', label: 'Night run', rate: 0.8 },
  { ref: 'a2', label: 'openai · gpt-main', rate: 0.7 },
];
const palette = { series: ['red', 'blue'], neutral: 'grey' };

function named(over: Partial<BenchmarkDetail> = {}): BenchmarkDetail {
  const b = benchmarkOf(SPECS, over);
  return { ...b, arms: b.arms.map((a) => (a.ref === 'a1' ? { ...a, modelId: 'm1', modelName: 'House large' } : { ...a, modelId: null, modelName: null })) };
}
const unpriced = () => {
  const card = scorecardOf(SPECS);
  return { ...card, arms: card.arms.map((a) => ({ ...a, cost: { totalUsd: null, medianPerTrialUsd: null, perCorrectUsd: null, atLeast: true } })) };
};

let restore: () => void;
beforeEach(() => {
  restore = mockViewportWidth(1440);
});
afterEach(() => restore());

describe('the words', () => {
  it('armText adds the model once, and leaves an arm without one as it is', () => {
    expect(armText({ label: 'Night run', modelName: 'House large' })).toBe('Night run · House large');
    expect(armText({ label: 'House large (control)', modelName: 'House large' })).toBe('House large (control)');
    expect(armText({ label: 'openai · gpt-main', modelName: null })).toBe('openai · gpt-main');
    expect(armText({ label: 'openai · gpt-main' })).toBe('openai · gpt-main');
  });

  it('formatSpend', () => {
    expect(formatSpend({ spentUsd: null, budgetUsd: 20, costKnown: false })).toBe('Unknown, budget $20');
    expect(formatSpend({ spentUsd: null, budgetUsd: null, costKnown: false })).toBe('Unknown');
    expect(formatSpend({ spentUsd: 0, budgetUsd: 20, costKnown: true })).toBe('$0.00 of $20');
    expect(formatSpend({ spentUsd: 6.1, budgetUsd: 30, costKnown: false })).toBe('at least $6.10 of $30');
  });

  it('a trial, also one stored as 0 before the price was known to be missing', () => {
    expect(trialCostText({ costUsd: null, costKnown: false })).toBe('Unknown');
    expect(trialCostText({ costUsd: 0, costKnown: false })).toBe('Unknown');
    expect(trialCostText({ costUsd: 0.05, costKnown: false })).toBe('at least $0.050');
    expect(trialCostText({ costUsd: 0.05, costKnown: true })).toBe('$0.050');
    // Not run yet: nothing recorded.
    expect(trialCostText({ costUsd: null, costKnown: true })).toBeNull();
  });

  it('cost per correct answer: a missing price is not a missing answer', () => {
    expect(costPerCorrectText({ perCorrectUsd: null, atLeast: true }, 4)).toBe('Unknown');
    expect(costPerCorrectText({ perCorrectUsd: null, atLeast: true }, 0)).toBe('No correct answer');
    expect(formatMetricValue('costPerCorrectUsd', null, true)).toBe('Unknown');
    expect(formatMetricValue('costPerCorrectUsd', null)).toBe('—');
    expect(formatMetricValue('accuracy', null, true)).toBe('—');
  });

  it('a generation whose model has no price is not one that never ran', () => {
    const g = { cached: false, needsGeneration: true, usd: null, known: false, lastCost: null, arms: ['a1'] };
    expect(generationText({ ...g, basis: 'last_generation' })).toEqual({ value: 'Unknown', note: expect.stringContaining('No price is known for the model of the last generation.') });
    expect(generationText({ ...g, basis: 'none' }).value).toBe('No estimate');
  });
});

describe('the list', () => {
  it('names the model of the top arm and of each arm, and an unknown spend', () => {
    render(<BenchmarksTable items={[named({ spentUsd: null, costKnown: false })]} suites={[]} />);
    expect(screen.getByText('Night run · House large')).toBeInTheDocument();
    expect(screen.getByLabelText('2 arms: Night run · House large, openai · gpt-main')).toBeInTheDocument();
    expect(screen.getByText('Unknown, budget $60')).toBeInTheDocument();
  });
});

describe('the detail page', () => {
  it('names the model on its card, and says that the cost is unknown', () => {
    const card = unpriced();
    render(<BenchmarkLeaderboard scorecard={card} arms={buildArms(named().arms, card, palette)} />);
    const arm = within(screen.getByRole('article', { name: 'Night run · House large' }));
    expect(arm.getByRole('heading', { name: 'A · Night run · House large' })).toBeInTheDocument();
    expect(arm.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'openai · gpt-main' })).toBeInTheDocument();
  });

  it('plots no arm without a price, and says why', () => {
    const card = unpriced();
    const points = costPoints(card, buildArms(named().arms, card, palette));
    expect(points.filter(isPlotted)).toEqual([]);
    expect(points.map((p) => p.costText)).toEqual(['Unknown', 'Unknown']);
    expect(nothingPlottedText(points)).toMatch(/No price is known/);
    const none = scorecardOf(SPECS.map((s) => ({ ...s, rate: 0 })));
    none.arms.forEach((a) => (a.cost.perCorrectUsd = null));
    expect(nothingPlottedText(costPoints(none, buildArms(named().arms, none, palette)))).toMatch(/No arm has a correct answer yet/);
  });

  it('an unknown spend has no bar against the budget, and one sentence says what the budget cannot do', () => {
    const show = (b: BenchmarkDetail) => render(<BenchmarkSummaryStrip benchmark={b} scorecard={undefined} arms={[]} />);
    const { unmount } = show(named({ spentUsd: null, costKnown: false }));
    const spend = within(screen.getByRole('group', { name: 'Spend' }));
    expect(spend.getByText('Unknown, budget $60')).toBeInTheDocument();
    expect(spend.getByText('No price was known for the models. The budget cannot stop a model without a price.')).toBeInTheDocument();
    expect(spend.queryByRole('progressbar')).not.toBeInTheDocument();
    unmount();
    show(named({ costKnown: false }));
    expect(screen.getByRole('progressbar', { name: 'Spend: at least $41.20 of $60' })).toBeInTheDocument();
    expect(screen.getByText(/the spend is a lower bound\. The budget cannot stop a model without a price\./)).toBeInTheDocument();
  });
});

// Administration → Benchmarks → one benchmark → Compare with baseline (issue #254,
// docs/specs/BENCHMARKS.md §10, §11.4): change chips (Better, Worse, Within
// noise, No change), fixed and broken questions linking to both sides,
// differences, unmatched arms, Set as baseline and the suite mismatch state.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { THREE_ARMS, benchmarkOf } from '../../utils/benchmarkFixtures';
import type {
  BenchmarkArmComparison,
  BenchmarkCompareMetric,
  BenchmarkCompareSide,
  BenchmarkComparison,
  BenchmarkGroupDeltas,
  BenchmarkMetricDelta,
} from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmark: vi.fn(),
  getBenchmarkComparison: vi.fn(),
  getBenchmarkSuiteQuestions: vi.fn(),
  getBenchmarkSuites: vi.fn(),
  getOntologyBenchmarkSuites: vi.fn(),
  setBenchmarkBaseline: vi.fn(),
}));

import {
  getBenchmark,
  getBenchmarkComparison,
  getBenchmarkSuiteQuestions,
  getBenchmarkSuites,
  getOntologyBenchmarkSuites,
  setBenchmarkBaseline,
} from '../../../services/benchmarks';
import { ApiError } from '../../../services/api';
import BenchmarkComparePage from '../../../pages/admin/BenchmarkComparePage';

const runner: MockUser = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run'] };
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };
const WAIT = { timeout: 3000 };

function delta(over: Partial<BenchmarkMetricDelta> = {}): BenchmarkMetricDelta {
  return { kind: 'value', higherIsBetter: true, baseline: 1, current: 1, delta: 0, relativeChange: 0, direction: 'same', withinNoise: true, ...over };
}

function deltas(over: Partial<BenchmarkGroupDeltas> = {}): BenchmarkGroupDeltas {
  const base: Record<BenchmarkCompareMetric, BenchmarkMetricDelta> = {
    accuracy: delta({
      kind: 'rate',
      baseline: 0.711,
      current: 0.867,
      delta: 0.156,
      relativeChange: 0.219,
      direction: 'better',
      withinNoise: false,
      baselineInterval: { low: 0.65, high: 0.76 },
      currentInterval: { low: 0.817, high: 0.905 },
    }),
    allTrialsPass: delta({ kind: 'rate', baseline: 0.58, current: 0.795, delta: 0.215, relativeChange: 0.37, direction: 'better', withinNoise: false }),
    reliabilityScore: delta({ baseline: 0.38, current: 0.71, delta: 0.33, relativeChange: 0.87, direction: 'better', withinNoise: false }),
    costPerCorrectUsd: delta({ higherIsBetter: false, baseline: 0.112, current: 0.048, delta: -0.064, relativeChange: -0.571, direction: 'better', withinNoise: false }),
    latencyMedianMs: delta({ higherIsBetter: false, baseline: 6000, current: 6100, delta: 100, relativeChange: 0.0167, direction: 'worse', withinNoise: true }),
    medianLlmCalls: delta({ higherIsBetter: false, baseline: 2, current: 2, delta: 0, relativeChange: 0, direction: 'same', withinNoise: true }),
    contextPackRecall: delta({ kind: 'value', baseline: 0.981, current: 0.988, delta: 0.007, relativeChange: 0.007, direction: 'better', withinNoise: true }),
  };
  return { ...base, ...over };
}

function side(over: Partial<BenchmarkCompareSide>): BenchmarkCompareSide {
  return {
    id: 'b1',
    name: 'DA3 guards, full suite',
    status: 'completed',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    commit: '1473ff3aaaaaaa',
    semanticsState: 'factory',
    semanticsFingerprint: 'f1',
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T11:06:00.000Z',
    headlineWithheld: false,
    headlineWithheldReason: null,
    ...over,
  };
}

function armComparison(over: Partial<BenchmarkArmComparison> = {}): BenchmarkArmComparison {
  return {
    current: { ref: 'a1', label: 'Ontology · gpt-5.5', mode: 'ontology' },
    baseline: { ref: 'a1', label: 'Ontology · gpt-5.5', mode: 'ontology' },
    matchedBy: 'ref',
    deltas: deltas(),
    categories: [
      { category: 'fan_out', inCurrent: true, inBaseline: true, deltas: deltas() },
      {
        category: 'cannot_answer',
        inCurrent: true,
        inBaseline: true,
        deltas: deltas({ accuracy: delta({ kind: 'rate', baseline: 0.714, current: 0.571, delta: -0.143, direction: 'worse', withinNoise: false }) }),
      },
      {
        category: 'time',
        inCurrent: true,
        inBaseline: true,
        deltas: deltas({ accuracy: delta({ kind: 'rate', baseline: 0.875, current: 0.958, delta: 0.083, direction: 'better', withinNoise: true }) }),
      },
      { category: 'scale', inCurrent: true, inBaseline: false, deltas: deltas({ accuracy: delta({ baseline: null, current: 0.5, delta: null, direction: 'not_comparable', withinNoise: false }) }) },
    ],
    comparedQuestions: 83,
    flipped: {
      fixed: [{ questionId: 'q07', category: 'fan_out', currentTrialId: 'ct7', baselineTrialId: 'bt7' }],
      broken: [{ questionId: 'q09', category: 'cannot_answer', currentTrialId: 'ct9', baselineTrialId: null }],
    },
    ...over,
  };
}

function comparison(over: Partial<BenchmarkComparison> = {}): BenchmarkComparison {
  return {
    format: 'benchmark-compare',
    version: 1,
    current: side({}),
    baseline: side({ id: 'b0', name: 'Baseline before DA2', commit: '0cb2488bbbbbbb', semanticsState: 'modified', semanticsFingerprint: 'f0' }),
    sameCommit: false,
    sameSemantics: false,
    settingsDifferences: ['dataAgent.guards.ambiguousDate.enabled', 'benchmarks.prices'],
    arms: [armComparison()],
    unmatchedArms: { current: [], baseline: [] },
    ...over,
  };
}

function visit(user: MockUser = runner, route = '/admin/settings/benchmarks/b1/compare/b0') {
  return render(
    <Routes>
      <Route path="/admin/settings/benchmarks/:id/compare/:baseline" element={<BenchmarkComparePage />} />
      <Route path="/admin/settings/benchmarks/:id" element={<p>Detail page</p>} />
    </Routes>,
    { wrapperOptions: { user, route } },
  );
}

/** The row (desktop table) of a metric or category. */
function row(name: string) {
  const cell = screen.getAllByText(name).find((el) => el.closest('tr'));
  if (!cell) throw new Error(`no row for ${name}`);
  return cell.closest('tr') as HTMLElement;
}

describe('BenchmarkComparePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkComparison).mockResolvedValue(comparison());
    vi.mocked(getBenchmark).mockResolvedValue(benchmarkOf(THREE_ARMS, { baselineId: null }));
    // Only the key and title are read (each side names its suite).
    vi.mocked(getBenchmarkSuites).mockResolvedValue([{ key: 'knecta-fixture', title: 'Knecta fixture' } as never]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getBenchmarkSuiteQuestions).mockResolvedValue({
      key: 'knecta-fixture',
      version: 3,
      categories: {},
      total: 2,
      questions: [
        { id: 'q07', question: 'Total revenue by region for 2024', category: 'fan_out', referenceSql: 'SELECT 1', expect: null, followUpOf: null, orderMatters: false, tolerance: null },
        { id: 'q09', question: 'How many returns did we process last month?', category: 'cannot_answer', referenceSql: null, expect: 'cannot_answer', followUpOf: null, orderMatters: false, tolerance: null },
      ],
    });
  });

  it('names the registered model of each side, and an unknown cost (#1395)', async () => {
    const withModel = (modelName: string) => {
      const b = benchmarkOf(THREE_ARMS, { baselineId: null });
      return { ...b, arms: b.arms.map((x) => (x.ref === 'a1' ? { ...x, label: 'Night run', modelId: 'm1', modelName } : x)) };
    };
    vi.mocked(getBenchmark).mockImplementation(async (id) => withModel(id === 'b0' ? 'House small' : 'House large'));
    const night = { ref: 'a1', label: 'Night run', mode: 'ontology' as const };
    vi.mocked(getBenchmarkComparison).mockResolvedValue(
      comparison({
        arms: [armComparison({ current: night, baseline: night, deltas: deltas({ costPerCorrectUsd: delta({ higherIsBetter: false, baseline: 0.1, current: null, delta: null, direction: 'not_comparable', atLeast: { baseline: false, current: true } }) }) })],
      }),
    );
    visit();
    await screen.findByRole('heading', { name: 'Compare with baseline' }, WAIT);
    expect((await screen.findAllByText(/Night run · House large/, undefined, WAIT)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Night run · House small/).length).toBeGreaterThan(0);
    expect(within(row('Cost per correct answer')).getByText('Unknown')).toBeInTheDocument();
  });

  it('shows both sides and a change chip per metric, with within-noise neutral', async () => {
    visit();
    await screen.findByRole('heading', { name: 'Compare with baseline' }, WAIT);
    expect(getBenchmarkComparison).toHaveBeenCalledWith('b1', 'b0');

    const baselineCard = screen.getByRole('region', { name: 'Baseline' });
    expect(within(baselineCard).getByRole('link', { name: 'Baseline before DA2' })).toHaveAttribute('href', '/admin/settings/benchmarks/b0');
    expect(within(baselineCard).getByText(/commit 0cb2488/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'This benchmark' })).getByText(/commit 1473ff3/)).toBeInTheDocument();
    await waitFor(() => expect(within(baselineCard).getByText(/^Suite Knecta fixture v3 · /)).toBeInTheDocument());

    const accuracy = row('Accuracy');
    expect(within(accuracy).getByText('71.1%')).toBeInTheDocument();
    expect(within(accuracy).getByText('86.7%')).toBeInTheDocument();
    expect(within(accuracy).getByText('+15.6 pts')).toBeInTheDocument();
    expect(within(accuracy).getByText('81.7 to 90.5')).toBeInTheDocument();
    // Better: green, with its own icon and word.
    const better = within(accuracy).getByText('Better').closest('[data-change]') as HTMLElement;
    expect(better).toHaveClass('MuiChip-colorSuccess');
    expect(within(better).getByTestId('change-icon-better')).toBeInTheDocument();

    expect(within(row('Cost per correct answer')).getByText('−57%')).toBeInTheDocument();
    // Latency got worse, but within noise: neutral, never red.
    const noise = within(row('Latency p50')).getByText('Within noise').closest('[data-change]') as HTMLElement;
    expect(noise).toHaveClass('MuiChip-colorDefault');
    expect(noise).not.toHaveClass('MuiChip-colorError');
    expect(within(row('Model calls (median)')).getByText('No change')).toBeInTheDocument();
  });

  it('compares categories: worse in red with an icon, within noise neutral, a category on one side only not comparable', async () => {
    visit();
    await screen.findByRole('heading', { name: 'Compare with baseline' }, WAIT);
    const worse = within(row('cannot_answer')).getByText('Worse').closest('[data-change]') as HTMLElement;
    expect(worse).toHaveClass('MuiChip-colorError');
    expect(within(worse).getByTestId('change-icon-worse')).toBeInTheDocument();
    expect(within(row('time')).getByText('Within noise')).toBeInTheDocument();
    expect(within(row('scale')).getByText('Not in the baseline')).toBeInTheDocument();
    expect(within(row('scale')).getByText('Not comparable')).toBeInTheDocument();
  });

  it('lists fixed and broken questions with links to the trials on both sides', async () => {
    visit();
    await screen.findByText('Total revenue by region for 2024', undefined, WAIT);
    const fixed = screen.getByRole('region', { name: /Fixed/ });
    // The accessible name starts with the visible words (axe label-content-name-mismatch, #303).
    expect(within(fixed).getByRole('link', { name: /^This trial\s?: Total revenue by region for 2024$/ })).toHaveAttribute(
      'href',
      '/admin/settings/benchmarks/b1/trials/ct7',
    );
    expect(within(fixed).getByRole('link', { name: /^Baseline trial\s?: Total revenue by region for 2024$/ })).toHaveAttribute(
      'href',
      '/admin/settings/benchmarks/b0/trials/bt7',
    );
    const broken = screen.getByRole('region', { name: /Broken/ });
    expect(within(broken).getByText('How many returns did we process last month?')).toBeInTheDocument();
    expect(within(broken).getByText('No baseline trial')).toBeInTheDocument();
  });

  it('shows commit, semantics and settings differences (keys only)', async () => {
    visit();
    const section = await screen.findByRole('region', { name: 'What else differs' }, WAIT);
    expect(within(section).getByText('Different commits')).toBeInTheDocument();
    expect(within(section).getByText('Different semantics')).toBeInTheDocument();
    expect(within(section).getByText('dataAgent.guards.ambiguousDate.enabled')).toBeInTheDocument();
    expect(within(section).getByText(/2 settings differ/)).toBeInTheDocument();
  });

  it('a long settings key wraps inside its chip instead of widening the page (#303)', async () => {
    const long = 'agentConfigs.dataAgent.anthropic.phases.sql.reasoningLevel';
    vi.mocked(getBenchmarkComparison).mockResolvedValue(comparison({ settingsDifferences: [long] }));
    visit();
    const section = await screen.findByRole('region', { name: 'What else differs' }, WAIT);
    const label = within(section).getByText(long);
    expect(label).toHaveClass('MuiChip-label');
    expect(getComputedStyle(label).whiteSpace).toBe('normal');
    expect(getComputedStyle(label).overflowWrap).toBe('anywhere');
    expect(getComputedStyle(label.closest('.MuiChip-root')!).maxWidth).toBe('100%');
  });

  it('lists unmatched arms on each side', async () => {
    vi.mocked(getBenchmarkComparison).mockResolvedValue(
      comparison({
        unmatchedArms: {
          current: [{ ref: 'a3', label: 'Schema only · gpt-5.5', mode: 'schema_only' }],
          baseline: [{ ref: 'a9', label: 'Ontology · o3', mode: 'ontology' }],
        },
      }),
    );
    visit();
    const section = await screen.findByRole('region', { name: 'Arms not compared' }, WAIT);
    expect(within(within(section).getByRole('list', { name: 'Only in this benchmark' })).getByText('Schema only · gpt-5.5 · Schema only (control)')).toBeInTheDocument();
    expect(within(within(section).getByRole('list', { name: 'Only in the baseline' })).getByText('Ontology · o3 · Ontology')).toBeInTheDocument();
  });

  it('has no unmatched-arms section when every arm matched', async () => {
    visit();
    await screen.findByRole('region', { name: 'What else differs' }, WAIT);
    expect(screen.queryByRole('region', { name: 'Arms not compared' })).not.toBeInTheDocument();
  });

  it('switches between matched arms', async () => {
    const user = userEvent.setup();
    vi.mocked(getBenchmarkComparison).mockResolvedValue(
      comparison({
        arms: [
          armComparison(),
          armComparison({
            current: { ref: 'a2', label: 'Ontology · sonnet-5.5', mode: 'ontology' },
            baseline: { ref: 'a2', label: 'Ontology · sonnet-5.5', mode: 'ontology' },
            flipped: { fixed: [], broken: [] },
          }),
        ],
      }),
    );
    visit();
    await screen.findByRole('region', { name: /Fixed/ }, WAIT);
    await user.click(screen.getByRole('combobox', { name: 'Arm' }));
    await user.click(await screen.findByRole('option', { name: 'Ontology · sonnet-5.5' }));
    expect(await screen.findByText('No question went from failing to passing.')).toBeInTheDocument();
  });

  it('replaces accuracy figures when a headline is withheld', async () => {
    vi.mocked(getBenchmarkComparison).mockResolvedValue(comparison({ current: side({ headlineWithheld: true, headlineWithheldReason: '13% of calls got no output' }) }));
    visit();
    await screen.findByText(/Headline withheld: 13% of calls got no output/, undefined, WAIT);
    expect(within(row('Accuracy')).getAllByText('Withheld')).toHaveLength(2);
    expect(within(row('Accuracy')).getByText('Not comparable')).toBeInTheDocument();
    // Cost is still compared.
    expect(within(row('Cost per correct answer')).getByText('Better')).toBeInTheDocument();
  });

  it('sets the baseline (benchmarks:run)', async () => {
    const user = userEvent.setup();
    vi.mocked(setBenchmarkBaseline).mockResolvedValue(benchmarkOf(THREE_ARMS, { baselineId: 'b0' }));
    visit();
    await user.click(await screen.findByRole('button', { name: 'Set as baseline' }, WAIT));
    await waitFor(() => expect(setBenchmarkBaseline).toHaveBeenCalledWith('b1', 'b0'));
    expect(await screen.findByText(/Baseline saved/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Saved as baseline' })).toBeDisabled();
    expect(screen.getByText('The saved baseline of this benchmark')).toBeInTheDocument();
  });

  it('shows the stored baseline as saved', async () => {
    vi.mocked(getBenchmark).mockResolvedValue(benchmarkOf(THREE_ARMS, { baselineId: 'b0' }));
    visit();
    expect(await screen.findByRole('button', { name: 'Saved as baseline' }, WAIT)).toBeDisabled();
  });

  it('hides Set as baseline without benchmarks:run', async () => {
    visit(reader);
    await screen.findByRole('region', { name: 'What else differs' }, WAIT);
    expect(screen.queryByRole('button', { name: 'Set as baseline' })).not.toBeInTheDocument();
  });

  it('shows its own state for 409 BENCHMARK_SUITE_MISMATCH', async () => {
    vi.mocked(getBenchmarkComparison).mockRejectedValue(
      new ApiError('Benchmarks of different suites or suite versions cannot be compared.', 409, 'BENCHMARK_SUITE_MISMATCH'),
    );
    visit();
    expect(await screen.findByText('These benchmarks cannot be compared', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/different suites or suite versions/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the benchmark' })).toHaveAttribute('href', '/admin/settings/benchmarks/b1');
    expect(screen.queryByRole('button', { name: 'Set as baseline' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows other errors with Retry', async () => {
    const user = userEvent.setup();
    vi.mocked(getBenchmarkComparison).mockRejectedValueOnce(new ApiError('Benchmark b0 not found', 404));
    visit();
    expect(await screen.findByText('Benchmark b0 not found', undefined, WAIT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByRole('region', { name: 'What else differs' }, WAIT)).toBeInTheDocument();
  });
});

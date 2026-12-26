// Administration → Benchmarks → one benchmark (issue #253, docs/specs/BENCHMARKS.md §9, §11.3):
// live, completed, cancelled, failed and headline-withheld states; one and six
// arms; ontology lift; charts with their tables; cancel, delete, export; the
// trials filters and the question grid.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { THREE_ARMS, benchmarkOf, scorecardOf, trialOf, type ArmSpec } from '../../utils/benchmarkFixtures';

vi.mock('@mui/x-charts', () => ({
  BarChart: (props: { series: Array<{ label: string }> }) => <div data-testid="bar-chart" data-series={props.series.length} />,
  ChartContainer: (props: { children: unknown; series: unknown[] }) => <div data-testid="scatter-chart" data-series={props.series.length} />,
  ChartsGrid: () => null,
  ChartsXAxis: () => null,
  ChartsYAxis: () => null,
  ScatterPlot: () => null,
  useXScale: () => (v: number) => v,
  useYScale: () => (v: number) => v,
}));

vi.mock('../../../services/benchmarks', () => ({
  getBenchmark: vi.fn(),
  getBenchmarkScorecard: vi.fn(),
  getBenchmarkSuiteQuestions: vi.fn(),
  getBenchmarkSuites: vi.fn(),
  getOntologyBenchmarkSuites: vi.fn(),
  getBenchmarks: vi.fn(),
  getBenchmarkTrials: vi.fn(),
  cancelBenchmark: vi.fn(),
  deleteBenchmark: vi.fn(),
  exportBenchmark: vi.fn(),
}));

import {
  cancelBenchmark,
  deleteBenchmark,
  exportBenchmark,
  getBenchmark,
  getBenchmarkScorecard,
  getBenchmarkSuiteQuestions,
  getBenchmarkSuites,
  getOntologyBenchmarkSuites,
  getBenchmarkTrials,
  getBenchmarks,
} from '../../../services/benchmarks';
import BenchmarkDetailPage from '../../../pages/admin/BenchmarkDetailPage';
import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';
import { BRAND_SERIES } from '../../../theme';
import type { BenchmarkDetail } from '../../../types/benchmarks';
import type { BenchmarkScorecard } from '../../../types/benchmark-scorecard';

const runner: MockUser = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run'] };
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };

function Where() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function visit(user: MockUser = runner) {
  return render(
    <>
      <Routes>
        <Route path="/admin/settings/benchmarks/:id" element={<BenchmarkDetailPage />} />
        <Route path="/admin/settings/benchmarks" element={<div>Benchmarks list</div>} />
      </Routes>
      <Where />
    </>,
    { wrapperOptions: { user, route: '/admin/settings/benchmarks/b1' } },
  );
}

function setup(benchmark: BenchmarkDetail, scorecard: BenchmarkScorecard) {
  vi.mocked(getBenchmark).mockResolvedValue(benchmark);
  vi.mocked(getBenchmarkScorecard).mockResolvedValue(scorecard);
}

let restoreViewport: (() => void) | null = null;

describe('BenchmarkDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreViewport = mockViewportWidth(1440);
    vi.mocked(getBenchmarkSuiteQuestions).mockResolvedValue({
      key: 'knecta-fixture',
      version: 3,
      categories: { single_table: 1, join_2: 1 },
      total: 2,
      questions: [
        { id: 'q01', question: 'How many stores are there?', category: 'single_table', referenceSql: 'SELECT 1', expect: null, followUpOf: null, orderMatters: false, tolerance: null },
        { id: 'q02', question: 'How many orders shipped in March 2024?', category: 'join_2', referenceSql: 'SELECT 2', expect: null, followUpOf: null, orderMatters: false, tolerance: null },
      ],
    });
    vi.mocked(getBenchmarks).mockResolvedValue({
      items: [
        { ...benchmarkOf(THREE_ARMS), id: 'b0', name: 'Baseline before DA3' },
        { ...benchmarkOf(THREE_ARMS), id: 'b9', name: 'Live other', status: 'running' },
        { ...benchmarkOf(THREE_ARMS), id: 'b8', name: 'Older suite version', suiteVersion: '2' },
      ],
      total: 3,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    });
    vi.mocked(getBenchmarkTrials).mockResolvedValue({ items: [trialOf()], total: 1, page: 1, pageSize: 50, totalPages: 1 });
    // Only the key and title are read (the facts line names the suite).
    vi.mocked(getBenchmarkSuites).mockResolvedValue([{ key: 'knecta-fixture', title: 'Knecta fixture' } as never]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([{ key: 'ontology:o-1', title: 'Sales knowledge graph' } as never]);
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
    vi.useRealTimers();
  });

  it.each([
    [true, /3 trials each · hints given to every arm · commit 1473ff3/],
    [false, /3 trials each · no hints · commit 1473ff3/],
  ])('shows the hints setting the config records (%s; BM.29, #300)', async (hints, line) => {
    setup({ ...benchmarkOf(THREE_ARMS), hints }, scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  it('says nothing about hints when the config does not record them', async () => {
    setup({ ...benchmarkOf(THREE_ARMS), hints: null }, scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByText(/3 trials each · commit 1473ff3/)).toBeInTheDocument();
    expect(screen.queryByText(/hints/)).not.toBeInTheDocument();
  });

  it('completed: header, summary strip, leaderboard, lift, charts with tables and the question lists', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByRole('heading', { level: 1, name: 'DA3 guards, full suite' })).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Factory')).toBeInTheDocument();
    expect(await screen.findByText(/Suite Knecta fixture v3 · 2 questions · 3 arms · 3 trials each · commit 1473ff3/)).toHaveTextContent(/commit 1473ff3 · started .+ · 1 h 52 min/);

    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(within(summary).getByText('747 of 747')).toBeInTheDocument();
    expect(within(summary).getByText('548 passed · 193 failed · 6 error')).toBeInTheDocument();
    expect(within(summary).getByText('Healthy')).toBeInTheDocument();
    expect(within(summary).getByText(/0\.8% of the trials that ran ended in an error \(limit 5%\)/)).toBeInTheDocument();
    expect(within(summary).getByText('$41.20 of $60')).toBeInTheDocument();
    expect(within(summary).getByText('+31.3 points')).toBeInTheDocument();
    expect(within(summary).getByText(/27 questions fixed, 2 broken/)).toBeInTheDocument();

    const leader = screen.getByRole('article', { name: 'Ontology · gpt-5.5' });
    expect(within(leader).getByText('86.7%')).toBeInTheDocument();
    expect(within(leader).getByText('accuracy · 81.7 to 90.7')).toBeInTheDocument();
    expect(within(leader).getByText('Most accurate')).toBeInTheDocument();
    expect(within(leader).getByText('Tied')).toBeInTheDocument();
    expect(within(leader).getByText('All 3 trials pass')).toBeInTheDocument();
    expect(within(leader).getByText('+0.71')).toBeInTheDocument();
    expect(within(leader).getByText('$0.048')).toBeInTheDocument();
    expect(within(leader).getByText('6.9 s · 14.2 s')).toBeInTheDocument();
    expect(within(leader).getByText('98.8%')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Ontology · sonnet-5.5' })).getByText('Cheapest per correct')).toBeInTheDocument();
    const control = screen.getByRole('article', { name: 'Schema only · gpt-5.5' });
    expect(within(control).getByText('Control')).toBeInTheDocument();
    expect(within(control).getByText('Not applicable')).toBeInTheDocument();

    // Charts: role img, described by a table of the same numbers; a legend.
    const bars = await screen.findByTestId('bar-chart');
    expect(bars).toHaveAttribute('data-series', '3');
    for (const name of [/Accuracy by category, percent/, /Accuracy against cost per correct answer, one point/]) {
      const img = screen.getByRole('img', { name });
      const table = document.getElementById(img.getAttribute('aria-describedby')!);
      expect(table?.tagName).toBe('TABLE');
    }
    expect(screen.getAllByRole('list', { name: 'Legend' }).length).toBeGreaterThan(0);
    expect(await screen.findByTestId('scatter-chart')).toBeInTheDocument();

    // Not always passed, with the question text and a trial link.
    const nap = screen.getByRole('region', { name: 'Questions that did not always pass' });
    expect(await within(nap).findByText('How many orders shipped in March 2024?')).toBeInTheDocument();
    expect(within(nap).getByText('Joined on order date, not ship date')).toBeInTheDocument();
    expect(within(nap).getByRole('link', { name: /Open trial/ })).toHaveAttribute('href', '/admin/settings/benchmarks/b1/trials/t-q02');

    // Ended: Delete and Run again; no Cancel.
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Run again' })).toHaveAttribute('href', '/admin/settings/benchmarks/new?from=b1');
  });

  it('arm colours follow the configured order, and a control arm is the neutral grey', async () => {
    const { buildArms } = await import('../../../components/benchmarks/detail/arms');
    const card = scorecardOf(THREE_ARMS);
    // The scorecard ranks a2 first: the colours still follow the configuration.
    const reversed = { ...card, arms: [card.arms[1], card.arms[0], card.arms[2]] };
    const arms = buildArms(benchmarkOf(THREE_ARMS).arms, reversed, BRAND_SERIES.light);
    expect(arms.map((a) => [a.ref, a.letter, a.color])).toEqual([
      ['a1', 'A', BRAND_SERIES.light.series[0]],
      ['a2', 'B', BRAND_SERIES.light.series[1]],
      ['a3', 'C', BRAND_SERIES.light.neutral],
    ]);
  });

  it('running: progress, polling every 5 seconds, Cancel with confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const live = benchmarkOf(THREE_ARMS, { status: 'running', completedAt: null, progress: { total: 747, done: 212, byVerdict: { pass: 150, fail: 60, error: 2, skipped: 0 } } });
    setup(live, scorecardOf(THREE_ARMS));
    vi.mocked(cancelBenchmark).mockResolvedValue({ ...live, status: 'cancelled' });
    visit();
    expect(await screen.findByText('Running · 212 of 747')).toBeInTheDocument();
    expect(screen.getByText(/Updating every 5 seconds/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '212 of 747 trials done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Compare with/ })).toBeDisabled();

    const calls = vi.mocked(getBenchmark).mock.calls.length;
    await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS);
    await waitFor(() => expect(vi.mocked(getBenchmark).mock.calls.length).toBeGreaterThan(calls));

    vi.useRealTimers();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this benchmark?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel benchmark' }));
    await waitFor(() => expect(cancelBenchmark).toHaveBeenCalledWith('b1'));
  });

  it('queued: says so, health and lift not measured yet', async () => {
    const queued = benchmarkOf(THREE_ARMS, { status: 'queued', startedAt: null, completedAt: null, progress: { total: 747, done: 0, byVerdict: { pass: 0, fail: 0, error: 0, skipped: 0 } } });
    const empty = scorecardOf(
      THREE_ARMS.map((a) => ({ ...a, rate: null })),
      { health: { executedTrials: 0, errorTrials: 0, errorRate: null, maxErrorRate: 0.05, headlineWithheld: false, reason: null }, ontologyLift: [{ controlArmRef: 'a3', ontologyArmRef: 'a1', accuracyDeltaPoints: null, fixedQuestionIds: [], brokenQuestionIds: [] }] },
    );
    setup(queued, empty);
    visit();
    expect(await screen.findByText(/Queued: the benchmark starts when the runner is free/)).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(await within(summary).findAllByText('Not measured yet')).toHaveLength(2);
    expect(screen.getAllByText('Nothing judged yet').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('cancelled: says so and offers Delete', async () => {
    setup(benchmarkOf(THREE_ARMS, { status: 'cancelled', cancelledAt: '2026-12-21T10:00:00.000Z' }), scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByText(/^Cancelled on .*Trials that had not run were skipped/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('failed: shows the error message', async () => {
    setup(benchmarkOf(THREE_ARMS, { status: 'failed', errorMessage: 'The API restarted during the run' }), scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByText(/This benchmark stopped with an error: The API restarted during the run/)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('headline withheld: no accuracy figure anywhere, the reason instead', async () => {
    const reason = '13% of trials got no model output (limit 5%)';
    const card = scorecardOf(THREE_ARMS, { health: { executedTrials: 747, errorTrials: 97, errorRate: 0.13, maxErrorRate: 0.05, headlineWithheld: true, reason } });
    setup(benchmarkOf(THREE_ARMS, { headlineWithheld: true, headlineWithheldReason: reason }), card);
    visit();
    await screen.findByRole('article', { name: 'Ontology · gpt-5.5' });
    expect(screen.getAllByText('Headline withheld').length).toBeGreaterThanOrEqual(4);
    expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
    expect(screen.queryByText('86.7%')).not.toBeInTheDocument();
    expect(screen.queryByText('+31.3 points')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bar-chart')).not.toBeInTheDocument();
  });

  it('one arm: one card, and ontology lift reads Not measured', async () => {
    const one: ArmSpec[] = [{ ref: 'a1', label: 'Ontology · gpt-5.5', rate: 0.9, leader: true }];
    setup(benchmarkOf(one, { ontologyLift: null }), scorecardOf(one));
    visit();
    expect(await screen.findAllByRole('article')).toHaveLength(1);
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(within(summary).getByText('Not measured')).toBeInTheDocument();
    expect(within(summary).getByText(/Add a schema-only arm with the same model/)).toBeInTheDocument();
  });

  it('six arms: six cards with letters A to F and six bar series', async () => {
    const six: ArmSpec[] = Array.from({ length: 6 }, (_, i) => ({ ref: `a${i + 1}`, label: `Arm ${i + 1}`, rate: 0.9 - i * 0.05, mode: i === 5 ? 'schema_only' : 'ontology' }));
    setup(benchmarkOf(six), scorecardOf(six, { ontologyLift: [] }));
    visit();
    expect(await screen.findAllByRole('article')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: 'F · Arm 6' })).toBeInTheDocument();
    expect(await screen.findByTestId('bar-chart')).toHaveAttribute('data-series', '6');
  });

  it('delete: confirms, can delete the trial chats too, and goes back to the list', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    vi.mocked(deleteBenchmark).mockResolvedValue(undefined);
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this benchmark?' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Also delete the chats its trials ran in' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBenchmark).toHaveBeenCalledWith('b1', { deleteChats: true }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin/settings/benchmarks'));
  });

  it('delete without the chats option keeps them', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    vi.mocked(deleteBenchmark).mockResolvedValue(undefined);
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteBenchmark).toHaveBeenCalledWith('b1', { deleteChats: false }));
  });

  it('a reader sees Export and Compare but no Cancel, Delete or Run again', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    visit(reader);
    await screen.findByRole('heading', { level: 1, name: 'DA3 guards, full suite' });
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Run again' })).not.toBeInTheDocument();
  });

  it('export: JSON and CSV download the file the API sends', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    vi.mocked(exportBenchmark).mockResolvedValue({ blob: new Blob(['a,b']), filename: 'benchmark-b1.csv' });
    const createUrl = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(window.URL, { createObjectURL: createUrl, revokeObjectURL: revoke });
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(exportBenchmark).toHaveBeenCalledWith('b1', 'csv'));
    await waitFor(() => expect(createUrl).toHaveBeenCalled());
    expect(await screen.findByText('Exported as CSV')).toBeInTheDocument();
  });

  it('compare with…: lists ended benchmarks on the same suite version only', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    const user = userEvent.setup();
    visit();
    await screen.findByRole('heading', { level: 1, name: 'DA3 guards, full suite' });
    await waitFor(() => expect(getBenchmarks).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: /Compare with/ }));
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Baseline before DA3');
    expect(items[0]).toHaveAttribute('href', '/admin/settings/benchmarks/b1/compare/b0');
  });

  it('trials: filters by verdict, and a grid cell narrows them to its question and arm', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    const user = userEvent.setup();
    visit();
    const trials = await screen.findByRole('region', { name: 'Trials' });
    await waitFor(() => expect(getBenchmarkTrials).toHaveBeenCalledWith('b1', { page: 1, pageSize: 50 }));
    expect(await within(trials).findByText('Joined on order date, not ship date')).toBeInTheDocument();
    expect(within(trials).getByText('Fail')).toBeInTheDocument();

    await user.click(within(trials).getByRole('combobox', { name: 'Verdict' }));
    await user.click(await screen.findByRole('option', { name: 'Fail' }));
    await waitFor(() => expect(getBenchmarkTrials).toHaveBeenLastCalledWith('b1', { page: 1, pageSize: 50, verdict: 'fail' }));

    const grid = screen.getByRole('region', { name: 'Every question, every arm' });
    const cell = within(grid).getByRole('button', { name: /^q02 .*Ontology · sonnet-5\.5: None pass, 0 of 3 judged trials passed/ });
    expect(cell).toHaveAttribute('data-state', 'none');
    await user.click(cell);
    await waitFor(() => expect(getBenchmarkTrials).toHaveBeenLastCalledWith('b1', { page: 1, pageSize: 50, arm: 'a2', question: 'q02' }));
    expect(within(trials).getByText(/^Question: How many orders shipped/)).toBeInTheDocument();
  });

  it('not always passed: filters by arm and outcome', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    const user = userEvent.setup();
    visit();
    const nap = await screen.findByRole('region', { name: 'Questions that did not always pass' });
    expect(within(nap).getByText('Showing 1 of 1')).toBeInTheDocument();
    // a1 is mixed on q02: "None passed" on a1 leaves nothing.
    await user.click(within(nap).getByRole('combobox', { name: 'Arm' }));
    await user.click(await screen.findByRole('option', { name: 'A · Ontology · gpt-5.5' }));
    await user.click(within(nap).getByRole('combobox', { name: 'Outcome' }));
    await user.click(await screen.findByRole('option', { name: 'None passed' }));
    expect(within(nap).getByText('Showing 0 of 1')).toBeInTheDocument();
    expect(within(nap).getByText('No question matches these filters.')).toBeInTheDocument();
    await user.click(within(nap).getByRole('combobox', { name: 'Outcome' }));
    await user.click(await screen.findByRole('option', { name: 'Some passed' }));
    expect(within(nap).getByText('Showing 1 of 1')).toBeInTheDocument();
  });

  it("an ontology suite's facts line names the ontology and its version without a v (#303)", async () => {
    setup(benchmarkOf(THREE_ARMS, { suiteKey: 'ontology:o-1', suiteVersion: 'vq:3f9a1c0123456789abcdef0123456789' }), scorecardOf(THREE_ARMS));
    visit();
    expect(await screen.findByText(/^Suite Sales knowledge graph · vq:3f9a1c · /)).toBeInTheDocument();
    expect(screen.queryByText(/ontology:o-1|vvq/)).not.toBeInTheDocument();
  });

  it('reason codes read as words in the trials and the questions that did not always pass (#303)', async () => {
    const card = scorecardOf(THREE_ARMS);
    setup(benchmarkOf(THREE_ARMS), { ...card, notAlwaysPassed: card.notAlwaysPassed.map((q) => ({ ...q, mostCommonReason: 'wrong_result' })) });
    vi.mocked(getBenchmarkTrials).mockResolvedValue({ items: [trialOf({ failureReason: 'wrong_result' })], total: 1, page: 1, pageSize: 50, totalPages: 1 });
    visit();
    const trials = await screen.findByRole('region', { name: 'Trials' });
    expect(await within(trials).findByText('wrong result')).toBeInTheDocument();
    const nap = screen.getByRole('region', { name: 'Questions that did not always pass' });
    expect(within(nap).getByText('wrong result')).toBeInTheDocument();
    expect(screen.queryByText('wrong_result')).not.toBeInTheDocument();
  });

  it('the accuracy-against-cost table scrolls in a named region that takes keyboard focus (#303)', async () => {
    setup(benchmarkOf(THREE_ARMS), scorecardOf(THREE_ARMS));
    visit();
    const region = await screen.findByRole('region', { name: 'Accuracy against cost, as a table' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).getByRole('table', { name: 'Accuracy against cost per correct answer' })).toBeInTheDocument();
    // The Arm column has a minimum width and breaks between words only.
    const arm = within(region).getByRole('rowheader', { name: /^A · Ontology · gpt-5\.5$/ });
    expect(getComputedStyle(arm).overflowWrap).toBe('break-word');
    expect(getComputedStyle(arm).minWidth).toBe('112px');
  });

  it('a benchmark that does not load shows the error with Retry', async () => {
    vi.mocked(getBenchmark).mockRejectedValue(new Error('Benchmark b1 not found'));
    vi.mocked(getBenchmarkScorecard).mockRejectedValue(new Error('Benchmark b1 not found'));
    visit();
    expect(await screen.findByText('Benchmark b1 not found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });
});

describe('BenchmarkDetailPage when a poll fails (#814)', () => {
  const live = benchmarkOf(THREE_ARMS, { status: 'running', completedAt: null, progress: { total: 747, done: 212, byVerdict: { pass: 150, fail: 60, error: 2, skipped: 0 } } });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkSuiteQuestions).mockRejectedValue(new Error('not needed'));
    vi.mocked(getBenchmarks).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, totalPages: 0 });
    vi.mocked(getBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    setup(live, scorecardOf(THREE_ARMS));
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async () => {
    visit();
    await screen.findByText('Running · 212 of 747');
    await advance(0);
  };

  it.each(['both', 'the scorecard only'])('keeps what is shown and shows the notice, not an error, when %s cannot be read', async (which) => {
    await open();
    if (which === 'both') vi.mocked(getBenchmark).mockRejectedValue(new Error('down'));
    vi.mocked(getBenchmarkScorecard).mockRejectedValue(new Error('down'));

    await advance(BENCHMARKS_POLL_MS);
    await advance(BENCHMARKS_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(15_000);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop the benchmark.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByText('Running · 212 of 747')).toBeInTheDocument();

    setup(live, scorecardOf(THREE_ARMS));
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('a benchmark deleted meanwhile is told as an error, and is not asked for again', async () => {
    await open();
    vi.mocked(getBenchmark).mockRejectedValue(Object.assign(new Error('Benchmark not found'), { status: 404 }));
    vi.mocked(getBenchmarkScorecard).mockRejectedValue(Object.assign(new Error('Benchmark not found'), { status: 404 }));
    await advance(BENCHMARKS_POLL_MS);

    expect(screen.getByRole('alert')).toHaveTextContent('Benchmark not found');
    expect(screen.queryByText('Running · 212 of 747')).not.toBeInTheDocument();
    const reads = vi.mocked(getBenchmark).mock.calls.length;
    await advance(60_000);
    expect(getBenchmark).toHaveBeenCalledTimes(reads);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });
});

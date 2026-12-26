// Administration → Benchmarks (issue #250, docs/specs/BENCHMARKS.md §7, §9, §11.1, §13).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import type { BenchmarkCheckRun, BenchmarkListItem, BenchmarkListResponse, BenchmarkOntologySuite, BenchmarkSuite } from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmarkSuites: vi.fn(),
  getOntologyBenchmarkSuites: vi.fn(),
  getBenchmarks: vi.fn(),
  getLatestBenchmarkChecks: vi.fn(),
  startBenchmarkChecks: vi.fn(),
  installBenchmarkSuite: vi.fn(),
  reloadBenchmarkSuiteData: vi.fn(),
  restoreBenchmarkSuite: vi.fn(),
  uninstallBenchmarkSuite: vi.fn(),
}));
// Public packs (BM.21, #258) load on their own; PublicPacksSection.test.tsx covers them.
vi.mock('../../../services/benchmark-public-packs', () => ({
  getPublicPacks: vi.fn().mockResolvedValue([]),
  installPublicPack: vi.fn(),
  uninstallPublicPack: vi.fn(),
}));

import {
  getBenchmarkSuites,
  getOntologyBenchmarkSuites,
  getBenchmarks,
  getLatestBenchmarkChecks,
  installBenchmarkSuite,
  startBenchmarkChecks,
  uninstallBenchmarkSuite,
} from '../../../services/benchmarks';
import { failedJob, runningJob } from '../../helpers/benchmarkJob';
import BenchmarksPage from '../../../pages/admin/BenchmarksPage';
import { SettingsHub } from '../../../components/settings/SettingsHub';
import { RequireSettingsCard } from '../../../components/settings/RequireSettingsCard';
import { ADMIN_HUB_PATH, ADMIN_SECTIONS } from '../../../config/adminSections';
import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

const runner: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run', 'ontologies:write'],
};
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };

const counts = { questions: 83, categories: 9, verifiedQueries: 12, valuePhrases: 16, tables: 13, rows: 5000, datasets: 13, relationships: 18, metrics: 6 };

function suite(state: BenchmarkSuite['state']): BenchmarkSuite {
  return {
    key: 'knecta-fixture',
    version: 3,
    title: 'Knecta fixture',
    description: 'Ships with Knecta: data, semantics and ontology, editable, with a factory reset.',
    kind: 'built_in',
    counts,
    changelog: [],
    install: null,
    state,
    progress: null,
  };
}

const arms = [
  { ref: 'a1', label: 'Sonnet, ontology', provider: 'anthropic', model: 'claude-sonnet', mode: 'ontology' as const },
  { ref: 'a2', label: 'Sonnet, schema only', provider: 'anthropic', model: 'claude-sonnet', mode: 'schema_only' as const },
];

function bench(over: Partial<BenchmarkListItem>): BenchmarkListItem {
  return {
    id: 'b1',
    name: 'DA3 guards, full suite',
    status: 'completed',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    semanticsState: 'factory',
    arms,
    progress: { total: 498, done: 498, byVerdict: { pass: 400, fail: 90, error: 8, skipped: 0 } },
    budgetUsd: 60,
    spentUsd: 41.2,
    costKnown: true,
    topArm: { label: 'Sonnet, ontology', accuracy: 0.867, interval: [0.817, 0.905] },
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: { points: 31.3 },
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T10:14:00.000Z',
    createdAt: '2026-12-21T09:13:00.000Z',
    ...over,
  };
}

const completed = bench({});
const running = bench({
  id: 'b2',
  name: 'Sonnet per-phase effort',
  status: 'running',
  progress: { total: 498, done: 212, byVerdict: { pass: 180, fail: 30, error: 2, skipped: 0 } },
  budgetUsd: 30,
  spentUsd: 11.05,
  topArm: { label: 'Sonnet, ontology', accuracy: 0.849, interval: [0.79, 0.89] },
  ontologyLift: null,
  completedAt: null,
});
const withheld = bench({
  id: 'b3',
  name: 'Fast path off',
  status: 'completed',
  arms: [arms[0]],
  budgetUsd: 30,
  spentUsd: 6.1,
  costKnown: false,
  topArm: { label: 'Sonnet, ontology', accuracy: 0.5, interval: [0.4, 0.6] },
  headlineWithheld: true,
  headlineWithheldReason: '13% of calls got no output',
  ontologyLift: null,
});

// The shape of a real run from the API (#244): see check-run fixtures in the API worktree.
const checksRun: BenchmarkCheckRun = {
  id: 'c1',
  suiteKey: 'knecta-fixture',
  suiteVersion: '3',
  semanticsFingerprint: 'sha256:fd3c',
  status: 'completed',
  commit: '1473ff3abcdef',
  startedAt: '2026-12-21T08:00:00.000Z',
  completedAt: '2026-12-21T08:00:49.000Z',
  progress: null,
  results: {
    ontologyId: 'o1',
    durationMs: 48000,
    checks: [
      {
        name: 'context_pack_recall',
        outcome: 'failed',
        total: 83,
        passed: 82,
        metrics: { questions: 83, meanRecall: 0.99, strictRecall: 0.988, meanPackDatasets: 12.3, meanPackTokens: 4620.4, inconclusive: 0 },
        perQuestion: [],
      },
      {
        name: 'join_paths',
        outcome: 'failed',
        total: 51,
        passed: 49,
        metrics: { questions: 51, exactMatchRate: 0.9608, wrongDirection: 1, notDerivable: 5, inconclusive: 0 },
        perQuestion: [],
      },
      {
        name: 'value_index_matches',
        outcome: 'inconclusive',
        total: 0,
        passed: 0,
        reason: 'Embeddings are not available',
        perQuestion: [],
      },
    ],
  },
};

function list(items: BenchmarkListItem[]): BenchmarkListResponse {
  return { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 };
}

const visit = (user: MockUser = runner) => render(<BenchmarksPage />, { wrapperOptions: { user } });

let restore: (() => void) | null = null;

describe('BenchmarksPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('factory')]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getBenchmarks).mockResolvedValue(list([completed, withheld]));
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue(checksRun);
  });
  afterEach(() => {
    restore?.();
    restore = null;
    vi.useRealTimers();
  });

  it('populated: heads the page with its card and three sections', async () => {
    visit();
    expect(screen.getByRole('heading', { level: 1, name: 'Benchmarks' })).toBeInTheDocument();
    for (const name of ['Component checks', 'Answer benchmarks', 'Suites']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    const row = within(table).getByText('DA3 guards, full suite').closest('tr')!;
    expect(within(row).getByText('Completed')).toBeInTheDocument();
    expect(within(row).getByText('86.7% (81.7 to 90.5)')).toBeInTheDocument();
    expect(within(row).getByText('+31.3 pts')).toBeInTheDocument();
    expect(within(row).getByText('$41.20 of $60')).toBeInTheDocument();
    expect(within(row).getByText('Knecta fixture v3')).toBeInTheDocument();
    expect(within(row).getByLabelText('2 arms: Sonnet, ontology, Sonnet, schema only')).toBeInTheDocument();
    expect(getBenchmarks).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
  });

  it('populated: shows the four check tiles, the last run line and an inconclusive check as such', async () => {
    visit();
    const tiles = await screen.findByRole('list', { name: 'Component checks' });
    const recall = within(tiles).getByRole('listitem', { name: 'Context-pack recall' });
    expect(within(recall).getByText('98.8%')).toBeInTheDocument();
    expect(within(recall).getByText(/^82 of 83 questions had every needed dataset in the pack/)).toBeInTheDocument();
    expect(within(recall).getByText('Failed')).toBeInTheDocument();
    const joins = within(tiles).getByRole('listitem', { name: 'Join paths' });
    expect(within(joins).getByText('96.1%')).toBeInTheDocument();
    expect(joins).toHaveTextContent('49 of 51 resolved trees match the reference joins · 1 in the wrong direction · 5 not derivable');
    const value = within(tiles).getByRole('listitem', { name: 'Value index matches' });
    expect(within(value).getByText('Inconclusive')).toBeInTheDocument();
    expect(within(value).getByText('Embeddings are not available')).toBeInTheDocument();
    expect(within(value).queryByText(/%/)).toBeNull();
    const gold = within(tiles).getByRole('listitem', { name: 'Semantic model against gold' });
    expect(gold).toHaveTextContent('Not part of these checks: it calls the model');
    expect(within(gold).queryByText('Passed')).toBeNull();
    expect(screen.getByText(/last run.* on commit 1473ff3 · 48 s/)).toHaveTextContent(/last run \S.* on commit 1473ff3 · 48 s/);
    expect(getLatestBenchmarkChecks).toHaveBeenCalledWith('knecta-fixture');
  });

  it('the semantic model tile reads the F1 the API sends as relationshipsF1 (#303)', async () => {
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue({
      ...checksRun,
      results: {
        ...checksRun.results!,
        checks: [
          ...checksRun.results!.checks,
          {
            name: 'semantic_model_vs_gold',
            outcome: 'failed',
            total: 3,
            passed: 1,
            metrics: { relationshipsPrecision: 0.9, relationshipsRecall: 0.75, relationshipsF1: 0.818, metricsF1: 1, primaryKeysF1: 0.5 },
            perQuestion: [],
          },
        ],
      },
    });
    visit();
    const tiles = await screen.findByRole('list', { name: 'Component checks' });
    const gold = within(tiles).getByRole('listitem', { name: 'Semantic model against gold' });
    expect(within(gold).getByText('0.82')).toBeInTheDocument();
    expect(within(gold).queryByText('—')).toBeNull();
    expect(gold).toHaveTextContent('1 of 3 passed · calls the model');
  });

  it("an ontology suite's benchmark shows the ontology's name, and its version without a v (#303)", async () => {
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([
      {
        key: 'ontology:o-1',
        kind: 'ontology',
        ontologyId: 'o-1',
        title: 'Sales knowledge graph',
        description: '',
        version: 'vq:3f9a1c0000000000',
        category: 'verified',
        verifiedQueries: 12,
        minVerifiedQueries: 5,
        available: true,
        state: 'available',
        dataAgentEnabled: true,
      },
    ]);
    vi.mocked(getBenchmarks).mockResolvedValue(
      list([bench({ id: 'b9', name: 'Sales graph, verified queries', suiteKey: 'ontology:o-1', suiteVersion: 'vq:3f9a1c0123456789abcdef0123456789' })]),
    );
    visit();
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    const row = within(table).getByText('Sales graph, verified queries').closest('tr')!;
    await waitFor(() => expect(within(row).getByText('Sales knowledge graph · vq:3f9a1c')).toBeInTheDocument());
    expect(row).not.toHaveTextContent('ontology:o-1');
    expect(row).not.toHaveTextContent('vvq');
  });

  it('a long name keeps a minimum width and breaks between words, never letter by letter (#303)', async () => {
    visit();
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    const name = within(table).getByRole('link', { name: 'DA3 guards, full suite' });
    expect(getComputedStyle(name).minWidth).toBe('140px');
    expect(getComputedStyle(name).overflowWrap).toBe('break-word');
    expect(getComputedStyle(name).wordBreak).toBe('normal');
  });

  it('populated: lists the suites with their state and a link to the suite page', async () => {
    visit();
    const suites = await screen.findByRole('list', { name: 'Suites' });
    expect(within(suites).getByText('Installed · factory settings')).toBeInTheDocument();
    expect(within(suites).getByRole('link', { name: 'Knecta fixture' })).toHaveAttribute('href', '/admin/settings/benchmarks/suites/knecta-fixture');
    expect(within(suites).queryByRole('button', { name: /Install/ })).toBeNull();
  });

  it('ontology suites (BM.20): an available ontology, and one that explains how to add verified queries', async () => {
    const ontology = (id: string, title: string, n: number): BenchmarkOntologySuite => ({
      key: `ontology:${id}`,
      kind: 'ontology',
      ontologyId: id,
      title,
      description: '',
      version: 'vq:abc',
      category: 'verified',
      verifiedQueries: n,
      minVerifiedQueries: 5,
      available: n >= 5,
      state: n >= 5 ? 'available' : 'too_few_verified_queries',
      dataAgentEnabled: n >= 5,
    });
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([ontology('o-1', 'Sales', 7), ontology('o-2', 'Support', 4)]);
    visit();
    const own = await screen.findByRole('list', { name: 'Ontology suites' });
    const sales = within(own).getByRole('listitem', { name: 'Sales' });
    expect(within(sales).getByText('Available')).toBeInTheDocument();
    expect(within(sales).getByText('Your ontology · 7 verified queries')).toBeInTheDocument();
    expect(within(sales).getByRole('link', { name: 'Sales' })).toHaveAttribute('href', '/ontologies/o-1');
    const support = within(own).getByRole('listitem', { name: 'Support' });
    expect(within(support).getByText('Needs more verified queries')).toBeInTheDocument();
    expect(support).toHaveTextContent('· off in the Data Agent');
    expect(support).toHaveTextContent('Add 1 more active verified query to benchmark it (at least 5)');
    expect(support).toHaveTextContent('open Verified queries');
  });

  it('no ontology suites: the section is not shown', async () => {
    visit();
    await screen.findByRole('list', { name: 'Suites' });
    expect(screen.queryByRole('list', { name: 'Ontology suites' })).toBeNull();
  });

  it('headline withheld: shows the reason instead of an accuracy and no ontology lift', async () => {
    visit();
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    const row = within(table).getByText('Fast path off').closest('tr')!;
    expect(within(row).getAllByText('Headline withheld').length).toBeGreaterThanOrEqual(1);
    expect(within(row).getByText('13% of calls got no output')).toBeInTheDocument();
    expect(within(row).queryByText(/50\.0%/)).toBeNull();
    expect(within(row).getByText('Not measured')).toBeInTheDocument();
    expect(within(row).getByText('at least $6.10 of $30')).toBeInTheDocument();
    // Word plus colour: the chip carries the warning tone and an icon.
    const chip = within(row).getByText('Headline withheld', { selector: '.MuiChip-label' }).closest('.MuiChip-root')!;
    expect(chip).toHaveAttribute('data-status', 'partial');
    expect(chip.className).toMatch(/colorWarning/);
  });

  it('live: shows progress, "so far" and polls every 5 seconds until nothing is live', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getBenchmarks).mockResolvedValueOnce(list([running, completed])).mockResolvedValue(list([{ ...running, status: 'completed', completedAt: running.startedAt }, completed]));
    visit();
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    const row = within(table).getByText('Sonnet per-phase effort').closest('tr')!;
    expect(within(row).getByText('Running · 212 of 498')).toBeInTheDocument();
    expect(within(row).getByRole('progressbar', { name: /212 of 498 trials done/ })).toBeInTheDocument();
    expect(within(row).getByText('84.9% so far')).toBeInTheDocument();
    expect(within(row).getByText('Not measured')).toBeInTheDocument();
    expect(screen.getByText(/Updating every 5 seconds/)).toBeInTheDocument();
    expect(getBenchmarks).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS);
    });
    await waitFor(() => expect(getBenchmarks).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Updating every 5 seconds/)).toBeNull());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS * 2);
    });
    expect(getBenchmarks).toHaveBeenCalledTimes(2);
  });

  it('a failed poll keeps the rows and shows the notice, not an error, after 3 (#814)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getBenchmarks).mockResolvedValue(list([running, completed]));
    visit();
    await screen.findByRole('table', { name: 'Answer benchmarks' });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(0);
    vi.mocked(getBenchmarks).mockRejectedValue(new Error('down'));

    await advance(BENCHMARKS_POLL_MS);
    await advance(BENCHMARKS_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(15_000);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop what runs.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByText('Running · 212 of 498')).toBeInTheDocument();

    vi.mocked(getBenchmarks).mockResolvedValue(list([running, completed]));
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('live: a check run under way polls too and disables Run checks', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getBenchmarks).mockResolvedValue(list([completed]));
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValueOnce({ ...checksRun, status: 'running', results: null, completedAt: null }).mockResolvedValue(checksRun);
    visit();
    expect(await screen.findByRole('button', { name: 'Run checks' })).toBeDisabled();
    expect(screen.getByText('Running', { selector: '.MuiChip-label' })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS);
    });
    await waitFor(() => expect(getLatestBenchmarkChecks).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run checks' })).toBeEnabled());
  });

  it('Run checks starts a run for the installed suite', async () => {
    const user = userEvent.setup();
    vi.mocked(startBenchmarkChecks).mockResolvedValue({ ...checksRun, id: 'c2', status: 'running', results: null, completedAt: null });
    visit();
    const button = await screen.findByRole('button', { name: 'Run checks' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(startBenchmarkChecks).toHaveBeenCalledWith('knecta-fixture');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run checks' })).toBeDisabled());
  });

  it('a failed check run shows why, and its checks read "Not run"', async () => {
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue({
      ...checksRun,
      status: 'failed',
      results: { checks: [], error: 'The checks were interrupted by an API restart' },
    });
    visit();
    expect(await screen.findByText('The last check run failed: The checks were interrupted by an API restart')).toBeInTheDocument();
    const tiles = screen.getByRole('list', { name: 'Component checks' });
    expect(within(tiles).getAllByText('Not run')).toHaveLength(3);
  });

  it('empty: no suite installed offers to install the built-in suite', async () => {
    const user = userEvent.setup();
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('not_installed')]);
    vi.mocked(getBenchmarks).mockResolvedValue(list([]));
    vi.mocked(installBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'installing', progress: null, install: {} as never });
    visit();
    expect(await screen.findByText('No suite installed')).toBeInTheDocument();
    expect(screen.getByText('No benchmark yet')).toBeInTheDocument();
    expect(getLatestBenchmarkChecks).not.toHaveBeenCalled();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    // Its own box: in the card's column a chip alone would be as wide as the card
    expect(screen.getByText('Not installed').closest('.MuiChip-root')!.parentElement!.tagName).toBe('DIV');
    // The empty state's action and the suite card's Install both start it.
    expect(screen.getAllByRole('button', { name: 'Install Knecta fixture' })).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: 'Install Knecta fixture' })[0]);
    expect(installBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture');
    await waitFor(() => expect(getBenchmarkSuites).toHaveBeenCalledTimes(2));
  });

  it('empty: no benchmark yet offers New benchmark when a suite is installed', async () => {
    vi.mocked(getBenchmarks).mockResolvedValue(list([]));
    visit();
    expect(await screen.findByText('No benchmark yet')).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: /New benchmark/ });
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/admin/settings/benchmarks/new');
  });

  it('loading: shows skeletons until the data arrives', () => {
    vi.mocked(getBenchmarkSuites).mockReturnValue(new Promise(() => undefined));
    vi.mocked(getBenchmarks).mockReturnValue(new Promise(() => undefined));
    visit();
    expect(screen.getAllByRole('status', { name: 'Loading' }).length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('error: each section reports its own failure and Retry reloads', async () => {
    const user = userEvent.setup();
    vi.mocked(getBenchmarks).mockRejectedValueOnce(new Error('Benchmarks are unavailable'));
    visit();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Benchmarks are unavailable');
    // The suites and checks still render.
    expect(await screen.findByRole('list', { name: 'Suites' })).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table', { name: 'Answer benchmarks' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hides New benchmark, Run checks and Install without benchmarks:run', async () => {
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('factory'), { ...suite('not_installed'), key: 'other', title: 'Other suite' }]);
    visit(reader);
    await screen.findByRole('table', { name: 'Answer benchmarks' });
    await screen.findByRole('list', { name: 'Component checks' });
    expect(screen.queryByRole('link', { name: /New benchmark/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run checks' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Install/ })).toBeNull();
  });

  it('shows a list of cards on a phone', async () => {
    restore = mockViewportWidth(360);
    visit();
    const cards = await screen.findByRole('list', { name: 'Answer benchmarks' });
    expect(within(cards).getByRole('heading', { level: 3, name: 'DA3 guards, full suite' })).toBeInTheDocument();
    expect(within(cards).getByText('86.7% (81.7 to 90.5)')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

describe('BenchmarksPage steps (#829)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('factory')]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getBenchmarks).mockResolvedValue(list([completed]));
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue(checksRun);
  });

  it('a suite in the list says how far its install is', async () => {
    vi.mocked(getBenchmarkSuites).mockResolvedValue([{ ...suite('installing'), progress: runningJob('install', 'load_data', { done: 8, total: 13 }) }]);
    visit();
    expect(await screen.findByText('Step 2 of 6 · Load the data')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Installing: Knecta fixture' })).toBeInTheDocument();
  });

  it('a failed uninstall in the list says where it stopped, and Retry uninstalls', async () => {
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('factory'), { ...suite('failed'), key: 'other', title: 'Other suite', progress: failedJob('uninstall', 'drop_database', 'internal') }]);
    visit();
    expect(await screen.findByText('Uninstall failed')).toBeInTheDocument();
    expect(screen.getByText('Stopped at step 5 of 5 · Delete the database')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry uninstall of Other suite' }));
    await waitFor(() => expect(uninstallBenchmarkSuite).toHaveBeenCalledWith('other'));
    expect(installBenchmarkSuite).not.toHaveBeenCalled();
  });

  it('while the checks run, their steps take the place of the results, and none reads as passed', async () => {
    const progress = runningJob('component_checks', 'value_index_matches');
    Object.assign(progress.steps[1], { state: 'skipped', errorCode: 'inconclusive' });
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue({ ...checksRun, status: 'running', results: null, completedAt: null, progress });
    visit();
    const card = await screen.findByRole('region', { name: 'Running the component checks' });
    expect(within(card).getByText('Step 3 of 4')).toBeInTheDocument();
    expect(within(card).getByText('Checked')).toBeInTheDocument();
    const inconclusive = within(card).getByText('Join paths').closest('li') as HTMLElement;
    expect(inconclusive).toHaveTextContent('Inconclusive');
    expect(inconclusive).toHaveTextContent('This check could not run, so it says nothing about the suite');
    expect(card).not.toHaveTextContent(/Passed|Done/);
    expect(screen.queryByRole('list', { name: 'Component checks' })).not.toBeInTheDocument();
  });

  it('a failed check run says where it stopped, and Try again runs the checks', async () => {
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue({ ...checksRun, status: 'failed', results: null, progress: failedJob('component_checks', 'join_paths', 'interrupted') });
    vi.mocked(startBenchmarkChecks).mockResolvedValue({ ...checksRun, id: 'c2', status: 'running', results: null, completedAt: null });
    visit();
    expect(await screen.findByRole('heading', { name: 'The run stopped at step 2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run checks' })).not.toBeInTheDocument();
    const again = screen.getByRole('button', { name: 'Try again' });
    await waitFor(() => expect(again).toBeEnabled());
    await userEvent.click(again);
    await waitFor(() => expect(startBenchmarkChecks).toHaveBeenCalledWith('knecta-fixture'));
  });

  it('a viewer sees where the checks stopped, without Try again', async () => {
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue({ ...checksRun, status: 'failed', results: null, progress: failedJob('component_checks', 'join_paths', 'internal') });
    visit(reader);
    expect(await screen.findByRole('heading', { name: 'The run stopped at step 2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

describe('Benchmarks admin card', () => {
  const hub = (user: MockUser) =>
    render(
      <Routes>
        <Route path="/hub" element={<SettingsHub sections={ADMIN_SECTIONS} title="Administration" />} />
      </Routes>,
      { wrapperOptions: { route: '/hub', user } },
    );

  it('is listed under AI for a viewer with benchmarks:read', () => {
    hub(reader);
    expect(screen.getByRole('button', { name: /Benchmarks/ })).toBeInTheDocument();
  });

  it('is hidden without benchmarks:read', () => {
    hub(mockAdminUser);
    expect(screen.queryByText('Benchmarks')).toBeNull();
  });

  it('the page redirects to the hub without benchmarks:read', () => {
    render(
      <Routes>
        <Route element={<RequireSettingsCard sections={ADMIN_SECTIONS} hubPath={ADMIN_HUB_PATH} />}>
          <Route path="/admin/settings" element={<Where />} />
          <Route path="/admin/settings/benchmarks" element={<div>benchmarks page</div>} />
        </Route>
        <Route path="*" element={<Where />} />
      </Routes>,
      { wrapperOptions: { route: '/admin/settings/benchmarks', user: mockAdminUser } },
    );
    expect(screen.queryByText('benchmarks page')).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent('/admin/settings');
  });
});

describe('times in the profile zone', () => {
  useFixedZone();

  it('shows when a benchmark started', async () => {
    vi.mocked(getBenchmarkSuites).mockResolvedValue([suite('factory')]);
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.mocked(getLatestBenchmarkChecks).mockResolvedValue(checksRun);
    vi.mocked(getBenchmarks).mockResolvedValue(list([bench({ startedAt: EVENING_BEFORE })]));
    visit();
    const table = await screen.findByRole('table', { name: 'Answer benchmarks' });
    expect(within(table).getByText('Dec 19, 20:00')).toBeInTheDocument();
    expect(await screen.findByText('Dec 21, 2026')).toBeInTheDocument(); // the last check run
  });
});

// Administration → Benchmarks → a suite (issue #251, docs/specs/BENCHMARKS.md §5, §11.6):
// the four layers, changes from factory, benchmarks on the suite, Restore factory
// settings, and the install, progress and failure states.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import type {
  BenchmarkListItem,
  BenchmarkListResponse,
  BenchmarkSuiteChange,
  BenchmarkSuiteChanges,
  BenchmarkSuiteDetail,
  BenchmarkSuiteInstall,
  BenchmarkSuiteState,
} from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmarkSuite: vi.fn(),
  getBenchmarkSuiteChanges: vi.fn(),
  getBenchmarkSuiteQuestions: vi.fn(),
  getBenchmarks: vi.fn(),
  installBenchmarkSuite: vi.fn(),
  reloadBenchmarkSuiteData: vi.fn(),
  restoreBenchmarkSuite: vi.fn(),
  uninstallBenchmarkSuite: vi.fn(),
  getGeneratedSemantics: vi.fn(),
  generateSemantics: vi.fn(),
  removeGeneratedSemantics: vi.fn(),
  estimateGeneratedSemantics: vi.fn(),
}));

vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  getOntology: vi.fn(),
  getSemanticModel: vi.fn(),
  rebuildOntology: vi.fn(),
  updateOntology: vi.fn(),
}));

import {
  getBenchmarkSuite,
  getBenchmarkSuiteChanges,
  getBenchmarkSuiteQuestions,
  getBenchmarks,
  getGeneratedSemantics,
  installBenchmarkSuite,
  reloadBenchmarkSuiteData,
  restoreBenchmarkSuite,
  uninstallBenchmarkSuite,
} from '../../../services/benchmarks';
import { ApiError, getOntology, getSemanticModel, rebuildOntology, updateOntology } from '../../../services/api';
import { failedBuild, ontologyBuild, partialBuild } from '../../helpers/ontologyBuild';
import { failedJob, runningJob } from '../../helpers/benchmarkJob';
import { ontologyDeletion } from '../../helpers/ontologyDeletion';
import { POLL_MS } from '../../../hooks/usePolling';
import type { Ontology } from '../../../types';
import BenchmarkSuitePage from '../../../pages/admin/BenchmarkSuitePage';
import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';
import { describeChange } from '../../../components/benchmarks/suite/SuiteChangesTable';

const runner: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run', 'ontologies:read', 'ontologies:write', 'semantic_models:read'],
};
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };

const counts = { questions: 83, categories: 12, verifiedQueries: 8, valuePhrases: 16, tables: 13, rows: 3712, datasets: 13, relationships: 18, metrics: 8 };

const installRow: BenchmarkSuiteInstall = {
  id: 'i1',
  status: 'ready',
  suiteVersion: '3',
  connectionId: 'c1',
  semanticModelId: 'm1',
  ontologyId: 'o1',
  databaseName: 'knecta_benchmark',
  dataFingerprint: 'sha256:aa',
  factoryModelHash: 'sha256:f1',
  factoryExamplesHash: 'sha256:e1',
  errorMessage: null,
  adminSql: null,
  retryable: false,
  installedAt: '2026-12-20T10:00:00.000Z',
  restoredAt: null,
  updatedAt: '2026-12-20T10:00:00.000Z',
};

function detail(state: BenchmarkSuiteState, over: Partial<BenchmarkSuiteDetail> = {}): BenchmarkSuiteDetail {
  const installed = state !== 'not_installed';
  const modified = state === 'modified';
  return {
    key: 'knecta-fixture',
    version: 3,
    title: 'Knecta fixture',
    description: 'A retail warehouse that ships with Knecta.',
    kind: 'built_in',
    counts,
    changelog: [],
    categories: { simple: 10, join_2: 8, join_3: 7, filters: 9, aggregation: 8, time: 8, ranking: 6, metrics: 6, value_phrases: 6, ambiguity: 5, cannot_answer: 5, follow_up: 5 },
    state,
    install: installed ? { ...installRow, status: state === 'factory' || state === 'modified' ? 'ready' : (state as BenchmarkSuiteInstall['status']) } : null,
    versionMismatch: false,
    progress: null,
    semantics: installed
      ? { state: modified ? 'modified' : 'factory', factoryModelHash: 'f1', currentModelHash: modified ? 'x' : 'f1', factoryExamplesHash: 'e1', currentExamplesHash: 'e1', changeCount: modified ? 3 : 0 }
      : null,
    ontology: installed
      ? { id: 'o1', name: 'Knecta fixture', status: 'ready', dataAgentEnabled: false, outOfDate: null, builtAt: '2026-12-20T10:00:00.000Z' }
      : null,
    valueIndex: installed ? { enabled: true, state: 'ready', lastRefreshedAt: null, fieldsIndexed: 41, fieldsSkipped: 3, valuesStored: 900 } : null,
    layers: {
      data: { editable: false, databaseName: installed ? 'knecta_benchmark' : null, dataFingerprint: null },
      semanticModel: { editable: true, id: installed ? 'm1' : null },
      ontology: { editable: true, id: installed ? 'o1' : null },
      questions: { editable: false, count: 83 },
    },
    ...over,
  };
}

const threeChanges: BenchmarkSuiteChange[] = [
  {
    kind: 'relationship',
    name: 'orders → dim_date (ship date)',
    change: 'changed',
    factory: { name: 'orders_ship_date', description: 'Ship date' },
    current: { name: 'orders_ship_date', description: 'Date the order left the warehouse' },
  },
  { kind: 'metric', name: 'Net revenue', change: 'added', factory: null, current: { name: 'net_revenue', expression: 'SUM(quantity * unit_price)' } },
  { kind: 'dataset', name: 'customers', change: 'changed', factory: { synonyms: [] }, current: { synonyms: ['client', 'account'] } },
];

function changesOf(state: 'factory' | 'modified', over: Partial<BenchmarkSuiteChanges> = {}): BenchmarkSuiteChanges {
  return { key: 'knecta-fixture', state, ontologyOutOfDate: false, ontologyOutOfDateReason: null, changes: state === 'modified' ? threeChanges : [], ...over };
}

function bench(over: Partial<BenchmarkListItem>): BenchmarkListItem {
  return {
    id: 'b1',
    name: 'DA3 guards, full suite',
    status: 'completed',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    semanticsState: 'factory',
    arms: [],
    progress: { total: 498, done: 498, byVerdict: { pass: 400, fail: 90, error: 8, skipped: 0 } },
    budgetUsd: 60,
    spentUsd: 41.2,
    costKnown: true,
    topArm: { label: 'Sonnet, ontology', accuracy: 0.867, interval: [0.817, 0.905] },
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: null,
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T10:14:00.000Z',
    createdAt: '2026-12-21T09:13:00.000Z',
    ...over,
  };
}

function list(items: BenchmarkListItem[]): BenchmarkListResponse {
  return { items, total: items.length, page: 1, pageSize: 50, totalPages: 1 };
}

const factoryRun = bench({});
const modifiedRun = bench({ id: 'b2', name: 'Ship-date wording fix', semanticsState: 'modified', topArm: { label: 'Sonnet', accuracy: 0.892, interval: [0.845, 0.926] } });
const otherSuiteRun = bench({ id: 'b9', name: 'Other suite run', suiteKey: 'other-suite' });
const liveRun = bench({ id: 'b3', name: 'Live run', status: 'running', progress: { total: 498, done: 10, byVerdict: { pass: 8, fail: 2, error: 0, skipped: 0 } } });

const PATH = '/admin/settings/benchmarks/suites/knecta-fixture';

function visit(user: MockUser = runner) {
  return render(
    <Routes>
      <Route path="/admin/settings/benchmarks/suites/:key" element={<BenchmarkSuitePage />} />
    </Routes>,
    { wrapperOptions: { user, route: PATH } },
  );
}

function setup(state: BenchmarkSuiteState, opts: { detail?: Partial<BenchmarkSuiteDetail>; changes?: Partial<BenchmarkSuiteChanges>; benchmarks?: BenchmarkListItem[] } = {}) {
  vi.mocked(getBenchmarkSuite).mockResolvedValue(detail(state, opts.detail));
  vi.mocked(getBenchmarkSuiteChanges).mockResolvedValue(changesOf(state === 'modified' ? 'modified' : 'factory', opts.changes));
  vi.mocked(getBenchmarks).mockResolvedValue(list(opts.benchmarks ?? [factoryRun, modifiedRun, otherSuiteRun]));
}

let restoreViewport: (() => void) | null = null;

describe('BenchmarkSuitePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGeneratedSemantics).mockResolvedValue({
      key: 'knecta-fixture',
      status: 'none',
      progress: null,
      semanticModelId: null,
      ontology: null,
      run: null,
      generatedAt: null,
      errorMessage: null,
      stale: false,
      cacheKey: null,
      currentCacheKey: null,
      settings: null,
      usage: null,
      cost: null,
      score: null,
    });
    vi.mocked(getOntology).mockResolvedValue({
      id: 'o1',
      name: 'Knecta fixture',
      description: null,
      semanticModelId: 'm1',
      status: 'ready',
      nodeCount: 213,
      relationshipCount: 402,
      errorMessage: null,
      dataAgentEnabled: false,
      createdByUserId: null,
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:00:00.000Z',
    });
    vi.mocked(getSemanticModel).mockResolvedValue({
      id: 'm1',
      name: 'Knecta fixture',
      description: null,
      connectionId: 'c1',
      databaseName: 'knecta_benchmark',
      status: 'ready',
      model: null,
      modelVersion: 1,
      tableCount: 13,
      fieldCount: 90,
      relationshipCount: 18,
      metricCount: 8,
      createdByUserId: null,
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T10:00:00.000Z',
    } as never);
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
    vi.useRealTimers();
  });

  it('not installed: says what install creates and starts it', async () => {
    setup('not_installed', { benchmarks: [] });
    vi.mocked(installBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'installing', progress: null, install: { ...installRow, status: 'installing' } });
    visit();
    expect(await screen.findByRole('heading', { level: 1, name: 'Knecta fixture' })).toBeInTheDocument();
    const panel = screen.getByRole('region', { name: 'Install this suite' });
    expect(within(panel).getByText(/separate PostgreSQL database on the Knecta server with 13 tables and 3,712 rows/)).toBeInTheDocument();
    expect(within(panel).getByText(/hidden from the Data Agent until you switch it on/)).toBeInTheDocument();
    expect(within(panel).getByText(/8 verified examples/)).toBeInTheDocument();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore factory settings/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Changes from factory' })).not.toBeInTheDocument();
    expect(getBenchmarkSuiteChanges).not.toHaveBeenCalled();
    await userEvent.click(within(panel).getByRole('button', { name: 'Install Knecta fixture' }));
    expect(installBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture');
  });

  it('not installed: a viewer without benchmarks:run sees no Install button', async () => {
    setup('not_installed', { benchmarks: [] });
    visit(reader);
    const panel = await screen.findByRole('region', { name: 'Install this suite' });
    expect(within(panel).queryByRole('button')).not.toBeInTheDocument();
    expect(within(panel).getByText(/needs the benchmarks:run and ontologies:write permissions/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Run benchmark' })).not.toBeInTheDocument();
  });

  it('installing: shows progress and polls every 5 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup('installing', { detail: { semantics: null, ontology: null, layers: { ...detail('factory').layers, semanticModel: { editable: true, id: null }, ontology: { editable: true, id: null } } }, benchmarks: [] });
    visit();
    expect(await screen.findByText('Installing…')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Installing' })).toBeInTheDocument();
    expect(screen.getByText('Updating every 5 seconds while work is under way.')).toBeInTheDocument();
    expect(getBenchmarkSuite).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS);
    });
    await waitFor(() => expect(getBenchmarkSuite).toHaveBeenCalledTimes(2));
  });

  it('a failed poll keeps the page as it is and shows the notice, not an error, after 3 (#814)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup('installing', { detail: { semantics: null, ontology: null, layers: { ...detail('factory').layers, semanticModel: { editable: true, id: null }, ontology: { editable: true, id: null } } }, benchmarks: [] });
    visit();
    await screen.findByText('Installing…');
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(0);
    vi.mocked(getBenchmarkSuite).mockRejectedValue(new Error('down'));
    vi.mocked(getBenchmarks).mockRejectedValue(new Error('down'));

    await advance(BENCHMARKS_POLL_MS);
    await advance(BENCHMARKS_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(15_000);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop what runs.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByText('Installing…')).toBeInTheDocument();

    setup('installing', { detail: { semantics: null, ontology: null }, benchmarks: [] });
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('failed with SQL: shows the error, the admin SQL with a copy button, and Retry', async () => {
    const adminSql = 'ALTER ROLE knecta CREATEDB CREATEROLE;';
    setup('failed', {
      detail: {
        install: { ...installRow, status: 'failed', ontologyId: null, semanticModelId: null, errorMessage: 'The Knecta login cannot create databases', adminSql, retryable: true },
        semantics: null,
        ontology: null,
        valueIndex: null,
      },
      benchmarks: [],
    });
    vi.mocked(installBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'installing', progress: null, install: { ...installRow, status: 'installing' } });
    visit();
    const panel = await screen.findByRole('region', { name: 'Suite operation failed' });
    expect(within(panel).getByRole('alert')).toHaveTextContent('The Knecta login cannot create databases');
    expect(within(panel).getByLabelText('SQL for a PostgreSQL administrator')).toHaveTextContent(adminSql);
    expect(within(panel).getByRole('button', { name: 'Copy SQL for a PostgreSQL administrator' })).toBeInTheDocument();
    expect(screen.getByText('Install failed')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Retry' }));
    expect(installBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture');
  });

  it('ready, factory: four layers, "As shipped", and the suite\'s benchmarks with their semantics', async () => {
    setup('factory');
    visit();
    const chips = (await screen.findByText('Built in · v3')).closest('.MuiStack-root') as HTMLElement;
    expect(within(chips).getByText('Factory')).toBeInTheDocument();
    for (const name of ['Data', 'Semantic model', 'Ontology', 'Questions']) {
      const layer = screen.getByRole('region', { name: `${name} layer` });
      // h2 under the page's h1: no skipped heading level (axe heading-order, #303).
      expect(within(layer).getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    const data = screen.getByRole('region', { name: 'Data layer' });
    expect(data).toHaveTextContent('13 tables · 3,712 rows');
    expect(data).toHaveTextContent('Database knecta_benchmark');
    const model = screen.getByRole('region', { name: 'Semantic model layer' });
    expect(within(model).getByRole('link', { name: 'Edit semantic model' })).toHaveAttribute('href', '/semantic-models/m1');
    const ontology = screen.getByRole('region', { name: 'Ontology layer' });
    await waitFor(() => expect(ontology).toHaveTextContent('213 nodes · 402 relationships · value index 41 fields'));
    expect(within(ontology).getByRole('link', { name: 'Open ontology' })).toHaveAttribute('href', '/ontologies/o1');
    expect(within(ontology).getByRole('checkbox', { name: /Available in the Data Agent/ })).not.toBeChecked();
    expect(within(ontology).queryByRole('button', { name: 'Rebuild' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Questions layer' })).toHaveTextContent('83 in 12 categories');

    const changes = screen.getByRole('region', { name: 'Changes from factory' });
    expect(await within(changes).findByText('As shipped')).toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Benchmarks on this suite' });
    const factoryRow = within(table).getByText('DA3 guards, full suite').closest('tr')!;
    expect(within(factoryRow).getByText('Factory')).toBeInTheDocument();
    expect(within(factoryRow).getByText('86.7% (81.7 to 90.5)')).toBeInTheDocument();
    const modifiedRow = within(table).getByText('Ship-date wording fix').closest('tr')!;
    expect(within(modifiedRow).getByText('Modified')).toBeInTheDocument();
    expect(within(table).queryByText('Other suite run')).not.toBeInTheDocument();
    expect(getBenchmarks).toHaveBeenCalledWith(expect.objectContaining({ suiteKey: 'knecta-fixture' }));

    expect(screen.getByRole('link', { name: 'Run benchmark' })).toHaveAttribute('href', '/admin/settings/benchmarks/new?suite=knecta-fixture');
  });

  it('ready: shows the Generated semantics section, and a generated run reads "Generated"', async () => {
    setup('factory', { benchmarks: [factoryRun, bench({ id: 'b7', name: 'Generated run', semanticsState: 'generated' })] });
    visit();
    const section = await screen.findByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Not generated')).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Generate' })).toBeEnabled();
    expect(getGeneratedSemantics).toHaveBeenCalledWith('knecta-fixture');

    const table = await screen.findByRole('table', { name: 'Benchmarks on this suite' });
    const row = within(table).getByText('Generated run').closest('tr')!;
    expect(within(row).getByText('Generated')).toBeInTheDocument();
    expect(within(row).queryByText('Not recorded')).not.toBeInTheDocument();
  });

  it('not installed: no Generated semantics section', async () => {
    setup('not_installed', { benchmarks: [] });
    visit();
    await screen.findByText('Built in · v3');
    expect(screen.queryByRole('region', { name: 'Generated semantics' })).not.toBeInTheDocument();
    expect(getGeneratedSemantics).not.toHaveBeenCalled();
  });

  it('ready, modified: lists the changes and restore names how many are discarded', async () => {
    setup('modified');
    vi.mocked(restoreBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'restoring', progress: null, install: { ...installRow, status: 'restoring' } });
    visit();
    expect(await screen.findByText('Modified from factory')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Semantic model layer' })).toHaveTextContent('Modified · 3 changes');
    const table = await screen.findByRole('table', { name: 'Changes from factory' });
    const rel = within(table).getByText('orders → dim_date (ship date)').closest('tr')!;
    expect(within(rel).getByText('Relationship')).toBeInTheDocument();
    expect(within(rel).getByText('Description: "Ship date"')).toBeInTheDocument();
    expect(within(rel).getByText('Description: "Date the order left the warehouse"')).toBeInTheDocument();
    const metric = within(table).getByText('Net revenue').closest('tr')!;
    expect(within(metric).getByText('Not present')).toBeInTheDocument();
    expect(within(metric).getByText('SUM(quantity * unit_price)')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Restore factory settings' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Your 3 changes from factory are discarded.');
    expect(dialog).toHaveTextContent('Past benchmark results are kept');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(restoreBenchmarkSuite).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Restore factory settings' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore factory settings' }));
    await waitFor(() => expect(restoreBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture'));
  });

  it('restore is disabled while a benchmark on the suite is live, and says why', async () => {
    setup('modified', { benchmarks: [liveRun, factoryRun] });
    visit();
    await screen.findByText('Modified from factory');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Restore factory settings' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Reload data' })).toBeDisabled();
    expect(screen.getByText(/Restore factory settings and Reload data are unavailable: A benchmark on this suite is queued or running/)).toBeInTheDocument();
    // Generating is blocked for the same reason (BM.28).
    const generated = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(generated).findByRole('button', { name: 'Generate' })).toBeDisabled();
    expect(within(generated).getByText(/Generate is unavailable: A benchmark on this suite is queued or running/)).toBeInTheDocument();
    expect(restoreBenchmarkSuite).not.toHaveBeenCalled();
  });

  describe('out of date (#696: the rebuild runs in the background)', () => {
    const at = (build: Ontology['build'], over: Partial<Ontology> = {}): Ontology => ({
      id: 'o1', name: 'Knecta fixture', description: null, semanticModelId: 'm1', status: 'ready', nodeCount: 213, relationshipCount: 402, errorMessage: null,
      dataAgentEnabled: true, createdByUserId: null, createdAt: '2026-12-20T10:00:00.000Z', updatedAt: '2026-12-20T10:00:00.000Z', build, ...over,
    });
    const running = at(ontologyBuild({ kind: 'rebuild' }), { status: 'creating' });
    const completed = at(ontologyBuild({ kind: 'rebuild', status: 'completed', percent: 100, finishedAt: '2026-12-23T10:05:00Z' }));
    const outOfDate = (reason: 'model_changed' | null) => ({ ontology: { id: 'o1', name: 'Knecta fixture', status: 'ready' as const, dataAgentEnabled: true, outOfDate: reason, builtAt: '2026-12-19T10:00:00.000Z' } });

    const poll = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_MS);
      });
    const layer = () => screen.getByRole('region', { name: 'Ontology layer' });
    const open = async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      setup('modified', { detail: outOfDate('model_changed') });
      const view = visit();
      await screen.findByRole('region', { name: 'Ontology layer' });
      await within(layer()).findByText(/213 nodes/);
      return view;
    };
    const rebuild = async () => {
      vi.mocked(rebuildOntology).mockResolvedValue(running);
      vi.mocked(getOntology).mockClear().mockResolvedValue(running);
      fireEvent.click(within(layer()).getByRole('button', { name: 'Rebuild' }));
      expect(await within(layer()).findByText('Rebuilding')).toBeInTheDocument();
    };

    it('warns, disables Run benchmark, and follows the rebuild until it ends', async () => {
      await open();
      expect(within(layer()).getByText(/Ontology out of date: the semantic model changed after the last build/)).toBeInTheDocument();
      expect(screen.getByText('Rebuild the ontology before you run a benchmark.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Run benchmark' })).toHaveAttribute('aria-disabled', 'true');

      await rebuild();
      expect(rebuildOntology).toHaveBeenCalledWith('o1');
      expect(within(layer()).getByText('27%')).toBeInTheDocument();
      expect(within(layer()).getByText('Step 2 of 5 · Make data searchable')).toBeInTheDocument();
      expect(within(layer()).getByRole('button', { name: 'Rebuilding…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Reload data' })).toBeDisabled();
      expect(screen.getByText(/^Restore factory settings and Reload data are unavailable: The ontology is being built\./)).toBeInTheDocument();
      expect(screen.queryByText('Ontology rebuilt')).not.toBeInTheDocument();

      // Only the ontology is asked for meanwhile; a failed answer does not end it.
      const suiteReads = vi.mocked(getBenchmarkSuite).mock.calls.length;
      vi.mocked(getOntology).mockRejectedValueOnce(new Error('Network error'));
      await poll();
      await poll(); // the wait doubles after a failure
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(2);
      expect(getBenchmarkSuite).toHaveBeenCalledTimes(suiteReads);
      expect(within(layer()).getByText('Rebuilding')).toBeInTheDocument();

      vi.mocked(getOntology).mockResolvedValue(completed);
      vi.mocked(getBenchmarkSuite).mockResolvedValue(detail('modified', outOfDate(null)));
      await poll();
      expect(await screen.findByText('Ontology rebuilt')).toBeInTheDocument();
      expect(getBenchmarkSuite).toHaveBeenCalledTimes(suiteReads + 1);
      await waitFor(() => expect(screen.getByRole('link', { name: 'Run benchmark' })).not.toHaveAttribute('aria-disabled', 'true'));
      const reads = vi.mocked(getOntology).mock.calls.length;
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(reads);
    });

    it.each([
      ['partial', at(partialBuild()), /^Ready, but business concepts are not connected\. Open the ontology/, 'Business concepts are not connected'],
      ['failed', at(failedBuild(), { status: 'failed' }), /^The build stopped at step 1\. Open the ontology/, 'Stopped at step 1 of 5'],
    ])('a %s end is shown, and stays on the card', async (_name, end, message, line) => {
      await open();
      await rebuild();
      vi.mocked(getOntology).mockResolvedValue(end);
      await poll();
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(within(layer()).getByText(line)).toBeInTheDocument();
      expect(within(layer()).getByRole('link', { name: 'Open ontology' })).toHaveAttribute('href', '/ontologies/o1');
      expect(screen.queryByText('Ontology rebuilt')).not.toBeInTheDocument();
    });

    it('being deleted elsewhere: shows it, offers nothing on it, and reads the suite again at the end (#751)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      setup('modified', { detail: outOfDate('model_changed') });
      vi.mocked(getOntology).mockResolvedValue(at(completed.build, { status: 'deleting', deletion: ontologyDeletion() }));
      visit();
      await screen.findByRole('region', { name: 'Ontology layer' });
      expect(await within(layer()).findByText('Deleting')).toBeInTheDocument();
      expect(within(layer()).getByText('Step 2 of 5 · Delete the data graph')).toBeInTheDocument();
      expect(within(layer()).queryByRole('button', { name: 'Rebuild' })).not.toBeInTheDocument();
      expect(within(layer()).queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Run benchmark' })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByText(/are unavailable: The ontology is being deleted\./)).toBeInTheDocument();
      expect(screen.queryByText(/Rebuild the ontology before/)).not.toBeInTheDocument();

      const reads = vi.mocked(getBenchmarkSuite).mock.calls.length;
      vi.mocked(getOntology).mockRejectedValue(new ApiError('Not found', 404));
      vi.mocked(getBenchmarkSuite).mockResolvedValue(detail('modified', { ontology: null }));
      await poll();
      await waitFor(() => expect(getBenchmarkSuite).toHaveBeenCalledTimes(reads + 1));
      await waitFor(() => expect(screen.queryByText('Deleting')).not.toBeInTheDocument());
    });

    it('says how many verified queries were disabled', async () => {
      await open();
      await rebuild();
      vi.mocked(getOntology).mockResolvedValue({ ...completed, build: { ...completed.build!, report: { verifiedQueries: { checked: 8, disabled: ['a', 'b'] } } } });
      await poll();
      expect(await screen.findByText('Ontology rebuilt. 2 verified queries no longer run and were disabled.')).toBeInTheDocument();
    });

    it('says how many verified queries were not checked (#648)', async () => {
      await open();
      await rebuild();
      vi.mocked(getOntology).mockResolvedValue({ ...completed, build: { ...completed.build!, report: { verifiedQueries: { checked: 7, disabled: [], notChecked: ['a'] } } } });
      await poll();
      expect(await screen.findByText(/^Ontology rebuilt\. 1 verified query was not checked, because its SQL does not tell/)).toBeInTheDocument();
    });

    it('words a retry someone else started as a retry', async () => {
      await open();
      vi.mocked(rebuildOntology).mockRejectedValue(new ApiError('Conflict', 409, 'ONTOLOGY_BUILDING'));
      vi.mocked(getOntology).mockResolvedValue(at(ontologyBuild({ kind: 'retry' })));
      fireEvent.click(within(layer()).getByRole('button', { name: 'Rebuild' }));
      expect(await within(layer()).findByText('Retrying')).toBeInTheDocument();
      expect(within(layer()).getByRole('button', { name: 'Retrying…' })).toBeDisabled();
      vi.mocked(getOntology).mockResolvedValue(at({ ...completed.build!, kind: 'retry' }));
      await poll();
      expect(await screen.findByText('The build is complete')).toBeInTheDocument();
      expect(screen.queryByText('Ontology rebuilt')).not.toBeInTheDocument();
    });

    it('stops asking when the page is left', async () => {
      const { unmount } = await open();
      await rebuild();
      unmount();
      const reads = vi.mocked(getOntology).mock.calls.length;
      await poll();
      await poll();
      expect(getOntology).toHaveBeenCalledTimes(reads);
    });

    it('sends one request for a double click', async () => {
      await open();
      vi.mocked(rebuildOntology).mockReturnValue(new Promise(() => {}));
      const button = within(layer()).getByRole('button', { name: 'Rebuild' });
      act(() => {
        button.click();
        button.click();
      });
      expect(rebuildOntology).toHaveBeenCalledTimes(1);
      expect(within(layer()).getByRole('button', { name: 'Rebuilding…' })).toBeDisabled();
    });

    it('409: follows the build someone else started', async () => {
      await open();
      vi.mocked(rebuildOntology).mockRejectedValue(new ApiError('Conflict', 409, 'ONTOLOGY_BUILDING'));
      vi.mocked(getOntology).mockResolvedValue(running);
      fireEvent.click(within(layer()).getByRole('button', { name: 'Rebuild' }));
      expect(await screen.findByText('A build of this ontology is already running.')).toBeInTheDocument();
      expect(await within(layer()).findByText('Rebuilding')).toBeInTheDocument();
      vi.mocked(getOntology).mockResolvedValue(completed);
      await poll();
      expect(await screen.findByText('Ontology rebuilt')).toBeInTheDocument();
    });
  });

  it('restoring: shows progress and keeps Restore disabled', async () => {
    setup('restoring', { detail: { progress: runningJob('restore', 'create_model') } });
    visit();
    expect(await screen.findByRole('heading', { name: 'Restoring factory settings' })).toBeInTheDocument();
    expect(screen.getByText('Step 4 of 6')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore factory settings' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload data' })).toBeDisabled();
  });

  it('a 409 from restore is shown in an error banner', async () => {
    setup('modified');
    vi.mocked(restoreBenchmarkSuite).mockRejectedValue(new Error('A benchmark on suite "knecta-fixture" is queued or running; wait for it or cancel it first'));
    visit();
    await screen.findByText('Modified from factory');
    await userEvent.click(screen.getByRole('button', { name: 'Restore factory settings' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore factory settings' }));
    expect(await screen.findByText(/is queued or running; wait for it or cancel it first/)).toBeInTheDocument();
  });

  it('reload data asks first, then starts it', async () => {
    setup('factory');
    vi.mocked(reloadBenchmarkSuiteData).mockResolvedValue({ key: 'knecta-fixture', status: 'reloading', progress: null, install: { ...installRow, status: 'reloading' } });
    visit();
    await userEvent.click(await screen.findByRole('button', { name: 'Reload data' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Reload data' }));
    await waitFor(() => expect(reloadBenchmarkSuiteData).toHaveBeenCalledWith('knecta-fixture'));
  });

  it('switches the ontology on in the Data Agent', async () => {
    setup('factory');
    vi.mocked(updateOntology).mockResolvedValue({} as never);
    visit();
    const ontology = await screen.findByRole('region', { name: 'Ontology layer' });
    await userEvent.click(within(ontology).getByRole('checkbox', { name: /Available in the Data Agent/ }));
    await waitFor(() => expect(updateOntology).toHaveBeenCalledWith('o1', { dataAgentEnabled: true }));
  });

  it('view questions: a read-only list with reference SQL', async () => {
    setup('factory');
    vi.mocked(getBenchmarkSuiteQuestions).mockResolvedValue({
      key: 'knecta-fixture',
      version: 3,
      categories: { simple: 1, cannot_answer: 1 },
      total: 2,
      questions: [
        { id: 'q01', question: 'How many customers are there?', category: 'simple', referenceSql: 'SELECT COUNT(*) FROM customers', expect: null, followUpOf: null, orderMatters: false, tolerance: null },
        { id: 'q02', question: 'What is our churn?', category: 'cannot_answer', referenceSql: null, expect: 'cannot_answer', followUpOf: null, orderMatters: false, tolerance: null },
      ],
    });
    visit();
    await userEvent.click(await screen.findByRole('button', { name: 'View questions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Questions of Knecta fixture' });
    expect(await within(dialog).findByText('How many customers are there?')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Reference SQL of q01')).toHaveTextContent('SELECT COUNT(*) FROM customers');
    expect(within(dialog).getByText('Graded by its expected outcome: cannot_answer')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox', { name: /question/i })).not.toBeInTheDocument();
  });

  it('phone: layers stack and the changes become cards', async () => {
    restoreViewport = mockViewportWidth(390);
    setup('modified');
    visit();
    expect(await screen.findByRole('region', { name: 'Data layer' })).toBeInTheDocument();
    const changes = screen.getByRole('region', { name: 'Changes from factory' });
    await waitFor(() => expect(within(changes).getByText('Net revenue')).toBeInTheDocument());
    expect(within(changes).queryByRole('table')).not.toBeInTheDocument();
  });

  it('an unknown suite shows the error', async () => {
    vi.mocked(getBenchmarkSuite).mockRejectedValue(new Error('Unknown benchmark suite "nope"'));
    vi.mocked(getBenchmarks).mockResolvedValue(list([]));
    visit();
    expect(await screen.findByText('Unknown benchmark suite "nope"')).toBeInTheDocument();
  });
});

describe('describeChange', () => {
  it('shows only the properties that differ, "Not present" and "Removed"', () => {
    expect(describeChange(threeChanges[2])).toEqual({ factory: 'Synonyms: none', current: 'Synonyms: ["client","account"]' });
    expect(describeChange({ kind: 'dataset', name: 'x', change: 'removed', factory: { description: 'Old' }, current: null })).toEqual({ factory: 'Old', current: 'Removed' });
  });
});

describe('BenchmarkSuitePage steps (#829)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGeneratedSemantics).mockRejectedValue(new Error('not installed'));
    vi.mocked(getOntology).mockRejectedValue(new Error('not found'));
    vi.mocked(getSemanticModel).mockRejectedValue(new Error('not found'));
  });
  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it.each([1440, 390])('shows how far an install is, at %i px', async (width) => {
    restoreViewport = mockViewportWidth(width);
    setup('installing', { detail: { progress: runningJob('install', 'load_data', { done: 8, total: 13 }) }, benchmarks: [] });
    visit();
    const card = await screen.findByRole('region', { name: 'Installing the suite' });
    expect(within(card).getByText('Step 2 of 6')).toBeInTheDocument();
    expect(within(card).getByText('8 of 13 tables')).toBeInTheDocument();
    expect(within(card).getAllByText('Waiting')).toHaveLength(4);
    expect(within(card).getByText(/You can leave this page/)).toBeInTheDocument();
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('Its steps were not recorded')).not.toBeInTheDocument();
  });

  it('a reload says which layers it leaves alone', async () => {
    const progress = runningJob('reload_data', 'index_values', { done: 45, total: 100 });
    for (const step of progress.steps.slice(2, 5)) Object.assign(step, { state: 'skipped', errorCode: 'unchanged' });
    setup('reloading', { detail: { progress }, benchmarks: [] });
    visit();
    const card = await screen.findByRole('region', { name: 'Reloading the data' });
    expect(within(card).getAllByText('Not needed')).toHaveLength(3);
    expect(within(card).getByText('45%')).toBeInTheDocument();
  });

  it('a failed install shows the step, the sentence and the SQL for the administrator', async () => {
    const adminSql = 'ALTER ROLE knecta CREATEDB CREATEROLE;';
    setup('failed', {
      detail: { install: { ...installRow, status: 'failed', errorMessage: 'permission denied to create database', adminSql, retryable: true }, progress: failedJob('install', 'create_database', 'insufficient_privilege') },
      benchmarks: [],
    });
    vi.mocked(installBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'installing', progress: null, install: { ...installRow, status: 'installing' } });
    visit();
    const card = await screen.findByRole('region', { name: 'Installing the suite' });
    expect(within(card).getByRole('heading', { name: 'The install stopped at step 1' })).toBeInTheDocument();
    expect(within(card).getByText(/lacks a PostgreSQL privilege: ask a PostgreSQL administrator/)).toBeInTheDocument();
    expect(within(card).getByText('Details: permission denied to create database')).toBeInTheDocument();
    expect(within(card).getByLabelText('SQL for a PostgreSQL administrator')).toHaveTextContent(adminSql);
    await userEvent.click(within(card).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(installBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture'));
  });

  const failed = (kind: string, step: string) => setup('failed', { detail: { progress: failedJob(kind, step, 'internal') }, benchmarks: [] });
  const tryAgain = async () => userEvent.click(await screen.findByRole('button', { name: 'Try again' }));

  it('Try again on a failed uninstall uninstalls, never installs', async () => {
    failed('uninstall', 'drop_database');
    vi.mocked(uninstallBenchmarkSuite).mockResolvedValue({ key: 'knecta-fixture', status: 'uninstalling', progress: null, install: { ...installRow, status: 'uninstalling' } });
    visit();
    expect(await screen.findByText('Uninstall failed')).toBeInTheDocument();
    await tryAgain();
    await waitFor(() => expect(uninstallBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture'));
    expect(installBenchmarkSuite).not.toHaveBeenCalled();
    expect(await screen.findByText('Uninstall started')).toBeInTheDocument();
  });

  it('Try again on a failed reload reloads the data', async () => {
    failed('reload_data', 'load_data');
    visit();
    await tryAgain();
    await waitFor(() => expect(reloadBenchmarkSuiteData).toHaveBeenCalledWith('knecta-fixture'));
  });

  it.each([
    ['keeps the generated semantics', false],
    ['removes them when the restore was to', true],
  ])('Try again on a failed restore %s', async (_name, removeGenerated) => {
    const progress = failedJob('restore', 'build_ontology', 'ontology_failed');
    if (removeGenerated) progress.steps.push({ key: 'delete_generated', state: 'waiting', done: null, total: null, errorCode: null });
    setup('failed', { detail: { progress }, benchmarks: [] });
    visit();
    await tryAgain();
    await waitFor(() => expect(restoreBenchmarkSuite).toHaveBeenCalledWith('knecta-fixture', { removeGenerated }));
  });

  it('with benchmarks:run only, an uninstall can be tried again and an install cannot', async () => {
    const operator: MockUser = { ...reader, permissions: [...reader.permissions, 'benchmarks:run'] };
    failed('uninstall', 'drop_database');
    const { unmount } = visit(operator);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeEnabled();
    unmount();
    failed('install', 'load_data');
    visit(operator);
    expect(await screen.findByRole('heading', { name: 'The install stopped at step 2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

// Administration → Benchmarks → New benchmark (issue #252, docs/specs/BENCHMARKS.md §11.2, §13):
// validation beside the fields, the debounced estimate, the budget warning, the
// confirm-and-start flow and every refusal of POST /api/benchmarks. BM.28 (#295):
// the per-arm Semantics select, ontology suites and the generated-semantics 409s.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useParams } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import type {
  BenchmarkDetail,
  BenchmarkEstimate,
  BenchmarkGeneratedSemantics,
  BenchmarkListItem,
  BenchmarkOntologySuite,
  BenchmarkSuite,
  BenchmarkSuiteDetail,
} from '../../../types/benchmarks';
import type { LLMProviderInfo } from '../../../types';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmarkSuites: vi.fn(),
  getBenchmarkSuite: vi.fn(),
  getBenchmarks: vi.fn(),
  getBenchmark: vi.fn(),
  estimateBenchmark: vi.fn(),
  createBenchmark: vi.fn(),
  getGeneratedSemantics: vi.fn(),
  getOntologyBenchmarkSuites: vi.fn(),
}));

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, getLlmProviders: vi.fn() };
});

import {
  createBenchmark,
  estimateBenchmark,
  getBenchmark,
  getBenchmarkSuite,
  getBenchmarkSuites,
  getBenchmarks,
  getGeneratedSemantics,
  getOntologyBenchmarkSuites,
} from '../../../services/benchmarks';
import { api, ApiError, getLlmProviders } from '../../../services/api';
import NewBenchmarkPage from '../../../pages/admin/NewBenchmarkPage';

const runner: MockUser = {
  ...mockAdminUser,
  permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run'],
};
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };

const counts = { questions: 83, categories: 3, verifiedQueries: 8, valuePhrases: 16, tables: 13, rows: 3712, datasets: 13, relationships: 18, metrics: 8 };

function suite(key: string, title: string, state: BenchmarkSuite['state']): BenchmarkSuite {
  return { key, version: 3, title, description: '', kind: 'built_in', counts, changelog: [], install: null, state };
}

const fixture = suite('knecta-fixture', 'Knecta fixture', 'factory');
const other = suite('bird-mini', 'BIRD Mini-Dev', 'not_installed');

function detail(over: Partial<BenchmarkSuiteDetail> = {}): BenchmarkSuiteDetail {
  return {
    ...fixture,
    categories: { single_table: 8, join_2: 7, metric: 8 },
    versionMismatch: false,
    semantics: null,
    ontology: { id: 'o1', name: 'Knecta fixture', status: 'ready', dataAgentEnabled: false, outOfDate: null, builtAt: '2026-12-20T10:00:00.000Z' },
    valueIndex: null,
    layers: {
      data: { editable: false, databaseName: 'knecta_benchmark', dataFingerprint: null },
      semanticModel: { editable: true, id: 'm1' },
      ontology: { editable: true, id: 'o1' },
      questions: { editable: false, count: 23 },
    },
    ...over,
  };
}

const providers: LLMProviderInfo[] = [
  { id: '11111111-1111-4111-8111-111111111111', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, model: 'gpt-5.5' },
  { id: '22222222-2222-4222-8222-222222222222', type: 'anthropic', name: 'Anthropic', enabled: true, isDefault: false, model: 'claude-sonnet-5-5' },
];

function estimate(over: Partial<BenchmarkEstimate> = {}): BenchmarkEstimate {
  return {
    trials: 69,
    questions: 23,
    trialsPerQuestion: 3,
    spendUsd: { low: 38.2, high: 46.1 },
    costKnown: true,
    durationSeconds: { low: 6600, high: 6600 },
    budgetUsd: 60,
    mayExceedBudget: false,
    perArm: [{ ref: 'arm-1', label: 'openai · gpt-5.5', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', trials: 69, spendUsd: { low: 38.2, high: 46.1 }, priced: true }],
    basis: {
      source: 'pack_defaults',
      benchmarkId: null,
      benchmarkName: null,
      completedAt: null,
      description: 'From the fixture reference run, at each provider\u2019s current price.',
      profile: {
        median: { promptTokens: 1, completionTokens: 1, llmCalls: 1, durationMs: 1 },
        p90: { promptTokens: 1, completionTokens: 1, llmCalls: 1, durationMs: 1 },
        sampleTrials: 0,
      },
      schemaOnlyProfile: null,
    },
    ...over,
  };
}

function liveItem(): BenchmarkListItem {
  return {
    id: 'live-1',
    name: 'Nightly',
    status: 'running',
    suiteKey: 'knecta-fixture',
    suiteVersion: '3',
    semanticsState: 'factory',
    arms: [],
    progress: { total: 10, done: 2, byVerdict: { pass: 2, fail: 0, error: 0, skipped: 0 } },
    budgetUsd: 20,
    spentUsd: 1,
    costKnown: true,
    topArm: null,
    headlineWithheld: false,
    headlineWithheldReason: null,
    ontologyLift: null,
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-21T10:00:00.000Z',
  };
}

/** The benchmark "Run again" prefills from (`?from=src-1`). */
function sourceBenchmark(over: Partial<BenchmarkDetail> = {}): BenchmarkDetail {
  return {
    ...liveItem(),
    id: 'src-1',
    name: 'Nightly',
    status: 'completed',
    arms: [
      { ref: 'a1', label: 'GPT with ontology', provider: 'openai', model: 'gpt-5.5', mode: 'ontology' },
      { ref: 'a2', label: 'Sonnet control', provider: 'anthropic', model: 'claude-opus-5-5', mode: 'schema_only' },
    ],
    budgetUsd: 40,
    trialsPerQuestion: 5,
    trialTimeoutSeconds: 300,
    questionFilter: { categories: ['join_2', 'metric'] },
    errorMessage: null,
    cancelledAt: null,
    ...over,
  };
}

/** The suite's generated variant (`GET .../generated`). */
function generatedVariant(over: Partial<BenchmarkGeneratedSemantics> = {}): BenchmarkGeneratedSemantics {
  return {
    key: 'knecta-fixture',
    status: 'none',
    semanticModelId: null,
    ontology: null,
    run: null,
    generatedAt: null,
    errorMessage: null,
    stale: false,
    cacheKey: null,
    currentCacheKey: 'sha256:k1',
    settings: null,
    usage: null,
    cost: null,
    score: null,
    ...over,
  };
}

const ONTOLOGY_ID = '33333333-3333-4333-8333-333333333333';

function ontologySuite(over: Partial<BenchmarkOntologySuite> = {}): BenchmarkOntologySuite {
  return {
    key: `ontology:${ONTOLOGY_ID}`,
    kind: 'ontology',
    ontologyId: ONTOLOGY_ID,
    title: 'Sales ontology',
    description: '',
    version: 'vq:abc',
    category: 'verified',
    verifiedQueries: 12,
    minVerifiedQueries: 5,
    available: true,
    state: 'available',
    dataAgentEnabled: true,
    ...over,
  };
}

function BenchmarkStub() {
  const { id } = useParams();
  return <p>Benchmark page {id}</p>;
}

function visit(opts: { user?: MockUser; route?: string } = {}) {
  return render(
    <Routes>
      <Route path="/admin/settings/benchmarks/new" element={<NewBenchmarkPage />} />
      <Route path="/admin/settings/benchmarks/:id" element={<BenchmarkStub />} />
    </Routes>,
    { wrapperOptions: { user: opts.user ?? runner, route: opts.route ?? '/admin/settings/benchmarks/new?suite=knecta-fixture' } },
  );
}

const WAIT = { timeout: 3000 };

/** The page once the suite and the first estimate are on screen. */
async function ready() {
  await screen.findByRole('checkbox', { name: /single_table/ }, WAIT);
  await waitFor(() => expect(estimateBenchmark).toHaveBeenCalled(), WAIT);
  await screen.findByRole('button', { name: 'Start 69 trials' }, WAIT);
}

function lastEstimateBody() {
  const calls = vi.mocked(estimateBenchmark).mock.calls;
  return calls[calls.length - 1][0];
}

async function fillName(user: ReturnType<typeof userEvent.setup>, name = 'Release check') {
  await user.type(screen.getByRole('textbox', { name: /Name/ }), name);
}

describe('NewBenchmarkPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkSuites).mockResolvedValue([fixture, other]);
    vi.mocked(getBenchmarkSuite).mockResolvedValue(detail());
    vi.mocked(getLlmProviders).mockResolvedValue({ providers });
    vi.mocked(estimateBenchmark).mockResolvedValue(estimate());
    vi.mocked(getBenchmarks).mockResolvedValue({ items: [liveItem()], total: 1, page: 1, pageSize: 20, totalPages: 1 });
    vi.mocked(getGeneratedSemantics).mockResolvedValue(generatedVariant());
    vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([]);
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/system-settings') return { benchmarks: { defaultTrials: 3, defaultBudgetUsd: 60, trialTimeoutSeconds: 120, maxArms: 3 } } as never;
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it('preselects the suite from ?suite=, ticks every category and shows the estimate', async () => {
    visit();
    await ready();

    expect(screen.getByRole('radio', { name: /Knecta fixture/ })).toBeChecked();
    for (const name of [/single_table/, /join_2/, /metric/]) expect(screen.getByRole('checkbox', { name })).toBeChecked();
    // The defaults come from the benchmarks settings.
    expect(screen.getByRole('spinbutton', { name: 'Trials per question' })).toHaveValue(3);
    expect(screen.getByRole('spinbutton', { name: 'Budget (USD)' })).toHaveValue(60);
    expect(screen.getByRole('spinbutton', { name: 'Trial timeout (seconds)' })).toHaveValue(120);

    // Every category selected: the whole suite (no categories in the body).
    expect(lastEstimateBody()).toEqual({
      suite: 'knecta-fixture',
      arms: [{ providerId: providers[0].id, mode: 'ontology', semantics: 'gold' }],
      trialsPerQuestion: 3,
      budgetUsd: 60,
      trialTimeoutSeconds: 120,
    });

    const panel = screen.getByRole('complementary', { name: 'Before you start' });
    expect(within(panel).getByText('69')).toBeInTheDocument();
    expect(within(panel).getByText('23 questions × 1 arm × 3 trials')).toBeInTheDocument();
    expect(within(panel).getByText('$38 to $46')).toBeInTheDocument();
    expect(within(panel).getByText(/From the fixture reference run/)).toBeInTheDocument();
    expect(within(panel).getByText('About 1 h 50 min')).toBeInTheDocument();
    expect(within(panel).queryByText(/above the budget/)).not.toBeInTheDocument();
  });

  it('disables a suite that is not installed and says why', async () => {
    visit();
    await ready();
    expect(screen.getByRole('radio', { name: /BIRD Mini-Dev/ })).toBeDisabled();
    expect(screen.getByText(/Not installed: install it on the Benchmarks page/)).toBeInTheDocument();
  });

  it('refreshes the estimate when the form changes', async () => {
    const user = userEvent.setup();
    visit();
    await ready();
    const before = vi.mocked(estimateBenchmark).mock.calls.length;

    const trials = screen.getByRole('spinbutton', { name: 'Trials per question' });
    await user.clear(trials);
    await user.type(trials, '1');
    await user.click(screen.getByRole('checkbox', { name: /join_2/ }));

    await waitFor(() => expect(lastEstimateBody()).toMatchObject({ trialsPerQuestion: 1, categories: ['single_table', 'metric'] }), WAIT);
    // Debounced: the keystrokes and the click did not each send a request.
    expect(vi.mocked(estimateBenchmark).mock.calls.length - before).toBeLessThanOrEqual(2);
  });

  it('warns when the high end of the estimate may pass the budget', async () => {
    vi.mocked(estimateBenchmark).mockResolvedValue(estimate({ mayExceedBudget: true, costKnown: false, perArm: [{ ...estimate().perArm[0], priced: false }] }));
    visit();
    await screen.findByText(/above the budget of \$60/, undefined, WAIT);
    expect(screen.getByText('At least $38 to $46')).toBeInTheDocument();
    expect(screen.getByText(/No price is known for openai · gpt-5.5/)).toBeInTheDocument();
  });

  it('shows validation messages beside the fields and does not start', async () => {
    const user = userEvent.setup();
    visit();
    await ready();

    const trials = screen.getByRole('spinbutton', { name: 'Trials per question' });
    await user.clear(trials);
    await user.type(trials, '11');
    await user.tab();
    expect(screen.getByText('Between 1 and 10.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('Select at least one category.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start benchmark' }));
    expect(screen.getByText('Give the benchmark a name.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Name/ })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(createBenchmark).not.toHaveBeenCalled();
  });

  it('refuses two arms with the same label', async () => {
    const user = userEvent.setup();
    visit();
    await ready();
    await fillName(user);
    await user.click(screen.getByRole('button', { name: 'Add arm' }));
    await user.click(screen.getByRole('button', { name: /^Start/ }));
    expect(within(screen.getByRole('group', { name: 'Arm 2' })).getByText(/Two arms have this label/)).toBeInTheDocument();
    expect(createBenchmark).not.toHaveBeenCalled();
  });

  it('adds a schema-only control arm, caps arms at maxArms and removes one', async () => {
    const user = userEvent.setup();
    visit();
    await ready();

    await user.click(screen.getByRole('button', { name: 'Add arm' }));
    const arm2 = screen.getByRole('group', { name: 'Arm 2' });
    await user.click(within(arm2).getByRole('combobox', { name: 'Mode' }));
    await user.click(await screen.findByRole('option', { name: 'Schema only (control)' }));
    await waitFor(
      () =>
        expect(lastEstimateBody().arms).toEqual([
          { providerId: providers[0].id, mode: 'ontology', semantics: 'gold' },
          { providerId: providers[0].id, mode: 'schema_only' },
        ]),
      WAIT,
    );

    await user.click(screen.getByRole('button', { name: 'Add arm' }));
    expect(screen.getByRole('button', { name: 'Add arm' })).toBeDisabled();
    expect(screen.getByText('Up to 3 arms.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove arm 3' }));
    expect(screen.queryByRole('group', { name: 'Arm 3' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add arm' })).toBeEnabled();
  });

  it('confirms, starts and opens the benchmark page', async () => {
    const user = userEvent.setup();
    vi.mocked(createBenchmark).mockResolvedValue({ id: 'b-new' } as BenchmarkDetail);
    visit();
    await ready();
    await fillName(user);
    await user.type(within(screen.getByRole('group', { name: 'Arm 1' })).getByRole('textbox', { name: 'Label' }), 'GPT');

    await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Runs 69 trials on Knecta fixture with 1 arm/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Start 69 trials' }));

    expect(await screen.findByText('Benchmark page b-new', undefined, WAIT)).toBeInTheDocument();
    expect(createBenchmark).toHaveBeenCalledWith({
      name: 'Release check',
      suite: 'knecta-fixture',
      arms: [{ providerId: providers[0].id, mode: 'ontology', semantics: 'gold', label: 'GPT' }],
      trialsPerQuestion: 3,
      budgetUsd: 60,
      trialTimeoutSeconds: 120,
    });
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    visit();
    await ready();
    await fillName(user);
    await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(createBenchmark).not.toHaveBeenCalled();
  });

  async function startAndFail(error: Error) {
    const user = userEvent.setup();
    vi.mocked(createBenchmark).mockRejectedValue(error);
    visit();
    await ready();
    await fillName(user);
    await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start 69 trials' }));
    return screen.findByRole('alert', undefined, WAIT);
  }

  it('409 BENCHMARK_RUNNING links to the live benchmark', async () => {
    const alert = await startAndFail(new ApiError('A benchmark is already queued or running', 409, 'BENCHMARK_RUNNING'));
    expect(alert).toHaveTextContent('A benchmark is already queued or running');
    expect(within(alert).getByRole('link', { name: 'Open Nightly' })).toHaveAttribute('href', '/admin/settings/benchmarks/live-1');
  });

  it('409 BENCHMARK_RUNNING falls back to the Benchmarks page when the live one cannot be found', async () => {
    vi.mocked(getBenchmarks).mockRejectedValue(new Error('offline'));
    const alert = await startAndFail(new ApiError('A benchmark is already queued or running', 409, 'BENCHMARK_RUNNING'));
    expect(within(alert).getByRole('link', { name: 'Open Benchmarks' })).toHaveAttribute('href', '/admin/settings/benchmarks');
  });

  it('409 SUITE_NOT_READY links to the suite and reloads it', async () => {
    const alert = await startAndFail(new ApiError('Benchmark suite "knecta-fixture" is not installed and ready', 409, 'SUITE_NOT_READY'));
    expect(within(alert).getByRole('link', { name: 'Open the suite' })).toHaveAttribute('href', '/admin/settings/benchmarks/suites/knecta-fixture');
    await waitFor(() => expect(vi.mocked(getBenchmarkSuite).mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('409 ONTOLOGY_OUT_OF_DATE links to rebuild', async () => {
    const alert = await startAndFail(new ApiError('rebuild it first', 409, 'ONTOLOGY_OUT_OF_DATE'));
    expect(within(alert).getByRole('link', { name: 'Rebuild the ontology' })).toHaveAttribute('href', '/admin/settings/benchmarks/suites/knecta-fixture');
  });

  it('400 shows the message (PROVIDER_NOT_CONFIGURED links to the providers)', async () => {
    const alert = await startAndFail(new ApiError('LLM provider x is not configured or not enabled', 400, 'PROVIDER_NOT_CONFIGURED'));
    expect(alert).toHaveTextContent('LLM provider x is not configured or not enabled');
    expect(within(alert).getByRole('link', { name: 'Open LLM providers' })).toHaveAttribute('href', '/admin/settings/llm-providers');
  });

  it('400 INVALID_BENCHMARK shows the message without a link', async () => {
    const alert = await startAndFail(new ApiError('duplicate arm label', 400, 'INVALID_BENCHMARK'));
    expect(alert).toHaveTextContent('duplicate arm label');
    expect(within(alert).queryByRole('link')).not.toBeInTheDocument();
  });

  it('403 BENCHMARKS_DISABLED shows the message', async () => {
    const alert = await startAndFail(new ApiError('Benchmarks are switched off in the system settings', 403, 'BENCHMARKS_DISABLED'));
    expect(alert).toHaveTextContent('Benchmarks are switched off');
    expect(screen.queryByText(/Benchmark page/)).not.toBeInTheDocument();
  });

  it('blocks start while the suite ontology is out of date, with a link to rebuild', async () => {
    vi.mocked(getBenchmarkSuite).mockResolvedValue(
      detail({ ontology: { ...detail().ontology!, outOfDate: 'model_changed' } }),
    );
    visit();
    await ready();
    expect(screen.getByText(/The semantic model changed after the ontology was last built/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Rebuild the ontology' })).toHaveAttribute('href', '/admin/settings/benchmarks/suites/knecta-fixture');
    expect(screen.getByRole('button', { name: 'Start 69 trials' })).toBeDisabled();
  });

  it('blocks start while the installed suite version differs from the pack', async () => {
    vi.mocked(getBenchmarkSuite).mockResolvedValue(detail({ versionMismatch: true }));
    visit();
    await ready();
    expect(screen.getByRole('link', { name: 'Restore the suite' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start 69 trials' })).toBeDisabled();
  });

  it('shows the estimate error in the panel', async () => {
    vi.mocked(estimateBenchmark).mockRejectedValue(new ApiError('unknown category', 400, 'INVALID_BENCHMARK'));
    visit();
    const panel = await screen.findByRole('complementary', { name: 'Before you start' }, WAIT);
    expect(await within(panel).findByText('unknown category', undefined, WAIT)).toBeInTheDocument();
  });

  it('falls back to the API defaults when the settings cannot be read', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError('Forbidden', 403));
    visit();
    await screen.findByRole('checkbox', { name: /single_table/ }, WAIT);
    expect(screen.getByRole('spinbutton', { name: 'Budget (USD)' })).toHaveValue(20);
    expect(screen.getByRole('spinbutton', { name: 'Trial timeout (seconds)' })).toHaveValue(180);
  });

  it('without benchmarks:run, explains instead of showing the form', async () => {
    visit({ user: reader });
    expect(await screen.findByText('You cannot start benchmarks')).toBeInTheDocument();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });
  describe('Run again (?from=<id>)', () => {
    const from = '/admin/settings/benchmarks/new?from=src-1';

    it('prefills name, suite, categories, arms, trials, budget and timeout from that benchmark', async () => {
      vi.mocked(getBenchmark).mockResolvedValue(sourceBenchmark());
      visit({ route: from });
      await screen.findByRole('checkbox', { name: /single_table/ }, WAIT);
      expect(getBenchmark).toHaveBeenCalledWith('src-1');

      expect(screen.getByText(/Prefilled from Nightly/)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /Name/ })).toHaveValue('Nightly (again)');
      expect(screen.getByRole('radio', { name: /Knecta fixture/ })).toBeChecked();
      await waitFor(() => expect(screen.getByRole('checkbox', { name: /join_2/ })).toBeChecked(), WAIT);
      expect(screen.getByRole('checkbox', { name: /metric/ })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: /single_table/ })).not.toBeChecked();
      expect(screen.getByRole('spinbutton', { name: 'Trials per question' })).toHaveValue(5);
      expect(screen.getByRole('spinbutton', { name: 'Budget (USD)' })).toHaveValue(40);
      expect(screen.getByRole('spinbutton', { name: 'Trial timeout (seconds)' })).toHaveValue(300);

      const arm1 = screen.getByRole('group', { name: 'Arm 1' });
      expect(within(arm1).getByRole('textbox', { name: 'Label' })).toHaveValue('GPT with ontology');
      const arm2 = screen.getByRole('group', { name: 'Arm 2' });
      expect(within(arm2).getByRole('textbox', { name: 'Label' })).toHaveValue('Sonnet control');

      // The estimate is asked for the same configuration: the saved model is left empty, another model is kept.
      await waitFor(
        () =>
          expect(lastEstimateBody()).toEqual({
            suite: 'knecta-fixture',
            arms: [
              { providerId: providers[0].id, mode: 'ontology', semantics: 'gold', label: 'GPT with ontology' },
              { providerId: providers[1].id, mode: 'schema_only', model: 'claude-opus-5-5', label: 'Sonnet control' },
            ],
            categories: ['join_2', 'metric'],
            trialsPerQuestion: 5,
            budgetUsd: 40,
            trialTimeoutSeconds: 300,
          }),
        WAIT,
      );
    });

    it('says which arm has no configured provider', async () => {
      vi.mocked(getBenchmark).mockResolvedValue(
        sourceBenchmark({ arms: [{ ref: 'a1', label: 'Gemini arm', provider: 'gemini', model: 'g-2', mode: 'ontology' }], questionFilter: null }),
      );
      visit({ route: from });
      expect(await screen.findByText(/No configured provider matches Gemini arm: choose one for that arm/, undefined, WAIT)).toBeInTheDocument();
      // No category filter: the whole suite.
      await waitFor(() => expect(screen.getByRole('checkbox', { name: /single_table/ })).toBeChecked(), WAIT);
    });

    it('says when hand-picked questions cannot be carried over', async () => {
      vi.mocked(getBenchmark).mockResolvedValue(sourceBenchmark({ questionFilter: { questionIds: ['q01', 'q02'] } }));
      visit({ route: from });
      expect(await screen.findByText(/hand-picked set of questions/, undefined, WAIT)).toBeInTheDocument();
    });

    it('falls back to a blank form when that benchmark cannot be read', async () => {
      vi.mocked(getBenchmark).mockRejectedValue(new ApiError('Benchmark src-1 not found', 404));
      visit({ route: from });
      expect(await screen.findByText(/Could not prefill the form from that benchmark: Benchmark src-1 not found/, undefined, WAIT)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /Name/ })).toHaveValue('');
      expect(screen.getByRole('spinbutton', { name: 'Trials per question' })).toHaveValue(3);
    });
  });
  // ─── BM.28 (#295): semantics per arm, ontology suites, generated 409s ─────

  describe('Semantics per arm', () => {
    async function openSemantics(armName = 'Arm 1') {
      const user = userEvent.setup();
      const arm = screen.getByRole('group', { name: armName });
      await user.click(within(arm).getByRole('combobox', { name: 'Semantics' }));
      return { user, generated: await screen.findByRole('option', { name: /Generated by Knecta/ }) };
    }

    it('defaults to Gold and sends semantics in the estimate', async () => {
      visit();
      await ready();
      const arm = screen.getByRole('group', { name: 'Arm 1' });
      expect(within(arm).getByRole('combobox', { name: 'Semantics' })).toHaveTextContent('Gold (installed model)');
      expect(lastEstimateBody().arms).toEqual([{ providerId: providers[0].id, mode: 'ontology', semantics: 'gold' }]);
      expect(getGeneratedSemantics).toHaveBeenCalledWith('knecta-fixture');
    });

    it.each([
      ['none', generatedVariant(), /Not generated yet: generate it on the suite page/],
      ['generating', generatedVariant({ status: 'generating' }), /Being generated now/],
      ['failed', generatedVariant({ status: 'failed', errorMessage: 'boom' }), /The last generation failed/],
      ['stale', generatedVariant({ status: 'ready', stale: true }), /Out of date: made with other settings, suite version or data/],
    ])('disables Generated with the reason when the variant is %s', async (_state, variant, reason) => {
      vi.mocked(getGeneratedSemantics).mockResolvedValue(variant);
      visit();
      await ready();
      const { generated } = await openSemantics();
      expect(generated).toHaveAttribute('aria-disabled', 'true');
      expect(within(generated).getByText(reason)).toBeInTheDocument();
    });

    it('offers Generated when the variant is ready and sends it in the estimate and the start', async () => {
      vi.mocked(getGeneratedSemantics).mockResolvedValue(generatedVariant({ status: 'ready', semanticModelId: 'gm1' }));
      vi.mocked(estimateBenchmark).mockResolvedValue(
        estimate({ generation: { cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost: { usd: 0.41, known: true }, arms: ['arm-1'] } }),
      );
      vi.mocked(createBenchmark).mockResolvedValue({ ...sourceBenchmark(), id: 'new-1' });
      visit();
      await ready();
      const { user, generated } = await openSemantics();
      expect(generated).not.toHaveAttribute('aria-disabled', 'true');
      await user.click(generated);

      await waitFor(() => expect(lastEstimateBody().arms).toEqual([{ providerId: providers[0].id, mode: 'ontology', semantics: 'generated' }]), WAIT);
      const panel = screen.getByRole('complementary', { name: 'Before you start' });
      await within(panel).findByText('Generated semantics', undefined, WAIT);
      expect(within(panel).getByText(/nothing to generate, nothing spent/)).toBeInTheDocument();

      await fillName(user);
      await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start 69 trials' }));
      await waitFor(() => expect(createBenchmark).toHaveBeenCalled(), WAIT);
      expect(vi.mocked(createBenchmark).mock.calls[0][0].arms).toEqual([{ providerId: providers[0].id, mode: 'ontology', semantics: 'generated' }]);
    });

    it('a schema-only arm has no semantics and sends none', async () => {
      const user = userEvent.setup();
      visit();
      await ready();
      const arm = screen.getByRole('group', { name: 'Arm 1' });
      await user.click(within(arm).getByRole('combobox', { name: 'Mode' }));
      await user.click(await screen.findByRole('option', { name: 'Schema only (control)' }));
      expect(within(arm).getByRole('combobox', { name: 'Semantics' })).toHaveTextContent('None (schema only)');
      expect(within(arm).getByText('A schema-only arm has no semantics.')).toBeInTheDocument();
      await waitFor(() => expect(lastEstimateBody().arms).toEqual([{ providerId: providers[0].id, mode: 'schema_only' }]), WAIT);
    });

    it('?from= keeps a generated arm', async () => {
      vi.mocked(getGeneratedSemantics).mockResolvedValue(generatedVariant({ status: 'ready' }));
      vi.mocked(getBenchmark).mockResolvedValue(
        sourceBenchmark({ arms: [{ ref: 'a1', label: 'GPT generated', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'generated' }] }),
      );
      visit({ route: '/admin/settings/benchmarks/new?from=src-1' });
      await screen.findByText(/Prefilled from Nightly/, undefined, WAIT);
      const arm = screen.getByRole('group', { name: 'Arm 1' });
      await waitFor(() => expect(within(arm).getByRole('combobox', { name: 'Semantics' })).toHaveTextContent('Generated by Knecta'), WAIT);
      await waitFor(
        () => expect(lastEstimateBody().arms).toEqual([{ providerId: providers[0].id, mode: 'ontology', semantics: 'generated', label: 'GPT generated' }]),
        WAIT,
      );
    });

    it('a prefilled generated arm on a stale variant shows the reason and does not estimate', async () => {
      vi.mocked(getGeneratedSemantics).mockResolvedValue(generatedVariant({ status: 'ready', stale: true }));
      vi.mocked(getBenchmark).mockResolvedValue(
        sourceBenchmark({ arms: [{ ref: 'a1', label: 'GPT generated', provider: 'openai', model: 'gpt-5.5', mode: 'ontology', semantics: 'generated' }] }),
      );
      visit({ route: '/admin/settings/benchmarks/new?from=src-1' });
      const arm = await screen.findByRole('group', { name: 'Arm 1' }, WAIT);
      expect(await within(arm).findByText(/Out of date: made with other settings/, undefined, WAIT)).toBeInTheDocument();
      expect(estimateBenchmark).not.toHaveBeenCalled();
    });
  });

  describe('Ontology suites', () => {
    it('lists ontology suites, disables unavailable ones with the reason, and estimates the chosen one', async () => {
      const user = userEvent.setup();
      vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([
        ontologySuite(),
        ontologySuite({
          key: 'ontology:44444444-4444-4444-8444-444444444444',
          ontologyId: '44444444-4444-4444-8444-444444444444',
          title: 'HR ontology',
          verifiedQueries: 2,
          available: false,
          state: 'too_few_verified_queries',
        }),
      ]);
      visit();
      await ready();

      expect(screen.getByText('Your ontologies')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: /HR ontology/ })).toBeDisabled();
      expect(screen.getByText(/Needs at least 5 active verified queries/)).toBeInTheDocument();

      await user.click(screen.getByRole('radio', { name: /Sales ontology/ }));
      const verified = await screen.findByRole('checkbox', { name: /verified/ }, WAIT);
      await waitFor(() => expect(verified).toBeChecked(), WAIT);
      expect(screen.getByText('12 of 12 questions')).toBeInTheDocument();
      await waitFor(() => expect(lastEstimateBody()).toMatchObject({ suite: `ontology:${ONTOLOGY_ID}`, arms: [{ semantics: 'gold' }] }), WAIT);
      // No detail route for an ontology suite.
      expect(getBenchmarkSuite).not.toHaveBeenCalledWith(`ontology:${ONTOLOGY_ID}`);

      // Generated and schema-only are off on an ontology suite, with the reason.
      const arm = screen.getByRole('group', { name: 'Arm 1' });
      await user.click(within(arm).getByRole('combobox', { name: 'Semantics' }));
      const generated = await screen.findByRole('option', { name: /Generated by Knecta/ });
      expect(generated).toHaveAttribute('aria-disabled', 'true');
      expect(within(generated).getByText('An ontology suite is measured with its own semantics only.')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      await user.click(within(arm).getByRole('combobox', { name: 'Mode' }));
      const schemaOnly = await screen.findByRole('option', { name: /Schema only \(control\)/ });
      expect(schemaOnly).toHaveAttribute('aria-disabled', 'true');
    });

    it('preselects an ontology suite from ?suite=', async () => {
      vi.mocked(getOntologyBenchmarkSuites).mockResolvedValue([ontologySuite()]);
      visit({ route: `/admin/settings/benchmarks/new?suite=${encodeURIComponent(`ontology:${ONTOLOGY_ID}`)}` });
      // The category box renders before the page's effect ticks it: wait for the checked state.
      const verified = await screen.findByRole('checkbox', { name: /verified/ }, WAIT);
      await waitFor(() => expect(verified).toBeChecked(), WAIT);
      expect(screen.getByRole('radio', { name: /Sales ontology/ })).toBeChecked();
    });
  });

  describe('Public pack hints (BM.29, #300)', () => {
    const bird: BenchmarkSuite = { ...suite('bird-minidev', 'BIRD Mini-Dev', 'ready'), kind: 'public', version: 1 };
    const birdDetail = (hintsAvailable: boolean) =>
      detail({
        ...bird,
        categories: { simple: 44, moderate: 75, challenging: 31 },
        ontology: null,
        publicPack: { gradingRule: 'bird_ex', hintsAvailable, publisher: 'BIRD team', homepage: '', licence: 'CC-BY-SA-4.0', sourceQuestions: 500, sampleSize: 150 },
      });
    const HINTS = { name: "Give every arm the pack's hints" };

    function withBird(hintsAvailable: boolean) {
      vi.mocked(getBenchmarkSuites).mockResolvedValue([fixture, bird]);
      vi.mocked(getBenchmarkSuite).mockImplementation(async (key: string) => (key === 'bird-minidev' ? birdDetail(hintsAvailable) : detail()));
    }

    it('a built-in suite has no hints switch and sends no hints', async () => {
      visit();
      await ready();
      expect(screen.queryByRole('switch', HINTS)).not.toBeInTheDocument();
      expect(lastEstimateBody()).not.toHaveProperty('hints');
    });

    it('a public pack without hints has no switch', async () => {
      withBird(false);
      visit({ route: '/admin/settings/benchmarks/new?suite=bird-minidev' });
      await screen.findByRole('checkbox', { name: /moderate/ }, WAIT);
      await waitFor(() => expect(lastEstimateBody().suite).toBe('bird-minidev'), WAIT);
      expect(screen.queryByRole('switch', HINTS)).not.toBeInTheDocument();
      expect(lastEstimateBody()).not.toHaveProperty('hints');
    });

    it('a public pack with hints shows the switch off, and sends hints in the estimate and the start', async () => {
      const user = userEvent.setup();
      withBird(true);
      vi.mocked(createBenchmark).mockResolvedValue({ ...sourceBenchmark(), id: 'new-1' });
      visit({ route: '/admin/settings/benchmarks/new?suite=bird-minidev' });
      const hints = await screen.findByRole('switch', HINTS, WAIT);
      expect(hints).not.toBeChecked();
      await waitFor(() => expect(lastEstimateBody()).toMatchObject({ suite: 'bird-minidev', hints: false }), WAIT);

      await user.click(hints);
      expect(hints).toBeChecked();
      await waitFor(() => expect(lastEstimateBody().hints).toBe(true), WAIT);

      await fillName(user);
      await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start 69 trials' }));
      await waitFor(() => expect(createBenchmark).toHaveBeenCalled(), WAIT);
      expect(vi.mocked(createBenchmark).mock.calls[0][0]).toMatchObject({ suite: 'bird-minidev', hints: true });
    });

    it('choosing another suite turns the switch off and hides it', async () => {
      const user = userEvent.setup();
      withBird(true);
      visit({ route: '/admin/settings/benchmarks/new?suite=bird-minidev' });
      await user.click(await screen.findByRole('switch', HINTS, WAIT));
      await user.click(screen.getByRole('radio', { name: /Knecta fixture/ }));
      await screen.findByRole('checkbox', { name: /single_table/ }, WAIT);
      expect(screen.queryByRole('switch', HINTS)).not.toBeInTheDocument();
      await waitFor(() => expect(lastEstimateBody().suite).toBe('knecta-fixture'), WAIT);
      expect(lastEstimateBody()).not.toHaveProperty('hints');
    });

    it('?from= keeps hints', async () => {
      withBird(true);
      vi.mocked(getBenchmark).mockResolvedValue(sourceBenchmark({ suiteKey: 'bird-minidev', questionFilter: null, hints: true }));
      visit({ route: '/admin/settings/benchmarks/new?from=src-1' });
      await screen.findByText(/Prefilled from Nightly/, undefined, WAIT);
      expect(await screen.findByRole('switch', HINTS, WAIT)).toBeChecked();
      await waitFor(() => expect(lastEstimateBody()).toMatchObject({ suite: 'bird-minidev', hints: true }), WAIT);
    });
  });

  describe('409 generated semantics on start', () => {
    it.each([
      ['GENERATED_SEMANTICS_NOT_READY', /has no ready generated model/, 'Generate on the suite page'],
      ['GENERATED_SEMANTICS_STALE', /made with other settings, suite version or data/, 'Regenerate on the suite page'],
    ])('%s explains, links to the suite and reloads the variant', async (code, text, linkName) => {
      const user = userEvent.setup();
      vi.mocked(getGeneratedSemantics).mockResolvedValue(generatedVariant({ status: 'ready' }));
      vi.mocked(createBenchmark).mockRejectedValue(new ApiError('raw API text', 409, code));
      visit();
      await ready();
      await fillName(user);
      await user.click(screen.getByRole('button', { name: 'Start 69 trials' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start 69 trials' }));
      const alert = await screen.findByRole('alert', undefined, WAIT);
      expect(alert).toHaveTextContent(text);
      expect(within(alert).getByRole('link', { name: linkName })).toHaveAttribute('href', '/admin/settings/benchmarks/suites/knecta-fixture');
      await waitFor(() => expect(vi.mocked(getGeneratedSemantics).mock.calls.length).toBeGreaterThanOrEqual(2), WAIT);
    });
  });
});

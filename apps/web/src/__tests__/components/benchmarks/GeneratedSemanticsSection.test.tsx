// The suite page's "Generated semantics" section (BM.28, #295; docs/specs/BENCHMARKS.md §4.3):
// each variant state, Generate (estimate first, then confirm), Regenerate, Delete through
// useConfirm, the ontologies:write requirement and a refused request.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import type { BenchmarkGeneratedSemantics } from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getGeneratedSemantics: vi.fn(),
  generateSemantics: vi.fn(),
  removeGeneratedSemantics: vi.fn(),
  estimateGeneratedSemantics: vi.fn(),
}));

import { estimateGeneratedSemantics, generateSemantics, getGeneratedSemantics, removeGeneratedSemantics } from '../../../services/benchmarks';
import { ApiError } from '../../../services/api';
import { GeneratedSemanticsSection, generationEstimateText } from '../../../components/benchmarks/suite/GeneratedSemanticsSection';
import { SemanticsChip } from '../../../components/benchmarks/suite/SuiteBenchmarksList';
import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';

function variant(over: Partial<BenchmarkGeneratedSemantics> = {}): BenchmarkGeneratedSemantics {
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

const score = {
  relationships: { gold: 18, generated: 17, matched: 16, precision: 0.94, recall: 0.889, f1: 0.914, missed: [], extra: [] },
  primaryKeys: { gold: 13, generated: 13, matched: 13, precision: 1, recall: 1, f1: 1, missed: [], extra: [] },
  metrics: { gold: 8, generated: 6, matched: 5, precision: 0.833, recall: 0.625, f1: 0.714, missed: [], extra: [], status: 'scored' as const },
};

const ready = variant({
  status: 'ready',
  semanticModelId: 'gm1',
  ontology: { id: 'go1', status: 'ready', dataAgentEnabled: false, builtAt: '2026-12-21T09:00:00.000Z' },
  generatedAt: '2026-12-21T09:00:00.000Z',
  cacheKey: 'sha256:k1',
  settings: { suiteVersion: '3', dataFingerprint: 'sha256:d', provider: 'openai', model: 'gpt-5.5' },
  usage: { promptTokens: 40000, completionTokens: 8210, totalTokens: 48210, llmCalls: 15 },
  cost: { usd: 0.412, known: true, unpricedModels: [] },
  score,
});

const runner = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'benchmarks:run', 'ontologies:write'] };

function show(props: Partial<Parameters<typeof GeneratedSemanticsSection>[0]> = {}) {
  return render(
    <GeneratedSemanticsSection suiteKey="knecta-fixture" canRun canWriteOntology canOpenOntology blocked={null} {...props} />,
    { wrapperOptions: { user: runner } },
  );
}

const WAIT = { timeout: 3000 };

describe('GeneratedSemanticsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getGeneratedSemantics).mockResolvedValue(variant());
    vi.mocked(estimateGeneratedSemantics).mockResolvedValue({
      cached: false,
      needsGeneration: true,
      usd: 0.39,
      known: true,
      basis: 'last_generation',
      lastCost: { usd: 0.41, known: true },
      arms: ['arm-1'],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('none: says it is not generated and offers Generate only', async () => {
    show();
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Not generated')).toBeInTheDocument();
    expect(within(section).getByText(/Not generated yet/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Generate' })).toBeEnabled();
    expect(within(section).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('ready: shows the model, cost, usage, score and the generated ontology, with Regenerate and Delete', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue(ready);
    show();
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Ready')).toBeInTheDocument();
    expect(within(section).getByText('openai · gpt-5.5')).toBeInTheDocument();
    expect(within(section).getByText('$0.412')).toBeInTheDocument();
    expect(within(section).getByText('15 model calls · 48,210 tokens')).toBeInTheDocument();
    expect(within(section).getByText('F1 91.4% (16 of 18 matched)')).toBeInTheDocument();
    expect(within(section).getByText('F1 71.4% (5 of 8 matched)')).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Open generated ontology' })).toHaveAttribute('href', '/ontologies/go1');
    expect(within(section).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
    expect(within(section).getByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it('ready with an unpriced model: the cost reads "at least"', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue({ ...ready, cost: { usd: 0.2, known: false, unpricedModels: ['x'] } });
    show();
    expect(await screen.findByText('at least $0.200')).toBeInTheDocument();
  });

  it('stale: warns that benchmarks refuse it until regenerated', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue({ ...ready, stale: true });
    show();
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Stale')).toBeInTheDocument();
    expect(within(section).getByText(/Benchmarks refuse it until you regenerate it/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('failed: shows the error and offers to generate again', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue(variant({ status: 'failed', errorMessage: 'Interrupted by an API restart. Generate again.' }));
    show();
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Failed')).toBeInTheDocument();
    expect(within(section).getByText(/The last generation failed: Interrupted by an API restart/)).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  });

  it('generating: shows progress, disables the actions and polls every 5 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(getGeneratedSemantics).mockResolvedValue(variant({ status: 'generating', run: { ...({} as never), id: 'r1', status: 'generating', llmCalls: 4, totalTokens: 9000 } }));
    show();
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByText('Generating')).toBeInTheDocument();
    expect(within(section).getByRole('progressbar', { name: 'Generating the semantic model' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Regenerate' })).toBeDisabled();
    expect(within(section).getByRole('button', { name: 'Delete' })).toBeDisabled();
    const calls = vi.mocked(getGeneratedSemantics).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BENCHMARKS_POLL_MS);
    });
    expect(vi.mocked(getGeneratedSemantics).mock.calls.length).toBeGreaterThan(calls);
  });

  it('Generate shows the estimate first, then starts the generation', async () => {
    const user = userEvent.setup();
    vi.mocked(generateSemantics).mockResolvedValue({ ...variant({ status: 'generating' }), reused: false });
    show();
    await user.click(await screen.findByRole('button', { name: 'Generate' }));
    expect(estimateGeneratedSemantics).toHaveBeenCalledWith('knecta-fixture');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Generate the semantic model?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Estimated cost about \$0.390, from the last generation/)).toBeInTheDocument();
    expect(generateSemantics).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(generateSemantics).toHaveBeenCalledWith('knecta-fixture', { regenerate: false }), WAIT);
    expect(await screen.findByText('Generation started.')).toBeInTheDocument();
  });

  it('cancelling the confirmation starts nothing', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Generate' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(generateSemantics).not.toHaveBeenCalled();
  });

  it('Regenerate sends regenerate: true and says when nothing was spent', async () => {
    const user = userEvent.setup();
    vi.mocked(getGeneratedSemantics).mockResolvedValue(ready);
    vi.mocked(estimateGeneratedSemantics).mockResolvedValue({ cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost: { usd: 0.412, known: true }, arms: [] });
    vi.mocked(generateSemantics).mockResolvedValue({ ...ready, reused: true });
    show();
    await user.click(await screen.findByRole('button', { name: 'Regenerate' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/regenerating runs the agent again. The last generation cost \$0.412/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(generateSemantics).toHaveBeenCalledWith('knecta-fixture', { regenerate: true }), WAIT);
    expect(await screen.findByText(/it was reused and nothing was spent/)).toBeInTheDocument();
  });

  it('says so when the estimate cannot be read, and still lets the admin decide', async () => {
    const user = userEvent.setup();
    vi.mocked(estimateGeneratedSemantics).mockRejectedValue(new ApiError('Benchmarks are switched off', 403, 'BENCHMARKS_DISABLED'));
    show();
    await user.click(await screen.findByRole('button', { name: 'Generate' }));
    expect(within(await screen.findByRole('dialog')).getByText(/The cost could not be estimated: Benchmarks are switched off/)).toBeInTheDocument();
  });

  it('without ontologies:write, Generate is disabled and says why', async () => {
    show({ canWriteOntology: false });
    const section = screen.getByRole('region', { name: 'Generated semantics' });
    expect(await within(section).findByRole('button', { name: 'Generate' })).toBeDisabled();
    expect(within(section).getByText(/needs the ontologies:write permission/)).toBeInTheDocument();
  });

  it('without benchmarks:run, the section is read-only', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue(ready);
    show({ canRun: false });
    await screen.findByText('Ready');
    expect(screen.queryByRole('button', { name: 'Regenerate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('while a benchmark on the suite is live, the actions are disabled with the reason', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue(ready);
    show({ blocked: 'A benchmark on this suite is queued or running.' });
    expect(await screen.findByRole('button', { name: 'Regenerate' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByText(/Regenerate is unavailable: A benchmark on this suite is queued or running/)).toBeInTheDocument();
  });

  it('Delete asks through useConfirm, then removes the variant', async () => {
    const user = userEvent.setup();
    vi.mocked(getGeneratedSemantics).mockResolvedValueOnce(ready).mockResolvedValue(variant());
    vi.mocked(removeGeneratedSemantics).mockResolvedValue(variant({ status: 'uninstalling' }));
    show();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Deletes the generated semantic model and its ontology/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete generated semantics' }));
    await waitFor(() => expect(removeGeneratedSemantics).toHaveBeenCalledWith('knecta-fixture'), WAIT);
    expect(await screen.findByText('Deleting the generated semantics.')).toBeInTheDocument();
    expect(await screen.findByText('Not generated')).toBeInTheDocument();
  });

  it('a refused generation (409) is shown in an error banner', async () => {
    const user = userEvent.setup();
    vi.mocked(generateSemantics).mockRejectedValue(new ApiError('A benchmark on suite "knecta-fixture" is queued or running', 409, 'BENCHMARK_RUNNING'));
    show();
    await user.click(await screen.findByRole('button', { name: 'Generate' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Generate' }));
    expect(await screen.findByText(/is queued or running/, undefined, WAIT)).toBeInTheDocument();
  });

  it('a variant that cannot be read shows the error with Retry', async () => {
    vi.mocked(getGeneratedSemantics).mockRejectedValue(new Error('Benchmark suite "knecta-fixture" is not installed'));
    show();
    expect(await screen.findByText(/is not installed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });
});

describe('generationEstimateText', () => {
  it('reads each basis', () => {
    expect(generationEstimateText(null, false)).toBe('The cost could not be estimated.');
    expect(generationEstimateText({ cached: true, needsGeneration: false, usd: 0, known: true, basis: 'cached', lastCost: null, arms: [] }, false)).toMatch(/reused and nothing is spent/);
    expect(generationEstimateText({ cached: false, needsGeneration: true, usd: null, known: false, basis: 'none', lastCost: null, arms: [] }, false)).toMatch(/no cost estimate/);
    expect(generationEstimateText({ cached: false, needsGeneration: true, usd: 0.2, known: false, basis: 'last_generation', lastCost: null, arms: [] }, true)).toMatch(/Estimated cost at least \$0.200/);
  });
});

describe('SemanticsChip', () => {
  it.each([
    ['factory', 'Factory'],
    ['modified', 'Modified'],
    ['generated', 'Generated'],
    [null, 'Not recorded'],
  ] as const)('%s reads "%s"', (state, label) => {
    render(<SemanticsChip state={state} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe('GeneratedSemanticsSection when a poll fails (#814)', () => {
  const generating = variant({ status: 'generating', run: { ...({} as never), id: 'r1', status: 'generating', llmCalls: 4, totalTokens: 9000 } });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the progress and shows the notice, not an error, after 3 failures', async () => {
    vi.mocked(getGeneratedSemantics).mockResolvedValue(generating);
    show();
    await screen.findByText('Generating');
    await advance(0);
    vi.mocked(getGeneratedSemantics).mockRejectedValue(new Error('down'));

    await advance(BENCHMARKS_POLL_MS);
    await advance(BENCHMARKS_POLL_MS * 2);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await advance(15_000);

    expect(screen.getByText('Connection lost.').closest('[role="status"]')).toHaveTextContent('This does not stop the generation.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Generating the semantic model' })).toBeInTheDocument();

    vi.mocked(getGeneratedSemantics).mockResolvedValue(generating);
    await advance(15_000);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });
});

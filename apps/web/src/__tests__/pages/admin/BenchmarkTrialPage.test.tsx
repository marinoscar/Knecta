// Administration → Benchmarks → one benchmark → one trial (issue #254,
// docs/specs/BENCHMARKS.md §8, §11.5): pass, fail, error; the checks, both
// SQLs with row counts (never a row), grounding, model calls, siblings;
// "Open full trace" only with data_agent:read; a removed chat.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { THREE_ARMS, benchmarkOf, trialOf } from '../../utils/benchmarkFixtures';
import type { BenchmarkTrialDetail, BenchmarkTrialTrace } from '../../../types/benchmarks';

vi.mock('../../../services/benchmarks', () => ({
  getBenchmark: vi.fn(),
  getBenchmarkTrial: vi.fn(),
  getBenchmarkTrialTraces: vi.fn(),
}));

import { getBenchmark, getBenchmarkTrial, getBenchmarkTrialTraces } from '../../../services/benchmarks';
import { ApiError } from '../../../services/api';
import BenchmarkTrialPage from '../../../pages/admin/BenchmarkTrialPage';

const tracer: MockUser = { ...mockAdminUser, permissions: [...mockAdminUser.permissions, 'benchmarks:read', 'data_agent:read'] };
const reader: MockUser = { ...mockAdminUser, permissions: ['system_settings:read', 'benchmarks:read'] };
const WAIT = { timeout: 3000 };

const REFERENCE = 'SELECT COUNT(*)\nFROM knecta_bench.orders o\nJOIN knecta_bench.dim_date d ON d.date_key = o.ship_date_key\nWHERE d.year = 2024 AND d.month = 3';
const GENERATED = 'SELECT COUNT(*) AS orders_shipped\nFROM knecta_bench.orders o\nJOIN knecta_bench.dim_date d ON d.date_key = o.order_date_key\nWHERE d.year = 2024 AND d.month = 3';

const GROUNDING: NonNullable<BenchmarkTrialDetail['grounding']> = {
  datasets: [
    { name: 'orders', needed: true },
    { name: 'dim_date', needed: true },
    { name: 'customers', needed: false },
  ],
  neededKnown: true,
  joinPath: [{ from: 'orders', to: 'dim_date', relationship: 'orders_ship_date' }],
};

function detail(over: Partial<BenchmarkTrialDetail> = {}): BenchmarkTrialDetail {
  return {
    ...trialOf({ id: 't2', questionId: 'q14', category: 'ambiguous_join', trialIndex: 1, verdict: 'fail', failureReason: 'wrong_result', durationMs: 7400, costUsd: 0.051 }),
    checks: [
      { name: 'outcome', pass: true, detail: null },
      { name: 'rows', pass: false, detail: 'row count differs: expected 1, got 1 (values differ)' },
      { name: 'declared_joins', pass: true, detail: null },
    ],
    finalSql: GENERATED,
    resultSummary: { expectedRowCount: 1, actualRowCount: 1, mismatchKind: 'row_values' },
    metrics: {
      durationMs: 7400,
      timeToFirstTextMs: 5100,
      llmCalls: 2,
      promptTokens: 9466,
      completionTokens: 446,
      costUsd: 0.051,
      costKnown: true,
      phaseDurationsMs: { router: 4900, explainer: 1600 },
      revisionsUsed: 0,
      retrievalRecall: 1,
      guards: { ambiguousDate: { fired: false, checked: true, clarified: false, roundLimitReached: false }, conceptCoverage: { fired: false, checked: true, missing: 0 } },
      caveatCount: 1,
      fallbackOccurred: false,
      models: [{ provider: 'openai', model: 'gpt-5.5', calls: 2 }],
    },
    question: { text: 'How many orders shipped in March 2024?', referenceSql: REFERENCE, expect: 'answer', followUpOf: null, orderMatters: false },
    siblings: [
      { id: 't1', armRef: 'a1', armLabel: 'Ontology · gpt-5.5', trialIndex: 0, status: 'completed', verdict: 'pass', failureReason: null },
      { id: 't2', armRef: 'a1', armLabel: 'Ontology · gpt-5.5', trialIndex: 1, status: 'completed', verdict: 'fail', failureReason: 'wrong_result' },
      { id: 't3', armRef: 'a1', armLabel: 'Ontology · gpt-5.5', trialIndex: 2, status: 'completed', verdict: 'fail', failureReason: 'wrong_result' },
      { id: 't4', armRef: 'a3', armLabel: 'Schema only · gpt-5.5', trialIndex: 0, status: 'completed', verdict: 'fail', failureReason: 'wrong_result' },
    ],
    traceAvailable: true,
    grounding: GROUNDING,
    trace: { chatId: 'c1', messageId: 'm1' },
    ...over,
  };
}

function trace(): BenchmarkTrialTrace {
  return {
    id: 'tr1',
    messageId: 'm1',
    phase: 'router',
    callIndex: 0,
    stepId: null,
    purpose: 'Route and write SQL',
    provider: 'openai',
    model: 'gpt-5.5',
    temperature: null,
    reasoningEffort: null,
    structuredOutput: true,
    promptMessages: [],
    responseContent: '{}',
    toolCalls: null,
    promptTokens: 9104,
    completionTokens: 388,
    totalTokens: 9492,
    startedAt: '2026-12-21T09:14:00.000Z',
    completedAt: '2026-12-21T09:14:05.000Z',
    durationMs: 4900,
    error: null,
  } as BenchmarkTrialTrace;
}

function visit(user: MockUser = tracer) {
  return render(
    <Routes>
      <Route path="/admin/settings/benchmarks/:id/trials/:trialId" element={<BenchmarkTrialPage />} />
    </Routes>,
    { wrapperOptions: { user, route: '/admin/settings/benchmarks/b1/trials/t2' } },
  );
}

describe('BenchmarkTrialPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBenchmarkTrial).mockResolvedValue(detail());
    vi.mocked(getBenchmark).mockResolvedValue(benchmarkOf(THREE_ARMS));
    vi.mocked(getBenchmarkTrialTraces).mockResolvedValue([trace()]);
  });

  it('names the registered model of the arms, and an unknown cost (#1395)', async () => {
    const b = benchmarkOf(THREE_ARMS);
    vi.mocked(getBenchmark).mockResolvedValue({ ...b, arms: b.arms.map((a) => (a.ref === 'a1' ? { ...a, modelId: 'm1', modelName: 'House large' } : a)) });
    const t = detail();
    vi.mocked(getBenchmarkTrial).mockResolvedValue({ ...t, costUsd: null, costKnown: false, metrics: { ...t.metrics, costUsd: null, costKnown: false } });
    visit();
    expect(await screen.findByText(/arm A, Ontology · gpt-5\.5 · House large · trial 2 of 3 .*· cost unknown$/, undefined, WAIT)).toBeInTheDocument();
    const siblings = within(screen.getByRole('region', { name: 'This question across the benchmark' }));
    expect(siblings.getByText('Ontology · gpt-5.5 · House large')).toBeInTheDocument();
    expect(siblings.getByText('Schema only · gpt-5.5')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('shows a failed trial: heading, verdict and reason, facts, checks, both SQLs with row counts', async () => {
    visit();
    expect(await screen.findByRole('heading', { level: 1, name: 'How many orders shipped in March 2024?' }, WAIT)).toBeInTheDocument();
    expect(getBenchmarkTrial).toHaveBeenCalledWith('b1', 't2');
    expect(screen.getByText('Fail · wrong result')).toBeInTheDocument();
    expect(screen.getByText('ambiguous_join · arm A, Ontology · gpt-5.5 · trial 2 of 3 · 7.4 s · 2 model calls · 9,912 tokens · $0.051')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← DA3 guards, full suite' })).toHaveAttribute('href', '/admin/settings/benchmarks/b1');

    const checks = screen.getByRole('list', { name: 'Checks' });
    const rows = within(checks).getByText('Rows match the reference').closest('li') as HTMLElement;
    expect(within(rows).getByText('Failed')).toBeInTheDocument();
    expect(within(rows).getByText(/row count differs/)).toBeInTheDocument();
    expect(within(within(checks).getByText('Outcome is the one expected').closest('li') as HTMLElement).getByText('Passed')).toBeInTheDocument();
    expect(within(checks).getByText('Context pack held every needed dataset')).toBeInTheDocument();

    const reference = screen.getByRole('region', { name: 'Reference SQL' });
    expect(reference).toHaveTextContent('ship_date_key');
    expect(screen.getByRole('region', { name: 'Generated SQL' })).toHaveTextContent('order_date_key');
    expect(screen.getAllByText('Returns 1 row')).toHaveLength(2);
    expect(screen.getByText(/An expected row was not found in the result/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Reference SQL' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Generated SQL' })).toBeInTheDocument();
  });

  it('copies the generated SQL', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    visit();
    await user.click(await screen.findByRole('button', { name: 'Copy Generated SQL' }, WAIT));
    expect(writeText).toHaveBeenCalledWith(GENERATED);
  });

  it('shows grounding, model calls and the question across the benchmark', async () => {
    visit();
    const grounding = await screen.findByRole('region', { name: 'Grounding' }, WAIT);
    expect(within(grounding).getByText(/Context-pack recall 100.0%/)).toBeInTheDocument();
    expect(within(grounding).getByText('Ambiguous date · did not act')).toBeInTheDocument();

    const calls = screen.getByRole('region', { name: 'Model calls' });
    expect(within(calls).getByText('9,466 in · 446 out')).toBeInTheDocument();
    expect(within(within(calls).getByRole('table', { name: 'Models that served the trial' })).getByText('gpt-5.5')).toBeInTheDocument();
    expect(within(within(calls).getByRole('table', { name: 'Time per phase' })).getByText('4.9 s')).toBeInTheDocument();

    const siblings = screen.getByRole('list', { name: 'Trials of this question' });
    expect(within(siblings).getByText('Trial 2 (this trial)')).toBeInTheDocument();
    // The name starts with the visible words ("Trial 1", "Pass"); the arm follows for screen readers (#303).
    const sibling = within(siblings).getByRole('link', { name: /^Trial 1\s*Pass\s?, Ontology · gpt-5\.5$/ });
    expect(sibling).toHaveAttribute('href', '/admin/settings/benchmarks/b1/trials/t1');
    expect(within(siblings).getByText('1 of 3 passed')).toBeInTheDocument();
    expect(within(siblings).getByText('0 of 1 passed')).toBeInTheDocument();
  });

  it('opens the full trace with data_agent:read', async () => {
    const user = userEvent.setup();
    visit();
    await user.click(await screen.findByRole('button', { name: 'Open full trace' }, WAIT));
    const dialog = await screen.findByRole('dialog', { name: 'Full trace' });
    expect(await within(dialog).findByText('Route and write SQL')).toBeInTheDocument();
    expect(getBenchmarkTrialTraces).toHaveBeenCalledWith('b1', 't2');
  });

  it('without data_agent:read, no trace and says why', async () => {
    vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ trace: null }));
    visit(reader);
    await screen.findByRole('region', { name: 'Model calls' }, WAIT);
    expect(screen.queryByRole('button', { name: 'Open full trace' })).not.toBeInTheDocument();
    expect(screen.getByText(/also needs the data_agent:read permission/)).toBeInTheDocument();
    expect(getBenchmarkTrialTraces).not.toHaveBeenCalled();
  });

  it('a passed trial', async () => {
    vi.mocked(getBenchmarkTrial).mockResolvedValue(
      detail({
        verdict: 'pass',
        failureReason: null,
        checks: [
          { name: 'outcome', pass: true, detail: null },
          { name: 'rows', pass: true, detail: null },
        ],
        resultSummary: { expectedRowCount: 57, actualRowCount: 57, mismatchKind: null },
      }),
    );
    visit();
    expect(await screen.findByText('How many orders shipped in March 2024?', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText('1 of 3 passed')).toBeInTheDocument();
    expect(document.querySelector('[data-status="completed"]')).toHaveTextContent('Pass');
    expect(screen.getAllByText('Returns 57 rows')).toHaveLength(2);
    expect(screen.queryByText(/not found in the result/)).not.toBeInTheDocument();
    expect(screen.queryByText('Failed')).not.toBeInTheDocument();
  });

  it('an error trial explains it is left out of accuracy', async () => {
    vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ verdict: 'error', failureReason: 'timeout', checks: [], finalSql: null, resultSummary: null }));
    visit();
    expect(await screen.findByText('Error · timeout', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/left out of accuracy/)).toBeInTheDocument();
    expect(screen.getByText('The agent sent no query.')).toBeInTheDocument();
    expect(screen.getByText(/No check was recorded/)).toBeInTheDocument();
  });

  it('a trial whose chat was removed still renders from the trial row', async () => {
    vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ traceAvailable: false, trace: null }));
    visit();
    expect(await screen.findByText(/the chat this trial ran in was deleted/, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getAllByText('Chat removed').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Open full trace' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Generated SQL' })).toHaveTextContent('order_date_key');
  });

  it('a question no longer in the suite reads as its id', async () => {
    vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ question: null }));
    visit();
    expect(await screen.findByRole('heading', { level: 1, name: 'q14' }, WAIT)).toBeInTheDocument();
    expect(screen.getByText('Question no longer in the suite')).toBeInTheDocument();
    expect(screen.getByText(/no longer has this question/)).toBeInTheDocument();
  });

  it('shows a load error with Retry', async () => {
    const user = userEvent.setup();
    vi.mocked(getBenchmarkTrial).mockRejectedValueOnce(new ApiError('Trial t2 of benchmark b1 not found', 404));
    visit();
    expect(await screen.findByText('Trial t2 of benchmark b1 not found', undefined, WAIT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'How many orders shipped in March 2024?' })).toBeInTheDocument(), WAIT);
  });

  describe('grounding: context pack and join path (#293)', () => {
    async function groundingRegion() {
      return screen.findByRole('region', { name: 'Grounding' }, WAIT);
    }

    it('lists the context-pack datasets in order and marks the needed ones with a chip', async () => {
      visit();
      const grounding = await groundingRegion();
      const list = within(grounding).getByRole('list', { name: 'Context-pack datasets' });
      const items = within(list).getAllByRole('listitem');
      expect(items.map((li) => li.textContent?.replace('Needed', '').trim())).toEqual(['orders', 'dim_date', 'customers']);
      expect(within(items[0]).getByText('Needed')).toBeInTheDocument();
      expect(within(items[1]).getByText('Needed')).toBeInTheDocument();
      expect(within(items[2]).queryByText('Needed')).not.toBeInTheDocument();
      expect(within(grounding).getByText('3 datasets in pack order · 2 needed by the reference SQL')).toBeInTheDocument();
    });

    it('says needed datasets are unknown when there is no reference SQL, and marks none', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(
        detail({ grounding: { ...GROUNDING, datasets: GROUNDING.datasets.map((d) => ({ ...d, needed: false })), neededKnown: false } }),
      );
      visit();
      const grounding = await groundingRegion();
      expect(within(grounding).getByText(/needed datasets are unknown: the question has no reference SQL/)).toBeInTheDocument();
      expect(within(grounding).queryByText('Needed')).not.toBeInTheDocument();
      expect(within(within(grounding).getByRole('list', { name: 'Context-pack datasets' })).getAllByRole('listitem')).toHaveLength(3);
    });

    it('shows the join path as readable steps', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(
        detail({
          grounding: {
            ...GROUNDING,
            joinPath: [
              { from: 'orders', to: 'dim_date', relationship: 'orders_ship_date' },
              { from: 'orders', to: 'customers', relationship: 'orders_customer' },
            ],
          },
        }),
      );
      visit();
      const grounding = await groundingRegion();
      const steps = within(within(grounding).getByRole('list', { name: 'Join path' })).getAllByRole('listitem');
      expect(steps).toHaveLength(2);
      expect(steps[0]).toHaveTextContent('orders → dim_date via orders_ship_date');
      expect(steps[1]).toHaveTextContent('orders → customers via orders_customer');
    });

    it('an empty join path reads "Single dataset, no joins"', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ grounding: { ...GROUNDING, joinPath: [] } }));
      visit();
      const grounding = await groundingRegion();
      expect(within(grounding).getByText('Single dataset, no joins')).toBeInTheDocument();
      expect(within(grounding).queryByRole('list', { name: 'Join path' })).not.toBeInTheDocument();
    });

    it('a null join path reads "Not recorded" while the datasets still show', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ grounding: { ...GROUNDING, joinPath: null } }));
      visit();
      const grounding = await groundingRegion();
      expect(within(grounding).getByText('Not recorded')).toBeInTheDocument();
      expect(within(grounding).getByRole('list', { name: 'Context-pack datasets' })).toBeInTheDocument();
    });

    it('null grounding reads "Not recorded" and lists nothing', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ grounding: null }));
      visit();
      const grounding = await groundingRegion();
      expect(within(grounding).getByText('Not recorded')).toBeInTheDocument();
      expect(within(grounding).queryByRole('list', { name: 'Context-pack datasets' })).not.toBeInTheDocument();
      expect(within(grounding).queryByRole('list', { name: 'Join path' })).not.toBeInTheDocument();
      expect(within(grounding).getByText('Ambiguous date · did not act')).toBeInTheDocument();
    });

    it('the schema-only arm says it has no ontology grounding', async () => {
      vi.mocked(getBenchmarkTrial).mockResolvedValue(detail({ armRef: 'a3', armMode: 'schema_only', grounding: null }));
      visit();
      const grounding = await groundingRegion();
      expect(within(grounding).getByText(/Schema-only control arm: it has no ontology grounding/)).toBeInTheDocument();
      expect(within(grounding).queryByText('Not recorded')).not.toBeInTheDocument();
      expect(within(grounding).queryByText(/Context-pack recall/)).not.toBeInTheDocument();
      expect(within(grounding).queryByRole('list', { name: 'Context-pack datasets' })).not.toBeInTheDocument();
    });
  });
});

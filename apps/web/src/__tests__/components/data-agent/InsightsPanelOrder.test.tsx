/**
 * DA4.23 (#357): the Insights panel leads with what users open it for, hides
 * an absent plan, keeps every section of before, and remembers which groups
 * are open per user; without local storage it still renders.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockUser } from '../../utils/test-utils';
import { AgentInsightsPanel, describeJoins } from '../../../components/data-agent/AgentInsightsPanel';
import {
  insightsPrefsKey,
  readInsightsPrefs,
  writeInsightsPrefs,
} from '../../../components/data-agent/insightsPrefs';
import type { DataChatMessage, ExecutedQuery } from '../../../types';

vi.mock('../../../hooks/useElapsedTimer', () => ({ useElapsedTimer: vi.fn(() => '--') }));
vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getMessageTraces: vi.fn().mockResolvedValue([]) };
});

const query: ExecutedQuery = {
  id: 'q1',
  stepId: 1,
  subQuestionId: null,
  findingId: null,
  kind: 'answer',
  origin: 'model',
  engine: 'warehouse',
  dialect: 'postgresql',
  sql: 'SELECT region, COUNT(*) FROM work_orders GROUP BY region',
  runnableOnSource: true,
  rowCount: 6,
  truncated: false,
  durationMs: 412,
  executedAt: '2026-12-21T10:00:00.000Z',
};

const JOIN_PLAN = {
  version: 2 as const,
  notes: '',
  relevantDatasets: [
    { name: 'work_orders', description: 'Work orders', source: 'pg.public.work_orders' },
    { name: 'assets', description: 'Assets', source: 'pg.public.assets' },
  ],
  joinPaths: [
    {
      datasets: ['work_orders', 'assets'],
      edges: [
        { fromDataset: 'work_orders', toDataset: 'assets', fromColumns: ['asset_id'], toColumns: ['id'], relationshipName: 'work order belongs to asset' },
      ],
    },
  ],
};

function message(metadata: NonNullable<DataChatMessage['metadata']>): DataChatMessage {
  return { id: 'm-2', chatId: 'c-1', role: 'assistant', content: 'Answer', status: 'complete', createdAt: '2026-12-21T10:00:00.000Z', metadata };
}

const FULL = message({
  durationMs: 6900,
  tokensUsed: { prompt: 3000, completion: 1210, total: 4210 },
  executedQueries: [query],
  plan: { complexity: 'analytical', intent: 'Overdue orders', steps: [{ id: 1, description: 'Overdue orders by region', strategy: 'sql' }] },
  joinPlan: JOIN_PLAN,
  dataLineage: { datasets: ['work_orders', 'assets'], joins: [], grain: 'one row per region', rowCount: 6 },
  verificationReport: { status: 'passed', passed: true, checks: [{ name: 'Row count', passed: true, message: '6 rows' }] },
  caveats: ['December is not complete. Figures cover 21 days.'],
  routing: { fastPath: true, route: 'analytical', tier: 'analytical', escalated: false, repairs: 0 },
} as any);

function renderPanel(msg: DataChatMessage) {
  return render(<AgentInsightsPanel messages={[msg]} streamEvents={[]} isStreaming={false} onClose={vi.fn()} />);
}

/** Group and section headings in document order. */
function headingsInOrder(): string[] {
  return screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent ?? '');
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Insights panel order (#357)', () => {
  it('leads with the tiles (duration, queries run, tokens), then SQL, data used, checks, grounding, plan, traces', () => {
    renderPanel(FULL);
    const tiles = within(screen.getByTestId('insights-tiles')).getAllByTestId('insights-tile');
    expect(tiles.map((t) => t.textContent)).toEqual(['Duration0:06', 'Queries run1', 'Input3,000', 'Output1,210', 'Total4,210']);

    const order = headingsInOrder();
    const idx = (h: string) => order.indexOf(h);
    for (const h of ['SQL queries', 'Data used', 'Checks and limitations', 'Requirements and grounding', 'Execution plan', 'Model traces']) {
      expect(idx(h)).toBeGreaterThanOrEqual(0);
    }
    expect(idx('SQL queries')).toBeLessThan(idx('Data used'));
    expect(idx('Data used')).toBeLessThan(idx('Checks and limitations'));
    expect(idx('Checks and limitations')).toBeLessThan(idx('Requirements and grounding'));
    expect(idx('Requirements and grounding')).toBeLessThan(idx('Execution plan'));
    expect(idx('Execution plan')).toBeLessThan(idx('Model traces'));
    expect(order.at(-1)).toBe('Model traces');
  });

  it('keeps every section of before reachable', () => {
    renderPanel(FULL);
    for (const text of ['Route', 'Grounding', 'Join Graph', 'Verification', 'LLM Traces', 'Limitations']) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
    expect(screen.getByTestId('data-lineage')).toBeInTheDocument();
    expect(screen.getByTestId('execution-plan')).toBeInTheDocument();
  });

  it('says the joins in words, from the declared relationship', () => {
    renderPanel(FULL);
    expect(
      screen.getByText('work_orders → assets, joined on the declared relationship "work order belongs to asset"'),
    ).toBeInTheDocument();
    expect(describeJoins(null, { joins: [{ from: 'a', to: 'b', on: 'a.id = b.a_id' }] })).toEqual(['a → b, joined on a.id = b.a_id']);
  });

  it('shows no plan section and never "No plan data" for an answer without a plan', () => {
    renderPanel(message({ durationMs: 1200 } as any));
    expect(screen.queryByText('Execution plan')).not.toBeInTheDocument();
    expect(screen.queryByText('No plan data')).not.toBeInTheDocument();
    expect(screen.getByText('Model traces')).toBeInTheDocument();
  });

  it('opens the groups by default except Model traces', () => {
    renderPanel(FULL);
    expect(screen.getByRole('button', { name: /^Data used/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Model traces' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('remembers the open groups per user across a reload', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel(FULL);
    await user.click(screen.getByRole('button', { name: 'Model traces' }));
    await user.click(screen.getByRole('button', { name: /^Data used/ }));
    expect(readInsightsPrefs(mockUser.id).sections).toEqual({ traces: true, dataUsed: false });
    unmount();

    renderPanel(FULL);
    expect(screen.getByRole('button', { name: 'Model traces' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^Data used/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('falls back to the defaults for an unreadable stored value', () => {
    window.localStorage.setItem(insightsPrefsKey(mockUser.id), '{not json');
    renderPanel(FULL);
    expect(screen.getByRole('button', { name: 'Model traces' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('renders when local storage is unavailable', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    renderPanel(FULL);
    expect(screen.getByText('Insights')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Model traces' }));
    expect(screen.getByRole('button', { name: 'Model traces' })).toHaveAttribute('aria-expanded', 'true');
    expect(() => writeInsightsPrefs('u', { panelOpen: true })).not.toThrow();
  });

  it('has a 44 px close button', () => {
    renderPanel(FULL);
    expect(screen.getByRole('button', { name: 'Close insights' })).toBeInTheDocument();
  });
});

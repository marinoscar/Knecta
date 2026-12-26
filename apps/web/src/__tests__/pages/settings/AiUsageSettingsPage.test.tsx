// Settings → AI usage: a person's own tokens (AIU.10, #997).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { mockUser, render } from '../../utils/test-utils';
import { budgetOf, summaryOf, totalsOf } from '../../components/ai-usage/fixtures';
import { ApiError } from '../../../services/http';
import type { MyUsage, TokenBudget, UsageDay } from '../../../types/aiUsage';

vi.mock('../../../services/aiUsage', () => ({ getMyUsage: vi.fn(), getUsageSummary: vi.fn(), getUsageUsers: vi.fn(), downloadUsageExport: vi.fn() }));
vi.mock('../../../components/ai-usage/TokensPerDayBars', () => ({
  default: ({ days, cap }: { days: UsageDay[]; cap: number | null }) => <div data-testid="bars">{`${days.length} days, cap ${cap}`}</div>,
}));

import AiUsageSettingsPage from '../../../pages/settings/AiUsageSettingsPage';
import * as service from '../../../services/aiUsage';

const getMyUsage = vi.mocked(service.getMyUsage);
const NOW = new Date('2026-12-25T21:46:00Z');

function mine(budget: Partial<TokenBudget> = {}, over: Partial<MyUsage> = {}): MyUsage {
  const { from, to, historyStartsOn, totals, previousTotalTokens, byDay, byFeature, byModel } = summaryOf();
  return { from, to, historyStartsOn, totals, previousTotalTokens, byDay, byFeature, byModel, budget: budgetOf(budget), ...over };
}
const capped = (used: number, state: TokenBudget['state']): Partial<TokenBudget> => ({ used, limit: 2_000_000, remaining: Math.max(0, 2_000_000 - used), source: 'user', state });

const Address = () => <output data-testid="address">{useLocation().search}</output>;

function renderPage(search = '') {
  render(
    <>
      <AiUsageSettingsPage />
      <Address />
    </>,
    { wrapperOptions: { route: `/settings/ai-usage${search}`, user: mockUser } },
  );
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  getMyUsage.mockResolvedValue(mine());
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AiUsageSettingsPage', () => {
  it('without a cap says "No daily limit", with no meter, no alert and no line', async () => {
    getMyUsage.mockResolvedValue(mine({ used: 410_000 }));
    renderPage();
    expect(await screen.findByText('No daily limit')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Today' })).toHaveTextContent('410.0K tokens today');
    expect(screen.queryByRole('progressbar', { name: /daily cap/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/The count starts again/)).not.toBeInTheDocument();
    expect(await screen.findByTestId('bars')).toHaveTextContent('2 days, cap null');
  });

  it('with a cap shows the meter, what is left and when the count starts again', async () => {
    getMyUsage.mockResolvedValue(mine(capped(500_000, 'ok')));
    renderPage();
    expect(await screen.findByRole('progressbar', { name: 'Share of the daily cap used today' })).toHaveAttribute('aria-valuenow', '25');
    const today = screen.getByRole('region', { name: 'Today' });
    expect(today).toHaveTextContent('500.0K of 2.0M tokens today');
    expect(today).toHaveTextContent('1.5M left. The count starts again at 12:00 AM UTC, in 2 h 14 min.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByTestId('bars')).toHaveTextContent('cap 2000000');
  });

  it('warns near the cap', async () => {
    getMyUsage.mockResolvedValue(mine(capped(1_639_000, 'warning')));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent("You used 81% of today's AI budget.");
  });

  it('says that the cap is reached, and when work can go on', async () => {
    getMyUsage.mockResolvedValue(mine(capped(2_004_100, 'reached')));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You reached today's AI budget. You can ask again at 12:00 AM UTC, or when an administrator raises your cap.",
    );
    expect(screen.getByRole('region', { name: 'Today' })).toHaveTextContent('0 left.');
  });

  it('shows the last 30 days by type, by day, by feature and by model', async () => {
    renderPage();
    expect(await screen.findByRole('list', { name: 'Token types' })).toBeInTheDocument();
    expect(getMyUsage).toHaveBeenCalledExactlyOnceWith({ from: '2026-11-26', to: '2026-12-25' });
    expect(screen.getByRole('heading', { name: 'The last 30 days' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Tokens by feature' })).toHaveTextContent('Data Agent');
    expect(screen.getByRole('list', { name: 'Tokens by model' })).toHaveTextContent('claude-sonnet-5-6');
    expect(screen.getByRole('button', { name: 'Tokens per day as a table' })).toBeInTheDocument();
    expect(screen.getByText('Your administrator sets the daily limit. Work in the background counts for the person who started it.')).toBeInTheDocument();
  });

  it('keeps the chosen period in the address', async () => {
    const user = renderPage();
    await screen.findByRole('list', { name: 'Token types' });
    await user.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => expect(getMyUsage).toHaveBeenLastCalledWith({ from: '2026-12-19', to: '2026-12-25' }));
    expect(screen.getByTestId('address')).toHaveTextContent('?days=7');
    await user.click(screen.getByRole('button', { name: '30 days' }));
    expect(screen.getByTestId('address')).toBeEmptyDOMElement();
  });

  it('shows the figures of the chosen period in the panels, and the same today', async () => {
    // Each period has its own figures; the budget is today's whatever is asked.
    const figures: Record<string, [number, string]> = { '2026-11-26': [4_000_000, 'data_agent'], '2026-12-19': [700_000, 'benchmarks'] };
    getMyUsage.mockImplementation(async (period) => {
      const [input, feature] = figures[period!.from!];
      return mine(capped(500_000, 'ok'), {
        totals: totalsOf(input, 0, 0, 0, 0, input / 1000),
        byFeature: [{ feature, calls: 1, totalTokens: input, countsTowardCap: true }],
      });
    });
    const user = renderPage();
    const tiles = await screen.findByRole('list', { name: 'Token types' });
    const todayBefore = screen.getByRole('region', { name: 'Today' }).textContent;
    expect(tiles).toHaveTextContent('Input4.0M');
    expect(screen.getByRole('list', { name: 'Tokens by feature' })).toHaveTextContent('Data Agent4.0M');

    await user.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Token types' })).toHaveTextContent('Input700.0K'));
    expect(screen.getByRole('list', { name: 'Tokens by feature' })).toHaveTextContent('Benchmarks · not counted toward caps700.0K');
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toBe(todayBefore);
    expect(todayBefore).toContain('500.0K of 2.0M tokens today');
  });

  it.each([
    ['?days=90', '2026-09-27', '90 days'],
    ['?days=12', '2026-11-26', '30 days'],
  ])('reads the period of %s', async (search, from, pressed) => {
    renderPage(search);
    await screen.findByRole('list', { name: 'Token types' });
    expect(getMyUsage).toHaveBeenCalledWith({ from, to: '2026-12-25' });
    expect(screen.getByRole('button', { name: pressed })).toHaveAttribute('aria-pressed', 'true');
  });

  it('asks again when a new day starts', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Token types' });
    act(() => {
      vi.advanceTimersByTime(135 * 60_000);
    });
    await waitFor(() => expect(getMyUsage).toHaveBeenLastCalledWith({ from: '2026-11-27', to: '2026-12-26' }));
    expect(getMyUsage).toHaveBeenCalledTimes(2);
  });

  it('says when the period is empty, and keeps today and the period control', async () => {
    getMyUsage.mockResolvedValue(mine({}, { totals: totalsOf(0, 0, 0, 0, 0, 0) }));
    renderPage();
    expect(await screen.findByText('You have not used any AI tokens in this period')).toBeInTheDocument();
    expect(screen.getByText('No daily limit')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Tokens per day' })).not.toBeInTheDocument();
  });

  it('says from which day usage is recorded', async () => {
    getMyUsage.mockResolvedValue(mine({}, { historyStartsOn: '2026-12-01' }));
    renderPage();
    expect(await screen.findByText('Usage is recorded from Dec 1, 2026')).toBeInTheDocument();
  });

  it('shows a skeleton until the figures arrive', () => {
    getMyUsage.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(document.querySelector('.MuiSkeleton-root')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Today' })).not.toBeInTheDocument();
  });

  it('shows a failure and tries again', async () => {
    getMyUsage.mockRejectedValueOnce(new ApiError('Something broke', 500));
    const user = renderPage();
    expect(await screen.findByText('Something broke')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByRole('list', { name: 'Token types' })).toBeInTheDocument();
  });

  it("never asks for anyone else's figures", async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Token types' });
    for (const other of [service.getUsageSummary, service.getUsageUsers, service.downloadUsageExport]) expect(other).not.toHaveBeenCalled();
  });
});

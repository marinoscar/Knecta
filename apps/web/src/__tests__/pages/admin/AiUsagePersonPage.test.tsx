// Administration → AI usage → one person (AIU.9, #996).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { budgetOf, summaryOf, totalsOf } from '../../components/ai-usage/fixtures';
import { ApiError } from '../../../services/http';
import type { TokenBudget, UsageDay } from '../../../types/aiUsage';

vi.mock('../../../services/aiUsage', () => ({ getUsageSummary: vi.fn(), downloadUsageExport: vi.fn() }));
vi.mock('../../../components/ai-usage/TokensPerDayBars', () => ({
  default: ({ days, cap }: { days: UsageDay[]; cap: number | null }) => <div data-testid="bars">{`${days.length} days, cap ${cap}`}</div>,
}));
vi.mock('../../../components/admin/users/DailyTokenCapDialog', () => ({
  DailyTokenCapDialog: ({ open, user, onSaved }: { open: boolean; user: { email: string; dailyTokenCap: number | null }; onSaved: (cap: number) => void }) =>
    open ? (
      <div role="dialog">
        {`${user.email} ${user.dailyTokenCap}`}
        <button onClick={() => onSaved(3_000_000)}>Save cap</button>
      </div>
    ) : null,
}));

import AiUsagePersonPage from '../../../pages/admin/AiUsagePersonPage';
import { getUsageSummary } from '../../../services/aiUsage';

const reader: MockUser = { ...mockAdminUser, permissions: ['ai_usage:read'] };
const writer: MockUser = { ...mockAdminUser, permissions: ['ai_usage:read', 'users:write'] };

const paola = (budget: Partial<TokenBudget>, daysAtCap = 4) =>
  summaryOf({ person: { userId: 'u-6', email: 'paola.vargas@example.com', displayName: 'Paola Vargas', daysAtCap, budget: budgetOf(budget) } });
const REACHED: Partial<TokenBudget> = { used: 2_000_000, limit: 2_000_000, remaining: 0, source: 'user', state: 'reached' };

function renderPage(user: MockUser = writer, search = '?from=2026-12-24&to=2026-12-25&feature=benchmarks') {
  render(
    <Routes>
      <Route path="/admin/settings/ai-usage/users/:userId" element={<AiUsagePersonPage />} />
    </Routes>,
    { wrapperOptions: { route: `/admin/settings/ai-usage/users/u-6${search}`, user } }
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUsageSummary).mockResolvedValue(paola(REACHED));
});

describe('AiUsagePersonPage', () => {
  it('shows today against the cap, the days at the cap and the panels', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Paola Vargas' })).toBeInTheDocument();
    expect(getUsageSummary).toHaveBeenCalledWith({ from: '2026-12-24', to: '2026-12-25', userId: 'u-6' });
    expect(screen.getByText('paola.vargas@example.com · Dec 24, 2026 to Dec 25, 2026 (UTC)')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Share of the daily cap used today' })).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText('Cap reached')).toBeInTheDocument();
    expect(screen.getByText(/New AI requests are refused until 12:00 AM UTC/)).toBeInTheDocument();
    expect(screen.getByText('Days at the cap').parentElement).toHaveTextContent('Days at the cap4');
    expect(await screen.findByTestId('bars')).toHaveTextContent('2 days, cap 2000000');
    for (const name of ['By feature', 'By model']) expect(screen.getByRole('heading', { name })).toBeInTheDocument();
  });

  it('shows a skeleton until the figures arrive', () => {
    vi.mocked(getUsageSummary).mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(document.querySelector('.MuiSkeleton-root')).toBeInTheDocument();
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set daily cap' })).toBeDisabled();
  });

  it('says from when usage is recorded', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue({ ...paola(REACHED), historyStartsOn: '2026-12-20' });
    renderPage();
    expect(await screen.findByText('Usage is recorded from Dec 20, 2026')).toBeInTheDocument();
  });

  it('goes back to AI usage with the same period', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Paola Vargas' });
    expect(screen.getByRole('link', { name: /AI usage/ })).toHaveAttribute('href', '/admin/settings/ai-usage?from=2026-12-24&to=2026-12-25');
  });

  it('says there is no daily limit, and draws no line', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(paola({ used: 410_000 }, 0));
    renderPage();
    expect(await screen.findByText('No daily limit')).toBeInTheDocument();
    expect(await screen.findByTestId('bars')).toHaveTextContent('cap null');
    expect(screen.queryByText(/refused/)).not.toBeInTheDocument();
  });

  it('sets the daily cap and reads the budget again', async () => {
    const user = renderPage();
    await screen.findByRole('heading', { name: 'Paola Vargas' });
    await user.click(screen.getByRole('button', { name: 'Set daily cap' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('paola.vargas@example.com 2000000');
    vi.mocked(getUsageSummary).mockResolvedValue(paola({ used: 2_000_000, limit: 3_000_000, source: 'user', state: 'ok' }, 0));
    await user.click(screen.getByRole('button', { name: 'Save cap' }));
    await waitFor(() => expect(screen.queryByText('Cap reached')).not.toBeInTheDocument());
    const meter = screen.getByRole('progressbar', { name: 'Share of the daily cap used today' });
    expect(meter).toHaveAttribute('aria-valuetext', '2,000,000 of 3,000,000 tokens');
    expect(meter).toHaveAttribute('aria-valuenow', '67');
    expect(await screen.findByTestId('bars')).toHaveTextContent('cap 3000000');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getUsageSummary).toHaveBeenCalledTimes(2);
  });

  it('gives the dialog no cap of their own when the default applies', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(paola({ ...REACHED, source: 'default' }));
    const user = renderPage();
    await screen.findByRole('heading', { name: 'Paola Vargas' });
    await user.click(screen.getByRole('button', { name: 'Set daily cap' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('paola.vargas@example.com null');
  });

  it('hides "Set daily cap" without users:write', async () => {
    renderPage(reader);
    await screen.findByRole('heading', { name: 'Paola Vargas' });
    expect(screen.queryByRole('button', { name: 'Set daily cap' })).not.toBeInTheDocument();
  });

  it('keeps today and the cap when the period has no usage', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue({ ...paola(REACHED), totals: totalsOf(0, 0, 0, 0, 0, 0) });
    renderPage();
    expect(await screen.findByText('No AI usage in this period')).toBeInTheDocument();
    expect(screen.getByText('Days at the cap')).toBeInTheDocument();
  });

  it.each([
    ['the API answers 404', () => vi.mocked(getUsageSummary).mockRejectedValue(new ApiError('User not found', 404))],
    ['the summary names nobody', () => vi.mocked(getUsageSummary).mockResolvedValue(summaryOf())],
  ])('says the person was not found when %s', async (_, arrange) => {
    arrange();
    renderPage();
    expect(await screen.findByText('Person not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set daily cap' })).not.toBeInTheDocument();
  });

  it('shows another failure with a way to try again', async () => {
    vi.mocked(getUsageSummary).mockRejectedValue(new ApiError('Something broke', 500));
    renderPage();
    expect(await screen.findByText('Something broke')).toBeInTheDocument();
  });
});

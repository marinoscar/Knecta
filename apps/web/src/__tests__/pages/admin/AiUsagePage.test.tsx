// Administration → AI usage (AIU.9, #996).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { render, mockAdminUser, type MockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { budgetOf, summaryOf, totalsOf } from '../../components/ai-usage/fixtures';
import type { UsageExportFile, UsageUserRow, UsageUsersPage } from '../../../types/aiUsage';

vi.mock('../../../services/aiUsage', () => ({
  getUsageSummary: vi.fn(),
  getUsageUsers: vi.fn(),
  getMyBudget: vi.fn(),
  downloadUsageExport: vi.fn(),
}));
vi.mock('../../../services/api', () => ({ getUsers: vi.fn() }));
vi.mock('../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('../../../components/ai-usage/TokensPerDayBars', () => ({ default: () => <div data-testid="bars" /> }));

import AiUsagePage from '../../../pages/admin/AiUsagePage';
import { downloadUsageExport, getMyBudget, getUsageSummary, getUsageUsers } from '../../../services/aiUsage';
import { getUsers } from '../../../services/api';
import { saveBlob } from '../../../utils/saveBlob';

const viewer: MockUser = { ...mockAdminUser, permissions: ['ai_usage:read'] };
const withUsers: MockUser = { ...mockAdminUser, permissions: ['ai_usage:read', 'users:read'] };

const person = (over: Partial<UsageUserRow>): UsageUserRow => ({
  ...totalsOf(1_000_000, 500_000, 300_000, 100_000, 50_000, 760),
  userId: 'u-1',
  email: 'ana.jimenez@example.com',
  displayName: 'Ana Jiménez',
  today: { used: 1_620_000, limit: 2_000_000, state: 'warning' },
  ...over,
});
const rows = [
  person({}),
  person({ userId: 'u-2', email: 'paola.vargas@example.com', displayName: 'Paola Vargas', today: { used: 2_000_000, limit: 2_000_000, state: 'reached' } }),
  person({ userId: 'u-3', email: 'tomas.guerrero@example.com', displayName: null, today: { used: 410_000, limit: null, state: 'none' } }),
  person({ userId: null, email: null, displayName: null, today: { used: 0, limit: null, state: 'none' } }),
];
const pageOf = (items: UsageUserRow[] = rows, total = items.length): UsageUsersPage => ({ items, total, page: 1, pageSize: 25, totalPages: Math.ceil(total / 25) });
const file = (over: Partial<UsageExportFile> = {}): UsageExportFile => ({ blob: new Blob(['x']), filename: 'usage.csv', truncated: false, count: 4, total: 4, ...over });

let location = '';
function Where() {
  const { pathname, search } = useLocation();
  location = pathname + search;
  return null;
}

let restore: (() => void) | null = null;
const PERIOD = '?from=2026-12-24&to=2026-12-25';

function renderPage(search = PERIOD, user: MockUser = viewer, width = 1600) {
  restore = mockViewportWidth(width);
  render(
    <>
      <AiUsagePage />
      <Where />
    </>,
    { wrapperOptions: { route: `/admin/settings/ai-usage${search}`, user } }
  );
  return userEvent.setup();
}

const pick = async (user: ReturnType<typeof userEvent.setup>, field: string, option: string) => {
  await user.click(screen.getByRole('combobox', { name: field }));
  await user.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUsageSummary).mockResolvedValue(summaryOf());
  vi.mocked(getUsageUsers).mockResolvedValue(pageOf());
  vi.mocked(getMyBudget).mockResolvedValue(budgetOf());
  vi.mocked(getUsers).mockResolvedValue({
    items: [
      { id: 'u-1', email: 'ana.jimenez@example.com', displayName: 'Ana Jiménez' },
      { id: 'invite:a-1', email: 'lucas.herrera@example.com', displayName: null },
    ],
  } as never);
  vi.mocked(downloadUsageExport).mockResolvedValue(file());
});
afterEach(() => {
  restore?.();
  restore = null;
});

describe('AiUsagePage', () => {
  it('shows the totals, the token types, the days and the breakdowns', async () => {
    renderPage();
    expect(await screen.findByText('25% more than the 2 days before')).toBeInTheDocument();
    expect(screen.getByText('5,000 tokens per call')).toBeInTheDocument();
    expect(screen.getByText('of 5 with an account')).toBeInTheDocument();
    expect(await screen.findByText('3 more above 80%')).toBeInTheDocument();
    expect(screen.getByText('40.0% of all tokens')).toBeInTheDocument();
    for (const name of ['Tokens per day', 'By feature', 'By model', 'By person']) expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    expect(screen.getByText('Token counts are the ones each provider reports.')).toBeInTheDocument();
    expect(await screen.findByTestId('bars')).toBeInTheDocument();
  });

  it('asks for the last 30 UTC days without an address', async () => {
    renderPage('');
    await screen.findByText('Total tokens');
    const { from, to } = vi.mocked(getUsageSummary).mock.calls[0][0]!;
    expect(to).toBe(new Date().toISOString().slice(0, 10));
    expect((Date.parse(to!) - Date.parse(from!)) / 86_400_000).toBe(29);
  });

  it('lists people with their cap today, the calls of nobody, and everyone', async () => {
    renderPage();
    const table = await screen.findByRole('table', { name: 'Usage by person' });
    expect(within(table).getByRole('link', { name: 'Ana Jiménez' })).toHaveAttribute('href', `/admin/settings/ai-usage/users/u-1${PERIOD}`);
    const [, ana, paola, tomas, nobody, everyone] = within(table).getAllByRole('row');
    expect(ana).toHaveTextContent('1.6M of 2.0M');
    expect(within(ana).getByText('Near cap')).toBeInTheDocument();
    expect(within(paola).getByText('Cap reached')).toBeInTheDocument();
    expect(within(tomas).getByRole('link', { name: 'tomas.guerrero@example.com' })).toBeInTheDocument();
    expect(tomas).toHaveTextContent('410.0KNo limit');
    expect(nobody).toHaveTextContent('No person');
    expect(nobody).not.toHaveTextContent('No limit');
    expect(within(nobody).queryByRole('link')).not.toBeInTheDocument();
    expect(everyone).toHaveTextContent(/^All 2 people2,0004\.0M3\.0M2\.0M500\.0K500\.0K10\.0M$/);
  });

  it('shows cards on a phone', async () => {
    renderPage(PERIOD, viewer, 390);
    expect(await screen.findByRole('link', { name: 'Ana Jiménez' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Usage by person' })).not.toBeInTheDocument();
    expect(screen.getByText('All 2 people')).toBeInTheDocument();
  });

  it('keeps the filters in the address and sends them to every panel and the export', async () => {
    const user = renderPage(`${PERIOD}&page=2`, withUsers);
    await screen.findByText('Total tokens');
    await pick(user, 'Feature', 'Benchmarks');
    await pick(user, 'Model', 'claude-sonnet-5-6');
    const filters = { from: '2026-12-24', to: '2026-12-25', feature: 'benchmarks', model: 'claude-sonnet-5-6' };
    expect(location).toBe(`/admin/settings/ai-usage${PERIOD}&feature=benchmarks&model=claude-sonnet-5-6`);
    await waitFor(() => expect(getUsageSummary).toHaveBeenLastCalledWith({ ...filters, userId: undefined }));
    expect(getUsageUsers).toHaveBeenLastCalledWith({ ...filters, page: 1, pageSize: 25 });

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^Every model call/ }));
    await user.click(screen.getByRole('menuitem', { name: 'JSON' }));
    await waitFor(() => expect(downloadUsageExport).toHaveBeenCalledWith({ ...filters, userId: undefined }, 'calls', 'json'));
  });

  it('sends From, To and Person as changed on the page to the address, the panels and the export', async () => {
    const user = renderPage(PERIOD, withUsers);
    await screen.findByText('Total tokens');
    vi.mocked(getUsageSummary).mockResolvedValue(
      summaryOf({ person: { userId: 'u-1', email: 'ana.jimenez@example.com', displayName: 'Ana Jiménez', daysAtCap: 0, budget: budgetOf() } })
    );
    // A date field takes its value whole.
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-20' } });
    await waitFor(() => expect(getUsageUsers).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-12-10', to: '2026-12-20' })));
    await pick(user, 'Person', 'Ana Jiménez');

    const filters = { from: '2026-12-10', to: '2026-12-20', userId: 'u-1', feature: undefined, model: undefined };
    expect(location).toBe('/admin/settings/ai-usage?from=2026-12-10&to=2026-12-20&userId=u-1');
    await waitFor(() => expect(getUsageSummary).toHaveBeenLastCalledWith(filters));
    const table = await screen.findByRole('table', { name: 'Usage by person' });
    await waitFor(() => expect(within(table).getByRole('link', { name: 'Ana Jiménez' })).toHaveAttribute('href', '/admin/settings/ai-usage/users/u-1?from=2026-12-10&to=2026-12-20'));

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(downloadUsageExport).toHaveBeenCalledWith(filters, 'daily', 'csv'));
  });

  it('restores the filters of the address after a reload', async () => {
    renderPage(`${PERIOD}&feature=data_agent&model=gpt-5.1&pageSize=50&page=2`);
    vi.mocked(getUsageUsers).mockResolvedValue(pageOf(rows, 60));
    await screen.findByText('Total tokens');
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-24');
    expect(screen.getByRole('combobox', { name: 'Feature' })).toHaveTextContent('Data Agent');
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('gpt-5.1');
    expect(getUsageUsers).toHaveBeenLastCalledWith({ from: '2026-12-24', to: '2026-12-25', feature: 'data_agent', model: 'gpt-5.1', page: 2, pageSize: 50 });
  });

  it('offers people only with users:read, without invitations', async () => {
    const user = renderPage(PERIOD, withUsers);
    await screen.findByText('Total tokens');
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Everyone', 'Ana Jiménez']);
  });

  it('hides the Person filter and reads no users without users:read', async () => {
    renderPage();
    await screen.findByText('Total tokens');
    expect(screen.queryByRole('combobox', { name: 'Person' })).not.toBeInTheDocument();
    expect(getUsers).not.toHaveBeenCalled();
  });

  it('shows the one row of a chosen person', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(
      summaryOf({
        person: { userId: 'u-9', email: 'daniel.rojas@example.com', displayName: 'Daniel Rojas', daysAtCap: 0, budget: budgetOf({ used: 5, limit: 100, source: 'user', state: 'ok' }) },
      })
    );
    renderPage(`${PERIOD}&userId=u-9`);
    const table = await screen.findByRole('table', { name: 'Usage by person' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByRole('link', { name: 'Daniel Rojas' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('Daniel Rojas');
    expect(getUsageUsers).not.toHaveBeenCalled();
  });

  it('pages the people without reading the summary again', async () => {
    vi.mocked(getUsageUsers).mockResolvedValue(pageOf(rows, 60));
    const user = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(getUsageUsers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    expect(location).toContain('page=2');
    expect(getUsageSummary).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when the last day is before the first', async () => {
    renderPage('?from=2026-12-25&to=2026-12-01');
    expect(await screen.findByText('On or after the first day')).toBeInTheDocument();
    expect(getUsageSummary).not.toHaveBeenCalled();
    expect(getUsageUsers).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  });

  it('shows a skeleton until the figures arrive', () => {
    vi.mocked(getUsageSummary).mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(document.querySelector('.MuiSkeleton-root')).toBeInTheDocument();
    expect(screen.queryByText('Total tokens')).not.toBeInTheDocument();
  });

  it('says when nothing was used', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(summaryOf({ totals: totalsOf(0, 0, 0, 0, 0, 0) }));
    renderPage();
    expect(await screen.findByText('No AI usage in this period')).toBeInTheDocument();
    expect(screen.queryByText('By person')).not.toBeInTheDocument();
  });

  it('says from when usage is recorded', async () => {
    vi.mocked(getUsageSummary).mockResolvedValue(summaryOf({ historyStartsOn: '2026-12-20' }));
    renderPage();
    expect(await screen.findByText('Usage is recorded from Dec 20, 2026')).toBeInTheDocument();
  });

  it('shows a failure and tries again', async () => {
    vi.mocked(getUsageSummary).mockRejectedValueOnce(new Error('The usage could not be read.'));
    const user = renderPage();
    expect(await screen.findByText('The usage could not be read.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByText('Total tokens')).toBeInTheDocument();
  });

  describe('Export', () => {
    const open = async (user: ReturnType<typeof userEvent.setup>) => {
      await screen.findByText('Total tokens');
      await user.click(screen.getByRole('button', { name: 'Export' }));
      await screen.findByRole('menu');
    };

    it('starts at the daily totals and saves the file', async () => {
      const user = renderPage();
      await open(user);
      expect(screen.getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual([
        'Daily totals per personOne row per person and day',
        'Daily totals with feature and modelAdds the feature, the provider and the model',
        'Every model callOne row per call, with its time',
      ]);
      expect(screen.getByRole('menuitemradio', { name: /^Daily totals per person/ })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByText('Token counts only. No prompts or answers.')).toBeInTheDocument();
      await user.click(screen.getByRole('menuitem', { name: 'CSV' }));
      expect(await screen.findByText('Usage exported')).toBeInTheDocument();
      expect(downloadUsageExport).toHaveBeenCalledWith(expect.anything(), 'daily', 'csv');
      expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'usage.csv');
    });

    it.each([
      [/^Daily totals per person/, 'daily', 'JSON', 'json'],
      [/^Daily totals with feature and model/, 'daily_feature_model', 'CSV', 'csv'],
      [/^Daily totals with feature and model/, 'daily_feature_model', 'JSON', 'json'],
      [/^Every model call/, 'calls', 'CSV', 'csv'],
      [/^Every model call/, 'calls', 'JSON', 'json'],
    ])('downloads %s as %s %s, under the name the API gives', async (contents, detail, label, format) => {
      vi.mocked(downloadUsageExport).mockResolvedValue(file({ filename: `usage-${detail}.${format}` }));
      const user = renderPage();
      await open(user);
      await user.click(screen.getByRole('menuitemradio', { name: contents }));
      await user.click(screen.getByRole('menuitem', { name: label }));
      await waitFor(() => expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), `usage-${detail}.${format}`));
      expect(downloadUsageExport).toHaveBeenCalledWith(expect.anything(), detail, format);
    });

    it('says when the file was cut', async () => {
      vi.mocked(downloadUsageExport).mockResolvedValue(file({ truncated: true, count: 100_000, total: 240_113 }));
      const user = renderPage();
      await open(user);
      await user.click(screen.getByRole('menuitem', { name: 'CSV' }));
      expect(await screen.findByText('The file holds the newest 100,000 calls of 240,113.')).toBeInTheDocument();
    });

    it('shows the sentence of the API when it refuses', async () => {
      vi.mocked(downloadUsageExport).mockRejectedValue(new Error('Too many exports. Try again in a minute.'));
      const user = renderPage();
      await open(user);
      await user.click(screen.getByRole('menuitem', { name: 'CSV' }));
      expect(await screen.findByText('Too many exports. Try again in a minute.')).toBeInTheDocument();
      expect(saveBlob).not.toHaveBeenCalled();
    });
  });
});

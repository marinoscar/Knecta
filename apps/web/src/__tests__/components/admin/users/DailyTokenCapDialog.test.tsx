// The daily token cap of one person (#995), opened from Administration > Users.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { DailyTokenCapDialog } from '../../../../components/admin/users/DailyTokenCapDialog';
import { ApiError, api, updateUser } from '../../../../services/api';
import { getUserBudget } from '../../../../services/aiUsage';
import type { UserListItem } from '../../../../types';
import type { TokenBudget } from '../../../../types/aiUsage';
import { mockAdminUser, render } from '../../../utils/test-utils';

vi.mock('../../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/api')>()),
  updateUser: vi.fn(),
}));
vi.mock('../../../../services/aiUsage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../services/aiUsage')>()),
  getUserBudget: vi.fn(),
}));

const PAOLA = { id: 'u-6', email: 'paola.vargas@example.com', displayName: 'Paola Vargas', dailyTokenCap: 2_000_000 };
const budget = (over: Partial<TokenBudget> = {}): TokenBudget => ({
  limit: 2_000_000,
  source: 'user',
  used: 1_640_000,
  remaining: 360_000,
  resetsAt: '2026-12-26T00:00:00.000Z',
  warnAtPercent: 80,
  state: 'warning',
  ...over,
});
const USED = 'Used today: 1,640,000 tokens. The count starts again at 12:00 AM UTC.';
const FALLBACK = 'Without a cap of their own, the default cap of 500,000 tokens applies.';

const field = () => screen.getByRole('textbox', { name: 'Tokens per day' });
const save = () => screen.getByRole('button', { name: 'Save' });

function open(user: typeof PAOLA | (Omit<typeof PAOLA, 'dailyTokenCap' | 'displayName'> & { dailyTokenCap: null; displayName: string | null }), permissions = ['users:write', 'ai_usage:read', 'system_settings:read']) {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  render(<DailyTokenCapDialog open user={user} onClose={onClose} onSaved={onSaved} />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });
  return { user: userEvent.setup(), onSaved, onClose };
}

describe('DailyTokenCapDialog', () => {
  const get = vi.spyOn(api, 'get');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateUser).mockResolvedValue({} as UserListItem);
    vi.mocked(getUserBudget).mockResolvedValue(budget());
    get.mockResolvedValue({ aiUsage: { defaultDailyTokenCap: null } });
  });

  it('shows the cap with separators and what was used today', async () => {
    open(PAOLA);
    expect(screen.getByRole('dialog', { name: 'Daily token cap for Paola Vargas' })).toBeInTheDocument();
    expect(field()).toHaveValue('2,000,000');
    expect(field()).toHaveAccessibleDescription('Leave empty for no limit. Every token type counts. A change takes effect at once.');
    expect(await screen.findByText(USED)).toBeInTheDocument();
    expect(getUserBudget).toHaveBeenCalledWith('u-6');
  });

  it('saves a cap', async () => {
    const { user, onSaved } = open(PAOLA);
    await user.clear(field());
    await user.type(field(), '3500000');
    await user.click(save());
    expect(updateUser).toHaveBeenCalledExactlyOnceWith('u-6', { dailyTokenCap: 3_500_000 });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(3_500_000);
  });

  it('selects the number when the keyboard reaches the field, so that typing replaces it', async () => {
    const { user } = open(PAOLA);
    act(() => field().focus());
    expect(field()).toHaveValue('2000000');
    await user.keyboard('3500000');
    expect(field()).toHaveValue('3500000');
  });

  it('clears the cap with an empty field', async () => {
    const { user, onSaved } = open(PAOLA);
    await user.clear(field());
    await user.click(save());
    expect(updateUser).toHaveBeenCalledExactlyOnceWith('u-6', { dailyTokenCap: null });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(null);
  });

  it.each(['999', '2000000001', '1.5', 'many'])('refuses "%s"', async (value) => {
    const { user } = open(PAOLA);
    await user.clear(field());
    await user.type(field(), value);
    expect(field()).toHaveAccessibleDescription('Empty for no limit, or a whole number from 1,000 to 2,000,000,000');
    expect(save()).toBeDisabled();
    await user.type(field(), '{Enter}');
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('says which default cap applies while the field is empty', async () => {
    vi.mocked(getUserBudget).mockResolvedValue(budget({ source: 'default', limit: 500_000 }));
    const { user } = open({ ...PAOLA, displayName: null, dailyTokenCap: null });
    expect(screen.getByRole('dialog', { name: 'Daily token cap for paola.vargas@example.com' })).toBeInTheDocument();
    expect(await screen.findByText(FALLBACK)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    await user.type(field(), '5');
    expect(screen.queryByText(FALLBACK)).not.toBeInTheDocument();
  });

  it('says so too once the own cap is cleared, from the system settings', async () => {
    get.mockResolvedValue({ aiUsage: { defaultDailyTokenCap: 500_000 } });
    const { user } = open(PAOLA);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/system-settings'));
    expect(screen.queryByText(FALLBACK)).not.toBeInTheDocument();
    await user.clear(field());
    expect(await screen.findByText(FALLBACK)).toBeInTheDocument();
  });

  it('says nothing about a default cap when there is none', async () => {
    vi.mocked(getUserBudget).mockResolvedValue(budget({ source: 'none', limit: null, remaining: null, state: 'none' }));
    open({ ...PAOLA, dailyTokenCap: null });
    expect(await screen.findByText(USED)).toBeInTheDocument();
    expect(screen.queryByText(/default cap/)).not.toBeInTheDocument();
  });

  it('leaves out the use of today without ai_usage:read', async () => {
    const { user } = open(PAOLA, ['users:write']);
    await user.clear(field());
    expect(getUserBudget).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Used today/)).not.toBeInTheDocument();
    expect(save()).toBeEnabled();
  });

  it('leaves it out, and still saves, when the budget cannot be read', async () => {
    vi.mocked(getUserBudget).mockRejectedValue(new ApiError('Knecta could not complete the request.', 500));
    const { user, onSaved } = open(PAOLA);
    await waitFor(() => expect(getUserBudget).toHaveBeenCalled());
    expect(screen.queryByText(/^Used today/)).not.toBeInTheDocument();
    await user.click(save());
    expect(onSaved).toHaveBeenCalledWith(2_000_000);
  });

  it("shows the API's sentence of a 400 under the field until it changes", async () => {
    vi.mocked(updateUser).mockRejectedValue(new ApiError('dailyTokenCap: Number must be at least 1000', 400));
    const { user, onSaved } = open(PAOLA);
    await user.click(save());
    await waitFor(() => expect(field()).toHaveAccessibleDescription('dailyTokenCap: Number must be at least 1000'));
    expect(onSaved).not.toHaveBeenCalled();
    await user.type(field(), '0');
    expect(field()).toHaveAccessibleDescription(/^Leave empty for no limit/);
  });

  it('shows any other failure as an alert and keeps the dialog', async () => {
    vi.mocked(updateUser).mockRejectedValue(new ApiError('User not found', 404));
    const { user, onSaved, onClose } = open(PAOLA);
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('User not found');
    expect(onSaved).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

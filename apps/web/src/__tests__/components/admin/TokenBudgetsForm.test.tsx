// Administration > Token budgets (#995): the `aiUsage` group of the system settings.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TokenBudgetsForm } from '../../../components/admin/TokenBudgetsForm';
import { dailyTokenCapError, parseWholeNumber, usageRetentionError, warnAtPercentError } from '../../../config/aiUsageLimits';
import TokenBudgetsPage from '../../../pages/admin/TokenBudgetsPage';
import type { AiUsageSystemSettings, SystemSettings } from '../../../types';
import { mockAdminUser, render } from '../../utils/test-utils';

vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));

import { useSystemSettings } from '../../../hooks/useSystemSettings';

const CAP_ERROR = 'Empty for no limit, or a whole number from 1,000 to 2,000,000,000';
const cap = () => screen.getByRole('textbox', { name: 'Default daily cap (tokens)' });
const warnAt = () => screen.getByRole('textbox', { name: 'Warn people at (% of the cap)' });
const days = () => screen.getByRole('textbox', { name: 'Keep usage for (days)' });
const save = () => screen.getByRole('button', { name: 'Save Changes' });

function setup(settings?: Partial<AiUsageSystemSettings>, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<TokenBudgetsForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

async function retype(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, value: string) {
  await user.clear(field);
  if (value) await user.type(field, value);
}

describe('the limits', () => {
  it('reads a whole number typed plain or with separators, and nothing else', () => {
    expect(parseWholeNumber(' 2000000 ')).toBe(2_000_000);
    expect(parseWholeNumber('2,000,000')).toBe(2_000_000);
    for (const text of ['', '1.5', '-5', '1e6', '1,5', '20,00', 'ten']) expect(parseWholeNumber(text)).toBeNull();
  });

  it('accepts the ends of each range', () => {
    for (const text of ['', '1000', '2000000000']) expect(dailyTokenCapError(text)).toBeNull();
    for (const text of ['0', '999', '2000000001', '1500.5']) expect(dailyTokenCapError(text)).toBe(CAP_ERROR);
    for (const text of ['50', '95']) expect(warnAtPercentError(text)).toBeNull();
    for (const text of ['', '49', '96']) expect(warnAtPercentError(text)).toBe('A whole number from 50 to 95');
    for (const text of ['0', '7', '3650']) expect(usageRetentionError(text)).toBeNull();
    for (const text of ['', '6', '3651']) expect(usageRetentionError(text)).toBe('0 to keep everything, or a whole number from 7 to 3650');
  });
});

describe('TokenBudgetsForm', () => {
  it('starts with no limit, 80 percent and 365 days, and nothing to save', () => {
    setup();
    expect(cap()).toHaveValue('');
    expect(cap()).toHaveAttribute('placeholder', 'No limit');
    expect(cap()).toHaveAccessibleDescription('For everyone without a cap of their own. Empty means no limit (1,000 or more)');
    expect(warnAt()).toHaveValue('80');
    expect(warnAt()).toHaveAccessibleDescription('They see a notice once a day when they pass it (50 to 95)');
    expect(days()).toHaveValue('365');
    expect(days()).toHaveAccessibleDescription('0 keeps everything (0, or 7 to 3650)');
    expect(save()).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute('href', '/admin/settings/users');
    expect(screen.getByRole('link', { name: 'AI usage' })).toHaveAttribute('href', '/admin/settings/ai-usage');
  });

  it('shows separators while the field is not focused', async () => {
    const { user } = setup({ defaultDailyTokenCap: 2_000_000 });
    expect(cap()).toHaveValue('2,000,000');
    await user.click(cap());
    expect(cap()).toHaveValue('2000000');
    await user.tab();
    expect(cap()).toHaveValue('2,000,000');
  });

  it('saves the three settings together', async () => {
    const { user, onSave } = setup();
    await retype(user, cap(), '1500000');
    await retype(user, warnAt(), '90');
    await retype(user, days(), '0');
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ defaultDailyTokenCap: 1_500_000, warnAtPercent: 90, retentionDays: 0 });
  });

  it('saves an empty cap as null', async () => {
    const { user, onSave } = setup({ defaultDailyTokenCap: 2_000_000 });
    await retype(user, cap(), '');
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 });
  });

  it('shows "No limit" when drawn again from the value an empty cap saved', async () => {
    let saved: AiUsageSystemSettings = { defaultDailyTokenCap: 2_000_000, warnAtPercent: 80, retentionDays: 365 };
    const onSave = vi.fn(async (value: AiUsageSystemSettings) => {
      saved = value;
    });
    const first = render(<TokenBudgetsForm settings={saved} onSave={onSave} />);
    const user = userEvent.setup();
    await retype(user, cap(), '');
    await user.click(save());
    first.unmount();

    render(<TokenBudgetsForm settings={saved} onSave={onSave} />);
    expect(cap()).toHaveValue('');
    expect(cap()).toHaveAttribute('placeholder', 'No limit');
    expect(save()).toBeDisabled();
  });

  it.each([
    ['the cap', '999', cap, CAP_ERROR],
    ['the cap', '2000000001', cap, CAP_ERROR],
    ['the cap', 'lots', cap, CAP_ERROR],
    ['the warning', '96', warnAt, 'A whole number from 50 to 95'],
    ['the warning', '', warnAt, 'A whole number from 50 to 95'],
    ['the retention', '6', days, '0 to keep everything, or a whole number from 7 to 3650'],
  ])('refuses %s: "%s"', async (_name, value, field, message) => {
    const { user } = setup();
    await retype(user, field(), value);
    // Another field changed well does not make up for a wrong one.
    if (field !== days) await retype(user, days(), '30');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveAccessibleDescription(message);
    expect(save()).toBeDisabled();
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    for (const field of [cap(), warnAt(), days(), save()]) expect(field).toBeDisabled();
  });
});

describe('the Token budgets page', () => {
  const updateSettings = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    updateSettings.mockClear();
    vi.mocked(useSystemSettings).mockReturnValue({
      settings: { ui: {}, features: {}, aiUsage: { defaultDailyTokenCap: null, warnAtPercent: 80, retentionDays: 365 }, updatedAt: '2026-12-24T10:30:00Z', updatedBy: null, version: 1 } as unknown as SystemSettings,
      isLoading: false,
      error: null,
      isSaving: false,
      updateSettings,
      replaceSettings: vi.fn(),
      refresh: vi.fn(),
    });
  });

  it('saves only the aiUsage group', async () => {
    const user = userEvent.setup();
    render(<TokenBudgetsPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ['system_settings:read', 'system_settings:write'] } } });
    expect(screen.getByRole('heading', { level: 1, name: 'Token budgets' })).toBeInTheDocument();
    await retype(user, cap(), '5000');
    await user.click(save());
    await waitFor(() => expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ aiUsage: { defaultDailyTokenCap: 5000, warnAtPercent: 80, retentionDays: 365 } }));
  });

  it('is read-only without system_settings:write', () => {
    render(<TokenBudgetsPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions: ['system_settings:read'] } } });
    expect(screen.getByText(/^Read-only/)).toBeInTheDocument();
    for (const field of [cap(), warnAt(), days(), save()]) expect(field).toBeDisabled();
  });
});

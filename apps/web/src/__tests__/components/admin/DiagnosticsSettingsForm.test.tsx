// `dataAgent.diagnostics` on Administration → Agent configuration (DIAG.5/DIAG.6, #520).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import {
  DiagnosticsSettingsForm,
  RETENTION_HELP,
  retentionDaysError,
} from '../../../components/admin/DiagnosticsSettingsForm';
import AgentConfigPage from '../../../pages/admin/AgentConfigPage';
import type { DiagnosticsSettings, SystemSettings } from '../../../types';

vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));
vi.mock('../../../components/admin/AgentConfigSettings', () => ({ AgentConfigSettings: () => null }));
vi.mock('../../../components/admin/LiveActivitySettingsForm', () => ({ LiveActivitySettingsForm: () => null }));

import { useSystemSettings } from '../../../hooks/useSystemSettings';

const days = () => screen.getByRole('spinbutton', { name: 'Keep model traces for (days)' });
const toggle = () => screen.getByRole('checkbox', { name: 'Diagnostics downloads' });
const save = () => screen.getByRole('button', { name: 'Save Changes' });

function setup(settings?: Partial<DiagnosticsSettings>, disabled?: boolean) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<DiagnosticsSettingsForm settings={settings} onSave={onSave} disabled={disabled} />);
  return { user: userEvent.setup(), onSave };
}

async function typeDays(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.clear(days());
  if (value) await user.type(days(), value);
}

describe('retentionDaysError', () => {
  it.each(['0', '7', '90', '3650'])('accepts %s', (value) => {
    expect(retentionDaysError(value)).toBeNull();
  });

  it.each(['1', '6', '3651', '-7', '7.5', '', '   ', 'ten'])('rejects "%s"', (value) => {
    expect(retentionDaysError(value)).toBe('0 to keep everything, or a whole number from 7 to 3650');
  });
});

describe('DiagnosticsSettingsForm', () => {
  it('loads the stored values, with nothing to save', () => {
    setup({ enabled: false, retentionDays: 30 });
    expect(toggle()).not.toBeChecked();
    expect(days()).toHaveValue(30);
    expect(screen.getByText(RETENTION_HELP)).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('falls back to on and 90 days', () => {
    setup(undefined);
    expect(toggle()).toBeChecked();
    expect(days()).toHaveValue(90);
  });

  it.each(['1', '6', '3651', '7.5', ''])('shows the error for "%s" and will not save it', async (value) => {
    const { user } = setup();
    await typeDays(user, value);
    expect(days()).toHaveAttribute('aria-invalid', 'true');
    expect(days()).toHaveAccessibleDescription('0 to keep everything, or a whole number from 7 to 3650');
    expect(save()).toBeDisabled();
  });

  it.each([
    ['0', 0],
    ['7', 7],
    ['3650', 3650],
  ])('saves %s days with the switch', async (text, value) => {
    const { user, onSave } = setup();
    await typeDays(user, text);
    await user.click(save());
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ enabled: true, retentionDays: value });
  });

  it('saves the switch', async () => {
    const { user, onSave } = setup({ enabled: true, retentionDays: 30 });
    await user.click(toggle());
    await user.click(save());
    expect(onSave).toHaveBeenCalledWith({ enabled: false, retentionDays: 30 });
  });

  it('cannot be changed when disabled', () => {
    setup(undefined, true);
    expect(toggle()).toBeDisabled();
    expect(days()).toBeDisabled();
    expect(save()).toBeDisabled();
  });
});

describe('on the Agent configuration page', () => {
  const updateSettings = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    updateSettings.mockClear();
    vi.mocked(useSystemSettings).mockReturnValue({
      settings: {
        ui: { allowUserThemeOverride: true },
        features: {},
        dataAgent: { diagnostics: { enabled: true, retentionDays: 45 } },
        updatedAt: '2026-12-20T10:30:00Z',
        updatedBy: null,
        version: 1,
      } as unknown as SystemSettings,
      isLoading: false,
      error: null,
      isSaving: false,
      updateSettings,
      replaceSettings: vi.fn(),
      refresh: vi.fn(),
    });
  });

  it('saves only dataAgent.diagnostics', async () => {
    const user = userEvent.setup();
    render(<AgentConfigPage />, {
      wrapperOptions: { user: { ...mockAdminUser, permissions: ['system_settings:read', 'system_settings:write'] } },
    });
    expect(days()).toHaveValue(45);
    await typeDays(user, '60');
    await user.click(save());
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ dataAgent: { diagnostics: { enabled: true, retentionDays: 60 } } }),
    );
  });
});

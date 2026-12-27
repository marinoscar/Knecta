// Live activity settings (DA5.2, #472) on the Agent configuration page: the
// switches and limits of `dataAgent.activity` and `dataAgent.llm`, their
// ranges, the PATCH body (only those two blocks) and the read-only view.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import AgentConfigPage from '../../../pages/admin/AgentConfigPage';
import {
  callMaxError,
  callTimeoutError,
  degenerateOutputError,
  maxOutputTokensError,
  slowCallError,
} from '../../../components/admin/LiveActivitySettingsForm';
import type { SystemSettings } from '../../../types';

vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));
vi.mock('../../../hooks/usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../../../services/api', async (orig) => ({
  ...(await orig<typeof import('../../../services/api')>()),
  getLlmProviders: vi.fn().mockResolvedValue({ providers: [] }),
}));

import { useSystemSettings } from '../../../hooks/useSystemSettings';
import { usePermissions } from '../../../hooks/usePermissions';

function setup(permissions: string[], dataAgent: Record<string, unknown> = {}) {
  const updateSettings = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useSystemSettings).mockReturnValue({
    settings: {
      ui: { allowUserThemeOverride: true },
      features: {},
      dataAgent,
      updatedAt: new Date('2026-12-20T10:30:00Z').toISOString(),
      updatedBy: null,
      version: 4,
    } as SystemSettings,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings,
    replaceSettings: vi.fn(),
    refresh: vi.fn(),
  });
  vi.mocked(usePermissions).mockReturnValue({
    permissions: new Set(permissions),
    roles: new Set(['admin']),
    hasPermission: (perm: string) => permissions.includes(perm),
    hasAnyPermission: vi.fn(),
    hasAllPermissions: vi.fn(),
    hasRole: vi.fn(),
    hasAnyRole: vi.fn(),
    isAdmin: true,
  });
  render(<AgentConfigPage />, { wrapperOptions: { user: mockAdminUser } });
  return updateSettings;
}

const WRITE = ['system_settings:read', 'system_settings:write'];
const saveButton = () => {
  const section = screen.getByRole('region', { name: 'Live activity' });
  return Array.from(section.querySelectorAll('button')).find((b) => b.textContent === 'Save Changes')!;
};

describe('Live activity settings', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the defaults when the settings have no activity block', () => {
    setup(WRITE);
    expect(screen.getByRole('heading', { name: 'Live activity' })).toBeInTheDocument();
    expect(screen.getByLabelText('Show what the agent is doing')).toBeChecked();
    expect(screen.getByLabelText('Ask the model for a reasoning summary')).not.toBeChecked();
    expect(screen.getByLabelText('Warn when a model call is slow after (s)')).toHaveValue(30);
    expect(screen.getByLabelText('Model call time limit (s)')).toHaveValue(120);
    expect(screen.getByLabelText('Total time limit of a model call (s)')).toHaveValue(300);
    expect(screen.getByLabelText('Blank characters before a call is stopped')).toHaveValue(4000);
    expect(screen.getByLabelText('Maximum output tokens per model call')).toHaveValue(16000);
    expect(screen.getByText(/costs more tokens/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('saves only dataAgent.guards.datasetsOnly from its own section (#736)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, { guards: { datasetsOnly: { enabled: true } }, research: { maxQueries: 20 } });
    await user.click(screen.getByRole('switch', { name: 'Read datasets only' }));
    await user.click(screen.getByRole('button', { name: 'Save the datasets setting' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ dataAgent: { guards: { datasetsOnly: { enabled: false } } } }));
  });

  it('saves only dataAgent.guards.competingMeasures from its own section (#853)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, { guards: { datasetsOnly: { enabled: true } } });
    await user.click(screen.getByRole('switch', { name: 'Ask which dataset to use' }));
    await user.click(screen.getByRole('button', { name: 'Save the measures setting' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ dataAgent: { guards: { competingMeasures: { enabled: true } } } }));
  });

  it('saves only dataAgent.guards.periodCoverage from its own section (#855)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, { guards: { periodCoverage: { enabled: true } } });
    await user.click(screen.getByRole('switch', { name: 'Check the period against the data' }));
    await user.click(screen.getByRole('button', { name: 'Save the period setting' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ dataAgent: { guards: { periodCoverage: { enabled: false } } } }));
  });

  it('saves only dataAgent.guards.partialAnswer from its own section (#1233)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, { guards: { partialAnswer: { mode: 'observe' } } });
    await user.click(screen.getByRole('radio', { name: 'Off' }));
    await user.click(screen.getByRole('button', { name: 'Save the setting for attributes without data' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ dataAgent: { guards: { partialAnswer: { mode: 'off' } } } }));
  });

  it('saves only the activity and llm blocks of the Data Agent settings', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, {
      activity: { enabled: true, slowCallSeconds: 45, reasoningSummary: { enabled: false } },
      llm: { callTimeoutSeconds: 120, maxOutputTokens: 32000 },
      research: { maxQueries: 20 },
    });
    await user.click(screen.getByLabelText('Ask the model for a reasoning summary'));
    const limit = screen.getByLabelText('Model call time limit (s)');
    await user.clear(limit);
    await user.type(limit, '0');
    await user.click(saveButton());
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({
      dataAgent: {
        activity: { enabled: true, slowCallSeconds: 45, reasoningSummary: { enabled: true } },
        llm: { callTimeoutSeconds: 0, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 32000 },
      },
    });
  });

  it('switching the activity off disables the slow-call field', async () => {
    const user = userEvent.setup();
    setup(WRITE);
    await user.click(screen.getByLabelText('Show what the agent is doing'));
    expect(screen.getByLabelText('Warn when a model call is slow after (s)')).toBeDisabled();
    expect(saveButton()).toBeEnabled();
  });

  it('refuses values out of range', async () => {
    const user = userEvent.setup();
    setup(WRITE);
    const slow = screen.getByLabelText('Warn when a model call is slow after (s)');
    await user.clear(slow);
    await user.type(slow, '4');
    expect(screen.getByText('A whole number from 5 to 600')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('saves the output token limit, and refuses 500 (#845)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(WRITE, { llm: { callTimeoutSeconds: 60, maxOutputTokens: 16000 } });
    const tokens = screen.getByLabelText('Maximum output tokens per model call');
    await user.clear(tokens);
    await user.type(tokens, '500');
    expect(screen.getByText('0 for no limit, or a whole number from 1,000 to 128,000')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await user.clear(tokens);
    await user.type(tokens, '8000');
    await user.click(saveButton());
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings.mock.calls[0][0].dataAgent.llm).toEqual({
      callTimeoutSeconds: 60,
      callMaxSeconds: 300,
      degenerateOutputChars: 4000,
      maxOutputTokens: 8000,
    });
  });

  it.each([
    ['Total time limit of a model call (s)', 'callMaxSeconds', '20', '0 for no limit, or a whole number from 30 to 3600', '600'],
    ['Blank characters before a call is stopped', 'degenerateOutputChars', '100', '0 for no limit, or a whole number from 500 to 100,000', '8000'],
  ])('saves "%s", and refuses a value out of range (#846)', async (label, key, bad, message, good) => {
    const user = userEvent.setup();
    const llm = { callTimeoutSeconds: 60, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 };
    const updateSettings = setup(WRITE, { llm });
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, bad);
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await user.clear(field);
    await user.type(field, good);
    await user.click(saveButton());
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings.mock.calls[0][0].dataAgent.llm).toEqual({ ...llm, [key]: Number(good) });
  });

  it('checks the ranges of the API', () => {
    expect(slowCallError('5')).toBeNull();
    expect(slowCallError('600')).toBeNull();
    expect(slowCallError('601')).not.toBeNull();
    expect(slowCallError('7.5')).not.toBeNull();
    expect(callTimeoutError('0')).toBeNull();
    expect(callTimeoutError('10')).toBeNull();
    expect(callTimeoutError('1800')).toBeNull();
    expect(callTimeoutError('5')).not.toBeNull();
    expect(callTimeoutError('1801')).not.toBeNull();
    expect(callTimeoutError('')).not.toBeNull();
    for (const ok of ['0', '30', '3600']) expect(callMaxError(ok)).toBeNull();
    for (const bad of ['', '29', '3601', '60.5', '-1']) expect(callMaxError(bad)).not.toBeNull();
    for (const ok of ['0', '500', '100000']) expect(degenerateOutputError(ok)).toBeNull();
    for (const bad of ['', '499', '100001', '600.5', '-1']) expect(degenerateOutputError(bad)).not.toBeNull();
    for (const ok of ['0', '1000', '128000']) expect(maxOutputTokensError(ok)).toBeNull();
    for (const bad of ['', '999', '128001', '1000.5', '-1']) expect(maxOutputTokensError(bad)).not.toBeNull();
  });

  it('is read-only without system_settings:write', () => {
    setup(['system_settings:read']);
    expect(screen.getByLabelText('Show what the agent is doing')).toBeDisabled();
    expect(screen.getByLabelText('Model call time limit (s)')).toBeDisabled();
    expect(screen.getByLabelText('Total time limit of a model call (s)')).toBeDisabled();
    expect(screen.getByLabelText('Blank characters before a call is stopped')).toBeDisabled();
    expect(screen.getByLabelText('Maximum output tokens per model call')).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });
});

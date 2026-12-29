// The Semantic models card's page (SMC.10, #645): the stored blocks reach the
// form, and the PATCH body holds only what changed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import SemanticModelSettingsPage from '../../../pages/admin/SemanticModelSettingsPage';
import type { SystemSettings } from '../../../types';

vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));
vi.mock('../../../hooks/usePermissions', () => ({ usePermissions: vi.fn() }));

import { useSystemSettings } from '../../../hooks/useSystemSettings';
import { usePermissions } from '../../../hooks/usePermissions';

function setup(permissions: string[], semanticModel?: SystemSettings['semanticModel']) {
  const updateSettings = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useSystemSettings).mockReturnValue({
    settings: { ui: { allowUserThemeOverride: true }, features: {}, semanticModel, updatedAt: '2026-12-20T10:30:00Z', updatedBy: null, version: 4 } as SystemSettings,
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
  render(<SemanticModelSettingsPage />, { wrapperOptions: { user: mockAdminUser } });
  return updateSettings;
}

describe('SemanticModelSettingsPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads the stored block and saves only the changed key of it', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], {
      domains: { enabled: true, max: 12 },
      crossSource: { enabled: true, sampleKeys: 800, maxCandidates: 7 },
    });
    expect(screen.getByLabelText('Most distinct key values read per check')).toHaveValue(800);
    const pairs = screen.getByLabelText('Most pairs checked per run');
    expect(pairs).toHaveValue(7);
    await user.clear(pairs);
    await user.type(pairs, '10');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { crossSource: { maxCandidates: 10 } } });
  });

  it('loads and saves the days traces of AI suggestions and drafts are kept (#741)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], { traces: { retentionDays: 30 } });
    const days = screen.getByLabelText('Keep AI suggestion and draft traces for (days)');
    expect(days).toHaveValue(30);
    await user.clear(days);
    await user.type(days, '180');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { traces: { retentionDays: 180 } } }));
  });

  it('loads and saves learning from existing SQL (#1347)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], { evidence: { enabled: false, views: { enabled: true } } });
    const learn = screen.getByLabelText('Learn from existing SQL');
    expect(learn).not.toBeChecked();
    await user.click(learn);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { evidence: { enabled: true } } }));
  });

  it('loads the shares of a large context and saves only the one that changed (#1339)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], { context: { wholeShare: 0.2, callShare: 0.6 } });
    expect(screen.getByLabelText('Read all of a context up to (%)')).toHaveValue(20);
    const call = screen.getByLabelText('Most context in one call (%)');
    expect(call).toHaveValue(60);
    await user.clear(call);
    await user.type(call, '50');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { context: { callShare: 0.5 } } }));
  });

  it('loads and saves the time limit of a model call (#828)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], { llm: { callTimeoutSeconds: 60 } });
    const seconds = screen.getByLabelText('Model call time limit (s)');
    expect(seconds).toHaveValue(60);
    await user.clear(seconds);
    await user.type(seconds, '30');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { llm: { callTimeoutSeconds: 30 } } }));
  });

  it('loads and saves the output token limit of a model call (#845)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write'], { llm: { maxOutputTokens: 32000 } });
    const tokens = screen.getByLabelText('Maximum output tokens per model call');
    expect(tokens).toHaveValue(32000);
    await user.clear(tokens);
    await user.type(tokens, '8000');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ semanticModel: { llm: { maxOutputTokens: 8000 } } }));
  });

  it('shows the defaults, read-only, for an API without the block and a user without write', () => {
    setup(['system_settings:read']);
    expect(screen.getByLabelText('Find relationships between connections')).toBeChecked();
    expect(screen.getByLabelText('Find relationships between connections')).toBeDisabled();
    expect(screen.getByLabelText('Most distinct key values read per check')).toHaveValue(5000);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});

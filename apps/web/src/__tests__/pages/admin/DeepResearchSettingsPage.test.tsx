// The Deep research card's page (DRD.1, #447): the frame, the PATCH body
// (only `dataAgent.research`) and the read-only view without write permission.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import DeepResearchSettingsPage from '../../../pages/admin/DeepResearchSettingsPage';
import { ADMIN_SECTIONS } from '../../../config/adminSections';
import type { SystemSettings } from '../../../types';

vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));
vi.mock('../../../hooks/usePermissions', () => ({ usePermissions: vi.fn() }));

import { useSystemSettings } from '../../../hooks/useSystemSettings';
import { usePermissions } from '../../../hooks/usePermissions';

const research = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
  investigation: { mode: 'tools', maxToolCallsPerSubQuestion: 24, maxProbesPerSubQuestion: 10, probeRowCap: 100 },
};

const settings = {
  ui: { allowUserThemeOverride: true },
  features: {},
  dataAgent: { valueIndex: { enabled: true, maxValuesPerField: 1000, maxFieldsPerOntology: 200, denyPatterns: [] }, research },
  updatedAt: new Date('2026-12-20T10:30:00Z').toISOString(),
  updatedBy: null,
  version: 4,
} as SystemSettings;

function setup(permissions: string[]) {
  const updateSettings = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useSystemSettings).mockReturnValue({
    settings,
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
  render(<DeepResearchSettingsPage />, { wrapperOptions: { user: mockAdminUser } });
  return updateSettings;
}

describe('DeepResearchSettingsPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is an AI card in Administration, readable with system_settings:read', () => {
    const ai = ADMIN_SECTIONS.find((s) => s.label === 'AI')!;
    const card = ai.cards.find((c) => c.title === 'Deep research');
    expect(card).toMatchObject({ path: '/admin/settings/deep-research', permission: 'system_settings:read' });
    // Next to the Value index card.
    const titles = ai.cards.map((c) => c.title);
    expect(titles.indexOf('Deep research')).toBe(titles.indexOf('Value index') + 1);
  });

  it('shows the card title as the page heading', () => {
    setup(['system_settings:read', 'system_settings:write']);
    expect(screen.getByRole('heading', { level: 1, name: 'Deep research' })).toBeInTheDocument();
  });

  it('saves only the research block of the Data Agent settings', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write']);
    const field = screen.getByLabelText('Most queries');
    await user.clear(field);
    await user.type(field, '30');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({ dataAgent: { research: { ...research, maxQueries: 30 } } });
  });

  it('shows the investigation loop on, and switching it off saves the one-pass mode (#970)', async () => {
    const user = userEvent.setup();
    const updateSettings = setup(['system_settings:read', 'system_settings:write']);
    const toggle = screen.getByLabelText('Let the agent search again and probe');
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({
      dataAgent: { research: { ...research, investigation: { ...research.investigation, mode: 'pipeline' } } },
    });
  });

  it('is read-only without system_settings:write', () => {
    setup(['system_settings:read']);
    expect(screen.getByText(/Read-only: you can view these settings/)).toBeInTheDocument();
    expect(screen.getByLabelText('Most queries')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});

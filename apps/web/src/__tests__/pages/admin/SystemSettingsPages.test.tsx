// The administration pages that edit the system settings object (Agent
// configuration, Interface, Web search), which replaced the tabs of
// SystemSettingsPage. Every behaviour the old page's tests asserted that still
// exists is asserted here; its permission redirect is the settings route guard's job
// (RequireSettingsCard.test.tsx, AppSettingsRoutes.test.tsx).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render, mockAdminUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import AgentConfigPage from '../../../pages/admin/AgentConfigPage';
import InterfaceSettingsPage from '../../../pages/admin/InterfaceSettingsPage';
import WebSearchSettingsPage from '../../../pages/admin/WebSearchSettingsPage';
import type { SystemSettings } from '../../../types';

vi.mock('../../../hooks/useSystemSettings', () => ({
  useSystemSettings: vi.fn(),
}));

vi.mock('../../../hooks/usePermissions', () => ({
  usePermissions: vi.fn(),
}));

// Its provider list loads from the API; the page wires two instances and their saves.
vi.mock('../../../components/admin/AgentConfigSettings', () => ({
  AgentConfigSettings: vi.fn(
    ({ agentKey, agentDisplayName, onSave, disabled }: { agentKey: string; agentDisplayName: string; onSave: (c: unknown) => Promise<void>; disabled?: boolean }) => (
      <section aria-label={agentKey}>
        <h6>{agentDisplayName} Configuration</h6>
        <button disabled={disabled} onClick={() => onSave({ openai: { model: `${agentKey}-model` } })}>
          Save {agentDisplayName}
        </button>
      </section>
    ),
  ),
}));

import { useSystemSettings } from '../../../hooks/useSystemSettings';
import { usePermissions } from '../../../hooks/usePermissions';
import { AgentConfigSettings } from '../../../components/admin/AgentConfigSettings';

const mockUseSystemSettings = vi.mocked(useSystemSettings);
const mockUsePermissions = vi.mocked(usePermissions);

const baseSettings: SystemSettings = {
  ui: { allowUserThemeOverride: true },
  features: { betaFeature: true, webSearchEnabled: false },
  agentConfigs: { dataAgent: { anthropic: { model: 'kept' } } },
  updatedAt: new Date('2024-01-15T10:30:00Z').toISOString(),
  updatedBy: null,
  version: 1,
} as SystemSettings;

function mockSettings(overrides: Partial<ReturnType<typeof useSystemSettings>> = {}) {
  const value = {
    settings: baseSettings,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings: vi.fn().mockResolvedValue(undefined),
    replaceSettings: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    ...overrides,
  } as ReturnType<typeof useSystemSettings>;
  mockUseSystemSettings.mockReturnValue(value);
  return value;
}

function mockPermissions(permissions: string[], isAdmin = true) {
  mockUsePermissions.mockReturnValue({
    permissions: new Set(permissions),
    roles: new Set(isAdmin ? ['admin'] : ['viewer']),
    hasPermission: (perm: string) => permissions.includes(perm),
    hasAnyPermission: vi.fn(),
    hasAllPermissions: vi.fn(),
    hasRole: vi.fn(),
    hasAnyRole: vi.fn(),
    isAdmin,
  });
}

const PAGES = [
  { name: 'Agent configuration', Page: AgentConfigPage },
  { name: 'Interface', Page: InterfaceSettingsPage },
  { name: 'Web search', Page: WebSearchSettingsPage },
] as const;

const renderPage = (Page: () => JSX.Element) => render(<Page />, { wrapperOptions: { user: mockAdminUser } });

let restore: (() => void) | null = null;

describe('system settings pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPermissions(['system_settings:read', 'system_settings:write']);
    mockSettings();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  describe.each(PAGES)('$name page frame', ({ name, Page }) => {
    it('shows the card title as the page heading and links back to Administration', () => {
      renderPage(Page);
      expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: '← Administration' })).toHaveAttribute('href', '/admin/settings');
    });

    it('omits the back link on a phone', () => {
      restore = mockViewportWidth(390);
      renderPage(Page);
      expect(screen.queryByRole('link', { name: /Administration/ })).toBeNull();
    });

    it('shows a loading skeleton while the settings load', () => {
      mockSettings({ settings: null, isLoading: true });
      renderPage(Page);
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });

    it('shows the load error', () => {
      mockSettings({ settings: null, error: 'Failed to load system settings' });
      renderPage(Page);
      expect(screen.getByText('Failed to load system settings')).toBeInTheDocument();
    });

    it('shows who last updated the settings, and when', () => {
      mockSettings({ settings: { ...baseSettings, updatedBy: { id: 'admin-id', email: 'admin@example.com' } } });
      renderPage(Page);
      expect(screen.getByText(/Last updated by admin@example\.com on/)).toBeInTheDocument();
    });

    it('shows no "last updated by" when nobody is recorded', () => {
      renderPage(Page);
      expect(screen.queryByText(/last updated by/i)).not.toBeInTheDocument();
    });

    it('says read-only to a viewer without system_settings:write', () => {
      mockPermissions(['system_settings:read'], false);
      renderPage(Page);
      expect(screen.getByText(/read-only/i)).toBeInTheDocument();
    });

    it('does not say read-only to a viewer who can write', () => {
      renderPage(Page);
      expect(screen.queryByText(/read-only/i)).toBeNull();
    });
  });

  describe('Interface', () => {
    it('shows the UI settings with their current values', () => {
      renderPage(InterfaceSettingsPage);
      expect(screen.getByRole('checkbox', { name: 'Allow users to override system theme' })).toBeChecked();
    });

    it('saves the ui key and confirms it', async () => {
      const user = userEvent.setup();
      const { updateSettings } = mockSettings();
      renderPage(InterfaceSettingsPage);
      await user.click(screen.getByRole('checkbox', { name: 'Allow users to override system theme' }));
      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(updateSettings).toHaveBeenCalledWith({ ui: { allowUserThemeOverride: false } });
      expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    });

    it('shows the error when the save fails', async () => {
      const user = userEvent.setup();
      mockSettings({ updateSettings: vi.fn().mockRejectedValue(new Error('Save failed')) });
      renderPage(InterfaceSettingsPage);
      await user.click(screen.getByRole('checkbox', { name: 'Allow users to override system theme' }));
      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(await screen.findByText('Save failed')).toBeInTheDocument();
    });

    it('disables the controls while saving', () => {
      mockSettings({ isSaving: true });
      renderPage(InterfaceSettingsPage);
      expect(screen.getByRole('checkbox', { name: 'Allow users to override system theme' })).toBeDisabled();
    });

    it('disables the controls for a read-only viewer', () => {
      mockPermissions(['system_settings:read'], false);
      renderPage(InterfaceSettingsPage);
      expect(screen.getByRole('checkbox', { name: 'Allow users to override system theme' })).toBeDisabled();
    });
  });

  describe('Agent configuration', () => {
    it('renders both agents, each under its own title', () => {
      renderPage(AgentConfigPage);
      expect(screen.getByText('Data Agent Configuration')).toBeInTheDocument();
      expect(screen.getByText('Semantic Model Agent Configuration')).toBeInTheDocument();
      expect(vi.mocked(AgentConfigSettings).mock.calls.map(([props]) => props.agentKey)).toEqual(
        expect.arrayContaining(['dataAgent', 'semanticModel']),
      );
    });

    it('saves one agent without dropping the other agents', async () => {
      const user = userEvent.setup();
      const { updateSettings } = mockSettings();
      renderPage(AgentConfigPage);
      await user.click(screen.getByRole('button', { name: 'Save Semantic Model Agent' }));
      expect(updateSettings).toHaveBeenCalledWith({
        agentConfigs: { dataAgent: { anthropic: { model: 'kept' } }, semanticModel: { openai: { model: 'semanticModel-model' } } },
      });
      expect(await screen.findByText('Agent configuration saved')).toBeInTheDocument();
    });

    it('shows the error when an agent save fails', async () => {
      const user = userEvent.setup();
      mockSettings({ updateSettings: vi.fn().mockRejectedValue(new Error('Agent save failed')) });
      renderPage(AgentConfigPage);
      await user.click(screen.getByRole('button', { name: 'Save Data Agent' }));
      expect(await screen.findByText('Agent save failed')).toBeInTheDocument();
    });

    it('disables both agents for a read-only viewer', () => {
      mockPermissions(['system_settings:read'], false);
      renderPage(AgentConfigPage);
      expect(screen.getByRole('button', { name: 'Save Data Agent' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Save Semantic Model Agent' })).toBeDisabled();
    });
  });

  describe('Web search', () => {
    const webSearchSwitch = () => screen.getByRole('switch', { name: 'Allow web search' });
    const saveButton = () => screen.getByRole('button', { name: 'Save Changes' });
    const withFeatures = (features: Record<string, boolean>) => ({ ...baseSettings, features }) as SystemSettings;

    it('titles the section', () => {
      renderPage(WebSearchSettingsPage);
      expect(screen.getByRole('heading', { level: 2, name: 'Web search in the Data Agent' })).toBeInTheDocument();
    });

    it.each([true, false])('reflects the stored value %s', (webSearchEnabled) => {
      mockSettings({ settings: withFeatures({ webSearchEnabled }) });
      renderPage(WebSearchSettingsPage);
      expect((webSearchSwitch() as HTMLInputElement).checked).toBe(webSearchEnabled);
    });

    it('shows off when the key is missing', () => {
      mockSettings({ settings: withFeatures({}) });
      renderPage(WebSearchSettingsPage);
      expect(webSearchSwitch()).not.toBeChecked();
      expect(saveButton()).toBeDisabled();
    });

    it('disables saving while nothing changed', async () => {
      const user = userEvent.setup();
      renderPage(WebSearchSettingsPage);
      expect(saveButton()).toBeDisabled();
      await user.click(webSearchSwitch());
      expect(saveButton()).toBeEnabled();
      await user.click(webSearchSwitch());
      expect(saveButton()).toBeDisabled();
    });

    it('saves only webSearchEnabled, whatever other feature keys are stored, and confirms it', async () => {
      const user = userEvent.setup();
      const { updateSettings, replaceSettings } = mockSettings();
      renderPage(WebSearchSettingsPage);
      await user.click(webSearchSwitch());
      await user.click(saveButton());
      expect(vi.mocked(updateSettings).mock.calls).toStrictEqual([[{ features: { webSearchEnabled: true } }]]);
      expect(replaceSettings).not.toHaveBeenCalled();
      expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    });

    it('saves false when switched off', async () => {
      const user = userEvent.setup();
      const { updateSettings } = mockSettings({ settings: withFeatures({ betaFeature: true, webSearchEnabled: true }) });
      renderPage(WebSearchSettingsPage);
      await user.click(webSearchSwitch());
      await user.click(saveButton());
      expect(vi.mocked(updateSettings).mock.calls).toStrictEqual([[{ features: { webSearchEnabled: false } }]]);
    });

    it('shows the error when the save fails', async () => {
      const user = userEvent.setup();
      mockSettings({ updateSettings: vi.fn().mockRejectedValue(new Error('Save failed')) });
      renderPage(WebSearchSettingsPage);
      await user.click(webSearchSwitch());
      await user.click(saveButton());
      expect(await screen.findByText('Save failed')).toBeInTheDocument();
      expect(screen.queryByText('Settings saved')).toBeNull();
    });

    it('disables the controls while saving', () => {
      mockSettings({ isSaving: true });
      renderPage(WebSearchSettingsPage);
      expect(webSearchSwitch()).toBeDisabled();
    });

    it('disables the controls for a read-only viewer', () => {
      mockPermissions(['system_settings:read'], false);
      renderPage(WebSearchSettingsPage);
      expect(webSearchSwitch()).toBeDisabled();
      expect(saveButton()).toBeDisabled();
    });
  });
});

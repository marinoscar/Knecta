// The per-user settings card pages (Profile, Appearance, Default AI provider),
// which replaced the tabbed UserSettingsPage. Every behaviour the old page's
// tests asserted is asserted here, on the page that now owns it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import ProfileSettingsPage from '../../../pages/settings/ProfileSettingsPage';
import AppearanceSettingsPage from '../../../pages/settings/AppearanceSettingsPage';
import AiProviderSettingsPage from '../../../pages/settings/AiProviderSettingsPage';
import type { UserSettings } from '../../../types';

vi.mock('../../../hooks/useUserSettings', () => ({
  useUserSettings: vi.fn(),
}));

// The provider list loads from the API; the page only wires its change handler.
vi.mock('../../../components/settings/DefaultProviderSettings', () => ({
  DefaultProviderSettings: vi.fn(
    ({ currentProvider, onProviderChange, disabled }: { currentProvider?: string; onProviderChange: (p: string | undefined) => Promise<void>; disabled?: boolean }) => (
      <div data-testid="default-provider">
        <span>current: {currentProvider ?? 'none'}</span>
        <button disabled={disabled} onClick={() => onProviderChange('anthropic')}>
          Choose Anthropic
        </button>
      </div>
    ),
  ),
}));

import { useUserSettings } from '../../../hooks/useUserSettings';

const mockUseUserSettings = vi.mocked(useUserSettings);

const baseSettings: UserSettings = {
  theme: 'system',
  profile: { displayName: undefined, useProviderImage: true, customImageUrl: undefined },
  defaultProvider: 'openai',
  updatedAt: new Date().toISOString(),
  version: 1,
} as UserSettings;

function mockHook(overrides: Partial<ReturnType<typeof useUserSettings>> = {}) {
  const value = {
    settings: baseSettings,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings: vi.fn().mockResolvedValue(undefined),
    updateTheme: vi.fn().mockResolvedValue(undefined),
    updateProfile: vi.fn().mockResolvedValue(undefined),
    updateDefaultProvider: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    ...overrides,
  } as ReturnType<typeof useUserSettings>;
  mockUseUserSettings.mockReturnValue(value);
  return value;
}

const PAGES = [
  { name: 'Profile', Page: ProfileSettingsPage, description: 'Your display name, picture and time zone.' },
  { name: 'Appearance', Page: AppearanceSettingsPage, description: 'Light, dark or follow your system.' },
  { name: 'Default AI provider', Page: AiProviderSettingsPage, description: 'The provider new conversations and agent runs use.' },
] as const;

let restore: (() => void) | null = null;

describe('per-user settings pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHook();
  });
  afterEach(() => {
    restore?.();
    restore = null;
  });

  describe.each(PAGES)('$name page frame', ({ name, Page, description }) => {
    it('shows the card title as the page heading and its description', () => {
      render(<Page />);
      expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
      expect(screen.getByText(description)).toBeInTheDocument();
    });

    it('links back to the settings hub from sm up', () => {
      render(<Page />);
      expect(screen.getByRole('link', { name: '← Settings' })).toHaveAttribute('href', '/settings');
    });

    it('omits the back link on a phone, where the app bar has the back arrow', () => {
      restore = mockViewportWidth(390);
      render(<Page />);
      expect(screen.queryByRole('link', { name: /Settings/ })).toBeNull();
    });

    it('shows a loading skeleton while the settings load', () => {
      mockHook({ settings: null, isLoading: true });
      render(<Page />);
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    });

    it('shows the load error', () => {
      mockHook({ settings: null, error: 'Failed to load settings' });
      render(<Page />);
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to load settings');
    });
  });

  describe('Appearance', () => {
    it('passes the current theme to the theme picker', () => {
      mockHook({ settings: { ...baseSettings, theme: 'dark' } });
      render(<AppearanceSettingsPage />);
      expect(screen.getByRole('button', { name: 'dark mode' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('saves a theme change and confirms it', async () => {
      const user = userEvent.setup();
      const { updateTheme } = mockHook();
      render(<AppearanceSettingsPage />);
      await user.click(screen.getByRole('button', { name: 'light mode' }));
      expect(updateTheme).toHaveBeenCalledWith('light');
      expect(await screen.findByText('Theme updated')).toBeInTheDocument();
    });

    it('shows the error when the theme update fails, and closes it', async () => {
      const user = userEvent.setup();
      mockHook({ updateTheme: vi.fn().mockRejectedValue(new Error('Update failed')) });
      render(<AppearanceSettingsPage />);
      await user.click(screen.getByRole('button', { name: 'dark mode' }));
      const alert = await screen.findByText('Update failed');
      await user.click(within(alert.closest('.MuiAlert-root') as HTMLElement).getByRole('button', { name: /close/i }));
      await waitFor(() => expect(screen.queryByText('Update failed')).not.toBeInTheDocument());
    });

    it('disables the picker while saving', () => {
      mockHook({ isSaving: true });
      render(<AppearanceSettingsPage />);
      expect(screen.getByRole('button', { name: 'light mode' })).toBeDisabled();
    });
  });

  describe('Profile', () => {
    it('passes the current profile to the form', () => {
      mockHook({ settings: { ...baseSettings, profile: { displayName: 'Custom Name', useProviderImage: true, customImageUrl: undefined } } });
      render(<ProfileSettingsPage />);
      expect(screen.getByLabelText('Display Name')).toHaveValue('Custom Name');
      expect(screen.getByLabelText('Email')).toHaveValue('test@example.com');
    });

    it('saves the profile and confirms it', async () => {
      const user = userEvent.setup();
      const { updateProfile } = mockHook();
      render(<ProfileSettingsPage />);
      await user.type(screen.getByLabelText('Display Name'), 'New Name');
      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'New Name', useProviderImage: true }));
      expect(await screen.findByText('Profile updated')).toBeInTheDocument();
    });

    it('shows the error when the profile save fails', async () => {
      const user = userEvent.setup();
      mockHook({ updateProfile: vi.fn().mockRejectedValue(new Error('Profile save failed')) });
      render(<ProfileSettingsPage />);
      await user.type(screen.getByLabelText('Display Name'), 'X');
      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(await screen.findByText('Profile save failed')).toBeInTheDocument();
    });

    it('disables the form while saving', () => {
      mockHook({ isSaving: true });
      render(<ProfileSettingsPage />);
      expect(screen.getByLabelText('Display Name')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    });
  });

  describe('Default AI provider', () => {
    it('passes the current provider', () => {
      render(<AiProviderSettingsPage />);
      expect(screen.getByText('current: openai')).toBeInTheDocument();
    });

    it('saves a provider change and confirms it', async () => {
      const user = userEvent.setup();
      const { updateDefaultProvider } = mockHook();
      render(<AiProviderSettingsPage />);
      await user.click(screen.getByRole('button', { name: 'Choose Anthropic' }));
      expect(updateDefaultProvider).toHaveBeenCalledWith('anthropic');
      expect(await screen.findByText('Default provider updated')).toBeInTheDocument();
    });

    it('shows the error when the provider update fails', async () => {
      const user = userEvent.setup();
      mockHook({ updateDefaultProvider: vi.fn().mockRejectedValue(new Error('Provider failed')) });
      render(<AiProviderSettingsPage />);
      await user.click(screen.getByRole('button', { name: 'Choose Anthropic' }));
      expect(await screen.findByText('Provider failed')).toBeInTheDocument();
    });

    it('disables the picker while saving', () => {
      mockHook({ isSaving: true });
      render(<AiProviderSettingsPage />);
      expect(screen.getByRole('button', { name: 'Choose Anthropic' })).toBeDisabled();
    });
  });
});

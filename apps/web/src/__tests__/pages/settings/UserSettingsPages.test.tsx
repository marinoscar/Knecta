// The per-user settings card pages (Profile, Appearance, AI model),
// which replaced the tabbed UserSettingsPage. Every behaviour the old page's
// tests asserted is asserted here, on the page that now owns it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import ProfileSettingsPage from '../../../pages/settings/ProfileSettingsPage';
import AppearanceSettingsPage from '../../../pages/settings/AppearanceSettingsPage';
import AiModelSettingsPage from '../../../pages/settings/AiModelSettingsPage';
import UserSettingsHubPage from '../../../pages/settings/UserSettingsHubPage';
import type { UserSettings } from '../../../types';

vi.mock('../../../hooks/useUserSettings', () => ({
  useUserSettings: vi.fn(),
}));

vi.mock('../../../hooks/useLlmModels', () => ({ useLlmModels: vi.fn() }));

import { useLlmModels } from '../../../hooks/useLlmModels';
import { MODELS, SONNET } from '../../helpers/models';
import { LAST_MODEL_STORAGE_KEY } from '../../../components/ask';
import { useUserSettings } from '../../../hooks/useUserSettings';

const mockUseUserSettings = vi.mocked(useUserSettings);

const baseSettings: UserSettings = {
  theme: 'system',
  profile: { displayName: undefined, useProviderImage: true, customImageUrl: undefined },
  defaultModelId: 'm-opus',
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
    updateDefaultModel: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    ...overrides,
  } as ReturnType<typeof useUserSettings>;
  mockUseUserSettings.mockReturnValue(value);
  return value;
}

const PAGES = [
  { name: 'Profile', Page: ProfileSettingsPage, description: 'Your display name, picture and time zone.' },
  { name: 'Appearance', Page: AppearanceSettingsPage, description: 'Light, dark or follow your system.' },
  { name: 'AI model', Page: AiModelSettingsPage, description: 'The model your new questions start with.' },
] as const;

function mockModels(models = MODELS) {
  const refresh = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useLlmModels).mockReturnValue({ models, isLoading: false, error: null, noProvider: false, refresh });
  return refresh;
}

let restore: (() => void) | null = null;

describe('per-user settings pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHook();
    mockModels();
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

  describe('AI model', () => {
    afterEach(() => window.localStorage.clear());

    it('lists the models under their providers, with the saved one chosen', () => {
      render(<AiModelSettingsPage />);
      expect(screen.getByText('You can still choose another one with the plus button.')).toBeInTheDocument();
      const group = within(screen.getByRole('group', { name: 'Anthropic' }));
      expect(group.getAllByRole('radio')).toHaveLength(2);
      expect(group.getByRole('radio', { name: /^Claude Sonnet Default Balanced/ })).not.toBeChecked();
      expect(group.getByRole('radio', { name: /^Claude Opus/ })).toBeChecked();
      expect(within(screen.getByRole('group', { name: 'Azure OpenAI, East US' })).getAllByRole('radio')).toHaveLength(1);
    });

    it('saves a choice at once and confirms it', async () => {
      const user = userEvent.setup();
      const { updateDefaultModel } = mockHook();
      render(<AiModelSettingsPage />);
      await user.click(screen.getByRole('radio', { name: /^GPT/ }));
      expect(updateDefaultModel).toHaveBeenCalledWith('m-gpt');
      expect(await screen.findByText('Default model updated')).toBeInTheDocument();
    });

    it('without a saved choice shows what a new question starts with, which can be saved too', async () => {
      const user = userEvent.setup();
      window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, 'm-gpt');
      const { updateDefaultModel } = mockHook({ settings: { ...baseSettings, defaultModelId: null } });
      render(<AiModelSettingsPage />);
      const radio = screen.getByRole('radio', { name: /^GPT/ });
      expect(radio).toBeChecked();
      await user.click(radio);
      expect(updateDefaultModel).toHaveBeenCalledWith('m-gpt');
    });

    it('shows a refusal, and reads the models again', async () => {
      const user = userEvent.setup();
      const refresh = mockModels();
      mockHook({ updateDefaultModel: vi.fn().mockRejectedValue(new Error('You may not use this model')) });
      render(<AiModelSettingsPage />);
      await user.click(screen.getByRole('radio', { name: /^GPT/ }));
      expect(await screen.findByText('You may not use this model')).toBeInTheDocument();
      expect(refresh).toHaveBeenCalled();
    });

    it('cannot be changed while saving', () => {
      mockHook({ isSaving: true });
      render(<AiModelSettingsPage />);
      expect(screen.getByRole('radio', { name: /^GPT/ })).toBeDisabled();
    });

    it.each([
      ['one model', [SONNET]],
      ['no model in the list, while a provider answers', []],
    ])('is not there for someone with %s', (_case, models) => {
      mockModels(models);
      render(<AiModelSettingsPage />, { wrapperOptions: { route: '/settings/ai-model' } });
      expect(screen.queryByText('Your default model')).not.toBeInTheDocument();
    });

    it('has a card on the hub only for someone with a choice', () => {
      const { unmount } = render(<UserSettingsHubPage />);
      expect(screen.getByRole('button', { name: /^AI model/ })).toBeInTheDocument();
      unmount();
      for (const models of [[SONNET], []]) {
        mockModels(models);
        const { unmount: next } = render(<UserSettingsHubPage />);
        expect(screen.queryByRole('button', { name: /^AI model/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^AI usage/ })).toBeInTheDocument();
        next();
      }
    });
  });
});

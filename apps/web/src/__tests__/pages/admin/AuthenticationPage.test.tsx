// Administration → Authentication (mock 10, issues #391 and #477).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../services/api';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { mockAdminUser, render } from '../../utils/test-utils';
import type { SystemSettings } from '../../../types';
import type { AdminAuthStatus } from '../../../types/account-security';

vi.mock('../../../services/adminAuth', () => ({ getAuthStatus: vi.fn(), setPasswordSignIn: vi.fn() }));
vi.mock('../../../services/accountSecurity', () => ({ getSignInMethods: vi.fn() }));
vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));

import { getSignInMethods } from '../../../services/accountSecurity';
import { getAuthStatus, setPasswordSignIn } from '../../../services/adminAuth';
import { useSystemSettings } from '../../../hooks/useSystemSettings';
import AuthenticationPage from '../../../pages/admin/AuthenticationPage';

type PasswordStatus = AdminAuthStatus['methods']['password'];
const pw = (over: Partial<PasswordStatus> = {}): PasswordStatus => ({ enabled: true, setting: true, forced: false, canSwitch: true, ...over });

const status = (over: Partial<AdminAuthStatus['methods']> = {}, passwordOnly = 3): AdminAuthStatus => ({
  methods: {
    password: pw(),
    google: { enabled: true, variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' },
    microsoft: { enabled: false, variable: 'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET' },
    ...over,
  },
  users: { total: 7, withPassword: 6, withSso: 2, locked: 1, mustChange: 1, passwordOnly },
  initialAdmin: { email: 'maria.lopez@example.com', method: 'password', state: 'set_up' },
});

const settings = {
  ui: { allowUserThemeOverride: true },
  features: {},
  auth: { password: { minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 } },
  updatedAt: '2026-12-01T00:00:00Z',
  updatedBy: null,
  version: 4,
} as SystemSettings;

const updateSettings = vi.fn();

function mockSettings() {
  vi.mocked(useSystemSettings).mockReturnValue({
    settings,
    isLoading: false,
    error: null,
    isSaving: false,
    updateSettings,
    replaceSettings: vi.fn(),
    refresh,
  });
}

const refreshProviders = vi.fn();
const refresh = vi.fn();

const renderPage = (permissions = mockAdminUser.permissions) =>
  render(<AuthenticationPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions }, authOverrides: { refreshProviders } } });

describe('AuthenticationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthStatus).mockResolvedValue(status());
    vi.mocked(getSignInMethods).mockResolvedValue({ password: true, sso: ['google'] });
    updateSettings.mockResolvedValue(undefined);
    refreshProviders.mockResolvedValue(undefined);
    refresh.mockResolvedValue(undefined);
    vi.mocked(setPasswordSignIn).mockResolvedValue({ enabled: true, effective: true, forced: false });
    mockSettings();
  });

  it('shows the single sign-on methods with their variable and password with a switch', async () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Authentication' })).toBeInTheDocument();
    const methods = await screen.findByRole('region', { name: 'Sign-in methods' });
    const toggle = await within(methods).findByRole('switch', { name: 'Allow email and password sign-in' });
    expect(toggle).toBeChecked();
    expect(within(methods).getByText('Email and password')).toBeInTheDocument();
    expect(within(methods).queryByText(/AUTH_PASSWORD_ENABLED/)).not.toBeInTheDocument();
    expect(within(methods).getByText('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET')).toBeInTheDocument();
    expect(within(methods).getByText('MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET')).toBeInTheDocument();
    expect(within(methods).getAllByText('On')).toHaveLength(1);
    expect(within(methods).getByText('Not configured')).toBeInTheDocument();
    expect(within(methods).getByText('6 users')).toBeInTheDocument();
    expect(within(methods).getByTestId('auth-user-counts')).toHaveTextContent(
      '7 users: 6 with a password, 2 with single sign-on, 1 locked, 1 must choose a new password.',
    );
    expect(within(methods).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows the first administrator and how they were set up', async () => {
    renderPage();
    expect(await screen.findByText('First administrator: maria.lopez@example.com')).toBeInTheDocument();
    expect(screen.getByText('INITIAL_ADMIN_AUTH=password')).toBeInTheDocument();
    expect(screen.getByText('Set up')).toBeInTheDocument();
  });

  it('flags a first administrator still on the temporary password', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ ...status(), initialAdmin: { email: 'maria.lopez@example.com', method: 'password', state: 'temporary_password' } });
    renderPage();
    expect(await screen.findByText('Temporary password')).toBeInTheDocument();
  });

  it('saves the password rules under auth.password', async () => {
    const user = userEvent.setup();
    renderPage();
    const rules = await screen.findByRole('region', { name: 'Password rules' });
    const save = within(rules).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    const min = within(rules).getByLabelText('Minimum length (characters)');
    await user.clear(min);
    await user.type(min, '14');
    await user.click(within(rules).getByRole('checkbox', { name: /Refuse commonly used passwords/ }));
    await user.click(save);
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({
        auth: { password: { minLength: 14, blockCommon: false, lockoutThreshold: 5, lockoutMinutes: 15 } },
      }),
    );
    expect(await screen.findByText('Password rules saved')).toBeInTheDocument();
  });

  it('refuses rules outside their bounds', async () => {
    const user = userEvent.setup();
    renderPage();
    const rules = await screen.findByRole('region', { name: 'Password rules' });
    const lock = within(rules).getByLabelText('Lock after failed attempts');
    await user.clear(lock);
    await user.type(lock, '2');
    expect(within(rules).getByText('A whole number from 3 to 20')).toBeInTheDocument();
    expect(within(rules).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('shows the fixed protections', async () => {
    renderPage();
    const panel = await screen.findByRole('region', { name: 'How passwords are protected' });
    expect(within(panel).getByText('Hashed with Argon2id and a unique random salt per password')).toBeInTheDocument();
    expect(within(panel).getByText('Never shown, logged or sent')).toBeInTheDocument();
    expect(within(panel).getByText('Guessing is slowed down')).toBeInTheDocument();
  });

  it('is read-only without system_settings:write', async () => {
    renderPage(['system_settings:read', 'users:read']);
    expect(screen.getByText('Read-only: you can view these settings but not change them.')).toBeInTheDocument();
    const rules = await screen.findByRole('region', { name: 'Password rules' });
    expect(within(rules).getByLabelText('Minimum length (characters)')).toBeDisabled();
  });

  it('with password off: shows the methods but no password rules or protections', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue(status({ password: pw({ enabled: false, setting: false }) }));
    renderPage();
    const methods = await screen.findByRole('region', { name: 'Sign-in methods' });
    expect(await within(methods).findByRole('switch', { name: 'Allow email and password sign-in' })).not.toBeChecked();
    expect(screen.queryByRole('region', { name: 'Password rules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'How passwords are protected' })).not.toBeInTheDocument();
    expect(screen.getByText(/Password sign-in is off\./)).toBeInTheDocument();
    expect(screen.getByText(/Switch it on under Sign-in methods/)).toBeInTheDocument();
  });

  describe('password sign-in switch (#477)', () => {
    it('the super administrator turns it on at once, and the app re-reads the providers', async () => {
      const user = userEvent.setup();
      vi.mocked(getAuthStatus)
        .mockResolvedValueOnce(status({ password: pw({ enabled: false, setting: false }) }))
        .mockResolvedValue(status());
      renderPage();
      const toggle = await screen.findByRole('switch', { name: 'Allow email and password sign-in' });
      expect(toggle).toBeEnabled();
      expect(screen.getByTestId('password-switch-caption')).toHaveTextContent('Takes effect at once');
      await user.click(toggle);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(setPasswordSignIn).toHaveBeenCalledWith(true));
      expect(await screen.findByText('Email and password sign-in is on')).toBeInTheDocument();
      expect(refreshProviders).toHaveBeenCalled();
      expect(refresh).toHaveBeenCalled();
      expect(getAuthStatus).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(screen.getByRole('switch', { name: 'Allow email and password sign-in' })).toBeChecked());
    });

    it('turning it off asks first and names the users who sign in only with a password', async () => {
      const user = userEvent.setup();
      vi.mocked(setPasswordSignIn).mockResolvedValue({ enabled: false, effective: false, forced: false });
      renderPage();
      await user.click(await screen.findByRole('switch', { name: 'Allow email and password sign-in' }));
      const dialog = await screen.findByRole('dialog', { name: 'Turn off email and password sign-in?' });
      expect(dialog).toHaveTextContent('People already signed in stay signed in until their session expires.');
      expect(dialog).toHaveTextContent('3 users sign in only with a password and will not be able to sign in.');
      await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
      await waitFor(() => expect(setPasswordSignIn).toHaveBeenCalledWith(false));
      expect(await screen.findByText('Email and password sign-in is off')).toBeInTheDocument();
    });

    it('cancelling the confirmation changes nothing', async () => {
      const user = userEvent.setup();
      vi.mocked(getAuthStatus).mockResolvedValue(status({}, 0));
      renderPage();
      await user.click(await screen.findByRole('switch', { name: 'Allow email and password sign-in' }));
      const dialog = await screen.findByRole('dialog');
      expect(dialog).not.toHaveTextContent('sign in only with a password');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(setPasswordSignIn).not.toHaveBeenCalled();
      expect(screen.getByRole('switch', { name: 'Allow email and password sign-in' })).toBeChecked();
    });

    it('another administrator sees it read-only, with who can change it', async () => {
      vi.mocked(getAuthStatus).mockResolvedValue(status({ password: pw({ canSwitch: false }) }));
      renderPage();
      expect(await screen.findByRole('switch', { name: 'Allow email and password sign-in' })).toBeDisabled();
      expect(screen.getByTestId('password-switch-caption')).toHaveTextContent(
        'Only the first administrator (maria.lopez@example.com) can change this.',
      );
    });

    it('without INITIAL_ADMIN_EMAIL nobody can change it, and the page says so', async () => {
      vi.mocked(getAuthStatus).mockResolvedValue({
        ...status({ password: pw({ canSwitch: false }) }),
        initialAdmin: { email: null, method: 'sso', state: 'not_created' },
      });
      renderPage();
      expect(await screen.findByRole('switch', { name: 'Allow email and password sign-in' })).toBeDisabled();
      expect(screen.getByTestId('password-switch-caption')).toHaveTextContent('Set INITIAL_ADMIN_EMAIL to choose who can change this.');
    });

    it('forced on without single sign-on: shown on and disabled, with the reason', async () => {
      vi.mocked(getAuthStatus).mockResolvedValue(
        status({ password: pw({ setting: false, forced: true }), google: { enabled: false, variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' } }),
      );
      renderPage();
      const toggle = await screen.findByRole('switch', { name: 'Allow email and password sign-in' });
      expect(toggle).toBeChecked();
      expect(toggle).toBeDisabled();
      expect(screen.getByTestId('password-switch-caption')).toHaveTextContent(
        'No single sign-on provider is configured, so password sign-in stays on.',
      );
    });

    it.each([
      ['WOULD_LOCK_OUT_SUPER_ADMIN', 409, /you sign in only with a password and would be locked out/],
      ['NO_OTHER_SIGN_IN_METHOD', 409, /no single sign-on provider is configured, so nobody could sign in/],
      ['SUPER_ADMIN_REQUIRED', 403, /Only the first administrator can change password sign-in/],
    ])('shows a refused switch (%s) in plain text', async (code, httpStatus, text) => {
      const user = userEvent.setup();
      vi.mocked(setPasswordSignIn).mockRejectedValue(new ApiError('raw', httpStatus, code));
      renderPage();
      await user.click(await screen.findByRole('switch', { name: 'Allow email and password sign-in' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Turn off' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(text);
      expect(refreshProviders).not.toHaveBeenCalled();
      expect(screen.getByRole('switch', { name: 'Allow email and password sign-in' })).toBeChecked();
    });
  });

  it('never sends the password switch with the rules', async () => {
    const user = userEvent.setup();
    vi.mocked(useSystemSettings).mockReturnValue({
      settings: { ...settings, auth: { password: { ...settings.auth!.password, enabled: true } } },
      isLoading: false,
      error: null,
      isSaving: false,
      updateSettings,
      replaceSettings: vi.fn(),
      refresh,
    });
    renderPage();
    const rules = await screen.findByRole('region', { name: 'Password rules' });
    const min = within(rules).getByLabelText('Minimum length (characters)');
    await user.clear(min);
    await user.type(min, '14');
    await user.click(within(rules).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalled());
    const body = updateSettings.mock.calls[0][0];
    expect(body.auth.password).not.toHaveProperty('enabled');
  });

  it('shows a retryable error when the status cannot be read', async () => {
    vi.mocked(getAuthStatus).mockRejectedValue(new Error('boom'));
    renderPage();
    expect(await screen.findByText("Couldn't load the sign-in methods of this deployment.")).toBeInTheDocument();
  });
});

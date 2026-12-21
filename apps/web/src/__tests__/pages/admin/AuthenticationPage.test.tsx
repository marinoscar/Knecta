// Administration → Authentication (mock 10, issue #391).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { mockAdminUser, render } from '../../utils/test-utils';
import type { SystemSettings } from '../../../types';
import type { AdminAuthStatus } from '../../../types/account-security';

vi.mock('../../../services/adminAuth', () => ({ getAuthStatus: vi.fn() }));
vi.mock('../../../services/accountSecurity', () => ({ getSignInMethods: vi.fn() }));
vi.mock('../../../hooks/useSystemSettings', () => ({ useSystemSettings: vi.fn() }));

import { getSignInMethods } from '../../../services/accountSecurity';
import { getAuthStatus } from '../../../services/adminAuth';
import { useSystemSettings } from '../../../hooks/useSystemSettings';
import AuthenticationPage from '../../../pages/admin/AuthenticationPage';

const status = (over: Partial<AdminAuthStatus['methods']> = {}): AdminAuthStatus => ({
  methods: {
    password: { enabled: true, variable: 'AUTH_PASSWORD_ENABLED' },
    google: { enabled: true, variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' },
    microsoft: { enabled: false, variable: 'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET' },
    ...over,
  },
  users: { total: 7, withPassword: 6, withSso: 2, locked: 1, mustChange: 1 },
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
    refresh: vi.fn(),
  });
}

const renderPage = (permissions = mockAdminUser.permissions) =>
  render(<AuthenticationPage />, { wrapperOptions: { user: { ...mockAdminUser, permissions } } });

describe('AuthenticationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthStatus).mockResolvedValue(status());
    vi.mocked(getSignInMethods).mockResolvedValue({ password: true, sso: ['google'] });
    updateSettings.mockResolvedValue(undefined);
    mockSettings();
  });

  it('shows the methods read-only with the variable that switches each', async () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Authentication' })).toBeInTheDocument();
    const methods = await screen.findByRole('region', { name: 'Sign-in methods' });
    await within(methods).findByText('AUTH_PASSWORD_ENABLED=true');
    expect(within(methods).getByText('Email and password')).toBeInTheDocument();
    expect(within(methods).getByText('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET')).toBeInTheDocument();
    expect(within(methods).getByText('MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET')).toBeInTheDocument();
    expect(within(methods).getAllByText('On')).toHaveLength(2);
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
    vi.mocked(getAuthStatus).mockResolvedValue(status({ password: { enabled: false, variable: 'AUTH_PASSWORD_ENABLED' } }));
    renderPage();
    const methods = await screen.findByRole('region', { name: 'Sign-in methods' });
    await within(methods).findByText('AUTH_PASSWORD_ENABLED');
    expect(screen.queryByRole('region', { name: 'Password rules' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'How passwords are protected' })).not.toBeInTheDocument();
    expect(screen.getByText(/Password sign-in is off\./)).toBeInTheDocument();
  });

  it('shows a retryable error when the status cannot be read', async () => {
    vi.mocked(getAuthStatus).mockRejectedValue(new Error('boom'));
    renderPage();
    expect(await screen.findByText("Couldn't load the sign-in methods of this deployment.")).toBeInTheDocument();
  });
});

// Settings → Sign-in and security (mock 05, issue #391), with password sign-in on and off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { render } from '../../utils/test-utils';
import { setPreferredTimeZone } from '../../../ui';
import type { AccountSecurity, SignInMethods } from '../../../types/account-security';

vi.mock('../../../services/accountSecurity', () => ({
  getSignInMethods: vi.fn(),
  getAccountSecurity: vi.fn(),
  changePassword: vi.fn(),
  signOutOtherSessions: vi.fn(),
}));

import { getAccountSecurity, getSignInMethods, signOutOtherSessions } from '../../../services/accountSecurity';
import SignInSecurityPage from '../../../pages/settings/SignInSecurityPage';

const BOTH: SignInMethods = { password: true, sso: ['google', 'microsoft'] };
const SSO_ONLY: SignInMethods = { password: false, sso: ['google'] };

const NOW = Date.parse('2026-12-26T12:00:00Z');

const account = (over: Partial<AccountSecurity> = {}): AccountSecurity => ({
  email: 'maria.lopez@example.com',
  displayName: 'María López',
  signInMethods: [{ provider: 'google', email: 'maria.lopez@example.com', linkedAt: '2026-03-04T10:00:00Z' }],
  password: { set: true, changedAt: new Date(NOW - 5 * 86_400_000).toISOString(), mustChange: false },
  activeSessions: 3,
  passwordChangeRequired: false,
  ...over,
});

describe('SignInSecurityPage', () => {
  afterEach(() => {
    vi.useRealTimers();
    setPreferredTimeZone(null);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    vi.mocked(getSignInMethods).mockResolvedValue(BOTH);
    vi.mocked(getAccountSecurity).mockResolvedValue(account());
    vi.mocked(signOutOtherSessions).mockResolvedValue(undefined);
  });

  it('heads the page with its card', async () => {
    render(<SignInSecurityPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Sign-in and security' })).toBeInTheDocument();
    expect(screen.getByText('How you sign in to Knecta, and where you are signed in.')).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Sessions' });
  });

  it('with password on: shows the password, when it changed, and Change password', async () => {
    render(<SignInSecurityPage />);
    const password = await screen.findByRole('region', { name: 'Password' });
    expect(within(password).getByText('Password is set')).toBeInTheDocument();
    expect(password).toHaveTextContent('Last changed Dec 21, 12:00 · maria.lopez@example.com');
    await userEvent.setup().click(within(password).getByRole('button', { name: 'Change password' }));
    expect(screen.getByRole('dialog', { name: 'Change password' })).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
  });

  it('dates the password and the linked account in the profile zone', async () => {
    setPreferredTimeZone('Asia/Tokyo');
    vi.mocked(getAccountSecurity).mockResolvedValue(
      account({ signInMethods: [{ provider: 'google', email: 'maria.lopez@example.com', linkedAt: '2026-03-04T23:30:00Z' }] }),
    );
    render(<SignInSecurityPage />);
    expect(await screen.findByRole('region', { name: 'Password' })).toHaveTextContent('Last changed Dec 21, 21:00');
    expect(screen.getByRole('region', { name: 'Single sign-on' })).toHaveTextContent('linked Mar 5, 2026');
  });

  it('offers Set a password, without a current one, when the account has none', async () => {
    vi.mocked(getAccountSecurity).mockResolvedValue(account({ password: { set: false, changedAt: null, mustChange: false } }));
    render(<SignInSecurityPage />);
    const password = await screen.findByRole('region', { name: 'Password' });
    expect(within(password).getByText('No password yet')).toBeInTheDocument();
    await userEvent.setup().click(within(password).getByRole('button', { name: 'Set a password' }));
    expect(screen.getByRole('dialog', { name: 'Set a password' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
  });

  it('with password off: hides the password section entirely', async () => {
    vi.mocked(getSignInMethods).mockResolvedValue(SSO_ONLY);
    render(<SignInSecurityPage />);
    await screen.findByRole('region', { name: 'Sessions' });
    expect(screen.queryByRole('region', { name: 'Password' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /password/i })).not.toBeInTheDocument();
  });

  it('lists the single sign-on providers that are on, linked or not', async () => {
    render(<SignInSecurityPage />);
    const sso = await screen.findByRole('region', { name: 'Single sign-on' });
    expect(within(sso).getByText('Google')).toBeInTheDocument();
    expect(within(sso).getByText('Linked')).toBeInTheDocument();
    expect(within(sso).getByText('Microsoft')).toBeInTheDocument();
    expect(within(sso).getByText('Not linked')).toBeInTheDocument();
    expect(within(sso).getByText(/It links the first time you sign in with a Microsoft account/)).toBeInTheDocument();
  });

  it('signs out everywhere else after confirmation', async () => {
    const user = userEvent.setup();
    render(<SignInSecurityPage />);
    const sessions = await screen.findByRole('region', { name: 'Sessions' });
    expect(within(sessions).getByText('Signed in on 3 devices')).toBeInTheDocument();
    expect(within(sessions).getByText('This browser, and 2 others')).toBeInTheDocument();
    await user.click(within(sessions).getByRole('button', { name: 'Sign out everywhere else' }));
    const confirm = await screen.findByRole('dialog', { name: 'Sign out everywhere else?' });
    await user.click(within(confirm).getByRole('button', { name: 'Sign out everywhere else' }));
    await waitFor(() => expect(signOutOtherSessions).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Signed out everywhere else')).toBeInTheDocument();
  });

  it('does nothing when the sign-out is cancelled', async () => {
    const user = userEvent.setup();
    render(<SignInSecurityPage />);
    const sessions = await screen.findByRole('region', { name: 'Sessions' });
    await user.click(within(sessions).getByRole('button', { name: 'Sign out everywhere else' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(signOutOtherSessions).not.toHaveBeenCalled();
  });

  it('disables the sign-out with one session', async () => {
    vi.mocked(getAccountSecurity).mockResolvedValue(account({ activeSessions: 1 }));
    render(<SignInSecurityPage />);
    const sessions = await screen.findByRole('region', { name: 'Sessions' });
    expect(within(sessions).getByText('Signed in on this device only')).toBeInTheDocument();
    expect(within(sessions).getByRole('button', { name: 'Sign out everywhere else' })).toBeDisabled();
  });

  it('shows a retryable error when the account cannot be read', async () => {
    vi.mocked(getAccountSecurity).mockRejectedValue(new Error('boom'));
    render(<SignInSecurityPage />);
    expect(await screen.findByText("Couldn't load your sign-in details.")).toBeInTheDocument();
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { render } from '../utils/test-utils';
import LoginPage from '../../pages/LoginPage';
import { ApiError } from '../../services/api';

// Email and password sign-in on the login page (epic #381, issue #390, mocks 01-03 and 11).

const google = { name: 'google', authUrl: '/api/auth/google' };
const microsoft = { name: 'microsoft', authUrl: '/api/auth/microsoft' };

function Where() {
  const l = useLocation();
  return <div data-testid="where">{`${l.pathname}${l.search}`}</div>;
}

function renderLogin(options: NonNullable<Parameters<typeof render>[1]>['wrapperOptions'] = {}) {
  return render(
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { wrapperOptions: { authenticated: false, route: '/login', ...options } },
  );
}

async function fillAndSubmit(email = 'maria.lopez@example.com', password = 'a-long-password') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  return user;
}

describe('LoginPage: sign-in methods per deployment', () => {
  beforeEach(() => sessionStorage.clear());

  it('password only: the form, no divider and no provider buttons', () => {
    renderLogin({ passwordEnabled: true, providers: [] });
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText('or continue with')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /continue with/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no authentication providers configured/i)).not.toBeInTheDocument();
  });

  it('both: the form, then "or continue with", then the provider buttons', () => {
    renderLogin({ passwordEnabled: true, providers: [google, microsoft] });
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByText('or continue with')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continue with microsoft/i })).toBeInTheDocument();
    // The form comes before the providers
    const form = screen.getByRole('form', { name: /sign in with email and password/i });
    const googleButton = screen.getByRole('button', { name: /continue with google/i });
    expect(form.compareDocumentPosition(googleButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('single sign-on only: as today, no form and no forgot link', () => {
    renderLogin({ passwordEnabled: false, providers: [google] });
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.queryByText(/forgot password/i)).not.toBeInTheDocument();
    expect(screen.getByText('Sign in with')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
  });
});

describe('LoginPage: the password form', () => {
  beforeEach(() => sessionStorage.clear());

  it('uses the right autocomplete values and a show toggle', async () => {
    const user = userEvent.setup();
    renderLogin({ passwordEnabled: true });
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'username');
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
  });

  it('links to the forgot password page', () => {
    renderLogin({ passwordEnabled: true });
    expect(screen.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute('href', '/forgot-password');
  });

  it('Enter in the password field submits', async () => {
    const loginWithPassword = vi.fn().mockResolvedValue({ passwordChangeRequired: false });
    const user = userEvent.setup();
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    await user.type(screen.getByLabelText('Email'), '  Maria.Lopez@example.com ');
    await user.type(screen.getByLabelText('Password'), 'a-long-password{Enter}');
    await waitFor(() => expect(loginWithPassword).toHaveBeenCalledWith('Maria.Lopez@example.com', 'a-long-password'));
  });

  it('does not send an empty form', async () => {
    const loginWithPassword = vi.fn();
    const user = userEvent.setup();
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(loginWithPassword).not.toHaveBeenCalled();
    expect(screen.getByText('Enter your email.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
  });

  it('401: one message for a wrong email or password', async () => {
    const loginWithPassword = vi.fn().mockRejectedValue(
      new ApiError('The email or password is not correct.', 401, 'INVALID_CREDENTIALS'),
    );
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent('The email or password is not correct.');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('423: the lockout banner with the wait rounded up to minutes, and Sign in disabled', async () => {
    const loginWithPassword = vi.fn().mockRejectedValue(
      new ApiError('Too many attempts.', 423, 'ACCOUNT_LOCKED', { retryAfterSeconds: 841 }),
    );
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    const user = await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again in 15 minutes, or ask an administrator.',
    );
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    // Single sign-on still works
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeEnabled();
    // Another email is another account: the button opens again
    await user.type(screen.getByLabelText('Email'), 'x');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('423: the button opens again when the wait is over', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const loginWithPassword = vi.fn().mockRejectedValue(
        new ApiError('Too many attempts.', 423, 'ACCOUNT_LOCKED', { retryAfterSeconds: 30 }),
      );
      renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.type(screen.getByLabelText('Email'), 'maria.lopez@example.com');
      await user.type(screen.getByLabelText('Password'), 'a-long-password');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 1 minute');
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('429: a try-later banner', async () => {
    const loginWithPassword = vi.fn().mockRejectedValue(new ApiError('Too many requests', 429, 'TOO_MANY_REQUESTS'));
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/wait a minute and try again/i);
  });

  it('400: names the field that does not validate', async () => {
    const message = 'Validation failed: email: String must contain at most 320 character(s)';
    const loginWithPassword = vi.fn().mockRejectedValue(new ApiError(message, 400, 'BAD_REQUEST'));
    renderLogin({ passwordEnabled: true, authOverrides: { loginWithPassword } });
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('shows the confirmation after a password change', () => {
    renderLogin({ passwordEnabled: true, route: '/login?passwordChanged=1' });
    expect(screen.getByText('Your password was changed. Sign in with the new one.')).toBeInTheDocument();
  });

  it('a successful sign-in continues to the return path', async () => {
    // The real context loads the user; here a signed-in render stands for it.
    sessionStorage.setItem('auth_return_url', '/ontologies/o-1');
    renderLogin({ passwordEnabled: true, authenticated: true });
    expect(await screen.findByTestId('where')).toHaveTextContent('/ontologies/o-1');
    expect(sessionStorage.getItem('auth_return_url')).toBeNull();
  });

  it('a user with a temporary password goes to the forced change, keeping the return path', async () => {
    sessionStorage.setItem('auth_return_url', '/ontologies/o-1');
    renderLogin({
      passwordEnabled: true,
      authenticated: true,
      user: {
        id: 'u-1', email: 'ana.jimenez@example.com', displayName: null, profileImageUrl: null,
        roles: [{ name: 'contributor' }], permissions: [], isActive: true, createdAt: '', passwordChangeRequired: true,
      },
    });
    expect(await screen.findByTestId('where')).toHaveTextContent('/change-password');
    expect(sessionStorage.getItem('auth_return_url')).toBe('/ontologies/o-1');
  });
});

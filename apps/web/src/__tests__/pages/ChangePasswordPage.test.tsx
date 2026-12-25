import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';
import { server } from '../mocks/server';
import { render, type MockUser } from '../utils/test-utils';
import ChangePasswordPage, { buildPasswordRules } from '../../pages/ChangePasswordPage';
import { ProtectedRoute } from '../../components/common/ProtectedRoute';
import { api, ApiError } from '../../services/api';
import { NETWORK_ERROR_MESSAGE, UNAVAILABLE_ERROR_MESSAGE } from '../../services/http';

// The forced change (epic #381, issue #390, mock 04).

const ana: MockUser = {
  id: 'u-ana', email: 'ana.jimenez@example.com', displayName: 'Ana Jiménez', profileImageUrl: null,
  roles: [{ name: 'contributor' }], permissions: [], isActive: true, createdAt: '', passwordChangeRequired: true,
};

function Where() {
  const l = useLocation();
  return <div data-testid="where">{`${l.pathname}${l.search}`}</div>;
}

function renderPage(overrides: Record<string, unknown> = {}, user: MockUser = ana) {
  return render(
    <Routes>
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { wrapperOptions: { route: '/change-password', user, passwordEnabled: true, authOverrides: overrides } },
  );
}

const ruleState = (id: string) => document.querySelector(`[data-rule="${id}"]`)?.getAttribute('data-state');

describe('buildPasswordRules', () => {
  const base = { email: 'ana.jimenez@example.com', minLength: 12, serverFailures: [] };

  it('checks length, email and match live; leaves "common" to the server', () => {
    const rules = buildPasswordRules({ ...base, newPassword: 'short', confirm: '' });
    expect(Object.fromEntries(rules.map((r) => [r.id, r.state]))).toEqual({
      length: 'unmet', common: 'pending', email: 'met', match: 'unmet',
    });
    const ok = buildPasswordRules({ ...base, newPassword: 'river-lantern-42', confirm: 'river-lantern-42' });
    expect(ok.map((r) => r.state)).toEqual(['met', 'pending', 'met', 'met']);
  });

  it('fails the email rule case-insensitively', () => {
    const rules = buildPasswordRules({ ...base, newPassword: 'Ana.Jimenez@Example.com', confirm: '' });
    expect(rules.find((r) => r.id === 'email')?.state).toBe('failed');
  });

  it('maps the server failures and the minimum it gives', () => {
    const rules = buildPasswordRules({ ...base, minLength: 16, newPassword: 'password1234', confirm: 'password1234', serverFailures: ['common', 'too_short'] });
    expect(rules[0]).toMatchObject({ label: 'At least 16 characters', state: 'failed' });
    expect(rules[1].state).toBe('failed');
  });

  it('flags a password over 128 characters', () => {
    const long = 'x'.repeat(129);
    expect(buildPasswordRules({ ...base, newPassword: long, confirm: long })[0]).toMatchObject({ label: 'At most 128 characters', state: 'failed' });
  });
});

describe('ChangePasswordPage', () => {
  beforeEach(() => {
    sessionStorage.clear();
    api.setAccessToken(null);
  });

  it('shows the signed-in email, the notice, new-password fields and Save disabled', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(screen.getByText('Signed in as ana.jimenez@example.com')).toBeInTheDocument();
    expect(screen.getByText(/an administrator set your password/i)).toBeInTheDocument();
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('updates the checklist live and enables Save when the rules are met', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('New password'), 'river-lantern-42');
    expect(ruleState('length')).toBe('met');
    expect(ruleState('match')).toBe('unmet');
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeDisabled();
    await user.type(screen.getByLabelText('Confirm password'), 'river-lantern-42');
    expect(ruleState('match')).toBe('met');
    expect(ruleState('common')).toBe('pending');
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeEnabled();
  });

  it('maps a PASSWORD_POLICY refusal to the checklist', async () => {
    server.use(
      http.post('*/api/auth/password/change', () =>
        HttpResponse.json(
          { code: 'PASSWORD_POLICY', message: 'Password is not allowed', details: { failures: ['common'], minLength: 14 } },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('New password'), 'passwordpassword');
    await user.type(screen.getByLabelText('Confirm password'), 'passwordpassword');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not meet the rules/i);
    expect(ruleState('common')).toBe('failed');
    expect(screen.getByText('At least 14 characters')).toBeInTheDocument();
    // Typing again clears the server verdict
    await user.type(screen.getByLabelText('New password'), 'x');
    expect(ruleState('common')).toBe('pending');
  });

  it('saves only the new password, refreshes the session and continues to the return path', async () => {
    let body: unknown;
    let refreshed = false;
    server.use(
      http.post('*/api/auth/password/change', async ({ request }) => {
        body = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
      http.post('*/api/auth/refresh', () => {
        refreshed = true;
        return HttpResponse.json({ data: { accessToken: 'token-without-pcr', expiresIn: 900 } });
      }),
    );
    sessionStorage.setItem('auth_return_url', '/ontologies/o-1');
    const refreshUser = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage({ refreshUser });
    await user.type(screen.getByLabelText('New password'), 'river-lantern-42');
    await user.type(screen.getByLabelText('Confirm password'), 'river-lantern-42');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/ontologies/o-1');
    expect(body).toEqual({ newPassword: 'river-lantern-42' });
    expect(refreshed).toBe(true);
    expect(api.getAccessToken()).toBe('token-without-pcr');
    expect(refreshUser).toHaveBeenCalled();
  });

  it('says the password may already be changed when the change got no answer (#815)', async () => {
    server.use(http.post('*/api/auth/password/change', () => HttpResponse.error()));
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('New password'), 'river-lantern-42');
    await user.type(screen.getByLabelText('Confirm password'), 'river-lantern-42');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${NETWORK_ERROR_MESSAGE} Your password may already be changed: sign out and try the new one first.`);
    expect(alert).not.toHaveTextContent('could not be changed');
  });

  it('signs out to the confirmation when the session cannot be refreshed', async () => {
    server.use(
      http.post('*/api/auth/password/change', () => new HttpResponse(null, { status: 204 })),
      http.post('*/api/auth/refresh', () => new HttpResponse(null, { status: 401 })),
    );
    const logout = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage({ logout });
    await user.type(screen.getByLabelText('New password'), 'river-lantern-42');
    await user.type(screen.getByLabelText('Confirm password'), 'river-lantern-42');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await waitFor(() => expect(logout).toHaveBeenCalledWith('/login?passwordChanged=1'));
  });

  it.each([
    ['the refresh finds no connection', 'refresh', NETWORK_ERROR_MESSAGE],
    ['the refresh is unavailable', 'refresh-503', UNAVAILABLE_ERROR_MESSAGE],
    ['the user cannot be loaded', 'user', NETWORK_ERROR_MESSAGE],
  ])('when %s after saving, Retry finishes without a second change (#815)', async (_name, failing, message) => {
    let down = true;
    let changes = 0;
    server.use(
      http.post('*/api/auth/password/change', () => {
        changes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post('*/api/auth/refresh', () => {
        if (down && failing === 'refresh') return HttpResponse.error();
        if (down && failing === 'refresh-503') return new HttpResponse(null, { status: 503 });
        return HttpResponse.json({ data: { accessToken: 'token-without-pcr' } });
      }),
    );
    const refreshUser = vi.fn(async () => {
      if (down && failing === 'user') throw new ApiError(NETWORK_ERROR_MESSAGE, 0, undefined, undefined, 'network');
    });
    const logout = vi.fn().mockResolvedValue(undefined);
    sessionStorage.setItem('auth_return_url', '/ontologies/o-1');
    const user = userEvent.setup();
    renderPage({ refreshUser, logout });
    await user.type(screen.getByLabelText('New password'), 'river-lantern-42');
    await user.type(screen.getByLabelText('Confirm password'), 'river-lantern-42');
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('heading', { name: 'Your password was changed' })).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();

    down = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/ontologies/o-1');
    expect(changes).toBe(1);
    expect(logout).not.toHaveBeenCalled();
  });

  it('Sign out signs out', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage({ logout });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(logout).toHaveBeenCalled();
  });

  it('a user without a temporary password is sent home', () => {
    renderPage({}, { ...ana, passwordChangeRequired: false });
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });
});

describe('ProtectedRoute: the forced change guard', () => {
  beforeEach(() => sessionStorage.clear());

  function renderGuarded(route: string, user: MockUser) {
    return render(
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route path="/change-password" element={<div>Forced change page</div>} />
          <Route path="/connections" element={<div>Connections page</div>} />
          <Route path="/" element={<div>Home page</div>} />
        </Route>
      </Routes>,
      { wrapperOptions: { route, user } },
    );
  }

  it('sends every protected page to the forced change and keeps the first one asked for', () => {
    renderGuarded('/connections?x=1', ana);
    expect(screen.getByText('Forced change page')).toBeInTheDocument();
    expect(screen.queryByText('Connections page')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('auth_return_url')).toBe('/connections?x=1');
  });

  it('lets a user without a temporary password through', () => {
    renderGuarded('/connections', { ...ana, passwordChangeRequired: false });
    expect(screen.getByText('Connections page')).toBeInTheDocument();
  });
});

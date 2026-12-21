// The sign-in return path (issue #95): only a same-origin path survives the
// round trip, in the utility and in every page that reads it.
import { describe, it, expect, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { render } from './test-utils';
import { ProtectedRoute } from '../../components/common/ProtectedRoute';
import {
  AUTH_RETURN_URL_KEY,
  peekReturnPath,
  safeReturnPath,
  storeReturnPath,
  takeReturnPath,
} from '../../utils/returnUrl';

describe('safeReturnPath', () => {
  it.each([
    '/',
    '/settings',
    '/oauth/consent?request=abc-123',
    '/agent/ch-1?x=1#top',
  ])('accepts the same-origin path %s', (path) => {
    expect(safeReturnPath(path)).toBe(path);
  });

  it.each([
    ['protocol-relative', '//evil.example/x'],
    ['backslash host', '/\\evil.example'],
    ['a backslash later', '/a\\b'],
    ['absolute https', 'https://evil.example/'],
    ['javascript', 'javascript:alert(1)'],
    ['relative', 'settings'],
    ['tab trick', '/\t/evil.example'],
    ['newline trick', '/\n/evil.example'],
    ['space', '/ /evil.example'],
    ['empty', ''],
  ])('refuses %s', (_name, path) => {
    expect(safeReturnPath(path)).toBeNull();
  });

  it('refuses a non-string and an over-long value', () => {
    expect(safeReturnPath(null)).toBeNull();
    expect(safeReturnPath(42)).toBeNull();
    expect(safeReturnPath('/' + 'a'.repeat(3000))).toBeNull();
  });
});

describe('store / peek / take', () => {
  beforeEach(() => sessionStorage.clear());

  it('stores a safe path and takes it once', () => {
    storeReturnPath('/oauth/consent?request=r1');
    expect(peekReturnPath()).toBe('/oauth/consent?request=r1');
    expect(takeReturnPath()).toBe('/oauth/consent?request=r1');
    expect(sessionStorage.getItem(AUTH_RETURN_URL_KEY)).toBeNull();
    expect(takeReturnPath()).toBe('/');
  });

  it('never stores an unsafe path', () => {
    storeReturnPath('//evil.example');
    expect(sessionStorage.getItem(AUTH_RETURN_URL_KEY)).toBeNull();
  });

  it('takes "/" for a tampered stored value, and clears it', () => {
    sessionStorage.setItem(AUTH_RETURN_URL_KEY, '//evil.example');
    expect(takeReturnPath()).toBe('/');
    expect(sessionStorage.getItem(AUTH_RETURN_URL_KEY)).toBeNull();
  });
});

describe('ProtectedRoute', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps the full path and query of a signed-out visit for after sign-in', async () => {
    render(
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route path="/oauth/consent" element={<div>consent</div>} />
        </Route>
        <Route path="/login" element={<div>login page</div>} />
      </Routes>,
      { wrapperOptions: { authenticated: false, route: '/oauth/consent?request=req-1' } },
    );
    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(sessionStorage.getItem(AUTH_RETURN_URL_KEY)).toBe('/oauth/consent?request=req-1');
  });

  it('stores nothing for a signed-in visitor', async () => {
    render(
      <Routes>
        <Route element={<ProtectedRoute />}>
          <Route path="/oauth/consent" element={<div>consent</div>} />
        </Route>
      </Routes>,
      { wrapperOptions: { authenticated: true, route: '/oauth/consent?request=req-1' } },
    );
    expect(await screen.findByText('consent')).toBeInTheDocument();
    expect(sessionStorage.getItem(AUTH_RETURN_URL_KEY)).toBeNull();
  });
});

describe('LoginPage return path', () => {
  it.each([
    [{ pathname: '/oauth/consent', search: '?request=r2' }, '/oauth/consent?request=r2'],
    [{ pathname: '//evil.example', search: '' }, '/'],
  ])('sends a signed-in visitor from %o to %s', async (from, expected) => {
    const { render: rtlRender } = await import('@testing-library/react');
    const { MemoryRouter, useLocation } = await import('react-router-dom');
    const { AuthContext } = await import('../../contexts/AuthContext');
    const { default: LoginPage } = await import('../../pages/LoginPage');
    function Where() {
      const l = useLocation();
      return <div data-testid="where">{`${l.pathname}${l.search}`}</div>;
    }
    rtlRender(
      <AuthContext.Provider
        value={{ user: { id: 'u' } as never, isLoading: false, isAuthenticated: true, providers: [], passwordEnabled: false, providersLoaded: true, passwordChangeRequired: false, login: () => {}, loginWithPassword: async () => ({ passwordChangeRequired: false }), logout: async () => {}, refreshUser: async () => {} }}
      >
        <MemoryRouter initialEntries={[{ pathname: '/login', state: { from } }]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByTestId('where')).toHaveTextContent(expected);
  });
});

describe('leavePage', () => {
  it('refuses a script or data URL', async () => {
    const { leavePage } = await import('../../utils/leavePage');
    expect(leavePage('javascript:alert(1)')).toBe(false);
    expect(leavePage(' JavaScript:alert(1)')).toBe(false);
    expect(leavePage('data:text/html,hi')).toBe(false);
  });
});

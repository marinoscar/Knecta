import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { server } from '../mocks/server';
import { AuthProvider, useAuth } from '../../contexts/AuthContext';
import { api, ApiError } from '../../services/api';

// Password sign-in in the auth context (epic #381, issue #390).

function wrapper({ children }: { children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={['/login']}>
      <AuthProvider>{children}</AuthProvider>
    </MemoryRouter>
  );
}

const signedOut = [
  http.post('*/api/auth/refresh', () => new HttpResponse(null, { status: 401 })),
];

describe('AuthContext: password sign-in', () => {
  beforeEach(() => {
    sessionStorage.clear();
    api.setAccessToken(null);
  });

  it('reads the password switch from GET /api/auth/providers', async () => {
    server.use(
      ...signedOut,
      http.get('*/api/auth/providers', () =>
        HttpResponse.json({ data: { providers: [], password: { enabled: true } } }),
      ),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.providersLoaded).toBe(true));
    expect(result.current.passwordEnabled).toBe(true);
    expect(result.current.providers).toEqual([]);
  });

  it('refreshProviders re-reads the switch without a reload (#477)', async () => {
    let enabled = false;
    server.use(
      ...signedOut,
      http.get('*/api/auth/providers', () =>
        HttpResponse.json({ data: { providers: [{ name: 'google', enabled: true }], password: { enabled } } }),
      ),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.providersLoaded).toBe(true));
    expect(result.current.passwordEnabled).toBe(false);
    enabled = true;
    await act(async () => {
      await result.current.refreshProviders();
    });
    expect(result.current.passwordEnabled).toBe(true);
  });

  it('treats an older API without the password block as password off', async () => {
    server.use(...signedOut);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.providersLoaded).toBe(true));
    expect(result.current.passwordEnabled).toBe(false);
    expect(result.current.providers.length).toBeGreaterThan(0);
  });

  it('stores the access token in memory and loads the user', async () => {
    let body: unknown;
    let sentAuth: string | null = 'unset';
    server.use(
      ...signedOut,
      http.post('*/api/auth/login', async ({ request }) => {
        body = await request.json();
        sentAuth = request.headers.get('authorization');
        return HttpResponse.json({ data: { accessToken: 'pw-token', expiresIn: 900, passwordChangeRequired: true } });
      }),
      http.get('*/api/auth/me', ({ request }) =>
        request.headers.get('authorization') === 'Bearer pw-token'
          ? HttpResponse.json({ data: { id: 'u-1', email: 'ana.jimenez@example.com', roles: [], permissions: [], passwordChangeRequired: true } })
          : new HttpResponse(null, { status: 401 }),
      ),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let outcome: { passwordChangeRequired: boolean } | undefined;
    await act(async () => {
      outcome = await result.current.loginWithPassword('ana.jimenez@example.com', 'temporary-pass-1');
    });
    expect(body).toEqual({ email: 'ana.jimenez@example.com', password: 'temporary-pass-1' });
    expect(sentAuth).toBeNull();
    expect(outcome).toEqual({ passwordChangeRequired: true });
    expect(api.getAccessToken()).toBe('pw-token');
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.passwordChangeRequired).toBe(true);
  });

  it('throws the refusal and stays signed out', async () => {
    server.use(
      ...signedOut,
      http.post('*/api/auth/login', () =>
        HttpResponse.json(
          { code: 'ACCOUNT_LOCKED', message: 'Too many attempts.', details: { retryAfterSeconds: 900 } },
          { status: 423 },
        ),
      ),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    let caught: unknown;
    await act(async () => {
      try {
        await result.current.loginWithPassword('maria.lopez@example.com', 'wrong');
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(423);
    expect((caught as ApiError).details).toEqual({ retryAfterSeconds: 900 });
    expect(result.current.isAuthenticated).toBe(false);
    expect(api.getAccessToken()).toBeNull();
  });
});

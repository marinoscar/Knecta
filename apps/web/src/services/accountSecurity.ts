// API calls of the signed-in person's own sign-in and security (epic #381,
// issue #391): the methods the deployment offers, their own password and
// linked accounts, and their sessions.
import { api, ApiError } from './api';
import type { AccountSecurity, AuthProvidersResponse, ChangePasswordBody, SignInMethods, SsoProvider } from '../types/account-security';

const SSO: readonly SsoProvider[] = ['google', 'microsoft'];

/** The answer codes of `POST /api/auth/password/change` that are about the request, not an expired session. */
export const CHANGE_PASSWORD_CODES = ['INVALID_CURRENT_PASSWORD', 'REAUTH_REQUIRED'] as const;

/** The sign-in methods switched on, from the public `GET /api/auth/providers`. */
export async function getSignInMethods(): Promise<SignInMethods> {
  const data = await api.get<AuthProvidersResponse>('/auth/providers', { skipAuth: true });
  const sso = (data.providers ?? [])
    .filter((p) => p.enabled !== false)
    .map((p) => p.name.toLowerCase())
    .filter((name): name is SsoProvider => (SSO as readonly string[]).includes(name));
  return { password: data.password?.enabled === true, sso };
}

/** The signed-in person's sign-in and security fields, from `GET /api/auth/me`. */
export async function getAccountSecurity(): Promise<AccountSecurity> {
  const me = await api.get<Partial<AccountSecurity> & { email: string; displayName?: string | null }>('/auth/me');
  return {
    email: me.email,
    displayName: me.displayName ?? null,
    signInMethods: me.signInMethods ?? [],
    password: me.password ?? { set: false, changedAt: null, mustChange: false },
    activeSessions: me.activeSessions ?? 1,
    passwordChangeRequired: me.passwordChangeRequired ?? false,
  };
}

/**
 * Change (or set the first) password. The request is sent once: a 401 that
 * answers the request itself (wrong current password, sign in again) is thrown
 * as is, so a password is never re-sent. Only a 401 without one of those codes
 * (an expired access token) refreshes the session and tries once more.
 */
export async function changePassword(body: ChangePasswordBody): Promise<void> {
  const send = () =>
    api.post<void>('/auth/password/change', body, {
      skipAuth: true,
      headers: api.getAccessToken() ? { Authorization: `Bearer ${api.getAccessToken()}` } : {},
    });
  try {
    await send();
  } catch (err) {
    const expired =
      err instanceof ApiError && err.status === 401 && !(CHANGE_PASSWORD_CODES as readonly string[]).includes(err.code ?? '');
    if (!expired || !(await api.refreshToken())) throw err;
    await send();
  }
}

/** Sign out every other session of the signed-in person (this one stays). */
export function signOutOtherSessions(): Promise<void> {
  return api.post<void>('/auth/logout-others');
}

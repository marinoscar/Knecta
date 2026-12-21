// API calls of email and password sign-in (epic #381). The refresh cookie is
// set and read by the server; the access token stays in memory (`api`).

import { api, ApiError } from './api';
import type {
  AccountLockedDetails,
  PasswordChangeRequest,
  PasswordLoginRequest,
  PasswordLoginResponse,
  PasswordPolicyDetails,
} from '../types/password-auth';

/** `POST /api/auth/login`. Public: no bearer token is sent. */
export function loginWithPassword(body: PasswordLoginRequest): Promise<PasswordLoginResponse> {
  return api.post<PasswordLoginResponse>('/auth/login', body, { skipAuth: true });
}

/** `POST /api/auth/password/change` (204). */
export function changePassword(body: PasswordChangeRequest): Promise<void> {
  return api.post<void>('/auth/password/change', body);
}

/** The `PASSWORD_POLICY` details of an error, or `null`. */
export function passwordPolicyDetails(err: unknown): PasswordPolicyDetails | null {
  if (!(err instanceof ApiError) || err.code !== 'PASSWORD_POLICY') return null;
  const details = (err.details ?? {}) as Partial<PasswordPolicyDetails>;
  return {
    failures: Array.isArray(details.failures) ? details.failures : [],
    minLength: typeof details.minLength === 'number' ? details.minLength : undefined,
  };
}

/** Seconds until a locked account opens again (423 `ACCOUNT_LOCKED`), or `null`. */
export function lockedRetryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 423) return null;
  const details = (err.details ?? {}) as AccountLockedDetails;
  return typeof details.retryAfterSeconds === 'number' && details.retryAfterSeconds > 0
    ? details.retryAfterSeconds
    : 15 * 60;
}

/** The lockout wait in whole minutes, rounded up, at least 1. */
export function lockoutMinutes(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

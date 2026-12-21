// Email and password sign-in (epic #381). Kept apart from `types/index.ts` so
// the sign-in pages and the settings pages can grow without colliding.

import type { User } from './index';

/** `password` block of `GET /api/auth/providers`; absent on an older API. */
export interface PasswordMethodInfo {
  enabled: boolean;
}

/** `GET /api/auth/providers` with the password switch. */
export interface AuthProvidersResponse {
  providers: { name: string; authUrl?: string; enabled?: boolean }[];
  password?: PasswordMethodInfo;
}

/** `POST /api/auth/login` body. */
export interface PasswordLoginRequest {
  email: string;
  password: string;
}

/** `POST /api/auth/login` 200 body (unwrapped). */
export interface PasswordLoginResponse {
  accessToken: string;
  expiresIn: number;
  passwordChangeRequired: boolean;
}

/** `POST /api/auth/password/change` body. */
export interface PasswordChangeRequest {
  currentPassword?: string;
  newPassword: string;
}

/** A reason `PASSWORD_POLICY` gives for refusing a password. */
export type PasswordPolicyFailure = 'too_short' | 'too_long' | 'common' | 'same_as_email';

/** `details` of a 400 `PASSWORD_POLICY`. */
export interface PasswordPolicyDetails {
  failures: PasswordPolicyFailure[];
  minLength?: number;
}

/** `details` of a 423 `ACCOUNT_LOCKED`. */
export interface AccountLockedDetails {
  retryAfterSeconds?: number;
}

/** The fields `GET /api/auth/me` adds for password sign-in (all optional on an older API). */
export interface PasswordAwareUserFields {
  passwordChangeRequired?: boolean;
  password?: { set: boolean; changedAt: string | null; mustChange: boolean };
}

export type PasswordAwareUser = User & PasswordAwareUserFields;

/** The password policy defaults (`auth.password` system settings). */
export const DEFAULT_PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

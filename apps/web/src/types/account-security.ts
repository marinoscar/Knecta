// Types of email and password sign-in (epic #381, issue #391): the sign-in
// methods a deployment offers, the signed-in person's own sign-in and
// security, the administrator's password actions and the Authentication page.
// Shapes follow the epic's API contract. No type here ever holds a hash.

/** A single sign-on provider Knecta supports. */
export type SsoProvider = 'google' | 'microsoft';

/** A way into an account, as `GET /api/users` lists it. */
export type UserSignInMethod = SsoProvider | 'local';

/** `GET /api/auth/providers` (public). `password` is absent on an API older than epic #381. */
export interface AuthProvidersResponse {
  providers: Array<{ name: string; enabled?: boolean; authUrl?: string }>;
  password?: { enabled: boolean };
}

/** The sign-in methods this deployment has switched on. */
export interface SignInMethods {
  password: boolean;
  /** The single sign-on providers that are on, in the API's order. */
  sso: SsoProvider[];
}

/** One linked single sign-on account of the signed-in person. */
export interface LinkedSignInMethod {
  provider: string;
  email: string | null;
  linkedAt: string | null;
}

/** The sign-in and security fields of `GET /api/auth/me`. */
export interface AccountSecurity {
  email: string;
  displayName: string | null;
  signInMethods: LinkedSignInMethod[];
  password: { set: boolean; changedAt: string | null; mustChange: boolean };
  activeSessions: number;
  passwordChangeRequired: boolean;
}

/** `POST /api/auth/password/change`. `currentPassword` is left out when no password is set yet. */
export interface ChangePasswordBody {
  currentPassword?: string;
  newPassword: string;
}

/** Why the password policy refused a password (`details.failures` of a 400 `PASSWORD_POLICY`). */
export type PasswordPolicyFailure = 'too_short' | 'too_long' | 'common' | 'same_as_email';

export interface PasswordPolicyErrorDetails {
  failures: PasswordPolicyFailure[];
  minLength: number;
}

/** System settings block `auth.password` (#389). */
export interface PasswordPolicySettings {
  minLength: number;
  blockCommon: boolean;
  lockoutThreshold: number;
  lockoutMinutes: number;
}

export const PASSWORD_POLICY_DEFAULTS: PasswordPolicySettings = {
  minLength: 12,
  blockCommon: true,
  lockoutThreshold: 5,
  lockoutMinutes: 15,
};

/** The bounds the API's schema enforces on `auth.password`. */
export const PASSWORD_POLICY_BOUNDS = {
  minLength: { min: 8, max: 128 },
  lockoutThreshold: { min: 3, max: 20 },
  lockoutMinutes: { min: 1, max: 1440 },
} as const;

/** The longest password the policy accepts. */
export const PASSWORD_MAX_LENGTH = 128;

/** A role an administrator can give a new user. */
export type AssignableRole = 'admin' | 'contributor' | 'viewer';

/** `POST /api/users`: a user who signs in with email and password. */
export interface CreatePasswordUserBody {
  email: string;
  role: AssignableRole;
  password: string;
  mustChange: boolean;
}

/** `POST /api/users/invitations`: a single sign-on user, allowlisted with a role. */
export interface InviteUserBody {
  email: string;
  role: AssignableRole;
}

export interface InviteUserResponse {
  id: string;
  email: string;
  role: string;
  status: 'invited';
}

/** `methods.password` of `GET /api/admin/auth-status` (#477). */
export interface PasswordMethodStatus {
  enabled: boolean;
  setting: boolean;
  forced: boolean;
  canSwitch: boolean;
}

/** `PUT /api/admin/auth/password-sign-in` 200 body (unwrapped). */
export interface PasswordSignInSwitchResult {
  enabled: boolean;
  effective: boolean;
  forced: boolean;
}

/** `GET /api/admin/auth-status` (`system_settings:read`). */
export interface AdminAuthStatus {
  methods: {
    /**
     * `enabled` is the effective state; `setting` the stored switch
     * (`auth.password.enabled`); `forced` means no single sign-on provider is
     * configured, so it stays on; `canSwitch` means the caller is the super
     * administrator and may change it (`PUT /api/admin/auth/password-sign-in`).
     */
    password: PasswordMethodStatus;
    google: { enabled: boolean; variable: string };
    microsoft: { enabled: boolean; variable: string };
  };
  users: {
    total: number;
    withPassword: number;
    withSso: number;
    locked: number;
    mustChange: number;
    /** Users with a password and no single sign-on identity (#477). */
    passwordOnly: number;
  };
  initialAdmin: {
    email: string | null;
    method: 'sso' | 'password';
    state: 'not_created' | 'temporary_password' | 'set_up';
  };
}

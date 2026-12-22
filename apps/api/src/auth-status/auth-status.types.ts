/** One sign-in method and the environment variable(s) that switch it on. */
export interface AuthMethodStatus {
  enabled: boolean;
  variable: string;
}

/**
 * Email and password sign-in (#477): a system setting, not a variable.
 * `enabled` is the effective state (setting on, or forced on because no
 * single sign-on provider is configured); `canSwitch` is true only for the
 * super administrator.
 */
export interface PasswordMethodStatus {
  enabled: boolean;
  setting: boolean;
  forced: boolean;
  canSwitch: boolean;
}

export type InitialAdminState = 'not_created' | 'temporary_password' | 'set_up';

/** `GET /api/admin/auth-status` (AUTH.10). Counts and switches only: never a password or a hash. */
export interface AuthStatus {
  methods: {
    password: PasswordMethodStatus;
    google: AuthMethodStatus;
    microsoft: AuthMethodStatus;
  };
  users: {
    total: number;
    withPassword: number;
    withSso: number;
    locked: number;
    mustChange: number;
    /** Users with a password and no single sign-on identity. */
    passwordOnly: number;
  };
  initialAdmin: {
    email: string | null;
    method: 'sso' | 'password';
    state: InitialAdminState;
  };
}

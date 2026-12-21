/** One sign-in method and the environment variable(s) that switch it on. */
export interface AuthMethodStatus {
  enabled: boolean;
  variable: string;
}

export type InitialAdminState = 'not_created' | 'temporary_password' | 'set_up';

/** `GET /api/admin/auth-status` (AUTH.10). Counts and switches only: never a password or a hash. */
export interface AuthStatus {
  methods: {
    password: AuthMethodStatus;
    google: AuthMethodStatus;
    microsoft: AuthMethodStatus;
  };
  users: {
    total: number;
    withPassword: number;
    withSso: number;
    locked: number;
    mustChange: number;
  };
  initialAdmin: {
    email: string | null;
    method: 'sso' | 'password';
    state: InitialAdminState;
  };
}

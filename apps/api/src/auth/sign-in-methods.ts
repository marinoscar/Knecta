/**
 * Sign-in methods (epic #381, AUTH.2).
 *
 * Every method is optional: Google and Microsoft are on when both their client
 * id and secret are set, the password method when `AUTH_PASSWORD_ENABLED` is
 * true. The API refuses to start when none is on.
 *
 * Pure functions over a config reader so the start-up check, the module
 * factories, the OAuth guards and the providers route agree on one rule.
 */

/** Anything with a `get(key)` such as `ConfigService`. */
export interface SignInConfigReader {
  get<T = unknown>(key: string): T | undefined;
}

export type OAuthProviderName = 'google' | 'microsoft';

export interface EnabledSignInMethods {
  google: boolean;
  microsoft: boolean;
  password: boolean;
}

export const NO_SIGN_IN_METHOD_MESSAGE =
  'No sign-in method is switched on. Set AUTH_PASSWORD_ENABLED=true, or GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.';

/** OAuth providers in the order the providers route lists them. */
export const OAUTH_PROVIDERS: ReadonlyArray<{
  name: OAuthProviderName;
  clientIdKey: string;
  secretKey: string;
}> = [
  { name: 'google', clientIdKey: 'google.clientId', secretKey: 'google.clientSecret' },
  { name: 'microsoft', clientIdKey: 'microsoft.clientId', secretKey: 'microsoft.clientSecret' },
];

/** True when both the client id and the secret of the provider are set. */
export function isOAuthProviderEnabled(
  config: SignInConfigReader,
  name: OAuthProviderName,
): boolean {
  const provider = OAUTH_PROVIDERS.find((p) => p.name === name);
  if (!provider) return false;
  return Boolean(
    config.get<string>(provider.clientIdKey) && config.get<string>(provider.secretKey),
  );
}

/** Parses `AUTH_PASSWORD_ENABLED`: only "true" or "1" (any case, trimmed) switch it on. */
export function parsePasswordEnabled(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v === 'true' || v === '1';
}

export function isPasswordSignInEnabled(config: SignInConfigReader): boolean {
  return config.get<boolean>('auth.password.enabled') === true;
}

export function getEnabledSignInMethods(config: SignInConfigReader): EnabledSignInMethods {
  return {
    google: isOAuthProviderEnabled(config, 'google'),
    microsoft: isOAuthProviderEnabled(config, 'microsoft'),
    password: isPasswordSignInEnabled(config),
  };
}

/** Throws with {@link NO_SIGN_IN_METHOD_MESSAGE} when no method is on. */
export function assertSignInMethodConfigured(methods: EnabledSignInMethods): void {
  if (!methods.google && !methods.microsoft && !methods.password) {
    throw new Error(NO_SIGN_IN_METHOD_MESSAGE);
  }
}

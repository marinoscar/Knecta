/**
 * Sign-in methods (epic #381, AUTH.2).
 *
 * Google and Microsoft are on when both their client id and secret are set
 * (environment variables). Email and password sign-in is a system setting
 * switched by the first administrator (#477, `PasswordSignInService`), and is
 * forced on when no single sign-on provider is configured.
 *
 * Pure functions over a config reader so the module factories, the OAuth
 * guards and the providers route agree on one rule.
 */

/** Anything with a `get(key)` such as `ConfigService`. */
export interface SignInConfigReader {
  get<T = unknown>(key: string): T | undefined;
}

export type OAuthProviderName = 'google' | 'microsoft';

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

/** True when Google or Microsoft single sign-on is configured. */
export function isAnySsoProviderEnabled(config: SignInConfigReader): boolean {
  return OAUTH_PROVIDERS.some((p) => isOAuthProviderEnabled(config, p.name));
}

/**
 * Email and password sign-in is forced on when no single sign-on provider is
 * configured (#477): otherwise nobody could ever sign in.
 */
export function isPasswordSignInForced(config: SignInConfigReader): boolean {
  return !isAnySsoProviderEnabled(config);
}

/** The retired variable (#477): read only to warn that it is ignored. */
export const LEGACY_PASSWORD_VARIABLE = 'AUTH_PASSWORD_ENABLED';

export const LEGACY_PASSWORD_VARIABLE_WARNING =
  'AUTH_PASSWORD_ENABLED is set but no longer read: email and password sign-in is switched in ' +
  'Administration → Authentication by the first administrator. Remove it from the environment.';

/** The start-up warning when the retired variable is set, else null. */
export function legacyPasswordVariableWarning(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const value = env[LEGACY_PASSWORD_VARIABLE];
  return value !== undefined && value.trim() !== '' ? LEGACY_PASSWORD_VARIABLE_WARNING : null;
}

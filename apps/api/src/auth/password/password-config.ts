import { ConfigService } from '@nestjs/config';

/**
 * Reads the sign-in switches that `config/configuration.ts` exposes (AUTH.2):
 * `auth.password.enabled`, `auth.initialAdmin.method` and
 * `auth.initialAdmin.password`. Missing keys mean "as today": password
 * sign-in off and `INITIAL_ADMIN_AUTH=sso`.
 */
export function isPasswordSignInEnabled(config: ConfigService): boolean {
  const value = config.get<unknown>('auth.password.enabled');
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return ['true', '1'].includes(value.trim().toLowerCase());
  return false;
}

/** The raw INITIAL_ADMIN_AUTH value, trimmed and lower case ('sso' when unset). */
export function initialAdminMethod(config: ConfigService): string {
  const value = config.get<unknown>('auth.initialAdmin.method');
  if (typeof value !== 'string' || value.trim() === '') return 'sso';
  return value.trim().toLowerCase();
}

/** INITIAL_ADMIN_PASSWORD, or undefined when unset or empty. Never logged. */
export function initialAdminPassword(config: ConfigService): string | undefined {
  const value = config.get<unknown>('auth.initialAdmin.password');
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** INITIAL_ADMIN_EMAIL in lower case, or undefined. */
export function initialAdminEmail(config: ConfigService): string | undefined {
  const value =
    config.get<string>('INITIAL_ADMIN_EMAIL') ?? config.get<string>('initialAdminEmail');
  return value && value.trim() ? value.trim().toLowerCase() : undefined;
}

/** True when Google or Microsoft single sign-on is configured. */
export function isAnySsoProviderEnabled(config: ConfigService): boolean {
  const on = (id: string, secret: string) => !!config.get<string>(id) && !!config.get<string>(secret);
  return (
    on('google.clientId', 'google.clientSecret') ||
    on('microsoft.clientId', 'microsoft.clientSecret')
  );
}

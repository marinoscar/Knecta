import { ConfigService } from '@nestjs/config';
import { isAnySsoProviderEnabled } from '../sign-in-methods';

// One rule for "is single sign-on configured", re-exported for the password module.
export { isAnySsoProviderEnabled };

/**
 * Reads the first-administrator variables that `config/configuration.ts`
 * exposes (AUTH.2): `auth.initialAdmin.method` and
 * `auth.initialAdmin.password`. A missing method means `INITIAL_ADMIN_AUTH=sso`.
 * The password sign-in switch is a system setting (#477, PasswordSignInService).
 */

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

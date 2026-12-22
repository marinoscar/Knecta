import { ROLES } from '../common/constants/roles.constants';
import { SignInConfigReader } from './sign-in-methods';

/** Error code of a request only the super administrator may make (#477). */
export const SUPER_ADMIN_REQUIRED = 'SUPER_ADMIN_REQUIRED';

/** INITIAL_ADMIN_EMAIL trimmed and in lower case, or undefined when unset. */
export function superAdminEmail(config: SignInConfigReader): string | undefined {
  const value =
    config.get<string>('INITIAL_ADMIN_EMAIL') ?? config.get<string>('initialAdminEmail');
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : undefined;
}

/**
 * The super administrator (#477): the active user whose email equals
 * INITIAL_ADMIN_EMAIL (case-insensitive) and who holds the Admin role. With
 * INITIAL_ADMIN_EMAIL unset nobody is.
 */
export function isSuperAdmin(
  user: { email: string; isActive: boolean; roles: ReadonlyArray<string | { name: string }> },
  config: SignInConfigReader,
): boolean {
  const email = superAdminEmail(config);
  if (!email || !user.isActive) return false;
  if (user.email.trim().toLowerCase() !== email) return false;
  return user.roles.some((r) => (typeof r === 'string' ? r : r.name) === ROLES.ADMIN);
}

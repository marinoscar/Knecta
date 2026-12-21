import { BadRequestException, Injectable } from '@nestjs/common';
import { PasswordSettingsService } from './password-settings.service';
import { PasswordSettings } from '../../common/schemas/settings.schema';
import { COMMON_PASSWORDS_TEXT } from './data/common-passwords';

/** The hard maximum, whatever the settings say (epic #381 section 3.4). */
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordPolicyFailure =
  | 'too_short'
  | 'too_long'
  | 'common'
  | 'same_as_email'
  /** The new password equals the current one (change route only, AUTH.6). */
  | 'same_as_current';

export interface PasswordPolicyResult {
  ok: boolean;
  failures: PasswordPolicyFailure[];
  minLength: number;
}

let commonPasswords: Set<string> | null = null;

/** The bundled common-password list (lower case), built once on first use. */
export function isCommonPassword(password: string): boolean {
  if (!commonPasswords) {
    commonPasswords = new Set(COMMON_PASSWORDS_TEXT.split('\n'));
  }
  return commonPasswords.has(password.toLowerCase());
}

/**
 * Pure policy check (NIST SP 800-63B): length from settings, at most 128,
 * not on the common-password list when `blockCommon`, not equal to the
 * email. No composition rules. Length counts Unicode code points.
 */
export function checkPasswordPolicy(
  password: string,
  settings: Pick<PasswordSettings, 'minLength' | 'blockCommon'>,
  email?: string | null,
): PasswordPolicyResult {
  const failures: PasswordPolicyFailure[] = [];
  const length = [...password].length;
  if (length < settings.minLength) failures.push('too_short');
  if (length > PASSWORD_MAX_LENGTH) failures.push('too_long');
  if (settings.blockCommon && isCommonPassword(password)) failures.push('common');
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) {
    failures.push('same_as_email');
  }
  return { ok: failures.length === 0, failures, minLength: settings.minLength };
}

/**
 * The password policy with the current `auth.password` settings. Applies to
 * every password that is set: by an administrator, by the user, or by the
 * first-administrator bootstrap.
 */
@Injectable()
export class PasswordPolicy {
  constructor(private readonly settings: PasswordSettingsService) {}

  async check(password: string, email?: string | null): Promise<PasswordPolicyResult> {
    return checkPasswordPolicy(password, await this.settings.get(), email);
  }

  /** Throws 400 PASSWORD_POLICY with `details.failures` when it fails. */
  async assert(password: string, email?: string | null): Promise<void> {
    const result = await this.check(password, email);
    if (!result.ok) throw passwordPolicyException(result);
  }
}

/** The 400 PASSWORD_POLICY answer, with `details.failures` and `minLength`. */
export function passwordPolicyException(result: PasswordPolicyResult): BadRequestException {
  return new BadRequestException({
    code: 'PASSWORD_POLICY',
    message: describePolicyFailures(result),
    details: { failures: result.failures, minLength: result.minLength },
  });
}

/** One readable sentence for the failures (never contains the password). */
export function describePolicyFailures(result: PasswordPolicyResult): string {
  const parts: string[] = [];
  for (const f of result.failures) {
    if (f === 'too_short') parts.push(`use at least ${result.minLength} characters`);
    if (f === 'too_long') parts.push(`use at most ${PASSWORD_MAX_LENGTH} characters`);
    if (f === 'common') parts.push('choose a password that is not a common one');
    if (f === 'same_as_email') parts.push('do not use the email address');
    if (f === 'same_as_current') parts.push('choose a password different from the current one');
  }
  return parts.length
    ? `The password does not meet the policy: ${parts.join('; ')}.`
    : 'The password meets the policy.';
}

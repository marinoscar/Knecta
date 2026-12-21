// The live password checklist (epic #381): the policy's rules as the browser
// can see them. The server is the authority: the common-password list lives
// only there, so that rule reads "checked when you save" until the server
// refuses a password, and then it is marked for that exact value.
import {
  PASSWORD_MAX_LENGTH,
  type PasswordPolicyErrorDetails,
  type PasswordPolicyFailure,
} from '../../types/account-security';
import { ApiError } from '../../services/api';

export type CheckState = 'met' | 'unmet' | 'unknown';

export interface PasswordCheck {
  key: 'length' | 'max' | 'common' | 'email' | 'match';
  label: string;
  state: CheckState;
}

export interface PasswordCheckInput {
  password: string;
  minLength: number;
  /** The account's email: a password equal to it is refused. */
  email?: string;
  /** The confirmation entry, when the form has one. */
  confirm?: string;
  /** What the server said about `password` (a 400 `PASSWORD_POLICY` for this exact value). */
  serverFailures?: PasswordPolicyFailure[];
}

export function passwordChecks({ password, minLength, email, confirm, serverFailures = [] }: PasswordCheckInput): PasswordCheck[] {
  const empty = password.length === 0;
  const checks: PasswordCheck[] = [
    { key: 'length', label: `At least ${minLength} characters`, state: !empty && password.length >= minLength ? 'met' : 'unmet' },
  ];
  if (password.length > PASSWORD_MAX_LENGTH) {
    checks.push({ key: 'max', label: `At most ${PASSWORD_MAX_LENGTH} characters`, state: 'unmet' });
  }
  checks.push({
    key: 'common',
    label: 'Not a commonly used password',
    state: serverFailures.includes('common') ? 'unmet' : 'unknown',
  });
  const sameAsEmail = email !== undefined && !empty && password.trim().toLowerCase() === email.trim().toLowerCase();
  if (sameAsEmail || serverFailures.includes('same_as_email')) {
    checks.push({ key: 'email', label: 'Not the same as the email', state: 'unmet' });
  }
  if (confirm !== undefined) {
    checks.push({ key: 'match', label: 'Both entries match', state: !empty && confirm === password ? 'met' : 'unmet' });
  }
  return checks;
}

/** True when no rule the browser can check is broken (the server still decides). */
export function passwordAcceptable(checks: PasswordCheck[]): boolean {
  return checks.every((c) => c.state !== 'unmet');
}

/** A rough strength from 0 to 4: length against the minimum, and the mix of characters. */
export function passwordStrength(password: string, minLength: number): number {
  if (!password) return 0;
  let score = password.length >= minLength ? 2 : password.length >= minLength / 2 ? 1 : 0;
  if (password.length >= minLength + 4) score += 1;
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (kinds >= 3) score += 1;
  return Math.max(1, Math.min(4, score));
}

/** The details of a 400 `PASSWORD_POLICY`, or null for any other error. */
export function policyFailure(err: unknown): PasswordPolicyErrorDetails | null {
  if (!(err instanceof ApiError) || err.code !== 'PASSWORD_POLICY') return null;
  const details = (err.details ?? {}) as Partial<PasswordPolicyErrorDetails>;
  return { failures: Array.isArray(details.failures) ? details.failures : [], minLength: typeof details.minLength === 'number' ? details.minLength : 12 };
}

const FAILURE_TEXT: Record<PasswordPolicyFailure, (minLength: number) => string> = {
  too_short: (n) => `use at least ${n} characters`,
  too_long: () => `use at most ${PASSWORD_MAX_LENGTH} characters`,
  common: () => 'choose one that is not commonly used',
  same_as_email: () => 'choose one that is not the email',
};

/** One sentence for a policy refusal: "This password is not allowed: use at least 12 characters." */
export function policyMessage(details: PasswordPolicyErrorDetails): string {
  const parts = details.failures.map((f) => FAILURE_TEXT[f]?.(details.minLength)).filter(Boolean);
  return parts.length ? `This password is not allowed: ${parts.join('; ')}.` : 'This password is not allowed.';
}

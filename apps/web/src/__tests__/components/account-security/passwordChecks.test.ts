// The live password checklist (issue #391): what the browser can check, and the server's word.
import { describe, expect, it } from 'vitest';

import {
  passwordAcceptable,
  passwordChecks,
  passwordStrength,
  policyFailure,
  policyMessage,
} from '../../../components/account-security/passwordChecks';
import { ApiError } from '../../../services/api';

const state = (checks: ReturnType<typeof passwordChecks>, key: string) => checks.find((c) => c.key === key)?.state;

describe('passwordChecks', () => {
  it('meets the length rule from the minimum and leaves the common list to the server', () => {
    const short = passwordChecks({ password: 'short', minLength: 12 });
    expect(state(short, 'length')).toBe('unmet');
    expect(state(short, 'common')).toBe('unknown');
    const long = passwordChecks({ password: 'harbor-Violet-77-compass', minLength: 12 });
    expect(state(long, 'length')).toBe('met');
    expect(passwordAcceptable(long)).toBe(true);
  });

  it('marks the common rule only for the value the server refused', () => {
    const checks = passwordChecks({ password: 'passwordpassword', minLength: 12, serverFailures: ['common'] });
    expect(state(checks, 'common')).toBe('unmet');
    expect(passwordAcceptable(checks)).toBe(false);
  });

  it('refuses a password equal to the email, case-insensitively', () => {
    const checks = passwordChecks({ password: 'Ana.Jimenez@example.com', minLength: 12, email: 'ana.jimenez@example.com' });
    expect(state(checks, 'email')).toBe('unmet');
    expect(passwordAcceptable(checks)).toBe(false);
  });

  it('refuses more than 128 characters', () => {
    const checks = passwordChecks({ password: 'a'.repeat(129), minLength: 12 });
    expect(state(checks, 'max')).toBe('unmet');
  });

  it('checks the confirmation when the form has one', () => {
    expect(state(passwordChecks({ password: 'quartz-Meadow-41', minLength: 12, confirm: 'quartz' }), 'match')).toBe('unmet');
    expect(state(passwordChecks({ password: 'quartz-Meadow-41', minLength: 12, confirm: 'quartz-Meadow-41' }), 'match')).toBe('met');
    expect(state(passwordChecks({ password: 'quartz-Meadow-41', minLength: 12 }), 'match')).toBeUndefined();
  });
});

describe('passwordStrength', () => {
  it('is 0 when empty and grows with length and mix', () => {
    expect(passwordStrength('', 12)).toBe(0);
    expect(passwordStrength('abc', 12)).toBe(1);
    expect(passwordStrength('abcdefghijkl', 12)).toBe(2);
    expect(passwordStrength('harbor-Violet-77-compass', 12)).toBe(4);
  });
});

describe('policy errors', () => {
  it('reads the failures and minimum of a 400 PASSWORD_POLICY', () => {
    const err = new ApiError('Policy', 400, 'PASSWORD_POLICY', { failures: ['too_short', 'common'], minLength: 14 });
    const details = policyFailure(err)!;
    expect(details).toEqual({ failures: ['too_short', 'common'], minLength: 14 });
    expect(policyMessage(details)).toBe('This password is not allowed: use at least 14 characters; choose one that is not commonly used.');
  });

  it('ignores any other error', () => {
    expect(policyFailure(new ApiError('Nope', 401, 'INVALID_CURRENT_PASSWORD'))).toBeNull();
    expect(policyFailure(new Error('x'))).toBeNull();
  });
});

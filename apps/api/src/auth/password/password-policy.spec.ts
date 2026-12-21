import { BadRequestException } from '@nestjs/common';
import { checkPasswordPolicy, isCommonPassword, PasswordPolicy, PASSWORD_MAX_LENGTH } from './password-policy';

const defaults = { minLength: 12, blockCommon: true };

describe('checkPasswordPolicy', () => {
  it('accepts a long, uncommon password', () => {
    expect(checkPasswordPolicy('quiet-harbor-maple-7731', defaults)).toEqual({ ok: true, failures: [], minLength: 12 });
  });

  it('refuses one below the minimum length (no composition rules)', () => {
    expect(checkPasswordPolicy('short-pass1', defaults).failures).toEqual(['too_short']);
    expect(checkPasswordPolicy('alllowercaseletters', defaults).ok).toBe(true);
  });

  it('counts characters, not bytes', () => {
    expect(checkPasswordPolicy('ñandúñandúñandú', { minLength: 15, blockCommon: true }).ok).toBe(true);
  });

  it('refuses more than 128 characters whatever the settings', () => {
    expect(checkPasswordPolicy('a'.repeat(PASSWORD_MAX_LENGTH), defaults).ok).toBe(true);
    expect(checkPasswordPolicy('a'.repeat(PASSWORD_MAX_LENGTH + 1), defaults).failures).toEqual(['too_long']);
  });

  it('refuses a common password case-insensitively, only when blockCommon is on', () => {
    expect(isCommonPassword('password1234')).toBe(true);
    expect(isCommonPassword('PassWord1234')).toBe(true);
    expect(checkPasswordPolicy('Password1234', defaults).failures).toEqual(['common']);
    expect(checkPasswordPolicy('Password1234', { ...defaults, blockCommon: false }).ok).toBe(true);
    expect(checkPasswordPolicy('qwertyuiop123', defaults).failures).toContain('common');
  });

  it('refuses the email itself, case-insensitively', () => {
    const r = checkPasswordPolicy('Maria.Lopez@Example.com', defaults, 'maria.lopez@example.com');
    expect(r.failures).toEqual(['same_as_email']);
  });

  it('reports several failures together', () => {
    expect(checkPasswordPolicy('password', defaults).failures).toEqual(['too_short', 'common']);
  });
});

describe('PasswordPolicy', () => {
  it('reads the settings and throws 400 PASSWORD_POLICY with failures and minLength', async () => {
    const settings = { get: jest.fn().mockResolvedValue({ minLength: 16, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 }) };
    const policy = new PasswordPolicy(settings as any);
    await expect(policy.check('fourteen-chars')).resolves.toMatchObject({ ok: false, failures: ['too_short'], minLength: 16 });
    const error = await policy.assert('fourteen-chars').catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      code: 'PASSWORD_POLICY',
      details: { failures: ['too_short'], minLength: 16 },
    });
    expect(JSON.stringify(error.getResponse())).not.toContain('fourteen-chars');
    await expect(policy.assert('sixteen-chars-ok-1')).resolves.toBeUndefined();
  });
});

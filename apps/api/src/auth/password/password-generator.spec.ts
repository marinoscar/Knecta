import { checkPasswordPolicy } from './password-policy';
import { generatedPasswordEntropyBits, generatePassword, PasswordGenerator } from './password-generator';

describe('password generator', () => {
  it('builds four words and a four-digit number', () => {
    const p = generatePassword();
    const parts = p.split('-');
    expect(parts[parts.length - 1]).toMatch(/^\d{4}$/);
    expect(p).toMatch(/^[a-z-]+-\d{4}$/);
  });

  it('has at least 60 bits of entropy', () => {
    expect(generatedPasswordEntropyBits()).toBeGreaterThanOrEqual(60);
  });

  it('does not repeat itself', () => {
    const seen = new Set(Array.from({ length: 200 }, () => generatePassword()));
    expect(seen.size).toBe(200);
  });

  it('adds words to reach a long minimum, never over 128', () => {
    for (const min of [12, 40, 100, 128]) {
      const p = generatePassword(min);
      expect(p.length).toBeGreaterThanOrEqual(min);
      expect(p.length).toBeLessThanOrEqual(128);
    }
  });

  it('the service result passes the policy from settings', async () => {
    for (const minLength of [8, 12, 64, 128]) {
      const settings = { get: jest.fn().mockResolvedValue({ minLength, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 }) };
      const p = await new PasswordGenerator(settings as any).generate();
      expect(checkPasswordPolicy(p, { minLength, blockCommon: true }).ok).toBe(true);
    }
  });
});

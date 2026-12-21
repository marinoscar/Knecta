import * as argon2 from 'argon2';
import { ARGON2_PARAMS, PasswordHasher } from './password-hasher';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();
  const password = 'lantern orbit velvet 2291';

  it('uses Argon2id at or above the OWASP minimum', () => {
    expect(ARGON2_PARAMS.type).toBe(argon2.argon2id);
    expect(ARGON2_PARAMS.memoryCost).toBeGreaterThanOrEqual(19456);
    expect(ARGON2_PARAMS.timeCost).toBeGreaterThanOrEqual(2);
    expect(ARGON2_PARAMS.parallelism).toBe(1);
  });

  it('encodes the parameters and a 16-byte salt in the hash', async () => {
    const hash = await hasher.hash(password);
    expect(hash).toMatch(
      new RegExp(`^\\$argon2id\\$v=19\\$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=1\\$`),
    );
    const salt = hash.split('$')[4];
    expect(Buffer.from(salt, 'base64').length).toBe(16);
    expect(hash).not.toContain(password);
  });

  it('two hashes of one password differ (unique salt) and both verify', async () => {
    const a = await hasher.hash(password);
    const b = await hasher.hash(password);
    expect(a).not.toBe(b);
    await expect(hasher.verify(a, password)).resolves.toBe(true);
    await expect(hasher.verify(b, password)).resolves.toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hasher.hash(password);
    await expect(hasher.verify(hash, `${password}x`)).resolves.toBe(false);
  });

  it('runs a dummy verification and returns false when there is no hash', async () => {
    const spy = jest.spyOn(hasher, 'argonVerify');
    await expect(hasher.verify(null, password)).resolves.toBe(false);
    await expect(hasher.verify(undefined, password)).resolves.toBe(false);
    expect(spy).toHaveBeenCalledTimes(2);
    // Against a real Argon2id hash with the current parameters.
    expect(hasher.needsRehash(spy.mock.calls[0][0])).toBe(false);
    spy.mockRestore();
  });

  it('returns false for a malformed stored hash', async () => {
    await expect(hasher.verify('not-a-hash', password)).resolves.toBe(false);
  });

  it('needsRehash: false for current parameters, true for older ones or another variant', async () => {
    expect(hasher.needsRehash(await hasher.hash(password))).toBe(false);
    const old = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    expect(hasher.needsRehash(old)).toBe(true);
    const argon2i = await argon2.hash(password, { ...ARGON2_PARAMS, type: argon2.argon2i });
    expect(hasher.needsRehash(argon2i)).toBe(true);
    expect(hasher.needsRehash('garbage')).toBe(true);
  });
});

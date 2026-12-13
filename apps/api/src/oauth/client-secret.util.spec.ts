import { hashClientSecret, verifyClientSecret, generateClientSecret } from './client-secret.util';

describe('client-secret.util', () => {
  it('hashes with a random salt and verifies', async () => {
    const secret = generateClientSecret();
    const a = await hashClientSecret(secret);
    const b = await hashClientSecret(secret);
    expect(a).not.toBe(b);
    expect(a).not.toContain(secret);
    expect(await verifyClientSecret(secret, a)).toBe(true);
    expect(await verifyClientSecret(`${secret}x`, a)).toBe(false);
  });

  it('rejects missing or malformed hashes', async () => {
    expect(await verifyClientSecret('x', null)).toBe(false);
    expect(await verifyClientSecret('x', 'plain')).toBe(false);
    expect(await verifyClientSecret('', await hashClientSecret('x'))).toBe(false);
  });
});

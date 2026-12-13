import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const KEY_LEN = 32;
const PREFIX = 'scrypt';

/** Hash a client secret as `scrypt$<salt b64url>$<hash b64url>`. */
export async function hashClientSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(secret, salt, KEY_LEN);
  return `${PREFIX}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyClientSecret(
  secret: string,
  stored: string | null | undefined,
): Promise<boolean> {
  if (!secret || !stored) return false;
  const [prefix, saltB64, hashB64] = stored.split('$');
  if (prefix !== PREFIX || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = await scrypt(secret, Buffer.from(saltB64, 'base64url'), expected.length || KEY_LEN);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** A new random client secret (shown once). */
export function generateClientSecret(): string {
  return randomBytes(32).toString('base64url');
}

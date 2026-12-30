/**
 * How a login leaves the driver that read it from a query history (#1349): as
 * a keyed hash, enough to count people and no more. The key belongs to the
 * deployment, so that nobody can hash a list of names elsewhere and compare.
 */
import { createHmac } from 'crypto';
import { getEncryptionKey } from '../../common/utils/encryption.util';

/** Sets this key apart from every other use of `ENCRYPTION_KEY`. */
const LABEL = 'knecta:query-history:login:v1';

/** A hash function for one read. A login is the same person in any letter case. */
export function loginHasher(): (login: string) => string {
  const key = createHmac('sha256', getEncryptionKey()).update(LABEL).digest();
  return (login) => createHmac('sha256', key).update(login.toUpperCase()).digest('hex').slice(0, 32);
}

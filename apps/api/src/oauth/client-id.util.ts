import { randomInt } from 'crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A new random client id: `kn_` + 24 base62 characters (contract §5). */
export function generateClientId(): string {
  let out = 'kn_';
  for (let i = 0; i < 24; i++) out += BASE62[randomInt(BASE62.length)];
  return out;
}

export const GENERATED_CLIENT_ID_RE = /^kn_[0-9A-Za-z]{24}$/;

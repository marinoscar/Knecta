import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #381 rule (section 4, AUTH.4): `user_credentials` is read and written
 * only by the credential service, and no route returns a password hash.
 *
 * Checked on the source: only files under `src/auth/password/` mention the
 * table or its Prisma delegate (and only `credential.service.ts` calls the
 * delegate), the hash-carrying read is used only inside that folder, and no
 * DTO or controller file mentions `passwordHash`.
 */
const SRC = join(__dirname, '..', '..', 'src');
const PASSWORD_DIR = 'auth/password/';
const CREDENTIAL_SERVICE = 'auth/password/credential.service.ts';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

describe('password credentials: only the credential service touches them (architecture)', () => {
  it('scans the source tree', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.path === CREDENTIAL_SERVICE)).toBe(true);
  });

  it('only files under auth/password/ mention userCredential or user_credentials', () => {
    const offenders = files
      .filter((f) => !f.path.startsWith(PASSWORD_DIR))
      .filter((f) => /\buserCredential\b|\buser_credentials\b|\bUserCredential\b/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('only credential.service.ts calls the userCredential delegate', () => {
    const callers = files
      .filter((f) => /\.userCredential\s*\./.test(f.text))
      .map((f) => f.path);
    expect(callers).toEqual([CREDENTIAL_SERVICE]);
  });

  it('the hash-carrying read (getForVerification) is used only inside auth/password/', () => {
    const users = files
      .filter((f) => /getForVerification|CredentialForVerification/.test(f.text))
      .map((f) => f.path);
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter((p) => !p.startsWith(PASSWORD_DIR))).toEqual([]);
  });

  it('only files under auth/password/ mention passwordHash', () => {
    const offenders = files
      .filter((f) => !f.path.startsWith(PASSWORD_DIR) && /passwordHash|password_hash/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('no DTO or controller file mentions passwordHash', () => {
    const dtoOrController = files.filter(
      (f) => /\.controller\.ts$|\.dto\.ts$|\/dto\//.test(f.path),
    );
    expect(dtoOrController.length).toBeGreaterThan(10);
    const offenders = dtoOrController
      .filter((f) => /passwordHash|password_hash/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});

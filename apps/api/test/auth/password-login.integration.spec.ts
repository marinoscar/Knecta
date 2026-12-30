import request from 'supertest';
import * as argon2 from 'argon2';
import { JwtService } from '@nestjs/jwt';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks, setupMockUser } from '../fixtures/mock-setup.helper';
import { PasswordHasher } from '../../src/auth/password/password-hasher';
import { PasswordSignInService } from '../../src/auth/password/password-sign-in.service';
import { LoginRateLimiter, LOGIN_RATE_LIMIT } from '../../src/auth/password/login-rate-limit.guard';
import { UnknownLoginAttempts } from '../../src/auth/password/login-attempts';

/**
 * POST /api/auth/login (AUTH.4, epic #381): the same web session as single
 * sign-on, one generic 401, lockout for known and unknown emails alike, a
 * rate limit per address, 404 while the switch is off.
 */
describe('Password sign-in (HTTP)', () => {
  let context: TestContext;
  let passwordEnabled: boolean;
  let credentials: Map<string, any>;
  let allowlist: Set<string>;
  let audits: any[];
  let identities: any[];
  let hasher: PasswordHasher;

  const PASSWORD = 'amber-falcon-river-4471';
  const ACTIVE = 'sofia.morales@example.com';
  const DISABLED = 'diego.herrera@example.com';
  const NOT_ALLOWED = 'pablo.castillo@example.com';
  const NO_PASSWORD = 'elena.vargas@example.com';
  const UNKNOWN = 'nadie@example.com';
  let activeId: string;
  let disabledId: string;
  let notAllowedId: string;

  // One hash shared by the users (hashing is the slow part of these tests).
  let sharedHash: string;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    hasher = context.module.get(PasswordHasher);
    sharedHash = await hasher.hash(PASSWORD);

    // The effective state of email and password sign-in (#477: the setting,
    // or forced on without single sign-on), switched per test.
    jest
      .spyOn(context.module.get(PasswordSignInService), 'isEnabled')
      .mockImplementation(async () => passwordEnabled);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  function installStores() {
    const p = context.prismaMock;
    credentials = new Map();
    audits = [];
    identities = [];
    const pick = (row: any, select?: any) =>
      row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row;
    p.userCredential.findUnique.mockImplementation(async ({ where, select }: any) =>
      pick(credentials.get(where.userId) ?? null, select));
    p.userCredential.update.mockImplementation(async ({ where, data }: any) => {
      const row = credentials.get(where.userId);
      // `{ increment }` as Prisma applies it: the failed-attempt count locks the row that way (#1406).
      const values = Object.entries(data).map(([key, value]: [string, any]) =>
        [key, value?.increment === undefined ? value : row[key] + value.increment]);
      return Object.assign(row, Object.fromEntries(values));
    });
    p.user.findFirst.mockImplementation(async ({ where }: any) =>
      p.user.findUnique({ where: { email: where.email.equals } }));
    p.allowedEmail.findUnique.mockImplementation(async ({ where }: any) =>
      allowlist.has(where.email) ? { id: 'a', email: where.email } : null);
    p.refreshToken.create.mockImplementation(async ({ data }: any) => ({ id: 'rt', ...data }));
    p.auditEvent.create.mockImplementation(async ({ data }: any) => {
      audits.push(data);
      return data;
    });
    p.userIdentity.upsert.mockImplementation(async ({ create }: any) => identities.push(create));
  }

  function addCredential(userId: string, extra: Partial<any> = {}) {
    credentials.set(userId, {
      userId,
      passwordHash: sharedHash,
      passwordChangedAt: new Date(),
      mustChange: false,
      setById: null,
      failedAttempts: 0,
      lockedUntil: null,
      lastFailedAt: null,
      ...extra,
    });
  }

  beforeEach(async () => {
    passwordEnabled = true;
    resetPrismaMock();
    setupBaseMocks();
    installStores();
    await context.module.get(LoginRateLimiter).reset();
    await context.module.get(UnknownLoginAttempts).clear();

    activeId = setupMockUser({ email: ACTIVE, roleName: 'contributor' }).id;
    disabledId = setupMockUser({ email: DISABLED, roleName: 'contributor', isActive: false }).id;
    notAllowedId = setupMockUser({ email: NOT_ALLOWED, roleName: 'contributor' }).id;
    setupMockUser({ email: NO_PASSWORD, roleName: 'contributor' });
    allowlist = new Set([ACTIVE, DISABLED, NO_PASSWORD]);
    addCredential(activeId);
    addCredential(disabledId);
    addCredential(notAllowedId);
  });

  // Each call comes from its own public address unless one is given, so
  // only the rate-limit test meets the per-address limit.
  let ipCounter = 0;
  const login = (email: string, password: string, ip?: string) => {
    ipCounter++;
    const address = ip ?? `11.0.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
    return request(context.app.getHttpServer())
      .post('/api/auth/login')
      .set('X-Forwarded-For', address)
      .send({ email, password });
  };

  const genericBody = (res: request.Response) => ({
    statusCode: res.body.statusCode,
    code: res.body.code,
    message: res.body.message,
    details: res.body.details,
  });

  describe('success', () => {
    it('returns the access token, sets the refresh cookie like single sign-on, and audits', async () => {
      const res = await login(' Sofia.Morales@Example.com ', PASSWORD).expect(200);

      expect(res.body.data).toEqual({
        accessToken: expect.any(String),
        expiresIn: 15 * 60,
        passwordChangeRequired: false,
      });
      const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('refresh_token='));
      expect(cookie).toBeDefined();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/Path=\/api\/auth/);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Max-Age=1209600/);

      const payload = context.module.get(JwtService).verify(res.body.data.accessToken);
      expect(payload).toMatchObject({ sub: activeId, email: ACTIVE, roles: ['contributor'] });
      expect(payload.pcr).toBeUndefined();

      await request(context.app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res.body.data.accessToken}`)
        .expect(200);

      expect(audits).toEqual([
        expect.objectContaining({ action: 'auth.password_login_succeeded', actorUserId: activeId, targetId: activeId }),
      ]);
      expect(JSON.stringify(res.body)).not.toContain('$argon2');
      expect(JSON.stringify(audits)).not.toContain(PASSWORD);
    });

    it('marks a password that must change: passwordChangeRequired and pcr: true', async () => {
      addCredential(activeId, { mustChange: true });
      const res = await login(ACTIVE, PASSWORD).expect(200);
      expect(res.body.data.passwordChangeRequired).toBe(true);
      const payload = context.module.get(JwtService).verify(res.body.data.accessToken);
      expect(payload.pcr).toBe(true);
    });

    it('resets the failure counter', async () => {
      addCredential(activeId, { failedAttempts: 3, lastFailedAt: new Date() });
      await login(ACTIVE, PASSWORD).expect(200);
      expect(credentials.get(activeId)).toMatchObject({ failedAttempts: 0, lockedUntil: null, lastFailedAt: null });
    });

    it('recomputes a hash made with old parameters', async () => {
      const old = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
      addCredential(activeId, { passwordHash: old });
      await login(ACTIVE, PASSWORD).expect(200);
      const stored = credentials.get(activeId).passwordHash;
      expect(stored).not.toBe(old);
      expect(hasher.needsRehash(stored)).toBe(false);
      await expect(hasher.verify(stored, PASSWORD)).resolves.toBe(true);
    });
  });

  describe('failures: one answer for all', () => {
    it.each([
      ['wrong password', ACTIVE, 'wrong-password-here-1', 'wrong_password'],
      ['unknown email', UNKNOWN, PASSWORD, 'unknown_email'],
      ['disabled user', DISABLED, PASSWORD, 'disabled'],
      ['not allowlisted', NOT_ALLOWED, PASSWORD, 'not_allowlisted'],
      ['no password set', NO_PASSWORD, PASSWORD, 'no_password'],
    ])('%s → 401 INVALID_CREDENTIALS, audited with the reason', async (_label, email, password, reason) => {
      const res = await login(email, password).expect(401);
      expect(genericBody(res)).toEqual({
        statusCode: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'The email or password is not correct.',
        details: undefined,
      });
      expect(res.headers['set-cookie']).toBeUndefined();
      const failed = audits.filter((a) => a.action === 'auth.password_login_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0].meta.reason).toBe(reason);
      expect(JSON.stringify(audits)).not.toContain(password);
      expect(JSON.stringify(audits)).not.toContain(email);
    });

    it('the bodies are identical apart from the path and timestamp', async () => {
      const bodies = [];
      for (const [email, pw] of [
        [ACTIVE, 'wrong-password-here-1'],
        [UNKNOWN, PASSWORD],
        [DISABLED, PASSWORD],
        [NOT_ALLOWED, PASSWORD],
        [NO_PASSWORD, PASSWORD],
      ]) {
        const res = await login(email, pw);
        const { timestamp: _t, ...rest } = res.body;
        bodies.push({ status: res.status, body: rest });
      }
      expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    });

    it('the unknown-email path runs a hash (dummy verification)', async () => {
      const spy = jest.spyOn(hasher, 'argonVerify');
      await login(UNKNOWN, PASSWORD).expect(401);
      await login(NO_PASSWORD, PASSWORD).expect(401);
      await login(NOT_ALLOWED, PASSWORD).expect(401);
      expect(spy).toHaveBeenCalledTimes(3);
      spy.mockRestore();
    });

    it('a bad body is a 400 before anything else', async () => {
      await request(context.app.getHttpServer()).post('/api/auth/login').send({ email: ACTIVE }).expect(400);
    });
  });

  describe('lockout', () => {
    it('locks after the threshold, refuses the right password while locked, unlocks after the time', async () => {
      for (let i = 0; i < 4; i++) await login(ACTIVE, 'wrong-password-here-1').expect(401);
      const fifth = await login(ACTIVE, 'wrong-password-here-1').expect(401);
      expect(fifth.body.code).toBe('INVALID_CREDENTIALS');
      expect(audits.filter((a) => a.action === 'auth.password_locked')).toEqual([
        expect.objectContaining({ targetId: activeId, meta: expect.objectContaining({ threshold: 5, lockoutMinutes: 15 }) }),
      ]);

      const locked = await login(ACTIVE, PASSWORD).expect(423);
      expect(locked.body).toMatchObject({
        code: 'ACCOUNT_LOCKED',
        message: 'Too many attempts. Try again later, or ask an administrator.',
        details: { retryAfterSeconds: expect.any(Number) },
      });
      expect(locked.body.details.retryAfterSeconds).toBeGreaterThan(14 * 60);
      expect(locked.body.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);

      // The time passes.
      credentials.get(activeId).lockedUntil = new Date(Date.now() - 1000);
      await login(ACTIVE, PASSWORD).expect(200);
      expect(credentials.get(activeId).failedAttempts).toBe(0);
    });

    it('an unknown email locks exactly like a known one', async () => {
      const known: any[] = [];
      const unknown: any[] = [];
      for (let i = 0; i < 6; i++) {
        const k = await login(ACTIVE, 'wrong-password-here-1');
        const u = await login(UNKNOWN, 'wrong-password-here-1');
        known.push([k.status, k.body.code]);
        unknown.push([u.status, u.body.code]);
      }
      expect(unknown).toEqual(known);
      expect(known[5]).toEqual([423, 'ACCOUNT_LOCKED']);
      const k = await login(ACTIVE, PASSWORD);
      const u = await login(UNKNOWN, PASSWORD);
      expect(u.body.details.retryAfterSeconds).toBeCloseTo(k.body.details.retryAfterSeconds, -1);
      expect(audits.filter((a) => a.action === 'auth.password_locked')).toHaveLength(2);
    });

    it('reads the threshold and duration from system settings', async () => {
      const p = context.prismaMock;
      const current = await p.systemSettings.findUnique({ where: { key: 'global' } });
      p.systemSettings.findUnique.mockResolvedValue({
        ...current,
        value: { ...(current?.value ?? {}), auth: { password: { lockoutThreshold: 3, lockoutMinutes: 2 } } },
      });
      for (let i = 0; i < 3; i++) await login(ACTIVE, 'wrong-password-here-1').expect(401);
      const locked = await login(ACTIVE, PASSWORD).expect(423);
      expect(locked.body.details.retryAfterSeconds).toBeLessThanOrEqual(120);
    });
  });

  describe('rate limit per client address', () => {
    it(`answers 429 with Retry-After after ${LOGIN_RATE_LIMIT} attempts per minute`, async () => {
      for (let i = 0; i < LOGIN_RATE_LIMIT; i++) {
        await login(`someone${i}@example.com`, PASSWORD, '8.8.8.8').expect(401);
      }
      const res = await login(ACTIVE, PASSWORD, '8.8.8.8').expect(429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);

      // Another address is not affected.
      await login(ACTIVE, PASSWORD, '1.1.1.1').expect(200);
    });
  });

  describe('switch off', () => {
    it('answers 404 while password sign-in is off, even for a valid password or a bad body', async () => {
      passwordEnabled = false;
      const res = await login(ACTIVE, PASSWORD).expect(404);
      expect(res.headers['set-cookie']).toBeUndefined();
      await request(context.app.getHttpServer()).post('/api/auth/login').send({}).expect(404);
      expect(audits).toEqual([]);
    });
  });
});

import request from 'supertest';
import { createHash } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks, setupMockUser } from '../fixtures/mock-setup.helper';
import { PasswordHasher } from '../../src/auth/password/password-hasher';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordSignInService } from '../../src/auth/password/password-sign-in.service';
import { LoginRateLimiter } from '../../src/auth/password/login-rate-limit.guard';
import { UnknownLoginAttempts } from '../../src/auth/password/login-attempts';

/**
 * AUTH.6 (#387, epic #381): change password, forced change, "sign out
 * everywhere else" and the sign-in methods of GET /api/auth/me. Mocked
 * Prisma with in-memory credential and refresh-token stores.
 */
describe('Change password and forced change (HTTP)', () => {
  let context: TestContext;
  let passwordEnabled: boolean;
  let credentials: Map<string, any>;
  let refreshTokens: any[];
  let audits: any[];
  let identities: any[];
  let pats: any[];
  let hasher: PasswordHasher;
  let jwt: JwtService;

  const PASSWORD = 'amber-falcon-river-4471';
  const NEW_PASSWORD = 'copper-lagoon-mesa-9032';
  const ACTIVE = 'sofia.morales@example.com';
  const FORCED = 'mateo.rivera@example.com';
  const SSO_ONLY = 'lucia.fernandez@example.com';
  let activeId: string;
  let forcedId: string;
  let ssoId: string;
  let sharedHash: string;

  const server = () => context.app.getHttpServer();
  const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    hasher = context.module.get(PasswordHasher);
    jwt = context.module.get(JwtService);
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

  function matchesWhere(row: any, where: any): boolean {
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.tokenHash !== undefined && row.tokenHash !== where.tokenHash) return false;
    if (where.revokedAt === null && row.revokedAt !== null) return false;
    if (where.NOT?.tokenHash !== undefined && row.tokenHash === where.NOT.tokenHash) return false;
    if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) return false;
    return true;
  }

  function installStores() {
    const p = context.prismaMock;
    credentials = new Map();
    refreshTokens = [];
    audits = [];
    identities = [];
    pats = [];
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
    p.userCredential.upsert.mockImplementation(async ({ where, create, update }: any) => {
      const row = credentials.get(where.userId);
      if (row) return Object.assign(row, update);
      const created = { failedAttempts: 0, lockedUntil: null, lastFailedAt: null, ...create };
      credentials.set(where.userId, created);
      return created;
    });
    p.userIdentity.upsert.mockImplementation(async ({ create }: any) => {
      if (!identities.some((i) => i.provider === create.provider && i.userId === create.userId)) {
        identities.push({ ...create, createdAt: new Date() });
      }
    });
    p.user.findFirst.mockImplementation(async ({ where }: any) =>
      p.user.findUnique({ where: { email: where.email.equals } }));
    // getCurrentUser includes the identities: add them to the registry user.
    const findUser = p.user.findUnique.getMockImplementation();
    p.user.findUnique.mockImplementation(async (args: any) => {
      const user = await findUser(args);
      if (!user) return user;
      return { ...user, identities: identities.filter((i) => i.userId === user.id) };
    });
    p.allowedEmail.findUnique.mockImplementation(async ({ where }: any) => ({ id: 'a', email: where.email }));

    p.refreshToken.create.mockImplementation(async ({ data }: any) => {
      const row = { id: `rt-${refreshTokens.length + 1}`, revokedAt: null, createdAt: new Date(), ...data };
      refreshTokens.push(row);
      return row;
    });
    p.refreshToken.findUnique.mockImplementation(async ({ where }: any) => {
      const row = refreshTokens.find((r) => r.tokenHash === where.tokenHash);
      if (!row) return null;
      const user = await p.user.findUnique({ where: { id: row.userId } });
      return { ...row, user };
    });
    p.refreshToken.update.mockImplementation(async ({ where, data }: any) =>
      Object.assign(refreshTokens.find((r) => r.id === where.id), data));
    p.refreshToken.updateMany.mockImplementation(async ({ where, data }: any) => {
      const rows = refreshTokens.filter((r) => matchesWhere(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    });
    p.refreshToken.count.mockImplementation(async ({ where }: any) =>
      refreshTokens.filter((r) => matchesWhere(r, where)).length);

    p.personalAccessToken.findUnique.mockImplementation(async ({ where }: any) => {
      const row = pats.find((r) => r.tokenHash === where.tokenHash);
      if (!row) return null;
      const user = await p.user.findUnique({ where: { id: row.userId } });
      return { ...row, user };
    });
    p.personalAccessToken.update.mockResolvedValue({});

    p.auditEvent.create.mockImplementation(async ({ data }: any) => {
      audits.push(data);
      return data;
    });
  }

  function addCredential(userId: string, extra: Partial<any> = {}) {
    credentials.set(userId, {
      userId,
      passwordHash: sharedHash,
      passwordChangedAt: new Date('2026-12-01T00:00:00Z'),
      mustChange: false,
      setById: null,
      failedAttempts: 0,
      lockedUntil: null,
      lastFailedAt: null,
      ...extra,
    });
    identities.push({ userId, provider: 'local', providerSubject: userId, providerEmail: null, createdAt: new Date() });
  }

  beforeEach(async () => {
    passwordEnabled = true;
    resetPrismaMock();
    setupBaseMocks();
    installStores();
    await context.module.get(LoginRateLimiter).reset();
    await context.module.get(UnknownLoginAttempts).clear();

    activeId = setupMockUser({ email: ACTIVE, roleName: 'contributor' }).id;
    forcedId = setupMockUser({ email: FORCED, roleName: 'contributor' }).id;
    ssoId = setupMockUser({ email: SSO_ONLY, roleName: 'contributor' }).id;
    addCredential(activeId);
    addCredential(forcedId, { mustChange: true });
    identities.push({
      userId: ssoId,
      provider: 'google',
      providerSubject: 'g-1',
      providerEmail: SSO_ONLY,
      createdAt: new Date('2026-11-01T00:00:00Z'),
    });
  });

  let ipCounter = 0;
  interface Session {
    accessToken: string;
    refreshToken: string;
  }

  /** Signs in with the password and returns the access token and refresh cookie. */
  async function signIn(email: string, password = PASSWORD): Promise<Session> {
    ipCounter++;
    const res = await request(server())
      .post('/api/auth/login')
      .set('X-Forwarded-For', `12.0.${(ipCounter >> 8) & 255}.${ipCounter & 255}`)
      .send({ email, password })
      .expect(200);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('refresh_token='))!;
    return { accessToken: res.body.data.accessToken, refreshToken: cookie.split(';')[0].slice('refresh_token='.length) };
  }

  /** A session minted directly: a refresh token row and an access token. */
  function mintSession(userId: string, email: string, options: { authTimeSecondsAgo?: number; pcr?: boolean } = {}): Session {
    const refreshToken = `rt-raw-${refreshTokens.length + 1}-${userId}`;
    const now = Date.now();
    const signedIn = new Date(now - (options.authTimeSecondsAgo ?? 0) * 1000);
    refreshTokens.push({
      id: `rt-${refreshTokens.length + 1}`,
      userId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(now + 14 * 86_400_000),
      createdAt: signedIn,
      revokedAt: null,
    });
    const payload: any = { sub: userId, email, roles: ['contributor'] };
    if (options.authTimeSecondsAgo !== undefined) payload.auth_time = Math.floor(signedIn.getTime() / 1000);
    if (options.pcr) payload.pcr = true;
    return { accessToken: jwt.sign(payload), refreshToken };
  }

  const change = (session: Session, body: Record<string, unknown>) =>
    request(server())
      .post('/api/auth/password/change')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', `refresh_token=${session.refreshToken}`)
      .send(body);

  /** The refresh route's body may be wrapped in `data` by the response interceptor. */
  const accessTokenOf = (res: request.Response): string => res.body.data?.accessToken ?? res.body.accessToken;

  const live = (userId: string) => refreshTokens.filter((r) => r.userId === userId && r.revokedAt === null);

  describe('POST /api/auth/password/change', () => {
    it('changes the password, keeps this session, revokes the others and audits', async () => {
      const other1 = mintSession(activeId, ACTIVE);
      const other2 = mintSession(activeId, ACTIVE);
      const mine = await signIn(ACTIVE);
      const before = credentials.get(activeId).passwordHash;

      await change(mine, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }).expect(204);

      const row = credentials.get(activeId);
      expect(row.passwordHash).not.toBe(before);
      expect(await hasher.verify(row.passwordHash, NEW_PASSWORD)).toBe(true);
      expect(row.mustChange).toBe(false);
      expect(row.setById).toBeNull();

      const liveHashes = live(activeId).map((r) => r.tokenHash);
      expect(liveHashes).toEqual([hashToken(mine.refreshToken)]);
      expect(liveHashes).not.toContain(hashToken(other1.refreshToken));
      expect(liveHashes).not.toContain(hashToken(other2.refreshToken));

      const audit = audits.find((a) => a.action === 'auth.password_changed');
      expect(audit).toMatchObject({ actorUserId: activeId, targetId: activeId, meta: { forced: false, revokedSessions: 2 } });
      expect(JSON.stringify(audits)).not.toContain(PASSWORD);
      expect(JSON.stringify(audits)).not.toContain(NEW_PASSWORD);
      expect(JSON.stringify(audits)).not.toContain('$argon2');

      // The old password no longer signs in, the new one does.
      await signIn(ACTIVE, NEW_PASSWORD);
    });

    it('401 INVALID_CURRENT_PASSWORD for a wrong current password, counted toward the lockout', async () => {
      const mine = await signIn(ACTIVE);
      const res = await change(mine, { currentPassword: 'wrong-password-123', newPassword: NEW_PASSWORD }).expect(401);
      expect(res.body.code).toBe('INVALID_CURRENT_PASSWORD');
      expect(credentials.get(activeId).failedAttempts).toBe(1);
      expect(await hasher.verify(credentials.get(activeId).passwordHash, PASSWORD)).toBe(true);
      expect(audits.some((a) => a.action === 'auth.password_change_failed')).toBe(true);
    });

    it('423 ACCOUNT_LOCKED once the lockout threshold is reached', async () => {
      const mine = await signIn(ACTIVE);
      credentials.get(activeId).failedAttempts = 4;
      credentials.get(activeId).lastFailedAt = new Date();
      const res = await change(mine, { currentPassword: 'wrong-password-123', newPassword: NEW_PASSWORD }).expect(423);
      expect(res.body.code).toBe('ACCOUNT_LOCKED');
    });

    it('401 INVALID_CURRENT_PASSWORD when the current password is left out and none of the exceptions apply', async () => {
      const mine = await signIn(ACTIVE);
      const res = await change(mine, { newPassword: NEW_PASSWORD }).expect(401);
      expect(res.body.code).toBe('INVALID_CURRENT_PASSWORD');
    });

    it('400 PASSWORD_POLICY for a weak password', async () => {
      const mine = await signIn(ACTIVE);
      const res = await change(mine, { currentPassword: PASSWORD, newPassword: 'short' }).expect(400);
      expect(res.body.code).toBe('PASSWORD_POLICY');
      expect(res.body.details.failures).toContain('too_short');
    });

    it('400 PASSWORD_POLICY same_as_current when the new password equals the current one', async () => {
      const mine = await signIn(ACTIVE);
      const res = await change(mine, { currentPassword: PASSWORD, newPassword: PASSWORD }).expect(400);
      expect(res.body.code).toBe('PASSWORD_POLICY');
      expect(res.body.details.failures).toEqual(['same_as_current']);
    });

    it('a single sign-on user sets a first password without a current one from a fresh session', async () => {
      const mine = mintSession(ssoId, SSO_ONLY, { authTimeSecondsAgo: 60 });
      const other = mintSession(ssoId, SSO_ONLY, { authTimeSecondsAgo: 86_400 });

      await change(mine, { newPassword: NEW_PASSWORD }).expect(204);

      expect(await hasher.verify(credentials.get(ssoId).passwordHash, NEW_PASSWORD)).toBe(true);
      expect(identities.some((i) => i.userId === ssoId && i.provider === 'local')).toBe(true);
      expect(audits.some((a) => a.action === 'auth.password_set' && a.targetId === ssoId)).toBe(true);
      expect(live(ssoId).map((r) => r.tokenHash)).toEqual([hashToken(mine.refreshToken)]);
      expect(refreshTokens.find((r) => r.tokenHash === hashToken(other.refreshToken)).revokedAt).not.toBeNull();
    });

    it('401 REAUTH_REQUIRED when setting a first password from a session older than 10 minutes', async () => {
      const stale = mintSession(ssoId, SSO_ONLY, { authTimeSecondsAgo: 11 * 60 });
      const res = await change(stale, { newPassword: NEW_PASSWORD }).expect(401);
      expect(res.body.code).toBe('REAUTH_REQUIRED');
      expect(credentials.has(ssoId)).toBe(false);

      // A token without auth_time (issued before AUTH.6) is never fresh.
      const legacy = mintSession(ssoId, SSO_ONLY);
      expect((await change(legacy, { newPassword: NEW_PASSWORD }).expect(401)).body.code).toBe('REAUTH_REQUIRED');
    });

    it('the fresh-session window runs from sign-in and survives a refresh (fake clock)', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'],
        now: new Date('2026-12-21T10:00:00Z'),
      });
      try {
        const first = await signIn(FORCED);
        jest.setSystemTime(new Date('2026-12-21T10:09:00Z'));
        // Refresh keeps the sign-in time: auth_time is still 10:00.
        const refreshed = await request(server())
          .post('/api/auth/refresh')
          .set('Cookie', `refresh_token=${first.refreshToken}`)
          .expect(200);
        const payload = jwt.decode(accessTokenOf(refreshed)) as any;
        expect(payload.auth_time).toBe(Math.floor(new Date('2026-12-21T10:00:00Z').getTime() / 1000));
        expect(payload.pcr).toBe(true);
        const cookie = ([] as string[]).concat(refreshed.headers['set-cookie'] ?? []).find((c) => c.startsWith('refresh_token='))!;
        const session = { accessToken: accessTokenOf(refreshed), refreshToken: cookie.split(';')[0].slice('refresh_token='.length) };

        jest.setSystemTime(new Date('2026-12-21T10:10:30Z'));
        const res = await change(session, { newPassword: NEW_PASSWORD }).expect(401);
        expect(res.body.code).toBe('REAUTH_REQUIRED');
        expect(credentials.get(forcedId).mustChange).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('a user who must change sets the new password with newPassword only, then refresh drops pcr', async () => {
      const mine = await signIn(FORCED);
      expect((jwt.decode(mine.accessToken) as any).pcr).toBe(true);

      await change(mine, { newPassword: NEW_PASSWORD }).expect(204);
      expect(credentials.get(forcedId).mustChange).toBe(false);
      expect(audits.find((a) => a.action === 'auth.password_changed')).toMatchObject({ meta: { forced: true } });

      const refreshed = await request(server())
        .post('/api/auth/refresh')
        .set('Cookie', `refresh_token=${mine.refreshToken}`)
        .expect(200);
      expect((jwt.decode(accessTokenOf(refreshed)) as any).pcr).toBeUndefined();
      await request(server()).get('/api/pat').set('Authorization', `Bearer ${accessTokenOf(refreshed)}`).expect(200);
    });

    it('a user who must change may also give the current password, but not reuse it', async () => {
      const mine = await signIn(FORCED);
      const res = await change(mine, { currentPassword: PASSWORD, newPassword: PASSWORD }).expect(400);
      expect(res.body.details.failures).toContain('same_as_current');
    });

    it('403 for a personal access token', async () => {
      const raw = `pat_${'ab'.repeat(32)}`;
      pats.push({ id: 'pat-1', userId: activeId, tokenHash: hashToken(raw), revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
      const res = await request(server())
        .post('/api/auth/password/change')
        .set('Authorization', `Bearer ${raw}`)
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
        .expect(403);
      expect(res.body.code).toBe('WEB_SESSION_REQUIRED');
      expect(await hasher.verify(credentials.get(activeId).passwordHash, PASSWORD)).toBe(true);
    });

    it('404 while password sign-in is off', async () => {
      const mine = mintSession(activeId, ACTIVE, { authTimeSecondsAgo: 10 });
      passwordEnabled = false;
      await change(mine, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }).expect(404);
    });

    it('401 without a session', async () => {
      await request(server())
        .post('/api/auth/password/change')
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
        .expect(401);
    });
  });

  describe('forced change', () => {
    it('blocks every other route with 403 PASSWORD_CHANGE_REQUIRED', async () => {
      const mine = await signIn(FORCED);
      const auth = { Authorization: `Bearer ${mine.accessToken}` };

      for (const call of [
        () => request(server()).get('/api/pat').set(auth),
        () => request(server()).get('/api/user-settings').set(auth),
        () => request(server()).post('/api/auth/logout-all').set(auth),
        () => request(server()).post('/api/auth/logout-others').set(auth).set('Cookie', `refresh_token=${mine.refreshToken}`),
      ]) {
        const res = await call().expect(403);
        expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      }
    });

    it('allows /auth/me, /auth/providers, /auth/refresh, /auth/logout and the change route', async () => {
      const mine = await signIn(FORCED);
      const auth = { Authorization: `Bearer ${mine.accessToken}` };

      const me = await request(server()).get('/api/auth/me').set(auth).expect(200);
      expect(me.body.data.passwordChangeRequired).toBe(true);
      await request(server()).get('/api/auth/providers').expect(200);
      const refreshed = await request(server())
        .post('/api/auth/refresh')
        .set('Cookie', `refresh_token=${mine.refreshToken}`)
        .expect(200);
      expect((jwt.decode(accessTokenOf(refreshed)) as any).pcr).toBe(true);
      await request(server()).post('/api/auth/logout').set(auth).expect(204);
    });

    it('applies to a single sign-on session of a user whose password must change', async () => {
      const mine = mintSession(forcedId, FORCED, { pcr: true, authTimeSecondsAgo: 5 });
      expect((await request(server()).get('/api/pat').set('Authorization', `Bearer ${mine.accessToken}`).expect(403)).body.code)
        .toBe('PASSWORD_CHANGE_REQUIRED');
    });

    it('refuses a personal access token while its owner must change the password', async () => {
      const raw = `pat_${'cd'.repeat(32)}`;
      pats.push({ id: 'pat-2', userId: forcedId, tokenHash: hashToken(raw), revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
      const res = await request(server()).get('/api/user-settings').set('Authorization', `Bearer ${raw}`).expect(403);
      expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    });

    it('is ignored while password sign-in is off (#477): no pcr, refresh drops it, nothing is blocked', async () => {
      // A session with pcr from before the switch was turned off.
      const mine = await signIn(FORCED);
      expect((jwt.decode(mine.accessToken) as any).pcr).toBe(true);
      passwordEnabled = false;
      const auth = { Authorization: `Bearer ${mine.accessToken}` };

      // The guard no longer blocks (the change route would answer 404).
      await request(server()).get('/api/pat').set(auth).expect(200);
      await request(server()).post('/api/auth/password/change').set(auth).send({ newPassword: 'x' }).expect(404);
      const me = await request(server()).get('/api/auth/me').set(auth).expect(200);
      expect(me.body.data.passwordChangeRequired).toBe(false);
      expect(me.body.data.password.mustChange).toBe(true);

      // A refresh issues a token without pcr.
      const refreshed = await request(server())
        .post('/api/auth/refresh')
        .set('Cookie', `refresh_token=${mine.refreshToken}`)
        .expect(200);
      expect((jwt.decode(accessTokenOf(refreshed)) as any).pcr).toBeUndefined();

      // A new single sign-on session gets no pcr.
      const user = await context.prismaMock.user.findUnique({ where: { id: forcedId } } as any);
      const sso = await context.module.get(AuthService).generateFullTokens(user as any);
      expect((jwt.decode(sso.accessToken) as any).pcr).toBeUndefined();

      // A personal access token of the user works.
      const raw = `pat_${'ab'.repeat(32)}`;
      pats.push({ id: 'pat-4', userId: forcedId, tokenHash: hashToken(raw), revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
      await request(server()).get('/api/user-settings').set('Authorization', `Bearer ${raw}`).expect(200);

      // On again: the mark applies again.
      passwordEnabled = true;
      expect((await request(server()).get('/api/pat').set(auth).expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      const again = await context.module.get(AuthService).generateFullTokens(user as any);
      expect((jwt.decode(again.accessToken) as any).pcr).toBe(true);
    });

    it('a personal access token of a user without a forced change still works', async () => {
      const raw = `pat_${'ef'.repeat(32)}`;
      pats.push({ id: 'pat-3', userId: activeId, tokenHash: hashToken(raw), revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
      await request(server()).get('/api/auth/me').set('Authorization', `Bearer ${raw}`).expect(200);
    });
  });

  describe('POST /api/auth/logout-others', () => {
    it('revokes every other session, keeps this one and audits', async () => {
      mintSession(activeId, ACTIVE);
      mintSession(activeId, ACTIVE);
      const mine = await signIn(ACTIVE);

      await request(server())
        .post('/api/auth/logout-others')
        .set('Authorization', `Bearer ${mine.accessToken}`)
        .set('Cookie', `refresh_token=${mine.refreshToken}`)
        .expect(204);

      expect(live(activeId).map((r) => r.tokenHash)).toEqual([hashToken(mine.refreshToken)]);
      expect(audits.find((a) => a.action === 'auth.sessions_revoked')).toMatchObject({ targetId: activeId, meta: { count: 2 } });
    });

    it('401 without the refresh cookie (nothing revoked)', async () => {
      const mine = await signIn(ACTIVE);
      await request(server()).post('/api/auth/logout-others').set('Authorization', `Bearer ${mine.accessToken}`).expect(401);
      expect(live(activeId)).toHaveLength(1);
    });

    it('403 for a personal access token', async () => {
      const raw = `pat_${'aa'.repeat(32)}`;
      pats.push({ id: 'pat-4', userId: activeId, tokenHash: hashToken(raw), revokedAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
      const res = await request(server()).post('/api/auth/logout-others').set('Authorization', `Bearer ${raw}`).expect(403);
      expect(res.body.code).toBe('WEB_SESSION_REQUIRED');
    });
  });

  describe('GET /api/auth/me', () => {
    it('returns the sign-in methods, the password status and the live sessions, never a hash', async () => {
      mintSession(activeId, ACTIVE);
      refreshTokens.push({ id: 'old', userId: activeId, tokenHash: 'x', expiresAt: new Date(Date.now() - 1000), createdAt: new Date(), revokedAt: null });
      refreshTokens.push({ id: 'rev', userId: activeId, tokenHash: 'y', expiresAt: new Date(Date.now() + 1000_000), createdAt: new Date(), revokedAt: new Date() });
      identities.push({ userId: activeId, provider: 'google', providerSubject: 'g-2', providerEmail: ACTIVE, createdAt: new Date('2026-10-01T00:00:00Z') });
      const mine = await signIn(ACTIVE);

      const res = await request(server()).get('/api/auth/me').set('Authorization', `Bearer ${mine.accessToken}`).expect(200);
      const data = res.body.data;
      expect(data.signInMethods).toEqual(
        expect.arrayContaining([
          { provider: 'local', email: null, linkedAt: expect.any(String) },
          { provider: 'google', email: ACTIVE, linkedAt: '2026-10-01T00:00:00.000Z' },
        ]),
      );
      expect(data.password).toEqual({ set: true, changedAt: '2026-12-01T00:00:00.000Z', mustChange: false });
      expect(data.activeSessions).toBe(2);
      expect(data.passwordChangeRequired).toBe(false);
      expect(JSON.stringify(res.body)).not.toContain('$argon2');
    });

    it('a single sign-on user without a password', async () => {
      const mine = mintSession(ssoId, SSO_ONLY, { authTimeSecondsAgo: 5 });
      const res = await request(server()).get('/api/auth/me').set('Authorization', `Bearer ${mine.accessToken}`).expect(200);
      expect(res.body.data.signInMethods).toEqual([
        { provider: 'google', email: SSO_ONLY, linkedAt: '2026-11-01T00:00:00.000Z' },
      ]);
      expect(res.body.data.password).toEqual({ set: false, changedAt: null, mustChange: false });
      expect(res.body.data.activeSessions).toBe(1);
    });
  });
});

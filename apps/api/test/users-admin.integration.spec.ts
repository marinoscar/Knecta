import request from 'supertest';
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks, setupMockUser, setupMockUserList } from './fixtures/mock-setup.helper';
import { mockRoles } from './fixtures/test-data.factory';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';
import { PasswordHasher } from '../src/auth/password/password-hasher';
import { PasswordSignInService } from '../src/auth/password/password-sign-in.service';
import { LoginRateLimiter } from '../src/auth/password/login-rate-limit.guard';
import { UnknownLoginAttempts } from '../src/auth/password/login-attempts';
import { COMMON_PASSWORDS_TEXT } from '../src/auth/password/data/common-passwords';
import { AuthService } from '../src/auth/auth.service';

/**
 * Administrator account and password actions (AUTH.5, epic #381): add a user
 * with a password, set a new password, generate one, unlock, require a
 * change, sign out everywhere, invite a single sign-on account, and the
 * users list with sign-in methods, password status and invitations.
 *
 * Prisma is the shared deep mock; credentials, identities, the allowlist,
 * refresh tokens, PATs and audit rows live in small in-memory stores.
 */
describe('Users: administrator account and password actions (HTTP)', () => {
  let context: TestContext;
  let passwordEnabled: boolean;
  let ssoEnabled: boolean;
  let initialAdminEmail: string | undefined;

  let credentials: Map<string, any>;
  let allowlist: Map<string, any>;
  let audits: any[];
  let revokedFor: string[];
  let patRows: Map<string, any>;
  let logLines: string[];

  let admin: TestUser;
  let contributor: TestUser;
  let viewer: TestUser;

  const PASSWORD = 'copper-lantern-meadow-2291';
  const NEW_PASSWORD = 'quiet-harbor-saffron-7310';
  const COMMON = COMMON_PASSWORDS_TEXT.split('\n').find((p) => p.length >= 14)!;

  const server = () => context.app.getHttpServer();
  const p = () => context.prismaMock;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    const config = context.app.get(ConfigService);
    const original = config.get.bind(config);
    jest.spyOn(config, 'get').mockImplementation(((key: string, ...rest: any[]) => {
      if (key === 'google.clientId') return ssoEnabled ? 'test-client-id' : undefined;
      if (key === 'google.clientSecret') return ssoEnabled ? 'test-client-secret' : undefined;
      if (key === 'microsoft.clientId' || key === 'microsoft.clientSecret') return undefined;
      if (key === 'INITIAL_ADMIN_EMAIL') return initialAdminEmail;
      return (original as any)(key, ...rest);
    }) as any);
    // Email and password sign-in (#477): the setting, or forced on without
    // single sign-on (the real rule over the spied configuration).
    const passwordSignIn = context.module.get(PasswordSignInService);
    jest
      .spyOn(passwordSignIn, 'isEnabled')
      .mockImplementation(async () => passwordEnabled || passwordSignIn.isForced());

    // Every log line of the app, to check no password reaches a log.
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(function (...args: any[]) {
        logLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      } as any);
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await closeTestApp(context);
  });

  const pick = (row: any, select?: any) =>
    row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row;

  function registryUser(id: string) {
    return p().user.findUnique({ where: { id } });
  }

  function installStores() {
    credentials = new Map();
    allowlist = new Map();
    audits = [];
    revokedFor = [];
    patRows = new Map();
    logLines = [];

    // Registry-backed user.findMany and user.count (filters, sort, paging).
    setupMockUserList([]);
    // Nobody owns an item
    p().$queryRaw.mockResolvedValue([]);

    // --- users: create through the registry, case-insensitive findFirst ---
    p().user.create.mockImplementation(async ({ data }: any) => {
      const role = Object.values(mockRoles).find((r) => r.id === data.userRoles.create.roleId)!;
      const { id } = setupMockUser({ email: data.email, roleName: role.name as any });
      const user = await registryUser(id);
      user.identities = data.identities?.create ? [{ ...data.identities.create }] : [];
      return user;
    });
    p().user.findFirst.mockImplementation(async ({ where, select }: any) => {
      const wanted = (where.email.equals ?? where.email).toLowerCase();
      const all = await p().user.findMany({});
      const found = (all ?? []).find((u: any) => u.email.toLowerCase() === wanted) ?? null;
      return pick(found, select);
    });

    // --- credentials ---
    p().userCredential.findUnique.mockImplementation(async ({ where, select }: any) =>
      pick(credentials.get(where.userId) ?? null, select));
    p().userCredential.findMany.mockImplementation(async ({ where, select }: any) =>
      where.userId.in.filter((id: string) => credentials.has(id)).map((id: string) => pick(credentials.get(id), select)));
    p().userCredential.upsert.mockImplementation(async ({ where, create, update }: any) => {
      const existing = credentials.get(where.userId);
      const row = existing ? Object.assign(existing, update) : { failedAttempts: 0, lockedUntil: null, lastFailedAt: null, ...create };
      credentials.set(where.userId, row);
      return row;
    });
    p().userCredential.update.mockImplementation(async ({ where, data }: any) =>
      Object.assign(credentials.get(where.userId), data));
    p().userCredential.updateMany.mockImplementation(async ({ where, data }: any) => {
      const row = credentials.get(where.userId);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    });
    p().userIdentity.upsert.mockImplementation(async ({ create }: any) => {
      const user = await registryUser(create.userId);
      if (user) user.identities = [...(user.identities ?? []), { ...create }];
      return create;
    });

    // --- allowlist ---
    const byId = (id: string) => [...allowlist.values()].find((e) => e.id === id) ?? null;
    p().allowedEmail.findUnique.mockImplementation(async ({ where }: any) =>
      where.email !== undefined ? allowlist.get(where.email) ?? null : byId(where.id));
    p().allowedEmail.create.mockImplementation(async ({ data }: any) => {
      const row = { id: randomUUID(), addedAt: new Date(), claimedById: null, claimedAt: null, notes: null, invitedRole: null, ...data };
      allowlist.set(row.email, row);
      return row;
    });
    p().allowedEmail.update.mockImplementation(async ({ where, data }: any) => Object.assign(byId(where.id), data));
    p().allowedEmail.upsert.mockImplementation(async ({ where, create, update }: any) => {
      const existing = allowlist.get(where.email);
      if (existing) return Object.assign(existing, update);
      return p().allowedEmail.create({ data: create });
    });
    const matches = (e: any, w: any): boolean => {
      if (!w) return true;
      if (w.AND) return w.AND.every((x: any) => matches(e, x));
      if (w.OR) return w.OR.some((x: any) => matches(e, x));
      if ('claimedById' in w && w.claimedById === null && e.claimedById !== null) return false;
      if (w.email?.contains && !e.email.includes(w.email.contains.toLowerCase())) return false;
      if ('invitedRole' in w && e.invitedRole !== w.invitedRole) return false;
      return true;
    };
    p().allowedEmail.count.mockImplementation(async ({ where }: any) =>
      [...allowlist.values()].filter((e) => matches(e, where)).length);
    p().allowedEmail.findMany.mockImplementation(async ({ where, skip = 0, take }: any) =>
      [...allowlist.values()].filter((e) => matches(e, where)).slice(skip, take ? skip + take : undefined));

    // --- tokens and audit ---
    p().refreshToken.create.mockImplementation(async ({ data }: any) => ({ id: randomUUID(), ...data }));
    p().refreshToken.updateMany.mockImplementation(async ({ where }: any) => {
      revokedFor.push(where.userId);
      return { count: 1 };
    });
    p().auditEvent.create.mockImplementation(async ({ data }: any) => {
      audits.push(data);
      return data;
    });

    // --- personal access tokens (only what PatService uses) ---
    const pat = p().personalAccessToken;
    pat.create.mockImplementation(async ({ data }: any) => {
      const row = { id: randomUUID(), lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data };
      patRows.set(row.id, row);
      return row;
    });
    pat.findUnique.mockImplementation(async ({ where }: any) => {
      const row = [...patRows.values()].find((x) => x.tokenHash === where.tokenHash);
      return row ? { ...row, user: await registryUser(row.userId) } : null;
    });
    pat.update.mockImplementation(async ({ where, data }: any) => Object.assign(patRows.get(where.id), data));

    // The admin bootstrap reads the admin role with its users.
    p().role.findUnique.mockImplementation(async ({ where }: any) => {
      const role = where.name ? (mockRoles as any)[where.name] : Object.values(mockRoles).find((r) => r.id === where.id);
      if (!role) return null;
      return role.name === 'admin' ? { ...role, userRoles: [] } : role;
    });
  }

  beforeEach(async () => {
    passwordEnabled = true;
    ssoEnabled = true;
    initialAdminEmail = undefined;
    resetPrismaMock();
    setupBaseMocks();
    installStores();
    await context.module.get(LoginRateLimiter).reset();
    await context.module.get(UnknownLoginAttempts).clear();

    admin = await createMockAdminUser(context, 'valentina.rios@example.com');
    contributor = await createMockContributorUser(context, 'mateo.salazar@example.com');
    viewer = await createMockViewerUser(context, 'camila.ortega@example.com');
    for (const u of [admin, contributor, viewer]) {
      allowlist.set(u.email, { id: randomUUID(), email: u.email, addedAt: new Date(), claimedById: u.id, claimedAt: new Date(), invitedRole: null });
    }
  });

  let ip = 0;
  const login = (email: string, password: string) => {
    ip++;
    return request(server())
      .post('/api/auth/login')
      .set('X-Forwarded-For', `12.0.${(ip >> 8) & 255}.${ip & 255}`)
      .send({ email, password });
  };

  const addUser = (body: Record<string, unknown>, token = admin.accessToken) =>
    request(server()).post('/api/users').set(authHeader(token)).send(body);

  /** No response, audit row or log line holds a password or a hash. */
  function expectNoSecrets(...bodies: any[]) {
    const text = JSON.stringify(bodies) + JSON.stringify(audits) + logLines.join('\n');
    for (const secret of [PASSWORD, NEW_PASSWORD, '$argon2']) {
      expect(text).not.toContain(secret);
    }
    for (const row of credentials.values()) {
      expect(text).not.toContain(row.passwordHash);
    }
  }

  async function createLocalUser(email: string, mustChange: boolean) {
    const res = await addUser({ email, role: 'viewer', password: PASSWORD, mustChange }).expect(201);
    return res.body.data;
  }

  // ===========================================================================

  describe('POST /api/users: add a user with a password', () => {
    it('creates the user, the local identity, the credential and the claimed allowlist entry; the user signs in', async () => {
      const res = await addUser({ email: ' Lucia.Fernandez@Example.com ', role: 'viewer', password: PASSWORD, mustChange: false }).expect(201);
      const row = res.body.data;
      expect(row).toMatchObject({
        email: 'lucia.fernandez@example.com',
        roles: ['viewer'],
        signInMethods: ['local'],
        passwordStatus: 'set',
        status: 'active',
        lockedUntil: null,
      });

      const credential = credentials.get(row.id);
      expect(credential).toMatchObject({ mustChange: false, setById: admin.id });
      expect(allowlist.get('lucia.fernandez@example.com')).toMatchObject({ claimedById: row.id, addedById: admin.id });

      const signIn = await login('lucia.fernandez@example.com', PASSWORD).expect(200);
      expect(signIn.body.data.passwordChangeRequired).toBe(false);
      const payload = context.module.get(JwtService).verify(signIn.body.data.accessToken);
      expect(payload).toMatchObject({ sub: row.id, roles: ['viewer'] });
      expect(payload.pcr).toBeUndefined();

      expect(audits).toContainEqual(expect.objectContaining({
        action: 'user.created_by_admin',
        actorUserId: admin.id,
        targetId: row.id,
        meta: { role: 'viewer', signInMethod: 'local', mustChange: false },
      }));
      // The log spy sees the app's lines (so the check below means something).
      expect(logLines.some((l) => l.includes(`User ${row.id} created with a password`))).toBe(true);
      expectNoSecrets(res.body, signIn.body);
    });

    it('mustChange defaults to true: the sign-in says a change is required', async () => {
      const res = await addUser({ email: 'andres.paredes@example.com', role: 'contributor', password: PASSWORD }).expect(201);
      expect(res.body.data.passwordStatus).toBe('must_change');
      const signIn = await login('andres.paredes@example.com', PASSWORD).expect(200);
      expect(signIn.body.data.passwordChangeRequired).toBe(true);
      expect(context.module.get(JwtService).verify(signIn.body.data.accessToken).pcr).toBe(true);
    });

    it('keeps an existing allowlist entry and marks it claimed', async () => {
      allowlist.set('rosa.mendez@example.com', { id: 'entry-1', email: 'rosa.mendez@example.com', addedAt: new Date(), claimedById: null, claimedAt: null, invitedRole: null });
      const row = await createLocalUser('rosa.mendez@example.com', true);
      expect(allowlist.get('rosa.mendez@example.com')).toMatchObject({ id: 'entry-1', claimedById: row.id });
    });

    it('409 USER_EXISTS for an existing email, whatever the case', async () => {
      const res = await addUser({ email: 'MATEO.Salazar@example.com', role: 'viewer', password: PASSWORD }).expect(409);
      expect(res.body.code).toBe('USER_EXISTS');
      expect(p().user.create).not.toHaveBeenCalled();
    });

    it.each([
      ['too short', 'short-pass', 'too_short'],
      ['the email', 'sergio.navarro@example.com', 'same_as_email'],
      ['a common password', COMMON, 'common'],
    ])('400 PASSWORD_POLICY for %s', async (_label, password, failure) => {
      const res = await addUser({ email: 'sergio.navarro@example.com', role: 'viewer', password }).expect(400);
      expect(res.body.code).toBe('PASSWORD_POLICY');
      expect(res.body.details.failures).toContain(failure);
      expect(JSON.stringify(res.body)).not.toContain(password);
      expect(p().user.create).not.toHaveBeenCalled();
    });

    it('400 INVALID_ROLE for a role that does not exist', async () => {
      const res = await addUser({ email: 'sergio.navarro@example.com', role: 'auditor', password: PASSWORD }).expect(400);
      expect(res.body.code).toBe('INVALID_ROLE');
    });

    it('404 while password sign-in is off', async () => {
      passwordEnabled = false;
      await addUser({ email: 'sergio.navarro@example.com', role: 'viewer', password: PASSWORD }).expect(404);
    });
  });

  describe('PUT /api/users/:id/password: set a new password', () => {
    it('unlocks the account, resets the failures, signs the user out everywhere and audits', async () => {
      const row = await createLocalUser('julieta.campos@example.com', false);
      Object.assign(credentials.get(row.id), {
        failedAttempts: 5,
        lockedUntil: new Date(Date.now() + 15 * 60_000),
        lastFailedAt: new Date(),
      });
      const listed = await request(server()).get('/api/users?search=julieta').set(authHeader(admin.accessToken)).expect(200);
      expect(listed.body.data.items[0]).toMatchObject({ passwordStatus: 'locked', lockedUntil: expect.any(String) });

      const res = await request(server())
        .put(`/api/users/${row.id}/password`)
        .set(authHeader(admin.accessToken))
        .send({ password: NEW_PASSWORD, mustChange: false })
        .expect(204);

      expect(credentials.get(row.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null, lastFailedAt: null, mustChange: false, setById: admin.id });
      expect(revokedFor).toContain(row.id);
      expect(audits).toContainEqual(expect.objectContaining({
        action: 'auth.password_set_by_admin',
        actorUserId: admin.id,
        targetId: row.id,
        meta: expect.objectContaining({ mustChange: false }),
      }));

      await login('julieta.campos@example.com', PASSWORD).expect(401);
      const signIn = await login('julieta.campos@example.com', NEW_PASSWORD).expect(200);
      expect(signIn.body.data.passwordChangeRequired).toBe(false);
      expectNoSecrets(res.body, listed.body, signIn.body);
    });

    it('mustChange defaults to true', async () => {
      const row = await createLocalUser('ricardo.luna@example.com', false);
      await request(server()).put(`/api/users/${row.id}/password`).set(authHeader(admin.accessToken)).send({ password: NEW_PASSWORD }).expect(204);
      expect(credentials.get(row.id).mustChange).toBe(true);
      const signIn = await login('ricardo.luna@example.com', NEW_PASSWORD).expect(200);
      expect(signIn.body.data.passwordChangeRequired).toBe(true);
    });

    it('gives a single sign-on user without a password one (local identity added)', async () => {
      await request(server()).put(`/api/users/${contributor.id}/password`).set(authHeader(admin.accessToken)).send({ password: NEW_PASSWORD }).expect(204);
      expect(credentials.has(contributor.id)).toBe(true);
      const user = await registryUser(contributor.id);
      expect(user.identities).toContainEqual(expect.objectContaining({ provider: 'local', providerSubject: contributor.id }));
    });

    it('400 USE_CHANGE_PASSWORD on your own account', async () => {
      const res = await request(server()).put(`/api/users/${admin.id}/password`).set(authHeader(admin.accessToken)).send({ password: NEW_PASSWORD }).expect(400);
      expect(res.body.code).toBe('USE_CHANGE_PASSWORD');
    });

    it('400 PASSWORD_POLICY with the user email as password', async () => {
      const res = await request(server()).put(`/api/users/${contributor.id}/password`).set(authHeader(admin.accessToken)).send({ password: contributor.email }).expect(400);
      expect(res.body.code).toBe('PASSWORD_POLICY');
      expect(credentials.has(contributor.id)).toBe(false);
    });

    it('404 for an unknown user', async () => {
      await request(server()).put(`/api/users/${randomUUID()}/password`).set(authHeader(admin.accessToken)).send({ password: NEW_PASSWORD }).expect(404);
    });
  });

  describe('POST /api/users/password/generate', () => {
    it('returns a password that passes the policy and stores nothing', async () => {
      const res = await request(server()).post('/api/users/password/generate').set(authHeader(admin.accessToken)).expect(200);
      const generated = res.body.data.password;
      expect(generated).toMatch(/^[a-z]+(-[a-z]+){3,}-\d{4}$/);
      expect(credentials.size).toBe(0);
      expect(audits).toHaveLength(0);
      expect(logLines.join('\n')).not.toContain(generated);
      // It is accepted as a new password.
      await request(server()).put(`/api/users/${contributor.id}/password`).set(authHeader(admin.accessToken)).send({ password: generated }).expect(204);
    });
  });

  describe('unlock, require a change, sign out everywhere', () => {
    it('POST /:id/unlock clears the lock and audits', async () => {
      const row = await createLocalUser('marisol.pena@example.com', false);
      Object.assign(credentials.get(row.id), { failedAttempts: 5, lockedUntil: new Date(Date.now() + 60_000), lastFailedAt: new Date() });
      await request(server()).post(`/api/users/${row.id}/unlock`).set(authHeader(admin.accessToken)).expect(204);
      expect(credentials.get(row.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null });
      expect(audits).toContainEqual(expect.objectContaining({ action: 'auth.account_unlocked', actorUserId: admin.id, targetId: row.id }));
      await login('marisol.pena@example.com', PASSWORD).expect(200);
    });

    it('POST /:id/require-password-change marks the password, revokes sessions and audits', async () => {
      const row = await createLocalUser('emilio.vega@example.com', false);
      await request(server()).post(`/api/users/${row.id}/require-password-change`).set(authHeader(admin.accessToken)).expect(204);
      expect(credentials.get(row.id).mustChange).toBe(true);
      expect(revokedFor).toContain(row.id);
      expect(audits).toContainEqual(expect.objectContaining({
        action: 'auth.password_change_required',
        actorUserId: admin.id,
        targetId: row.id,
        meta: expect.objectContaining({ mustChange: true }),
      }));
      const signIn = await login('emilio.vega@example.com', PASSWORD).expect(200);
      expect(signIn.body.data.passwordChangeRequired).toBe(true);
    });

    it('409 NO_PASSWORD for a user without a password', async () => {
      const a = await request(server()).post(`/api/users/${contributor.id}/require-password-change`).set(authHeader(admin.accessToken)).expect(409);
      expect(a.body.code).toBe('NO_PASSWORD');
      const b = await request(server()).post(`/api/users/${contributor.id}/unlock`).set(authHeader(admin.accessToken)).expect(409);
      expect(b.body.code).toBe('NO_PASSWORD');
    });

    it('POST /:id/sessions/revoke revokes all refresh tokens, also with password sign-in off', async () => {
      passwordEnabled = false;
      await request(server()).post(`/api/users/${contributor.id}/sessions/revoke`).set(authHeader(admin.accessToken)).expect(204);
      expect(revokedFor).toEqual([contributor.id]);
      expect(audits).toContainEqual(expect.objectContaining({ action: 'auth.sessions_revoked', actorUserId: admin.id, targetId: contributor.id }));
    });

    it('the password routes answer 404 while password sign-in is off', async () => {
      passwordEnabled = false;
      const id = contributor.id;
      await request(server()).put(`/api/users/${id}/password`).set(authHeader(admin.accessToken)).send({ password: NEW_PASSWORD }).expect(404);
      await request(server()).post(`/api/users/${id}/unlock`).set(authHeader(admin.accessToken)).expect(404);
      await request(server()).post(`/api/users/${id}/require-password-change`).set(authHeader(admin.accessToken)).expect(404);
      await request(server()).post('/api/users/password/generate').set(authHeader(admin.accessToken)).expect(404);
    });
  });

  describe('invitations', () => {
    const invite = (body: Record<string, unknown>, token = admin.accessToken) =>
      request(server()).post('/api/users/invitations').set(authHeader(token)).send(body);

    it('adds the allowlist entry with the role; the user gets that role at first single sign-on', async () => {
      const res = await invite({ email: 'Gabriela.Rojas@example.com', role: 'viewer' }).expect(201);
      const entry = allowlist.get('gabriela.rojas@example.com');
      expect(res.body.data).toEqual({ id: `invite:${entry.id}`, email: 'gabriela.rojas@example.com', role: 'viewer', status: 'invited' });
      expect(entry).toMatchObject({ invitedRole: 'viewer', claimedById: null, addedById: admin.id });
      expect(p().user.create).not.toHaveBeenCalled();
      expect(credentials.size).toBe(0);
      expect(audits).toContainEqual(expect.objectContaining({ action: 'user.invited', actorUserId: admin.id, targetId: entry.id, meta: { role: 'viewer' } }));

      // The list shows the invitation.
      const list = await request(server()).get('/api/users').set(authHeader(admin.accessToken)).expect(200);
      expect(list.body.data.total).toBe(4);
      expect(list.body.data.items[3]).toMatchObject({
        id: `invite:${entry.id}`,
        email: 'gabriela.rojas@example.com',
        roles: ['viewer'],
        status: 'invited',
        signInMethods: [],
        passwordStatus: 'none',
        lockedUntil: null,
      });

      // First sign-in with Google (mocked provider).
      await context.module.get(AuthService).handleGoogleLogin({
        id: 'google-gabriela',
        email: 'gabriela.rojas@example.com',
        displayName: 'Gabriela Rojas',
      });
      const createArgs = p().user.create.mock.calls[0][0];
      expect(createArgs.data.userRoles.create.roleId).toBe(mockRoles.viewer.id);
      expect(createArgs.data.identities.create).toMatchObject({ provider: 'google', providerSubject: 'google-gabriela' });
      expect(entry.claimedById).toEqual(expect.any(String));

      const after = await request(server()).get('/api/users?status=invited').set(authHeader(admin.accessToken)).expect(200);
      expect(after.body.data.total).toBe(0);
    });

    it('an entry added through the old allowlist route gets the default role', async () => {
      await request(server()).post('/api/allowlist').set(authHeader(admin.accessToken)).send({ email: 'hector.ibarra@example.com' }).expect(201);
      expect(allowlist.get('hector.ibarra@example.com').invitedRole).toBeNull();
      await context.module.get(AuthService).handleGoogleLogin({ id: 'google-hector', email: 'hector.ibarra@example.com', displayName: 'Hector Ibarra' });
      expect(p().user.create.mock.calls[0][0].data.userRoles.create.roleId).toBe(mockRoles.contributor.id);
    });

    it('INITIAL_ADMIN_EMAIL still becomes Admin when invited with another role', async () => {
      initialAdminEmail = 'paula.quintero@example.com';
      await invite({ email: 'paula.quintero@example.com', role: 'viewer' }).expect(201);
      await context.module.get(AuthService).handleGoogleLogin({ id: 'google-paula', email: 'paula.quintero@example.com', displayName: 'Paula Quintero' });
      expect(p().userRole.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ roleId: mockRoles.admin.id }),
      }));
    });

    it('works with password sign-in off; 404 when no single sign-on provider is on', async () => {
      passwordEnabled = false;
      await invite({ email: 'tomas.aguilar@example.com', role: 'contributor' }).expect(201);
      ssoEnabled = false;
      passwordEnabled = true;
      await invite({ email: 'tomas.aguilar2@example.com', role: 'contributor' }).expect(404);
    });

    it('409 USER_EXISTS when the email has a user; 400 for an unknown role', async () => {
      const res = await invite({ email: contributor.email.toUpperCase(), role: 'viewer' }).expect(409);
      expect(res.body.code).toBe('USER_EXISTS');
      const bad = await invite({ email: 'nuevo@example.com', role: 'auditor' }).expect(400);
      expect(bad.body.code).toBe('INVALID_ROLE');
    });
  });

  describe('GET /api/users: sign-in methods, password status, invitations', () => {
    it('lists users first, then invitations, across pages', async () => {
      await createLocalUser('beatriz.molina@example.com', true);
      for (const email of ['ines.cabrera@example.com', 'jorge.delgado@example.com']) {
        allowlist.set(email, { id: randomUUID(), email, addedAt: new Date(), claimedById: null, claimedAt: null, invitedRole: null });
      }
      // 4 users + 2 invitations, 4 per page.
      const page1 = await request(server()).get('/api/users?pageSize=4&sortBy=email&sortOrder=asc').set(authHeader(admin.accessToken)).expect(200);
      expect(page1.body.data.total).toBe(6);
      expect(page1.body.data.totalPages).toBe(2);
      expect(page1.body.data.items.map((i: any) => i.status)).toEqual(['active', 'active', 'active', 'active']);
      const local = page1.body.data.items.find((i: any) => i.email === 'beatriz.molina@example.com');
      expect(local).toMatchObject({ signInMethods: ['local'], passwordStatus: 'must_change' });
      const sso = page1.body.data.items.find((i: any) => i.email === contributor.email);
      expect(sso).toMatchObject({ passwordStatus: 'none', status: 'active' });

      const page2 = await request(server()).get('/api/users?pageSize=4&page=2&sortBy=email&sortOrder=asc').set(authHeader(admin.accessToken)).expect(200);
      expect(page2.body.data.items.map((i: any) => [i.email, i.status, i.roles])).toEqual([
        ['ines.cabrera@example.com', 'invited', ['contributor']],
        ['jorge.delgado@example.com', 'invited', ['contributor']],
      ]);
      expectNoSecrets(page1.body, page2.body);
    });

    it('isActive and status=active leave invitations out; role filters them', async () => {
      allowlist.set('ines.cabrera@example.com', { id: randomUUID(), email: 'ines.cabrera@example.com', addedAt: new Date(), claimedById: null, claimedAt: null, invitedRole: 'viewer' });
      const active = await request(server()).get('/api/users?isActive=true').set(authHeader(admin.accessToken)).expect(200);
      expect(active.body.data.items.every((i: any) => i.status === 'active')).toBe(true);
      const byStatus = await request(server()).get('/api/users?status=active').set(authHeader(admin.accessToken)).expect(200);
      expect(byStatus.body.data.total).toBe(3);
      const viewers = await request(server()).get('/api/users?role=viewer').set(authHeader(admin.accessToken)).expect(200);
      expect(viewers.body.data.items.map((i: any) => i.email).sort()).toEqual([viewer.email, 'ines.cabrera@example.com'].sort());
      const invited = await request(server()).get('/api/users?status=invited').set(authHeader(admin.accessToken)).expect(200);
      expect(invited.body.data.items).toHaveLength(1);
    });
  });

  describe('who may call', () => {
    const routes = (id: string): Array<[string, () => request.Test]> => [
      ['POST /api/users', () => request(server()).post('/api/users').send({ email: 'x.y@example.com', role: 'viewer', password: PASSWORD })],
      ['POST /api/users/invitations', () => request(server()).post('/api/users/invitations').send({ email: 'x.y@example.com', role: 'viewer' })],
      ['POST /api/users/password/generate', () => request(server()).post('/api/users/password/generate')],
      ['PUT /api/users/:id/password', () => request(server()).put(`/api/users/${id}/password`).send({ password: NEW_PASSWORD })],
      ['POST /api/users/:id/unlock', () => request(server()).post(`/api/users/${id}/unlock`)],
      ['POST /api/users/:id/require-password-change', () => request(server()).post(`/api/users/${id}/require-password-change`)],
      ['POST /api/users/:id/sessions/revoke', () => request(server()).post(`/api/users/${id}/sessions/revoke`)],
    ];

    it('Contributor and Viewer get 403 on every route', async () => {
      for (const user of [contributor, viewer]) {
        for (const [name, call] of routes(admin.id)) {
          const res = await call().set(authHeader(user.accessToken));
          expect([name, res.status]).toEqual([name, 403]);
        }
      }
      expect(credentials.size).toBe(0);
      expect(revokedFor).toEqual([]);
    });

    it("an administrator's personal access token gets 403 on every route", async () => {
      const created = await request(server())
        .post('/api/pat')
        .set(authHeader(admin.accessToken))
        .send({ name: 'ci', durationValue: 7, durationUnit: 'days' })
        .expect(201);
      const token = (created.body.data ?? created.body).token;
      expect(token).toMatch(/^pat_/);

      for (const [name, call] of routes(contributor.id)) {
        const res = await call().set(authHeader(token));
        expect([name, res.status, res.body.code]).toEqual([name, 403, 'WEB_SESSION_REQUIRED']);
      }
      expect(credentials.size).toBe(0);
      expect(revokedFor).toEqual([]);
      expect(audits.filter((a) => a.action !== 'pat:created')).toEqual([]);
    });

    it('401 without a token', async () => {
      for (const [name, call] of routes(admin.id)) {
        const res = await call();
        expect([name, res.status]).toEqual([name, 401]);
      }
    });
  });
});

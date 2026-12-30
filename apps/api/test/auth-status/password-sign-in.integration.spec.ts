import request from 'supertest';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  TestUser,
  authHeader,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
} from '../helpers/auth-mock.helper';
import { DEFAULT_SYSTEM_SETTINGS } from '../../src/common/types/settings.types';
import { PasswordSignInService } from '../../src/auth/password/password-sign-in.service';
import { LoginRateLimiter } from '../../src/auth/password/login-rate-limit.guard';
import { UnknownLoginAttempts } from '../../src/auth/password/login-attempts';

/**
 * #477: email and password sign-in is switched in Administration →
 * Authentication by the super administrator only
 * (`PUT /api/admin/auth/password-sign-in`), never through the generic
 * settings routes, and takes effect without a restart.
 */
describe('Password sign-in switch (integration, #477)', () => {
  let context: TestContext;
  let ssoEnabled: boolean;
  let stored: any;
  let ssoIdentities: number;
  let audits: any[];
  let patRows: Map<string, any>;
  let superAdmin: TestUser;
  let otherAdmin: TestUser;

  const SUPER_EMAIL = 'carmen.ruiz@example.com';
  const server = () => context.app.getHttpServer();
  const p = () => context.prismaMock as any;
  const put = (user: TestUser | string, enabled: unknown) =>
    request(server())
      .put('/api/admin/auth/password-sign-in')
      .set(authHeader(typeof user === 'string' ? user : user.accessToken))
      .send({ enabled });

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    const config = context.app.get(ConfigService);
    const original = config.get.bind(config);
    jest.spyOn(config, 'get').mockImplementation(((key: string, ...rest: any[]) => {
      if (key === 'google.clientId') return ssoEnabled ? 'test-client-id' : undefined;
      if (key === 'google.clientSecret') return ssoEnabled ? 'test-client-secret' : undefined;
      if (key === 'microsoft.clientId' || key === 'microsoft.clientSecret') return undefined;
      // Upper case: the comparison is case-insensitive.
      if (key === 'INITIAL_ADMIN_EMAIL') return 'Carmen.Ruiz@Example.com';
      return (original as any)(key, ...rest);
    }) as any);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    ssoEnabled = true;
    ssoIdentities = 1;
    stored = { ...DEFAULT_SYSTEM_SETTINGS };
    audits = [];
    patRows = new Map();
    resetPrismaMock();
    setupBaseMocks();
    context.module.get(PasswordSignInService).invalidate();
    await context.module.get(LoginRateLimiter).reset();
    await context.module.get(UnknownLoginAttempts).clear();

    // One system settings row, kept in memory.
    const row = () => ({
      id: 'settings-1',
      key: 'global',
      value: stored,
      version: 1,
      updatedAt: new Date(),
      updatedByUserId: null,
      updatedByUser: null,
    });
    p().systemSettings.findUnique.mockImplementation(async () => row());
    p().systemSettings.upsert.mockImplementation(async ({ update }: any) => {
      stored = update.value;
      return row();
    });
    p().systemSettings.update.mockImplementation(async ({ data }: any) => {
      stored = data.value;
      return row();
    });
    p().userIdentity.count.mockImplementation(async () => ssoIdentities);
    p().auditEvent.create.mockImplementation(async ({ data }: any) => {
      audits.push(data);
      return data;
    });
    p().user.findFirst.mockResolvedValue(null);
    p().userCredential.findUnique.mockResolvedValue(null);

    // Personal access tokens (only what PatService uses).
    const pat = p().personalAccessToken;
    pat.create.mockImplementation(async ({ data }: any) => {
      const r = { id: randomUUID(), lastUsedAt: null, revokedAt: null, createdAt: new Date(), ...data };
      patRows.set(r.id, r);
      return r;
    });
    pat.findUnique.mockImplementation(async ({ where }: any) => {
      const r = [...patRows.values()].find((x) => x.tokenHash === where.tokenHash);
      return r ? { ...r, user: await p().user.findUnique({ where: { id: r.userId } }) } : null;
    });
    pat.update.mockImplementation(async ({ where, data }: any) => Object.assign(patRows.get(where.id), data));

    superAdmin = await createMockAdminUser(context, SUPER_EMAIL);
    otherAdmin = await createMockAdminUser(context, 'luis.perez@example.com');
  });

  const providers = async () =>
    (await request(server()).get('/api/auth/providers').expect(200)).body.data.password;

  it('the super administrator switches it on: 200, audit row, providers and password routes follow without a restart', async () => {
    expect(await providers()).toEqual({ enabled: false });
    await request(server())
      .post('/api/auth/login')
      .send({ email: 'nadie@example.com', password: 'amber-falcon-river-4471' })
      .expect(404);

    const res = await put(superAdmin, true).expect(200);
    expect(res.body.data).toEqual({ enabled: true, effective: true, forced: false });
    expect(stored.auth.password.enabled).toBe(true);
    expect(audits).toContainEqual(
      expect.objectContaining({
        actorUserId: superAdmin.id,
        action: 'auth.password_sign_in_switched',
        targetType: 'system_settings',
        meta: { enabled: true, previous: false },
      }),
    );

    expect(await providers()).toEqual({ enabled: true });
    const login = await request(server())
      .post('/api/auth/login')
      .send({ email: 'nadie@example.com', password: 'amber-falcon-river-4471' })
      .expect(401);
    expect(login.body.code).toBe('INVALID_CREDENTIALS');

    // And off again: the password routes answer 404 at once.
    const off = await put(superAdmin, false).expect(200);
    expect(off.body.data).toEqual({ enabled: false, effective: false, forced: false });
    expect(audits).toContainEqual(
      expect.objectContaining({ action: 'auth.password_sign_in_switched', meta: { enabled: false, previous: true } }),
    );
    expect(await providers()).toEqual({ enabled: false });
    await request(server())
      .post('/api/auth/login')
      .send({ email: 'nadie@example.com', password: 'amber-falcon-river-4471' })
      .expect(404);
  });

  it('another administrator gets 403 SUPER_ADMIN_REQUIRED', async () => {
    const res = await put(otherAdmin, true).expect(403);
    expect(res.body.code).toBe('SUPER_ADMIN_REQUIRED');
    expect(stored.auth?.password?.enabled).not.toBe(true);
    expect(audits.filter((a) => a.action === 'auth.password_sign_in_switched')).toEqual([]);
  });

  it('a contributor or viewer gets 403 (no system_settings:write), also with the super administrator email', async () => {
    const contributor = await createMockContributorUser(context, 'ana.garcia@example.com');
    const viewer = await createMockViewerUser(context, 'pablo.castillo@example.com');
    await put(contributor, true).expect(403);
    await put(viewer, true).expect(403);
    expect(stored.auth?.password?.enabled).not.toBe(true);
  });

  it("the super administrator's personal access token gets 403 WEB_SESSION_REQUIRED", async () => {
    const created = await request(server())
      .post('/api/pat')
      .set(authHeader(superAdmin.accessToken))
      .send({ name: 'ci', durationValue: 7, durationUnit: 'days' })
      .expect(201);
    const token = (created.body.data ?? created.body).token;
    expect(token).toMatch(/^pat_/);
    const res = await put(token, true).expect(403);
    expect(res.body.code).toBe('WEB_SESSION_REQUIRED');
    expect(stored.auth?.password?.enabled).not.toBe(true);
  });

  it('turning off without a single sign-on provider: 409 NO_OTHER_SIGN_IN_METHOD; it is forced on', async () => {
    ssoEnabled = false;
    expect(await providers()).toEqual({ enabled: true });
    const res = await put(superAdmin, false).expect(409);
    expect(res.body.code).toBe('NO_OTHER_SIGN_IN_METHOD');
    expect(audits.filter((a) => a.action === 'auth.password_sign_in_switched')).toEqual([]);
  });

  it('turning off when the super administrator has no single sign-on identity: 409 WOULD_LOCK_OUT_SUPER_ADMIN', async () => {
    stored = { ...DEFAULT_SYSTEM_SETTINGS, auth: { password: { enabled: true } } };
    ssoIdentities = 0;
    const res = await put(superAdmin, false).expect(409);
    expect(res.body.code).toBe('WOULD_LOCK_OUT_SUPER_ADMIN');
    expect(stored.auth.password.enabled).toBe(true);
  });

  it('400 for a body without a boolean', async () => {
    await put(superAdmin, 'yes').expect(400);
  });

  describe('the generic settings routes cannot change it', () => {
    it('PATCH /api/system-settings with a different value: 400 USE_SIGN_IN_METHOD_ROUTE', async () => {
      const res = await request(server())
        .patch('/api/system-settings')
        .set(authHeader(superAdmin.accessToken))
        .send({ auth: { password: { enabled: true } } })
        .expect(400);
      expect(res.body.code).toBe('USE_SIGN_IN_METHOD_ROUTE');
      expect(stored.auth?.password?.enabled).not.toBe(true);
      expect(await providers()).toEqual({ enabled: false });
    });

    it('PUT /api/system-settings with a different value: 400 USE_SIGN_IN_METHOD_ROUTE', async () => {
      const res = await request(server())
        .put('/api/system-settings')
        .set(authHeader(superAdmin.accessToken))
        .send({ ui: { allowUserThemeOverride: true }, features: {}, auth: { password: { enabled: true } } })
        .expect(400);
      expect(res.body.code).toBe('USE_SIGN_IN_METHOD_ROUTE');
    });

    it('PATCH of another password key keeps the stored switch', async () => {
      stored = { ...DEFAULT_SYSTEM_SETTINGS, auth: { password: { enabled: true } } };
      const res = await request(server())
        .patch('/api/system-settings')
        .set(authHeader(superAdmin.accessToken))
        .send({ auth: { password: { minLength: 14 } } })
        .expect(200);
      expect(res.body.data.auth.password).toMatchObject({ enabled: true, minLength: 14 });
      expect(stored.auth.password.enabled).toBe(true);
    });
  });

  describe('GET /api/auth/me and GET /api/admin/auth-status', () => {
    it('isSuperAdmin is true only for the super administrator', async () => {
      const me = await request(server()).get('/api/auth/me').set(authHeader(superAdmin.accessToken)).expect(200);
      expect(me.body.data.isSuperAdmin).toBe(true);
      const other = await request(server()).get('/api/auth/me').set(authHeader(otherAdmin.accessToken)).expect(200);
      expect(other.body.data.isSuperAdmin).toBe(false);
    });

    it('methods.password has enabled, setting, forced and canSwitch (no variable)', async () => {
      p().user.count.mockResolvedValue(0);
      p().userCredential.count.mockResolvedValue(0);
      const a = await request(server()).get('/api/admin/auth-status').set(authHeader(superAdmin.accessToken)).expect(200);
      expect(a.body.data.methods.password).toEqual({ enabled: false, setting: false, forced: false, canSwitch: true });
      const b = await request(server()).get('/api/admin/auth-status').set(authHeader(otherAdmin.accessToken)).expect(200);
      expect(b.body.data.methods.password.canSwitch).toBe(false);
    });
  });
});

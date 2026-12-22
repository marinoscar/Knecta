/**
 * AUTH.11 (#392, epic #381): a mixed deployment, password sign-in and a mocked
 * Google provider together. The administrator invites a single-sign-on
 * account and adds a password user, and a password user who signs in with the
 * provider lands in the same account. Email and password sign-in is the
 * `auth.password.enabled` setting (#477): the first-administrator bootstrap
 * turns it on, and the super administrator switches it through
 * `PUT /api/admin/auth/password-sign-in`. Opt-in: AUTH_E2E_IT=1.
 */
import { Client } from 'pg';
import {
  ApiClient,
  RealApp,
  Session,
  bootRealApp,
  createFreshDatabase,
  databaseName,
  describeAuthPg,
  dropDatabase,
  jwtPayload,
  migrateDatabase,
  openClient,
  seedDatabase,
  useEnvironment,
} from './helpers/auth-pg.helper';

const DB = databaseName('mixed');
const ADMIN = 'ana.root@example.com';
const ADMIN_FIRST = 'amber-falcon-river-4471';
const ADMIN_OWN = 'copper-lagoon-mesa-9032';
const INVITED = 'valentina.ortiz@example.com';
const PASSWORD_USER = 'carlos.mendoza@example.com';
const PASSWORD_USER_PASSWORD = 'violet-harbor-canyon-5518';
const OUTSIDER = 'nadie.invitado@example.com';

describeAuthPg('Mixed mode: password and single sign-on together (AUTH.11)', () => {
  let real: RealApp;
  let api: ApiClient;
  let db: Client;
  let admin: Session;
  let profile = { id: 'google-x', email: ADMIN, displayName: 'Someone' };
  let passwordUserId: string;

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {
      GOOGLE_CLIENT_ID: 'mock-client-id',
      GOOGLE_CLIENT_SECRET: 'mock-client-secret',
      GOOGLE_CALLBACK_URL: 'http://localhost:8319/api/auth/google/callback',
      INITIAL_ADMIN_AUTH: 'password',
      INITIAL_ADMIN_EMAIL: ADMIN,
      INITIAL_ADMIN_PASSWORD: ADMIN_FIRST,
    });
    real = await bootRealApp({ googleProfile: () => profile });
    api = new ApiClient(real.app);
    db = await openClient(DB);

    admin = await api.signIn(ADMIN, ADMIN_FIRST);
    expect((await api.as(admin).post('/api/auth/password/change', { newPassword: ADMIN_OWN })).status).toBe(204);
    admin = await api.renew(admin);
  }, 180_000);

  afterAll(async () => {
    await db?.end();
    await real?.close();
    await dropDatabase(DB);
  });

  it('the bootstrap gave the first administrator a password and switched the setting on (#477)', async () => {
    const { rows } = await db.query(`SELECT value FROM system_settings WHERE key = 'global'`);
    expect(rows[0].value.auth.password.enabled).toBe(true);
    const status = await api.as(admin).get('/api/admin/auth-status');
    expect(status.body.data.methods.password).toEqual({ enabled: true, setting: true, forced: false, canSwitch: true });
  });

  it('offers both methods on the providers route', async () => {
    const res = await api.send('get', '/api/auth/providers');
    expect(res.body.data).toEqual({ providers: [{ name: 'google', enabled: true }], password: { enabled: true } });
  });

  it('the administrator invites a single-sign-on account: allowlist and role, no user and no password', async () => {
    const res = await api.as(admin).post('/api/users/invitations', { email: INVITED, role: 'contributor' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email: INVITED, role: 'contributor', status: 'invited' });
    expect(res.body.data.id).toMatch(/^invite:/);

    const allow = await db.query('SELECT invited_role, claimed_by_id FROM allowed_emails WHERE email = $1', [INVITED]);
    expect(allow.rows[0]).toEqual({ invited_role: 'contributor', claimed_by_id: null });
    expect((await db.query('SELECT 1 FROM users WHERE email = $1', [INVITED])).rows).toHaveLength(0);

    const list = await api.as(admin).get('/api/users?status=invited');
    const row = list.body.data.items.find((u: any) => u.email === INVITED);
    expect(row).toMatchObject({ status: 'invited', signInMethods: [] });
  });

  it('an invited person cannot sign in with a password, only with the provider, and gets the invited role', async () => {
    expect((await api.login(INVITED, 'any-password-at-all-1234')).status).toBe(401);
    profile = { id: 'google-valentina', email: INVITED, displayName: 'Valentina Ortiz' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();
    const me = await api.as(result.session!).get('/api/auth/me');
    expect(me.body.data.roles.map((r: any) => r.name ?? r)).toEqual(['contributor']);
    expect(me.body.data.signInMethods.map((m: any) => m.provider)).toEqual(['google']);
    const list = await api.as(admin).get(`/api/users?search=${encodeURIComponent(INVITED)}`);
    expect(list.body.data.items.find((u: any) => u.email === INVITED)).toMatchObject({ status: 'active', signInMethods: ['google'] });

    // Once the person has signed in the invitation is an account: inviting again is refused.
    const again = await api.as(admin).post('/api/users/invitations', { email: INVITED, role: 'viewer' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('USER_EXISTS');
  });

  it('the administrator adds a password user from the same Users page', async () => {
    const res = await api.as(admin).post('/api/users', {
      email: PASSWORD_USER,
      role: 'viewer',
      password: PASSWORD_USER_PASSWORD,
      mustChange: false,
    });
    expect(res.status).toBe(201);
    passwordUserId = res.body.data.id;
    expect(res.body.data.signInMethods).toEqual(['local']);
    const signed = await api.signIn(PASSWORD_USER, PASSWORD_USER_PASSWORD);
    expect(signed.passwordChangeRequired).toBe(false);
    expect(jwtPayload(signed.accessToken).sub).toBe(passwordUserId);
  });

  it('a password user who signs in with the provider lands in the same account', async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
    profile = { id: 'google-carlos', email: PASSWORD_USER, displayName: 'Carlos Mendoza' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();

    expect(jwtPayload(result.session!.accessToken).sub).toBe(passwordUserId);
    expect((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(before);

    const me = await api.as(result.session!).get('/api/auth/me');
    expect(me.body.data.id).toBe(passwordUserId);
    expect(me.body.data.signInMethods.map((m: any) => m.provider).sort()).toEqual(['google', 'local']);
    expect(me.body.data.password).toMatchObject({ set: true, mustChange: false });
    expect(me.body.data.roles.map((r: any) => r.name ?? r)).toEqual(['viewer']);

    // The password still works, and both ways open the same account.
    const again = await api.signIn(PASSWORD_USER, PASSWORD_USER_PASSWORD);
    expect(jwtPayload(again.accessToken).sub).toBe(passwordUserId);
    const identities = await db.query('SELECT provider FROM user_identities WHERE user_id = $1 ORDER BY provider', [passwordUserId]);
    expect(identities.rows.map((r) => r.provider)).toEqual(['google', 'local']);
  });

  it('the allowlist applies to both methods: an unknown email gets neither', async () => {
    profile = { id: 'google-nadie', email: OUTSIDER, displayName: 'Nadie' };
    const result = await api.googleCallback();
    expect(result.session).toBeUndefined();
    expect((await api.login(OUTSIDER, 'any-password-at-all-1234')).status).toBe(401);
    expect((await db.query('SELECT 1 FROM users WHERE email = $1', [OUTSIDER])).rows).toHaveLength(0);
  });

  it('a user marked must-change gets the limited session through the provider too', async () => {
    const id = passwordUserId;
    const res = await api.as(admin).post(`/api/users/${id}/require-password-change`);
    expect(res.status).toBe(204);
    profile = { id: 'google-carlos', email: PASSWORD_USER, displayName: 'Carlos Mendoza' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();
    expect(jwtPayload(result.session!.accessToken).pcr).toBe(true);
    expect((await api.as(result.session!).get('/api/pat')).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  describe('the super administrator switches password sign-in (#477)', () => {
    const switchTo = (enabled: boolean) => api.as(admin).put('/api/admin/auth/password-sign-in', { enabled });

    it('cannot turn it off while they have no single sign-on identity', async () => {
      const res = await switchTo(false);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('WOULD_LOCK_OUT_SUPER_ADMIN');
    });

    it('another administrator cannot switch it', async () => {
      // Carlos becomes an administrator, but is not INITIAL_ADMIN_EMAIL.
      const roles = await api.as(admin).put(`/api/users/${passwordUserId}/roles`, { roleNames: ['admin', 'viewer'] });
      expect([200, 204]).toContain(roles.status);
      // He was marked must-change above: clear it for this check, then mark him again.
      const reset = await api.as(admin).put(`/api/users/${passwordUserId}/password`, {
        password: PASSWORD_USER_PASSWORD,
        mustChange: false,
      });
      expect([200, 204]).toContain(reset.status);
      const carlos = await api.signIn(PASSWORD_USER, PASSWORD_USER_PASSWORD);
      const res = await api.as(carlos).put('/api/admin/auth/password-sign-in', { enabled: false });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('SUPER_ADMIN_REQUIRED');
      const me = await api.as(carlos).get('/api/auth/me');
      expect(me.body.data.isSuperAdmin).toBe(false);
      expect((await api.as(admin).post(`/api/users/${passwordUserId}/require-password-change`)).status).toBe(204);
    });

    it('once linked to Google, turns it off: providers and password routes follow at once, the must-change mark is ignored', async () => {
      profile = { id: 'google-ana', email: ADMIN, displayName: 'Ana Root' };
      const linked = await api.googleCallback();
      expect(linked.session).toBeDefined();
      expect(jwtPayload(linked.session!.accessToken).sub).toBe((await api.as(admin).get('/api/auth/me')).body.data.id);

      const res = await switchTo(false);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ enabled: false, effective: false, forced: false });
      const audit = await db.query(
        `SELECT actor_user_id, meta FROM audit_events WHERE action = 'auth.password_sign_in_switched' ORDER BY created_at`,
      );
      expect(audit.rows.map((r) => r.meta)).toEqual([
        { enabled: true, previous: false },
        { enabled: false, previous: true },
      ]);
      expect(audit.rows[1].actor_user_id).toBe(jwtPayload(admin.accessToken).sub);

      const providers = await api.send('get', '/api/auth/providers');
      expect(providers.body.data.password).toEqual({ enabled: false });
      expect((await api.login(PASSWORD_USER, PASSWORD_USER_PASSWORD)).status).toBe(404);
      expect((await api.as(admin).post('/api/users/password/generate')).status).toBe(404);

      // Carlos was marked must-change: with passwords off his Google session is not limited.
      profile = { id: 'google-carlos', email: PASSWORD_USER, displayName: 'Carlos Mendoza' };
      const carlos = await api.googleCallback();
      expect(carlos.session).toBeDefined();
      expect(jwtPayload(carlos.session!.accessToken).pcr).toBeUndefined();
      expect((await api.as(carlos.session!).get('/api/pat')).status).toBe(200);
      expect((await api.as(carlos.session!).get('/api/auth/me')).body.data.passwordChangeRequired).toBe(false);
    });

    it('turns it on again through the route: the password form is back without a restart', async () => {
      const res = await switchTo(true);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ enabled: true, effective: true, forced: false });
      const providers = await api.send('get', '/api/auth/providers');
      expect(providers.body.data.password).toEqual({ enabled: true });
      const login = await api.login(PASSWORD_USER, PASSWORD_USER_PASSWORD);
      expect(login.status).toBe(200);
      expect(login.body.data.passwordChangeRequired).toBe(true);
    });

    it('the generic settings route cannot change it', async () => {
      const res = await api.as(admin).patch('/api/system-settings', { auth: { password: { enabled: false } } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('USE_SIGN_IN_METHOD_ROUTE');
    });
  });
});

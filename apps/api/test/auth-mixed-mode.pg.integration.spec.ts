/**
 * AUTH.11 (#392, epic #381): a mixed deployment, password sign-in and a mocked
 * Google provider together. The administrator invites a single-sign-on
 * account and adds a password user, and a password user who signs in with the
 * provider lands in the same account. Opt-in: AUTH_E2E_IT=1.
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
      AUTH_PASSWORD_ENABLED: 'true',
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
});

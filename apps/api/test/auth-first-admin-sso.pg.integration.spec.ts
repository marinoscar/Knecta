/**
 * AUTH.11 (#392, epic #381): the first administrator by single sign-on, from
 * an empty database, with a mocked Google provider and password sign-in off.
 * This is the deployment of before the epic with INITIAL_ADMIN_AUTH left at
 * its default (`sso`). Opt-in: AUTH_E2E_IT=1.
 */
import { Client } from 'pg';
import {
  ApiClient,
  RealApp,
  bootRealApp,
  createFreshDatabase,
  databaseName,
  describeAuthPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  seedDatabase,
  useEnvironment,
} from './helpers/auth-pg.helper';

const DB = databaseName('sso_first_admin');
const ADMIN = 'sofia.morales@example.com';
const STRANGER = 'pablo.castillo@example.com';
const IGNORED_PASSWORD = 'amber-falcon-river-4471';

describeAuthPg('First administrator by single sign-on (AUTH.11)', () => {
  let real: RealApp;
  let api: ApiClient;
  let db: Client;
  let profile = { id: 'google-sofia', email: ADMIN, displayName: 'Sofia Morales' };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {
      GOOGLE_CLIENT_ID: 'mock-client-id',
      GOOGLE_CLIENT_SECRET: 'mock-client-secret',
      GOOGLE_CALLBACK_URL: 'http://localhost:8319/api/auth/google/callback',
      INITIAL_ADMIN_EMAIL: ADMIN,
      // Ignored with INITIAL_ADMIN_AUTH=sso (a warning, never a user).
      INITIAL_ADMIN_PASSWORD: IGNORED_PASSWORD,
    });
    real = await bootRealApp({ googleProfile: () => profile });
    api = new ApiClient(real.app);
    db = await openClient(DB);
  }, 180_000);

  afterAll(async () => {
    await db?.end();
    await real?.close();
    await dropDatabase(DB);
  });

  it('creates nothing at start: no user and no credential until the first sign-in', async () => {
    expect((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM user_credentials')).rows[0].n).toBe(0);
    // The environment password is ignored and never printed.
    expect(real.output.text).not.toContain(IGNORED_PASSWORD);
  });

  it('shows Google only on the providers route, password off', async () => {
    const res = await api.send('get', '/api/auth/providers');
    expect(res.body.data).toEqual({ providers: [{ name: 'google', enabled: true }], password: { enabled: false } });
  });

  it('refuses a person who is not the administrator and not on the allowlist', async () => {
    profile = { id: 'google-pablo', email: STRANGER, displayName: 'Pablo Castillo' };
    const result = await api.googleCallback();
    expect(result.session).toBeUndefined();
    expect(result.error).toMatch(/not authorized/i);
    expect((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
  });

  it('makes the first person who signs in as INITIAL_ADMIN_EMAIL an Admin, with a Google identity and no password', async () => {
    profile = { id: 'google-sofia', email: ADMIN, displayName: 'Sofia Morales' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();

    const me = await api.as(result.session!).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe(ADMIN);
    expect(me.body.data.roles.map((r: any) => r.name ?? r)).toContain('admin');
    expect(me.body.data.passwordChangeRequired).toBe(false);
    expect(me.body.data.password).toMatchObject({ set: false });
    expect(me.body.data.signInMethods.map((m: any) => m.provider)).toEqual(['google']);

    const { rows } = await db.query(
      `SELECT i.provider, (SELECT count(*)::int FROM user_credentials) AS credentials
         FROM user_identities i JOIN users u ON u.id = i.user_id WHERE u.email = $1`,
      [ADMIN],
    );
    expect(rows).toEqual([{ provider: 'google', credentials: 0 }]);
  });

  it('keeps every password route answering 404 for the signed-in administrator', async () => {
    const result = await api.googleCallback();
    const as = api.as(result.session!);
    const id = (await db.query('SELECT id FROM users WHERE email = $1', [ADMIN])).rows[0].id;
    expect((await api.send('post', '/api/auth/login', { body: { email: ADMIN, password: IGNORED_PASSWORD } })).status).toBe(404);
    expect((await as.post('/api/auth/password/change', { newPassword: IGNORED_PASSWORD })).status).toBe(404);
    expect((await as.post('/api/users', { email: STRANGER, role: 'viewer', password: IGNORED_PASSWORD })).status).toBe(404);
    expect((await as.put(`/api/users/${id}/password`, { password: IGNORED_PASSWORD })).status).toBe(404);
    expect((await as.post('/api/users/password/generate')).status).toBe(404);
    // Inviting a single sign-on account still works.
    const invite = await as.post('/api/users/invitations', { email: STRANGER, role: 'viewer' });
    expect(invite.status).toBe(201);
    expect(invite.body.data).toMatchObject({ email: STRANGER, role: 'viewer', status: 'invited' });
  });

  it('gives the invited person the invited role at their first sign-in', async () => {
    profile = { id: 'google-pablo', email: STRANGER, displayName: 'Pablo Castillo' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();
    const me = await api.as(result.session!).get('/api/auth/me');
    expect(me.body.data.roles.map((r: any) => r.name ?? r)).toEqual(['viewer']);
  });
});

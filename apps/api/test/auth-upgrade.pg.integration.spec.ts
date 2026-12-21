/**
 * AUTH.11 (#392, epic #381): the upgrade test. A database as it was before
 * this epic (every migration except `20261221100000_add_user_credentials`),
 * holding a user, a session, an identity and an allowlist entry, is migrated
 * and started with no new variable (AUTH_PASSWORD_ENABLED unset, Google
 * configured, as the old `.env` had it). Users, sessions and the allowlist are
 * kept, the sign-in page is unchanged and every password route is a 404.
 * Opt-in: AUTH_E2E_IT=1.
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import {
  ApiClient,
  RealApp,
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

const DB = databaseName('upgrade');
const NEW_MIGRATION = '20261221100000_add_user_credentials';
const ADMIN = 'sofia.morales@example.com';
const MEMBER = 'mateo.rivera@example.com';
const PENDING = 'lucia.fernandez@example.com';
const GOOGLE_SUBJECT = 'google-sofia-0001';
const REFRESH_TOKEN = 'upgrade-test-refresh-token-' + 'x'.repeat(40);

describeAuthPg('Upgrade from a deployment before the password epic (AUTH.11)', () => {
  let real: RealApp;
  let api: ApiClient;
  let db: Client;
  const ids = { admin: randomUUID(), member: randomUUID() };
  let profile = { id: GOOGLE_SUBJECT, email: ADMIN, displayName: 'Sofia Morales' };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    // The release before the epic: no user_credentials table, no allowed_emails.invited_role.
    migrateDatabase(DB, { exclude: [NEW_MIGRATION] });
    seedDatabase(DB);

    db = await openClient(DB);
    expect((await db.query(`SELECT to_regclass('public.user_credentials') AS t`)).rows[0].t).toBeNull();
    const cols = await db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'allowed_emails' AND column_name = 'invited_role'`,
    );
    expect(cols.rows).toHaveLength(0);

    const role = async (name: string) => (await db.query('SELECT id FROM roles WHERE name = $1', [name])).rows[0].id;
    for (const [id, email, roleName] of [
      [ids.admin, ADMIN, 'admin'],
      [ids.member, MEMBER, 'contributor'],
    ] as const) {
      await db.query(`INSERT INTO users (id, email, is_active, created_at, updated_at) VALUES ($1, $2, true, now(), now())`, [id, email]);
      await db.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [id, await role(roleName)]);
      await db.query(
        `INSERT INTO allowed_emails (id, email, claimed_by_id, claimed_at, added_at) VALUES ($1, $2, $3, now(), now())`,
        [randomUUID(), email, id],
      );
    }
    await db.query(
      `INSERT INTO user_identities (id, user_id, provider, provider_subject, provider_email, created_at) VALUES ($1, $2, 'google', $3, $4, now())`,
      [randomUUID(), ids.admin, GOOGLE_SUBJECT, ADMIN],
    );
    await db.query(`INSERT INTO allowed_emails (id, email, added_at) VALUES ($1, $2, now())`, [randomUUID(), PENDING]);
    await db.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, now() + interval '7 days', now())`,
      [randomUUID(), ids.admin, createHash('sha256').update(REFRESH_TOKEN).digest('hex')],
    );

    // The upgrade: every migration, and a start with the old environment.
    migrateDatabase(DB);
    useEnvironment(DB, {
      GOOGLE_CLIENT_ID: 'mock-client-id',
      GOOGLE_CLIENT_SECRET: 'mock-client-secret',
      GOOGLE_CALLBACK_URL: 'http://localhost:8319/api/auth/google/callback',
      INITIAL_ADMIN_EMAIL: ADMIN,
    });
    real = await bootRealApp({ googleProfile: () => profile });
    api = new ApiClient(real.app);
  }, 240_000);

  afterAll(async () => {
    await db?.end();
    await real?.close();
    await dropDatabase(DB);
  });

  it('applied the new migration and only added to the schema', async () => {
    const applied = await db.query('SELECT migration_name FROM _prisma_migrations ORDER BY migration_name');
    expect(applied.rows.map((r) => r.migration_name)).toContain(NEW_MIGRATION);
    expect((await db.query('SELECT count(*)::int AS n FROM user_credentials')).rows[0].n).toBe(0);
    const entries = await db.query('SELECT email, invited_role FROM allowed_emails ORDER BY email');
    expect(entries.rows.map((r) => r.email)).toEqual([PENDING, MEMBER, ADMIN].sort());
    expect(entries.rows.every((r) => r.invited_role === null)).toBe(true);
  });

  it('keeps the users, their roles and the allowlist', async () => {
    const users = await db.query('SELECT id, email, is_active FROM users ORDER BY email');
    expect(users.rows).toEqual([
      { id: ids.member, email: MEMBER, is_active: true },
      { id: ids.admin, email: ADMIN, is_active: true },
    ].sort((a, b) => a.email.localeCompare(b.email)));
    const roles = await db.query(
      'SELECT u.email, r.name FROM user_roles ur JOIN users u ON u.id = ur.user_id JOIN roles r ON r.id = ur.role_id ORDER BY u.email',
    );
    expect(roles.rows).toEqual([
      { email: MEMBER, name: 'contributor' },
      { email: ADMIN, name: 'admin' },
    ].sort((a, b) => a.email.localeCompare(b.email)));
  });

  it('shows the same sign-in page as before: Google only, password off', async () => {
    const res = await api.send('get', '/api/auth/providers');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ providers: [{ name: 'google', enabled: true }], password: { enabled: false } });
    expect((await api.send('get', '/api/auth/google')).status).not.toBe(404);
  });

  it('keeps the existing session: the old refresh token still works and belongs to the same user', async () => {
    const renewed = await api.renew({ cookie: `refresh_token=${REFRESH_TOKEN}` });
    expect(jwtPayload(renewed.accessToken).sub).toBe(ids.admin);
    const me = await api.as(renewed).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe(ADMIN);
    expect(me.body.data.passwordChangeRequired).toBe(false);
  });

  it('signs the existing user in with Google into the same account', async () => {
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();
    expect(jwtPayload(result.session!.accessToken).sub).toBe(ids.admin);
    expect((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(2);
  });

  it('signs in the pending allowlist entry with the default role, as before', async () => {
    profile = { id: 'google-lucia-0003', email: PENDING, displayName: 'Lucia Fernandez' };
    const result = await api.googleCallback();
    expect(result.session).toBeDefined();
    const me = await api.as(result.session!).get('/api/auth/me');
    expect(me.body.data.roles.map((r: any) => r.name ?? r)).toEqual(['contributor']);
  });

  it('answers 404 on every password route, for the administrator too', async () => {
    const signed = await api.googleCallback();
    // Back to the administrator's profile for a token with users:write.
    profile = { id: GOOGLE_SUBJECT, email: ADMIN, displayName: 'Sofia Morales' };
    const admin = (await api.googleCallback()).session ?? signed.session!;
    const as = api.as(admin);

    const anonymous = await api.send('post', '/api/auth/login', { body: { email: ADMIN, password: 'amber-falcon-river-4471' } });
    expect(anonymous.status).toBe(404);

    const calls: Array<[string, any]> = [
      ['POST /api/auth/password/change', await as.post('/api/auth/password/change', { newPassword: 'amber-falcon-river-4471' })],
      ['POST /api/users', await as.post('/api/users', { email: 'nuevo@example.com', role: 'viewer', password: 'amber-falcon-river-4471' })],
      ['PUT /api/users/:id/password', await as.put(`/api/users/${ids.member}/password`, { password: 'amber-falcon-river-4471' })],
      ['POST /api/users/password/generate', await as.post('/api/users/password/generate')],
      ['POST /api/users/:id/unlock', await as.post(`/api/users/${ids.member}/unlock`)],
      ['POST /api/users/:id/require-password-change', await as.post(`/api/users/${ids.member}/require-password-change`)],
    ];
    for (const [name, res] of calls) expect([name, res.status]).toEqual([name, 404]);
    expect((await db.query('SELECT count(*)::int AS n FROM user_credentials')).rows[0].n).toBe(0);
    expect((await db.query(`SELECT 1 FROM users WHERE email = 'nuevo@example.com'`)).rows).toHaveLength(0);
  });

  it('keeps the rest of the administration working: user list, invitations, allowlist', async () => {
    const admin = (await api.googleCallback()).session!;
    const list = await api.as(admin).get('/api/users');
    expect(list.status).toBe(200);
    const row = list.body.data.items.find((u: any) => u.email === ADMIN);
    expect(row).toMatchObject({ status: 'active', passwordStatus: 'none', signInMethods: ['google'] });
    expect((await api.as(admin).get('/api/allowlist')).status).toBe(200);
    const status = await api.as(admin).get('/api/admin/auth-status');
    expect(status.status).toBe(200);
    expect(status.body.data.methods.password.enabled).toBe(false);
    expect(status.body.data.methods.google.enabled).toBe(true);
  });
});

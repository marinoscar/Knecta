/**
 * AUTH.11 (#392, epic #381): the password-only lifecycle and its security
 * properties, through the real HTTP API on a real PostgreSQL.
 *
 * Deployment: no OAuth provider (so email and password sign-in is forced on,
 * #477), a fresh migrated database, INITIAL_ADMIN_AUTH=password. The steps run in order and share
 * state (one lifecycle). Opt-in: AUTH_E2E_IT=1 (see helpers/auth-pg.helper.ts).
 */
import { Client } from 'pg';
import {
  ApiClient,
  RealApp,
  Session,
  bootRealApp,
  comparableResponse,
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

const DB = databaseName('lifecycle');
const ADMIN = 'ana.root@example.com';
const ADMIN_FIRST = 'amber-falcon-river-4471';
const ADMIN_OWN = 'copper-lagoon-mesa-9032';
const CARLOS = 'carlos.mendoza@example.com';
const CARLOS_OWN = 'violet-harbor-canyon-5518';
const LUCIA = 'lucia.fernandez@example.com';
const LUCIA_PASSWORD = 'sunlit-orchard-delta-3310';
const LUCIA_RESET = 'granite-meadow-ember-7782';
const DIEGO = 'diego.herrera@example.com';
const DIEGO_PASSWORD = 'maple-tundra-cobalt-2204';
const DIEGO_CHANGED = 'quartz-willow-ridge-8841';
const PABLO = 'pablo.castillo@example.com';
const ELENA = 'elena.vargas@example.com';
const SHARED_PASSWORD = 'identical-pass-phrase-6120';
const ROSA = 'rosa.navarro@example.com';
const MARTA = 'marta.quiroga@example.com';

/** Every plaintext the test sends: none may appear in a response, a log or an audit row. */
const SECRETS = [
  ADMIN_FIRST,
  ADMIN_OWN,
  CARLOS_OWN,
  LUCIA_PASSWORD,
  LUCIA_RESET,
  DIEGO_PASSWORD,
  DIEGO_CHANGED,
  SHARED_PASSWORD,
];

describeAuthPg('Password sign-in lifecycle on PostgreSQL (AUTH.11)', () => {
  let real: RealApp;
  let api: ApiClient;
  let db: Client;
  let admin: Session;
  const ids: Record<string, string> = {};

  /** Passwords learned during the run (generated ones). */
  const learned: string[] = [];

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {
      INITIAL_ADMIN_AUTH: 'password',
      INITIAL_ADMIN_EMAIL: ADMIN,
      INITIAL_ADMIN_PASSWORD: ADMIN_FIRST,
      LOG_LEVEL: 'debug',
    });
    real = await bootRealApp();
    api = new ApiClient(real.app);
    db = await openClient(DB);
  }, 180_000);

  afterAll(async () => {
    await db?.end();
    await real?.close();
    await dropDatabase(DB);
  });

  const userId = async (email: string): Promise<string> => {
    const { rows } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    return rows[0].id;
  };

  const addUser = async (email: string, role: string, password: string, mustChange: boolean) => {
    const res = await api.as(admin).post('/api/users', { email, role, password, mustChange });
    expect(res.status).toBe(201);
    ids[email] = res.body.data.id;
    return res;
  };

  describe('the first administrator, from an empty database', () => {
    it('creates the administrator at start, with an Argon2id hash marked must-change', async () => {
      const { rows } = await db.query(
        `SELECT u.id, u.is_active, c.password_hash, c.must_change, r.name AS role
           FROM users u
           JOIN user_credentials c ON c.user_id = u.id
           JOIN user_roles ur ON ur.user_id = u.id
           JOIN roles r ON r.id = ur.role_id
          WHERE u.email = $1`,
        [ADMIN],
      );
      expect(rows.map((r) => r.role)).toContain('admin');
      expect(rows[0].is_active).toBe(true);
      expect(rows[0].must_change).toBe(true);
      expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
      ids[ADMIN] = rows[0].id;
    });

    it('lists only password sign-in on the public providers route', async () => {
      const res = await api.send('get', '/api/auth/providers');
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ providers: [], password: { enabled: true } });
    });

    it('the bootstrap switched the auth.password.enabled setting on, audited with the system as actor (#477)', async () => {
      const { rows } = await db.query(`SELECT value FROM system_settings WHERE key = 'global'`);
      expect(rows[0].value.auth.password.enabled).toBe(true);
      const audit = await db.query(
        `SELECT actor_user_id, target_type, meta FROM audit_events WHERE action = 'auth.password_sign_in_switched'`,
      );
      expect(audit.rows).toEqual([
        { actor_user_id: null, target_type: 'system_settings', meta: { enabled: true, previous: false } },
      ]);
    });

    it('signs in with the environment password and is told to change it', async () => {
      const res = await api.login(ADMIN, ADMIN_FIRST);
      expect(res.status).toBe(200);
      expect(res.body.data.passwordChangeRequired).toBe(true);
      expect(jwtPayload(res.body.data.accessToken).pcr).toBe(true);
      expect(res.headers['set-cookie'].join(';')).toMatch(/refresh_token=.*HttpOnly/i);
      admin = (await api.signIn(ADMIN, ADMIN_FIRST)) as Session;
    });

    it('allows only the forced-change routes, every other route is 403 PASSWORD_CHANGE_REQUIRED', async () => {
      const as = api.as(admin);
      expect((await as.get('/api/auth/me')).status).toBe(200);
      for (const path of ['/api/users', '/api/system-settings', '/api/pat', '/api/user-settings']) {
        const res = await as.get(path);
        expect([path, res.status, res.body.code]).toEqual([path, 403, 'PASSWORD_CHANGE_REQUIRED']);
      }
      const create = await as.post('/api/users/password/generate');
      expect(create.status).toBe(403);
      expect(create.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    });

    it('rejects a new password that fails the policy', async () => {
      const res = await api.as(admin).post('/api/auth/password/change', { newPassword: 'short' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PASSWORD_POLICY');
      expect(res.body.details.failures).toContain('too_short');
    });

    it('changes the password without the current one within 10 minutes of signing in', async () => {
      const res = await api.as(admin).post('/api/auth/password/change', { newPassword: ADMIN_OWN });
      expect(res.status).toBe(204);
      const { rows } = await db.query('SELECT must_change FROM user_credentials WHERE user_id = $1', [ids[ADMIN]]);
      expect(rows[0].must_change).toBe(false);
    });

    it('issues a token without pcr after a refresh, and every route opens up', async () => {
      admin = await api.renew(admin);
      expect(jwtPayload(admin.accessToken).pcr).toBeUndefined();
      expect((await api.as(admin).get('/api/users')).status).toBe(200);
      const me = await api.as(admin).get('/api/auth/me');
      expect(me.body.data.passwordChangeRequired).toBe(false);
      expect(me.body.data.password).toMatchObject({ set: true, mustChange: false });
    });

    it('does not accept the environment password any more', async () => {
      const res = await api.login(ADMIN, ADMIN_FIRST);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
      const ok = await api.login(ADMIN, ADMIN_OWN);
      expect(ok.status).toBe(200);
      expect(ok.body.data.passwordChangeRequired).toBe(false);
    });

    it('is the super administrator, and cannot turn password sign-in off without single sign-on (#477)', async () => {
      const me = await api.as(admin).get('/api/auth/me');
      expect(me.body.data.isSuperAdmin).toBe(true);
      const status = await api.as(admin).get('/api/admin/auth-status');
      expect(status.status).toBe(200);
      expect(status.body.data.methods.password).toEqual({ enabled: true, setting: true, forced: true, canSwitch: true });
      const off = await api.as(admin).put('/api/admin/auth/password-sign-in', { enabled: false });
      expect(off.status).toBe(409);
      expect(off.body.code).toBe('NO_OTHER_SIGN_IN_METHOD');
      const { rows } = await db.query(`SELECT value FROM system_settings WHERE key = 'global'`);
      expect(rows[0].value.auth.password.enabled).toBe(true);
    });
  });

  describe('an administrator adds a user with a generated password', () => {
    let generated: string;
    let carlos: Session;

    it('generates a password that passes the policy and stores nothing', async () => {
      const before = await db.query('SELECT count(*)::int AS n FROM user_credentials');
      const res = await api.as(admin).post('/api/users/password/generate');
      expect(res.status).toBe(200);
      generated = res.body.data.password;
      learned.push(generated);
      expect(generated.length).toBeGreaterThanOrEqual(12);
      const after = await db.query('SELECT count(*)::int AS n FROM user_credentials');
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it('adds the user marked must-change and lists them with the right state', async () => {
      const res = await addUser(CARLOS, 'contributor', generated, true);
      expect(res.body.data).not.toHaveProperty('password');
      const list = await api.as(admin).get(`/api/users?search=${encodeURIComponent(CARLOS)}`);
      expect(list.status).toBe(200);
      const item = list.body.data.items.find((u: any) => u.email === CARLOS);
      expect(item).toMatchObject({ passwordStatus: 'must_change', status: 'active', signInMethods: ['local'] });
      const allow = await db.query('SELECT claimed_by_id FROM allowed_emails WHERE email = $1', [CARLOS]);
      expect(allow.rows[0].claimed_by_id).toBe(ids[CARLOS]);
    });

    it('refuses a second user with the same email', async () => {
      const res = await api.as(admin).post('/api/users', { email: CARLOS.toUpperCase(), role: 'viewer', password: generated });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('USER_EXISTS');
    });

    it('signs the user in, forces the change, and lets them choose their own', async () => {
      carlos = await api.signIn(CARLOS, generated);
      expect(carlos.passwordChangeRequired).toBe(true);
      const blocked = await api.as(carlos).get('/api/pat');
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

      const same = await api.as(carlos).post('/api/auth/password/change', { newPassword: generated });
      expect(same.status).toBe(400);
      expect(same.body.details.failures).toContain('same_as_current');

      const change = await api.as(carlos).post('/api/auth/password/change', { newPassword: CARLOS_OWN });
      expect(change.status).toBe(204);
      carlos = await api.renew(carlos);
      expect(jwtPayload(carlos.accessToken).pcr).toBeUndefined();
      expect((await api.as(carlos).get('/api/pat')).status).toBe(200);
      expect((await api.login(CARLOS, generated)).status).toBe(401);
      expect((await api.login(CARLOS, CARLOS_OWN)).status).toBe(200);
    });
  });

  describe('lockout and an administrator setting a new password', () => {
    let oldSession: Session;

    it('locks after five wrong passwords: 423 from the next attempt, even with the right password', async () => {
      await addUser(LUCIA, 'viewer', LUCIA_PASSWORD, false);
      oldSession = await api.signIn(LUCIA, LUCIA_PASSWORD);

      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) statuses.push((await api.login(LUCIA, `wrong-password-number-${i}`)).status);
      // The attempt that reaches the threshold is still a 401; the account is locked from the next one.
      expect(statuses).toEqual([401, 401, 401, 401, 401]);

      const locked = await api.login(LUCIA, LUCIA_PASSWORD);
      expect(locked.status).toBe(423);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      expect(locked.body.details.retryAfterSeconds).toBeGreaterThan(0);

      const list = await api.as(admin).get(`/api/users?search=${encodeURIComponent(LUCIA)}`);
      expect(list.body.data.items.find((u: any) => u.email === LUCIA).passwordStatus).toBe('locked');
    });

    it('an administrator sets a new password: unlocks the account and signs out its old sessions', async () => {
      const res = await api.as(admin).put(`/api/users/${ids[LUCIA]}/password`, { password: LUCIA_RESET });
      expect(res.status).toBe(204);

      const cred = await db.query(
        'SELECT failed_attempts, locked_until, must_change, set_by_id FROM user_credentials WHERE user_id = $1',
        [ids[LUCIA]],
      );
      expect(cred.rows[0]).toMatchObject({ failed_attempts: 0, locked_until: null, must_change: true, set_by_id: ids[ADMIN] });

      const refresh = await api.refresh(oldSession);
      expect(refresh.status).toBe(401);

      expect((await api.login(LUCIA, LUCIA_PASSWORD)).status).toBe(401);
      const ok = await api.login(LUCIA, LUCIA_RESET);
      expect(ok.status).toBe(200);
      expect(ok.body.data.passwordChangeRequired).toBe(true);
    });

    it('the unlock route clears a lock without changing the password', async () => {
      await addUser(ROSA, 'viewer', 'tangerine-prairie-lumen-4402', false);
      for (let i = 0; i < 5; i++) await api.login(ROSA, `not-it-${i}-not-it-${i}`);
      expect((await api.login(ROSA, 'tangerine-prairie-lumen-4402')).status).toBe(423);
      const res = await api.as(admin).post(`/api/users/${ids[ROSA]}/unlock`);
      expect(res.status).toBe(204);
      expect((await api.login(ROSA, 'tangerine-prairie-lumen-4402')).status).toBe(200);
    });
  });

  describe('change password', () => {
    it('signs out the other session and keeps the caller’s', async () => {
      await addUser(DIEGO, 'contributor', DIEGO_PASSWORD, false);
      const a = await api.signIn(DIEGO, DIEGO_PASSWORD);
      const b = await api.signIn(DIEGO, DIEGO_PASSWORD);

      const wrong = await api.as(a).post('/api/auth/password/change', { currentPassword: 'definitely-not-it-1234', newPassword: DIEGO_CHANGED });
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('INVALID_CURRENT_PASSWORD');

      const res = await api.as(a).post('/api/auth/password/change', { currentPassword: DIEGO_PASSWORD, newPassword: DIEGO_CHANGED });
      expect(res.status).toBe(204);

      // The caller's session is kept. (Presenting the revoked one is reuse and signs the user out
      // everywhere, so it goes last.)
      expect((await api.refresh(a)).status).toBe(200);
      expect((await api.refresh(b)).status).toBe(401);
      expect((await api.login(DIEGO, DIEGO_PASSWORD)).status).toBe(401);
      expect((await api.login(DIEGO, DIEGO_CHANGED)).status).toBe(200);
    });
  });

  describe('who may set a password', () => {
    let contributor: Session;
    let viewer: Session;

    beforeAll(async () => {
      contributor = await api.signIn(CARLOS, CARLOS_OWN);
      viewer = await api.signIn(DIEGO, DIEGO_CHANGED);
      // DIEGO is a contributor: make a true viewer too.
      await addUser(MARTA, 'viewer', 'basalt-glacier-orchid-6657', false);
      viewer = await api.signIn(MARTA, 'basalt-glacier-orchid-6657');
    });

    it('refuses a Contributor and a Viewer on every administrator route', async () => {
      const target = ids[LUCIA];
      for (const session of [contributor, viewer]) {
        const as = api.as(session);
        const attempts = [
          await as.put(`/api/users/${target}/password`, { password: 'overwrite-attempt-9981' }),
          await as.post('/api/users', { email: PABLO, role: 'viewer', password: 'overwrite-attempt-9981' }),
          await as.post('/api/users/password/generate'),
          await as.post(`/api/users/${target}/unlock`),
          await as.post(`/api/users/${target}/require-password-change`),
        ];
        expect(attempts.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
      }
      const { rows } = await db.query('SELECT 1 FROM users WHERE email = $1', [PABLO]);
      expect(rows).toHaveLength(0);
    });

    it('refuses an anonymous caller', async () => {
      expect((await api.send('put', `/api/users/${ids[LUCIA]}/password`, { body: { password: 'overwrite-attempt-9981' } })).status).toBe(401);
      expect((await api.send('post', '/api/auth/password/change', { body: { newPassword: 'overwrite-attempt-9981' } })).status).toBe(401);
    });

    it('has no public route that attaches a password to an email', async () => {
      const res = await api.send('post', '/api/auth/login', { body: { email: ELENA, password: 'overwrite-attempt-9981' } });
      expect(res.status).toBe(401);
      expect((await db.query('SELECT 1 FROM users WHERE email = $1', [ELENA])).rows).toHaveLength(0);
      for (const path of ['/api/auth/register', '/api/auth/signup', '/api/auth/password/reset', '/api/auth/forgot-password']) {
        const r = await api.send('post', path, { body: { email: ELENA, password: 'overwrite-attempt-9981' } });
        expect([path, r.status === 404 || r.status === 401]).toEqual([path, true]);
      }
    });

    it('refuses a personal access token on every password route (403 WEB_SESSION_REQUIRED)', async () => {
      const created = await api.as(admin).post('/api/pat', { name: 'e2e', durationValue: 1, durationUnit: 'days' });
      expect(created.status).toBe(201);
      const pat: string = created.body.data.token;
      const calls = [
        await api.send('put', `/api/users/${ids[LUCIA]}/password`, { token: pat, body: { password: 'overwrite-attempt-9981' } }),
        await api.send('post', '/api/users', { token: pat, body: { email: PABLO, role: 'viewer', password: 'overwrite-attempt-9981' } }),
        await api.send('post', '/api/users/password/generate', { token: pat }),
        await api.send('post', '/api/auth/password/change', { token: pat, body: { newPassword: 'overwrite-attempt-9981' } }),
      ];
      for (const res of calls) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('WEB_SESSION_REQUIRED');
      }
      expect(pat.startsWith('pat_')).toBe(true);
      expect((await db.query('SELECT 1 FROM users WHERE email = $1', [PABLO])).rows).toHaveLength(0);
    });

    it('does not let an administrator use the set-password route on their own account', async () => {
      const res = await api.as(admin).put(`/api/users/${ids[ADMIN]}/password`, { password: 'overwrite-attempt-9981' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('USE_CHANGE_PASSWORD');
    });
  });

  describe('sign-in never reveals whether an account exists', () => {
    it('answers a known email with a wrong password and an unknown email identically, byte for byte', async () => {
      await addUser(PABLO, 'viewer', 'lantern-sierra-pebble-1903', false);
      await db.query('UPDATE users SET is_active = false WHERE email = $1', [PABLO]);
      // A user with no password and a user not on the allowlist.
      await db.query(
        `INSERT INTO users (id, email, is_active, created_at, updated_at) VALUES (gen_random_uuid(), $1, true, now(), now())`,
        [ELENA],
      );

      const wrongPassword = await api.login(CARLOS, 'not-the-right-one-0000');
      const unknown = await api.login('nadie.existe@example.com', 'not-the-right-one-0000');
      const disabled = await api.login(PABLO, 'lantern-sierra-pebble-1903');
      const noPassword = await api.login(ELENA, 'not-the-right-one-0000');
      const notAllowed = await api.login('fuera.de.lista@example.com', 'lantern-sierra-pebble-1903');

      expect(wrongPassword.status).toBe(401);
      const reference = comparableResponse(wrongPassword);
      const body = JSON.parse(wrongPassword.text);
      expect(body.code).toBe('INVALID_CREDENTIALS');
      expect(body.message).toBe('The email or password is not correct.');
      for (const other of [unknown, disabled, noPassword, notAllowed]) {
        expect(comparableResponse(other)).toBe(reference);
      }
    });

    it('locks an unknown email exactly like a known one', async () => {
      const email = 'fantasma@example.com';
      const known: number[] = [];
      const unknown: number[] = [];
      for (let i = 0; i < 6; i++) {
        unknown.push((await api.login(email, `guess-number-${i}-abcdefg`)).status);
        known.push((await api.login(MARTA, `guess-number-${i}-abcdefg`)).status);
      }
      expect(unknown).toEqual(known);
      expect(unknown).toContain(423);
      const a = await api.login(email, 'whatever-else-12345');
      const b = await api.login(MARTA, 'whatever-else-12345');
      expect(comparableResponse(a).replace(/retryAfterSeconds\\":\d+/, '')).toBe(
        comparableResponse(b).replace(/retryAfterSeconds\\":\d+/, ''),
      );
    });
  });

  describe('how the password is stored', () => {
    it('stores an Argon2id string with its own salt: two users with one password have different hashes', async () => {
      const one = 'gemelo.uno@example.com';
      const two = 'gemelo.dos@example.com';
      await addUser(one, 'viewer', SHARED_PASSWORD, false);
      await addUser(two, 'viewer', SHARED_PASSWORD, false);

      const { rows } = await db.query(
        'SELECT user_id, password_hash FROM user_credentials WHERE user_id = ANY($1)',
        [[ids[one], ids[two]]],
      );
      expect(rows).toHaveLength(2);
      const [h1, h2] = rows.map((r) => r.password_hash as string);
      expect(h1).not.toBe(h2);
      const parse = (h: string) => {
        const m = h.match(/^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/);
        expect(m).not.toBeNull();
        return { memory: +m![1], time: +m![2], lanes: +m![3], salt: m![4], digest: m![5] };
      };
      const p1 = parse(h1);
      const p2 = parse(h2);
      expect(p1.salt).not.toBe(p2.salt);
      expect(p1.digest).not.toBe(p2.digest);
      // At or above the OWASP minimum (19 MiB, 2 iterations, 1 lane).
      expect(p1.memory).toBeGreaterThanOrEqual(19456);
      expect(p1.time).toBeGreaterThanOrEqual(2);
      expect(p1.lanes).toBeGreaterThanOrEqual(1);
      // The 16-byte salt, unpadded base64.
      expect(Buffer.from(p1.salt, 'base64').length).toBeGreaterThanOrEqual(16);

      const all = await db.query('SELECT password_hash FROM user_credentials');
      for (const row of all.rows) expect(row.password_hash).toMatch(/^\$argon2id\$/);
      // Both sign in with the same password.
      expect((await api.login(one, SHARED_PASSWORD)).status).toBe(200);
      expect((await api.login(two, SHARED_PASSWORD)).status).toBe(200);
    });
  });

  describe('no password and no hash leaks', () => {
    it('keeps every plaintext and every hash out of responses, logs and audit rows', async () => {
      const hashes = (await db.query('SELECT password_hash FROM user_credentials')).rows.map((r) => r.password_hash as string);
      expect(hashes.length).toBeGreaterThan(5);
      const secrets = [...SECRETS, ...learned];

      // Responses and headers of every call of the run.
      const transcript = api.transcript.join('\n');
      expect(transcript.length).toBeGreaterThan(10_000);
      // The generate route returns a password once, by design: it is the one place it may appear.
      const withoutGenerate = api.transcript
        .filter((t) => !t.includes('"path":"/api/users/password/generate"'))
        .join('\n');
      // Request bodies are not part of the transcript, so a plaintext can only appear where a route echoed it.
      for (const secret of secrets.filter((s) => !learned.includes(s))) {
        expect(withoutGenerate).not.toContain(secret);
      }
      expect(transcript).not.toContain('$argon2');
      for (const hash of hashes) expect(transcript).not.toContain(hash);

      // Logs: Nest logger, request logger, console.
      const logs = real.output.text;
      expect(logs.length).toBeGreaterThan(500);
      for (const secret of secrets) expect(logs).not.toContain(secret);
      expect(logs).not.toContain('$argon2');

      // Audit rows.
      const audit = await db.query('SELECT action, target_type, target_id, meta FROM audit_events');
      const auditText = JSON.stringify(audit.rows);
      for (const secret of secrets) expect(auditText).not.toContain(secret);
      expect(auditText).not.toContain('$argon2');
      const keys = new Set<string>();
      const collect = (value: unknown) => {
        if (Array.isArray(value)) value.forEach(collect);
        else if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) {
            keys.add(k.toLowerCase());
            collect(v);
          }
        }
      };
      collect(audit.rows.map((r) => r.meta));
      for (const forbidden of ['password', 'newpassword', 'currentpassword', 'passwordhash', 'password_hash', 'hash']) {
        expect(keys.has(forbidden)).toBe(false);
      }

      // The audit log is not empty: the events of this epic are there.
      const actions = new Set(audit.rows.map((r) => r.action));
      for (const action of [
        'auth.initial_admin_created',
        'auth.password_login_succeeded',
        'auth.password_login_failed',
        'auth.password_locked',
        'user.created_by_admin',
        'auth.password_set_by_admin',
        'auth.account_unlocked',
        'auth.password_changed',
      ]) {
        expect([action, actions.has(action)]).toEqual([action, true]);
      }
    });

    it('no route returns a credential column: the user list and the current user carry no hash field', async () => {
      const list = await api.as(admin).get('/api/users?pageSize=100');
      expect(JSON.stringify(list.body)).not.toMatch(/passwordHash|password_hash|argon2/i);
      const me = await api.as(admin).get('/api/auth/me');
      expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|password_hash|argon2/i);
    });
  });
});

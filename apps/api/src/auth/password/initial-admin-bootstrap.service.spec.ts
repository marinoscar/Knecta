import { Logger } from '@nestjs/common';
import { InitialAdminConfigError, InitialAdminPasswordBootstrap } from './initial-admin-bootstrap.service';
import { CredentialService } from './credential.service';
import { PasswordHasher } from './password-hasher';
import { PasswordPolicy } from './password-policy';

const ADMIN_EMAIL = 'carmen.ruiz@example.com';
const GOOD_PASSWORD = 'amber-falcon-river-4471';

function config(values: Record<string, unknown>) {
  return { get: jest.fn((key: string) => values[key]) } as any;
}

function fakePrisma() {
  const users = new Map<string, any>();
  const credentials = new Map<string, any>();
  const identities: any[] = [];
  const allowlist = new Map<string, any>();
  const audits: any[] = [];
  const roles = { contributor: { id: 'role-contributor', name: 'contributor' }, admin: { id: 'role-admin', name: 'admin' } } as any;
  const prisma: any = {
    user: {
      findFirst: jest.fn(async ({ where }: any) => {
        const email = where.email.equals.toLowerCase();
        const u = [...users.values()].find((x) => x.email.toLowerCase() === email);
        return u ? { id: u.id, email: u.email } : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const u = { id: `user-${users.size + 1}`, ...data };
        users.set(u.id, u);
        return { id: u.id, email: u.email };
      }),
    },
    role: { findUnique: jest.fn(async ({ where }: any) => roles[where.name] ?? null) },
    userCredential: {
      findUnique: jest.fn(async ({ where }: any) => credentials.get(where.userId) ?? null),
      create: jest.fn(async ({ data }: any) => {
        credentials.set(data.userId, data);
        return data;
      }),
    },
    userIdentity: { upsert: jest.fn(async ({ create }: any) => identities.push(create)) },
    allowedEmail: {
      upsert: jest.fn(async ({ where, create }: any) => allowlist.set(where.email, create)),
    },
    auditEvent: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  return { prisma, users, credentials, identities, allowlist, audits };
}

function build(values: Record<string, unknown>, db = fakePrisma()) {
  const settings = { get: jest.fn().mockResolvedValue({ minLength: 12, blockCommon: true, lockoutThreshold: 5, lockoutMinutes: 15 }) };
  const credentials = new CredentialService(db.prisma, new PasswordHasher());
  const passwordSignIn = { setSetting: jest.fn(async () => ({ previous: false, changed: true })) };
  const service = new InitialAdminPasswordBootstrap(
    db.prisma,
    config(values),
    credentials,
    new PasswordPolicy(settings as any),
    passwordSignIn as any,
  );
  return { service, db, passwordSignIn };
}

const PASSWORD_ON = {
  'auth.initialAdmin.method': 'password',
  'auth.initialAdmin.password': GOOD_PASSWORD,
  INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
};

describe('InitialAdminPasswordBootstrap', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((msg: any, ..._rest: any[]) => {
        logs.push(String(msg));
      });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // The password never reaches a log line.
    expect(logs.join('\n')).not.toContain(GOOD_PASSWORD);
  });

  describe('sso (default)', () => {
    it('is unchanged from today: creates nothing and touches no table with an unchanged .env', async () => {
      const { service, db } = build({
        INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
        'google.clientId': 'id',
        'google.clientSecret': 'secret',
      });
      await expect(service.run()).resolves.toBe('sso');
      expect(db.prisma.user.findFirst).not.toHaveBeenCalled();
      expect(db.prisma.user.create).not.toHaveBeenCalled();
      expect(db.prisma.userCredential.create).not.toHaveBeenCalled();
      expect(db.audits).toEqual([]);
    });

    it('ignores INITIAL_ADMIN_PASSWORD with a warning that does not print it', async () => {
      const { service, db } = build({
        INITIAL_ADMIN_EMAIL: ADMIN_EMAIL,
        'auth.initialAdmin.password': GOOD_PASSWORD,
        'google.clientId': 'id',
        'google.clientSecret': 'secret',
      });
      await expect(service.run()).resolves.toBe('sso');
      expect(logs.some((l) => l.includes('INITIAL_ADMIN_PASSWORD') && l.includes('ignored'))).toBe(true);
      expect(db.prisma.userCredential.create).not.toHaveBeenCalled();
    });

    it('stops when no single sign-on provider is on and the administrator does not exist', async () => {
      const { service } = build({ INITIAL_ADMIN_EMAIL: ADMIN_EMAIL });
      const error = await service.run().catch((e) => e);
      expect(error).toBeInstanceOf(InitialAdminConfigError);
      expect(error.message).toContain('INITIAL_ADMIN_AUTH');
      expect(error.message).toContain('GOOGLE_CLIENT_ID');
    });

    it('starts when no provider is on but the administrator already exists', async () => {
      const db = fakePrisma();
      db.users.set('u1', { id: 'u1', email: ADMIN_EMAIL });
      const { service } = build({ INITIAL_ADMIN_EMAIL: ADMIN_EMAIL }, db);
      await expect(service.run()).resolves.toBe('sso');
    });
  });

  describe('password', () => {
    it('creates the administrator once with must_change, Admin role, settings, allowlist claimed and local identity', async () => {
      const { service, db, passwordSignIn } = build(PASSWORD_ON);
      await expect(service.run()).resolves.toBe('user_created');
      // #477: the first administrator can sign in with it (actor system)
      expect(passwordSignIn.setSetting).toHaveBeenCalledWith(true, null);

      const [user] = [...db.users.values()];
      expect(user.email).toBe(ADMIN_EMAIL);
      expect(user.userRoles.create).toEqual(
        expect.arrayContaining([{ roleId: 'role-admin' }, { roleId: 'role-contributor' }]),
      );
      expect(user.userSettings.create.value).toBeDefined();
      expect(db.allowlist.get(ADMIN_EMAIL)).toMatchObject({ email: ADMIN_EMAIL, claimedById: user.id });
      const cred = db.credentials.get(user.id);
      expect(cred).toMatchObject({ mustChange: true, setById: null });
      expect(cred.passwordHash).toMatch(/^\$argon2id\$/);
      expect(db.identities).toEqual([expect.objectContaining({ userId: user.id, provider: 'local', providerSubject: user.id })]);
      expect(db.audits).toEqual([
        expect.objectContaining({
          action: 'auth.initial_admin_created',
          targetId: user.id,
          meta: expect.objectContaining({ method: 'password', userCreated: true }),
        }),
      ]);
      expect(JSON.stringify(db.audits)).not.toContain(GOOD_PASSWORD);

      // A restart, even with another password in the file, changes nothing.
      const { service: again, passwordSignIn: againSwitch } = build({ ...PASSWORD_ON, 'auth.initialAdmin.password': 'other-amber-falcon-9911' }, db);
      await expect(again.run()).resolves.toBe('already_has_password');
      // No password given, so the setting is left as the administrator chose it.
      expect(againSwitch.setSetting).not.toHaveBeenCalled();
      expect(db.users.size).toBe(1);
      expect(db.credentials.get(user.id).passwordHash).toBe(cred.passwordHash);
      expect(db.audits).toHaveLength(1);
    });

    it('starts without INITIAL_ADMIN_PASSWORD once the administrator has a password', async () => {
      const db = fakePrisma();
      await build(PASSWORD_ON, db).service.run();
      const { 'auth.initialAdmin.password': _removed, ...withoutPassword } = PASSWORD_ON;
      await expect(build(withoutPassword, db).service.run()).resolves.toBe('already_has_password');
    });

    it('adds only a credential to an existing user without a password', async () => {
      const db = fakePrisma();
      db.users.set('existing', { id: 'existing', email: 'Carmen.Ruiz@example.com' });
      const { service, passwordSignIn } = build(PASSWORD_ON, db);
      await expect(service.run()).resolves.toBe('credential_added');
      expect(passwordSignIn.setSetting).toHaveBeenCalledWith(true, null);
      expect(db.prisma.user.create).not.toHaveBeenCalled();
      expect(db.prisma.allowedEmail.upsert).not.toHaveBeenCalled();
      expect(db.credentials.get('existing')).toMatchObject({ mustChange: true });
      expect(db.audits[0]).toMatchObject({ targetId: 'existing', meta: expect.objectContaining({ userCreated: false }) });
    });

    it.each([
      ['an unknown value', { ...PASSWORD_ON, 'auth.initialAdmin.method': 'magic' }, 'INITIAL_ADMIN_AUTH'],
      ['no INITIAL_ADMIN_PASSWORD', { ...PASSWORD_ON, 'auth.initialAdmin.password': undefined }, 'INITIAL_ADMIN_PASSWORD'],
      ['a password that fails the policy', { ...PASSWORD_ON, 'auth.initialAdmin.password': 'password1234' }, 'INITIAL_ADMIN_PASSWORD'],
      ['a password too short', { ...PASSWORD_ON, 'auth.initialAdmin.password': 'short1' }, 'INITIAL_ADMIN_PASSWORD'],
      ['the email as password', { ...PASSWORD_ON, 'auth.initialAdmin.password': ADMIN_EMAIL }, 'INITIAL_ADMIN_PASSWORD'],
      ['no INITIAL_ADMIN_EMAIL', { ...PASSWORD_ON, INITIAL_ADMIN_EMAIL: undefined }, 'INITIAL_ADMIN_EMAIL'],
    ])('stops the start on %s, naming the variable', async (_label, values, variable) => {
      const { service, db, passwordSignIn } = build(values as any);
      const error = await service.run().catch((e) => e);
      expect(passwordSignIn.setSetting).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(InitialAdminConfigError);
      expect(error.message).toContain(variable);
      expect(error.message).not.toContain(String((values as any)['auth.initialAdmin.password'] ?? '\u0000'));
      expect(db.prisma.user.create).not.toHaveBeenCalled();
      expect(db.prisma.userCredential.create).not.toHaveBeenCalled();
    });

    it('onApplicationBootstrap rejects on a wrong combination (the API does not start)', async () => {
      const { service } = build({ ...PASSWORD_ON, 'auth.initialAdmin.password': undefined });
      await expect(service.onApplicationBootstrap()).rejects.toThrow('INITIAL_ADMIN_PASSWORD');
    });

    it('works with single sign-on configured and the setting off: it switches the setting on (#477)', async () => {
      const { service, passwordSignIn } = build({
        ...PASSWORD_ON,
        'google.clientId': 'id',
        'google.clientSecret': 'secret',
      });
      await expect(service.run()).resolves.toBe('user_created');
      expect(passwordSignIn.setSetting).toHaveBeenCalledTimes(1);
      expect(passwordSignIn.setSetting).toHaveBeenCalledWith(true, null);
    });
  });
});

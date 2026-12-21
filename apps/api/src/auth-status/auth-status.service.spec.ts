import { ConfigService } from '@nestjs/config';
import { AuthStatusService } from './auth-status.service';
import { CredentialService } from '../auth/password/credential.service';
import { PrismaService } from '../prisma/prisma.service';

function config(values: Record<string, unknown>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

const GOOGLE = { 'google.clientId': 'gid', 'google.clientSecret': 'gsecret' };
const MICROSOFT = { 'microsoft.clientId': 'mid', 'microsoft.clientSecret': 'msecret' };
const PASSWORD = { 'auth.password.enabled': true };

describe('AuthStatusService', () => {
  let prisma: { user: { count: jest.Mock; findFirst: jest.Mock } };
  let credentials: { countSummary: jest.Mock; getStatus: jest.Mock };

  beforeEach(() => {
    prisma = {
      user: {
        count: jest.fn(async (args?: any) => (args?.where ? 4 : 9)),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    credentials = {
      countSummary: jest.fn().mockResolvedValue({ withPassword: 5, locked: 1, mustChange: 2 }),
      getStatus: jest.fn().mockResolvedValue(null),
    };
  });

  const service = (values: Record<string, unknown>) =>
    new AuthStatusService(
      config(values),
      prisma as unknown as PrismaService,
      credentials as unknown as CredentialService,
    );

  it.each([
    ['google only', GOOGLE, { password: false, google: true, microsoft: false }],
    ['microsoft only', MICROSOFT, { password: false, google: false, microsoft: true }],
    ['password only', PASSWORD, { password: true, google: false, microsoft: false }],
    ['google and password', { ...GOOGLE, ...PASSWORD }, { password: true, google: true, microsoft: false }],
    ['all three', { ...GOOGLE, ...MICROSOFT, ...PASSWORD }, { password: true, google: true, microsoft: true }],
    ['google with no secret', { 'google.clientId': 'gid', ...PASSWORD }, { password: true, google: false, microsoft: false }],
  ])('methods: %s', async (_name, values, expected) => {
    const status = await service(values).getStatus();
    expect(status.methods).toEqual({
      password: { enabled: expected.password, variable: 'AUTH_PASSWORD_ENABLED' },
      google: { enabled: expected.google, variable: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' },
      microsoft: { enabled: expected.microsoft, variable: 'MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET' },
    });
  });

  it('counts users, single sign-on identities and credential states', async () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const status = await service(GOOGLE).getStatus(now);
    expect(status.users).toEqual({ total: 9, withPassword: 5, withSso: 4, locked: 1, mustChange: 2 });
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { identities: { some: { provider: { in: ['google', 'microsoft'] } } } },
    });
    expect(credentials.countSummary).toHaveBeenCalledWith(now);
  });

  it('initial admin: no email configured', async () => {
    const status = await service(GOOGLE).getStatus();
    expect(status.initialAdmin).toEqual({ email: null, method: 'sso', state: 'not_created' });
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('initial admin: not created yet', async () => {
    const status = await service({ ...PASSWORD, INITIAL_ADMIN_EMAIL: ' Ana.Garcia@Example.com ', 'auth.initialAdmin.method': 'password' }).getStatus();
    expect(status.initialAdmin).toEqual({ email: 'ana.garcia@example.com', method: 'password', state: 'not_created' });
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'ana.garcia@example.com', mode: 'insensitive' } },
      select: { id: true },
    });
  });

  it('initial admin: still on the temporary password', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    credentials.getStatus.mockResolvedValue({ set: true, mustChange: true, passwordChangedAt: null, lockedUntil: null, locked: false });
    const status = await service({ ...PASSWORD, INITIAL_ADMIN_EMAIL: 'ana.garcia@example.com', 'auth.initialAdmin.method': 'password' }).getStatus();
    expect(status.initialAdmin.state).toBe('temporary_password');
    expect(credentials.getStatus).toHaveBeenCalledWith('u1');
  });

  it('initial admin: set up (password changed)', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    credentials.getStatus.mockResolvedValue({ set: true, mustChange: false, passwordChangedAt: new Date(), lockedUntil: null, locked: false });
    const status = await service({ ...PASSWORD, INITIAL_ADMIN_EMAIL: 'ana.garcia@example.com', 'auth.initialAdmin.method': 'password' }).getStatus();
    expect(status.initialAdmin).toEqual({ email: 'ana.garcia@example.com', method: 'password', state: 'set_up' });
  });

  it('initial admin: set up through single sign-on (no password)', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'u1' });
    const status = await service({ ...GOOGLE, INITIAL_ADMIN_EMAIL: 'ana.garcia@example.com' }).getStatus();
    expect(status.initialAdmin).toEqual({ email: 'ana.garcia@example.com', method: 'sso', state: 'set_up' });
  });

  it('never returns a password or a hash', async () => {
    const status = await service({ ...GOOGLE, ...PASSWORD, INITIAL_ADMIN_PASSWORD: 'quiet-harbor-maple-7731' }).getStatus();
    const text = JSON.stringify(status);
    expect(text).not.toMatch(/passwordHash|quiet-harbor/);
  });
});

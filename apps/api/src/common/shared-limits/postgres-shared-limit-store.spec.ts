import { HttpException, Logger } from '@nestjs/common';
import { PostgresSharedLimitStore } from './postgres-shared-limit-store';
import { SharedLimitsCleanupTask } from './shared-limits-cleanup.task';
import { MAX_TRACKED_EMAILS } from './shared-limit-store';

// Atomicity and times are the database's: test/long-running/shared-limits.pg.integration.spec.ts.
describe('PostgresSharedLimitStore', () => {
  const EMAIL = 'lucia.ramirez@example.com';
  const setup = (secret = 'a-server-secret-of-at-least-32-characters') => {
    const prisma = {
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(),
      rateLimitWindow: { deleteMany: jest.fn() },
      unknownLoginAttempt: { findUnique: jest.fn(), deleteMany: jest.fn() },
    };
    const store = new PostgresSharedLimitStore(prisma as never, { get: () => secret } as never);
    return { prisma, store };
  };
  let logs: string[];

  beforeEach(() => {
    logs = [];
    jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => void logs.push(String(m)));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void logs.push(String(m)));
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses every use with 503 when the store cannot be reached, without the database message', async () => {
    const { prisma, store } = setup();
    const down = Object.assign(new Error(`Can't reach database, key ${EMAIL}`), { code: 'P1001' });
    for (const mock of [prisma.$queryRaw, prisma.$transaction, prisma.unknownLoginAttempt.findUnique]) mock.mockRejectedValue(down);
    const uses = [
      () => store.hit('auth.login', '93.184.216.34', 60_000),
      () => store.readAttempts(EMAIL),
      () => store.recordAttempt(EMAIL, (state) => ({ state, lockedNow: false })),
      () => store.useProof('client\u0000jti', new Date()),
    ];
    for (const use of uses) {
      const error = await use().then(() => null, (e: HttpException) => e);
      expect(error?.getStatus()).toBe(503);
      expect(error?.getResponse()).toEqual({ code: 'LIMITS_UNAVAILABLE', message: 'The request could not be checked. Try again later.' });
    }
    expect(logs).toEqual(Array(4).fill('The shared limit store failed (P1001)'));
  });

  it('stores a keyed hash: the same on every server with the secret, another for each use and secret', () => {
    const hash = setup().store.keyedHash('email', EMAIL);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(setup().store.keyedHash('email', EMAIL)).toBe(hash);
    expect(setup().store.keyedHash('window', EMAIL)).not.toBe(hash);
    expect(setup('another-server-secret-of-32-characters').store.keyedHash('email', EMAIL)).not.toBe(hash);
  });

  it('sends the key of a request limit only as its hash', async () => {
    const { prisma, store } = setup();
    prisma.$queryRaw.mockResolvedValue([{ hits: 1, seconds_left: 60 }]);
    await expect(store.hit('auth.login', '93.184.216.34', 60_000)).resolves.toEqual({ hits: 1, msLeft: 60_000 });
    expect(JSON.stringify(prisma.$queryRaw.mock.calls[0].slice(1))).not.toContain('93.184.216.34');
  });

  it('keeps at most MAX_TRACKED_EMAILS unknown emails, and the clean-up task never throws', async () => {
    const { prisma, store } = setup();
    await store.trimAttempts();
    expect(prisma.$executeRaw.mock.calls[0]).toContain(MAX_TRACKED_EMAILS);
    prisma.$executeRaw.mockRejectedValue(new Error('down'));
    await expect(new SharedLimitsCleanupTask(store).handleCron()).resolves.toBeUndefined();
  });
});

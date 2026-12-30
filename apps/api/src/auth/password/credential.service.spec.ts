import { CredentialService, LOCAL_PROVIDER } from './credential.service';
import { PasswordHasher } from './password-hasher';

/** A tiny in-memory stand-in for the two Prisma delegates the service uses. */
function fakePrisma() {
  const credentials = new Map<string, any>();
  const identities: any[] = [];
  const pick = (row: any, select?: any) =>
    row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row;
  const prisma: any = {
    userCredential: {
      findUnique: jest.fn(async ({ where, select }: any) => pick(credentials.get(where.userId) ?? null, select)),
      findMany: jest.fn(async ({ where, select }: any) =>
        where.userId.in.filter((id: string) => credentials.has(id)).map((id: string) => pick(credentials.get(id), select))),
      create: jest.fn(async ({ data }: any) => {
        if (credentials.has(data.userId)) throw new Error('unique');
        const row = { failedAttempts: 0, lockedUntil: null, lastFailedAt: null, mustChange: false, ...data };
        credentials.set(data.userId, row);
        return row;
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const row = credentials.get(where.userId);
        if (row) Object.assign(row, update);
        else credentials.set(where.userId, { failedAttempts: 0, lockedUntil: null, lastFailedAt: null, ...create });
        return credentials.get(where.userId);
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = credentials.get(where.userId);
        // `{ increment }` as Prisma applies it: the failed-attempt count locks the row that way (#1406).
        const values = Object.entries(data).map(([key, value]: [string, any]) =>
          [key, value?.increment === undefined ? value : row[key] + value.increment]);
        return Object.assign(row, Object.fromEntries(values));
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = credentials.get(where.userId);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      count: jest.fn(async ({ where }: any = {}) =>
        [...credentials.values()].filter((row) => {
          if (where?.mustChange !== undefined && row.mustChange !== where.mustChange) return false;
          if (where?.lockedUntil?.gt && !(row.lockedUntil && row.lockedUntil > where.lockedUntil.gt)) return false;
          const notProvider = where?.user?.identities?.none?.provider?.not;
          if (notProvider !== undefined && identities.some((i) => i.userId === row.userId && i.provider !== notProvider)) return false;
          return true;
        }).length,
      ),
    },
    userIdentity: {
      upsert: jest.fn(async ({ where, create }: any) => {
        const found = identities.find(
          (i) => i.provider === where.provider_providerSubject.provider && i.providerSubject === where.provider_providerSubject.providerSubject,
        );
        if (!found) identities.push(create);
        return found ?? create;
      }),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  return { prisma, credentials, identities };
}

describe('CredentialService', () => {
  const user = { id: '11111111-1111-1111-1111-111111111111', email: 'lucia.fernandez@example.com' };
  const settings = { lockoutThreshold: 5, lockoutMinutes: 15 };
  let hasher: PasswordHasher;

  beforeEach(() => {
    hasher = new PasswordHasher();
  });

  afterEach(() => jest.useRealTimers());

  it('getStatuses reads many users in one query, without the hash', async () => {
    const { prisma } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    const other = { id: '22222222-2222-2222-2222-222222222222', email: 'diego.herrera@example.com' };
    await service.setPassword(user, 'amber-falcon-river-4471', { mustChange: true, setById: null });
    await service.setPassword(other, 'amber-falcon-river-4471', { mustChange: false, setById: null });
    await prisma.userCredential.update({ where: { userId: other.id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });

    const statuses = await service.getStatuses([user.id, other.id, '33333333-3333-3333-3333-333333333333']);

    expect(prisma.userCredential.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.userCredential.findMany.mock.calls[0][0].select.passwordHash).toBeUndefined();
    expect(statuses.size).toBe(2);
    expect(statuses.get(user.id)).toMatchObject({ set: true, mustChange: true, locked: false });
    expect(statuses.get(other.id)).toMatchObject({ set: true, mustChange: false, locked: true });
    expect(JSON.stringify([...statuses.values()])).not.toContain('$argon2');
    await expect(service.getStatuses([])).resolves.toEqual(new Map());
  });

  it('setPassword stores a hash (never the password), must_change, setBy and the local identity', async () => {
    const { prisma, credentials, identities } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    await service.setPassword(user, 'quiet-harbor-maple-7731', { mustChange: true, setById: 'admin-id' });

    const row = credentials.get(user.id);
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(row)).not.toContain('quiet-harbor-maple-7731');
    expect(row).toMatchObject({ mustChange: true, setById: 'admin-id' });
    expect(identities).toEqual([
      { userId: user.id, provider: LOCAL_PROVIDER, providerSubject: user.id, providerEmail: user.email },
    ]);
    await expect(hasher.verify(row.passwordHash, 'quiet-harbor-maple-7731')).resolves.toBe(true);

    const status = await service.getStatus(user.id);
    expect(status).toEqual(expect.objectContaining({ set: true, mustChange: true, locked: false }));
    expect(status).not.toHaveProperty('passwordHash');
  });

  it('createIfAbsent never overwrites', async () => {
    const { prisma, credentials } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    await expect(service.createIfAbsent(user, 'first-password-abc1', { mustChange: true, setById: null })).resolves.toBe(true);
    const first = credentials.get(user.id).passwordHash;
    await expect(service.createIfAbsent(user, 'second-password-abc2', { mustChange: true, setById: null })).resolves.toBe(false);
    expect(credentials.get(user.id).passwordHash).toBe(first);
  });

  it('locks after the threshold and unlocks once the time has passed (fake timers)', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-21T10:00:00Z') });
    const { prisma } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    await service.createIfAbsent(user, 'quiet-harbor-maple-7731', { mustChange: false, setById: null });

    let last: any;
    for (let i = 0; i < 5; i++) {
      const cred = (await service.getForVerification(user.id))!;
      last = await service.recordFailure(cred, settings);
    }
    expect(last.lockedNow).toBe(true);
    expect((await service.getStatus(user.id))!.locked).toBe(true);

    jest.advanceTimersByTime(14 * 60_000);
    expect((await service.getStatus(user.id))!.locked).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect((await service.getStatus(user.id))!.locked).toBe(false);

    // The next failure starts a new run.
    const after = await service.recordFailure((await service.getForVerification(user.id))!, settings);
    expect(after).toMatchObject({ lockedNow: false, failedAttempts: 1, lockedUntil: null });
  });

  it('recordSuccess clears the counter and recomputes an old-parameter hash', async () => {
    const argon2 = await import('argon2');
    const { prisma, credentials } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    const old = await argon2.hash('quiet-harbor-maple-7731', { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    credentials.set(user.id, { userId: user.id, passwordHash: old, mustChange: false, failedAttempts: 2, lockedUntil: null, lastFailedAt: new Date() });

    const result = await service.recordSuccess((await service.getForVerification(user.id))!, 'quiet-harbor-maple-7731');
    expect(result.rehashed).toBe(true);
    const row = credentials.get(user.id);
    expect(row.passwordHash).not.toBe(old);
    expect(hasher.needsRehash(row.passwordHash)).toBe(false);
    expect(row).toMatchObject({ failedAttempts: 0, lockedUntil: null, lastFailedAt: null });
  });

  it('unlock, requireChange and mustChange', async () => {
    const { prisma, credentials } = fakePrisma();
    const service = new CredentialService(prisma, hasher);
    await expect(service.unlock(user.id)).resolves.toBe(false);
    await service.createIfAbsent(user, 'quiet-harbor-maple-7731', { mustChange: false, setById: null });
    credentials.get(user.id).lockedUntil = new Date(Date.now() + 60_000);
    credentials.get(user.id).failedAttempts = 5;
    await expect(service.unlock(user.id)).resolves.toBe(true);
    expect(credentials.get(user.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null });
    await expect(service.mustChange(user.id)).resolves.toBe(false);
    await expect(service.requireChange(user.id)).resolves.toBe(true);
    await expect(service.mustChange(user.id)).resolves.toBe(true);
  });

  it('countSummary counts passwords, current locks, required changes and password-only users, never returning a row', async () => {
    const { prisma, credentials, identities } = fakePrisma();
    // b also has Google; a and c only their `local` identity
    identities.push({ userId: 'a', provider: 'local', providerSubject: 'a' });
    identities.push({ userId: 'b', provider: 'local', providerSubject: 'b' });
    identities.push({ userId: 'b', provider: 'google', providerSubject: 'g-b' });
    const service = new CredentialService(prisma, hasher);
    const now = new Date('2026-12-21T12:00:00Z');
    credentials.set('a', { userId: 'a', passwordHash: 'h', mustChange: true, lockedUntil: null });
    credentials.set('b', { userId: 'b', passwordHash: 'h', mustChange: false, lockedUntil: new Date(now.getTime() + 60_000) });
    credentials.set('c', { userId: 'c', passwordHash: 'h', mustChange: false, lockedUntil: new Date(now.getTime() - 60_000) });
    const summary = await service.countSummary(now);
    expect(summary).toEqual({ withPassword: 3, locked: 1, mustChange: 1, passwordOnly: 2 });
    expect(JSON.stringify(summary)).not.toContain('passwordHash');
    expect(prisma.userCredential.count).toHaveBeenCalledWith({ where: { lockedUntil: { gt: now } } });
  });
});

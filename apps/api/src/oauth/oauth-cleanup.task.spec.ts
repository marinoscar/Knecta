import { DYNAMIC_CLIENT_MAX_IDLE_MS, OAuthCleanupTask } from './oauth-cleanup.task';

describe('OAuthCleanupTask', () => {
  const now = new Date('2026-12-13T04:00:00Z');

  function make() {
    const prisma: any = {
      oAuthClient: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
      oAuthPendingAuthorization: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
      oAuthAuthorizationCode: { deleteMany: jest.fn().mockResolvedValue({ count: 4 }) },
      oAuthRefreshToken: { deleteMany: jest.fn().mockResolvedValue({ count: 5 }) },
    };
    return { prisma, task: new OAuthCleanupTask(prisma) };
  }

  it('removes dynamic clients unused for 30 days and expired requests, codes and refresh tokens', async () => {
    const { prisma, task } = make();
    const result = await task.cleanup(now);
    const idleBefore = new Date(now.getTime() - DYNAMIC_CLIENT_MAX_IDLE_MS);
    expect(DYNAMIC_CLIENT_MAX_IDLE_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(prisma.oAuthClient.deleteMany).toHaveBeenCalledWith({
      where: {
        source: 'dynamic',
        OR: [{ lastUsedAt: { lt: idleBefore } }, { lastUsedAt: null, createdAt: { lt: idleBefore } }],
      },
    });
    for (const delegate of ['oAuthPendingAuthorization', 'oAuthAuthorizationCode', 'oAuthRefreshToken']) {
      expect(prisma[delegate].deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: now } } });
    }
    expect(result).toEqual({ dynamicClients: 2, pendingAuthorizations: 3, authorizationCodes: 4, refreshTokens: 5 });
  });

  it('runs daily and never throws', async () => {
    const { prisma, task } = make();
    prisma.oAuthClient.deleteMany.mockRejectedValue(new Error('db down'));
    await expect(task.handleCron()).resolves.toBeUndefined();
  });
});

import { Logger } from '@nestjs/common';
import { ModelUpgradeService } from './model-upgrade.service';
import { lockProviders, settleDefault, upgradeProvider } from './provider-models';

jest.mock('./provider-models', () => ({
  lockProviders: jest.fn(),
  settleDefault: jest.fn(),
  upgradeProvider: jest.fn(),
}));

const SECRET = 'sk-secret-value';

class DbError extends Error {
  override name = 'PrismaClientKnownRequestError';
}

/** The service over pending providers; each id is also its own stored config. */
function setup(ids: string[]) {
  const tx = {
    llmProvider: {
      findFirst: jest.fn(async ({ where }: any) => ({ id: where.id, type: 'openai', encryptedConfig: where.id })),
    },
  };
  const prisma = {
    llmProvider: { findMany: jest.fn(async () => ids.map((id) => ({ id }))) },
    $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
  };
  const providers = {
    readConfig: jest.fn((stored: string) => (stored === 'unreadable' ? null : { apiKey: SECRET, model: 'secret-model' })),
    invalidateCache: jest.fn(),
  };
  const service = new ModelUpgradeService(prisma as any, { get: () => undefined } as any, providers as any);
  return { service, prisma, tx, providers };
}

describe('ModelUpgradeService (#1387)', () => {
  let logged: unknown[][];

  beforeEach(() => {
    jest.clearAllMocks();
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
    jest.mocked(upgradeProvider).mockResolvedValue(true);
  });

  afterAll(() => jest.restoreAllMocks());

  it('finishes each provider under the lock, for nobody, and logs the count only', async () => {
    const { service, tx, providers } = setup(['one', 'two']);

    await expect(service.run()).resolves.toBe(2);

    expect(lockProviders).toHaveBeenCalledTimes(2);
    expect(jest.mocked(lockProviders).mock.invocationCallOrder[0]).toBeLessThan(tx.llmProvider.findFirst.mock.invocationCallOrder[0]);
    expect(upgradeProvider).toHaveBeenCalledWith(tx, expect.objectContaining({ id: 'one' }), expect.objectContaining({ model: 'secret-model' }), null);
    expect(settleDefault).toHaveBeenCalledTimes(2);
    expect(providers.invalidateCache).toHaveBeenCalledTimes(1);
    expect(logged).toEqual([['Made the model of 2 LLM provider(s)']]);
  });

  it('does nothing for a provider another process has done', async () => {
    const { service, tx, providers } = setup(['one']);
    tx.llmProvider.findFirst.mockResolvedValue(null as never);

    await expect(service.run()).resolves.toBe(0);

    expect(upgradeProvider).not.toHaveBeenCalled();
    expect(providers.invalidateCache).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
  });

  it('leaves a provider it cannot read or whose write fails pending, goes on, and logs ids only', async () => {
    const { service } = setup(['unreadable', 'failing', 'fine']);
    jest.mocked(upgradeProvider).mockRejectedValueOnce(new DbError(`refused ${SECRET} secret-model`));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

    expect(jest.mocked(upgradeProvider).mock.calls.map(([, provider]) => provider.id)).toEqual(['failing', 'fine']);
    expect(settleDefault).toHaveBeenCalledTimes(1);
    const text = logged.flat().join('\n');
    expect(text).toContain('LLM provider unreadable has no model yet');
    expect(text).toContain('LLM provider failing has no model yet (PrismaClientKnownRequestError)');
    expect(text).not.toMatch(/sk-secret|secret-model|Secret name/);
  });

  it('never fails the start when the database cannot be read', async () => {
    const { service, prisma } = setup([]);
    prisma.llmProvider.findMany.mockRejectedValue(new DbError(`no connection ${SECRET}`));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

    expect(logged.flat().join('\n')).toContain('PrismaClientKnownRequestError');
    expect(logged.flat().join('\n')).not.toContain(SECRET);
  });
});

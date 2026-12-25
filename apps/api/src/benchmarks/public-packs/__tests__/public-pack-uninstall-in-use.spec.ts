import { ConflictException } from '@nestjs/common';
import { PublicPackService } from '../public-pack.service';

/** #637: a model someone else built on the pack's connection stops the uninstall before anything is removed. */
describe('PublicPackService.uninstall with the connection in use', () => {
  it('refuses with CONNECTION_IN_USE and removes nothing', async () => {
    const row = { id: 'r', suiteKey: 'pack', status: 'ready', semanticModelId: 's', generatedSemanticModelId: null, connectionId: 'c' };
    const refusal = new ConflictException({ code: 'CONNECTION_IN_USE', message: 'in use' });
    const prisma = { benchmarkSuiteInstall: { findUnique: jest.fn().mockResolvedValue(row), delete: jest.fn() } };
    const suites = { assertNoLiveBenchmark: jest.fn(), assertNotGenerating: jest.fn(), removeGeneratedVariant: jest.fn(), leftoverGeneration: jest.fn().mockResolvedValue(null) };
    const connections = { assertNotInUse: jest.fn().mockRejectedValue(refusal), delete: jest.fn() };
    const registry = { unregister: jest.fn() };
    const service = Object.assign(Object.create(PublicPackService.prototype), {
      prisma,
      suites,
      connections,
      registry,
      jobs: { isRunning: () => false },
      adapter: () => ({}),
    }) as PublicPackService;

    await expect(service.uninstall('pack', { id: 'u1' } as any)).rejects.toBe(refusal);

    expect(connections.assertNotInUse).toHaveBeenCalledWith('c', ['s']);
    expect(suites.removeGeneratedVariant).not.toHaveBeenCalled();
    expect(connections.delete).not.toHaveBeenCalled();
    expect(registry.unregister).not.toHaveBeenCalled();
    expect(prisma.benchmarkSuiteInstall.delete).not.toHaveBeenCalled();
  });
});

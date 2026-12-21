import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SuiteInstallService, suiteDatabaseName } from './suite-install.service';
import { KNECTA_FIXTURE_PACK } from '../packs/knecta-fixture/pack';
import { KNECTA_SCALE_PACK } from '../packs/knecta-scale/pack';
import { readOnlyRoleName } from './suite-database';
import { SuiteRegistry } from './suite-registry';

const admin = { id: 'u1', email: 'a@x', roles: ['Admin'], isActive: true, permissions: ['benchmarks:run', 'ontologies:write'] };

function makeService(prisma: any) {
  const config = { get: jest.fn() } as any;
  return new SuiteInstallService(
    prisma,
    config,
    new SuiteRegistry(),
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { getProvider: () => ({}) } as any,
    {} as any,
  );
}

describe('suiteDatabaseName', () => {
  it('gives each suite its own database and login (BM.22): the fixture keeps BENCHMARK_DB_NAME, the scale pack adds its suffix', () => {
    expect(suiteDatabaseName('knecta_benchmark', KNECTA_FIXTURE_PACK)).toBe('knecta_benchmark');
    expect(suiteDatabaseName('knecta_benchmark', KNECTA_SCALE_PACK)).toBe('knecta_benchmark_scale');
    expect(readOnlyRoleName(suiteDatabaseName('knecta_benchmark', KNECTA_SCALE_PACK))).toBe('knecta_benchmark_scale_ro');
    expect(suiteDatabaseName('x')).toBe('x');
  });
});

describe('SuiteInstallService', () => {
  it('marks interrupted installs, restores and reloads failed with a retry at startup', async () => {
    const prisma = { benchmarkSuiteInstall: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) } };
    await makeService(prisma).onApplicationBootstrap();
    expect(prisma.benchmarkSuiteInstall.updateMany).toHaveBeenCalledWith({
      where: { status: { in: ['installing', 'restoring', 'reloading'] } },
      data: { status: 'failed', errorMessage: expect.stringContaining('Retry') },
    });
  });

  it('refuses install and restore with 403 without ontologies:write', async () => {
    const prisma = { benchmarkSuiteInstall: { findUnique: jest.fn(), create: jest.fn() } };
    const service = makeService(prisma);
    const user = { ...admin, permissions: ['benchmarks:run'] };
    await expect(service.install('knecta-fixture', user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.restore('knecta-fixture', user)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.benchmarkSuiteInstall.create).not.toHaveBeenCalled();
  });

  it('refuses a second operation while one is running (409)', async () => {
    const row = { id: 'r', suiteKey: 'knecta-fixture', status: 'installing', ontologyId: 'o', semanticModelId: 's', connectionId: 'c' };
    const prisma = {
      benchmarkSuiteInstall: { findUnique: jest.fn().mockResolvedValue(row), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      benchmark: { count: jest.fn().mockResolvedValue(0) },
    };
    const service = makeService(prisma);
    await expect(service.restore('knecta-fixture', admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.uninstall('knecta-fixture', admin)).rejects.toBeInstanceOf(ConflictException);
  });

  it('uninstall is refused with 409 while a benchmark is live', async () => {
    const row = { id: 'r', suiteKey: 'knecta-fixture', status: 'ready' };
    const prisma = {
      benchmarkSuiteInstall: { findUnique: jest.fn().mockResolvedValue(row) },
      benchmark: { count: jest.fn().mockResolvedValue(1) },
    };
    await expect(makeService(prisma).uninstall('knecta-fixture', admin)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BENCHMARK_RUNNING' }),
    });
  });
});

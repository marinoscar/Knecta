import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SuiteInstallService, suiteDatabaseName } from './suite-install.service';
import { KNECTA_FIXTURE_PACK } from '../packs/knecta-fixture/pack';
import { KNECTA_SCALE_PACK } from '../packs/knecta-scale/pack';
import { readOnlyRoleName } from './suite-database';
import { SuiteRegistry } from './suite-registry';
import { BusinessOntologyController } from '../../ontologies/business/business-ontology.controller';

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

  it('imports the pack business layer through the business import controller, and skips a pack without one (DA4.17)', async () => {
    const importer = { import: jest.fn().mockResolvedValue({ added: [], changed: [], removed: [] }) };
    const moduleRef = { get: jest.fn().mockReturnValue(importer) };
    const service = new SuiteInstallService({} as any, { get: jest.fn() } as any, new SuiteRegistry(), {} as any, {} as any, {} as any, {} as any, {} as any, moduleRef as any);
    const registry = new SuiteRegistry();
    const fixture = registry.load('knecta-fixture');
    await (service as any).importBusinessLayer(fixture, 'onto-1', 'u1');
    expect(moduleRef.get).toHaveBeenCalledWith(BusinessOntologyController, { strict: false });
    expect(importer.import).toHaveBeenCalledWith(
      'onto-1',
      expect.objectContaining({ mode: 'replace', ontology: fixture.businessLayer!.ontology, mapping: fixture.businessLayer!.mapping }),
      'u1',
    );
    importer.import.mockClear();
    await (service as any).importBusinessLayer(registry.load('knecta-scale'), 'onto-2', 'u1');
    expect(importer.import).not.toHaveBeenCalled();
  });
});

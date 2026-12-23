import { ConflictException, ForbiddenException } from '@nestjs/common';
import { SuiteInstallService, suiteDatabaseName } from './suite-install.service';
import { KNECTA_FIXTURE_PACK } from '../packs/knecta-fixture/pack';
import { KNECTA_SCALE_PACK } from '../packs/knecta-scale/pack';
import { readOnlyRoleName } from './suite-database';
import { SuiteRegistry } from './suite-registry';
import { BusinessOntologyController } from '../../ontologies/business/business-ontology.controller';
import { syncElements } from '../../semantic-models/elements/element-sync';

jest.mock('../../semantic-models/elements/element-sync', () => ({ syncElements: jest.fn() }));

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

  it('uninstall is refused before anything is deleted when someone else built a model on the suite connection (#637)', async () => {
    const row = { id: 'r', suiteKey: 'knecta-fixture', status: 'ready', ontologyId: 'o', semanticModelId: 's', generatedSemanticModelId: 'g', connectionId: 'c' };
    const prisma = {
      benchmarkSuiteInstall: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn(), delete: jest.fn() },
      benchmark: { count: jest.fn().mockResolvedValue(0) },
      ontology: { findUnique: jest.fn() },
      semanticModel: { deleteMany: jest.fn() },
    };
    const refusal = new ConflictException({ code: 'CONNECTION_IN_USE', message: 'in use' });
    const connections = { assertNotInUse: jest.fn().mockRejectedValue(refusal), delete: jest.fn() };
    const ontologies = { delete: jest.fn() };
    const service = new SuiteInstallService(prisma as any, { get: jest.fn() } as any, new SuiteRegistry(), {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    Object.assign(service, { connections, ontologies });
    const removeGenerated = jest.spyOn(service, 'removeGeneratedVariant');

    await expect(service.uninstall('knecta-fixture', admin)).rejects.toBe(refusal);

    // The suite's own models do not count against it
    expect(connections.assertNotInUse).toHaveBeenCalledWith('c', ['s', 'g']);
    expect(removeGenerated).not.toHaveBeenCalled();
    expect(ontologies.delete).not.toHaveBeenCalled();
    expect(prisma.semanticModel.deleteMany).not.toHaveBeenCalled();
    expect(connections.delete).not.toHaveBeenCalled();
    expect(prisma.benchmarkSuiteInstall.delete).not.toHaveBeenCalled();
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

  it('records the pack version on the install row after a restore (#551)', async () => {
    const version = new SuiteRegistry().load('knecta-fixture').manifest.version;
    const row = {
      id: 'r',
      suiteKey: 'knecta-fixture',
      suiteVersion: String(Number(version) - 1),
      status: 'ready',
      ontologyId: 'o',
      semanticModelId: 's',
      connectionId: 'c',
    };
    const update = jest.fn().mockResolvedValue(row);
    const prisma = {
      benchmarkSuiteInstall: {
        findUnique: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update,
      },
      benchmark: { count: jest.fn().mockResolvedValue(0) },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ model: {} }), update: jest.fn().mockResolvedValue({}) },
    };
    const ontologies = { rebuild: jest.fn().mockResolvedValue({ status: 'ready' }) };
    const service = new SuiteInstallService(prisma as any, { get: jest.fn() } as any, new SuiteRegistry(), {} as any, ontologies as any, {} as any, {} as any, {} as any, {} as any);
    // Warehouse, Neo4j, embedding and value index steps are not under test
    const internals = service as any;
    jest.spyOn(internals, 'database').mockReturnValue({
      assertPrivileges: jest.fn(),
      ensureDatabase: jest.fn(),
      loadData: jest.fn(),
      grantSelect: jest.fn(),
      fingerprint: jest.fn().mockResolvedValue('fp'),
    });
    for (const step of [
      'assertEmbeddingsAvailable',
      'assertOntologyEmbedded',
      'importBusinessLayer',
      'lastValueIndexRefresh',
      'waitForValueIndex',
      'syncExamples',
      'audit',
    ]) {
      jest.spyOn(internals, step).mockImplementation(() => undefined);
    }

    await service.restore('knecta-fixture', admin);
    await internals.jobs.get('knecta-fixture');

    expect(syncElements).toHaveBeenCalled();
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 'r' },
      data: expect.objectContaining({ status: 'ready', restoredAt: expect.any(Date), suiteVersion: String(version) }),
    });
  });
});

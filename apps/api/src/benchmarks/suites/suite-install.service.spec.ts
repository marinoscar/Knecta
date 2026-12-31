import { ConflictException, ForbiddenException } from '@nestjs/common';
import { changeHistoryTables } from '../../../test/helpers/change-history-tables';
import { fakeSuiteJobs } from '../../../test/helpers/suite-jobs.fake';
import { JobRunner } from '../../common/jobs/job-runner';
import { SuiteInstallService, suiteDatabaseName } from './suite-install.service';
import { SUITE_JOB_STEPS, type SuiteJobKind } from './suite-job-steps';
import { KNECTA_FIXTURE_PACK } from '../packs/knecta-fixture/pack';
import { KNECTA_SCALE_PACK } from '../packs/knecta-scale/pack';
import { readOnlyRoleName } from './suite-database';
import { SuiteRegistry } from './suite-registry';
import { BusinessOntologyController } from '../../ontologies/business/business-ontology.controller';
import { syncElements } from '../../semantic-models/elements/element-sync';

jest.mock('../../semantic-models/elements/element-sync', () => ({ syncElements: jest.fn(), createFirstRows: jest.fn() }));

const admin = { id: 'u1', email: 'a@x', roles: ['Admin'], isActive: true, permissions: ['benchmarks:run', 'ontologies:write'] };

function makeService(prisma: any, runner?: JobRunner) {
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
    undefined,
    runner,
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
  it('marks an operation that no job works on failed only after a long silence (#829)', async () => {
    const prisma = { benchmarkSuiteInstall: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) }, benchmarkSuiteJob: fakeSuiteJobs().table };
    const runner = new JobRunner();
    makeService(prisma, runner);
    await runner.sweep('benchmark_suite');
    expect(prisma.benchmarkSuiteInstall.updateMany).toHaveBeenCalledWith({
      where: {
        status: { in: ['installing', 'restoring', 'reloading', 'uninstalling'] },
        updatedAt: { lt: expect.any(Date) },
        jobs: { none: { slot: 'suite', status: 'running' } },
      },
      data: { status: 'failed', errorMessage: expect.stringContaining('Start it again') },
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
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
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
      semanticModel: { delete: jest.fn() },
    };
    const refusal = new ConflictException({ code: 'CONNECTION_IN_USE', message: 'in use' });
    const connections = { assertNotInUse: jest.fn().mockRejectedValue(refusal), delete: jest.fn() };
    const ontologies = { deleteAndWait: jest.fn() };
    const service = new SuiteInstallService(prisma as any, { get: jest.fn() } as any, new SuiteRegistry(), {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    Object.assign(service, { connections, ontologies });
    const removeGenerated = jest.spyOn(service, 'removeGeneratedVariant');

    await expect(service.uninstall('knecta-fixture', admin)).rejects.toBe(refusal);

    // The suite's own models do not count against it
    expect(connections.assertNotInUse).toHaveBeenCalledWith('c', ['s', 'g']);
    expect(removeGenerated).not.toHaveBeenCalled();
    expect(ontologies.deleteAndWait).not.toHaveBeenCalled();
    expect(prisma.semanticModel.delete).not.toHaveBeenCalled();
    expect(connections.delete).not.toHaveBeenCalled();
    expect(prisma.benchmarkSuiteInstall.delete).not.toHaveBeenCalled();
  });

  describe('someone built another ontology on a model of the suite (#746)', () => {
    const other = { id: 'x', name: 'Operaciones' };
    function world(modelInUse: string) {
      const row = { id: 'r', suiteKey: 'knecta-fixture', status: 'ready', ontologyId: 'o', semanticModelId: 's', generatedOntologyId: 'go', generatedSemanticModelId: 'g', connectionId: 'c' };
      const prisma = {
        benchmarkSuiteInstall: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
        benchmark: { count: jest.fn().mockResolvedValue(0) },
        ontology: {
          findUnique: jest.fn().mockResolvedValue({ id: 'o' }),
          findMany: jest.fn(async ({ where }: any) => (where.semanticModelId === modelInUse ? [other] : [])),
        },
        semanticModel: { delete: jest.fn() },
        semanticModelRun: { findFirst: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(),
      };
      const connections = { assertNotInUse: jest.fn(), delete: jest.fn() };
      const ontologies = { deleteAndWait: jest.fn() };
      const service = makeService(prisma);
      Object.assign(service, { connections, ontologies });
      const unchanged = () => {
        expect(ontologies.deleteAndWait).not.toHaveBeenCalled();
        expect(connections.delete).not.toHaveBeenCalled();
        for (const write of [prisma.$transaction, prisma.semanticModel.delete, prisma.benchmarkSuiteInstall.update, prisma.benchmarkSuiteInstall.updateMany, prisma.benchmarkSuiteInstall.delete]) {
          expect(write).not.toHaveBeenCalled();
        }
      };
      return { service, row, prisma, unchanged };
    }
    const refusal = { response: expect.objectContaining({ code: 'SEMANTIC_MODEL_IN_USE', details: { ontologies: [other], hidden: 0 } }) };

    it.each(['s', 'g'])('uninstall is refused before anything is removed (model %s)', async (modelInUse) => {
      const w = world(modelInUse);
      await expect(w.service.uninstall('knecta-fixture', admin)).rejects.toMatchObject(refusal);
      // The suite's own ontology does not count against it
      expect(w.prisma.ontology.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { semanticModelId: 's', id: { notIn: ['o'] } } }));
      w.unchanged();
    });

    it('a restore that removes the generated variant is refused before it starts', async () => {
      const w = world('g');
      await expect(w.service.restore('knecta-fixture', admin, { removeGenerated: true })).rejects.toMatchObject(refusal);
      w.unchanged();
    });

    it('removing the generated variant is refused', async () => {
      const w = world('g');
      await expect(w.service.removeGeneratedVariant(w.row as any, 'u')).rejects.toMatchObject(refusal);
      w.unchanged();
    });
  });

  it('imports the pack business layer through the business import controller, and skips a pack without one (DA4.17)', async () => {
    // The real controller, so that a changed parameter of its handler fails here (#1511)
    const importLayer = jest.fn(async (...args: any[]) => {
      // The check of the semantic model reads the person the install passes
      await expect(args[4]('model-1')).resolves.toBe(true);
      return { added: [], changed: [], removed: [] };
    });
    const controller = new BusinessOntologyController({ importLayer } as any, {} as any, {} as any, {} as any);
    const levelOf = jest.fn(async (actor: { roles: string[] }) => (actor.roles.includes('admin') ? 'owner' : null));
    Object.assign(controller, { access: { levelOf } });
    const moduleRef = { get: jest.fn().mockReturnValue(controller) };
    const service = new SuiteInstallService({} as any, { get: jest.fn() } as any, new SuiteRegistry(), {} as any, {} as any, {} as any, {} as any, {} as any, moduleRef as any);
    const registry = new SuiteRegistry();
    const fixture = registry.load('knecta-fixture');
    const person = { id: 'u1', roles: ['admin'] };
    await (service as any).importBusinessLayer(fixture, 'onto-1', person);
    expect(moduleRef.get).toHaveBeenCalledWith(BusinessOntologyController, { strict: false });
    expect(levelOf).toHaveBeenCalledWith(person, 'semantic_model', 'model-1');
    expect(importLayer).toHaveBeenCalledWith(
      'onto-1',
      { mode: 'replace', ontology: fixture.businessLayer!.ontology, mapping: fixture.businessLayer!.mapping },
      undefined,
      'u1',
      expect.any(Function),
      { replaceData: true },
    );
    importLayer.mockClear();
    await (service as any).importBusinessLayer(registry.load('knecta-scale'), 'onto-2', person);
    expect(importLayer).not.toHaveBeenCalled();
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
    const jobs = fakeSuiteJobs();
    const model = { model: {}, modelVersion: 4 };
    const prisma: any = {
      benchmarkSuiteJob: jobs.table,
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'ready' }]),
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      benchmarkSuiteInstall: {
        findUnique: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update,
      },
      benchmark: { count: jest.fn().mockResolvedValue(0) },
      semanticModel: {
        findUnique: jest.fn(async () => ({ ...model })),
        update: jest.fn(async ({ data }: any) => Object.assign(model, data, { modelVersion: model.modelVersion + data.modelVersion.increment })),
      },
      semanticModelElement: { findMany: jest.fn().mockResolvedValue([]) },
      semanticModelContextPart: { findMany: jest.fn().mockResolvedValue([]) },
      ...changeHistoryTables(),
    };
    const ontologies = { rebuild: jest.fn().mockResolvedValue({ status: 'ready' }) };
    const events = { emit: jest.fn() };
    const service = new SuiteInstallService(
      prisma as any,
      { get: jest.fn() } as any,
      new SuiteRegistry(),
      {} as any,
      ontologies as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      undefined,
      events as any,
    );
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
    await service.waitForIdle('knecta-fixture');

    expect(syncElements).toHaveBeenCalled();
    // The restored model is a new version, stored with who started it and announced (#1164)
    expect(model.modelVersion).toBe(5);
    expect(prisma.changeVersion.create.mock.calls.map(([c]: any) => [c.data.version, c.data.action, c.data.actorUserId])).toEqual([
      [4, 'baseline', null],
      [5, 'suite_reinstalled', 'u1'],
    ]);
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 'r' },
      data: expect.objectContaining({ status: 'ready', restoredAt: expect.any(Date), suiteVersion: String(version) }),
    });
    expect(jobs.states()).toEqual({
      create_database: 'done',
      load_data: 'done',
      create_connection: 'skipped',
      create_model: 'done',
      build_ontology: 'done',
      index_values: 'done',
    });
  });

  describe('a suite over two connections (#649)', () => {
    const KEY = 'knecta-two-sources';
    /** Fakes keep rows in memory; each database records what was done to it. */
    function world(opts: { proof?: string; failOn?: string } = {}) {
      let row: any = null;
      const connections: any[] = [];
      const calls: string[] = [];
      const databases = new Map<string, any>();
      const elements = { tickets_to_customers: 'not_checked', tickets_to_products: 'not_checked' } as Record<string, string>;
      const sources: any[] = [];
      let version = 1;
      const semanticModelSource = {
        deleteMany: jest.fn(async () => void (sources.length = 0)),
        createMany: jest.fn(async ({ data }: any) => void sources.push(...data)),
        aggregate: jest.fn(async () => ({ _max: { position: sources.length ? sources.length - 1 : null } })),
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => sources.length),
        findMany: jest.fn(async () => sources),
      };
      const jobs = fakeSuiteJobs();
      const prisma: any = {
        benchmarkSuiteJob: jobs.table,
        benchmarkSuiteInstall: {
          findUnique: jest.fn(async () => row),
          create: jest.fn(async ({ data }: any) => (row = { id: 'row', ...data })),
          update: jest.fn(async ({ data }: any) => (row = { ...row, ...data })),
          updateMany: jest.fn(async ({ data }: any) => ((row = { ...row, ...data }), { count: 1 })),
          delete: jest.fn(async () => void (row = null)),
        },
        benchmark: { count: jest.fn(async () => 0) },
        dataConnection: {
          findFirst: jest.fn(async ({ where }: any) => connections.find((c) => c.databaseName === where.databaseName && c.username === where.username) ?? null),
          findUnique: jest.fn(async ({ where }: any) => connections.find((c) => c.id === where.id) ?? null),
        },
        semanticModel: {
          create: jest.fn(async ({ data }: any) => (sources.push(...data.sources.create), { id: 'model' })),
          findUnique: jest.fn(async () => ({ id: 'model', model: {}, modelVersion: version })),
          update: jest.fn(),
        },
        semanticModelSource,
        semanticModelContextPart: { findMany: jest.fn(async () => []) },
        ...changeHistoryTables(),
        semanticModelElement: { findMany: jest.fn(async () => []), findFirst: jest.fn(async ({ where }: any) => ({ id: `el-${where.key}`, checkStatus: elements[where.key], reasonCode: 'low_containment' })) },
        ontology: { findUnique: jest.fn(async () => ({ id: 'onto', name: 'o' })), findMany: jest.fn(async () => []) },
        semanticModelRun: { findFirst: jest.fn(async () => null) },
        $queryRaw: jest.fn(async () => [{ status: 'ready' }]),
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const recheck = {
        recheck: jest.fn(async (_model: string, id: string, expected: number) => {
          expect(expected).toBe(version);
          version += 1;
          calls.push(`prove ${id}`);
          elements[id.slice(3)] = opts.proof ?? 'passed';
        }),
      };
      const connectionsService = {
        create: jest.fn(async (dto: any) => {
          const c = { id: `conn-${connections.length + 1}`, ...dto };
          connections.push(c);
          return c;
        }),
        update: jest.fn(async (id: string) => ({ id })),
        testExisting: jest.fn(async () => ({ success: true })),
        assertNotInUse: jest.fn(),
        delete: jest.fn(async (id: string) => {
          calls.push(`delete ${id}`);
          connections.splice(connections.findIndex((c) => c.id === id), 1);
        }),
      };
      const ontologies = { rebuild: jest.fn(async () => ({ status: 'ready' })), deleteAndWait: jest.fn() };
      const service = new SuiteInstallService(prisma, { get: jest.fn() } as any, new SuiteRegistry(), connectionsService as any, ontologies as any, {} as any, {} as any, { getProvider: () => ({}) } as any, {
        get: () => recheck,
      } as any, undefined, undefined, { removeSemanticModelAndWait: async () => void calls.push('delete model') } as any);
      const internals = service as any;
      jest.spyOn(internals, 'database').mockImplementation((...args: unknown[]) => {
        const name = (args[0] as string | undefined) ?? suiteDatabaseName('bench', args[1] as any);
        if (!databases.has(name)) {
          const step = (what: string) => jest.fn(async (...a: any[]) => {
            if (opts.failOn === `${name}:${what}`) throw new Error('no space');
            calls.push(`${name}: ${what}`);
            return what === 'loadData' ? a[0].tableOrder.length : undefined;
          });
          databases.set(name, {
            databaseName: name,
            roleName: `${name}_ro`,
            assertPrivileges: step('assertPrivileges'),
            ensureDatabase: step('ensureDatabase'),
            loadData: step('loadData'),
            ensureReadOnlyRole: step('ensureReadOnlyRole'),
            verifyReadOnlyLogin: step('verifyReadOnlyLogin'),
            grantSelect: step('grantSelect'),
            dropAll: step('dropAll'),
            fingerprint: jest.fn(async () => `fp-${name}`),
          });
        }
        return databases.get(name);
      });
      jest.spyOn(internals, 'ensureBenchmarkUser').mockResolvedValue('bench-user');
      jest.spyOn(internals, 'ensureOntology').mockImplementation(async () => (calls.push('ontology'), 'onto'));
      jest.spyOn(internals, 'removeGeneratedVariant').mockResolvedValue({ ontologyId: null, semanticModelId: null });
      for (const step of ['assertOntologyEmbedded', 'importBusinessLayer', 'lastValueIndexRefresh', 'waitForValueIndex', 'syncExamples', 'audit']) {
        jest.spyOn(internals, step).mockResolvedValue(undefined);
      }
      return { service, databases, connections, connectionsService, calls, sources, prisma, jobs, recheck, row: () => row };
    }
    const MAIN = 'bench_two_sources';
    const EXTRA = 'bench_two_sources_support';

    it('installs a database, login and connection per source, proves the crossing relationships before the ontology is built', async () => {
      const w = world();
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);

      expect(w.row()).toMatchObject({ status: 'ready', errorMessage: null, databaseName: MAIN, connectionId: 'conn-1', semanticModelId: 'model', ontologyId: 'onto' });
      expect(w.connections.map((c) => [c.name, c.databaseName, c.username])).toEqual([
        ['Benchmark: Knecta two sources (ERP)', MAIN, `${MAIN}_ro`],
        ['Benchmark: Knecta two sources (Support)', EXTRA, `${EXTRA}_ro`],
      ]);
      expect(w.prisma.semanticModel.create.mock.calls[0][0].data).toMatchObject({ createdByUserId: 'bench-user', ownerUserId: 'bench-user' });
      // Each database gets its own schema and tables only
      const [erp, erpSql] = w.databases.get(MAIN).loadData.mock.calls[0];
      const [support, supportSql] = w.databases.get(EXTRA).loadData.mock.calls[0];
      expect([erp.schemaName, support.schemaName]).toEqual(['bench_erp', 'bench_support']);
      expect(erpSql).not.toContain('bench_support');
      expect(supportSql).not.toContain('bench_erp');
      // The model reads both under the keys its datasets name
      expect(w.sources.map((s) => [s.key, s.connectionId ?? s.connection?.connect?.id, s.databaseName])).toEqual([
        ['erp', 'conn-1', MAIN],
        ['support', 'conn-2', EXTRA],
      ]);
      expect(w.calls.slice(-3)).toEqual(['prove el-tickets_to_customers', 'prove el-tickets_to_products', 'ontology']);
    });

    it('builds the ontology as the person who asked, so that their access to the model is checked (#1380)', async () => {
      const w = world();
      (w.service as any).ensureOntology.mockRestore();
      const ontologies = { create: jest.fn(async () => ({ id: 'onto', status: 'ready' })) };
      Object.assign(w.service, { ontologies });
      Object.assign(w.prisma, { ontology: { ...w.prisma.ontology, update: jest.fn() } });
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      expect(ontologies.create).toHaveBeenCalledWith(expect.objectContaining({ semanticModelId: 'model' }), admin);
    });

    it('fails when a crossing relationship is not confirmed, and a retry uses the same connections', async () => {
      const w = world({ proof: 'failed' });
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      expect(w.row()).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('tickets_to_customers') });
      expect(w.calls).not.toContain('ontology');
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      expect(w.connections).toHaveLength(2);
    });

    it('keeps the first connection on record when the second database fails', async () => {
      const w = world({ failOn: `${EXTRA}:loadData` });
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      expect(w.row()).toMatchObject({ status: 'failed', connectionId: 'conn-1' });
    });

    it('reload loads both databases again; uninstall removes both, with their connections', async () => {
      const w = world();
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      const installed = w.row().dataFingerprint;
      (w.service as any).valueIndex = { scheduleRefresh: jest.fn() };
      await w.service.reloadData(KEY, admin);
      await w.service.waitForIdle(KEY);
      expect(w.row()).toMatchObject({ status: 'ready', dataFingerprint: installed });
      for (const name of [MAIN, EXTRA]) {
        expect(w.databases.get(name).loadData).toHaveBeenCalledTimes(2);
        expect(w.databases.get(name).grantSelect).toHaveBeenCalledTimes(1);
      }

      const started = await w.service.uninstall(KEY, admin);
      expect(started).toMatchObject({ status: 'uninstalling', progress: { kind: 'uninstall', status: 'running' } });
      await w.service.waitForIdle(KEY);
      expect(w.row()).toBeNull();
      expect(w.connections).toEqual([]);
      expect(w.connectionsService.assertNotInUse).toHaveBeenCalledWith('conn-2', ['model']);
      expect(w.calls.slice(-2)).toEqual([`${MAIN}: dropAll`, `${EXTRA}: dropAll`]);
      expect(w.calls.indexOf('delete model')).toBeLessThan(w.calls.indexOf('delete conn-2'));
    });

    it('the percentage of install, reload and uninstall never goes down, and ends at 100 (#829)', async () => {
      const w = world();
      const writes = w.prisma.benchmarkSuiteJob.updateMany;
      const record = writes.getMockImplementation();
      const seen = new Map<string, number[]>();
      writes.mockImplementation(async (args: any) => {
        const result = await record(args);
        const job = w.jobs.rows.find((r) => r.id === args.where.id);
        if (job) {
          const steps = SUITE_JOB_STEPS[job.kind as SuiteJobKind];
          seen.set(job.kind, [...(seen.get(job.kind) ?? []), steps.percent(job.status, steps.parse(job.steps))]);
        }
        return result;
      });
      (w.service as any).valueIndex = { scheduleRefresh: jest.fn() };
      for (const operation of ['install', 'reloadData', 'uninstall'] as const) {
        await w.service[operation](KEY, admin);
        await w.service.waitForIdle(KEY);
      }

      expect([...seen.keys()]).toEqual(['install', 'reload_data', 'uninstall']);
      for (const percents of seen.values()) {
        expect(percents).toEqual([...percents].sort((a, b) => a - b));
        expect(percents[percents.length - 1]).toBe(100);
      }
    });

    it('uninstall is refused before anything is deleted while another model reads the second connection', async () => {
      const w = world();
      await w.service.install(KEY, admin);
      await w.service.waitForIdle(KEY);
      const refusal = new ConflictException({ code: 'CONNECTION_IN_USE', message: 'in use' });
      w.connectionsService.assertNotInUse.mockImplementation(async (id: string) => {
        if (id === 'conn-2') throw refusal;
      });
      await expect(w.service.uninstall(KEY, admin)).rejects.toBe(refusal);
      expect(w.connections).toHaveLength(2);
      expect(w.calls.some((c) => c.startsWith('delete') || c.endsWith('dropAll'))).toBe(false);
    });
  });
});

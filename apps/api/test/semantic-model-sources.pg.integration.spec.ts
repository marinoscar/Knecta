/**
 * #638 against a real PostgreSQL: a generated model and its sources are one
 * write, models are read through their sources, a connection in use through any
 * source or a live run's selection stays, and a benchmark suite reinstall keeps
 * the key of its source.
 *
 * Opt-in: see test/helpers/semantic-sources-pg.helper.ts.
 */
import { randomBytes, randomUUID } from 'crypto';
import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, openClient, prismaFor } from './helpers/semantic-sources-pg.helper';
import { createPersistNode } from '../src/semantic-models/agent/nodes/persist-model';
import { storedRuns } from '../src/semantic-models/runs/__tests__/helpers/stored-runs';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { newModelSources } from '../src/semantic-models/sources/source-rows';
import { loadRunScope } from '../src/semantic-models/sources/run-sources';
import { runSelectionColumns } from '../src/semantic-models/sources/run-selection';
import { SemanticModelSourcesService } from '../src/semantic-models/sources/semantic-model-sources.service';
import { findConnectionUse, removeConnection } from '../src/connections/connection-removal';
import { DataImportsService } from '../src/data-imports/data-imports.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const DB = 'knecta_smc_sources';

async function refusal(promise: Promise<unknown>): Promise<any> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(409);
  return (error as HttpException).getResponse();
}

describeSourcesPg('Model sources on PostgreSQL (integration, #638)', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaClient;
  let db: Client;
  let service: SemanticModelsService;
  let sources: SemanticModelSourcesService;
  let userId: string;

  const asPrisma = () => prisma as unknown as PrismaService;

  const newConnection = async (name = `conn ${randomUUID()}`, dbType: 'postgresql' | 'snowflake' = 'postgresql') =>
    (await prisma.dataConnection.create({ data: { name, dbType, host: 'localhost', port: 5432, lastTestResult: true } })).id;

  /** A model reading the pairs, the first one also in the deprecated columns. */
  async function newModel(name: string, ...pairs: { connectionId: string; databaseName: string | null }[]) {
    return prisma.semanticModel.create({
      data: {
        name,
        connectionId: pairs[0].connectionId,
        databaseName: pairs[0].databaseName,
        sources: await newModelSources(prisma, pairs),
      },
    });
  }

  const newRun = (connectionIds: string[], data: Record<string, unknown> = {}) =>
    prisma.semanticModelRun.create({
      data: {
        ...runSelectionColumns(connectionIds.map((connectionId) => ({ connectionId, database: 'db', schema: 'public', table: 't' }))),
        status: 'completed',
        ...data,
      } as any,
    });

  const keysOf = async (modelId: string) => (await sources.sourcesOf(modelId)).map((s) => s.key);

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    prisma = prismaFor(DB);
    db = await openClient(DB);
    service = new SemanticModelsService(asPrisma(), undefined, undefined, undefined, storedRuns(asPrisma()));
    sources = new SemanticModelSourcesService(asPrisma());
    userId = (await prisma.user.create({ data: { email: `smc-${randomUUID()}@example.com` } })).id;
  });

  afterAll(async () => {
    await db?.end();
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  describe('the name of a new run (#643)', () => {
    const create = async (name: string, options = {}) =>
      service.startRun(
        { name, selection: [{ connectionId: await newConnection(), database: 'db', schema: 'public', table: 't' }] },
        asAdmin(userId),
        options,
      );

    it('is refused when a model has it, whatever its case and outer spaces; wildcards are plain characters', async () => {
      const connectionId = await newConnection();
      for (const name of [' Margen 100%_\\ Ñandú ', 'Costos']) await newModel(name, { connectionId, databaseName: 'db' });
      const before = await prisma.semanticModelRun.count();

      for (const name of ['margen 100%_\\ ñandú', 'COSTOS', ' costos ']) {
        expect(await refusal(create(name))).toMatchObject({ code: 'SEMANTIC_MODEL_NAME_TAKEN' });
      }
      expect(await prisma.semanticModelRun.count()).toBe(before);

      for (const name of ['Cost%', 'Costo_', '%', 'Costo']) await create(name);
      // The benchmark's generated variant is built next to the one it replaces
      await create('Costos', { trustedConnections: true, allowTakenName: true });
      expect(await prisma.semanticModelRun.count()).toBe(before + 5);
    });
  });

  describe('storing a generated model', () => {
    const state = async (connectionId: string, runId: string, name: string): Promise<any> => ({
      runId,
      ...(await loadRunScope(prisma, [{ connectionId, database: 'ventas', schema: 'public', table: 'orders' }])),
      userId,
      modelName: name,
      selectedTables: ['public.orders'],
      semanticModel: { semantic_model: [{ name: 'm', description: 'generated text', datasets: [] }] },
      failedTables: [],
      failedTableDetails: [],
      datasets: [],
      phases: [],
    });
    const persist = async (connectionId: string, runId: string, name: string) =>
      createPersistNode(asPrisma())(await state(connectionId, runId, name));
    const nothingStored = async (name: string, connectionId: string) => {
      expect(await prisma.semanticModel.count({ where: { name } })).toBe(0);
      expect(await prisma.semanticModelSource.count({ where: { connectionId } })).toBe(0);
    };
    const failOn = async (event: string, table: string, work: () => Promise<void>) => {
      await db.query(
        `CREATE OR REPLACE FUNCTION smc_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'smc forced failure'; END $$`,
      );
      await db.query(`CREATE TRIGGER smc_fail BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION smc_fail()`);
      try {
        await work();
      } finally {
        await db.query(`DROP TRIGGER smc_fail ON ${table}`);
      }
    };

    it('writes the model with its source and keeps the generated description', async () => {
      const connectionId = await newConnection('Ventas Persist');
      const run = await newRun([connectionId], { status: 'executing' });

      const { semanticModelId } = (await persist(connectionId, run.id, 'persisted')) as { semanticModelId: string };

      expect(await sources.sourcesOf(semanticModelId)).toEqual([
        { key: 'ventas-persist', connectionId, connectionName: 'Ventas Persist', dbType: 'postgresql', databaseName: 'ventas' },
      ]);
      expect((await prisma.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId } })).description).toBe('generated text');
    });

    it('lets a given description win', async () => {
      const connectionId = await newConnection();
      const run = await newRun([connectionId], { status: 'executing', plan: { kind: 'generation', description: 'given text' } });

      const { semanticModelId } = (await persist(connectionId, run.id, 'described')) as { semanticModelId: string };

      expect((await prisma.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId } })).description).toBe('given text');
    });

    it.each([
      ['the source', 'INSERT', 'semantic_model_sources'],
      ['the run, after the model and its source,', 'UPDATE', 'semantic_model_runs'],
    ])('leaves neither a model nor a source when writing %s fails', async (_label, event, table) => {
      const connectionId = await newConnection();
      const run = await newRun([connectionId], { status: 'executing' });
      const name = `failed ${table}`;

      await failOn(event, table, async () => {
        await expect(persist(connectionId, run.id, name)).rejects.toThrow('smc forced failure');
      });

      await nothingStored(name, connectionId);
    });

    it('writes nothing for a cancelled run', async () => {
      const connectionId = await newConnection();
      const run = await newRun([connectionId], { status: 'cancelled' });

      expect(await persist(connectionId, run.id, 'cancelled')).toEqual({ semanticModelId: null });

      await nothingStored('cancelled', connectionId);
      expect((await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('cancelled');
    });
  });

  describe('reading models', () => {
    let first: string;
    let second: string;
    let modelId: string;
    const query = (over: Record<string, unknown>) => ({ page: 1, pageSize: 20, sortBy: 'name', sortOrder: 'asc', ...over }) as any;

    beforeAll(async () => {
      first = await newConnection('Lectura Uno');
      second = await newConnection('Lectura Dos', 'snowflake');
      modelId = (
        await newModel('zeta orders', { connectionId: first, databaseName: 'a' }, { connectionId: second, databaseName: null })
      ).id;
      await newModel('zeta stock', { connectionId: second, databaseName: 'b' });
    });

    const expected = () => [
      { key: 'lectura-uno', connectionId: first, connectionName: 'Lectura Uno', dbType: 'postgresql', databaseName: 'a' },
      { key: 'lectura-dos', connectionId: second, connectionName: 'Lectura Dos', dbType: 'snowflake', databaseName: null },
    ];

    it('returns the sources in order on list, detail and patch', async () => {
      const listed = (await service.list(query({ search: 'zeta orders' }), asAdmin(userId))).items;
      expect(listed.map((m) => m.sources)).toEqual([expected()]);
      expect(await service.getById(modelId)).toMatchObject({ sources: expected(), connectionId: first, databaseName: 'a' });
      expect((await service.update(modelId, { description: 'changed' }, asAdmin(userId))).sources).toEqual(expected());
    });

    it('finds a model by a second source, combined with search', async () => {
      const all = await service.list(query({ connectionId: second }), asAdmin(userId));
      expect(all.items.map((m) => m.name)).toEqual(['zeta orders', 'zeta stock']);
      expect(all.total).toBe(2);
      const searched = await service.list(query({ connectionId: second, search: 'orders' }), asAdmin(userId));
      expect(searched.items.map((m) => m.name)).toEqual(['zeta orders']);
      expect((await service.list(query({ connectionId: first, search: 'stock' }), asAdmin(userId))).total).toBe(0);
    });

    it('keeps the key when the connection is renamed', async () => {
      await prisma.dataConnection.update({ where: { id: first }, data: { name: 'Otro Nombre' } });
      expect((await sources.sourcesOf(modelId))[0]).toMatchObject({ key: 'lectura-uno', connectionName: 'Otro Nombre' });
    });
  });

  describe('reading runs (#646)', () => {
    it('gives their sources and counts the parts of their context, without its text in the counts', async () => {
      const [first, second] = [await newConnection('Corrida Uno'), await newConnection('Corrida Dos', 'snowflake')];
      const model = await newModel('run sources', { connectionId: first, databaseName: 'db' }, { connectionId: second, databaseName: null });
      const semanticModelId = model.id;
      const part = (kind: string, text: string) => ({ kind, title: kind === 'file' ? 'a.md' : '', text });
      const contextParts = [part('file', 'uno ñ 🚀'), part('text', 'dos'), part('file', 'tres')];
      const whole = await newRun([second, first], { semanticModelId, contextParts, instructions: 'joined text 🚀' });
      const oldText = await newRun([first], { semanticModelId, selection: undefined, instructions: 'old' });
      const empty = await newRun([first], { semanticModelId });

      const uno = { key: 'corrida-uno', connectionId: first, connectionName: 'Corrida Uno', dbType: 'postgresql', databaseName: 'db' };
      const dos = { key: 'corrida-dos', connectionId: second, connectionName: 'Corrida Dos', dbType: 'snowflake', databaseName: 'db' };
      const expected = new Map([
        [whole.id, { sources: [dos, uno], contextSummary: { parts: 3, files: 2, characters: 'joined text 🚀'.length } }],
        [oldText.id, { sources: [uno], contextSummary: { parts: null, files: null, characters: 3 } }],
        [empty.id, { sources: [uno], contextSummary: { parts: 0, files: 0, characters: 0 } }],
      ]);

      const listed = await service.listRuns(semanticModelId, asAdmin(userId));
      const all = (await service.listAllRuns({ pageSize: 100 }, asAdmin(userId))).runs;
      expect(listed).toHaveLength(3);
      for (const [id, view] of expected) {
        for (const run of [listed.find((r) => r.id === id), all.find((r) => r.id === id), await service.getRunWithContext(id, asAdmin(userId))]) {
          expect(run).toMatchObject(view);
        }
      }
      expect(listed[0]).not.toHaveProperty('contextParts');
    });
  });

  describe('deleting a connection', () => {
    const remove = (id: string) => removeConnection(asPrisma(), id);
    const exists = async (id: string) => (await prisma.dataConnection.count({ where: { id } })) === 1;

    it('is refused while it is only a second source of a model', async () => {
      const [first, second] = [await newConnection(), await newConnection()];
      const model = await newModel('second source', { connectionId: first, databaseName: 'a' }, { connectionId: second, databaseName: 'b' });

      const body = await refusal(remove(second));

      expect(body.code).toBe('CONNECTION_IN_USE');
      expect(body.details).toEqual({ semanticModels: [{ id: model.id, name: 'second source' }], hidden: 0, activeRuns: 0 });
      expect(await exists(second)).toBe(true);
    });

    it.each(['pending', 'planning', 'executing'])('is refused while a %s run without a model names it second', async (status) => {
      const [first, second] = [await newConnection(), await newConnection()];
      const run = await newRun([first, second], { status });

      // The id as a person may type it
      const use = await findConnectionUse(asPrisma(), second.toUpperCase());
      expect(use.activeRuns).toBe(1);
      expect((await refusal(remove(second))).details).toEqual({ semanticModels: [], hidden: 0, activeRuns: 1 });
      await prisma.semanticModelRun.delete({ where: { id: run.id } });
    });

    it('names the model of a live run that names it second', async () => {
      const [first, second] = [await newConnection(), await newConnection()];
      const model = await newModel('regenerating', { connectionId: first, databaseName: 'db' });
      await newRun([first, second], { status: 'executing', semanticModelId: model.id });

      const body = await refusal(remove(second));

      expect(body.details.semanticModels).toEqual([{ id: model.id, name: 'regenerating' }]);
    });

    it('is allowed once the run ends; the run stays readable with its full selection', async () => {
      const [first, second] = [await newConnection(), await newConnection()];
      const run = await newRun([first, second], { status: 'executing' });
      await refusal(remove(second));
      await prisma.semanticModelRun.update({ where: { id: run.id }, data: { status: 'failed' } });

      await remove(second);

      expect(await exists(second)).toBe(false);
      expect((await service.getRun(run.id)).selection).toEqual([
        { connectionId: first, database: 'db', schema: 'public', table: 't' },
        { connectionId: second, database: 'db', schema: 'public', table: 't' },
      ]);
    });

    it('deleting a data import keeps its connection while it is a second source', async () => {
      const [first, imported] = [await newConnection(), await newConnection()];
      const model = await newModel('with import', { connectionId: first, databaseName: 'a' }, { connectionId: imported, databaseName: 'b' });
      const dataImport = await prisma.dataImport.create({
        data: {
          name: 'sales.csv',
          sourceFileName: 'sales.csv',
          sourceFileType: 'csv',
          sourceFileSizeBytes: 1,
          sourceStoragePath: 'data-imports/x/source/sales.csv',
          status: 'ready',
          connectionId: imported,
        },
      });
      process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || randomBytes(32).toString('base64');
      const storage = { deleteByPrefix: jest.fn().mockResolvedValue(0) };
      const imports = new DataImportsService(asPrisma(), {} as any, storage as any, {} as any, {} as any);
      const removal = jest.spyOn(prisma.dataConnection, 'delete');

      // A new run of the import first clears the previous one; then the import goes
      await (imports as any).cleanupPreviousRun(dataImport);
      await imports.delete(dataImport.id, asAdmin());

      expect(removal).not.toHaveBeenCalled();
      removal.mockRestore();
      expect(await exists(imported)).toBe(true);
      expect(await keysOf(model.id)).toHaveLength(2);
      expect(await prisma.dataImport.count({ where: { id: dataImport.id } })).toBe(0);
    });
  });

  describe('benchmark suite reinstall', () => {
    const suite = new SuiteRegistry().load('knecta-fixture');

    /** `ensureGoldModel` with the install row it would read. */
    function install(semanticModelId: string | null, connectionId: string, databaseName: string): Promise<string> {
      const client = new Proxy(prisma as any, {
        get: (target, property) =>
          property === 'benchmarkSuiteInstall'
            ? { findUnique: async () => ({ semanticModelId }) }
            : typeof target[property] === 'function'
              ? target[property].bind(target)
              : target[property],
      });
      const install = new SuiteInstallService(client, {} as any, new SuiteRegistry(), {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
      // Typed as the private method, so a type check of this file fails when its signature changes
      const gold = install as unknown as { ensureGoldModel: SuiteInstallService['ensureGoldModel'] };
      // As the service calls it for a suite with one connection, whose part has no key
      return gold.ensureGoldModel(suite, randomUUID(), [{ key: null, connectionId, databaseName }], userId, userId);
    }

    it('creates the model with a source, then points it at the new connection under the same key', async () => {
      const first = await newConnection('Suite Original');
      const modelId = await install(null, first, 'bench');
      expect(await sources.sourcesOf(modelId)).toMatchObject([{ key: 'suite-original', connectionId: first, databaseName: 'bench' }]);

      const next = await newConnection('Suite Replacement');
      expect(await install(modelId, next, 'bench_2')).toBe(modelId);

      expect(await sources.sourcesOf(modelId)).toMatchObject([
        { key: 'suite-original', connectionId: next, databaseName: 'bench_2' },
      ]);
      expect(await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).toMatchObject({
        connectionId: next,
        databaseName: 'bench_2',
      });
    });

    it('gives a model without a source one', async () => {
      const connectionId = await newConnection('Suite Bare');
      const modelId = (await prisma.semanticModel.create({ data: { name: 'bare', connectionId, databaseName: 'bench' } })).id;
      expect(await keysOf(modelId)).toEqual([]);

      await install(modelId, connectionId, 'bench');

      expect(await sources.sourcesOf(modelId)).toMatchObject([{ key: 'suite-bare', connectionId, databaseName: 'bench' }]);
    });
  });
});

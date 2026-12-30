/**
 * #644 against a real PostgreSQL: one semantic model generated from two
 * databases that hold the same table names, through the real run service, agent
 * service, discovery service, PostgreSQL driver, Prisma and merge. The chat
 * model is a stub; no paid call.
 *
 * Database A holds the application schema and the first warehouse (schema
 * `shop`); database B is the second warehouse.
 *
 * Opt-in: see test/helpers/semantic-sources-pg.helper.ts.
 *   SEMANTIC_SOURCES_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-generation.pg -w 1
 * SMC_GENERATION_IT_DATABASE_A and _B name the two databases; both are dropped
 * and created again.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, openClient, prismaFor } from './helpers/semantic-sources-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { stubLlm } from '../src/semantic-models/agent/__tests__/helpers/generation-stubs';
import { validateOssieDocument } from '../src/semantic-models/agent/osi/ossie-schema-validator';
import { readKnectaExtension } from '../src/semantic-models/agent/osi/knecta-extensions';
import { MetricRecheckService } from '../src/semantic-models/elements/metric-recheck.service';
import { createRegenerationRunSchema } from '../src/semantic-models/dto/create-regeneration-run.dto';
import { NO_PROGRESS } from '../src/semantic-models/agent/run-progress';
import { loadRegenerationContext } from '../src/semantic-models/regeneration/load-context';
import { storedRuns } from '../src/semantic-models/runs/__tests__/helpers/stored-runs';
import { SemanticModelRegenerationService } from '../src/semantic-models/regeneration/regeneration.service';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { statedSourceKey } from '../src/semantic-models/sources/dataset-source';
import { selectionOfRun } from '../src/semantic-models/sources/run-selection';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const DB_A = process.env.SMC_GENERATION_IT_DATABASE_A || 'knecta_smc_generation_a';
const DB_B = process.env.SMC_GENERATION_IT_DATABASE_B || 'knecta_smc_generation_b';

/** Values that exist in a warehouse and must reach no report, log or audit row. */
const SAMPLE_VALUES = /zq-customer-|zq-status-/;
const DOWN = { host: 'zq-unreachable-host.invalid', password: 'zq-secret-password', username: 'zq-secret-user' };
const SECRETS = /zq-unreachable-host|zq-secret/;

const warehouse = (tag: string) => `
  CREATE SCHEMA shop;
  CREATE TABLE shop.customers (id integer PRIMARY KEY, name varchar(100));
  CREATE TABLE shop.orders (id integer PRIMARY KEY, customer_id integer REFERENCES shop.customers (id),
    status varchar(30), amount numeric(10,2));
  INSERT INTO shop.customers SELECT i, 'zq-customer-${tag}-' || i FROM generate_series(1, 3) i;
  INSERT INTO shop.orders SELECT i, 1 + i % 3, 'zq-status-${tag}', 10 * i FROM generate_series(1, 9) i;
`;

const metric = (name: string, expression: string, datasets: string[]) => ({
  name, expression, datasets, description: `${name} metric`, question: `What is ${name}?`, synonyms: [],
});
const METRICS = {
  metrics: [
    metric('first_ratio', 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)', ['orders']),
    metric('second_ratio', 'SUM(shop_orders.amount) / NULLIF(COUNT(DISTINCT shop_orders.customer_id), 0)', ['shop_orders']),
    metric('cross_ratio', 'SUM(orders.amount) / NULLIF(COUNT(shop_orders.id), 0)', ['orders', 'shop_orders']),
  ],
};

describeSourcesPg('Generation over two PostgreSQL databases (integration, #644, no model call)', () => {
  jest.setTimeout(180_000);
  let prisma: PrismaClient;
  let db: Client;
  let discovery: DiscoveryService;
  let models: SemanticModelsService;
  let userId: string;
  let connA: string;
  let connB: string;
  let connDown: string;
  const logs: string[] = [];

  const asPrisma = () => prisma as unknown as PrismaService;
  const settings = { getSettings: async () => ({}) } as any;

  const newConnection = async (name: string, databaseName: string, at = { host: pgSettings.host, port: pgSettings.port, username: pgSettings.user, password: pgSettings.password }) =>
    (
      await prisma.dataConnection.create({
        data: {
          name, dbType: 'postgresql', host: at.host, port: at.port, databaseName, username: at.username,
          encryptedCredential: encrypt(at.password, getEncryptionKey()), useSsl: false, lastTestResult: true,
        },
      })
    ).id;

  const selection = (connectionId: string, database: string, tables = ['orders', 'customers']) =>
    tables.map((table) => ({ connectionId, database, schema: 'shop', table }));

  /** The work of a stored run. */
  async function execute(runId: string, regeneration?: SemanticModelRegenerationService) {
    const run = await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
    const llm = stubLlm({}, METRICS);
    const agent = new AgentService(
      discovery,
      asPrisma(),
      { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: llm, info: {} }) } as any,
      settings,
      { getSpecText: async () => '' } as any,
    );
    const context = regeneration ? await loadRegenerationContext(asPrisma(), run) : null;
    const events: object[] = [];
    const { graph, initialState } = await agent.createAgentGraph(
      selectionOfRun(run), userId, runId, NO_PROGRESS, (e) => events.push(e), undefined, run.name ?? undefined, undefined, context,
    );
    const final = await graph.invoke(initialState as any);
    return { final, events, run: await prisma.semanticModelRun.findUniqueOrThrow({ where: { id: runId } }) };
  }

  async function generate(name: string, tables: ReturnType<typeof selection>) {
    const { id } = await models.createRun({ name, selection: tables } as any, asAdmin(userId));
    const result = await execute(id);
    const model = result.run.semanticModelId
      ? await prisma.semanticModel.findUniqueOrThrow({ where: { id: result.run.semanticModelId } })
      : null;
    return { ...result, model };
  }

  const sourcesOf = (semanticModelId: string) =>
    prisma.semanticModelSource.findMany({ where: { semanticModelId }, orderBy: { position: 'asc' } });
  const definition = (model: any) => model.model.semantic_model[0];
  const auditRows = () => prisma.auditEvent.findMany();
  const spies = () => ({
    validate: jest.spyOn(discovery, 'validateQuery'),
    execute: jest.spyOn(discovery, 'executeQuery'),
    proof: jest.spyOn(discovery, 'runRelationshipProof'),
  });

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smc-644-generation-it-key-32byte';
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args)));
    }
    await createFreshDatabase(DB_A);
    await createFreshDatabase(DB_B);
    migrateDatabase(DB_A);
    db = await openClient(DB_A);
    await db.query(warehouse('a'));
    const second = await openClient(DB_B);
    await second.query(warehouse('b'));
    await second.end();

    prisma = prismaFor(DB_A);
    discovery = new DiscoveryService(asPrisma());
    models = new SemanticModelsService(asPrisma(), undefined, undefined, undefined, storedRuns(asPrisma()));
    userId = (await prisma.user.create({ data: { email: `smc-${randomUUID()}@example.com` } })).id;
    connA = await newConnection('Alpha', DB_A);
    connB = await newConnection('Beta', DB_B);
    connDown = await newConnection('Gamma', DB_B, { ...DOWN, port: 5432 });
  });

  afterAll(async () => {
    await db?.end();
    await prisma?.$disconnect();
    await dropDatabase(DB_A);
    await dropDatabase(DB_B);
    jest.restoreAllMocks();
  });

  describe('one model from two databases', () => {
    let result: Awaited<ReturnType<typeof generate>>;
    let calls: { validate: unknown[][]; proof: unknown[][] };

    beforeAll(async () => {
      const spy = spies();
      result = await generate('Two databases', [...selection(connA, DB_A), ...selection(connB, DB_B)]);
      calls = { validate: [...spy.validate.mock.calls], proof: [...spy.proof.mock.calls] };
    });

    it('stores one valid Ossie 0.1.1 document and a source per database', async () => {
      expect(result.run.status).toBe('completed');
      expect(validateOssieDocument(result.model!.model)).toMatchObject({ valid: true });
      expect(result.model!.specValid).toBe(true);
      expect((await sourcesOf(result.model!.id)).map((s) => [s.key, s.connectionId, s.databaseName, s.position])).toEqual([
        ['alpha', connA, DB_A, 0],
        ['beta', connB, DB_B, 1],
      ]);
    });

    it('names the two orders tables apart, each dataset with its source key', () => {
      expect(definition(result.model).datasets.map((d: any) => [d.name, d.source, statedSourceKey(d)])).toEqual([
        ['orders', `${DB_A}.shop.orders`, 'alpha'],
        ['customers', `${DB_A}.shop.customers`, 'alpha'],
        ['shop_orders', `${DB_B}.shop.orders`, 'beta'],
        ['shop_customers', `${DB_B}.shop.customers`, 'beta'],
      ]);
    });

    it('proves each relationship in its own database', async () => {
      const where = new Set(calls.proof.map(([connectionId, database]) => `${connectionId} ${database}`));
      expect(where).toEqual(new Set([`${connA} ${DB_A}`, `${connB} ${DB_B}`]));
      // Those between the two databases are compared on sampled keys, and too small here to prove (#645)
      const between = definition(result.model).relationships.filter((r: any) => readKnectaExtension(r).cross_source === true);
      const inside = definition(result.model).relationships.filter((r: any) => !between.includes(r));
      expect(inside.map((r: any) => [r.from, r.to]).sort()).toEqual([
        ['orders', 'customers'],
        ['shop_orders', 'shop_customers'],
      ]);
      const rows = await prisma.semanticModelElement.findMany({ where: { semanticModelId: result.model!.id, kind: 'relationship' } });
      const statusOf = (r: any) => rows.find((row) => row.key === r.name)!;
      expect(inside.map((r: any) => statusOf(r).checkStatus)).toEqual(['passed', 'passed']);
      for (const r of between) expect(statusOf(r)).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'sample_too_small' });
    });

    it('keeps the cross-source metric unchecked and runs only the two others, each in its database', async () => {
      const rows = await prisma.semanticModelElement.findMany({ where: { semanticModelId: result.model!.id, kind: 'metric' } });
      expect(Object.fromEntries(rows.map((r) => [r.key, [r.reviewStatus, r.checkStatus, r.reasonCode, r.inModel]]))).toEqual({
        first_ratio: ['needs_review', 'passed', null, true],
        second_ratio: ['needs_review', 'passed', null, true],
        cross_ratio: ['needs_review', 'not_checked', 'cross_source_metric', true],
      });
      expect(calls.validate.map(([connectionId]) => connectionId).sort()).toEqual([connA, connB].sort());
      expect(calls.validate.map(([, statement]) => String(statement)).filter((s) => /COUNT\s*\(\s*[^)]*\bid\b/i.test(s))).toEqual([]);
    });

    it('does not run it on "Check again" either', async () => {
      const row = await prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: result.model!.id, key: 'cross_ratio' } });
      const spy = spies();
      spy.validate.mockClear();
      spy.execute.mockClear();

      const checked = await new MetricRecheckService(asPrisma(), discovery, settings).recheck(
        result.model!.id, row.id, result.model!.modelVersion, asAdmin(userId),
      );

      expect(checked.element).toMatchObject({ checkStatus: 'not_checked', reasonCode: 'cross_source_metric' });
      expect(spy.validate).not.toHaveBeenCalled();
      expect(spy.execute).not.toHaveBeenCalled();
    });

    it('reports each source and no sample value in the report, the audit rows or the logs', async () => {
      const report = result.run.report as any;
      expect(report.sources.map((s: any) => [s.sourceKey, s.tables, s.failedTables])).toEqual([
        ['alpha', 2, 0],
        ['beta', 2, 0],
      ]);
      expect(JSON.stringify([report, await auditRows(), result.events])).not.toMatch(SAMPLE_VALUES);
      expect(logs.join('\n')).not.toMatch(SAMPLE_VALUES);
    });
  });

  describe('a database other than the one saved on the connection (#892)', () => {
    /** Both databases have the tables; the number of orders tells which one was read. */
    const ORDERS_IN_B = 9 + 11;

    it('is the one the run lists, profiles, proves and dry-runs, and the source of the model', async () => {
      const b = await openClient(DB_B);
      await b.query(`INSERT INTO shop.orders SELECT i, 1 + i % 3, 'zq-status-b', 10 * i FROM generate_series(10, 20) i`);
      const spy = spies();
      const profile = jest.spyOn(discovery, 'profileColumnStats');
      const columns = jest.spyOn(discovery, 'listColumns');
      for (const s of [...Object.values(spy), profile, columns]) s.mockClear();
      try {
        // Alpha is saved on A
        const result = await generate('Another database', selection(connA, DB_B));

        expect(result.run.status).toBe('completed');
        expect((result.run.report as any).datasets.failed).toEqual([]);
        expect((await sourcesOf(result.model!.id)).map((s) => [s.connectionId, s.databaseName])).toEqual([[connA, DB_B]]);
        expect(definition(result.model).datasets.map((d: any) => [d.name, d.source])).toEqual([
          ['orders', `${DB_B}.shop.orders`],
          ['customers', `${DB_B}.shop.customers`],
        ]);

        // Every read named B, and the rows profiled are those of B
        const places = [...profile.mock.calls, ...columns.mock.calls, ...spy.proof.mock.calls].map(([connectionId, database]) => `${connectionId} ${database}`);
        expect(new Set(places)).toEqual(new Set([`${connA} ${DB_B}`]));
        const profiled = await Promise.all(profile.mock.results.map((r) => r.value));
        const orders = profiled.filter((_, i) => profile.mock.calls[i][3] === 'orders').map((r) => r.data.sampledRows);
        expect(new Set(orders)).toEqual(new Set([ORDERS_IN_B]));

        const elements = await prisma.semanticModelElement.findMany({ where: { semanticModelId: result.model!.id } });
        const proven = elements.filter((e) => e.kind === 'relationship');
        expect(proven).toHaveLength(1);
        expect(proven[0].checkStatus).toBe('passed');
        expect(elements.find((e) => e.kind === 'metric' && e.key === 'first_ratio')).toMatchObject({ checkStatus: 'passed' });
        expect(spy.validate.mock.calls.length).toBeGreaterThan(0);
        expect(new Set(spy.validate.mock.calls.map(([connectionId, , database]) => `${connectionId} ${database}`))).toEqual(new Set([`${connA} ${DB_B}`]));
      } finally {
        await b.query('DELETE FROM shop.orders WHERE id > 9');
        await b.end();
        profile.mockRestore();
        columns.mockRestore();
      }
    });
  });

  describe('a database that cannot be reached', () => {
    it('fails only its tables with discovery_failed and names the source', async () => {
      const result = await generate('One down', [...selection(connA, DB_A), ...selection(connDown, DB_B)]);
      const report = result.run.report as any;

      expect(result.run.status).toBe('completed');
      expect(report.datasets.failed.map((f: any) => [f.table, f.sourceKey, f.reasonCode])).toEqual([
        ['shop.orders', 'gamma', 'discovery_failed'],
        ['shop.customers', 'gamma', 'discovery_failed'],
      ]);
      expect(report.sources.map((s: any) => [s.sourceKey, s.tables, s.failedTables])).toEqual([
        ['alpha', 2, 0],
        ['gamma', 2, 2],
      ]);
      expect(definition(result.model).datasets.map((d: any) => d.name)).toEqual(['orders', 'customers']);
      expect(JSON.stringify([result.run, result.events, await auditRows()])).not.toMatch(SECRETS);
      expect(logs.join('\n')).not.toMatch(SECRETS);
    });

    it('fails the run when it is the only source, storing no model', async () => {
      const before = await prisma.semanticModel.count();
      const result = await generate('All down', selection(connDown, DB_B));

      expect(result.run.status).toBe('failed');
      expect(result.model).toBeNull();
      expect(await prisma.semanticModel.count()).toBe(before);
      expect(JSON.stringify([result.run, result.events, await auditRows()])).not.toMatch(SECRETS);
      expect(logs.join('\n')).not.toMatch(SECRETS);
    });
  });

  describe('adding the second database to a model', () => {
    let modelId: string;
    let regeneration: SemanticModelRegenerationService;
    const addOrders = () =>
      regeneration.createRun(
        modelId,
        createRegenerationRunSchema.parse({ scope: 'new_tables', tables: selection(connB, DB_B, ['orders']) }),
        asAdmin(userId),
      );

    beforeAll(async () => {
      regeneration = new SemanticModelRegenerationService(asPrisma(), discovery, models, {} as any, storedRuns(asPrisma()));
      modelId = (await generate('Grows', selection(connA, DB_A))).model!.id;
    });

    it('leaves no source row and no change when the merge is rolled back', async () => {
      const before = await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
      const run = await addOrders();
      await db.query(`CREATE FUNCTION smc_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'smc forced failure'; END $$`);
      await db.query(`CREATE TRIGGER smc_fail BEFORE UPDATE ON semantic_models FOR EACH ROW EXECUTE FUNCTION smc_fail()`);
      try {
        await expect(execute(run.id, regeneration)).rejects.toThrow('smc forced failure');
      } finally {
        await db.query(`DROP TRIGGER smc_fail ON semantic_models`);
        await db.query(`DROP FUNCTION smc_fail()`);
      }

      expect((await sourcesOf(modelId)).map((s) => s.key)).toEqual(['alpha']);
      expect((await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).model).toEqual(before.model);
      await prisma.semanticModelRun.update({ where: { id: run.id }, data: { status: 'failed' } });
    });

    it('stores the source and names the source of every dataset', async () => {
      const run = await addOrders();
      expect(await sourcesOf(modelId)).toHaveLength(1);

      const result = await execute(run.id, regeneration);

      expect(result.run.status).toBe('completed');
      expect((await sourcesOf(modelId)).map((s) => [s.key, s.connectionId, s.position])).toEqual([
        ['alpha', connA, 0],
        ['beta', connB, 1],
      ]);
      const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
      expect(definition(model).datasets.map((d: any) => [d.name, statedSourceKey(d)])).toEqual([
        ['orders', 'alpha'],
        ['customers', 'alpha'],
        ['shop_orders', 'beta'],
      ]);
      expect(validateOssieDocument(model.model)).toMatchObject({ valid: true });
    });
  });
});

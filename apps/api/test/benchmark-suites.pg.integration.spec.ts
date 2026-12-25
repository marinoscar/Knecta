/**
 * BM.6 (#243) against a real PostgreSQL and Neo4j: install, idempotency,
 * insufficient privilege, edit and restore, 409 while a benchmark is live,
 * uninstall, and nothing outside the suite touched.
 *
 * Opt-in: runs only when BENCHMARK_SUITE_IT=1. Needs the Knecta database
 * (POSTGRES_* of a migrated, throwaway database; its user must be able to
 * create databases and roles), Neo4j (NEO4J_*), and BENCHMARK_DB_NAME naming
 * a database the test may create and drop. Embeddings come from a fake
 * provider: no LLM or embedding key is used.
 *
 *   BENCHMARK_SUITE_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_243 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_243 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js benchmark-suites.pg -w 1
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { ConnectionsService } from '../src/connections/connections.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { VerifiedQueriesController } from '../src/ontologies/verified-queries/verified-queries.controller';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import type { RequestUser } from '../src/auth/interfaces/authenticated-user.interface';

const enabled = process.env.BENCHMARK_SUITE_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-fixture';
const BENCH_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_it';
const NP_DB = `${BENCH_DB}_np`;
const NP_ROLE = `${BENCH_DB}_nopriv`;
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'appdb',
};

/** Deterministic 1536-dimension vectors: no provider key needed. */
const fakeProvider = {
  getDimensions: () => 1536,
  getProviderName: () => 'fake',
  generateEmbedding: async (text: string) => vector(text),
  generateEmbeddings: async (texts: string[]) => texts.map(vector),
};
function vector(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
}

async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client(pg);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const dbExists = (name: string) => admin(async (c) => (await c.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])).rowCount! > 0);
const roleExists = (name: string) => admin(async (c) => (await c.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [name])).rowCount! > 0);

describeIf('Benchmark suite install (PostgreSQL + Neo4j integration)', () => {
  jest.setTimeout(10 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let service: SuiteInstallService;
  let ontologies: OntologiesService;
  let neo: NeoOntologyService;
  let user: RequestUser;
  const unrelated: { connectionId?: string; modelId?: string; ontologyId?: string } = {};
  let unrelatedSnapshot: string;

  async function snapshotUnrelated(): Promise<string> {
    const [connection, model, ontology] = await Promise.all([
      prisma.dataConnection.findUnique({ where: { id: unrelated.connectionId! } }),
      prisma.semanticModel.findUnique({ where: { id: unrelated.modelId! } }),
      prisma.ontology.findUnique({ where: { id: unrelated.ontologyId! } }),
    ]);
    const graph = await neo.getGraph(unrelated.ontologyId!);
    const sorted = {
      nodes: [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id)),
      edges: [...graph.edges].sort((a, b) => a.id.localeCompare(b.id)),
    };
    return JSON.stringify({ connection, model, ontology, graph: sorted });
  }

  async function waitValueIndexIdle(ontologyId: string) {
    const vi = app.get(ValueIndexService);
    await new Promise((r) => setTimeout(r, 300));
    while (vi.isRunning(ontologyId)) await new Promise((r) => setTimeout(r, 200));
  }

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed' } });
      await service.uninstall(KEY, user).catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await service.waitForIdle(KEY);
    }
    await admin(async (c) => {
      for (const db of [BENCH_DB, NP_DB]) await c.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
      for (const r of [`${BENCH_DB}_ro`, `${NP_DB}_ro`, NP_ROLE]) await c.query(`DROP ROLE IF EXISTS "${r}"`);
    });
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BENCH_DB;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmbeddingService)
      .useValue({
        getProvider: () => fakeProvider,
        getEnabledProviders: () => [{ name: 'fake', enabled: true, dimensions: 1536, isDefault: true }],
        getDefaultProvider: () => 'fake',
      })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api');
    await app.init();
    prisma = app.get(PrismaService);
    service = app.get(SuiteInstallService);
    service.pollMs = 200;
    ontologies = app.get(OntologiesService);
    neo = app.get(NeoOntologyService);

    const u = await prisma.user.create({ data: { email: `suite-it-${randomUUID()}@example.com`, isActive: true } });
    user = {
      id: u.id,
      email: u.email,
      roles: ['Admin'],
      permissions: ['benchmarks:read', 'benchmarks:run', 'ontologies:write', 'ontologies:read'],
      isActive: true,
    };
    await cleanSuite();

    // Something unrelated that restore and uninstall must not touch
    const connection = await app.get(ConnectionsService).create(
      { name: `unrelated-${randomUUID()}`, dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: pg.database, username: 'nobody', password: 'x', useSsl: false },
      user.id,
    );
    unrelated.connectionId = connection.id;
    const model = await prisma.semanticModel.create({
      data: {
        name: 'unrelated model',
        connectionId: connection.id,
        databaseName: pg.database,
        sources: { create: { key: 'main', connectionId: connection.id, databaseName: pg.database, position: 0 } },
        status: 'ready',
        model: {
          semantic_model: [
            {
              name: 'unrelated',
              datasets: [
                { name: 'things', source: 'public.things', primary_key: ['id'], fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }] },
              ],
            },
          ],
        } as any,
      },
    });
    unrelated.modelId = model.id;
    const ontology = await ontologies.create({ name: 'unrelated ontology', semanticModelId: model.id }, user.id);
    unrelated.ontologyId = ontology.id;
    await waitValueIndexIdle(ontology.id);
    unrelatedSnapshot = await snapshotUnrelated();
  });

  afterAll(async () => {
    if (!app) return;
    await cleanSuite().catch(() => undefined);
    if (unrelated.ontologyId) await ontologies.deleteAndWait(unrelated.ontologyId, user.id).catch(() => undefined);
    if (unrelated.connectionId) {
      await prisma.semanticModelRun.deleteMany({ where: { connectionId: unrelated.connectionId } });
      await prisma.semanticModel.deleteMany({ where: { connectionId: unrelated.connectionId } });
      await prisma.dataConnection.deleteMany({ where: { id: unrelated.connectionId } });
    }
    await prisma.benchmark.deleteMany({ where: { suiteKey: KEY, name: { startsWith: 'suite-it' } } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await app.close();
  });

  it('insufficient privilege: fails with the administrator SQL and creates nothing', async () => {
    await admin(async (c) => {
      await c.query(`CREATE ROLE "${NP_ROLE}" LOGIN NOCREATEDB NOCREATEROLE PASSWORD 'nopriv_pw'`);
    });
    const config = app.get(ConfigService);
    const npConfig = {
      get: (k: string) =>
        k === 'database.user' ? NP_ROLE : k === 'database.password' ? 'nopriv_pw' : k === 'BENCHMARK_DB_NAME' ? NP_DB : config.get(k),
    } as unknown as ConfigService;
    const np = new SuiteInstallService(
      prisma,
      npConfig,
      app.get(SuiteRegistry),
      app.get(ConnectionsService),
      ontologies,
      neo,
      app.get(ValueIndexService),
      app.get(EmbeddingService),
      app.get(ModuleRef),
    );
    const before = await Promise.all([prisma.dataConnection.count(), prisma.semanticModel.count(), prisma.ontology.count()]);

    await np.install(KEY, user);
    await np.waitForIdle(KEY);
    const detail = await np.get(KEY);
    expect(detail.state).toBe('failed');
    expect(detail.install!.retryable).toBe(true);
    expect(detail.install!.errorMessage).toContain('Nothing was created');
    expect(detail.install!.adminSql).toContain(`CREATE DATABASE "${NP_DB}" OWNER "${NP_ROLE}";`);
    expect(detail.install!.adminSql).toContain(`ALTER ROLE "${NP_ROLE}" CREATEROLE;`);
    expect(detail.install!.connectionId).toBeNull();
    expect(detail.install!.ontologyId).toBeNull();
    expect(await dbExists(NP_DB)).toBe(false);
    expect(await roleExists(`${NP_DB}_ro`)).toBe(false);
    expect(await Promise.all([prisma.dataConnection.count(), prisma.semanticModel.count(), prisma.ontology.count()])).toEqual(before);

    await prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } });
  });

  let ontologyId: string;

  it('installs on an empty server: database, role, connection, model, ontology (off), value index, examples, row', async () => {
    const accepted = await service.install(KEY, user);
    expect(accepted.status).toBe('installing');
    await service.waitForIdle(KEY);

    const detail = await service.get(KEY);
    expect(detail.install!.errorMessage).toBeNull();
    expect(detail.state).toBe('factory');
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(row).toMatchObject({ status: 'ready', suiteVersion: String(app.get(SuiteRegistry).load(KEY).manifest.version), databaseName: BENCH_DB });
    expect(row.factoryModelHash).toMatch(/^sha256:/);
    expect(row.factoryExamplesHash).toMatch(/^sha256:/);
    expect(row.dataFingerprint).toMatch(/^sha256:/);
    expect(row.installedAt).not.toBeNull();

    expect(await dbExists(BENCH_DB)).toBe(true);
    expect(await roleExists(`${BENCH_DB}_ro`)).toBe(true);
    const connection = await prisma.dataConnection.findUniqueOrThrow({ where: { id: row.connectionId! } });
    expect(connection).toMatchObject({ databaseName: BENCH_DB, username: `${BENCH_DB}_ro`, dbType: 'postgresql' });
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: row.semanticModelId! } });
    expect(model.status).toBe('ready');
    const ontology = await prisma.ontology.findUniqueOrThrow({ where: { id: row.ontologyId! } });
    expect(ontology).toMatchObject({ status: 'ready', dataAgentEnabled: false });
    expect(ontology.sourceModelHash).toBe(row.factoryModelHash);
    ontologyId = ontology.id;

    expect(detail.valueIndex!.fieldsIndexed).toBeGreaterThan(0);
    expect(await prisma.dataAgentVerifiedQuery.count({ where: { ontologyId, status: 'active' } })).toBe(8);
    expect((await service.changes(KEY)).changes).toEqual([]);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'benchmark.suite_installed', targetId: row.id } });
    expect(audit?.meta).toMatchObject({ outcome: 'ready', ontologyId });
  });

  it('installing twice changes nothing', async () => {
    const snap = async () =>
      JSON.stringify({
        row: await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } }),
        ontology: await prisma.ontology.findUnique({ where: { id: ontologyId } }),
        vq: await prisma.dataAgentVerifiedQuery.findMany({ where: { ontologyId }, orderBy: { id: 'asc' } }),
        connections: await prisma.dataConnection.count(),
        models: await prisma.semanticModel.count(),
        ontologies: await prisma.ontology.count(),
      });
    const before = await snap();
    const again = await service.install(KEY, user);
    expect(again.status).toBe('ready');
    await service.waitForIdle(KEY);
    expect(await snap()).toBe(before);
  });

  it('an edited model is listed in changes, state modified, ontology out of date', async () => {
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: row.semanticModelId! } });
    const edited: any = JSON.parse(JSON.stringify(model.model));
    edited.semantic_model[0].datasets[0].description = 'Edited by the owner';
    edited.semantic_model[0].metrics.pop();
    await prisma.semanticModel.update({ where: { id: model.id }, data: { model: edited } });
    const vq = await prisma.dataAgentVerifiedQuery.findFirstOrThrow({ where: { ontologyId } });
    // Disable an example through the existing endpoint's controller
    await app.get(VerifiedQueriesController, { strict: false }).update(ontologyId, vq.id, { status: 'disabled' } as any, user.id);

    const changes = await service.changes(KEY);
    expect(changes.state).toBe('modified');
    expect(changes.ontologyOutOfDate).toBe(true);
    expect(changes.ontologyOutOfDateReason).toBe('model_changed');
    const kinds = changes.changes.map((c) => `${c.kind}:${c.change}`);
    expect(kinds).toEqual(expect.arrayContaining(['dataset:changed', 'metric:removed', 'verified_example:changed']));
    const ds = changes.changes.find((c) => c.kind === 'dataset')!;
    expect((ds.current as any).description).toBe('Edited by the owner');
    expect((await service.get(KEY)).state).toBe('modified');
  });

  it('restore is refused with 409 while a benchmark on the suite is live', async () => {
    const b = await prisma.benchmark.create({
      data: { name: 'suite-it live', suiteKey: KEY, suiteVersion: '1', status: 'running', config: {} as any },
    });
    await expect(service.restore(KEY, user)).rejects.toMatchObject({ status: 409 });
    await prisma.benchmark.update({ where: { id: b.id }, data: { status: 'completed' } });
  });

  it('restore brings factory back: same ontology id, switch kept, nothing else touched', async () => {
    await prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: true } });
    const accepted = await service.restore(KEY, user);
    expect(accepted.status).toBe('restoring');
    await service.waitForIdle(KEY);

    const detail = await service.get(KEY);
    expect(detail.install!.errorMessage).toBeNull();
    expect(detail.state).toBe('factory');
    expect(detail.ontology!.id).toBe(ontologyId);
    expect(detail.ontology!.dataAgentEnabled).toBe(true);
    expect(detail.ontology!.outOfDate).toBeNull();
    const changes = await service.changes(KEY);
    expect(changes.changes).toEqual([]);
    expect(changes.ontologyOutOfDate).toBe(false);
    expect(await prisma.benchmark.count({ where: { suiteKey: KEY, name: 'suite-it live' } })).toBe(1);
    expect(await snapshotUnrelated()).toBe(unrelatedSnapshot);
    await prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: false } });
  });

  it('uninstall removes database, role, connection, model and ontology; keeps benchmarks and unrelated objects', async () => {
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(await service.uninstall(KEY, user)).toMatchObject({ status: 'uninstalling' });
    await service.waitForIdle(KEY);
    expect(await dbExists(BENCH_DB)).toBe(false);
    expect(await roleExists(`${BENCH_DB}_ro`)).toBe(false);
    expect(await prisma.dataConnection.findUnique({ where: { id: row.connectionId! } })).toBeNull();
    expect(await prisma.semanticModel.findUnique({ where: { id: row.semanticModelId! } })).toBeNull();
    expect(await prisma.ontology.findUnique({ where: { id: ontologyId } })).toBeNull();
    expect((await neo.getGraph(ontologyId)).nodes).toHaveLength(0);
    expect(await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } })).toBeNull();
    expect(await prisma.benchmark.count({ where: { suiteKey: KEY, name: 'suite-it live' } })).toBe(1);
    expect(await snapshotUnrelated()).toBe(unrelatedSnapshot);
    expect((await service.get(KEY)).state).toBe('not_installed');
  });
});

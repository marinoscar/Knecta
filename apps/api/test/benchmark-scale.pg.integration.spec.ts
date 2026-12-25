/**
 * BM.22 (#259) against a real PostgreSQL and Neo4j: install the generated
 * scale suite (its own database, `<BENCHMARK_DB_NAME>_scale`), measure the
 * install and the data load, run the component checks and report their
 * recall. No chat-model provider is configured: embeddings come from a fake
 * provider and no LLM key is used.
 *
 * Opt-in: runs only when BENCHMARK_SCALE_IT=1. Needs the Knecta database
 * (POSTGRES_* of a migrated, throwaway database whose user can create
 * databases and roles), Neo4j (NEO4J_*), and BENCHMARK_DB_NAME naming a base
 * name the test may create and drop (`<name>_scale`). Set
 * BENCHMARK_CHECKS_OUT to a file path to write the JSON of the check run.
 *
 *   BENCHMARK_SCALE_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_259 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_259 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js benchmark-scale.pg -w 1
 */
import * as fs from 'fs';
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddingService } from '../src/embedding/embedding.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { SuiteDatabase } from '../src/benchmarks/suites/suite-database';
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { benchmarkCheckRunResultsSchema } from '../src/benchmarks/benchmarks.schemas';
import { KNECTA_SCALE_PACK } from '../src/benchmarks/packs/knecta-scale/pack';
import { loadPack } from '../src/benchmarks/suites/suite-registry';
import type { RequestUser } from '../src/auth/interfaces/authenticated-user.interface';

const enabled = process.env.BENCHMARK_SCALE_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-scale';
const BASE_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_scale_it';
const SCALE_DB = `${BASE_DB}_scale`;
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

describeIf('Benchmark scale suite (PostgreSQL + Neo4j integration)', () => {
  jest.setTimeout(20 * 60 * 1000);

  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let suites: SuiteInstallService;
  let checks: ComponentChecksService;
  let user: RequestUser;

  async function cleanSuite() {
    const row = await prisma.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY } });
    if (row) {
      await prisma.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { status: 'failed' } });
      await suites.uninstall(KEY, user).catch(() => prisma.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: KEY } }));
      await suites.waitForIdle(KEY);
    }
    const c = new Client(pg);
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS "${SCALE_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${SCALE_DB}_ro"`);
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    process.env.BENCHMARK_DB_NAME = BASE_DB;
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
    suites = app.get(SuiteInstallService);
    suites.pollMs = 200;
    checks = app.get(ComponentChecksService);

    const u = await prisma.user.create({ data: { email: `scale-it-${randomUUID()}@example.com`, isActive: true } });
    user = {
      id: u.id,
      email: u.email,
      roles: ['Admin'],
      permissions: ['benchmarks:read', 'benchmarks:run', 'ontologies:write', 'ontologies:read'],
      isActive: true,
    };
    await cleanSuite();
  });

  afterAll(async () => {
    if (!app) return;
    await checks.waitForIdle(KEY).catch(() => undefined);
    if (process.env.BENCHMARK_SCALE_KEEP !== '1') await cleanSuite().catch(() => undefined);
    await prisma.benchmarkCheckRun.deleteMany({ where: { suiteKey: KEY } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await app.close();
  });

  it('loads the data into its own database in under two minutes', async () => {
    const db = new SuiteDatabase({
      host: pg.host,
      port: pg.port,
      user: pg.user,
      password: pg.password,
      ssl: false,
      knectaDatabase: pg.database,
      database: SCALE_DB,
    });
    await db.ensureDatabase();
    const suite = loadPack(KNECTA_SCALE_PACK);
    const started = Date.now();
    const rows = await db.loadData(KNECTA_SCALE_PACK, suite.schemaSql);
    const ms = Date.now() - started;
    // eslint-disable-next-line no-console
    console.log(`scale pack data load: ${rows} rows, ${KNECTA_SCALE_PACK.tableOrder.length} tables, ${ms} ms`);
    expect(rows).toBe(KNECTA_SCALE_PACK.counts.rows);
    expect(ms).toBeLessThan(120000);
    await db.dropAll();
  });

  it('installs like the fixture: own database, ontology ready and switched off, in under two minutes', async () => {
    const started = Date.now();
    await suites.install(KEY, user);
    await suites.waitForIdle(KEY);
    const ms = Date.now() - started;
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    // eslint-disable-next-line no-console
    console.log(`scale suite install: ${install.status} in ${ms} ms${install.errorMessage ? `: ${install.errorMessage}` : ''}`);
    expect(install.status).toBe('ready');
    expect(install.databaseName).toBe(SCALE_DB);
    expect(install.suiteVersion).toBe(String(KNECTA_SCALE_PACK.version));
    const ontology = await prisma.ontology.findUniqueOrThrow({ where: { id: install.ontologyId! } });
    expect(ontology.status).toBe('ready');
    expect(ontology.dataAgentEnabled).toBe(false);
    expect(ontology.nodeCount).toBeGreaterThan(KNECTA_SCALE_PACK.counts.datasets);
    expect(await prisma.dataAgentVerifiedQuery.count({ where: { ontologyId: ontology.id } })).toBe(KNECTA_SCALE_PACK.counts.verifiedQueries);
    expect(ms).toBeLessThan(120000);
  });

  it('runs the component checks and reports recall', async () => {
    const started = await checks.start(KEY, user.id);
    await checks.waitForIdle(KEY);
    const run = await checks.get(started.id);
    if (process.env.BENCHMARK_CHECKS_OUT) fs.writeFileSync(process.env.BENCHMARK_CHECKS_OUT, JSON.stringify(run, null, 2));
    expect(run).toMatchObject({ status: 'completed', suiteKey: KEY, suiteVersion: String(KNECTA_SCALE_PACK.version) });
    const results = benchmarkCheckRunResultsSchema.parse(run.results);
    const byName = Object.fromEntries(results.checks.map((c) => [c.name, c]));
    // eslint-disable-next-line no-console
    console.log(
      'scale suite component checks:\n' +
        results.checks.map((c) => `  ${c.name}: ${c.outcome} ${c.passed}/${c.total} ${JSON.stringify(c.metrics)}`).join('\n'),
    );

    const recall = byName.context_pack_recall;
    expect(['passed', 'failed']).toContain(recall.outcome);
    expect(recall.total).toBeGreaterThanOrEqual(140);
    expect(recall.metrics!.meanRecall).toBeGreaterThan(0);
    expect(recall.metrics!.meanPackDatasets).toBeGreaterThan(0);

    const joins = byName.join_paths;
    expect(joins.total).toBeGreaterThanOrEqual(80);
    expect(['passed', 'failed']).toContain(joins.outcome);
    expect(joins.metrics!.exactMatchRate).toBeGreaterThan(0.5);

    const values = byName.value_index_matches;
    expect(values.total).toBe(KNECTA_SCALE_PACK.counts.valuePhrases);
    expect(['passed', 'failed']).toContain(values.outcome);
  });

  it('edits and restores like the fixture: modified, then factory with the same ontology', async () => {
    const row = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    const model = await prisma.semanticModel.findUniqueOrThrow({ where: { id: row.semanticModelId! } });
    const edited: any = JSON.parse(JSON.stringify(model.model));
    edited.semantic_model[0].relationships.pop();
    await prisma.semanticModel.update({ where: { id: model.id }, data: { model: edited } });
    const changes = await suites.changes(KEY);
    expect(changes.state).toBe('modified');
    expect(changes.changes.map((c) => `${c.kind}:${c.change}`)).toContain('relationship:removed');

    const started = Date.now();
    await suites.restore(KEY, user);
    await suites.waitForIdle(KEY);
    // eslint-disable-next-line no-console
    console.log(`scale suite restore: ${Date.now() - started} ms`);
    const detail = await suites.get(KEY);
    expect(detail.install!.errorMessage).toBeNull();
    expect(detail.state).toBe('factory');
    expect(detail.ontology!.id).toBe(row.ontologyId);
    expect(detail.ontology!.dataAgentEnabled).toBe(false);
    expect((await suites.changes(KEY)).changes).toEqual([]);
  });
});

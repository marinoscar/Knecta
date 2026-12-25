/**
 * BM.7 (#244) against a real PostgreSQL and Neo4j: install the built-in
 * suite, run the component checks, and get all three results; an unready
 * ontology gives inconclusive. No chat-model provider is configured:
 * embeddings come from a fake provider and no LLM key is used.
 *
 * Opt-in: runs only when BENCHMARK_CHECKS_IT=1. Needs the Knecta database
 * (POSTGRES_* of a migrated, throwaway database whose user can create
 * databases and roles), Neo4j (NEO4J_*), and BENCHMARK_DB_NAME naming a
 * database the test may create and drop. Set BENCHMARK_CHECKS_OUT to a file
 * path to write the JSON of the run.
 *
 *   BENCHMARK_CHECKS_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_244 \
 *   BENCHMARK_DB_NAME=knecta_benchmark_244 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js benchmark-checks.pg -w 1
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
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { benchmarkCheckRunResultsSchema } from '../src/benchmarks/benchmarks.schemas';
import { KNECTA_FIXTURE_PACK } from '../src/benchmarks/packs/knecta-fixture/pack';
import type { RequestUser } from '../src/auth/interfaces/authenticated-user.interface';

const enabled = process.env.BENCHMARK_CHECKS_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const KEY = 'knecta-fixture';
const BENCH_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_checks_it';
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

describeIf('Benchmark component checks (PostgreSQL + Neo4j integration)', () => {
  jest.setTimeout(10 * 60 * 1000);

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
      await c.query(`DROP DATABASE IF EXISTS "${BENCH_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${BENCH_DB}_ro"`);
    } finally {
      await c.end();
    }
  }

  async function runChecks() {
    const started = await checks.start(KEY, user.id);
    await checks.waitForIdle(KEY);
    return checks.get(started.id);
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
    suites = app.get(SuiteInstallService);
    suites.pollMs = 200;
    checks = app.get(ComponentChecksService);

    const u = await prisma.user.create({ data: { email: `checks-it-${randomUUID()}@example.com`, isActive: true } });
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
    await cleanSuite().catch(() => undefined);
    await prisma.benchmarkCheckRun.deleteMany({ where: { suiteKey: KEY } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    await app.close();
  });

  it('before install: every check is inconclusive (suite_not_installed)', async () => {
    const run = await runChecks();
    expect(run.status).toBe('completed');
    expect(run.results!.checks.every((c) => c.outcome === 'inconclusive' && c.reason?.startsWith('suite_not_installed'))).toBe(true);
  });

  it('on the installed fixture, with no chat-model provider: all three results', async () => {
    // No chat-model provider is configured: only (fake) embeddings are available
    expect(await prisma.llmProvider.count()).toBe(0);

    await suites.install(KEY, user);
    await suites.waitForIdle(KEY);
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    expect(install.status).toBe('ready');

    const run = await runChecks();
    if (process.env.BENCHMARK_CHECKS_OUT) fs.writeFileSync(process.env.BENCHMARK_CHECKS_OUT, JSON.stringify(run, null, 2));
    expect(run).toMatchObject({ status: 'completed', suiteKey: KEY, suiteVersion: String(KNECTA_FIXTURE_PACK.version) });
    expect(run.semanticsFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    const results = benchmarkCheckRunResultsSchema.parse(run.results);
    expect(results.ontologyId).toBe(install.ontologyId);

    const byName = Object.fromEntries(results.checks.map((c) => [c.name, c]));
    expect(Object.keys(byName).sort()).toEqual(['context_pack_recall', 'join_paths', 'semantic_model_vs_gold', 'value_index_matches']);
    // BM.19: no generated variant yet, so the semantic model check is skipped (never a pass)
    expect(byName.semantic_model_vs_gold).toMatchObject({ outcome: 'skipped', total: 0 });
    expect(byName.semantic_model_vs_gold.reason).toMatch(/^no_generated_semantics/);

    // Context-pack recall: every reference-SQL question graded, with pack sizes
    const recall = byName.context_pack_recall;
    expect(['passed', 'failed']).toContain(recall.outcome);
    expect(recall.total).toBeGreaterThan(50);
    expect(recall.metrics!.meanRecall).toBeGreaterThan(0);
    expect(recall.metrics!.meanPackDatasets).toBeGreaterThan(0);
    expect(recall.metrics!.meanPackTokens).toBeGreaterThan(0);

    // Join paths: the installed gold ontology resolves the reference joins
    const joins = byName.join_paths;
    expect(joins.total).toBeGreaterThanOrEqual(40);
    expect(joins.outcome).toBe('passed');
    expect(joins.metrics!.exactMatchRate).toBe(1);

    // Value index: labelled phrases against matchQuestion
    const values = byName.value_index_matches;
    expect(['passed', 'failed']).toContain(values.outcome);
    expect(values.total).toBe(KNECTA_FIXTURE_PACK.counts.valuePhrases);
    expect(values.metrics!.recall).toBeGreaterThan(0.5);
    expect(values.metrics!.precision).not.toBeNull();

    // No stored value in the results: the labelled values are not there
    const text = JSON.stringify(run.results);
    const suite = (await import('../src/benchmarks/suites/suite-registry')).loadPack(KNECTA_FIXTURE_PACK);
    for (const p of suite.valuePhrases) expect(text).not.toContain(`"${p.value}"`);

    const audit = await prisma.auditEvent.findFirst({ where: { action: 'benchmark.checks_run', targetId: run.id } });
    expect(audit?.meta).toMatchObject({ suiteKey: KEY, status: 'completed', ontologyId: install.ontologyId });
  });

  it('an unready ontology gives inconclusive for every check', async () => {
    const install = await prisma.benchmarkSuiteInstall.findUniqueOrThrow({ where: { suiteKey: KEY } });
    await prisma.ontology.update({ where: { id: install.ontologyId! }, data: { status: 'creating' } });
    try {
      const run = await runChecks();
      expect(run.status).toBe('completed');
      for (const c of run.results!.checks) {
        expect(c.outcome).toBe('inconclusive');
        expect(c.reason).toContain('ontology_not_ready');
      }
    } finally {
      await prisma.ontology.update({ where: { id: install.ontologyId! }, data: { status: 'ready' } });
    }
  });

  it('GET latest returns the last run', async () => {
    const latest = await checks.latest(KEY);
    expect(latest.results!.checks[0].reason).toContain('ontology_not_ready');
  });
});

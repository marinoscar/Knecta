/**
 * #829 on a real PostgreSQL: the background operations of benchmark suites
 * across processes. A "process" here is its own services with their own
 * JobRunner and PrismaClient; a dead one no longer renews its rows, whose
 * heartbeat is then aged. No Neo4j, no model: what reaches them is a stand-in.
 *
 * Opt-in (BENCHMARK_E2E_IT=1): needs a migrated database that nothing else uses
 * while this spec runs (a sweep looks at every running job in it).
 *   BENCHMARK_E2E_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_DB=appdb \
 *     npx jest --config ./test/jest.config.js 'benchmark-suite-jobs\.pg'
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ComponentChecksService, CHECK_STEPS } from '../src/benchmarks/checks/component-checks.service';
import { GeneratedSemanticsService } from '../src/benchmarks/generated/generated-semantics.service';
import { PublicPackService } from '../src/benchmarks/public-packs/public-pack.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { SUITE_JOB_STEPS, type SuiteJobKind } from '../src/benchmarks/suites/suite-job-steps';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { JobRunner } from '../src/common/jobs/job-runner';
import { CLAIM_STALE_MS, NO_HEARTBEAT_STALE_MS } from '../src/common/jobs/job-timing';
import type { PrismaService } from '../src/prisma/prisma.service';

const describeIf = process.env.BENCHMARK_E2E_IT === '1' ? describe : describe.skip;

const KEY = 'knecta-fixture';
const PACK = 'bird-minidev';
const before = (ms: number) => new Date(Date.now() - ms);
const BOOKKEEPING = /claimToken|heartbeatAt|cancelRequested|stopRequestedAt|startedByUserId/;

const env = process.env;
const url =
  `postgresql://${env.POSTGRES_USER || 'postgres'}:${encodeURIComponent(env.POSTGRES_PASSWORD || 'postgres')}` +
  `@${env.POSTGRES_HOST || '127.0.0.1'}:${env.POSTGRES_PORT || '5432'}/${env.POSTGRES_DB || 'appdb'}`;

describeIf('Benchmark background operations across processes (PostgreSQL integration, #829)', () => {
  jest.setTimeout(60_000);

  const clients: PrismaClient[] = [];
  let db: PrismaClient;
  const userId = randomUUID();
  const admin = {
    id: userId,
    email: `jobs-it-${userId}@example.com`,
    roles: ['Admin'],
    isActive: true,
    permissions: ['benchmarks:read', 'benchmarks:run', 'ontologies:write'],
  };
  const starter = { id: userId, name: 'Lucía Hernández' };
  const models: string[] = [];
  const connections: string[] = [];
  const checkRuns: string[] = [];
  const config: any = { get: () => undefined };

  interface Gate {
    held: boolean;
    open: () => void;
    reached: () => boolean;
  }

  /** One API process. `dropGate` holds the last step of its uninstall. */
  function proc(n: number) {
    const prisma = clients[n] as unknown as PrismaService;
    const runner = new JobRunner();
    const registry = new SuiteRegistry();
    const connectionsService = {
      assertNotInUse: jest.fn(async () => undefined),
      delete: jest.fn(async (id: string) => void (await db.dataConnection.delete({ where: { id } }))),
    };
    const suites = new SuiteInstallService(
      prisma,
      config,
      registry,
      connectionsService as any,
      { deleteAndWait: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      runner,
    );
    let release!: () => void;
    let opened = new Promise<void>((r) => (release = r));
    let reached = false;
    const gate: Gate = { held: false, open: () => release(), reached: () => reached };
    const dropAll = jest.fn(async () => {
      reached = true;
      if (gate.held) await opened;
    });
    jest.spyOn(suites as any, 'database').mockReturnValue({ databaseName: 'bench_jobs_it', roleName: 'bench_jobs_it_ro', dropAll });
    const generated = new GeneratedSemanticsService(prisma, registry, suites, {} as any, {} as any, {} as any, {} as any, {} as any, runner);
    const packs = new PublicPackService(prisma, config, registry, suites, connectionsService as any, undefined, undefined, runner);
    const checks = new ComponentChecksService(prisma, registry, {} as any, {} as any, {} as any, {} as any, undefined, runner);
    return { runner, suites, generated, packs, checks, connectionsService, dropAll, gate };
  }

  const until = async (cond: () => boolean) => {
    for (let i = 0; !cond(); i++) {
      if (i > 500) throw new Error('condition not met');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  /** A connection and a semantic model for a suite install to own. */
  async function parts() {
    const connection = await db.dataConnection.create({ data: { name: `jobs-it ${randomUUID()}`, dbType: 'postgresql', host: 'localhost', port: 5432 } });
    const model = await db.semanticModel.create({
      data: { name: 'jobs-it', connectionId: connection.id, databaseName: 'bench_jobs_it', status: 'ready', model: {} },
    });
    connections.push(connection.id);
    models.push(model.id);
    return { connectionId: connection.id, semanticModelId: model.id };
  }

  const install = (data: Record<string, unknown> = {}) =>
    db.benchmarkSuiteInstall.create({ data: { suiteKey: KEY, suiteVersion: '1', status: 'ready', ...data } });

  const job = (installId: string, slot: 'suite' | 'generated', kind: SuiteJobKind, heartbeatAt: Date) =>
    db.benchmarkSuiteJob.create({
      data: {
        installId,
        slot,
        kind,
        steps: SUITE_JOB_STEPS[kind].initial().map((s, i) => (i === 0 ? { ...s, state: 'running' } : s)) as any,
        startedByUserId: userId,
        heartbeatAt,
        claimToken: randomUUID(),
      },
    });

  const installRow = () => db.benchmarkSuiteInstall.findUnique({ where: { suiteKey: KEY }, include: { jobs: true } });
  const age = (installId: string) => db.benchmarkSuiteJob.updateMany({ where: { installId }, data: { heartbeatAt: before(CLAIM_STALE_MS + 1000) } });

  beforeAll(async () => {
    for (let n = 0; n < 2; n++) clients.push(new PrismaClient({ datasources: { db: { url } } }));
    db = clients[0];
    await db.$connect();
    await db.user.create({ data: { id: userId, email: admin.email, displayName: starter.name, providerDisplayName: 'Lucía' } });
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });

  async function clear() {
    await db.benchmark.deleteMany({ where: { name: 'jobs-it' } });
    await db.benchmarkSuiteInstall.deleteMany({ where: { suiteKey: { in: [KEY, PACK] } } });
    await db.benchmarkCheckRun.deleteMany({ where: { id: { in: checkRuns } } });
    await db.ontology.deleteMany({ where: { semanticModelId: { in: models } } });
    await db.semanticModel.deleteMany({ where: { id: { in: models } } });
    await db.dataConnection.deleteMany({ where: { id: { in: connections } } });
  }

  afterEach(clear);

  afterAll(async () => {
    await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await Promise.all(clients.map((c) => c.$disconnect()));
  });

  it('an uninstall whose process stopped is ended by another one, not before it is stale, and repeated until not_installed', async () => {
    const [a, b] = [proc(0), proc(1)];
    const { connectionId, semanticModelId } = await parts();
    const row = await install({ connectionId, semanticModelId, databaseName: 'bench_jobs_it' });

    a.gate.held = true;
    // Answered while the work is still held: nothing of it waits for the client
    const accepted = await a.suites.uninstall(KEY, admin);
    expect(accepted).toMatchObject({ status: 'uninstalling', progress: { kind: 'uninstall', status: 'running', startedBy: starter } });
    expect(JSON.stringify(accepted)).not.toMatch(BOOKKEEPING);
    await until(a.gate.reached);

    // A recent sign of life: the sweep of another process leaves it
    await b.runner.sweep('benchmark_suite');
    expect(await installRow()).toMatchObject({ status: 'uninstalling', jobs: [{ status: 'running' }] });
    await expect(b.suites.uninstall(KEY, admin)).rejects.toMatchObject({ response: { code: 'SUITE_BUSY' } });

    await age(row.id);
    await b.runner.sweep('benchmark_suite');
    const ended = await installRow();
    expect(ended).toMatchObject({ status: 'failed', jobs: [{ status: 'failed', errorCode: 'interrupted', claimToken: null }] });
    const view = await b.suites.get(KEY);
    expect(view.state).toBe('failed');
    expect(view.progress).toMatchObject({ status: 'failed', errorCode: 'interrupted', canRetry: true, startedBy: starter });
    expect(view.progress!.steps.find((s) => s.key === 'drop_database')).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
    expect(JSON.stringify(view)).not.toMatch(BOOKKEEPING);
    expect(JSON.stringify(view)).not.toContain(admin.email);

    // The stopped process comes back late: its claim is gone, so it changes nothing
    a.gate.open();
    await a.suites.waitForIdle(KEY);
    expect(await installRow()).toMatchObject({ status: 'failed', jobs: [{ status: 'failed', errorCode: 'interrupted' }] });

    await b.suites.uninstall(KEY, admin);
    await b.suites.waitForIdle(KEY);
    expect(await installRow()).toBeNull();
    expect((await b.suites.get(KEY)).state).toBe('not_installed');
    expect(await db.benchmarkSuiteJob.count({ where: { installId: row.id } })).toBe(0);
    expect(await db.semanticModel.count({ where: { id: semanticModelId } })).toBe(0);
    expect(await db.dataConnection.count({ where: { id: connectionId } })).toBe(0);
  });

  it('refuses an uninstall before the 202, leaving no job and the suite as it was', async () => {
    const a = proc(0);
    const { connectionId, semanticModelId } = await parts();
    const row = await install({ connectionId, semanticModelId });
    const refused = async (code: string) => {
      await expect(a.suites.uninstall(KEY, admin)).rejects.toMatchObject({ response: { code } });
      expect(await db.benchmarkSuiteJob.count({ where: { installId: row.id } })).toBe(0);
      expect((await installRow())!.status).toBe('ready');
    };

    const live = await db.benchmark.create({ data: { name: 'jobs-it', suiteKey: KEY, suiteVersion: '1', status: 'running', config: {} } });
    await refused('BENCHMARK_RUNNING');
    await db.benchmark.delete({ where: { id: live.id } });

    a.connectionsService.assertNotInUse.mockRejectedValueOnce(Object.assign(new Error('in use'), { response: { code: 'CONNECTION_IN_USE' } }));
    await refused('CONNECTION_IN_USE');

    const foreign = await db.ontology.create({ data: { name: 'jobs-it of somebody else', semanticModelId, status: 'ready' } });
    await refused('SEMANTIC_MODEL_IN_USE');
    await db.ontology.delete({ where: { id: foreign.id } });

    await db.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { generatedStatus: 'generating' } });
    await refused('SUITE_BUSY');
    expect(a.dropAll).not.toHaveBeenCalled();
  });

  it('a busy suite without a job is failed only after a long silence', async () => {
    const b = proc(1);
    const row = await install({ status: 'installing' });
    await b.runner.sweep('benchmark_suite');
    expect((await installRow())!.status).toBe('installing');

    await db.benchmarkSuiteInstall.update({ where: { id: row.id }, data: { updatedAt: before(NO_HEARTBEAT_STALE_MS + 1000) } });
    await b.runner.sweep('benchmark_suite');
    expect((await installRow())!.status).toBe('failed');
  });

  it.each([
    ['generate', 'generating', true, 'ready'],
    ['remove_generated', 'uninstalling', true, 'ready'],
    ['generate', 'generating', false, 'failed'],
  ] as const)('an interrupted %s leaves the variant as it can be used (earlier variant: %s, %s)', async (kind, busy, earlier, expected) => {
    const b = proc(1);
    const { semanticModelId } = await parts();
    const ontology = earlier ? await db.ontology.create({ data: { name: 'jobs-it generated', semanticModelId, status: 'ready' } }) : null;
    const row = await install({
      generatedStatus: busy,
      generatedOntologyId: ontology?.id ?? null,
      generatedSemanticModelId: earlier ? semanticModelId : null,
    });
    await job(row.id, 'generated', kind, new Date());

    await b.runner.sweep('benchmark_generated');
    expect((await installRow())!.generatedStatus).toBe(busy);

    await age(row.id);
    await b.runner.sweep('benchmark_generated');
    const view = await b.generated.status(KEY);
    expect(view).toMatchObject({ status: expected, ontology: earlier ? { id: ontology!.id, status: 'ready' } : null });
    expect(view.progress).toMatchObject({ kind, status: 'failed', errorCode: 'interrupted', startedBy: starter });
    expect(JSON.stringify(view)).not.toMatch(BOOKKEEPING);
    // The suite itself is untouched
    expect((await installRow())!.status).toBe('ready');
  });

  it('a public pack install is ended only when stale', async () => {
    const b = proc(1);
    const row = await install({ suiteKey: PACK, status: 'installing' });
    await job(row.id, 'suite', 'pack_install', new Date());
    await b.runner.sweep('benchmark_public_pack');
    // The sweep of the built-in suites does not take a pack's job
    await age(row.id);
    await b.runner.sweep('benchmark_suite');
    expect((await b.packs.get(PACK)).state).toBe('installing');

    await b.runner.sweep('benchmark_public_pack');
    const view = await b.packs.get(PACK);
    expect(view.state).toBe('failed');
    expect(view.progress).toMatchObject({ kind: 'pack_install', status: 'failed', errorCode: 'interrupted', startedBy: starter });
    expect(JSON.stringify(view)).not.toMatch(BOOKKEEPING);
  });

  it('a component-check run is ended only when stale', async () => {
    const b = proc(1);
    const run = await db.benchmarkCheckRun.create({
      data: {
        suiteKey: KEY,
        suiteVersion: '1',
        steps: CHECK_STEPS.initial() as any,
        startedByUserId: userId,
        heartbeatAt: new Date(),
        claimToken: randomUUID(),
      },
    });
    checkRuns.push(run.id);
    await b.runner.sweep('benchmark_checks');
    const live = await b.checks.get(run.id);
    expect(live).toMatchObject({ status: 'running', progress: { status: 'running', startedBy: starter } });
    expect(JSON.stringify(live)).not.toMatch(BOOKKEEPING);

    await db.benchmarkCheckRun.update({ where: { id: run.id }, data: { heartbeatAt: before(CLAIM_STALE_MS + 1000) } });
    await b.runner.sweep('benchmark_checks');
    const ended = await b.checks.latest(KEY);
    expect(ended).toMatchObject({ id: run.id, status: 'failed', progress: { status: 'failed', errorCode: 'interrupted' } });
    expect(JSON.stringify(ended)).not.toMatch(BOOKKEEPING);
  });
});

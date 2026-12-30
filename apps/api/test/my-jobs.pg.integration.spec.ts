/**
 * #830 on a real PostgreSQL: which rows each job type gives for
 * `GET /api/jobs/mine`. The services only read here; no job runs.
 *
 * Opt-in: runs only when MY_JOBS_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). It deletes what it creates.
 *   MY_JOBS_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'my-jobs\.pg'
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ComponentChecksService } from '../src/benchmarks/checks/component-checks.service';
import { GeneratedSemanticsService } from '../src/benchmarks/generated/generated-semantics.service';
import { PublicPackService } from '../src/benchmarks/public-packs/public-pack.service';
import { SuiteInstallService } from '../src/benchmarks/suites/suite-install.service';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { PERMISSIONS } from '../src/common/constants/roles.constants';
import { JobRunner } from '../src/common/jobs/job-runner';
import { UsageRebuildService } from '../src/data-agent/usage/usage-rebuild.service';
import { LiveImportRunsService } from '../src/data-imports/live-import-runs.service';
import { MyJobsService } from '../src/jobs/my-jobs.service';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';
import { OntologyDeletionStore } from '../src/ontologies/deletion/ontology-deletion.store';
import { DoctorRunService } from '../src/ontologies/doctor/doctor-run.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { SemanticModelDeletionService } from '../src/semantic-models/deletion/semantic-model-deletion.service';
import { SemanticModelDeletionStore } from '../src/semantic-models/deletion/semantic-model-deletion.store';
import { SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SynonymJobsService } from '../src/semantic-models/suggestions/synonym-jobs.service';
import { ContextFilesService } from '../src/semantic-models/context/context-files.service';

const database = process.env.MY_JOBS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const SECRET = 'VALOR_SECRETO';
const HOUR = 60 * 60_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);
const none = undefined as never;
const EVERYTHING = [PERMISSIONS.ONTOLOGIES_READ, PERMISSIONS.SEMANTIC_MODELS_READ, PERMISSIONS.DATA_IMPORTS_READ, PERMISSIONS.BENCHMARKS_READ, PERMISSIONS.DATA_AGENT_DIAGNOSTICS];

describeIfDb('My jobs (PostgreSQL integration, #830)', () => {
  jest.setTimeout(30_000);

  let db: PrismaClient;
  let service: MyJobsService;
  let ontologyDeletions: OntologyDeletionStore;
  let modelDeletions: SemanticModelDeletionStore;
  const lucia = randomUUID();
  const mateo = randomUUID();
  const users = [lucia, mateo];
  const prefix = `my-jobs-it-${randomUUID()}`;
  /** Marks the installs this spec made. */
  const SUITE_VERSION = `it-${randomUUID().slice(0, 8)}`;

  const list = (id = lucia, permissions: string[] = EVERYTHING) => service.list({ id, roles: ['admin'], permissions });
  const names = async (id = lucia) => (await list(id)).items.map(({ type, subject }) => `${type} ${subject.name?.replace(`${prefix} `, '')}`);

  const makeImport = (name: string) =>
    db.dataImport.create({
      data: { name: `${prefix} ${name}`, sourceFileName: SECRET, sourceFileType: 'csv', sourceFileSizeBytes: 1, sourceStoragePath: SECRET, outputTables: [SECRET] },
    });
  const makeInstall = (suiteKey: string) => db.benchmarkSuiteInstall.create({ data: { suiteKey, suiteVersion: SUITE_VERSION, errorMessage: SECRET } });
  const makeModel = (name: string) => db.semanticModel.create({ data: { name: `${prefix} ${name}`, description: SECRET, status: 'ready', model: {} } });
  async function makeOntology(name: string) {
    const model = await makeModel(name);
    return (await db.ontology.create({ data: { name: `${prefix} ${name}`, description: SECRET, semanticModelId: model.id, status: 'ready' } })).id;
  }

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    const names = ['Lucía Herrera', 'Mateo Rojas'];
    await db.user.createMany({ data: users.map((id, i) => ({ id, email: `${id}@example.test`, displayName: names[i] })) });

    const prisma = db as any;
    const jobs = new JobRunner();
    const builds = new OntologyBuildService(prisma, undefined, jobs);
    ontologyDeletions = new OntologyDeletionStore(prisma, builds);
    new OntologyDeletionService(prisma, ontologyDeletions, none, none, none, undefined, undefined, undefined, undefined, jobs);
    new ValueIndexService(prisma, none, undefined, undefined, jobs);
    new DoctorRunService(prisma, none, none, undefined, undefined, jobs);
    new SemanticRunJobs(prisma, none, jobs);
    new SynonymJobsService(prisma, none, jobs);
    new LiveImportRunsService(prisma, undefined, jobs);
    new UsageRebuildService(prisma, none, jobs);
    modelDeletions = new SemanticModelDeletionStore(prisma);
    const deletions = new SemanticModelDeletionService(prisma, modelDeletions, undefined, jobs);
    const registry = new SuiteRegistry();
    const suites = new SuiteInstallService(prisma, none, registry, none, none, none, none, none, none, undefined, jobs, deletions);
    new GeneratedSemanticsService(prisma, registry, suites, none, none, none, none, none, jobs);
    new PublicPackService(prisma, none, registry, suites, none, undefined, undefined, jobs);
    new ComponentChecksService(prisma, registry, none, none, none, none, undefined, jobs);
    new ContextFilesService(prisma, none, none, none, none, jobs);
    service = new MyJobsService(jobs, new AccessService(prisma));
  });

  afterEach(async () => {
    await db.dataImport.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.benchmarkSuiteInstall.deleteMany({ where: { suiteVersion: SUITE_VERSION } });
    await db.benchmarkCheckRun.deleteMany({ where: { startedByUserId: { in: users } } });
    await db.auditEvent.deleteMany({ where: { actorUserId: { in: users } } });
    await db.semanticModelRun.deleteMany({ where: { createdByUserId: { in: users } } });
    await db.ontology.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.semanticModel.deleteMany({ where: { name: { startsWith: prefix } } });
  });
  afterAll(async () => {
    if (!db) return;
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });

  it('lists the live job of each type with its subject and page, newest first, and no content', async () => {
    const [building, deleting, refreshing, checked] = await Promise.all(['Compras', 'Pagos', 'Ventas', 'Envíos'].map(makeOntology));
    const model = await makeModel('Clientes');
    await db.ontologyBuild.create({ data: { ontologyId: building, kind: 'rebuild', steps: [], report: { note: SECRET }, startedByUserId: lucia, startedAt: hoursAgo(1) } });
    await db.ontologyDeletion.create({ data: { ontologyId: deleting, steps: [], startedByUserId: lucia, startedAt: hoursAgo(2) } });
    await db.ontologyValueRefresh.create({ data: { ontologyId: refreshing, steps: [], startedByUserId: lucia, startedAt: hoursAgo(3) } });
    const run = await db.ontologyDoctorRun.create({
      data: { ontologyId: checked, tier: 'full', trigger: 'manual', status: 'running', progress: { steps: [{ key: 'loading', state: 'running' }] }, startedByUserId: lucia, createdAt: hoursAgo(4), startedAt: hoursAgo(4) },
    });
    // No model yet: the run gives the name
    const generation = await db.semanticModelRun.create({
      data: { name: `${prefix} Nuevo`, instructions: SECRET, status: 'executing', progress: { steps: [], failedTables: [SECRET], currentStep: SECRET }, createdByUserId: lucia, startedAt: hoursAgo(5) },
    });
    const synonyms = await db.semanticModelSuggestionJob.create({
      data: { semanticModelId: model.id, userId: lucia, steps: [], counts: { note: SECRET }, result: { items: [SECRET] }, startedAt: hoursAgo(6) },
    });
    const contextFile = await db.semanticModelContextFileJob.create({
      data: { semanticModelId: model.id, userId: lucia, steps: [], counts: { note: SECRET }, startedAt: hoursAgo(6.5) },
    });
    const usage = await db.dataAgentUsageRebuild.create({ data: { ontologyId: checked, startedById: lucia, steps: [], startedAt: hoursAgo(7) } });
    await db.dataAgentUsageRebuild.create({ data: { ontologyId: building, startedById: lucia, status: 'completed', steps: [], startedAt: hoursAgo(30), finishedAt: hoursAgo(25) } });

    const { items, unavailable } = await list();
    expect(unavailable).toEqual([]);
    expect(items.map(({ type, id, subject, href, progress }) => [type, id, subject.kind, subject.id, subject.name?.replace(`${prefix} `, ''), href, progress.kind])).toEqual([
      ['ontology_build', building, 'ontology', building, 'Compras', `/ontologies/${building}`, 'rebuild'],
      ['ontology_deletion', deleting, 'ontology', deleting, 'Pagos', `/ontologies/${deleting}`, 'delete'],
      ['value_refresh', refreshing, 'ontology', refreshing, 'Ventas', `/ontologies/${refreshing}`, 'value_refresh'],
      ['doctor_check_up', run.id, 'ontology', checked, 'Envíos', `/ontologies/${checked}?section=doctor`, 'check_up_full'],
      ['semantic_model_run', generation.id, 'semantic_model', null, 'Nuevo', `/semantic-models/runs/${generation.id}`, 'generate'],
      ['synonym_suggestions', synonyms.id, 'semantic_model', model.id, 'Clientes', `/semantic-models/${model.id}/datasets`, 'suggest_synonyms'],
      ['context_file', contextFile.id, 'semantic_model', model.id, 'Clientes', `/semantic-models/${model.id}/datasets`, 'context_file'],
      ['usage_rebuild', usage.id, 'ontology', checked, 'Envíos', `/admin/settings/answers?tab=settings&ontology=${checked}`, 'usage_rebuild'],
    ]);
    for (const { progress } of items) {
      expect(progress).toMatchObject({ status: 'running', finishedAt: null, startedBy: { id: lucia, name: 'Lucía Herrera' } });
    }
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(await names(mateo)).toEqual([]);
    expect((await list(lucia, [PERMISSIONS.SEMANTIC_MODELS_READ])).items.map(({ type }) => type)).toEqual(['semantic_model_run', 'synonym_suggestions', 'context_file']);
  });

  it('lists imports, deletions of models and work on benchmark suites, each type its own rows', async () => {
    const [file, model] = [await makeImport('Facturas'), await makeModel('Clientes')];
    const [suite, pack, gone] = [await makeInstall('knecta-fixture'), await makeInstall('bird-minidev'), await makeInstall('ya-no-existe')];
    const by = (hours: number) => ({ startedByUserId: lucia, startedAt: hoursAgo(hours) });
    const run = await db.dataImportRun.create({
      data: { importId: file.id, status: 'converting', progress: { steps: [], rowsDone: 3 }, errorMessage: SECRET, createdByUserId: lucia, startedAt: hoursAgo(1) },
    });
    await db.semanticModelDeletion.create({ data: { semanticModelId: model.id, steps: [], ...by(2) } });
    const job = (installId: string, slot: string, kind: string, hours: number) => db.benchmarkSuiteJob.create({ data: { installId, slot, kind, steps: [], ...by(hours) } });
    const install = await job(suite.id, 'suite', 'install', 3);
    const generation = await job(suite.id, 'generated', 'generate', 4);
    const packInstall = await job(pack.id, 'suite', 'pack_install', 5);
    // A suite that this version does not ship
    const removal = await job(gone.id, 'suite', 'uninstall', 6);
    const checks = await db.benchmarkCheckRun.create({ data: { suiteKey: 'knecta-fixture', suiteVersion: '1', steps: [], results: { note: SECRET }, ...by(7) } });
    // From before checks kept their steps
    await db.benchmarkCheckRun.create({ data: { suiteKey: 'knecta-fixture', suiteVersion: '1', ...by(8) } });

    const { items, unavailable } = await list();
    expect(unavailable).toEqual([]);
    const page = (key: string) => `/admin/settings/benchmarks/suites/${key}`;
    const fixture = new SuiteRegistry().getManifest('knecta-fixture').title;
    expect(items.map(({ type, id, subject, href, progress }) => [type, id, subject.kind, subject.id, subject.name?.replace(`${prefix} `, ''), href, progress.kind])).toEqual([
      ['data_import_run', run.id, 'data_import', file.id, 'Facturas', `/data-imports/${file.id}`, 'import'],
      ['semantic_model_deletion', model.id, 'semantic_model', model.id, 'Clientes', `/semantic-models/${model.id}`, 'semantic_model_deletion'],
      ['benchmark_suite', install.id, 'benchmark_suite', 'knecta-fixture', fixture, page('knecta-fixture'), 'install'],
      ['benchmark_generated', generation.id, 'benchmark_suite', 'knecta-fixture', fixture, page('knecta-fixture'), 'generate'],
      ['benchmark_public_pack', packInstall.id, 'benchmark_suite', 'bird-minidev', expect.stringContaining('BIRD'), page('bird-minidev'), 'pack_install'],
      ['benchmark_suite', removal.id, 'benchmark_suite', 'ya-no-existe', 'ya-no-existe', page('ya-no-existe'), 'uninstall'],
      ['benchmark_checks', checks.id, 'benchmark_suite', 'knecta-fixture', fixture, page('knecta-fixture'), 'component_checks'],
    ]);
    for (const { progress } of items) expect(progress).toMatchObject({ status: 'running', startedBy: { id: lucia, name: 'Lucía Herrera' } });
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(await names(mateo)).toEqual([]);
    const types = async (permission: string) => [...new Set((await list(lucia, [permission])).items.map(({ type }) => type))];
    expect(await types(PERMISSIONS.DATA_IMPORTS_READ)).toEqual(['data_import_run']);
    expect(await types(PERMISSIONS.BENCHMARKS_READ)).toEqual(['benchmark_suite', 'benchmark_generated', 'benchmark_public_pack', 'benchmark_checks']);
  });

  it('leaves out a deletion that is part of another job, whose audit still names the person', async () => {
    const ontologyId = await makeOntology('Interna');
    const model = await makeModel('Interno');
    await ontologyDeletions.claim(ontologyId, lucia, null);
    await modelDeletions.claim(model.id, lucia, null);
    expect(await names()).toEqual([]);
    expect(await db.auditEvent.count({ where: { actorUserId: lucia, targetId: { in: [ontologyId, model.id] } } })).toBe(2);

    const [byHand, modelByHand] = [await makeOntology('Mía'), await makeModel('Mío')];
    await ontologyDeletions.claim(byHand, lucia);
    await modelDeletions.claim(modelByHand.id, lucia);
    expect((await names()).sort()).toEqual(['ontology_deletion Mía', 'semantic_model_deletion Mío']);
  });

  it('keeps a job that ended for 24 hours', async () => {
    const ends = { Hoy: 23, Ayer: 25 };
    for (const [name, hours] of Object.entries(ends)) {
      const ended = { startedAt: hoursAgo(hours + 1), finishedAt: hoursAgo(hours) };
      const [ontologyId, model] = [await makeOntology(name), await makeModel(name)];
      await db.ontologyBuild.create({
        data: { ontologyId, kind: 'create', status: 'failed', steps: [{ key: 'load_graph', state: 'failed', errorCode: 'internal' }], startedByUserId: lucia, ...ended },
      });
      await db.ontologyDeletion.create({ data: { ontologyId, status: 'stopped', errorCode: 'internal', steps: [], startedByUserId: lucia, startedAt: ended.startedAt, stoppedAt: ended.finishedAt } });
      await db.ontologyValueRefresh.create({ data: { ontologyId, status: 'completed', steps: [], startedByUserId: lucia, ...ended } });
      await db.ontologyDoctorRun.create({
        data: { ontologyId, tier: 'quick', trigger: 'manual', status: 'cancelled', progress: { steps: [] }, startedByUserId: lucia, createdAt: ended.startedAt, ...ended },
      });
      await db.semanticModelRun.create({
        data: { semanticModelId: model.id, name: 'x', status: 'completed', createdByUserId: lucia, startedAt: ended.startedAt, completedAt: ended.finishedAt },
      });
      await db.semanticModelSuggestionJob.create({ data: { semanticModelId: model.id, userId: lucia, status: 'completed', steps: [], ...ended } });
      await db.semanticModelDeletion.create({ data: { semanticModelId: model.id, status: 'stopped', errorCode: 'internal', steps: [], startedByUserId: lucia, startedAt: ended.startedAt, stoppedAt: ended.finishedAt } });
      const { id: importId } = await makeImport(name);
      await db.dataImportRun.create({ data: { importId, status: 'completed', createdByUserId: lucia, startedAt: ended.startedAt, completedAt: ended.finishedAt } });
      // Its name is that of the suite, so the older one is a suite nobody knows
      const suiteKey = name === 'Hoy' ? 'knecta-fixture' : 'ayer';
      const { id: installId } = await makeInstall(suiteKey);
      await db.benchmarkSuiteJob.create({ data: { installId, slot: 'suite', kind: 'restore', status: 'completed', steps: [], startedByUserId: lucia, ...ended } });
      await db.benchmarkCheckRun.create({ data: { suiteKey, suiteVersion: '1', status: 'completed', steps: [], startedByUserId: lucia, startedAt: ended.startedAt, completedAt: ended.finishedAt } });
    }
    const { items } = await list();
    const suites = items.filter(({ subject }) => subject.kind === 'benchmark_suite');
    expect(suites.map(({ type, subject }) => [type, subject.id]).sort()).toEqual([
      ['benchmark_checks', 'knecta-fixture'],
      ['benchmark_suite', 'knecta-fixture'],
    ]);
    expect(items.filter((job) => !suites.includes(job)).map(({ subject }) => subject.name)).toEqual(Array(8).fill(`${prefix} Hoy`));
    expect(items.find(({ type }) => type === 'ontology_build')!.progress).toMatchObject({ status: 'failed', errorCode: 'internal', canRetry: true });
    expect(items.find(({ type }) => type === 'ontology_deletion')!.progress).toMatchObject({ status: 'stopped', canRetry: true });
  });

  it('leaves out work nobody asked for: check-ups on a schedule or after a change, and the refresh after a build', async () => {
    const ontologyId = await makeOntology('Ventas');
    const progress = { steps: [{ key: 'loading', state: 'done' }] };
    const run = { ontologyId, tier: 'quick' as const, status: 'completed' as const, progress, startedAt: hoursAgo(1), finishedAt: hoursAgo(1) };
    const triggers = Object.values((await import('@prisma/client')).OntologyDoctorTrigger).filter((trigger) => trigger !== 'manual');
    expect(triggers.length).toBeGreaterThan(0);
    await db.ontologyDoctorRun.createMany({ data: triggers.map((trigger) => ({ ...run, trigger, startedByUserId: lucia })) });
    await db.ontologyValueRefresh.create({ data: { ontologyId, steps: [] } });
    expect(await names()).toEqual([]);
  });

  it('keeps a job that runs among many that ended later, and the name of a run whose model was deleted', async () => {
    const run = (name: string, status: 'executing' | 'completed', start: number) => ({
      name: `${prefix} ${name}`,
      status,
      createdByUserId: lucia,
      startedAt: hoursAgo(start),
      completedAt: status === 'completed' ? hoursAgo(start) : null,
    });
    await db.semanticModelRun.createMany({ data: [run('Largo', 'executing', 20), ...Array.from({ length: 30 }, (_, i) => run(`Corto ${i}`, 'completed', 1 + i / 10))] });
    const found = await names();
    expect(found).toHaveLength(20);
    expect(found[0]).toBe('semantic_model_run Corto 0');
    expect(found.at(-1)).toBe('semantic_model_run Largo');
  });
});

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
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PERMISSIONS } from '../src/common/constants/roles.constants';
import { JobRunner } from '../src/common/jobs/job-runner';
import { MyJobsService } from '../src/jobs/my-jobs.service';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';
import { OntologyDeletionStore } from '../src/ontologies/deletion/ontology-deletion.store';
import { DoctorRunService } from '../src/ontologies/doctor/doctor-run.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { SemanticRunJobs } from '../src/semantic-models/runs/semantic-run-jobs.service';
import { SynonymJobsService } from '../src/semantic-models/suggestions/synonym-jobs.service';

const database = process.env.MY_JOBS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const SECRET = 'VALOR_SECRETO';
const HOUR = 60 * 60_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);
const none = undefined as never;

describeIfDb('My jobs (PostgreSQL integration, #830)', () => {
  jest.setTimeout(30_000);

  let db: PrismaClient;
  let service: MyJobsService;
  const lucia = randomUUID();
  const mateo = randomUUID();
  const users = [lucia, mateo];
  const prefix = `my-jobs-it-${randomUUID()}`;

  const list = (id = lucia, permissions: string[] = [PERMISSIONS.ONTOLOGIES_READ, PERMISSIONS.SEMANTIC_MODELS_READ]) => service.list({ id, permissions });
  const names = async (id = lucia) => (await list(id)).items.map(({ type, subject }) => `${type} ${subject.name?.replace(`${prefix} `, '')}`);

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
    new OntologyDeletionService(prisma, new OntologyDeletionStore(prisma, builds), none, none, none, undefined, undefined, undefined, undefined, jobs);
    new ValueIndexService(prisma, none, undefined, undefined, jobs);
    new DoctorRunService(prisma, none, none, undefined, undefined, jobs);
    new SemanticRunJobs(prisma, none, jobs);
    new SynonymJobsService(prisma, none, jobs);
    service = new MyJobsService(jobs);
  });

  afterEach(async () => {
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

    const { items, unavailable } = await list();
    expect(unavailable).toEqual([]);
    expect(items.map(({ type, id, subject, href, progress }) => [type, id, subject.kind, subject.id, subject.name?.replace(`${prefix} `, ''), href, progress.kind])).toEqual([
      ['ontology_build', building, 'ontology', building, 'Compras', `/ontologies/${building}`, 'rebuild'],
      ['ontology_deletion', deleting, 'ontology', deleting, 'Pagos', `/ontologies/${deleting}`, 'delete'],
      ['value_refresh', refreshing, 'ontology', refreshing, 'Ventas', `/ontologies/${refreshing}`, 'value_refresh'],
      ['doctor_check_up', run.id, 'ontology', checked, 'Envíos', `/ontologies/${checked}?section=doctor`, 'check_up_full'],
      ['semantic_model_run', generation.id, 'semantic_model', null, 'Nuevo', `/semantic-models/runs/${generation.id}`, 'generate'],
      ['synonym_suggestions', synonyms.id, 'semantic_model', model.id, 'Clientes', `/semantic-models/${model.id}/datasets`, 'suggest_synonyms'],
    ]);
    for (const { progress } of items) {
      expect(progress).toMatchObject({ status: 'running', finishedAt: null, startedBy: { id: lucia, name: 'Lucía Herrera' } });
    }
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(await names(mateo)).toEqual([]);
    expect((await list(lucia, [PERMISSIONS.SEMANTIC_MODELS_READ])).items.map(({ type }) => type)).toEqual(['semantic_model_run', 'synonym_suggestions']);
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
    }
    const { items } = await list();
    expect(items.map(({ subject }) => subject.name)).toEqual(Array(6).fill(`${prefix} Hoy`));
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

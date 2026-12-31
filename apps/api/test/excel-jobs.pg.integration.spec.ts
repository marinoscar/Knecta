/**
 * #1260: the Excel export, check and import jobs, against a real PostgreSQL,
 * with a fake work: the unique indexes and the check constraint, the claim,
 * stop, a dead process, the 24 hour retention and what reaches a log or a row.
 * Two runners and Prisma clients stand for two API processes.
 *
 * Opt-in: runs only when EXCEL_JOBS_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). Its sweeps and its purge read the whole job table, so
 * give it a database of its own. It deletes what it creates.
 *   EXCEL_JOBS_IT_DATABASE=excel_jobs POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js 'excel-jobs\.pg'
 */
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { format } from 'util';
import { JobRunner } from '../src/common/jobs/job-runner';
import { ExcelJob, ExcelJobError, ExcelJobSubject } from '../src/excel-jobs/excel-job';
import { ExcelJobRetentionTask } from '../src/excel-jobs/excel-job-retention.task';
import {
  EXCEL_JOB_KEPT_MS,
  EXCEL_MODEL_JOB,
  EXCEL_ONTOLOGY_JOB,
  ExcelJobsService,
  StartExcelJob,
} from '../src/excel-jobs/excel-jobs.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { holdModelUnlessDeleting } from '../src/semantic-models/deletion/model-deletion-guard';

const database = process.env.EXCEL_JOBS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(60000);

/** Content of a file, a report and an error: none may reach a log line, or a job's row. */
const SECRET = { file: 'ZQFILEBYTES', fileName: 'ZQFILENAME.xlsx', report: 'ZQREPORT', error: 'ZQERROR', name: 'ZQNEWMODEL' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  const body = (error as HttpException).getResponse() as { code?: string; details?: { jobId: string } };
  return { status: (error as HttpException).getStatus(), code: body.code, details: body.details };
};

describeIfDb('Excel jobs (PostgreSQL, #1260)', () => {
  let db: PrismaClient;
  let db2: PrismaClient;
  let userId: string;
  let otherId: string;
  let modelId: string;
  let ontologyId: string;
  const runners: JobRunner[] = [];
  const logged: string[] = [];

  const api = (prisma: PrismaClient = db) => {
    const runner = new JobRunner();
    runners.push(runner);
    return { runner, jobs: new ExcelJobsService(prisma as unknown as PrismaService, runner) };
  };
  type Api = ReturnType<typeof api>;
  const done = (a: Api, jobId: string) =>
    a.runner.held(EXCEL_MODEL_JOB).get(jobId)?.run?.done ?? a.runner.held(EXCEL_ONTOLOGY_JOB).get(jobId)?.run?.done ?? Promise.resolve();

  const user = () => ({ id: userId });
  const model = () => ({ semanticModelId: modelId });
  const ontology = () => ({ ontologyId });
  const guardOf = (subject: ExcelJobSubject) =>
    'semanticModelId' in subject
      ? (tx: Prisma.TransactionClient) => holdModelUnlessDeleting(tx, subject.semanticModelId)
      : async () => undefined;

  const start = async (a: Api, over: Partial<StartExcelJob> & { work: StartExcelJob['work'] }) => {
    const subject = over.subject ?? model();
    const started = await a.jobs.start({ kind: 'export', userId, guard: guardOf(subject), ...over, subject } as StartExcelJob);
    return started;
  };
  const run = async (a: Api, over: Parameters<typeof start>[1]) => {
    const started = await start(a, over);
    await done(a, started.jobId);
    return a.jobs.get(over.subject ?? model(), started.jobId, user());
  };
  const rowOf = (id: string) => db.excelJob.findUniqueOrThrow({ where: { id } });
  const upload = () => ({ bytes: Buffer.from(SECRET.file), name: SECRET.fileName });

  const exportWork = async (job: ExcelJob) => {
    await job.stepStarted('read_content');
    job.record({ subjectVersion: 3, fileVersion: 3, counts: { datasets: 2 } });
    await job.stepEnded('read_content', 'done');
    await job.stepStarted('write_workbook');
    await job.stepEnded('write_workbook', 'done');
    await job.stepStarted('store_file');
    await job.storeFile(upload());
    await job.stepEnded('store_file', 'done');
  };
  const checkWork = async (job: ExcelJob) => {
    await job.stepStarted('read_file');
    expect((await job.readFile()).bytes.toString()).toBe(SECRET.file);
    await job.stepEnded('read_file', 'done');
    await job.storeReport({ valid: false, text: SECRET.report });
  };
  /** Waits at a step until the gate opens, proving the claim after it. */
  const holdAt = (key: Parameters<ExcelJob['stepStarted']>[0], wait: ReturnType<typeof gate>, reached: ReturnType<typeof gate>) => async (job: ExcelJob) => {
    await job.stepStarted(key);
    reached.open();
    await wait.opened;
    await job.prove();
  };

  const newUser = async () => (await db.user.create({ data: { email: `excel-${randomUUID()}@example.com` } })).id;
  const newModel = async (status: 'ready' | 'deleting' = 'ready') =>
    (await db.semanticModel.create({ data: { name: `excel ${randomUUID()}`, status } })).id;

  beforeAll(async () => {
    const login = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${login}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    db = new PrismaClient({ datasourceUrl });
    db2 = new PrismaClient({ datasourceUrl });
    for (const method of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(format(...args)));
    }
  });

  beforeEach(async () => {
    userId = await newUser();
    otherId = await newUser();
    modelId = await newModel();
    ontologyId = (await db.ontology.create({ data: { name: `excel ${randomUUID()}`, status: 'ready' } })).id;
    logged.length = 0;
  });

  afterEach(async () => {
    await Promise.all(runners.splice(0).map((runner) => runner.shutdown()));
    await db.excelJob.deleteMany();
    await db.ontology.deleteMany({ where: { name: { startsWith: 'excel ' } } });
    await db.semanticModel.deleteMany({ where: { name: { startsWith: 'excel ' } } });
    await db.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await db.$disconnect();
    await db2.$disconnect();
  });

  it('completes an export, keeps its file, and shows it only to its starter and its subject', async () => {
    const a = api();
    const view = await run(a, { work: exportWork });

    expect(view).toMatchObject({
      kind: 'export',
      report: null,
      progress: { kind: 'excel_export', status: 'completed', percent: 100, errorCode: null, canCancel: false },
      file: { name: SECRET.fileName, size: SECRET.file.length, version: 3 },
    });
    expect(new Date(view.file!.availableUntil).getTime() - new Date(view.progress.finishedAt!).getTime()).toBe(EXCEL_JOB_KEPT_MS);
    expect((await a.jobs.file(model(), view.jobId, user())).bytes.toString()).toBe(SECRET.file);
    expect((await a.jobs.latest(model(), 'export', userId)).jobId).toBe(view.jobId);
    expect(await rowOf(view.jobId)).toMatchObject({ counts: { datasets: 2, fileBytes: SECRET.file.length }, subjectVersion: 3 });

    for (const call of [
      () => a.jobs.get(model(), view.jobId, { id: otherId }),
      () => a.jobs.get(ontology(), view.jobId, user()),
      () => a.jobs.get({ semanticModelId: randomUUID() }, view.jobId, user()),
      () => a.jobs.get({ newModelName: 'x' }, view.jobId, user()),
      () => a.jobs.file(model(), view.jobId, { id: otherId }),
      () => a.jobs.cancel(model(), view.jobId, { id: otherId }),
      () => a.jobs.latest(model(), 'check', userId),
      () => a.jobs.latest(model(), undefined, otherId),
    ]) {
      expect(await refusal(call())).toMatchObject({ status: 404, code: 'EXCEL_JOB_NOT_FOUND' });
    }
    expect(await refusal(a.jobs.cancel(model(), view.jobId, user()))).toMatchObject({ status: 409, code: 'EXCEL_JOB_NOT_RUNNING' });
  });

  it('completes a check that stops early, its remaining steps skipped, and refuses its download', async () => {
    const a = api();
    const view = await run(a, { kind: 'check', mode: 'merge', file: upload(), work: checkWork });

    expect(view.progress).toMatchObject({ status: 'completed', percent: 100 });
    expect(view.progress.steps.map(({ state }) => state)).toEqual(['done', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(view.report).toEqual({ valid: false, text: SECRET.report });
    expect(view.file).toBeNull();
    expect(await refusal(a.jobs.file(model(), view.jobId, user()))).toMatchObject({ status: 409, code: 'EXCEL_FILE_NOT_READY' });
  });

  it.each([
    [new ExcelJobError('workbook_not_knecta'), 'workbook_not_knecta'],
    [new Error(SECRET.error), 'internal'],
  ])('fails with a code: %#', async (error, code) => {
    const view = await run(api(), {
      work: async (job) => {
        await job.stepStarted('read_content');
        throw error;
      },
    });

    expect(view.progress).toMatchObject({ status: 'failed', errorCode: code, canCancel: false });
    expect(view.progress.steps[0]).toMatchObject({ state: 'failed', errorCode: code });
    expect(await refusal(api().jobs.file(model(), view.jobId, user()))).toMatchObject({ code: 'EXCEL_FILE_NOT_READY' });
  });

  it('is stopped during a step, also from another process', async () => {
    const a = api();
    const wait = gate();
    const reached = gate();
    const { jobId, progress } = await start(a, { work: holdAt('write_workbook', wait, reached) });
    expect(progress).toMatchObject({ status: 'running', canCancel: true });
    await reached.opened;

    const answer = await api(db2).jobs.cancel(model(), jobId, user());
    expect(answer.progress.canCancel).toBe(false);
    wait.open();
    await done(a, jobId);

    expect((await a.jobs.get(model(), jobId, user())).progress).toMatchObject({ status: 'cancelled', errorCode: null });
  });

  it('keeps a job of a document file apart from a workbook, also from another process (OSL.8)', async () => {
    const [a, b] = [api(), api(db2)];
    const wait = gate();
    const reached = gate();
    const started = await start(a, {
      kind: 'check',
      mode: 'merge',
      format: 'document',
      subject: ontology(),
      file: upload(),
      work: holdAt('check_document', wait, reached),
    });
    await reached.opened;

    expect(await rowOf(started.jobId)).toMatchObject({ format: 'document', status: 'running' });
    expect(await b.jobs.get(ontology(), started.jobId, user(), 'document')).toMatchObject({ jobId: started.jobId, progress: { kind: 'document_check' } });
    for (const call of [
      () => b.jobs.get(ontology(), started.jobId, user()),
      () => b.jobs.latest(ontology(), 'check', userId),
      () => b.jobs.cancel(ontology(), started.jobId, user()),
    ]) {
      expect(await refusal(call())).toMatchObject({ status: 404, code: 'EXCEL_JOB_NOT_FOUND' });
    }
    // One running job per person and subject, whatever the file
    expect(await refusal(start(b, { kind: 'check', mode: 'merge', subject: ontology(), file: upload(), work: checkWork }))).toMatchObject({
      status: 409,
      code: 'EXCEL_JOB_RUNNING',
      details: { jobId: started.jobId },
    });

    await b.jobs.cancel(ontology(), started.jobId, user(), 'document');
    wait.open();
    await done(a, started.jobId);
    expect(await b.jobs.latest(ontology(), 'check', userId, 'document')).toMatchObject({ jobId: started.jobId, progress: { status: 'cancelled' } });
  });

  it('cannot be stopped once it saves, nor afterwards', async () => {
    const a = api();
    const check = await run(a, { kind: 'check', subject: ontology(), file: upload(), mode: 'replace', work: checkWork });
    const wait = gate();
    const reached = gate();
    const { jobId } = await start(a, {
      kind: 'import',
      subject: ontology(),
      checkJobId: check.jobId,
      work: async (job) => {
        expect(job.info).toMatchObject({ mode: 'replace', checkJobId: check.jobId });
        expect((await job.readFile()).bytes.toString()).toBe(SECRET.file);
        await holdAt('save', wait, reached)(job);
        await job.stepEnded('save', 'done');
      },
    });
    await reached.opened;

    expect((await a.jobs.get(ontology(), jobId, user())).progress.canCancel).toBe(false);
    expect(await refusal(a.jobs.cancel(ontology(), jobId, user()))).toMatchObject({ status: 409, code: 'EXCEL_JOB_NOT_RUNNING' });
    expect((await rowOf(jobId)).cancelRequestedAt).toBeNull();
    wait.open();
    await done(a, jobId);
    expect((await a.jobs.get(ontology(), jobId, user())).progress).toMatchObject({ status: 'completed', canCancel: false });
  });

  it('refuses an import without a completed check of the same person and subject', async () => {
    const a = api();
    const failed = await run(a, { kind: 'check', file: upload(), work: async () => Promise.reject(new ExcelJobError('workbook_unreadable')) });
    const work = async () => undefined;

    expect(await refusal(start(a, { kind: 'import', checkJobId: failed.jobId, work }))).toMatchObject({ status: 409, code: 'CHECK_NOT_COMPLETED' });
    expect(await refusal(start(a, { kind: 'import', checkJobId: randomUUID(), work }))).toMatchObject({ status: 404, code: 'EXCEL_JOB_NOT_FOUND' });
    expect(await refusal(start(a, { kind: 'import', work }))).toMatchObject({ status: 404 });
    expect(await refusal(start(a, { kind: 'import', checkJobId: failed.jobId, userId: otherId, work }))).toMatchObject({ status: 404 });
  });

  it('keeps one running job per person and subject: the second start is 409 with the first', async () => {
    const a = api();
    const wait = gate();
    const work = () => wait.opened;
    for (const subject of [model(), ontology(), { newModelName: SECRET.name }] as ExcelJobSubject[]) {
      userId = await newUser();
      otherId = await newUser();
      const results = await Promise.allSettled([start(a, { subject, work }), start(api(db2), { subject, work })]);
      const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.jobId] : []));
      const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      expect(won).toHaveLength(1);
      expect(await refusal(Promise.reject(lost[0]))).toEqual({ status: 409, code: 'EXCEL_JOB_RUNNING', details: { jobId: won[0] } });
      // Another person is not held up
      await start(a, { subject, userId: otherId, work });
    }
    wait.open();
  });

  it('lets one person have 2 jobs running over all subjects, also when the starts come at once (#1279)', async () => {
    const a = api();
    const wait = gate();
    const work = () => wait.opened;
    const subjects: ExcelJobSubject[] = [model(), ontology(), { newModelName: SECRET.name }, { semanticModelId: await newModel() }];
    const results = await Promise.allSettled(subjects.map((subject, i) => start(i % 2 ? api(db2) : a, { subject, work })));
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));

    expect(await db.excelJob.count({ where: { userId, status: 'running' } })).toBe(2);
    expect(lost).toHaveLength(2);
    expect(await refusal(Promise.reject(lost[0]))).toEqual({ status: 409, code: 'EXCEL_JOB_RUNNING', details: { jobId: null } });
    // Another person has a line of their own
    await start(a, { userId: otherId, work });
    wait.open();
  });

  it('asks the guard in the transaction of the insert, and stores nothing when it refuses', async () => {
    const deleting = await newModel('deleting');
    const work = jest.fn();
    expect(await refusal(start(api(), { subject: { semanticModelId: deleting }, work }))).toMatchObject({ code: 'SEMANTIC_MODEL_DELETING' });
    await expect(start(api(), { subject: { semanticModelId: randomUUID() }, work })).rejects.toBeInstanceOf(NotFoundException);
    expect(await db.excelJob.count()).toBe(0);
    expect(work).not.toHaveBeenCalled();
  });

  it('moves a job of a new model to its model in the write that creates it, or not at all', async () => {
    const a = api();
    const subject = { newModelName: SECRET.name };
    const check = await run(a, { kind: 'check', subject, file: upload(), work: checkWork });
    expect(check.progress.steps).toHaveLength(5);
    // A second check reads the file of the first: nobody uploads it twice
    const again = await run(a, { kind: 'check', subject, checkJobId: check.jobId, work: checkWork });
    expect(again.progress.status).toBe('completed');

    const create = (rollBack: boolean) => async (job: ExcelJob) => {
      await job.stepStarted('save');
      await db.$transaction(async (tx) => {
        const { id } = await tx.semanticModel.create({ data: { name: `excel ${randomUUID()}` } });
        await job.adoptModel(tx, id);
        if (rollBack) throw new ExcelJobError('write_too_slow');
      });
      await job.stepEnded('save', 'done');
    };
    const rolledBack = await run(a, { kind: 'import', subject, checkJobId: again.jobId, work: create(true) });
    expect(rolledBack.semanticModelId).toBeUndefined();
    expect(await rowOf(rolledBack.jobId)).toMatchObject({ newModelName: SECRET.name, semanticModelId: null, status: 'failed' });

    const view = await run(a, { kind: 'import', subject, checkJobId: again.jobId, work: create(false) });
    const row = await rowOf(view.jobId);
    expect(row).toMatchObject({ newModelName: null, semanticModelId: view.semanticModelId, status: 'completed' });
    expect(view.semanticModelId).toBeDefined();
    // Found as the job of the new model, and as a job of the model
    expect((await a.jobs.latest(subject, 'import', userId)).jobId).toBe(view.jobId);
    expect((await a.jobs.get({ semanticModelId: row.semanticModelId! }, view.jobId, user())).jobId).toBe(view.jobId);
  });

  describe('a process that stopped', () => {
    const kill = (id: string) => db.excelJob.update({ where: { id }, data: { heartbeatAt: new Date(Date.now() - 10 * 60_000) } });

    it('ends the job of a dead process as interrupted', async () => {
      const a = api();
      const wait = gate();
      const reached = gate();
      const { jobId } = await start(a, { subject: ontology(), work: holdAt('write_workbook', wait, reached) });
      await reached.opened;
      await kill(jobId);

      const b = api(db2);
      await b.runner.sweep(EXCEL_MODEL_JOB);
      expect((await rowOf(jobId)).status).toBe('running');
      await b.runner.sweep(EXCEL_ONTOLOGY_JOB);

      const view = await b.jobs.get(ontology(), jobId, user());
      expect(view.progress).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
      expect(view.progress.steps[1]).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
      // The first process wakes up: it writes nothing more
      wait.open();
      await sleep(200);
      expect((await rowOf(jobId)).errorCode).toBe('interrupted');
    });

    it('ends the check of a model document as interrupted, seen from another process (OSL.14)', async () => {
      const a = api();
      const wait = gate();
      const reached = gate();
      const { jobId } = await start(a, { kind: 'check', mode: 'merge', format: 'document', file: upload(), work: holdAt('look_up_tables', wait, reached) });
      await reached.opened;
      await kill(jobId);

      const b = api(db2);
      await b.runner.sweep(EXCEL_MODEL_JOB);
      const view = await b.jobs.get(model(), jobId, user(), 'document');
      expect(view.progress).toMatchObject({ kind: 'document_check', status: 'failed', errorCode: 'interrupted' });
      expect(view.progress.steps.map((s) => s.key)).toEqual(['read_file', 'check_document', 'look_up_tables', 'compare']);
      wait.open();
      await sleep(200);
      expect((await rowOf(jobId)).errorCode).toBe('interrupted');
    });

    it('ends the job a shutdown gave back', async () => {
      const a = api();
      const wait = gate();
      const reached = gate();
      const { jobId } = await start(a, { work: holdAt('read_content', wait, reached) });
      await reached.opened;
      await a.runner.shutdown();
      expect(await rowOf(jobId)).toMatchObject({ status: 'running', claimToken: null });

      const b = api(db2);
      await b.runner.sweep(EXCEL_MODEL_JOB);
      expect(await rowOf(jobId)).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
      wait.open();
    });
  });

  it('lists a person their jobs for the work in progress menu, by subject kind', async () => {
    const a = api();
    await run(a, { work: exportWork });
    await run(a, { kind: 'check', subject: ontology(), file: upload(), work: checkWork });
    await run(a, { kind: 'check', subject: { newModelName: SECRET.name }, file: upload(), work: checkWork });
    const listed = async (type: string, id: string) => {
      const mine = a.runner.registered().find(({ name }) => name === type)!.mine!;
      return { permission: mine.permission, rows: await mine.listMine({ userId: id, since: new Date(Date.now() - 60_000), take: 20 }) };
    };

    const models = await listed(EXCEL_MODEL_JOB, userId);
    expect(models.permission).toBe('semantic_models:read');
    expect(models.rows.map((r) => [r.type, r.subject.kind, r.subject.id, r.href])).toEqual(
      expect.arrayContaining([
        ['excel_export', 'semantic_model', modelId, `/semantic-models/${modelId}?excel=${models.rows.find((r) => r.type === 'excel_export')!.id}`],
        ['excel_check', 'semantic_model', null, `/semantic-models?excel=${models.rows.find((r) => r.type === 'excel_check')!.id}`],
      ]),
    );
    expect(models.rows.find((r) => r.type === 'excel_check')!.subject.name).toBe(SECRET.name);

    const ontologies = await listed(EXCEL_ONTOLOGY_JOB, userId);
    expect(ontologies.permission).toBe('ontologies:read');
    expect(ontologies.rows).toMatchObject([{ type: 'excel_check', subject: { kind: 'ontology', id: ontologyId }, href: expect.stringMatching(`^/ontologies/${ontologyId}\\?excel=`) }]);
    expect((await listed(EXCEL_MODEL_JOB, otherId)).rows).toEqual([]);
  });

  it('deletes a job that ended 25 hours ago with its contents, not one of 23 hours ago nor a running one', async () => {
    const a = api();
    const wait = gate();
    const old = await run(a, { work: exportWork });
    const young = await run(a, { work: exportWork });
    const running = await start(a, { work: () => wait.opened });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    await db.excelJob.update({ where: { id: old.jobId }, data: { finishedAt: hoursAgo(25) } });
    await db.excelJob.update({ where: { id: young.jobId }, data: { finishedAt: hoursAgo(23) } });
    await db.excelJob.update({ where: { id: running.jobId }, data: { startedAt: hoursAgo(30) } });

    await new ExcelJobRetentionTask(a.jobs).handleCron();

    expect((await db.excelJob.findMany({ select: { id: true } })).map((r) => r.id).sort()).toEqual([young.jobId, running.jobId].sort());
    expect((await db.excelJobContent.findMany({ select: { jobId: true } })).map((r) => r.jobId)).toEqual([young.jobId]);
    wait.open();
  });

  it('goes with its semantic model, and its worker stops', async () => {
    const a = api();
    const wait = gate();
    const reached = gate();
    const { jobId } = await start(a, { work: holdAt('read_content', wait, reached) });
    await reached.opened;
    await db.semanticModel.delete({ where: { id: modelId } });
    wait.open();
    await done(a, jobId);

    expect(await db.excelJob.count()).toBe(0);
    expect(await db.excelJobContent.count()).toBe(0);
  });

  it('keeps file names, contents and error messages out of the logs and of the rows of jobs', async () => {
    const a = api();
    await run(a, { work: exportWork });
    await run(a, { kind: 'check', subject: ontology(), file: upload(), work: checkWork });
    await run(a, { subject: ontology(), work: async () => Promise.reject(new Error(SECRET.error)) });

    const rows = JSON.stringify(await db.excelJob.findMany());
    for (const secret of Object.values(SECRET)) {
      expect(logged.join('\n')).not.toContain(secret);
      expect(rows).not.toContain(secret);
    }
  });

  describe('the database itself', () => {
    const insert = (data: Partial<Prisma.ExcelJobUncheckedCreateInput>) =>
      db.excelJob.create({ data: { kind: 'export', userId, steps: [], ...data } });

    it('wants exactly one subject', async () => {
      for (const data of [{}, { semanticModelId: modelId, ontologyId }, { semanticModelId: modelId, newModelName: 'n' }, { ontologyId, newModelName: 'n' }]) {
        await expect(insert(data)).rejects.toThrow(/excel_jobs_one_subject/);
      }
    });

    it.each([
      ['a model', () => ({ semanticModelId: modelId })],
      ['an ontology', () => ({ ontologyId })],
      ['a new model', () => ({ newModelName: 'n' })],
    ])('allows one running job per person for %s, and any number that ended', async (_, subject) => {
      await insert(subject());
      await expect(insert(subject())).rejects.toMatchObject({ code: 'P2002' });
      await insert({ ...subject(), userId: otherId });
      await insert({ ...subject(), status: 'completed' });
      await insert({ ...subject(), status: 'failed' });
    });

    it('lets one person run a job on each of two subjects, and two new models count as one', async () => {
      await insert({ semanticModelId: modelId });
      await insert({ ontologyId });
      await insert({ newModelName: 'a' });
      await insert({ semanticModelId: await newModel() });
      await expect(insert({ newModelName: 'b' })).rejects.toMatchObject({ code: 'P2002' });
    });

    it('keeps an import whose check was deleted', async () => {
      const check = await insert({ kind: 'check', semanticModelId: modelId, status: 'completed' });
      const imported = await insert({ kind: 'import', semanticModelId: modelId, checkJobId: check.id });
      await db.excelJob.delete({ where: { id: check.id } });
      expect((await rowOf(imported.id)).checkJobId).toBeNull();
    });
  });
});

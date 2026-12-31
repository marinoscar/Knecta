import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PERMISSIONS, type PermissionName } from '../common/constants/roles.constants';
import { abandoned, JobClaimLostError } from '../common/jobs/job-claim';
import { rowHooks } from '../common/jobs/job-recorder';
import { JobRunner } from '../common/jobs/job-runner';
import { interruptSteps, isFinished, JOB_STARTER_SELECT, resumeSteps, type JobProgressView } from '../common/jobs/job-steps';
import { ago } from '../common/jobs/job-timing';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../common/jobs/my-jobs';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import {
  ExcelJob,
  excelJobCodeOf,
  excelJobSteps,
  excelProgressKind,
  type ExcelJobCounts,
  type ExcelJobFile,
  type ExcelJobFormat,
  type ExcelJobKind,
  type ExcelJobMode,
  type ExcelJobState,
  type ExcelJobStorage,
  type ExcelJobSubject,
  type ExcelJobView,
} from './excel-job';

/** One job type per subject kind: what a person may list differs. */
export const EXCEL_MODEL_JOB = 'excel_job_semantic_model';
export const EXCEL_ONTOLOGY_JOB = 'excel_job_ontology';
/** A job, its file and its report are deleted this long after it ended. */
export const EXCEL_JOB_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Excel jobs one person may have running, over all subjects. Two processes
 * read and write workbooks for the whole API, and the others wait in line: so
 * no person has more than this in the line (#1279).
 */
export const EXCEL_JOBS_PER_PERSON = 2;

/** `varchar(200)` counts characters. */
const FILE_NAME_MAX = 200;

/**
 * Refuses a subject that is being deleted (or is gone), inside the transaction
 * that inserts the job: `holdModelUnlessDeleting` or `lockUnlessDeleting`.
 */
export type ExcelSubjectGuard = (tx: Prisma.TransactionClient) => Promise<unknown>;

export type StartExcelJob = {
  kind: ExcelJobKind;
  /** What the file is; `xlsx` when absent. A job is read, and built on, only by the routes of its format. */
  format?: ExcelJobFormat;
  userId: string;
  /** Without it, an import takes the mode of its check. */
  mode?: ExcelJobMode;
  /**
   * The completed check an `import` applies (required), or an earlier check
   * whose file a new `check` reads again. Its file is copied into the new job.
   */
  checkJobId?: string;
  /** The upload of a `check`. */
  file?: ExcelJobFile;
  /** Runs outside the request. It returns (completed) or throws (failed). */
  work: (job: ExcelJob, signal: AbortSignal) => Promise<void>;
} & (
  | { subject: { semanticModelId: string } | { ontologyId: string }; guard: ExcelSubjectGuard }
  // A model that does not exist yet cannot be being deleted
  | { subject: { newModelName: string }; guard?: ExcelSubjectGuard }
);

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

/** The columns a running job writes; each write is a sign of life too. */
const toRow = ({ status, steps, counts, subjectVersion, fileVersion, finishedAt, errorCode }: ExcelJobState) => ({
  // Never `partial` or `stopped`: `run` finishes every step of a job that completes
  status: status as 'running' | 'completed' | 'failed' | 'cancelled',
  steps: asJson(steps),
  counts: asJson(counts),
  subjectVersion,
  fileVersion,
  finishedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

const VIEW_SELECT = {
  format: true,
  id: true,
  kind: true,
  status: true,
  semanticModelId: true,
  ontologyId: true,
  newModelName: true,
  userId: true,
  steps: true,
  counts: true,
  fileVersion: true,
  errorCode: true,
  cancelRequestedAt: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  user: JOB_STARTER_SELECT,
} satisfies Prisma.ExcelJobSelect;
type ViewRow = Prisma.ExcelJobGetPayload<{ select: typeof VIEW_SELECT }>;

/** A person's own jobs on one subject; those of new models are told apart by the flag in `counts`. Without `format`, of any. */
function ofSubject(subject: ExcelJobSubject, userId: string, format?: ExcelJobFormat): Prisma.ExcelJobWhereInput {
  if (format) return { ...ofSubject(subject, userId), format };
  if ('semanticModelId' in subject) return { userId, semanticModelId: subject.semanticModelId };
  if ('ontologyId' in subject) return { userId, ontologyId: subject.ontologyId };
  return { userId, counts: { path: ['newModel'], equals: true } };
}

/** A job can be stopped until it starts to save. */
const mayStop = (steps: { key: string; state: string }[]) => steps.every(({ key, state }) => key !== 'save' || state === 'waiting');

function toProgress(row: ViewRow): JobProgressView {
  const definition = excelJobSteps(row.kind, row.ontologyId !== null, row.format);
  return definition.view(
    { ...row, kind: excelProgressKind(row.kind, row.format), startedByUser: row.user },
    { cancel: !row.cancelRequestedAt && mayStop(definition.parse(row.steps)) },
  )!;
}

/**
 * Excel exports, checks and imports as background jobs (#1260), one row of
 * `excel_jobs` each. The service knows no semantic model and no ontology: the
 * caller gives the work, and the guard that refuses a subject being deleted
 * (only the business controller may call a write of the business layer).
 *
 * Only the person who started a job sees it: its file and report hold content.
 * A person has at most one running job per subject, and
 * `EXCEL_JOBS_PER_PERSON` in all. A job whose process stopped
 * is ended as interrupted. Logs hold ids, codes and kinds only.
 */
@Injectable()
export class ExcelJobsService {
  private readonly logger = new Logger(ExcelJobsService.name);
  private readonly jobs: JobRunner;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner();
    this.register(EXCEL_MODEL_JOB, PERMISSIONS.SEMANTIC_MODELS_READ, { ontologyId: null });
    this.register(EXCEL_ONTOLOGY_JOB, PERMISSIONS.ONTOLOGIES_READ, { ontologyId: { not: null } });
  }

  private register(name: string, permission: PermissionName, scope: Prisma.ExcelJobWhereInput): void {
    this.jobs.register({
      name,
      noun: 'Excel jobs',
      findAbandoned: () => this.prisma.excelJob.findMany({ where: { AND: [scope, abandoned()] }, select: { id: true } }),
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.endAbandoned(id),
      release: (claims) =>
        this.prisma.excelJob.updateMany({
          where: { status: 'running', claimToken: { in: claims.map(({ token }) => token) } },
          data: { claimToken: null },
        }),
      mine: { permission, listMine: (query) => this.mine(scope, query) },
    });
  }

  private async mine(scope: Prisma.ExcelJobWhereInput, { userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.excelJob.findMany({
      where: { ...scope, userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: { ...VIEW_SELECT, semanticModel: { select: { name: true } }, ontology: { select: { name: true } } },
    });
    return rows.map((row) => {
      const ontology = row.ontologyId !== null;
      const id = ontology ? row.ontologyId : row.semanticModelId;
      const page = ontology ? '/ontologies' : '/semantic-models';
      return {
        type: excelProgressKind(row.kind, row.format),
        id: row.id,
        subject: {
          kind: ontology ? ('ontology' as const) : ('semantic_model' as const),
          id,
          name: (ontology ? row.ontology?.name : row.semanticModel?.name) ?? row.newModelName,
        },
        progress: toProgress(row),
        // The page tells by the parameter which dialog follows the job
        href: `${page}${id ? `/${id}` : ''}?${row.format === 'xlsx' ? 'excel' : row.format}=${row.id}`,
      };
    });
  }

  /**
   * Inserts the job and starts its work in the background. Throws what the
   * guard throws; 409 `EXCEL_JOB_RUNNING` with `details.jobId` while a job of
   * this person on this subject runs, and with `details.jobId` null while
   * `EXCEL_JOBS_PER_PERSON` jobs of theirs run elsewhere; 404 `EXCEL_JOB_NOT_FOUND` for a
   * `checkJobId` that is not their check of this subject, 409
   * `CHECK_NOT_COMPLETED` when it has not completed.
   */
  async start(input: StartExcelJob): Promise<{ jobId: string; progress: JobProgressView }> {
    const { kind, subject, userId, checkJobId, work, format = 'xlsx' } = input;
    const check = checkJobId ? await this.completedCheck(subject, checkJobId, userId, format) : null;
    if (kind === 'import' && !check) throw this.notFound();
    const upload = input.file ?? (check ? await this.contentFile(check.id) : null);
    if (kind !== 'export' && !upload) throw this.notFound();

    const ontology = 'ontologyId' in subject;
    const claimToken = randomUUID();
    const state: ExcelJobState = {
      status: 'running',
      steps: excelJobSteps(kind, ontology, format).initial(),
      counts: 'newModelName' in subject ? { newModel: true } : {},
      subjectVersion: null,
      fileVersion: null,
    };
    const mode = input.mode ?? (check?.mode as ExcelJobMode | null | undefined) ?? null;
    const row = await this.create(
      {
        ...toRow(state),
        kind,
        format,
        ...subject,
        userId,
        mode,
        checkJobId: check?.id ?? null,
        claimToken,
        ...(upload ? { content: { create: { file: upload.bytes, fileName: cut(upload.name) } } } : {}),
      },
      subject,
      input.guard,
    );

    const { id } = row;
    const hooks = rowHooks<ExcelJobState, ReturnType<typeof toRow>>({
      prisma: this.prisma,
      token: claimToken,
      toRow,
      update: (client, where, data) => client.excelJob.updateMany({ where: { id, ...where }, data }),
      isCancelRequested: async () =>
        Boolean((await this.prisma.excelJob.findUnique({ where: { id }, select: { cancelRequestedAt: true } }))?.cancelRequestedAt),
    });
    const job = new ExcelJob(
      { id, token: claimToken },
      state,
      { ...hooks, onWriteError: (error) => this.logger.warn(`Progress of Excel job ${id} not written (${errorKind(error)})`) },
      { kind, format, subject, userId, mode, checkJobId: check?.id ?? null },
      this.storage(id),
    );
    this.jobs.start(ontology ? EXCEL_ONTOLOGY_JOB : EXCEL_MODEL_JOB, job, (_, signal) => this.run(job, signal, work));
    return { jobId: id, progress: toProgress(row) };
  }

  /** One job of the person who started it; 404 `EXCEL_JOB_NOT_FOUND` for anybody else, another subject and another format. */
  async get(subject: ExcelJobSubject, jobId: string, user: { id: string }, format: ExcelJobFormat = 'xlsx'): Promise<ExcelJobView> {
    return this.view(await this.find(subject, jobId, user.id, format), subject);
  }

  /** The person's own latest job on the subject, of one kind if given; 404 without one. */
  async latest(
    subject: ExcelJobSubject,
    kind: ExcelJobKind | undefined,
    userId: string,
    format: ExcelJobFormat = 'xlsx',
  ): Promise<ExcelJobView> {
    const row = await this.prisma.excelJob.findFirst({
      where: { ...ofSubject(subject, userId, format), ...(kind ? { kind } : {}) },
      orderBy: { startedAt: 'desc' },
      select: VIEW_SELECT,
    });
    if (!row) throw this.notFound();
    return this.view(row, subject);
  }

  /** Asks the job to stop (202). 409 `EXCEL_JOB_NOT_RUNNING` once it has ended, or has started to save. */
  async cancel(
    subject: ExcelJobSubject,
    jobId: string,
    user: { id: string },
    format: ExcelJobFormat = 'xlsx',
  ): Promise<{ jobId: string; progress: JobProgressView }> {
    const found = await this.find(subject, jobId, user.id, format);
    await this.prisma.$transaction(async (tx) => {
      // The update locks the row, so the job cannot start to save between it and the look at the steps
      const { count } = await tx.excelJob.updateMany({ where: { id: jobId, status: 'running' }, data: { cancelRequestedAt: new Date() } });
      if (count === 0) throw this.notRunning('This job has already ended');
      const row = await tx.excelJob.findUniqueOrThrow({ where: { id: jobId }, select: { steps: true } });
      if (!mayStop(excelJobSteps(found.kind, found.ontologyId !== null, found.format).parse(row.steps))) {
        throw this.notRunning('This job is saving and can no longer be stopped');
      }
    });
    this.jobs.cancel(found.ontologyId !== null ? EXCEL_ONTOLOGY_JOB : EXCEL_MODEL_JOB, jobId);
    return { jobId, progress: toProgress(await this.find(subject, jobId, user.id, format)) };
  }

  /** The workbook of a completed export; 409 `EXCEL_FILE_NOT_READY` for any other job. */
  async file(subject: ExcelJobSubject, jobId: string, user: { id: string }, format: ExcelJobFormat = 'xlsx'): Promise<ExcelJobFile> {
    const row = await this.find(subject, jobId, user.id, format);
    const file = row.kind === 'export' && row.status === 'completed' ? await this.contentFile(row.id) : null;
    if (!file) throw new ConflictException({ code: 'EXCEL_FILE_NOT_READY', message: 'There is no file to download for this job' });
    return file;
  }

  /** Deletes the jobs that ended more than 24 hours ago, with their files and reports. */
  async purgeExpired(): Promise<number> {
    const { count } = await this.prisma.excelJob.deleteMany({
      where: { status: { not: 'running' }, finishedAt: { lt: ago(EXCEL_JOB_KEPT_MS) } },
    });
    if (count > 0) this.logger.log(`Deleted ${count} Excel jobs that ended more than 24 hours ago`);
    return count;
  }

  // ─── The work ─────────────────────────────────────────────────────────────

  private async run(job: ExcelJob, signal: AbortSignal, work: StartExcelJob['work']): Promise<void> {
    const what = `Excel ${job.info.kind} job ${job.id}`;
    try {
      await work(job, signal);
      // A cancel that came before the last step ends the job as cancelled
      if (job.stopReason && !job.snapshot().steps.every(isFinished)) throw job.stopReason;
      for (const { key, state } of job.snapshot().steps) {
        if (state === 'running') await job.stepEnded(key, 'done');
        else if (state === 'waiting') await job.skip(key, 'not_needed');
      }
      await job.end('completed');
      this.logger.log(`${what} completed`);
    } catch (error) {
      // A subject that is being deleted can fail the work before the job has seen that it was stopped
      await job.isHeld();
      if (job.stopReason instanceof JobClaimLostError) {
        if (await this.isGone(job.id)) return this.logger.log(`${what} stopped: its row was deleted`);
        // The sweep ends it
        throw error;
      }
      if (job.stopReason) {
        await job.end(job.snapshot().steps.every(isFinished) ? 'completed' : 'cancelled');
        this.logger.log(`${what} stopped by its person`);
        return;
      }
      const code = excelJobCodeOf(error);
      await job.end('failed', { errorCode: code });
      this.logger.log(`${what} failed (${code})`);
      // For the log line of the runner
      if (code === 'internal') throw error;
    }
  }

  /** False when another process was faster, or the job gave a sign of life. */
  private async endAbandoned(id: string): Promise<boolean> {
    const row = await this.prisma.excelJob.findFirst({ where: { id, ...abandoned() } });
    if (!row) return false;
    const steps = excelJobSteps(row.kind, row.ontologyId !== null, row.format).parse(row.steps);
    // A cancel that was asked for counts only while nothing can have been saved
    const ended =
      row.cancelRequestedAt && mayStop(steps)
        ? { status: 'cancelled' as const, steps: resumeSteps(steps), errorCode: null }
        : { status: 'failed' as const, steps: interruptSteps(steps, 'interrupted'), errorCode: 'interrupted' };
    const { count } = await this.prisma.excelJob.updateMany({
      where: { id, ...abandoned() },
      data: { ...ended, steps: asJson(ended.steps), finishedAt: new Date(), claimToken: null },
    });
    return count > 0;
  }

  // ─── Rows and content ─────────────────────────────────────────────────────

  private storage(jobId: string): ExcelJobStorage {
    const held = (job: ExcelJob, data: Omit<Prisma.ExcelJobContentUncheckedCreateInput, 'jobId'>) =>
      this.prisma.$transaction(async (tx) => {
        await job.proveIn(tx);
        await tx.excelJobContent.upsert({ where: { jobId }, create: { jobId, ...data }, update: data });
      });
    return {
      readFile: () => this.contentFile(jobId),
      storeFile: async (job, file) => {
        job.record({ counts: { fileBytes: file.bytes.length } });
        await held(job, { file: file.bytes, fileName: cut(file.name) });
        await job.save();
      },
      storeReport: (job, report) => held(job, { report: asJson(report) }),
      adoptModel: async (tx, job, semanticModelId) => {
        const { count } = await tx.excelJob.updateMany({
          where: { id: jobId, status: 'running', claimToken: job.token },
          data: { semanticModelId, newModelName: null, heartbeatAt: new Date() },
        });
        if (count === 0) throw new JobClaimLostError();
      },
    };
  }

  private async contentFile(jobId: string): Promise<ExcelJobFile | null> {
    const content = await this.prisma.excelJobContent.findUnique({ where: { jobId }, select: { file: true, fileName: true } });
    return content?.file ? { bytes: Buffer.from(content.file), name: content.fileName ?? 'workbook.xlsx' } : null;
  }

  /** The check a new job builds on. */
  private async completedCheck(
    subject: ExcelJobSubject,
    checkJobId: string,
    userId: string,
    format: ExcelJobFormat,
  ): Promise<{ id: string; mode: string | null }> {
    const check = await this.prisma.excelJob.findFirst({
      where: { id: checkJobId, kind: 'check', ...ofSubject(subject, userId, format) },
      select: { id: true, status: true, mode: true },
    });
    if (!check) throw this.notFound();
    if (check.status !== 'completed') {
      throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
    }
    return check;
  }

  private async create(data: Prisma.ExcelJobUncheckedCreateInput, subject: ExcelJobSubject, guard?: ExcelSubjectGuard): Promise<ViewRow> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await guard?.(tx);
        await this.assertRoom(tx, data.userId, subject);
        return tx.excelJob.create({ data, select: VIEW_SELECT });
      });
    } catch (error) {
      // The partial unique indexes excel_jobs_one_live_*: two requests at once give one job
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const where =
        'newModelName' in subject ? { userId: data.userId, newModelName: { not: null } } : ofSubject(subject, data.userId);
      const live = await this.prisma.excelJob.findFirst({ where: { ...where, status: 'running' }, select: { id: true } });
      throw new ConflictException({
        code: 'EXCEL_JOB_RUNNING',
        message: 'Your Excel job here is still running',
        details: { jobId: live?.id ?? null },
      });
    }
  }

  /** A job on the same subject is left to the unique index, which names it. */
  private async assertRoom(tx: Prisma.TransactionClient, userId: string, subject: ExcelJobSubject): Promise<void> {
    // Held until the transaction ends: two requests of one person are counted one after the other
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 1279))`;
    const live = await tx.excelJob.findMany({
      where: { userId, status: 'running' },
      select: { semanticModelId: true, ontologyId: true, newModelName: true },
    });
    const here = live.some((job) =>
      'semanticModelId' in subject
        ? job.semanticModelId === subject.semanticModelId
        : 'ontologyId' in subject
          ? job.ontologyId === subject.ontologyId
          : job.newModelName !== null,
    );
    if (here || live.length < EXCEL_JOBS_PER_PERSON) return;
    throw new ConflictException({
      code: 'EXCEL_JOB_RUNNING',
      message: `You have ${EXCEL_JOBS_PER_PERSON} Excel jobs running. Wait for one to end.`,
      details: { jobId: null },
    });
  }

  /** The row went with its subject or its person. False when the database does not say. */
  private async isGone(id: string): Promise<boolean> {
    const row = await this.prisma.excelJob.findUnique({ where: { id }, select: { id: true } }).catch(() => undefined);
    return row === null;
  }

  private async find(subject: ExcelJobSubject, jobId: string, userId: string, format: ExcelJobFormat): Promise<ViewRow> {
    const row = await this.prisma.excelJob.findFirst({ where: { id: jobId, ...ofSubject(subject, userId, format) }, select: VIEW_SELECT });
    if (!row) throw this.notFound();
    return row;
  }

  /** The report is read only once the job has ended, and the file only for a download. */
  private async view(row: ViewRow, subject: ExcelJobSubject): Promise<ExcelJobView> {
    const content =
      row.status === 'running'
        ? null
        : await this.prisma.excelJobContent.findUnique({ where: { jobId: row.id }, select: { report: true, fileName: true } });
    const size = (row.counts as ExcelJobCounts).fileBytes;
    return {
      jobId: row.id,
      kind: row.kind,
      progress: toProgress(row),
      report: content?.report ?? null,
      file:
        row.kind === 'export' && row.status === 'completed' && row.finishedAt && content?.fileName && typeof size === 'number'
          ? {
              name: content.fileName,
              size,
              version: row.fileVersion,
              availableUntil: new Date(row.finishedAt.getTime() + EXCEL_JOB_KEPT_MS).toISOString(),
            }
          : null,
      ...('newModelName' in subject && row.semanticModelId ? { semanticModelId: row.semanticModelId } : {}),
    };
  }

  private notFound(): NotFoundException {
    return new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
  }

  private notRunning(message: string): ConflictException {
    return new ConflictException({ code: 'EXCEL_JOB_NOT_RUNNING', message });
  }
}

const cut = (name: string): string => [...name.replace(/\u0000/g, '')].slice(0, FILE_NAME_MAX).join('');

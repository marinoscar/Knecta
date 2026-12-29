import { HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { DocumentProcess } from '../../common/documents/document-process';
import { receiveDocument, removeLeftoverDocuments, type UploadedDocument } from '../../common/documents/document-upload';
import { DocumentReadError, type DocumentReadCode } from '../../common/documents/document.types';
import { abandoned, JobCancelledError, JobClaimLostError } from '../../common/jobs/job-claim';
import { rowHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, JOB_STARTER_SELECT, resumeSteps, type JobProgressView } from '../../common/jobs/job-steps';
import { ago } from '../../common/jobs/job-timing';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { ProcessTurns } from '../../common/utils/process-turns';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { assertModelNotDeleting, isSemanticModelDeleting, lockModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { CONTEXT_FILE_SELECT, factsOf, fileView, MAX_CONTEXT_FILES, toFileColumns, type ContextFileFacts, type ContextFileView } from './context-file-facts';
import {
  CONTEXT_FILE_JOB,
  CONTEXT_FILE_KEPT_MS,
  CONTEXT_FILE_STEPS,
  ContextFileJob,
  fileCodeOf,
  type ContextFileJobState,
  type ContextOwner,
} from './context-file-job';
import { countWords } from './context-parts';
import { ContextSectionsService } from './sections/context-sections.service';
import { contextFileLimit, contextFileNotFound, GenerationContextService, type ReadContextFile } from './generation-context.service';

/** Uploads per person per minute: a context can have 50 files, which are added together. */
export const CONTEXT_UPLOADS_PER_MINUTE = 60;

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

/** The columns of a job's row; each write is a sign of life too. */
const toRow = ({ status, steps, counts, finishedAt, errorCode }: ContextFileJobState) => ({
  // Never `partial` or `stopped`: a job that completes has read and stored its file
  status: status as 'running' | 'completed' | 'failed' | 'cancelled',
  steps: asJson(steps),
  counts: asJson(counts),
  finishedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

const JOB_SELECT = {
  id: true,
  status: true,
  steps: true,
  errorCode: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  user: JOB_STARTER_SELECT,
} satisfies Prisma.SemanticModelContextFileJobSelect;
type JobRow = Prisma.SemanticModelContextFileJobGetPayload<{ select: typeof JOB_SELECT }>;

/** Removing the file is what stops its job. */
const toProgress = (row: JobRow): JobProgressView => CONTEXT_FILE_STEPS.view({ ...row, kind: CONTEXT_FILE_JOB, startedByUser: row.user })!;

/** `POST …/context/files`. */
export interface ContextFileStarted {
  fileId: string;
  jobId: string;
  progress: JobProgressView;
}

/** `GET …/context/files/:fileId`. */
export interface ContextFileStatusView extends ContextFileView {
  fileId: string;
  jobId: string | null;
  staged: boolean;
  kind: 'file' | 'sql';
  pagesRead: number | null;
  /** Null until the file is read, and for one without text. */
  words: number | null;
  progress: JobProgressView | null;
}

/** What a file that cannot be read leaves in its part; `pages` of a PDF that were counted. */
const unreadable = (file: ContextFileFacts, readCode: DocumentReadCode, pages: number | null = null): ReadContextFile => ({
  text: '',
  file: { ...file, readStatus: 'unreadable', readCode, pages, pagesWithoutText: null, chars: 0, pageStarts: null },
});

/**
 * The files a person adds as context of a semantic model (SCE.3, #1337): kept
 * as text, never as the file. The upload makes a staged part, which nobody
 * reads yet, and a job reads the bytes into it in a process of its own. A
 * staged part then joins the context by itself, or waits until the person saves
 * the context with its id; nobody but that person sees it before.
 *
 * The bytes are in a temporary file from the upload to the end of the job. A
 * job whose process stopped has lost them: its file is unreadable, and is added
 * again by a person. Logs and job rows hold ids, codes and counts only, never a
 * file name or a text.
 */
@Injectable()
export class ContextFilesService {
  private readonly logger = new Logger(ContextFilesService.name);
  private readonly jobs: JobRunner;
  private readonly uploads = new InMemoryRateLimiter(CONTEXT_UPLOADS_PER_MINUTE, 60_000);

  /** Writes of one model wait for each other here, and not with a database connection each: many files are read together. */
  private readonly writes = new ProcessTurns(2);

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: GenerationContextService,
    private readonly documents: DocumentProcess,
    private readonly sections: ContextSectionsService,
    private readonly settings: SystemSettingsService,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner();
    this.jobs.register({
      name: CONTEXT_FILE_JOB,
      noun: 'context file jobs',
      findAbandoned: () => this.prisma.semanticModelContextFileJob.findMany({ where: abandoned(), select: { id: true } }),
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.endAbandoned(id),
      release: (claims) =>
        this.prisma.semanticModelContextFileJob.updateMany({
          where: { status: 'running', claimToken: { in: claims.map(({ token }) => token) } },
          data: { claimToken: null },
        }),
      mine: { permission: PERMISSIONS.SEMANTIC_MODELS_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.semanticModelContextFileJob.findMany({
      where: { userId, semanticModelId: { not: null }, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: { ...JOB_SELECT, semanticModel: { select: { id: true, name: true } } },
    });
    return rows.flatMap(({ semanticModel, ...row }) =>
      semanticModel
        ? [{ id: row.id, subject: { kind: 'semantic_model' as const, ...semanticModel }, progress: toProgress(row), href: `/semantic-models/${semanticModel.id}/datasets` }]
        : [],
    );
  }

  // ─── Requests ─────────────────────────────────────────────────────────────

  /**
   * Receives a file and reads it in the background; the files of one person are
   * read one after the other. What can be refused without the file is refused
   * first: 429, 404, 409 `SEMANTIC_MODEL_DELETING` and `CONTEXT_FILE_LIMIT`.
   */
  async upload(owner: ContextOwner, req: FastifyRequest, userId: string, { staged }: { staged: boolean }): Promise<ContextFileStarted> {
    this.assertRate(userId);
    await this.assertOwner(owner);
    await this.assertRoom(this.prisma, owner, userId);
    const { maxPdfMb, maxPages } = resolveSemanticModelSettings((await this.settings.getSettings())?.semanticModel).context.files;

    const upload = await receiveDocument(req, { maxPdfBytes: maxPdfMb * 1024 * 1024 });
    try {
      return await this.start(owner, upload, userId, { staged, maxPages });
    } catch (error) {
      await upload.remove();
      throw error;
    }
  }

  async get(owner: ContextOwner, fileId: string, userId: string): Promise<ContextFileStatusView> {
    const part = await this.find(owner, fileId, userId);
    const [job] = part.fileJobs;
    const progress = job ? toProgress(job) : null;
    const view = fileView(part);
    // The job ended without a word about the file
    const lost = view.readStatus === null && progress?.status !== 'running';
    const read = progress?.steps.find((step) => step.key === 'read_file');
    return {
      fileId,
      jobId: job?.id ?? null,
      staged: part.stagedAt !== null,
      kind: part.kind === 'sql' ? 'sql' : 'file',
      ...view,
      ...(lost ? { readStatus: 'unreadable' as const, readCode: 'READER_STOPPED' as const } : {}),
      pages: view.pages ?? read?.total ?? null,
      // None of a PDF with too many pages was read
      pagesRead: view.readCode === 'TOO_MANY_PAGES' ? null : (view.pages ?? (read?.total ? read.done : null)),
      words: view.chars ? await this.wordsOf(fileId) : null,
      progress,
    };
  }

  /** The text is read only once there is one, not with every poll. */
  private async wordsOf(fileId: string): Promise<number | null> {
    const part = await this.prisma.semanticModelContextPart.findUnique({ where: { id: fileId }, select: { text: true } });
    return part && countWords(part.text);
  }

  /** Takes a file out of the context, or an uploaded one back; one that is being read is read no further. */
  async remove(owner: ContextOwner, fileId: string, userId: string): Promise<void> {
    const part = await this.find(owner, fileId, userId);
    if (part.stagedAt !== null) {
      const jobs = part.fileJobs.map(({ id }) => id);
      const { count } = await this.prisma.$transaction(async (tx) => {
        await lockModelUnlessDeleting(tx, owner.id);
        await tx.semanticModelContextFileJob.updateMany({ where: { id: { in: jobs }, status: 'running' }, data: { cancelRequestedAt: new Date() } });
        return tx.semanticModelContextPart.deleteMany({ where: { id: fileId, stagedAt: { not: null } } });
      });
      jobs.forEach((id) => this.jobs.cancel(CONTEXT_FILE_JOB, id));
      if (count > 0) return this.logger.log(`Context file ${fileId} of model ${owner.id} taken back by user ${userId}`);
      // It joined the context meanwhile
    }
    if (!(await this.context.removeFile(owner.id, fileId, userId))) throw contextFileNotFound();
  }

  /** Deletes the jobs that ended, the files that nobody saved and the bytes that a process left behind, each after 24 hours. */
  async purgeExpired(): Promise<void> {
    const before = ago(CONTEXT_FILE_KEPT_MS);
    const files = await this.prisma.semanticModelContextPart.deleteMany({
      where: { stagedAt: { lt: before }, fileJobs: { none: { status: 'running' } } },
    });
    const jobs = await this.prisma.semanticModelContextFileJob.deleteMany({ where: { status: { not: 'running' }, finishedAt: { lt: before } } });
    const leftovers = await removeLeftoverDocuments();
    if (files.count + jobs.count + leftovers > 0) {
      this.logger.log(`Deleted ${files.count} context files nobody saved, ${jobs.count} ended context file jobs and ${leftovers} temporary files`);
    }
  }

  // ─── The work ─────────────────────────────────────────────────────────────

  private async start(
    owner: ContextOwner,
    upload: UploadedDocument,
    userId: string,
    { staged, maxPages }: { staged: boolean; maxPages: number },
  ): Promise<ContextFileStarted> {
    const { name, type, bytes, sha256 } = upload;
    const file: ContextFileFacts = {
      fileName: name, mime: type.mime, bytes, sha256, readStatus: null, readCode: null, pages: null, pagesWithoutText: null, chars: null, pageStarts: null,
    };
    const claimToken = randomUUID();
    const state: ContextFileJobState = { status: 'running', steps: CONTEXT_FILE_STEPS.initial(), counts: { bytes } };
    const { fileId, row } = await this.prisma.$transaction(async (tx) => {
      await lockModelUnlessDeleting(tx, owner.id);
      await this.assertRoom(tx, owner, userId);
      const part = await tx.semanticModelContextPart.create({
        // Its place is given when it joins the context
        data: { semanticModelId: owner.id, position: 0, kind: type.kind, title: name, text: '', ...toFileColumns(file), addedById: userId, stagedAt: new Date() },
        select: { id: true },
      });
      return {
        fileId: part.id,
        row: await tx.semanticModelContextFileJob.create({
          data: { ...toRow(state), semanticModelId: owner.id, partId: part.id, staged, userId, claimToken },
          select: JOB_SELECT,
        }),
      };
    });

    const { id } = row;
    const job = new ContextFileJob({ id, token: claimToken }, state, {
      ...rowHooks<ContextFileJobState, ReturnType<typeof toRow>>({
        prisma: this.prisma,
        token: claimToken,
        toRow,
        update: (client, where, data) => client.semanticModelContextFileJob.updateMany({ where: { id, ...where }, data }),
        isCancelRequested: async () =>
          Boolean((await this.prisma.semanticModelContextFileJob.findUnique({ where: { id }, select: { cancelRequestedAt: true } }))?.cancelRequestedAt),
      }),
      onWriteError: (error) => this.logger.warn(`Progress of context file job ${id} not written (${errorKind(error)})`),
    });
    this.jobs.start(CONTEXT_FILE_JOB, job, () => this.run(job, { owner, fileId, file, upload, userId, staged, maxPages }));
    return { fileId, jobId: id, progress: toProgress(row) };
  }

  private async run(
    job: ContextFileJob,
    work: { owner: ContextOwner; fileId: string; file: ContextFileFacts; upload: UploadedDocument; userId: string; staged: boolean; maxPages: number },
  ): Promise<void> {
    const { owner, fileId, upload, userId } = work;
    let read: ReadContextFile;
    try {
      read = await this.read(job, work);
    } finally {
      await upload.remove();
    }
    const { readCode, pages, pagesWithoutText, chars } = read.file;
    job.record({ pages, pagesWithoutText, chars });
    const errorCode = readCode ? fileCodeOf(readCode) : undefined;
    await job.stepEnded('read_file', errorCode ? 'failed' : 'done', errorCode);
    if (!errorCode) await job.stepStarted('save_text');
    try {
      await this.writes.run(owner.id, () => this.store(owner, fileId, read, userId, work.staged, (tx) => job.proveIn(tx)));
    } catch (error) {
      // The file was removed, or goes with the model
      if (!(error instanceof JobCancelledError) && !isSemanticModelDeleting(error)) throw error;
      return job.end('cancelled');
    }
    if (!errorCode) {
      await job.stepEnded('save_text', 'done');
      await this.split(job, fileId);
    }
    await job.end(errorCode ? 'failed' : 'completed', { errorCode });
    this.logger.log(
      `Context file ${fileId} of model ${owner.id} ${read.file.readStatus}${readCode ? ` (${readCode})` : ''}: ${upload.bytes} bytes, ` +
        `${pages ?? 'no'} pages (${pagesWithoutText ?? 0} without text), ${chars ?? 0} characters, by user ${userId}`,
    );
  }

  /** Never fails because of the file: that is a result too. */
  private async read(job: ContextFileJob, { file, upload, userId, maxPages }: { file: ContextFileFacts; upload: UploadedDocument; userId: string; maxPages: number }): Promise<ReadContextFile> {
    /** As the pages are read, also for a reader that stops without a word. */
    let counted: number | null = null;
    try {
      const { text, pages, pageStarts, pagesWithoutText } = await this.documents.read(
        { path: upload.path, format: upload.type.format, limits: { maxPages } },
        {
          signal: job.signal,
          owner: userId,
          // A job that must stop is found through its signal
          onStart: () => void job.stepStarted('read_file').catch(() => undefined),
          onPage: (page, total) => {
            counted = total;
            job.advance('read_file', page, total);
          },
        },
      );
      return { text, file: { ...file, readStatus: pagesWithoutText ? 'partial' : 'read', pages, pagesWithoutText, chars: text.length, pageStarts } };
    } catch (error) {
      if (job.stopReason) throw job.stopReason;
      if (!(error instanceof DocumentReadError)) this.logger.error(`Context file job ${job.id} could not read its file (${errorKind(error)})`);
      const known = error instanceof DocumentReadError ? error : new DocumentReadError('READER_STOPPED');
      return unreadable(file, known.code, known.pages ?? counted);
    }
  }

  /** What was read goes into the part, which joins the context unless a person is to save it. `prove` runs in the transaction. */
  private async store(
    owner: ContextOwner,
    fileId: string,
    read: ReadContextFile,
    userId: string,
    staged: boolean,
    prove: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    if (!staged) {
      if (!(await this.context.addReadFile(owner.id, fileId, read, userId, prove))) throw new JobCancelledError();
      return;
    }
    const { count } = await this.prisma.$transaction(async (tx) => {
      await lockModelUnlessDeleting(tx, owner.id);
      await prove(tx);
      return tx.semanticModelContextPart.updateMany({ where: { id: fileId, stagedAt: { not: null } }, data: { text: read.text, ...toFileColumns(read.file) } });
    });
    if (count === 0) throw new JobCancelledError();
  }

  /** The file is stored and stays so whatever happens here. */
  private async split(job: ContextFileJob, fileId: string): Promise<void> {
    await job.stepStarted('split_sections');
    try {
      await this.sections.splitPart(fileId);
    } catch (error) {
      this.logger.warn(`Sections of context file ${fileId} not made yet (${errorKind(error)})`);
      return job.skip('split_sections', 'internal');
    }
    await job.stepEnded('split_sections', 'done');
  }

  /** The file of a job whose process stopped is unreadable, unless it was stored before. False when another process was faster, or the job gave a sign of life. */
  private async endAbandoned(id: string): Promise<boolean> {
    const row = await this.prisma.semanticModelContextFileJob.findFirst({
      where: { id, ...abandoned() },
      select: { userId: true, staged: true, semanticModelId: true, steps: true, part: { select: { id: true, ...CONTEXT_FILE_SELECT } } },
    });
    if (!row) return false;
    const steps = CONTEXT_FILE_STEPS.parse(row.steps);
    const end = async (tx: Prisma.TransactionClient, status: 'completed' | 'failed' | 'cancelled', ended: typeof steps, errorCode: string | null) => {
      const { count } = await tx.semanticModelContextFileJob.updateMany({
        where: { id, ...abandoned() },
        data: { status, steps: asJson(ended), errorCode, finishedAt: new Date(), claimToken: null },
      });
      if (count === 0) throw new JobClaimLostError();
    };
    const file = row.part && factsOf(row.part);
    try {
      if (!row.semanticModelId || !row.part || !file) await end(this.prisma, 'cancelled', resumeSteps(steps), null);
      else if (file.readStatus === 'unreadable') await end(this.prisma, 'failed', steps, file.readCode && fileCodeOf(file.readCode));
      else if (file.readStatus) await end(this.prisma, 'completed', steps.map((step) => ({ ...step, state: 'done' })), null);
      else {
        await this.store({ kind: 'model', id: row.semanticModelId }, row.part.id, unreadable(file, 'READER_STOPPED'), row.userId, row.staged, (tx) =>
          end(tx, 'failed', interruptSteps(steps, 'interrupted'), 'interrupted'),
        );
      }
      return true;
    } catch (error) {
      // The next round finds the row without its file
      if (error instanceof JobClaimLostError || error instanceof JobCancelledError) return false;
      // The row goes with the model
      if (isSemanticModelDeleting(error)) return false;
      throw error;
    }
  }

  // ─── Rows and checks ──────────────────────────────────────────────────────

  /** A file of the context, or one this person uploaded; 404 for any other. */
  private async find(owner: ContextOwner, fileId: string, userId: string) {
    const part = await this.prisma.semanticModelContextPart.findFirst({
      where: { id: fileId, semanticModelId: owner.id, fileName: { not: null }, OR: [{ stagedAt: null }, { addedById: userId }] },
      select: { kind: true, stagedAt: true, ...CONTEXT_FILE_SELECT, fileJobs: { select: JOB_SELECT, orderBy: { startedAt: 'desc' }, take: 1 } },
    });
    if (!part) throw contextFileNotFound();
    return part;
  }

  private assertRate(userId: string): void {
    const hit = this.uploads.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many files at once; try again in a moment', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async assertOwner(owner: ContextOwner): Promise<void> {
    const model = await this.prisma.semanticModel.findUnique({ where: { id: owner.id }, select: { status: true } });
    if (!model) throw new NotFoundException(`Semantic model with ID ${owner.id} not found`);
    assertModelNotDeleting(model);
  }

  /** 409 `CONTEXT_FILE_LIMIT`: the files of the context, those still read that will join it, and those this person has uploaded for it. */
  private async assertRoom(client: Pick<Prisma.TransactionClient, 'semanticModelContextPart'>, owner: ContextOwner, userId: string): Promise<void> {
    const count = await client.semanticModelContextPart.count({
      where: {
        semanticModelId: owner.id,
        kind: { not: 'text' },
        OR: [{ stagedAt: null }, { addedById: userId }, { fileJobs: { some: { staged: false, status: 'running' } } }],
      },
    });
    if (count >= MAX_CONTEXT_FILES) throw contextFileLimit();
  }
}

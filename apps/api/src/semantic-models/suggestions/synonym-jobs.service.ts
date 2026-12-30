import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { reaches } from '../../access/access-items';
import { AccessService } from '../../access/access.service';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { abandoned, JobClaimLostError } from '../../common/jobs/job-claim';
import { rowHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, isFinished, JOB_STARTER_SELECT, resumeSteps, type JobOutcome, type JobProgressView } from '../../common/jobs/job-steps';
import { ago } from '../../common/jobs/job-timing';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { errorKind } from '../../common/utils/error-kind';
import { assertAiBudget, startAiUsage } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { ContextExceedsModelWindowError } from '../context/context-window';
import { holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import type { BulkSynonymsResponse } from './suggestion-types';
import { SuggestionsService, type BulkSynonymsRequest, type BulkSynonymsWork } from './suggestions.service';
import {
  SuggestionsFailedError,
  SYNONYM_JOB_KIND,
  SYNONYM_JOB_STEPS,
  SynonymJob,
  synonymJobAuditMeta,
  type SynonymJobCode,
  type SynonymJobCounts,
  type SynonymJobState,
  type SynonymJobView,
} from './synonym-job';

/** The job type of the bulk synonym suggestions. */
export const SYNONYM_JOB = 'synonym_suggestions';
/** A job and its suggestions are deleted this long after it ended. */
export const SYNONYM_JOB_KEPT_MS = 24 * 60 * 60 * 1000;

/** Who reads or stops a job. */
type JobReader = Pick<RequestUser, 'id' | 'roles' | 'permissions'>;

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

/** The columns of a job's row; each write is a sign of life too. */
const toRow = ({ status, steps, counts, result, finishedAt, errorCode }: SynonymJobState) => ({
  // Never `partial` or `stopped`: a job that completes has finished every step
  status: status as 'running' | 'completed' | 'failed' | 'cancelled',
  steps: asJson(steps),
  counts: asJson(counts),
  result: result ? asJson(result) : Prisma.DbNull,
  finishedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

const VIEW_SELECT = {
  id: true,
  userId: true,
  status: true,
  steps: true,
  counts: true,
  errorCode: true,
  cancelRequestedAt: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  user: JOB_STARTER_SELECT,
} satisfies Prisma.SemanticModelSuggestionJobSelect;
type ViewRow = Prisma.SemanticModelSuggestionJobGetPayload<{ select: typeof VIEW_SELECT }>;

const toProgress = (row: ViewRow): JobProgressView =>
  SYNONYM_JOB_STEPS.view({ ...row, kind: SYNONYM_JOB_KIND, startedByUser: row.user }, { cancel: !row.cancelRequestedAt })!;

function codeOf(error: unknown): SynonymJobCode {
  if (error instanceof SuggestionsFailedError) return error.code;
  if (error instanceof TokenBudgetExceededException) return TOKEN_BUDGET_EXCEEDED;
  return error instanceof ContextExceedsModelWindowError ? 'context_exceeds_model_window' : 'internal';
}

/**
 * The bulk synonym suggestions as background jobs (#827), one row of
 * `semantic_model_suggestion_jobs` each. The suggestions wait in the row for
 * the person who asked; nothing is written to the model. A person has at most
 * one running job per model.
 *
 * A job whose process stopped is ended as interrupted, with the batches that
 * were answered: asking again would spend the tokens again. Each job writes one
 * audit entry, together with its end. Logs hold ids, codes and counts only.
 */
@Injectable()
export class SynonymJobsService {
  private readonly logger = new Logger(SynonymJobsService.name);
  private readonly jobs: JobRunner;
  private readonly access: AccessService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly suggestions: SuggestionsService,
    @Optional() jobs?: JobRunner,
    @Optional() access?: AccessService,
  ) {
    this.access = access ?? new AccessService(prisma);
    this.jobs = jobs ?? new JobRunner();
    this.jobs.register({
      name: SYNONYM_JOB,
      noun: 'synonym suggestion jobs',
      findAbandoned: () => this.prisma.semanticModelSuggestionJob.findMany({ where: abandoned(), select: { id: true } }),
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.endAbandoned(id),
      release: (claims) =>
        this.prisma.semanticModelSuggestionJob.updateMany({
          where: { status: 'running', claimToken: { in: claims.map(({ token }) => token) } },
          data: { claimToken: null },
        }),
      mine: { permission: PERMISSIONS.SEMANTIC_MODELS_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.semanticModelSuggestionJob.findMany({
      where: { userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: { ...VIEW_SELECT, semanticModel: { select: { id: true, name: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      subject: { kind: 'semantic_model', ...row.semanticModel },
      progress: toProgress(row),
      href: `/semantic-models/${row.semanticModel.id}/datasets`,
    }));
  }

  /**
   * Checks what can be checked at once (404, 409 `MODEL_EMPTY` and
   * `SEMANTIC_MODEL_DELETING`, 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`), then asks
   * the model in the background.
   * 429 `TOKEN_BUDGET_EXCEEDED` at the user's daily cap, before anything else.
   * 409 `SUGGESTIONS_RUNNING` while a job of this user on this model runs.
   */
  async start(modelId: string, req: BulkSynonymsRequest, person: PersonActor): Promise<{ jobId: string; progress: JobProgressView }> {
    const { id: userId } = person;
    await assertAiBudget({ userId, feature: 'semantic_model_suggestions' });
    const work = await this.suggestions.prepareBulk(modelId, req, person);
    const claimToken = randomUUID();
    const state: SynonymJobState = {
      status: 'running',
      steps: SYNONYM_JOB_STEPS.initial(),
      counts: { mode: req.mode, contextUsed: work.contextUsed, fieldCount: 0, datasetCount: 0, batches: 0, failedBatches: 0, count: 0, conflicts: 0 },
      result: null,
    };
    const row = await this.create({ ...toRow(state), semanticModelId: modelId, userId, claimToken });
    const { id } = row;
    const table = (client: Prisma.TransactionClient) => client.semanticModelSuggestionJob;
    const job = new SynonymJob({ id, token: claimToken }, state, {
      ...rowHooks<SynonymJobState, ReturnType<typeof toRow>>({
        prisma: this.prisma,
        token: claimToken,
        toRow,
        update: (client, where, data) => table(client).updateMany({ where: { id, ...where }, data }),
        isCancelRequested: async () =>
          Boolean((await this.prisma.semanticModelSuggestionJob.findUnique({ where: { id }, select: { cancelRequestedAt: true } }))?.cancelRequestedAt),
      }),
      onWriteError: (error) => this.logger.warn(`Progress of synonym job ${id} not written (${errorKind(error)})`),
    });
    this.jobs.start(SYNONYM_JOB, job, () =>
      startAiUsage(
        { userId, feature: 'semantic_model_suggestions', sourceType: 'semantic_model_suggestion_job', sourceId: id, checkEachCall: true },
        () => this.run(job, work, req, userId),
      ),
    );
    return { jobId: id, progress: toProgress(row) };
  }

  /** One job, for the person who started it, or one who may edit the model: `semantic_models:write` and the level `edit`. 404 for anybody else. */
  async get(modelId: string, jobId: string, user: JobReader): Promise<SynonymJobView> {
    return this.view(await this.find(modelId, jobId, user));
  }

  /** The user's own latest job on the model; 404 without one. */
  async latest(modelId: string, userId: string): Promise<SynonymJobView> {
    const row = await this.prisma.semanticModelSuggestionJob.findFirst({
      where: { semanticModelId: modelId, userId },
      orderBy: { startedAt: 'desc' },
      select: VIEW_SELECT,
    });
    if (!row) throw this.notFound();
    return this.view(row);
  }

  /** Stops the job; the batches that were answered stay in its result. 409 `SUGGESTIONS_NOT_RUNNING` once it has ended. */
  async cancel(modelId: string, jobId: string, user: JobReader): Promise<{ jobId: string; progress: JobProgressView }> {
    await this.find(modelId, jobId, user);
    const { count } = await this.prisma.semanticModelSuggestionJob.updateMany({
      where: { id: jobId, status: 'running' },
      data: { cancelRequestedAt: new Date() },
    });
    if (count === 0) throw new ConflictException({ code: 'SUGGESTIONS_NOT_RUNNING', message: 'These suggestions have already ended' });
    this.jobs.cancel(SYNONYM_JOB, jobId);
    return { jobId, progress: toProgress(await this.find(modelId, jobId, user)) };
  }

  /** Deletes the jobs that ended more than 24 hours ago, with their suggestions. */
  async purgeExpired(): Promise<number> {
    const { count } = await this.prisma.semanticModelSuggestionJob.deleteMany({
      where: { status: { not: 'running' }, finishedAt: { lt: ago(SYNONYM_JOB_KEPT_MS) } },
    });
    if (count > 0) this.logger.log(`Deleted ${count} synonym suggestion jobs that ended more than 24 hours ago`);
    return count;
  }

  // ─── The work ─────────────────────────────────────────────────────────────

  private async run(job: SynonymJob, work: BulkSynonymsWork, req: BulkSynonymsRequest, userId: string): Promise<void> {
    const end = (outcome: JobOutcome, errorCode?: SynonymJobCode) => this.end(job, work.model.id, userId, outcome, errorCode);
    try {
      await this.suggestions.runBulk(work, req, job);
      await end('completed');
    } catch (error) {
      // A model that is being deleted fails the work before the job has seen that it was stopped
      await job.isHeld();
      if (job.stopReason instanceof JobClaimLostError) {
        if (await this.isGone(job.id)) return this.logger.log(`Synonym job ${job.id} stopped: its row was deleted (model ${work.model.id})`);
        // The sweep ends it
        throw error;
      }
      // The person's cancel; one that came after the last step changes nothing
      if (job.stopReason) return end(job.snapshot().steps.every(isFinished) ? 'completed' : 'cancelled');
      const code = codeOf(error);
      await end('failed', code);
      // For the log line of the runner
      if (code === 'internal') throw error;
    }
  }

  private async end(job: SynonymJob, semanticModelId: string, userId: string, outcome: JobOutcome, errorCode?: SynonymJobCode): Promise<void> {
    const { counts, result } = job.snapshot();
    await job.end(outcome, {
      errorCode,
      alongside: (tx) => this.audit(tx, userId, { id: job.id, semanticModelId }, outcome, { counts, result, errorCode }),
    });
    this.logger.log(
      `Synonym job ${job.id} on model ${semanticModelId} ${outcome}${errorCode ? ` (${errorCode})` : ''}: ${counts.fieldCount} fields in ` +
        `${counts.batches} batches (${counts.failedBatches} failed), ${counts.count} returned, ${counts.mode}, context ${counts.contextUsed}, by user ${userId}`,
    );
  }

  /** False when another process was faster, or the job gave a sign of life. */
  private async endAbandoned(id: string): Promise<boolean> {
    const row = await this.prisma.semanticModelSuggestionJob.findFirst({ where: { id, ...abandoned() } });
    if (!row) return false;
    const steps = SYNONYM_JOB_STEPS.parse(row.steps);
    const ended = row.cancelRequestedAt
      ? { status: 'cancelled' as const, steps: resumeSteps(steps), errorCode: null }
      : { status: 'failed' as const, steps: interruptSteps(steps, 'interrupted'), errorCode: 'interrupted' };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.semanticModelSuggestionJob.updateMany({
        where: { id, ...abandoned() },
        data: { ...ended, steps: asJson(ended.steps), finishedAt: new Date(), claimToken: null },
      });
      if (count === 0) return false;
      await this.audit(tx, row.userId, row, ended.status, {
        counts: row.counts as unknown as SynonymJobCounts,
        result: row.result as unknown as BulkSynonymsResponse | null,
        errorCode: ended.errorCode,
      });
      return true;
    });
  }

  private async audit(tx: Prisma.TransactionClient, userId: string, ...meta: Parameters<typeof synonymJobAuditMeta>): Promise<void> {
    await tx.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.suggestions_requested',
        targetType: 'semantic_model',
        targetId: meta[0].semanticModelId,
        meta: asJson(synonymJobAuditMeta(...meta)),
      },
    });
  }

  // ─── Rows ─────────────────────────────────────────────────────────────────

  private async create(data: Prisma.SemanticModelSuggestionJobUncheckedCreateInput): Promise<ViewRow> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await holdModelUnlessDeleting(tx, data.semanticModelId);
        return tx.semanticModelSuggestionJob.create({ data, select: VIEW_SELECT });
      });
    } catch (error) {
      // The unique index semantic_model_suggestion_jobs_one_live: two requests at once give one job
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const live = await this.prisma.semanticModelSuggestionJob.findFirst({
        where: { semanticModelId: data.semanticModelId, userId: data.userId, status: 'running' },
        select: { id: true },
      });
      throw new ConflictException({
        code: 'SUGGESTIONS_RUNNING',
        message: 'Your synonym suggestions for this model are still being made',
        details: { jobId: live?.id ?? null },
      });
    }
  }

  /** The row went with its model or its person. False when the database does not say. */
  private async isGone(id: string): Promise<boolean> {
    const row = await this.prisma.semanticModelSuggestionJob.findUnique({ where: { id }, select: { id: true } }).catch(() => undefined);
    return row === null;
  }

  private async find(modelId: string, jobId: string, user: JobReader): Promise<ViewRow> {
    const row = await this.prisma.semanticModelSuggestionJob.findFirst({ where: { id: jobId, semanticModelId: modelId }, select: VIEW_SELECT });
    if (!row || (row.userId !== user.id && !(await this.mayEdit(modelId, user)))) throw this.notFound();
    return row;
  }

  private async mayEdit(modelId: string, user: JobReader): Promise<boolean> {
    if (!user.permissions.includes(PERMISSIONS.SEMANTIC_MODELS_WRITE)) return false;
    const level = await this.access.levelOf(user, 'semantic_model', modelId);
    return level !== null && reaches(level, 'edit');
  }

  /** The result is read only once the job has ended, not with every poll. */
  private async view(row: ViewRow): Promise<SynonymJobView> {
    const ended =
      row.status === 'running'
        ? null
        : await this.prisma.semanticModelSuggestionJob.findUnique({ where: { id: row.id }, select: { result: true } });
    return {
      jobId: row.id,
      mode: (row.counts as unknown as SynonymJobCounts).mode,
      progress: toProgress(row),
      result: (ended?.result ?? null) as unknown as BulkSynonymsResponse | null,
    };
  }

  private notFound(): NotFoundException {
    return new NotFoundException({ code: 'SUGGESTIONS_NOT_FOUND', message: 'No synonym suggestions found' });
  }
}

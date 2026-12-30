import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, type SemanticModelRun } from '@prisma/client';
import { randomUUID } from 'crypto';
import { JobClaimLostError } from '../../common/jobs/job-claim';
import { rowHooks, type RecorderHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { JOB_STARTER_SELECT, type JobOutcome } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, SWEEP_BATCH, type LeftBehindCode } from '../../common/jobs/live-rows';
import { errorKind } from '../../common/utils/error-kind';
import { assertAiBudget, startAiUsage, withAiUsageDefault, type AiUsageContext } from '../../ai-usage/ai-usage-context';
import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmNotConfiguredException } from '../../llm/provider-failure';
import { AgentService } from '../agent/agent.service';
import { describeFailure } from '../agent/describe/describe-failure';
import { buildErrorRunReport, mergeRunReport } from '../agent/report/run-report';
import { LIVE_RUN_STATUSES } from '../agent/run-cancellation';
import { ContextExceedsModelWindowError } from '../context/context-window';
import { runBulkTransaction } from '../elements/element-batch';
import { holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { loadRegenerationContext, RegeneratedModelGoneError } from '../regeneration/load-context';
import { selectionOfRun } from '../sources/run-selection';
import { RunUsageCounter } from '../utils/run-usage';
import { RunRecorder, type RunState } from './run-recorder';
import { INTERNAL_FAILURE, interruptedProgress, newRunSteps, NO_EXTRAS, runProgressView, storedProgress, type RunCode } from './run-steps';

export const SEMANTIC_MODEL_RUN = 'semantic_model_run';

type Where = Prisma.SemanticModelRunWhereInput;
const RUNNING = { in: ['planning', 'executing'] } satisfies Where['status'];

/** The status of the row for each end of a job. A step that failed is told by the steps; the run has its model all the same. */
const ROW_STATUS: Record<JobOutcome, 'completed' | 'failed' | 'cancelled'> = {
  completed: 'completed',
  partial: 'completed',
  failed: 'failed',
  stopped: 'failed',
  cancelled: 'cancelled',
};

export interface NewRun {
  userId: string;
  data: Omit<Prisma.SemanticModelRunUncheckedCreateInput, 'status' | 'createdByUserId'> & { selectedTables: string[] };
  /** More than one connection is read. */
  severalConnections: boolean;
  auditMeta: Prisma.InputJsonObject;
  /** Not for a caller inside Knecta that asks for one run after the other on purpose. */
  allowSecond?: boolean;
  /** Part of another job of this person, which stands for it in their list of jobs (#830): the run names no starter, its audit row does. Its model calls are recorded as that job's (#989). */
  partOfJob?: boolean;
  /** Last in the transaction that creates the run: gives it its context parts (#1340). What it throws leaves everything as it was. */
  attach?: (tx: Prisma.TransactionClient, runId: string) => Promise<void>;
}

/** What the work leaves for whoever waits for it. */
export interface RunResult {
  /** Why the agent ended without a model, or null. */
  error: string | null;
  usage: RunUsageCounter;
}

/** The process that runs a run tells these at once; another process reads the row. */
export interface RunFollower {
  event(event: object): void;
  ended(): void;
}

/**
 * Generation and regeneration runs as background jobs (#821): a run starts
 * with the request that creates it, needs no reader, and is written here only.
 * The row holds the claim (#819) and, in `progress`, the steps.
 */
@Injectable()
export class SemanticRunJobs {
  private readonly logger = new Logger(SemanticRunJobs.name);
  private readonly followers = new Map<string, Set<RunFollower>>();
  readonly jobs: JobRunner;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner();
    this.jobs.register<{ id: string; code: LeftBehindCode; where: Where }>({
      name: SEMANTIC_MODEL_RUN,
      noun: 'semantic model runs',
      findAbandoned: () => this.findLeftBehind(),
      onAbandoned: 'interrupt',
      recover: ({ id, code, where }) => this.endLeftBehind(id, code, where),
      // Nobody goes on with these: they end now, not when their heartbeat is old
      release: (claims) =>
        Promise.all(claims.map(({ id, token }) => this.endLeftBehind(id, 'interrupted', { status: RUNNING, claimToken: token }))),
      mine: { permission: PERMISSIONS.SEMANTIC_MODELS_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.semanticModelRun.findMany({
      where: { createdByUserId: userId, OR: [{ status: { in: [...LIVE_RUN_STATUSES] } }, { completedAt: { gte: since } }] },
      orderBy: { completedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        name: true,
        status: true,
        // Tells a generation from a regeneration
        plan: true,
        progress: true,
        startedAt: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true,
        createdByUser: JOB_STARTER_SELECT,
        semanticModel: { select: { id: true, name: true } },
      },
    });
    return rows.map((run) => ({
      id: run.id,
      // Without a model, not made yet or deleted, the run still has the name it was given
      subject: { kind: 'semantic_model', id: run.semanticModel?.id ?? null, name: run.semanticModel?.name ?? run.name },
      progress: runProgressView(run),
      href: `/semantic-models/runs/${run.id}`,
    }));
  }

  // ─── Start ────────────────────────────────────────────────────────────────

  /**
   * Creates a run and starts it. 409 `RUN_IN_PROGRESS` with its id when one is
   * live already: of the same model, or, for a new model, of the same person
   * and name. So a request whose answer was lost can be sent again. 429
   * `TOKEN_BUDGET_EXCEEDED` at the daily cap of the person, unless the run is
   * part of another job. 409 `LLM_NOT_CONFIGURED` without an AI provider.
   */
  async start({ userId, data, severalConnections, auditMeta, allowSecond, partOfJob, attach }: NewRun) {
    if (!partOfJob) await assertAiBudget({ userId, feature: 'semantic_model_generation' });
    await this.assertLlmConfigured();
    const now = new Date();
    const claimToken = randomUUID();
    const steps = newRunSteps(data.selectedTables.length, severalConnections);
    // The sections of a long context are made in `attach` (#1338)
    const run = await runBulkTransaction(this.prisma, async (tx) => {
      if (data.semanticModelId) await holdModelUnlessDeleting(tx, data.semanticModelId);
      if (!allowSecond) await this.assertNoneLive(tx, userId, data);
      const created = await tx.semanticModelRun.create({
        data: {
          ...data,
          status: 'executing',
          progress: storedProgress({ steps, ...NO_EXTRAS }) as unknown as Prisma.InputJsonValue,
          startedAt: now,
          heartbeatAt: now,
          claimToken,
          createdByUserId: partOfJob ? null : userId,
        },
        include: { createdByUser: JOB_STARTER_SELECT },
      });
      await tx.auditEvent.create({
        data: { actorUserId: userId, action: 'semantic_models:run:create', targetType: 'semantic_model_run', targetId: created.id, meta: auditMeta },
      });
      await attach?.(tx, created.id);
      return created;
    });
    const recorder = new RunRecorder({ id: run.id, token: claimToken, since: now }, steps, this.hooks(run.id, claimToken), (event) =>
      this.followers.get(run.id)?.forEach((follower) => follower.event(event)),
    );
    recorder.onClose(() => this.followers.get(run.id)?.forEach((follower) => follower.ended()));
    const { done } = this.jobs.start(SEMANTIC_MODEL_RUN, recorder, (job, signal) => {
      const usage: AiUsageContext = {
        userId,
        feature: 'semantic_model_generation',
        sourceType: 'semantic_model_run',
        sourceId: run.id,
        checkEachCall: true,
      };
      const work = () => this.work(job, run, userId, signal);
      // The model calls of a run that is part of another job are that job's: a benchmark suite that generates its model (#989)
      return partOfJob ? withAiUsageDefault(usage, work) : startAiUsage(usage, work);
    });
    return { run, done };
  }

  /** `start` asks this first; a caller that saves something before it starts the run asks earlier. */
  assertLlmConfigured(): Promise<void> {
    return this.agent.assertLlmConfigured();
  }

  /** Under a lock, so that the second of two requests at the same time sees the run of the first. */
  private async assertNoneLive(tx: Prisma.TransactionClient, userId: string, { semanticModelId, name }: NewRun['data']): Promise<void> {
    // Compared in code: a match without case in the database depends on its locale
    const key = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();
    const subject = semanticModelId ? `model:${semanticModelId}` : `new:${userId}:${key(name)}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${SEMANTIC_MODEL_RUN}:${subject}`}::text, 0))`;
    const live = await tx.semanticModelRun.findMany({
      where: { status: { in: [...LIVE_RUN_STATUSES] }, ...(semanticModelId ? { semanticModelId } : { semanticModelId: null, createdByUserId: userId }) },
      select: { id: true, name: true },
      orderBy: { createdAt: 'desc' },
    });
    const same = semanticModelId ? live[0] : live.find((run) => key(run.name) === key(name));
    if (!same) return;
    throw new ConflictException({
      code: 'RUN_IN_PROGRESS',
      message: semanticModelId ? 'A run of this semantic model is already running' : 'You already started a run with this name, and it is still running',
      details: { runId: same.id },
    });
  }

  // ─── The work ─────────────────────────────────────────────────────────────

  private async work(job: RunRecorder, run: SemanticModelRun, userId: string, signal: AbortSignal): Promise<RunResult> {
    const usage = new RunUsageCounter((totals) => job.spent(totals));
    let thrown: unknown = null;
    let final: any = null;
    try {
      const regeneration = await loadRegenerationContext(this.prisma, run);
      const { graph, initialState } = await this.agent.createAgentGraph(
        selectionOfRun(run),
        userId,
        run.id,
        job,
        job.event,
        undefined, // llmProvider: the default one
        run.name || undefined,
        run.instructions || undefined,
        regeneration,
      );
      final = await graph.invoke(initialState as any, { callbacks: [usage], signal });
    } catch (error) {
      if (job.stopReason instanceof JobClaimLostError) throw error;
      thrown = error ?? new Error('Agent execution failed');
    }
    return { error: await this.end(job, run, usage, thrown, final), usage };
  }

  /** Ends the job as its row says: the last node writes the end of the row together with the model. */
  private async end(job: RunRecorder, run: SemanticModelRun, usage: RunUsageCounter, thrown: unknown, final: any): Promise<string | null> {
    const row = await this.prisma.semanticModelRun.findUnique({ where: { id: run.id }, select: { status: true, completedAt: true, report: true } }).catch(() => null);
    const ending = await this.usageColumns(run.id, usage);
    const finishedAt = row?.completedAt ? { finishedAt: row.completedAt } : {};
    if (row?.status === 'cancelled') {
      this.logger.log(`Run ${run.id} was cancelled; graph stopped`);
      await job.end('cancelled', { set: { ending, ...finishedAt } });
      return null;
    }
    const agentError = typeof final?.error === 'string' ? final.error.slice(0, 500) : null;
    if (row?.status === 'completed') {
      await job.stepEnded('verify_and_save', 'done');
      await job.end('completed', { set: { ending, ...finishedAt } });
      return agentError;
    }
    if (row?.status === 'failed') {
      await job.end('failed', { errorCode: refusalCode(final), set: { ending, ...finishedAt } });
      return agentError ?? 'The run failed';
    }

    const { errorCode, errorDetails, errorMessage }: Failure = thrown ? failureOf(thrown) : { errorCode: refusalCode(final), errorMessage: agentError ?? 'Agent execution failed' };
    this.logger.error(`Agent execution failed for run ${run.id} (${thrown ? errorKind(thrown) : errorCode})`);
    // SMQ.2: every ended run has a report; one that no node ended gets a minimal one
    const report = row?.report ?? mergeRunReport(null, buildErrorRunReport({ selectedTables: run.selectedTables.length, errorMessage }));
    await job.end('failed', {
      errorCode,
      set: { errorDetails, ending: { ...ending, errorMessage, report: report as Prisma.InputJsonValue } },
    });
    return errorMessage;
  }

  /** BM.19: every model call of the run, and the provider and model it ran on, so that it can be priced. */
  private async usageColumns(runId: string, usage: RunUsageCounter): Promise<Prisma.SemanticModelRunUpdateManyMutationInput> {
    const llm = await this.agent.describeLlm().catch((error) => {
      this.logger.warn(`Could not read the model of run ${runId} (${errorKind(error)})`);
      return null;
    });
    return { ...usage.totals(), llmProvider: llm?.provider.slice(0, 50) ?? null, llmModel: llm?.model.slice(0, 200) ?? null };
  }

  private hooks(id: string, token: string): RecorderHooks<RunState> {
    const hooks = rowHooks<RunState, Prisma.SemanticModelRunUpdateManyMutationInput>({
      prisma: this.prisma,
      token,
      update: async (client, { claimToken, status }, data) => {
        const write = (at: Where['status'], change: Prisma.SemanticModelRunUpdateManyMutationInput) =>
          client.semanticModelRun.updateMany({ where: { id, claimToken, status: at }, data: change });
        if (status) return write('executing', data);
        // The last write. A row that its last node or a person has ended keeps that end
        const ended = await write({ in: ['executing', (data as { status: 'completed' }).status] }, data);
        if (ended.count > 0) return ended;
        const { progress, promptTokens, completionTokens, totalTokens, cachedTokens, llmCalls, llmProvider, llmModel } =
          data as Prisma.SemanticModelRunUpdateManyMutationInput;
        return write('cancelled', { progress, promptTokens, completionTokens, totalTokens, cachedTokens, llmCalls, llmProvider, llmModel });
      },
      toRow,
    });
    return {
      ...hooks,
      hold: async (snapshot) => {
        if (await hooks.hold(snapshot)) return true;
        const row = await this.prisma.semanticModelRun.findUnique({ where: { id }, select: { status: true, claimToken: true } });
        if (row?.claimToken !== token) return false;
        // Ended by its last node, the run is still this worker's until the steps are written
        return row.status === 'cancelled' ? 'cancel' : true;
      },
      onWriteError: (error) => this.logger.warn(`Could not write the progress of run ${id} (${errorKind(error)})`),
    };
  }

  // ─── Cancel and follow ────────────────────────────────────────────────────

  /** After the row says `cancelled`. In another process the run stops with its next write or sign of life. */
  cancel(runId: string): void {
    this.jobs.cancel(SEMANTIC_MODEL_RUN, runId);
  }

  /** This process works on the run, or still writes its end. */
  isHeld(runId: string): boolean {
    return this.jobs.held(SEMANTIC_MODEL_RUN).has(runId);
  }

  /** Tells what happens from now on, while this process runs the run. Returns how to leave. */
  follow(runId: string, follower: RunFollower): () => void {
    const all = this.followers.get(runId) ?? new Set();
    this.followers.set(runId, all.add(follower));
    return () => {
      all.delete(follower);
      if (all.size === 0 && this.followers.get(runId) === all) this.followers.delete(runId);
    };
  }

  // ─── Runs without a worker ────────────────────────────────────────────────

  /** `abandoned` first: a run that never started can be old enough for both. */
  private async *findLeftBehind() {
    const left: { code: LeftBehindCode; where: Where }[] = [
      // A run of a version before #821, which waited for a stream to start it
      { code: 'abandoned', where: { status: 'pending', createdAt: { lt: ago(NOT_STARTED_STALE_MS) } } },
      {
        code: 'interrupted',
        // One from before #819 has no heartbeat, but writes its progress
        where: { status: RUNNING, OR: [heartbeatStopped(), { heartbeatAt: null, updatedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } }] },
      },
    ];
    for (const { code, where } of left) {
      const rows = (await this.prisma.semanticModelRun.findMany({ where, select: { id: true }, take: SWEEP_BATCH })) ?? [];
      for (const { id } of rows) yield { id, code, where };
    }
  }

  private async endLeftBehind(id: string, code: LeftBehindCode, where: Where): Promise<boolean> {
    const run = await this.prisma.semanticModelRun.findUnique({
      where: { id },
      select: { semanticModelId: true, selectedTables: true, report: true, progress: true },
    });
    if (!run) return false;
    const errorMessage = LEFT_BEHIND_MESSAGE[code];
    const report = { ...buildErrorRunReport({ selectedTables: run.selectedTables.length, errorMessage }), outcome: code };
    const { count } = await this.prisma.semanticModelRun.updateMany({
      where: { AND: [{ id }, where] },
      data: {
        status: 'failed',
        errorMessage,
        completedAt: new Date(),
        claimToken: null,
        progress: interruptedProgress(run.progress, code) as unknown as Prisma.InputJsonValue,
        report: mergeRunReport(run.report, report) as Prisma.InputJsonValue,
      },
    });
    if (count === 0) return false;
    // Nobody did it: no actor
    await this.prisma.auditEvent
      .create({
        data: {
          actorUserId: null,
          action: 'semantic_model.run_interrupted',
          targetType: 'semantic_model_run',
          targetId: id,
          meta: { runId: id, semanticModelId: run.semanticModelId, code },
        },
      })
      .catch((error) => this.logger.warn(`Audit semantic_model.run_interrupted for ${id} not written (${errorKind(error)})`));
    return true;
  }
}

/** The columns of a snapshot. */
function toRow(state: RunState): Prisma.SemanticModelRunUpdateManyMutationInput {
  const { status, finishedAt, ending } = state;
  return {
    heartbeatAt: new Date(),
    progress: storedProgress(state) as unknown as Prisma.InputJsonValue,
    ...(status === 'running' || status === 'queued' ? {} : { status: ROW_STATUS[status], completedAt: finishedAt, ...ending }),
  };
}

/** Why the graph ended without a model although nothing threw. */
function refusalCode(final: any): Exclude<RunCode, 'interrupted'> {
  if (Array.isArray(final?.datasets) && final.datasets.length === 0) return describeFailure(final) ?? 'no_tables_read';
  if (final?.regeneration && final.validation?.fatal?.length === 0) return 'merge_failed';
  return 'model_invalid';
}

interface Failure {
  errorCode: RunCode;
  errorDetails?: unknown;
  errorMessage: string;
}

/** The text of an error of our own; any other one can name the host or the login of a connection, and stays out of the row (#1379). */
function failureOf(error: unknown): Failure {
  if (error instanceof TokenBudgetExceededException) return { errorCode: TOKEN_BUDGET_EXCEEDED, errorMessage: error.message };
  if (error instanceof LlmNotConfiguredException) return { errorCode: 'llm_not_configured', errorMessage: error.message };
  // Phase, model name and token numbers
  if (error instanceof ContextExceedsModelWindowError) return { errorCode: 'context_exceeds_model_window', errorDetails: error.details, errorMessage: error.message };
  if (error instanceof RegeneratedModelGoneError) return { errorCode: 'model_not_found', errorMessage: error.message };
  return { errorCode: 'internal', errorMessage: INTERNAL_FAILURE };
}

import { Logger } from '@nestjs/common';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { abandoned } from '../../common/jobs/job-claim';
import { JobRecorder, rowHooks, type JobState } from '../../common/jobs/job-recorder';
import type { JobRun, JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, JOB_STARTER_SELECT, type JobProgressView, type JobRow, type JobSteps } from '../../common/jobs/job-steps';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { LIVE_FIRST, type JobSubject, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { errorKind } from '../../common/utils/error-kind';
import type { PrismaService } from '../../prisma/prisma.service';
import { SUITE_JOB_STEPS, suiteErrorCode, type SuiteJobKind, type SuiteJobStep, type SuiteStepCode } from './suite-job-steps';

/** What a job works on: the suite install itself, or its generated variant. One of each can run at a time. */
export type SuiteJobSlot = 'suite' | 'generated';

export interface SuiteJobState extends JobState {
  steps: SuiteJobStep[];
}
export type SuiteJob = JobRecorder<SuiteJobState>;

/** Of a job that was interrupted. */
export interface InterruptedSuiteJob {
  id: string;
  installId: string;
  kind: string;
}

/** What a person reads on an operation whose process stopped. */
export const SUITE_INTERRUPTED_MESSAGE = 'Knecta restarted while this was running. Start it again: it goes through every step.';

/** Longer than the defaults: a suite operation can keep the database busy. */
const SUITE_JOB_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

const asJson = (steps: readonly SuiteJobStep[]) => steps as unknown as Prisma.InputJsonValue;

const toRow = ({ status, steps, finishedAt, errorCode }: SuiteJobState) => ({
  status,
  steps: asJson(steps),
  finishedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

/** Include in a read of an install whose view shows its progress. */
export const SUITE_JOBS_INCLUDE = { jobs: { include: { startedByUser: JOB_STARTER_SELECT } } } as const;

type StoredJob = Omit<JobRow, 'kind' | 'status'> & { slot: string; kind: string; status: string };

/** A suite as the subject of a job (#830), and its page. `title` throws for a suite this version does not ship. */
export function suiteSubject(key: string, title: (key: string) => string): { subject: JobSubject; href: string } {
  let name = key;
  try {
    name = title(key);
  } catch {
    // Its rows stay, and its key names it well enough
  }
  return { subject: { kind: 'benchmark_suite', id: key, name }, href: `/admin/settings/benchmarks/suites/${encodeURIComponent(key)}` };
}

/** The progress of the latest operation in a slot; null when there was none since jobs are recorded. */
export function suiteProgress(row: { jobs?: StoredJob[] } | null | undefined, slot: SuiteJobSlot): JobProgressView | null {
  const job = row?.jobs?.find((j) => j.slot === slot);
  const steps: JobSteps<string, SuiteStepCode> | undefined = job && SUITE_JOB_STEPS[job.kind as SuiteJobKind];
  return steps ? steps.view(job as JobRow, { retry: true }) : null;
}

/**
 * The background operations of one service on suite installs (#829), one row
 * of `benchmark_suite_jobs` per install and slot. The status of the install row
 * and the end of the job are written in one transaction, so no reader sees a
 * suite busy without a job, or the reverse. Logs hold ids, keys and error
 * classes only.
 */
export class SuiteJobs {
  private readonly logger = new Logger(SuiteJobs.name);
  private readonly runs = new Map<string, JobRun<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: JobRunner,
    private readonly type: {
      /** Of the job runner, unique. */
      name: string;
      noun: string;
      slot: SuiteJobSlot;
      kinds: readonly SuiteJobKind[];
      /** Title of a suite, for a person's list of jobs. */
      title: (key: string) => string;
      /** Writes on the install row what an interrupted operation leaves, in the transaction that ends its job. */
      interrupted: (tx: Prisma.TransactionClient, job: InterruptedSuiteJob) => Promise<unknown>;
      /** After each round of the sweep. */
      afterSweep?: () => Promise<void>;
    },
  ) {
    const where = () => ({ kind: { in: [...type.kinds] }, ...abandoned() });
    runner.register<InterruptedSuiteJob>({
      name: type.name,
      noun: type.noun,
      findAbandoned: async () =>
        (await this.prisma.benchmarkSuiteJob.findMany({ where: where(), select: { id: true, installId: true, kind: true } })) ?? [],
      onAbandoned: 'interrupt',
      recover: (found) =>
        this.prisma.$transaction(async (tx) => {
          const row = await tx.benchmarkSuiteJob.findFirst({ where: { id: found.id, ...where() }, select: { kind: true, steps: true } });
          if (!row) return false;
          const steps = interruptSteps(SUITE_JOB_STEPS[row.kind as SuiteJobKind].parse(row.steps) as SuiteJobStep[], 'interrupted');
          // The condition again: its process can have written since. Without the token, that process finds its claim lost
          const { count } = await tx.benchmarkSuiteJob.updateMany({
            where: { id: found.id, ...where() },
            data: { status: 'failed', steps: asJson(steps), errorCode: 'interrupted', finishedAt: new Date(), claimToken: null },
          });
          if (count > 0) await type.interrupted(tx, { ...found, kind: row.kind });
          return count > 0;
        }, SUITE_JOB_TX_OPTIONS),
      release: (claims) =>
        this.prisma.benchmarkSuiteJob.updateMany({
          where: { status: 'running', OR: claims.map(({ id, token }) => ({ id, claimToken: token })) },
          data: { claimToken: null },
        }),
      swept: async (ended) => {
        if (ended.length > 0) this.logger.warn(`Ended ${ended.length} interrupted ${type.noun} (${ended.map(({ id }) => id).join(', ')})`);
        await type.afterSweep?.();
      },
      errorCode: suiteErrorCode,
      mine: { permission: PERMISSIONS.BENCHMARKS_READ, listMine: (query) => this.mine(query) },
    });
  }

  /** Several types share the table: each reads its own kinds. The row of a suite that was uninstalled is gone with the install. */
  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.benchmarkSuiteJob.findMany({
      where: { startedByUserId: userId, kind: { in: [...this.type.kinds] }, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        slot: true,
        kind: true,
        status: true,
        steps: true,
        errorCode: true,
        startedAt: true,
        finishedAt: true,
        updatedAt: true,
        startedByUser: JOB_STARTER_SELECT,
        install: { select: { suiteKey: true } },
      },
    });
    return rows.map(({ id, install, ...row }) => ({
      id,
      ...suiteSubject(install.suiteKey, this.type.title),
      progress: suiteProgress({ jobs: [row] }, this.type.slot),
    }));
  }

  /** True while this process runs an operation of this service on the suite. */
  isRunning(key: string): boolean {
    return this.runs.has(key);
  }

  /** Resolves when the operation that this process runs on the suite, if any, has ended. */
  async waitForIdle(key: string): Promise<void> {
    await this.runs.get(key)?.done;
  }

  /**
   * Claims an install and writes the job in one transaction. `claim` changes
   * the install row, or throws when it cannot be had; it returns the row.
   */
  async create<R extends { id: string }>(
    kind: SuiteJobKind,
    userId: string,
    claim: (tx: Prisma.TransactionClient) => Promise<R>,
    only?: readonly string[],
  ): Promise<{ row: R; job: SuiteJob; progress: JobProgressView | null }> {
    const token = randomUUID();
    const now = new Date();
    const steps = (SUITE_JOB_STEPS[kind] as JobSteps<string, SuiteStepCode>).initial(only);
    const data = {
      kind,
      status: 'running',
      steps: asJson(steps),
      errorCode: null,
      startedByUserId: userId,
      startedAt: now,
      finishedAt: null,
      heartbeatAt: now,
      claimToken: token,
    };
    const { slot } = this.type;
    const { row, stored } = await this.prisma.$transaction(async (tx) => {
      const row = await claim(tx);
      // A row of its own: the sweep and a late write of the operation before never mean this one
      await tx.benchmarkSuiteJob.deleteMany({ where: { installId: row.id, slot } });
      const stored = await tx.benchmarkSuiteJob.create({ data: { installId: row.id, slot, ...data }, include: SUITE_JOBS_INCLUDE.jobs.include });
      return { row, stored };
    }, SUITE_JOB_TX_OPTIONS);
    const { id } = stored;
    const job: SuiteJob = new JobRecorder<SuiteJobState>(
      { id, token, since: now },
      { status: 'running', steps },
      {
        ...rowHooks<SuiteJobState, ReturnType<typeof toRow>>({
          prisma: this.prisma,
          token,
          update: (client, where, change) => client.benchmarkSuiteJob.updateMany({ where: { id, ...where }, data: change }),
          toRow,
          transaction: SUITE_JOB_TX_OPTIONS,
        }),
        onWriteError: (error) => this.logger.warn(`Could not record the progress of job ${id} (${errorKind(error)})`),
      },
    );
    this.runner.hold(this.type.name, job);
    return { row, job, progress: suiteProgress({ jobs: [stored] }, slot) };
  }

  /**
   * Runs the operation in the background. `work` ends the job itself, with what
   * becomes true on the install row (`endSuiteJob`); `failed` does it for work
   * that threw, unless the job had to stop: then whoever takes it over does.
   * `userId` started it: the model calls of the work are recorded in their name, as a benchmark's (#989).
   */
  start(key: string, userId: string, job: SuiteJob, work: (job: SuiteJob) => Promise<void>, failed: (error: unknown) => Promise<void>): void {
    const run = this.runner.start(this.type.name, job, async () => {
      try {
        await startAiUsage(
          { userId, feature: 'benchmarks', countsTowardCap: false, sourceType: 'benchmark_suite_job', sourceId: job.id },
          () => work(job),
        );
      } catch (error) {
        if (job.stopReason) throw error;
        // What came after the end, such as the audit row: the operation itself succeeded
        if (job.snapshot().status !== 'running') this.logger.warn(`Suite ${key}: a write after the end failed (${errorKind(error)})`);
        else await failed(error);
      }
    });
    this.runs.set(key, run);
    void run.done.then(() => {
      if (this.runs.get(key) === run) this.runs.delete(key);
    });
  }
}

/** Ends the job together with `write` on the install row. False when the database could not be reached: the sweep ends it then. */
export async function endSuiteJob(
  job: SuiteJob,
  outcome: 'completed' | 'failed',
  write: (tx: Prisma.TransactionClient) => Promise<unknown>,
  errorCode?: SuiteStepCode | 'internal' | 'interrupted',
): Promise<boolean> {
  const done = await job.end(outcome, {
    errorCode,
    alongside: async (tx) => {
      await write(tx);
      return true;
    },
  });
  return done === true;
}

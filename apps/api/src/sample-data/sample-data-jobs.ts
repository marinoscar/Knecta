import { Logger } from '@nestjs/common';
import type { Prisma, SampleDataInstall } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { abandoned, JobClaimLostError } from '../common/jobs/job-claim';
import { JobRecorder, rowHooks, type JobState } from '../common/jobs/job-recorder';
import type { JobRunner } from '../common/jobs/job-runner';
import { interruptSteps, JOB_STARTER_SELECT, type CommonJobCode, type JobProgressView, type JobRow } from '../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../common/jobs/my-jobs';
import { errorKind } from '../common/utils/error-kind';
import type { PrismaService } from '../prisma/prisma.service';
import { SAMPLE_KEY, SAMPLE_NAME } from './adventure-works/kit';
import { sampleErrorCode, stepsOf, type SampleJobKind, type SampleJobStep, type SampleStepCode } from './sample-data-steps';

export type SampleEndCode = SampleStepCode | CommonJobCode;
export const SAMPLE_DATA_JOB = 'sample_data';

interface SampleJobState extends JobState {
  steps: SampleJobStep[];
}
const asJson = (steps: readonly SampleJobStep[]) => steps as unknown as Prisma.InputJsonValue;

/** `abandoned()` of the job module, on the column this table has. */
const lost = () => {
  const { status, ...rest } = abandoned();
  return { jobStatus: status, ...rest };
};

/** What the status of the install is while its job has this one. */
function statusOf(kind: SampleJobKind, job: JobState['status']): string {
  if (job === 'failed') return 'failed';
  if (kind === 'remove') return 'removing';
  return job === 'running' ? 'installing' : 'ready';
}

/** The columns of an install that a job fills in as it goes. */
export type InstallChange = Partial<Pick<SampleDataInstall, 'databaseOwned' | 'dataLoadedAt' | 'connectionId' | 'semanticModelId' | 'ontologyId'>>;

/** One operation on the install, which has one row for both. */
export class SampleJob extends JobRecorder<SampleJobState> {
  constructor(
    private readonly prisma: PrismaService,
    readonly kind: SampleJobKind,
    readonly userId: string,
    readonly install: SampleDataInstall,
    token: string,
    steps: SampleJobStep[],
    onWriteError: (error: unknown) => void,
  ) {
    const { id } = install;
    super(
      { id, token, since: install.startedAt },
      { status: 'running', steps },
      {
        ...rowHooks<SampleJobState, Prisma.SampleDataInstallUpdateManyMutationInput>({
          prisma,
          token,
          update: (client, { claimToken, status }, data) =>
            client.sampleDataInstall.updateMany({ where: { id, claimToken, ...(status ? { jobStatus: status } : {}) }, data }),
          toRow: (state) => ({
            status: statusOf(kind, state.status),
            jobStatus: state.status,
            steps: asJson(state.steps),
            finishedAt: state.finishedAt ?? null,
            errorCode: state.errorCode ?? null,
            heartbeatAt: new Date(),
          }),
        }),
        onWriteError,
      },
    );
  }

  /** Writes what has become true, at once, so that an operation that goes on knows it. Rejects when it cannot. */
  async record(change: InstallChange): Promise<void> {
    const { count } = await this.prisma.sampleDataInstall.updateMany({
      where: { id: this.install.id, claimToken: this.token, jobStatus: 'running' },
      data: { ...change, heartbeatAt: new Date() },
    });
    if (count === 0) throw new JobClaimLostError();
    Object.assign(this.install, change);
  }
}

/** The progress of the last operation. */
export function sampleProgress(row: (Omit<JobRow, 'status' | 'kind'> & { kind: string; jobStatus: string }) | null): JobProgressView | null {
  return row && stepsOf(row.kind).view({ ...row, status: row.jobStatus } as unknown as JobRow, { retry: true });
}

/** The job type of the sample data. Logs hold ids, codes and error classes only. */
export class SampleDataJobs {
  private readonly logger = new Logger(SampleDataJobs.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: JobRunner,
  ) {
    const table = () => this.prisma.sampleDataInstall;
    runner.register<{ id: string }>({
      name: SAMPLE_DATA_JOB,
      noun: 'sample data jobs',
      findAbandoned: async () => (await table().findMany({ where: lost(), select: { id: true } })) ?? [],
      onAbandoned: 'interrupt',
      recover: async ({ id }) => {
        const row = await table().findFirst({ where: { id, ...lost() }, select: { kind: true, steps: true } });
        if (!row) return false;
        const steps = interruptSteps(stepsOf(row.kind).parse(row.steps) as SampleJobStep[], 'interrupted');
        // The condition again: its process can have written since. Without the token, that process finds its claim lost
        const { count } = await table().updateMany({
          where: { id, ...lost() },
          data: { status: 'failed', jobStatus: 'failed', steps: asJson(steps), errorCode: 'interrupted', finishedAt: new Date(), claimToken: null },
        });
        return count > 0;
      },
      release: (claims) =>
        table().updateMany({
          where: { jobStatus: 'running', OR: claims.map(({ id, token }) => ({ id, claimToken: token })) },
          data: { claimToken: null },
        }),
      errorCode: sampleErrorCode,
      mine: { permission: PERMISSIONS.SYSTEM_SETTINGS_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.sampleDataInstall.findMany({
      where: { startedByUserId: userId, OR: [{ jobStatus: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        kind: true,
        jobStatus: true,
        steps: true,
        errorCode: true,
        startedAt: true,
        finishedAt: true,
        updatedAt: true,
        startedByUser: JOB_STARTER_SELECT,
      },
    });
    return rows.map(({ id, ...row }) => ({
      id,
      subject: { kind: 'sample_data', id, name: SAMPLE_NAME },
      progress: sampleProgress(row),
      href: '/admin/settings/sample-data',
    }));
  }

  /**
   * Claims the install and writes the job on it, in one write; `row` is null
   * for the first install. Null when another request was faster.
   */
  async claim(kind: SampleJobKind, userId: string, row: SampleDataInstall | null, databaseName: string, known: InstallChange): Promise<SampleJob | null> {
    const claimToken = randomUUID();
    const now = new Date();
    const steps = stepsOf(kind).initial() as SampleJobStep[];
    const data = {
      ...known,
      status: statusOf(kind, 'running'),
      kind,
      jobStatus: 'running',
      steps: asJson(steps),
      errorCode: null,
      startedByUserId: userId,
      startedAt: now,
      finishedAt: null,
      heartbeatAt: now,
      claimToken,
    };
    let install: SampleDataInstall;
    if (row) {
      // `updatedAt`: what was read of it, and checked, is still so
      const { count } = await this.prisma.sampleDataInstall.updateMany({
        where: { id: row.id, jobStatus: { not: 'running' }, updatedAt: row.updatedAt },
        data,
      });
      if (count === 0) return null;
      install = { ...row, ...data, steps: steps as unknown as Prisma.JsonValue };
    } else {
      try {
        install = await this.prisma.sampleDataInstall.create({ data: { sampleKey: SAMPLE_KEY, databaseName, ...data } });
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'P2002') return null;
        throw error;
      }
    }
    const job = new SampleJob(this.prisma, kind, userId, install, claimToken, steps, (error) =>
      this.logger.warn(`Could not record the progress of sample data job ${install.id} (${errorKind(error)})`),
    );
    this.runner.hold(SAMPLE_DATA_JOB, job);
    return job;
  }

  /** Runs `work` in the background; it ends the job itself. `failed` ends the job of work that threw, unless the job had to stop: then the sweep does. */
  start(job: SampleJob, work: () => Promise<void>, failed: (code: SampleEndCode) => Promise<void>): void {
    this.runner.start(SAMPLE_DATA_JOB, job, async () => {
      try {
        await work();
      } catch (error) {
        if (job.stopReason) throw error;
        const code = sampleErrorCode(error);
        this.logger.error(`Sample data ${job.kind} ${job.id} failed: ${code} (${errorKind(error)})`);
        await failed(code);
      }
    });
  }
}

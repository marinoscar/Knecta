/**
 * The job of a package import (OSL.11, #1514): reading, checking and importing,
 * one after the other on one row of `ontology_package_imports`. The row's
 * `phase` says which steps it holds. A claim is one conditional update, so that
 * of two servers one runs it. Steps, logs and audit hold ids, codes and counts.
 */
import { HttpException, Logger } from '@nestjs/common';
import type { OntologyPackagePhase, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { abandoned } from '../../common/jobs/job-claim';
import { JobRecorder, rowHooks, type JobState } from '../../common/jobs/job-recorder';
import type { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, JobSteps, JOB_STARTER_SELECT, type JobProgressView, type JobStep } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { errorKind } from '../../common/utils/error-kind';
import type { PrismaService } from '../../prisma/prisma.service';
import { PACKAGE_READ_CODES, PackageReadError } from './package-read';

export const PACKAGE_IMPORT_JOB = 'ontology_package';

/** Why a job ended. Those of another part of Knecta are passed on by their name. */
export const PACKAGE_JOB_CODES = [
  ...PACKAGE_READ_CODES,
  'PACKAGE_INVALID',
  'PACKAGE_PERMISSION_LOST',
  'PACKAGE_CONNECTION_ACCESS_LOST',
  'PACKAGE_ITEM_DELETED',
  'PACKAGE_FILE_GONE',
  'PACKAGE_BUILD_FAILED',
  TOKEN_BUDGET_EXCEEDED,
  'LLM_NOT_CONFIGURED',
  'SEMANTIC_MODEL_NAME_TAKEN',
  'SEMANTIC_MODEL_DELETING',
  'IMPORT_INVALID',
  'IMPORT_TOO_LARGE',
  'IMPORT_UNREADABLE',
  'IMPORT_SOURCE_UNMAPPED',
  'OSSIE_VERSION_UNSUPPORTED',
  'SOURCE_SEVERAL_DATABASES',
  'SOURCE_NOT_DISCOVERABLE',
  'ONTOLOGY_BUILDING',
  'ONTOLOGY_DELETING',
  'ONTOLOGY_HAS_SEMANTIC_MODEL',
] as const;
export type PackageJobCode = (typeof PACKAGE_JOB_CODES)[number];

export class PackageJobError extends Error {
  constructor(readonly code: PackageJobCode) {
    super(`The package job failed: ${code}`);
    this.name = 'PackageJobError';
  }
}

export function packageErrorCode(error: unknown): PackageJobCode | 'internal' {
  if (error instanceof PackageJobError || error instanceof PackageReadError) return error.code;
  if (error instanceof TokenBudgetExceededException) return TOKEN_BUDGET_EXCEEDED;
  if (error instanceof HttpException) {
    const code = (error.getResponse() as { code?: unknown } | null)?.code;
    if ((PACKAGE_JOB_CODES as readonly unknown[]).includes(code)) return code as PackageJobCode;
    // A document that the checks of an import refuse
    if (error.getStatus() === 422) return 'PACKAGE_INVALID';
  }
  return 'internal';
}

export type PackageStepKey =
  | 'open_package'
  | 'check_files'
  | 'check_content'
  | 'look_up_tables'
  | 'check_model'
  | 'check_links'
  | 'create_model'
  | 'create_ontology'
  | 'import_concepts'
  | 'connect_data'
  | 'link_concepts';

const steps = (definitions: [PackageStepKey, number][]) =>
  new JobSteps(
    definitions.map(([key, weight]) => ({ key, weight })),
    [...PACKAGE_JOB_CODES, 'not_needed'],
  );

export const PACKAGE_STEPS: Record<OntologyPackagePhase, ReturnType<typeof steps>> = {
  read: steps([
    ['open_package', 30],
    ['check_files', 20],
    ['check_content', 50],
  ]),
  check: steps([
    ['look_up_tables', 60],
    ['check_model', 25],
    ['check_links', 15],
  ]),
  import: steps([
    ['create_model', 15],
    ['create_ontology', 5],
    ['import_concepts', 20],
    ['connect_data', 45],
    ['link_concepts', 15],
  ]),
};

/** Without a semantic model in the package there is nothing to make or connect. */
export const IMPORT_STEPS_WITHOUT_MODEL: PackageStepKey[] = ['create_ontology', 'import_concepts'];

interface PackageJobState extends JobState {
  steps: JobStep[];
}

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

export class PackageJob extends JobRecorder<PackageJobState> {
  constructor(
    prisma: PrismaService,
    readonly phase: OntologyPackagePhase,
    readonly packageId: string,
    readonly userId: string,
    token: string,
    stored: JobStep[],
    since: Date,
    onWriteError: (error: unknown) => void,
  ) {
    const id = packageId;
    super(
      { id, token, since },
      { status: 'running', steps: stored },
      {
        ...rowHooks<PackageJobState, Prisma.OntologyPackageImportUpdateManyMutationInput>({
          prisma,
          token,
          update: (client, { claimToken, status }, data) =>
            client.ontologyPackageImport.updateMany({ where: { id, claimToken, ...(status ? { status } : {}) }, data }),
          toRow: (state) => ({
            status: state.status as 'running' | 'completed' | 'failed' | 'cancelled' | 'stopped',
            steps: asJson(state.steps),
            finishedAt: state.finishedAt ?? null,
            errorCode: state.errorCode ?? null,
            heartbeatAt: new Date(),
          }),
          // A read or a check stops at once. An import asks between its steps.
          ...(phase === 'import'
            ? {}
            : {
                isCancelRequested: async () => {
                  const row = await prisma.ontologyPackageImport.findUnique({ where: { id }, select: { cancelRequestedAt: true } });
                  return !!row?.cancelRequestedAt;
                },
              }),
        }),
        onWriteError,
      },
    );
  }
}

/** The columns a view of the progress reads. Never the file. */
export const PROGRESS_SELECT = {
  phase: true,
  status: true,
  steps: true,
  errorCode: true,
  cancelRequestedAt: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  user: JOB_STARTER_SELECT,
} satisfies Prisma.OntologyPackageImportSelect;

export function packageProgress(row: Prisma.OntologyPackageImportGetPayload<{ select: typeof PROGRESS_SELECT }>): JobProgressView {
  const view = PACKAGE_STEPS[row.phase].view(
    { ...row, status: row.status, kind: `ontology_package_${row.phase}`, startedByUser: row.user },
    { cancel: !row.cancelRequestedAt, retry: row.status === 'stopped' },
  )!;
  return view;
}

/** The job type: registration, claim and start. */
export class PackageImportJobs {
  private readonly logger = new Logger(PackageImportJobs.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: JobRunner,
  ) {
    const table = () => this.prisma.ontologyPackageImport;
    runner.register<{ id: string }>({
      name: PACKAGE_IMPORT_JOB,
      noun: 'package imports',
      findAbandoned: async () => (await table().findMany({ where: abandoned(), select: { id: true } })) ?? [],
      onAbandoned: 'interrupt',
      recover: async ({ id }) => {
        const row = await table().findFirst({ where: { id, ...abandoned() }, select: { phase: true, steps: true, cancelRequestedAt: true } });
        if (!row) return false;
        const stored = PACKAGE_STEPS[row.phase].parse(row.steps);
        // An import goes on from where it is; a read or a check is started again
        const stopped = row.phase === 'import';
        const cancelled = !stopped && row.cancelRequestedAt !== null;
        const { count } = await table().updateMany({
          where: { id, ...abandoned() },
          data: {
            status: stopped ? 'stopped' : cancelled ? 'cancelled' : 'failed',
            steps: asJson(cancelled ? stored : interruptSteps(stored, 'interrupted')),
            errorCode: cancelled ? null : 'interrupted',
            finishedAt: new Date(),
            claimToken: null,
          },
        });
        return count > 0;
      },
      release: (claims) =>
        table().updateMany({
          where: { status: 'running', OR: claims.map(({ id, token }) => ({ id, claimToken: token })) },
          data: { claimToken: null },
        }),
      errorCode: packageErrorCode,
      mine: { permission: PERMISSIONS.ONTOLOGIES_WRITE, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.ontologyPackageImport.findMany({
      where: { userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: { ...PROGRESS_SELECT, id: true, ontologyId: true, ontologyName: true, fileName: true },
    });
    return rows.map((row) => ({
      id: row.id,
      subject: { kind: 'ontology', id: row.ontologyId, name: row.ontologyName ?? row.fileName },
      progress: packageProgress(row),
      href: `/ontologies/import/${row.id}`,
    }));
  }

  /**
   * Claims a package of this person that runs no job, with the steps of
   * `phase`, in one conditional update. Null when it is not so (any more).
   */
  async claim(
    packageId: string,
    userId: string,
    phase: OntologyPackagePhase,
    stored: JobStep[],
    where: Prisma.OntologyPackageImportWhereInput,
    set: Prisma.OntologyPackageImportUpdateManyMutationInput = {},
  ): Promise<PackageJob | null> {
    const claimToken = randomUUID();
    const now = new Date();
    const { count } = await this.prisma.ontologyPackageImport.updateMany({
      where: { AND: [{ id: packageId, userId, status: { not: 'running' } }, where] },
      data: {
        ...set,
        phase,
        status: 'running',
        steps: asJson(stored),
        errorCode: null,
        cancelRequestedAt: null,
        startedAt: now,
        finishedAt: null,
        heartbeatAt: now,
        claimToken,
      },
    });
    return count === 0 ? null : this.held(packageId, userId, phase, claimToken, stored, now);
  }

  /** The job of a row that was written as running with this token. */
  held(packageId: string, userId: string, phase: OntologyPackagePhase, token: string, stored: JobStep[], since: Date): PackageJob {
    const job = new PackageJob(this.prisma, phase, packageId, userId, token, stored, since, (error) =>
      this.logger.warn(`Could not record the progress of package ${packageId} (${errorKind(error)})`),
    );
    this.runner.hold(PACKAGE_IMPORT_JOB, job);
    return job;
  }

  /** Runs `work` in the background; `failed` ends the job of work that threw, unless the job had to stop. */
  start(job: PackageJob, work: () => Promise<void>, failed: (code: PackageJobCode | 'internal') => Promise<void>): void {
    this.runner.start(PACKAGE_IMPORT_JOB, job, async () => {
      try {
        await work();
      } catch (error) {
        if (job.stopReason) throw error;
        const code = packageErrorCode(error);
        this.logger.error(`Package ${job.phase} ${job.packageId} failed: ${code} (${errorKind(error)})`);
        await failed(code);
      }
    });
  }

  /** Stops a read or a check this process runs at once; another one finds the request in its row. */
  cancel(packageId: string): void {
    this.runner.cancel(PACKAGE_IMPORT_JOB, packageId);
  }
}

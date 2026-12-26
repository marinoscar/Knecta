import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { DataImportRunStatus, DataImportStatus, Prisma, type DataImportRun } from '@prisma/client';
import { randomUUID } from 'crypto';
import { JobRecorder, rowHooks, type JobState } from '../common/jobs/job-recorder';
import { JobRunner } from '../common/jobs/job-runner';
import { JOB_STARTER_SELECT } from '../common/jobs/job-steps';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../common/jobs/live-rows';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery, type MyJobsReader } from '../common/jobs/my-jobs';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import type { DataImportStreamEvent } from './data-imports.types';
import { asStored, IMPORT_STEPS, progressOf, type ImportStep } from './import-run-view';

type Where = Prisma.DataImportRunWhereInput;

const RUNNING = {
  in: [DataImportRunStatus.parsing, DataImportRunStatus.converting, DataImportRunStatus.uploading, DataImportRunStatus.connecting],
} satisfies Where['status'];

/** Working in a phase, or `pending`: a run that an older version created and nobody started. At most one run of an import is live (#818). */
export const LIVE_IMPORT_RUN: DataImportRunStatus[] = [DataImportRunStatus.pending, ...RUNNING.in];

/** The run while it has not ended. */
export const liveImportRun = (id: string) => ({ id, status: { in: LIVE_IMPORT_RUN } });

/** The import while its run has not given it a result. */
export const waitingImport = (id: string) => ({ id, status: { in: [DataImportStatus.pending, DataImportStatus.importing] } });

/** What a worker records of its run. */
export interface ImportJobState extends JobState {
  steps: ImportStep[];
  /** Rows converted so far. */
  rowsDone: number;
  /** Sheets that make no table: nothing is in them. */
  sheetsWithoutData: number;
  /** Values left empty because their column's type cannot hold them. */
  unfitValues: number;
  errorMessage: string | null;
}
export type ImportJob = JobRecorder<ImportJobState>;

/** `undefined`: the run changed or ended, read it. */
type Listener = (event?: DataImportStreamEvent) => void;

const END_STATUS = { completed: 'completed', partial: 'completed', failed: 'failed', stopped: 'failed', cancelled: 'cancelled' } as const;

/** The columns of a run. Its status while it runs is the step it is in. */
function toRow({ status, steps, rowsDone, sheetsWithoutData, unfitValues, errorCode, errorMessage, finishedAt }: ImportJobState) {
  const live = status === 'running' || status === 'queued';
  const phase = steps.filter((step) => step.state !== 'waiting').at(-1)?.key ?? 'parsing';
  return {
    status: live ? phase : END_STATUS[status],
    currentPhase: live ? phase : null,
    progress: asStored({ steps, rowsDone, ...(sheetsWithoutData ? { sheetsWithoutData } : {}), ...(unfitValues ? { unfitValues } : {}), ...(errorCode ? { code: errorCode } : {}) }),
    errorMessage,
    completedAt: finishedAt ?? null,
    heartbeatAt: new Date(),
  };
}

/**
 * Data import runs as background jobs (#823): their claim, their progress and
 * who watches them. The sweep of `LiveRows` (#819) also ends the runs of a
 * version without a heartbeat.
 */
@Injectable()
export class LiveImportRunsService extends LiveRows<Where> {
  protected readonly noun = 'data import runs';
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(prisma: PrismaService, @Optional() host?: HttpAdapterHost, @Optional() jobs?: JobRunner) {
    super(prisma, host, jobs);
  }

  /**
   * A new run. `row` goes into its creation, so no run exists without its
   * claim; `start` then runs `work` in the background, after the request.
   */
  creation() {
    const claimToken = randomUUID();
    const state: ImportJobState = { status: 'running', steps: IMPORT_STEPS.initial(), rowsDone: 0, sheetsWithoutData: 0, unfitValues: 0, errorMessage: null };
    return {
      row: { ...toRow(state), claimToken, startedAt: new Date() },
      start: ({ id }: Pick<DataImportRun, 'id'>, work: (job: ImportJob, state: ImportJobState, signal: AbortSignal) => Promise<void>) => {
        const job: ImportJob = new JobRecorder(
          { id, token: claimToken },
          state,
          {
            ...rowHooks<ImportJobState, ReturnType<typeof toRow>>({
              prisma: this.prisma,
              token: claimToken,
              toRow,
              update: (client, where, data) =>
                client.dataImportRun.updateMany({ where: { id, claimToken: where.claimToken, ...(where.status ? { status: RUNNING } : {}) }, data }),
            }),
            onWriteError: (error) => this.logger.warn(`Could not record the progress of import run ${id} (${errorKind(error)})`),
          },
        );
        job.onClose(() => this.publish(id));
        return this.jobs.start(this.type, job, (_job, signal) => work(job, state, signal));
      },
    };
  }

  /** The run was ended or deleted by a request: stops its work at once, if this process does it. */
  stop(runId: string): void {
    this.jobs.held(this.type).get(runId)?.claim.lose();
  }

  // ─── Whoever watches ──────────────────────────────────────────────────────

  /** Calls `listener` with the events of a run that this process works on, until the returned function is called. */
  watch(runId: string, listener: Listener): () => void {
    const listeners = this.listeners.get(runId) ?? new Set();
    this.listeners.set(runId, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.listeners.get(runId) === listeners) this.listeners.delete(runId);
    };
  }

  publish(runId: string, event?: DataImportStreamEvent): void {
    this.listeners.get(runId)?.forEach((listener) => listener(event));
  }

  // ─── A person's own runs (#830) ───────────────────────────────────────────

  protected get mine(): MyJobsReader {
    return { type: 'data_import_run', permission: PERMISSIONS.DATA_IMPORTS_READ, listMine: (query) => this.runsOf(query) };
  }

  private async runsOf({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.dataImportRun.findMany({
      where: { createdByUserId: userId, OR: [{ status: { in: LIVE_IMPORT_RUN } }, { completedAt: { gte: since } }] },
      orderBy: { completedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        status: true,
        currentPhase: true,
        progress: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        updatedAt: true,
        createdByUser: JOB_STARTER_SELECT,
        import: { select: { id: true, name: true } },
      },
    });
    return rows.map((run) => ({
      id: run.id,
      subject: { kind: 'data_import', id: run.import.id, name: run.import.name },
      progress: progressOf(run),
      href: `/data-imports/${run.import.id}`,
    }));
  }

  // ─── Runs nobody works on (#819) ──────────────────────────────────────────

  protected leftBehind(code: LeftBehindCode): Where {
    if (code === 'abandoned') return { status: DataImportRunStatus.pending, createdAt: { lt: ago(NOT_STARTED_STALE_MS) } };
    return {
      status: RUNNING,
      OR: [heartbeatStopped(), { heartbeatAt: null, updatedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } }],
    };
  }

  protected heldBy(claimToken: string): Where {
    return { status: RUNNING, claimToken };
  }

  protected find(where: Where, take: number) {
    return this.prisma.dataImportRun.findMany({ where, select: { id: true }, take });
  }

  protected renew(id: string, token: string) {
    return this.prisma.dataImportRun.updateMany({ where: { id, ...this.heldBy(token) }, data: { heartbeatAt: new Date() } });
  }

  /** The run and its import end together. A run has no column for a code: it is in `progress.code`, beside the sentence. */
  protected async end(id: string, code: LeftBehindCode, where: Where) {
    const errorMessage = LEFT_BEHIND_MESSAGE[code];
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.dataImportRun.findUnique({ where: { id }, select: { importId: true, progress: true } });
      if (!run) return null;
      const { count } = await tx.dataImportRun.updateMany({
        where: { AND: [{ id }, where] },
        data: {
          status: DataImportRunStatus.failed,
          errorMessage,
          completedAt: new Date(),
          claimToken: null,
          progress: { ...(run.progress as Prisma.JsonObject | null), code },
        },
      });
      if (count === 0) return null;
      await tx.dataImport.updateMany({ where: waitingImport(run.importId), data: { status: DataImportStatus.failed, errorMessage } });
      return {
        audit: { action: 'data_import.run_interrupted', targetType: 'data_import_run', meta: { runId: id, importId: run.importId } },
      };
    });
  }
}

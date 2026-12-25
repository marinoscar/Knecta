import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { DataImportRunStatus, DataImportStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { JobRunner } from '../common/jobs/job-runner';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../common/jobs/live-rows';
import { PrismaService } from '../prisma/prisma.service';

type Where = Prisma.DataImportRunWhereInput;

const RUNNING = {
  in: [DataImportRunStatus.parsing, DataImportRunStatus.converting, DataImportRunStatus.uploading, DataImportRunStatus.connecting],
} satisfies Where['status'];

/** Waiting for its worker, or in a phase. At most one run of an import is (#818). */
export const LIVE_IMPORT_RUN: DataImportRunStatus[] = [DataImportRunStatus.pending, ...RUNNING.in];

/** The run while it has not ended. A worker's write is conditional on it: a run ended for it stays as it is. */
export const liveImportRun = (id: string) => ({ id, status: { in: LIVE_IMPORT_RUN } });

/** The import while its run has not given it a result. */
export const waitingImport = (id: string) => ({ id, status: { in: [DataImportStatus.pending, DataImportStatus.importing] } });

/** Data import runs (#819). */
@Injectable()
export class LiveImportRunsService extends LiveRows<Where> {
  protected readonly noun = 'data import runs';

  constructor(prisma: PrismaService, @Optional() host?: HttpAdapterHost, @Optional() jobs?: JobRunner) {
    super(prisma, host, jobs);
  }

  /** `pending` → `parsing`, for one request only. The caller releases the run when its work is over. */
  async claim(runId: string): Promise<boolean> {
    const token = randomUUID();
    const now = new Date();
    const { count } = await this.prisma.dataImportRun.updateMany({
      where: { id: runId, status: DataImportRunStatus.pending },
      data: { status: DataImportRunStatus.parsing, startedAt: now, heartbeatAt: now, claimToken: token },
    });
    if (count > 0) this.hold(runId, token);
    return count > 0;
  }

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

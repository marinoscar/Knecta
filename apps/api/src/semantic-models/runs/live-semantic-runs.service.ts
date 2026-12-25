import { Injectable, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { JobRunner } from '../../common/jobs/job-runner';
import { ago, NO_HEARTBEAT_STALE_MS, NOT_STARTED_STALE_MS } from '../../common/jobs/job-timing';
import { heartbeatStopped, LEFT_BEHIND_MESSAGE, LiveRows, type LeftBehindCode } from '../../common/jobs/live-rows';
import { PrismaService } from '../../prisma/prisma.service';
import { buildErrorRunReport, mergeRunReport } from '../agent/report/run-report';

type Where = Prisma.SemanticModelRunWhereInput;

const RUNNING = { in: ['planning', 'executing'] } satisfies Where['status'];

/** Semantic model generation runs, those of the benchmark's generated semantics included (#819). */
@Injectable()
export class LiveSemanticRunsService extends LiveRows<Where> {
  protected readonly noun = 'semantic model runs';

  constructor(prisma: PrismaService, @Optional() host?: HttpAdapterHost, @Optional() jobs?: JobRunner) {
    super(prisma, host, jobs);
  }

  /** `pending` → `executing`, for one request only. The caller releases the run when its work is over. */
  async claim(runId: string): Promise<boolean> {
    const token = randomUUID();
    const now = new Date();
    const { count } = await this.prisma.semanticModelRun.updateMany({
      where: { id: runId, status: 'pending' },
      data: { status: 'executing', startedAt: now, updatedAt: now, heartbeatAt: now, claimToken: token },
    });
    if (count > 0) this.hold(runId, token);
    return count > 0;
  }

  protected leftBehind(code: LeftBehindCode): Where {
    if (code === 'abandoned') return { status: 'pending', createdAt: { lt: ago(NOT_STARTED_STALE_MS) } };
    return {
      status: RUNNING,
      // Every step of a run writes its progress, so `updatedAt` moves without a heartbeat too
      OR: [heartbeatStopped(), { heartbeatAt: null, updatedAt: { lt: ago(NO_HEARTBEAT_STALE_MS) } }],
    };
  }

  protected heldBy(claimToken: string): Where {
    return { status: RUNNING, claimToken };
  }

  protected find(where: Where, take: number) {
    return this.prisma.semanticModelRun.findMany({ where, select: { id: true }, take });
  }

  protected renew(id: string, token: string) {
    return this.prisma.semanticModelRun.updateMany({ where: { id, ...this.heldBy(token) }, data: { heartbeatAt: new Date() } });
  }

  protected async end(id: string, code: LeftBehindCode, where: Where) {
    const run = await this.prisma.semanticModelRun.findUnique({
      where: { id },
      select: { semanticModelId: true, selectedTables: true, report: true },
    });
    if (!run) return null;
    const errorMessage = LEFT_BEHIND_MESSAGE[code];
    const report = { ...buildErrorRunReport({ selectedTables: run.selectedTables.length, errorMessage }), outcome: code };
    const { count } = await this.prisma.semanticModelRun.updateMany({
      where: { AND: [{ id }, where] },
      data: {
        status: 'failed',
        errorMessage,
        completedAt: new Date(),
        claimToken: null,
        report: mergeRunReport(run.report, report) as Prisma.InputJsonValue,
      },
    });
    if (count === 0) return null;
    return {
      audit: {
        action: 'semantic_model.run_interrupted',
        targetType: 'semantic_model_run',
        meta: { runId: id, semanticModelId: run.semanticModelId },
      },
    };
  }
}

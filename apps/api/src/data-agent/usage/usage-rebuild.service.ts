import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { abandoned } from '../../common/jobs/job-claim';
import { rowHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, resumeSteps } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { errorKind } from '../../common/utils/error-kind';
import { lockUnlessDeleting } from '../../ontologies/deletion/deletion-guard';
import { PrismaService } from '../../prisma/prisma.service';
import {
  newRebuildState,
  REBUILD_VIEW_SELECT,
  toRebuildRow,
  toRebuildView,
  USAGE_REBUILD,
  USAGE_REBUILD_STEPS,
  UsageRebuildJob,
  type RebuildViewRow,
  type UsageRebuildState,
  type UsageRebuildView,
} from './usage-rebuild.job';
import { UsageRebuildFailedError, UsageRebuildWorker } from './usage-rebuild.worker';

/**
 * Usage rebuilds as background jobs (QU.4, #1055), one row of
 * `data_agent_usage_rebuilds` each and at most one running per ontology. A
 * rebuild whose process stopped is ended as interrupted; what it wrote stays,
 * and the next one goes on from there.
 */
@Injectable()
export class UsageRebuildService {
  private readonly logger = new Logger(UsageRebuildService.name);
  private readonly jobs: JobRunner;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: UsageRebuildWorker,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner();
    this.jobs.register({
      name: USAGE_REBUILD,
      noun: 'usage rebuilds',
      findAbandoned: () => this.prisma.dataAgentUsageRebuild.findMany({ where: abandoned(), select: { id: true } }),
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.endAbandoned(id),
      release: (claims) =>
        this.prisma.dataAgentUsageRebuild.updateMany({
          where: { status: 'running', claimToken: { in: claims.map(({ token }) => token) } },
          data: { claimToken: null },
        }),
      errorCode: (error) => (error instanceof UsageRebuildFailedError ? 'rebuild_failed' : 'internal'),
      mine: { permission: PERMISSIONS.DATA_AGENT_DIAGNOSTICS, listMine: (query) => this.mine(query) },
    });
  }

  /** 404 without the ontology, 409 `ONTOLOGY_DELETING` or `USAGE_REBUILD_RUNNING`. */
  async start(ontologyId: string, userId: string): Promise<UsageRebuildView> {
    const claimToken = randomUUID();
    const state = newRebuildState();
    const row = await this.create({ ...toRebuildRow(state), ontologyId, startedById: userId, claimToken });
    const { id } = row;
    const job = new UsageRebuildJob({ id, token: claimToken }, state, {
      ...rowHooks<UsageRebuildState, ReturnType<typeof toRebuildRow>>({
        prisma: this.prisma,
        token: claimToken,
        toRow: toRebuildRow,
        update: (client, where, data) => client.dataAgentUsageRebuild.updateMany({ where: { id, ...where }, data }),
        isCancelRequested: async () =>
          Boolean((await this.prisma.dataAgentUsageRebuild.findUnique({ where: { id }, select: { cancelRequestedAt: true } }))?.cancelRequestedAt),
      }),
      onWriteError: (error) => this.logger.warn(`Progress of usage rebuild ${id} not written (${errorKind(error)})`),
    });
    this.jobs.start(USAGE_REBUILD, job, () => this.worker.run(job, ontologyId));
    return toRebuildView(row);
  }

  async get(ontologyId: string, jobId: string): Promise<UsageRebuildView> {
    return toRebuildView(await this.find({ id: jobId, ontologyId }));
  }

  /** The latest rebuild of the ontology, whoever started it. */
  async latest(ontologyId: string): Promise<UsageRebuildView> {
    return toRebuildView(await this.find({ ontologyId }));
  }

  /** 409 `USAGE_REBUILD_NOT_RUNNING` once it has ended. What was written stays. */
  async cancel(ontologyId: string, jobId: string): Promise<UsageRebuildView> {
    await this.find({ id: jobId, ontologyId });
    const { count } = await this.prisma.dataAgentUsageRebuild.updateMany({
      where: { id: jobId, status: 'running' },
      data: { cancelRequestedAt: new Date() },
    });
    if (count === 0) throw new ConflictException({ code: 'USAGE_REBUILD_NOT_RUNNING', message: 'This usage rebuild has already ended' });
    this.jobs.cancel(USAGE_REBUILD, jobId);
    return this.get(ontologyId, jobId);
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.dataAgentUsageRebuild.findMany({
      where: { startedById: userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: { ...REBUILD_VIEW_SELECT, ontology: { select: { id: true, name: true } } },
    });
    return rows.map(({ ontology, ...row }) => ({
      id: row.id,
      subject: { kind: 'ontology', ...ontology },
      progress: toRebuildView(row).progress,
      href: `/admin/settings/answers?tab=settings&ontology=${ontology.id}`,
    }));
  }

  /** False when another process was faster, or the rebuild gave a sign of life. */
  private async endAbandoned(id: string): Promise<boolean> {
    const row = await this.prisma.dataAgentUsageRebuild.findFirst({ where: { id, ...abandoned() }, select: { steps: true, cancelRequestedAt: true } });
    if (!row) return false;
    const steps = USAGE_REBUILD_STEPS.parse(row.steps);
    const ended = row.cancelRequestedAt
      ? { status: 'cancelled' as const, steps: resumeSteps(steps), errorCode: null }
      : { status: 'failed' as const, steps: interruptSteps(steps, 'interrupted'), errorCode: 'interrupted' };
    const { count } = await this.prisma.dataAgentUsageRebuild.updateMany({
      where: { id, ...abandoned() },
      data: { ...ended, steps: ended.steps as unknown as Prisma.InputJsonValue, finishedAt: new Date(), claimToken: null },
    });
    return count > 0;
  }

  /** With its audit entry, in one transaction. */
  private async create(data: Prisma.DataAgentUsageRebuildUncheckedCreateInput): Promise<RebuildViewRow> {
    const { ontologyId } = data;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockUnlessDeleting(tx, ontologyId);
        const row = await tx.dataAgentUsageRebuild.create({ data, select: REBUILD_VIEW_SELECT });
        await tx.auditEvent.create({
          data: {
            actorUserId: data.startedById,
            action: 'data_agent.usage_rebuild_started',
            targetType: 'ontology',
            targetId: ontologyId,
            meta: { ontologyId, jobId: row.id },
          },
        });
        return row;
      });
    } catch (error) {
      // The unique index data_agent_usage_rebuilds_one_live: two requests at once give one rebuild
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const live = await this.prisma.dataAgentUsageRebuild.findFirst({ where: { ontologyId, status: 'running' }, select: { id: true } });
      throw new ConflictException({
        code: 'USAGE_REBUILD_RUNNING',
        message: 'The usage of this ontology is already being rebuilt',
        details: { jobId: live?.id ?? null },
      });
    }
  }

  private async find(where: { ontologyId: string; id?: string }): Promise<RebuildViewRow> {
    const row = await this.prisma.dataAgentUsageRebuild.findFirst({ where, orderBy: { startedAt: 'desc' }, select: REBUILD_VIEW_SELECT });
    if (!row) throw new NotFoundException({ code: 'USAGE_REBUILD_NOT_FOUND', message: 'No usage rebuild found' });
    return row;
  }
}

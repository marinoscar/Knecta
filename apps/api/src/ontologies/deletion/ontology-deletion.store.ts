import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { JOB_STARTER_SELECT } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PrismaService } from '../../prisma/prisma.service';
import { OntologyBuildService } from '../build/ontology-build.service';
import { abandoned } from '../worker-claim';
import type { DeletionErrorCode } from './deletion-error-code';
import { deletionProgressView, initialDeletionSteps, parseDeletionSteps, resumeSteps, type DeletionStep, type DeletionStepKey } from './deletion-steps';

/** Body code of the 409 of a continuation while the deletion runs. */
export const DELETION_RUNNING = 'DELETION_RUNNING';

/** The last transaction: the cascade of what no step counted, for example a chat created at the last moment. */
const FINISH_TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

/** A deletion this worker may run. `token` proves it in every write. */
export interface DeletionClaim {
  ontologyId: string;
  token: string;
  steps: DeletionStep[];
  /** Who started the deletion, or continued it: the actor of the audit events that follow. */
  userId: string | null;
}

const asJson = (steps: DeletionStep[]) => steps as unknown as Prisma.InputJsonValue;

/**
 * The rows of `ontology_deletions` (#747, #748): who holds a deletion, and how
 * far it is. Every write of a worker is conditional on its claim token, so a
 * worker that lost its claim changes nothing. Audit rows hold ids, step keys,
 * codes, counts and, once it is gone, the name of the ontology; they are
 * written in the transaction of what they record.
 */
@Injectable()
export class OntologyDeletionStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly builds: OntologyBuildService,
  ) {}

  /** Starts a deletion. 404, 409 `ONTOLOGY_BUILDING` while a build runs, 409 `ONTOLOGY_DELETING` when there is a deletion already. `startedBy` null: part of another job, so in nobody's list of jobs (#830). */
  async claim(ontologyId: string, userId: string, startedBy: string | null = userId): Promise<DeletionClaim> {
    const claim: DeletionClaim = { ontologyId, token: randomUUID(), steps: initialDeletionSteps(), userId };
    await this.builds.claimDeletion(ontologyId, async (tx) => {
      const now = new Date();
      await tx.ontologyDeletion.create({
        data: {
          ontologyId,
          status: 'running',
          steps: asJson(claim.steps),
          claimToken: claim.token,
          heartbeatAt: now,
          startedByUserId: startedBy,
          startedAt: now,
        },
      });
      await this.audit(tx, claim, 'ontology.deletion_started', {});
    });
    return claim;
  }

  /** Goes on with a deletion that stopped: 404 without one, 409 `DELETION_RUNNING` while it runs. */
  async continue(ontologyId: string, userId: string): Promise<DeletionClaim> {
    const row = await this.read(ontologyId);
    if (!row) throw new NotFoundException(`No deletion of an ontology with ID ${ontologyId} found`);
    const claim: DeletionClaim = { ontologyId, token: randomUUID(), steps: resumeSteps(parseDeletionSteps(row.steps)), userId };
    const step = claim.steps.find((s) => s.state !== 'done')?.key ?? null;
    const continued = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ontologyDeletion.updateMany({
        where: { ontologyId, status: 'stopped' },
        data: {
          status: 'running',
          steps: asJson(claim.steps),
          errorCode: null,
          stoppedAt: null,
          claimToken: claim.token,
          heartbeatAt: new Date(),
          attempt: { increment: 1 },
        },
      });
      if (count > 0) await this.audit(tx, claim, 'ontology.deletion_continued', { step });
      return count > 0;
    });
    if (!continued) throw new ConflictException({ code: DELETION_RUNNING, message: 'The deletion of this ontology is already running' });
    return claim;
  }

  /** The stored deletion; null when the ontology is gone or is not being deleted. */
  async read(ontologyId: string) {
    return this.prisma.ontologyDeletion.findUnique({ where: { ontologyId }, select: { status: true, steps: true, errorCode: true } });
  }

  /** Those this person started that run, or stopped since. One that ended has no row: it went with its ontology. */
  async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.ontologyDeletion.findMany({
      where: { startedByUserId: userId, OR: [{ status: 'running' }, { stoppedAt: { gte: since } }] },
      orderBy: { stoppedAt: LIVE_FIRST },
      take,
      select: {
        ontologyId: true,
        status: true,
        steps: true,
        errorCode: true,
        startedAt: true,
        stoppedAt: true,
        updatedAt: true,
        startedByUser: JOB_STARTER_SELECT,
        ontology: { select: { name: true } },
      },
    });
    return rows.map(({ ontologyId: id, ontology, ...row }) => ({
      id,
      subject: { kind: 'ontology', id, name: ontology.name },
      progress: deletionProgressView(row),
      href: `/ontologies/${id}`,
    }));
  }

  /** Running deletions nobody works on: released by a shutdown, or without a sign of life. Oldest first. */
  async findAbandoned(): Promise<string[]> {
    const rows = await this.prisma.ontologyDeletion.findMany({
      where: abandoned(),
      orderBy: { startedAt: 'asc' },
      select: { ontologyId: true },
    });
    return (rows ?? []).map((row) => row.ontologyId);
  }

  /** Takes over an abandoned deletion; null when another process was faster or it is not abandoned. */
  async takeOver(ontologyId: string): Promise<DeletionClaim | null> {
    const row = await this.prisma.ontologyDeletion.findFirst({
      where: { ontologyId, ...abandoned() },
      select: { steps: true, startedByUserId: true },
    });
    if (!row) return null;
    const claim: DeletionClaim = { ontologyId, token: randomUUID(), steps: resumeSteps(parseDeletionSteps(row.steps)), userId: row.startedByUserId };
    // The conditions again: one of several processes wins the update
    const { count } = await this.prisma.ontologyDeletion.updateMany({
      where: { ontologyId, ...abandoned() },
      data: { claimToken: claim.token, heartbeatAt: new Date(), steps: asJson(claim.steps), attempt: { increment: 1 } },
    });
    return count > 0 ? claim : null;
  }

  /** Proof that the deletion is still this worker's, and its sign of life; with `steps`, also its progress. */
  async hold(claim: DeletionClaim, steps?: DeletionStep[]): Promise<boolean> {
    const { count } = await this.prisma.ontologyDeletion.updateMany({
      where: this.held(claim),
      data: { heartbeatAt: new Date(), ...(steps ? { steps: asJson(steps) } : {}) },
    });
    return count > 0;
  }

  /** Ends the run with a failed step. False when the claim is lost: then nothing is marked. */
  async stop(claim: DeletionClaim, step: DeletionStepKey, code: DeletionErrorCode): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ontologyDeletion.updateMany({
        where: this.held(claim),
        data: { status: 'stopped', steps: asJson(claim.steps), errorCode: code, stoppedAt: new Date(), claimToken: null },
      });
      if (count > 0) await this.audit(tx, claim, 'ontology.deletion_stopped', { step, code });
      return count > 0;
    });
  }

  /** Gives the deletion back while it is `running`, so the next process takes it over at once. */
  async release(claim: DeletionClaim): Promise<void> {
    await this.prisma.ontologyDeletion.updateMany({ where: this.held(claim), data: { claimToken: null, steps: asJson(claim.steps) } });
  }

  /**
   * Deletes the row of the ontology, and with it the deletion and whatever no
   * step counted. The caller has just found both graphs empty. False when the
   * claim is lost: then nothing is deleted.
   */
  async finish(claim: DeletionClaim): Promise<boolean> {
    const { ontologyId } = claim;
    return this.prisma.$transaction(async (tx) => {
      // The order every claim locks in: the ontology, then the rows beside it
      await tx.$executeRaw`SELECT 1 FROM ontologies WHERE id = ${ontologyId}::uuid FOR UPDATE`;
      const { count } = await tx.ontologyDeletion.updateMany({ where: this.held(claim), data: { heartbeatAt: new Date() } });
      if (count === 0) return false;
      const { name } = await tx.ontology.delete({ where: { id: ontologyId }, select: { name: true } });
      const counts = Object.fromEntries(claim.steps.filter((s) => s.total !== null).map((s) => [s.key, s.done]));
      await this.audit(tx, claim, 'ontology.deleted', { name, counts });
      return true;
    }, FINISH_TX_OPTIONS);
  }

  private held({ ontologyId, token }: DeletionClaim) {
    return { ontologyId, status: 'running', claimToken: token } as const;
  }

  private async audit(tx: Prisma.TransactionClient, claim: DeletionClaim, action: string, meta: Prisma.InputJsonObject): Promise<void> {
    await tx.auditEvent.create({
      data: { actorUserId: claim.userId, action, targetType: 'ontology', targetId: claim.ontologyId, meta },
    });
  }
}

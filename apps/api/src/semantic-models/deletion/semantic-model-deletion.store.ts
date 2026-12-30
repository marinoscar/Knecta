import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { itemNotFound } from '../../access/access-items';
import { abandoned } from '../../common/jobs/job-claim';
import { JobRecorder, rowHooks, type JobState } from '../../common/jobs/job-recorder';
import { isFinished, resumeSteps } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PrismaService } from '../../prisma/prisma.service';
import type { OntologyReader } from '../utils/reachable-ontologies';
import { assertNoLiveRun, assertSemanticModelNotInUse } from '../semantic-model-removal';
import { assertModelNotDeleting } from './model-deletion-guard';
import { MODEL_DELETION_SELECT, MODEL_DELETION_STEPS, toModelDeletionView, type ModelDeletionCode, type ModelDeletionStep, type ModelDeletionStepKey } from './model-deletion-steps';

/** Body code of the 409 of a continuation while the deletion runs. */
export const DELETION_RUNNING = 'DELETION_RUNNING';

/** The claim may wait for a write of the model; it must answer before the proxy gives up on the request. */
const CLAIM_TX_OPTIONS = { maxWait: 10_000, timeout: 45_000 };
/** The last transaction: the row, and the cascade of what came after its step, such as a late trace. */
const FINISH_TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

/** A deletion this worker may run. `token` proves it in every write. */
export interface ModelDeletionClaim {
  semanticModelId: string;
  token: string;
  steps: ModelDeletionStep[];
  /** Who started the deletion, or continued it: the actor of the audit events that follow. */
  userId: string | null;
}

export interface ModelDeletionState extends JobState {
  steps: ModelDeletionStep[];
}

/** A claim while this process works on it. Its last write is its own (`finish`), because its row goes with the model. */
export class ModelDeletionJob extends JobRecorder<ModelDeletionState> {
  constructor(
    { semanticModelId, token, steps, userId }: ModelDeletionClaim,
    hooks: ReturnType<typeof rowHooks<ModelDeletionState, object>>,
  ) {
    // `strict`: a write that failed is tried again as its step is, with growing waits
    super({ id: semanticModelId, token }, { status: 'running', steps }, { ...hooks, strict: true });
    this.userId = userId;
  }

  readonly userId: string | null;

  step(key: ModelDeletionStepKey): ModelDeletionStep {
    return this.state.steps.find((s) => s.key === key)!;
  }
}

const asJson = (steps: ModelDeletionStep[]) => steps as unknown as Prisma.InputJsonValue;

/**
 * The rows of `semantic_model_deletions` (#826): who holds a deletion, and how
 * far it is. Every write of a worker is conditional on its claim token. Audit
 * rows hold ids, step keys, codes, counts and, once it is gone, the name of the
 * model; they are written in the transaction of what they record.
 */
@Injectable()
export class SemanticModelDeletionStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Takes the model out of use and starts its deletion: 404, 409
   * `SEMANTIC_MODEL_DELETING`, `SEMANTIC_MODEL_IN_USE` while an ontology of any
   * status uses it, `RUN_IN_PROGRESS` while a run is live.
   *
   * The lock waits for whoever is changing the model or adding an ontology or a
   * run to it, and the checks then see it; whoever comes later reads
   * `deleting` (`model-deletion-guard.ts`). Synonym suggestions that are being
   * made do not refuse it: they are asked to stop.
   *
   * `reader`: who reads the refusal, which names only ontologies they reach.
   * `startedBy` null: part of another job, so in nobody's list of jobs (#830).
   */
  async claim(semanticModelId: string, userId: string, startedBy: string | null = userId, reader?: OntologyReader): Promise<ModelDeletionClaim> {
    const steps = MODEL_DELETION_STEPS.initial().map((step): ModelDeletionStep => (step.key === 'take_out_of_use' ? { ...step, state: 'done' } : step));
    const claim: ModelDeletionClaim = { semanticModelId, token: randomUUID(), steps, userId };
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM semantic_models WHERE id = ${semanticModelId}::uuid FOR UPDATE`;
      const model = await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: { status: true } });
      if (!model) throw itemNotFound('semantic_model', semanticModelId);
      assertModelNotDeleting(model);
      await assertSemanticModelNotInUse(tx, semanticModelId, [], reader);
      await assertNoLiveRun(tx, semanticModelId);
      const now = new Date();
      await tx.semanticModel.update({ where: { id: semanticModelId }, data: { status: 'deleting' }, select: { id: true } });
      await tx.semanticModelDeletion.create({
        data: { semanticModelId, status: 'running', steps: asJson(steps), claimToken: claim.token, heartbeatAt: now, startedByUserId: startedBy, startedAt: now },
      });
      // Nobody will use what they suggest: each stops before its next model call
      await tx.semanticModelSuggestionJob.updateMany({
        where: { semanticModelId, status: 'running', cancelRequestedAt: null },
        data: { cancelRequestedAt: now },
      });
      await this.audit(tx, claim, 'semantic_model.deletion_started', {});
    }, CLAIM_TX_OPTIONS);
    return claim;
  }

  /** Goes on with a deletion that stopped: 404 without one, 409 `DELETION_RUNNING` while it runs. */
  async continue(semanticModelId: string, userId: string): Promise<ModelDeletionClaim> {
    const row = await this.read(semanticModelId);
    if (!row) throw new NotFoundException(`No deletion of a semantic model with ID ${semanticModelId} found`);
    const claim: ModelDeletionClaim = { semanticModelId, token: randomUUID(), steps: resumeSteps(MODEL_DELETION_STEPS.parse(row.steps)), userId };
    const step = claim.steps.find((s) => !isFinished(s))?.key ?? null;
    const continued = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.semanticModelDeletion.updateMany({
        where: { semanticModelId, status: 'stopped' },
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
      if (count > 0) await this.audit(tx, claim, 'semantic_model.deletion_continued', { step });
      return count > 0;
    });
    if (!continued) throw new ConflictException({ code: DELETION_RUNNING, message: 'The deletion of this semantic model is already running' });
    return claim;
  }

  /** The stored deletion; null when the model is gone or is not being deleted. */
  read(semanticModelId: string) {
    return this.prisma.semanticModelDeletion.findUnique({ where: { semanticModelId }, select: { status: true, steps: true, errorCode: true } });
  }

  /** The deletions a person started that run, or that stopped since; one that is done has no row (#830). */
  async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.semanticModelDeletion.findMany({
      where: { startedByUserId: userId, OR: [{ status: 'running' }, { stoppedAt: { gte: since } }] },
      orderBy: { stoppedAt: LIVE_FIRST },
      take,
      select: { semanticModelId: true, ...MODEL_DELETION_SELECT.select, semanticModel: { select: { name: true } } },
    });
    return rows.map(({ semanticModelId: id, semanticModel, ...row }) => ({
      id,
      subject: { kind: 'semantic_model', id, name: semanticModel.name },
      progress: toModelDeletionView(row),
      href: `/semantic-models/${id}`,
    }));
  }

  /** Running deletions nobody works on: released by a shutdown, or without a sign of life. Oldest first. */
  async findAbandoned(): Promise<{ id: string }[]> {
    const rows = await this.prisma.semanticModelDeletion.findMany({ where: abandoned(), orderBy: { startedAt: 'asc' }, select: { semanticModelId: true } });
    return (rows ?? []).map(({ semanticModelId }) => ({ id: semanticModelId }));
  }

  /** Takes over an abandoned deletion; null when another process was faster or it is not abandoned. */
  async takeOver(semanticModelId: string): Promise<ModelDeletionClaim | null> {
    const row = await this.prisma.semanticModelDeletion.findFirst({
      where: { semanticModelId, ...abandoned() },
      select: { steps: true, startedByUserId: true },
    });
    if (!row) return null;
    const claim: ModelDeletionClaim = {
      semanticModelId,
      token: randomUUID(),
      steps: resumeSteps(MODEL_DELETION_STEPS.parse(row.steps)),
      userId: row.startedByUserId,
    };
    // The conditions again: one of several processes wins the update
    const { count } = await this.prisma.semanticModelDeletion.updateMany({
      where: { semanticModelId, ...abandoned() },
      data: { claimToken: claim.token, heartbeatAt: new Date(), steps: asJson(claim.steps), attempt: { increment: 1 } },
    });
    return count > 0 ? claim : null;
  }

  /** The recorder of a claim: it proves it before each batch and stores the progress. */
  job(claim: ModelDeletionClaim): ModelDeletionJob {
    const { semanticModelId, token } = claim;
    return new ModelDeletionJob(
      claim,
      rowHooks<ModelDeletionState, object>({
        prisma: this.prisma,
        token,
        update: (client, where, data) => client.semanticModelDeletion.updateMany({ where: { semanticModelId, ...where }, data }),
        toRow: ({ status, steps, errorCode, finishedAt }) => ({
          status,
          steps: asJson(steps),
          errorCode: errorCode ?? null,
          stoppedAt: finishedAt ?? null,
          heartbeatAt: new Date(),
        }),
      }),
    );
  }

  /** Ends the run with a failed step. Rejects with `JobClaimLostError` when the claim is lost: then nothing is marked. */
  async stop(job: ModelDeletionJob, step: ModelDeletionStepKey, code: ModelDeletionCode | 'internal'): Promise<void> {
    await job.end('stopped', {
      errorCode: code,
      alongside: (tx) => this.audit(tx, { semanticModelId: job.id, userId: job.userId }, 'semantic_model.deletion_stopped', { step, code }),
    });
  }

  /** Gives the deletion back while it is `running`, so the next process takes it over at once. */
  async release(job: ModelDeletionJob): Promise<void> {
    await this.prisma.semanticModelDeletion.updateMany({
      where: { semanticModelId: job.id, status: 'running', claimToken: job.token },
      data: { claimToken: null, steps: asJson(job.snapshot().steps) },
    });
  }

  /** Deletes the row of the model, and with it the deletion. Rejects with `JobClaimLostError` when the claim is lost: then nothing is deleted. */
  async finish(job: ModelDeletionJob): Promise<void> {
    const semanticModelId = job.id;
    await this.prisma.$transaction(async (tx) => {
      // The order every claim locks in: the model, then the row beside it
      await tx.$executeRaw`SELECT 1 FROM semantic_models WHERE id = ${semanticModelId}::uuid FOR UPDATE`;
      await job.proveIn(tx);
      const { name } = await tx.semanticModel.delete({ where: { id: semanticModelId }, select: { name: true } });
      const counts = Object.fromEntries(job.snapshot().steps.filter((s) => s.total !== null).map((s) => [s.key, s.done]));
      await this.audit(tx, { semanticModelId, userId: job.userId }, 'semantic_model.deleted', { name, counts });
    }, FINISH_TX_OPTIONS);
    job.close();
  }

  private async audit(
    tx: Prisma.TransactionClient,
    { semanticModelId, userId }: Pick<ModelDeletionClaim, 'semanticModelId' | 'userId'>,
    action: string,
    meta: Prisma.InputJsonObject,
  ): Promise<void> {
    await tx.auditEvent.create({ data: { actorUserId: userId, action, targetType: 'semantic_model', targetId: semanticModelId, meta } });
  }
}

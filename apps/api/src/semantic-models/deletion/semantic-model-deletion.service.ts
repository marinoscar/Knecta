import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JobClaimLostError } from '../../common/jobs/job-claim';
import { JobRunner, type JobRun } from '../../common/jobs/job-runner';
import { isFinished } from '../../common/jobs/job-steps';
import { withRetries } from '../../common/jobs/step-retry';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { errorKind } from '../../common/utils/error-kind';
import { classifyDeletionError } from '../../ontologies/deletion/deletion-error-code';
import { PrismaService } from '../../prisma/prisma.service';
import type { OntologyReader } from '../utils/reachable-ontologies';
import { isSemanticModelDeleting } from './model-deletion-guard';
import { countStepRows, deleteStepRows } from './model-deletion-rows';
import { MODEL_DELETION_STEPS, type ModelDeletionCode, type ModelDeletionStepKey } from './model-deletion-steps';
import { DELETION_RUNNING, SemanticModelDeletionStore, type ModelDeletionClaim, type ModelDeletionJob } from './semantic-model-deletion.store';

/** The job type of the deletions. */
const SEMANTIC_MODEL_DELETION = 'semantic_model_deletion';
/** How often `removeSemanticModelAndWait` looks at a deletion another process runs. */
const POLL_MS = 1_000;

/** Body code of the 503 of `removeSemanticModelAndWait` when the deletion stopped. */
export const SEMANTIC_MODEL_DELETION_STOPPED = 'SEMANTIC_MODEL_DELETION_STOPPED';

type StopCode = ModelDeletionCode | 'internal';
type Outcome = { status: 'deleted' | 'lost' } | { status: 'stopped'; code: StopCode };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The one way to delete a semantic model (#746, #826): in the background, in
 * four steps, and going on with deletions that stopped or whose process died.
 *
 * The row of the model goes last. Before every batch the worker proves that it
 * still holds the deletion. Every step deletes what is there now, so running
 * one again is safe. Logs hold ids, step keys, counts and error classes only.
 */
@Injectable()
export class SemanticModelDeletionService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SemanticModelDeletionService.name);
  /** Replaced in tests. */
  wait: (ms: number) => Promise<void> = sleep;
  private readonly store: SemanticModelDeletionStore;
  private readonly jobs: JobRunner;
  private closing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() store?: SemanticModelDeletionStore,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
  ) {
    this.store = store ?? new SemanticModelDeletionStore(prisma);
    this.jobs = jobs ?? new JobRunner(host);
    this.jobs.register({
      name: SEMANTIC_MODEL_DELETION,
      noun: 'semantic model deletions',
      findAbandoned: () => this.store.findAbandoned(),
      onAbandoned: 'resume',
      recover: ({ id }) => this.resume(id),
      release: (claims) => Promise.all((claims as ModelDeletionJob[]).map((job) => this.release(job))),
      // Each one is logged when it goes on: a round ends with the last of them
      swept: () => undefined,
      mine: { permission: PERMISSIONS.SEMANTIC_MODELS_READ, listMine: (query) => this.store.mine(query) },
    });
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** The runner does this for every type of job; these three are for a service that stands alone. */
  onApplicationBootstrap(): void {
    this.jobs.onApplicationBootstrap();
  }

  /** Gives the running deletions back, so the next process takes them over at once. */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.jobs.close(SEMANTIC_MODEL_DELETION);
  }

  /** Goes on with the deletions nobody works on, one after the other. Never throws. */
  async resumeAbandoned(): Promise<void> {
    await this.jobs.sweep(SEMANTIC_MODEL_DELETION);
  }

  private async resume(id: string): Promise<boolean> {
    const claim = await this.store.takeOver(id);
    if (!claim) return false;
    this.logger.log(`Going on with the deletion of semantic model ${id}, whose process ended`);
    await this.launch(claim).done;
    return true;
  }

  private async release(job: ModelDeletionJob): Promise<void> {
    await this.store.release(job).catch((error) =>
      this.logger.warn(`Could not give back the deletion of semantic model ${job.id} (${errorKind(error)})`),
    );
  }

  // ─── Start and continue ───────────────────────────────────────────────────

  /**
   * Takes the model out of use, reads the answer while it is still there, then
   * deletes in the background. 404; 409 `SEMANTIC_MODEL_IN_USE`,
   * `RUN_IN_PROGRESS`, `SEMANTIC_MODEL_DELETING`: nothing is deleted.
   */
  async removeSemanticModel<T>(id: string, reader: OntologyReader, answer: () => Promise<T>): Promise<T> {
    return this.answerThenRun(await this.store.claim(id, reader.person.id, reader.person.id, reader), answer);
  }

  /** The same for a deletion that stopped: it goes on at its first step that is not done. */
  async continue<T>(id: string, userId: string, answer: () => Promise<T>): Promise<T> {
    return this.answerThenRun(await this.store.continue(id, userId), answer);
  }

  private async answerThenRun<T>(claim: ModelDeletionClaim, answer: () => Promise<T>): Promise<T> {
    try {
      return await answer();
    } finally {
      this.launch(claim);
    }
  }

  /**
   * Deletes and waits for the end (benchmark suites). Joins a deletion that
   * runs already, here or in another process, and goes on once with one that
   * had stopped. Does nothing when there is no such model. 503
   * `SEMANTIC_MODEL_DELETION_STOPPED` when it stops.
   */
  async removeSemanticModelAndWait(id: string, userId: string): Promise<void> {
    let claim = await this.store.claim(id, userId, null).catch((error) => {
      if (isSemanticModelDeleting(error) || error instanceof NotFoundException) return null;
      throw error;
    });
    for (let mayContinue = claim === null; ; ) {
      const running: JobRun<Outcome> | undefined = claim ? this.launch(claim) : this.jobs.held(SEMANTIC_MODEL_DELETION).get(id)?.run;
      claim = null;
      const outcome = await running?.done;
      if (outcome?.status === 'stopped') throw stoppedError(id, outcome.code);

      const row = await this.store.read(id);
      if (!row) return;
      if (row.status === 'stopped') {
        if (!mayContinue) throw stoppedError(id, row.errorCode);
        mayContinue = false;
        claim = await this.store.continue(id, userId).catch((error) => {
          // Somebody else continued it meanwhile, or it is gone
          if (codeOf(error) === DELETION_RUNNING || error instanceof NotFoundException) return null;
          throw error;
        });
      } else {
        if (this.closing) throw stoppedError(id, null);
        claim = await this.store.takeOver(id);
        if (!claim) await this.wait(POLL_MS);
      }
    }
  }

  // ─── The run ──────────────────────────────────────────────────────────────

  private launch(claim: ModelDeletionClaim): JobRun<Outcome> {
    return this.jobs.start(SEMANTIC_MODEL_DELETION, this.store.job(claim), (job) => this.execute(job));
  }

  /** Never rejects. */
  private async execute(job: ModelDeletionJob): Promise<Outcome> {
    let key: ModelDeletionStepKey = MODEL_DELETION_STEPS.definitions[0].key;
    try {
      for ({ key } of MODEL_DELETION_STEPS.definitions) {
        if (!isFinished(job.step(key))) await this.withRetries(job, key, () => this.runStep(job, key));
      }
      this.logger.log(`Semantic model ${job.id} deleted`);
      return { status: 'deleted' };
    } catch (error) {
      return this.stop(job, key, error);
    }
  }

  private async stop(job: ModelDeletionJob, key: ModelDeletionStepKey, error: unknown): Promise<Outcome> {
    try {
      if (error instanceof JobClaimLostError) throw error;
      const { code } = classify(error);
      this.logger.error(`Deletion of semantic model ${job.id} stopped at step ${key} (${code}, ${errorKind(error)})`);
      // When it cannot be written, the row stays `running` without a sign of life: a process goes on with it later
      await this.store.stop(job, key, code);
      return { status: 'stopped', code };
    } catch {
      this.logger.warn(`Deletion of semantic model ${job.id}: this process no longer holds it (step ${key})`);
      return { status: 'lost' };
    }
  }

  private withRetries<T>(job: ModelDeletionJob, key: ModelDeletionStepKey, work: () => Promise<T>): Promise<T> {
    return withRetries(
      {
        isPassing: (error) => classify(error).transient,
        done: () => job.step(key).done ?? 0,
        wait: (ms) => this.wait(ms),
        onRetry: (error) =>
          this.logger.warn(`Deletion of semantic model ${job.id}: step ${key} failed, another try follows (${errorKind(error)})`),
      },
      work,
    );
  }

  private async runStep(job: ModelDeletionJob, key: ModelDeletionStepKey): Promise<void> {
    // Before the count, so that a failure of it belongs to this step
    await job.stepStarted(key);
    const left = await countStepRows(this.prisma, key, job.id);
    const { total: known, done: reached } = job.step(key);
    // Of a step that goes on, the total stays, and `done` catches up with what was deleted after the last progress that was stored
    const total = known ?? left;
    let done = Math.max(reached ?? 0, total - left);
    job.update((steps) => steps.map((step) => (step.key === key ? { ...step, total, done } : step)));
    await deleteStepRows(this.prisma, key, job.id, {
      beforeBatch: () => job.prove(),
      onProgress: (count) => job.advance(key, (done += count)),
    });
    // The row of the model takes this step with it
    if (key === 'delete_model') return this.store.finish(job);
    await job.stepEnded(key, 'done');
  }
}

function classify(error: unknown): { code: StopCode; transient: boolean } {
  const { code, transient } = classifyDeletionError(error);
  return { code: code === 'database_error' ? code : 'internal', transient };
}

/** The body code of a refusal of the store. */
function codeOf(error: unknown): unknown {
  return error instanceof HttpException ? (error.getResponse() as { code?: unknown } | null)?.code : undefined;
}

function stoppedError(semanticModelId: string, errorCode: string | null): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: SEMANTIC_MODEL_DELETION_STOPPED,
    message: 'The deletion of the semantic model stopped before the end. It can be continued.',
    details: { semanticModelId, errorCode },
  });
}

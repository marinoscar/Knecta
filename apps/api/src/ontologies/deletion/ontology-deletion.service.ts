import {
  HttpException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JobClaimLostError } from '../../common/jobs/job-claim';
import { JobRecorder } from '../../common/jobs/job-recorder';
import { JobRunner, type HeldJob, type JobRun } from '../../common/jobs/job-runner';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { BusinessProjectionService } from '../business/business-projection.service';
import { GroundingService } from '../grounding/grounding.service';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../neo-ontology.service';
import { announceDeletion } from '../ontology-events';
import { ValueIndexService } from '../value-index/value-index.service';
import { classifyDeletionError, type DeletionErrorCode } from './deletion-error-code';
import { isOntologyDeleting } from './deletion-guard';
import {
  countChats,
  countGlossaryRows,
  countRestRows,
  deleteChats,
  deleteGlossaryRows,
  deleteRestRows,
  type DeleteHooks,
} from './deletion-rows';
import { advanceStep, countSteps, DELETION_STEP_KEYS, endStep, failStep, startStep, type DeletionStep, type DeletionStepKey } from './deletion-steps';
import { DELETION_RUNNING, OntologyDeletionStore, type DeletionClaim } from './ontology-deletion.store';

/** The job type of the deletions. */
const ONTOLOGY_DELETION = 'ontology_deletion';
/** Waits between the three tries of a step that failed for a passing reason. */
export const RETRY_WAITS_MS = [2_000, 8_000] as const;
/** How often `deleteAndWait` looks at a deletion another process runs. */
const POLL_MS = 1_000;

/** Body code of the 503 of `deleteAndWait` when the deletion stopped. */
export const ONTOLOGY_DELETION_STOPPED = 'ONTOLOGY_DELETION_STOPPED';

/** Nodes appeared while the graph was being deleted: a batch another process had already sent. Another try removes them. */
class GraphNotEmptyError extends Error {}

type Outcome = { status: 'deleted' | 'lost' } | { status: 'stopped'; code: DeletionErrorCode };

/** What the recorder stores of a deletion. */
interface DeletionState {
  status: 'running';
  steps: DeletionStep[];
}

/**
 * A claim while this process works on it: the recorder proves it before each
 * batch and stores the progress. The ends are the deletion's own, because its
 * row goes with the ontology.
 */
class Run extends JobRecorder<DeletionState> implements DeletionClaim {
  countedAlready = false;
  readonly ontologyId: string;
  readonly userId: string | null;

  constructor({ ontologyId, token, steps, userId }: DeletionClaim, store: OntologyDeletionStore) {
    super(
      { id: ontologyId, token },
      { status: 'running', steps },
      // `strict`: a write that failed is tried again as its step is, with growing waits
      { hold: (change) => store.hold(this, change?.steps), strict: true },
    );
    this.ontologyId = ontologyId;
    this.userId = userId;
  }

  get steps(): DeletionStep[] {
    return this.state.steps;
  }

  /** What was deleted is stored with the next batch. */
  change(steps: DeletionStep[]): void {
    this.state.steps = steps;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Deletes ontologies in the background (#747) and goes on with deletions that
 * stopped or whose process died (#748).
 *
 * The row of the ontology goes last, and only when a fresh count finds both
 * graphs empty: a failure never leaves nodes without an ontology. Before every
 * batch the worker proves that it still holds the deletion. Every step deletes
 * what is there now, so running one again is safe. Logs hold ids, step keys,
 * counts and error classes only.
 */
@Injectable()
export class OntologyDeletionService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OntologyDeletionService.name);
  /** Replaced in tests. */
  wait: (ms: number) => Promise<void> = sleep;
  private readonly jobs: JobRunner;
  private closing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: OntologyDeletionStore,
    private readonly neoOntology: NeoOntologyService,
    private readonly projection: BusinessProjectionService,
    private readonly joinPaths: JoinPathResolverService,
    @Optional() private readonly grounding?: GroundingService,
    @Optional() private readonly valueIndex?: ValueIndexService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner(host);
    this.jobs.register({
      name: ONTOLOGY_DELETION,
      noun: 'ontology deletions',
      findAbandoned: async () => (await this.store.findAbandoned()).map((id) => ({ id })),
      onAbandoned: 'resume',
      recover: ({ id }) => this.resume(id),
      release: (claims) => Promise.all((claims as Run[]).map((run) => this.release(run))),
      // Each one is logged when it goes on: a round ends with the last of them
      swept: () => undefined,
      mine: { permission: PERMISSIONS.ONTOLOGIES_READ, listMine: (query) => this.store.mine(query) },
    });
  }

  /** The deletions this process runs. */
  private get active(): ReadonlyMap<string, HeldJob> {
    return this.jobs.held(ONTOLOGY_DELETION);
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** The runner does this for every type of job; these three are for a service that stands alone. */
  onApplicationBootstrap(): void {
    this.jobs.onApplicationBootstrap();
  }

  /** Gives the running deletions back, so the next process takes them over at once. A batch under way ends; the next one is not started. */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.jobs.close(ONTOLOGY_DELETION);
  }

  /** Goes on with the deletions nobody works on, one after the other. Never throws. */
  async resumeAbandoned(): Promise<void> {
    await this.jobs.sweep(ONTOLOGY_DELETION);
  }

  private async resume(ontologyId: string): Promise<boolean> {
    const claim = await this.store.takeOver(ontologyId);
    if (!claim) return false;
    this.logger.log(`Going on with the deletion of ontology ${ontologyId}, whose process ended`);
    await this.launch(claim).done;
    return true;
  }

  private async release(run: Run): Promise<void> {
    await this.store.release(run).catch((error) =>
      this.logger.warn(`Could not give back the deletion of ontology ${run.ontologyId} (${errorKind(error)})`),
    );
  }

  // ─── Start and continue ───────────────────────────────────────────────────

  /** Claims the deletion, reads the answer while the ontology is still there, then deletes in the background. */
  async start<T>(ontologyId: string, userId: string, answer: () => Promise<T>): Promise<T> {
    return this.answerThenRun(await this.store.claim(ontologyId, userId), answer);
  }

  /** The same for a deletion that stopped: it goes on at its first step that is not done. */
  async continue<T>(ontologyId: string, userId: string, answer: () => Promise<T>): Promise<T> {
    return this.answerThenRun(await this.store.continue(ontologyId, userId), answer);
  }

  private async answerThenRun<T>(claim: DeletionClaim, answer: () => Promise<T>): Promise<T> {
    try {
      return await answer();
    } finally {
      this.launch(claim);
    }
  }

  /**
   * Deletes and waits for the end (benchmark suites, maintenance scripts).
   * Joins a deletion that runs already, here or in another process, and goes on
   * with one that had stopped. 503 `ONTOLOGY_DELETION_STOPPED` when it stops.
   */
  async deleteAndWait(ontologyId: string, userId: string): Promise<void> {
    let claim: DeletionClaim | null = null;
    try {
      claim = await this.store.claim(ontologyId, userId);
    } catch (error) {
      if (!isOntologyDeleting(error)) throw error;
    }
    for (let continued = claim !== null; ; ) {
      const running: JobRun<Outcome> | undefined = claim ? this.launch(claim) : this.active.get(ontologyId)?.run;
      claim = null;
      const outcome = await running?.done;
      if (outcome?.status === 'deleted') return;
      if (outcome?.status === 'stopped') throw stoppedError(ontologyId, outcome.code);

      const row = await this.store.read(ontologyId);
      if (!row) return;
      if (row.status === 'stopped') {
        if (continued) throw stoppedError(ontologyId, row.errorCode);
        continued = true;
        claim = await this.store.continue(ontologyId, userId).catch((error) => {
          if (codeOf(error) === DELETION_RUNNING) return null;
          throw error;
        });
      } else {
        if (this.closing) throw stoppedError(ontologyId, null);
        claim = await this.store.takeOver(ontologyId);
        if (!claim) await this.wait(POLL_MS);
      }
    }
  }

  // ─── The run ──────────────────────────────────────────────────────────────

  private launch(claim: DeletionClaim): JobRun<Outcome> {
    return this.jobs.start(ONTOLOGY_DELETION, new Run(claim, this.store), (run) => this.execute(run));
  }

  /** Never rejects. */
  private async execute(run: Run): Promise<Outcome> {
    const { ontologyId } = run;
    let key: DeletionStepKey = DELETION_STEP_KEYS[0];
    try {
      for (key of DELETION_STEP_KEYS) {
        if (run.steps.find((s) => s.key === key)!.state !== 'done') await this.withRetries(run, key, () => this.runStep(run, key));
      }
      this.logger.log(`Ontology ${ontologyId} deleted`);
      return { status: 'deleted' };
    } catch (error) {
      if (error instanceof JobClaimLostError) {
        this.logger.warn(`Deletion of ontology ${ontologyId}: this process no longer holds it (step ${key})`);
        return { status: 'lost' };
      }
      return this.stop(run, key, error);
    } finally {
      this.dropCaches(ontologyId);
    }
  }

  private async stop(run: Run, key: DeletionStepKey, error: unknown): Promise<Outcome> {
    const { code } = classify(error);
    this.logger.error(`Deletion of ontology ${run.ontologyId} stopped at step ${key} (${code}, ${errorKind(error)})`);
    run.change(failStep(run.steps, key, code));
    try {
      const marked = await this.withRetries(run, key, () => this.store.stop(run, key, code));
      return marked ? { status: 'stopped', code } : { status: 'lost' };
    } catch (stopError) {
      // It stays `running` without a sign of life: a process goes on with it later
      this.logger.error(`Could not record that the deletion of ontology ${run.ontologyId} stopped (${errorKind(stopError)})`);
      return { status: 'stopped', code };
    }
  }

  /**
   * Three tries for a passing failure, with growing waits. A try that deleted
   * something starts the count again: a long step may meet several of them.
   */
  private async withRetries<T>(run: Run, key: DeletionStepKey, work: () => Promise<T>): Promise<T> {
    const deleted = () => run.steps.find((s) => s.key === key)!.done;
    let failures = 0;
    for (;;) {
      const before = deleted();
      try {
        return await work();
      } catch (error) {
        if (error instanceof JobClaimLostError || !classify(error).transient) throw error;
        failures = deleted() > before ? 1 : failures + 1;
        if (failures > RETRY_WAITS_MS.length) throw error;
        this.logger.warn(`Deletion of ontology ${run.ontologyId}: step ${key} failed, another try follows (${errorKind(error)})`);
        await this.wait(RETRY_WAITS_MS[failures - 1]);
      }
    }
  }

  private async runStep(run: Run, key: DeletionStepKey): Promise<void> {
    const { ontologyId } = run;
    const hooks: DeleteHooks = {
      beforeBatch: () => run.prove(),
      onProgress: (count) => run.update((steps) => advanceStep(steps, key, count)),
    };
    run.change(startStep(run.steps, key));
    if (key !== 'take_out_of_use') await this.countOnce(run);
    await run.save();

    switch (key) {
      case 'take_out_of_use':
        await this.takeOutOfUse(ontologyId);
        break;
      case 'delete_graph':
        await this.deleteGraph(ontologyId, hooks);
        break;
      case 'delete_glossary':
        await this.deleteProjection(ontologyId, hooks);
        await deleteGlossaryRows(this.prisma, ontologyId, hooks);
        break;
      case 'delete_chats':
        await deleteChats(this.prisma, ontologyId, hooks);
        break;
      case 'delete_rest':
        await deleteRestRows(this.prisma, ontologyId, hooks);
        // A refresh or a build of another process may have sent a last batch since its step
        await this.deleteGraph(ontologyId, hooks);
        await this.deleteProjection(ontologyId, hooks);
        run.change(endStep(run.steps, key));
        if (!(await this.store.finish(run))) throw new JobClaimLostError();
        return;
    }
    run.change(endStep(run.steps, key));
    await run.save();
  }

  /** Nothing new starts since the claim; this ends what was running. */
  private async takeOutOfUse(ontologyId: string): Promise<void> {
    await this.valueIndex?.stop(ontologyId);
    // The Doctor cancels its live check-up
    await announceDeletion(this.events, ontologyId);
    await this.projection.whenIdle(ontologyId);
    this.dropCaches(ontologyId);
  }

  /** Every count comes before the first deletion, so the percentage does not jump back when a step begins. */
  private async countOnce(run: Run): Promise<void> {
    if (run.countedAlready) return;
    const { ontologyId } = run;
    const open = (key: DeletionStepKey) => run.steps.find((s) => s.key === key)!.state !== 'done';
    const remaining = {
      delete_graph: open('delete_graph') ? await this.neoOntology.countNodes(ontologyId) : 0,
      delete_glossary: open('delete_glossary')
        ? (await this.projection.countNodes(ontologyId)) + (await countGlossaryRows(this.prisma, ontologyId))
        : 0,
      delete_chats: open('delete_chats') ? await countChats(this.prisma, ontologyId) : 0,
      delete_rest: await countRestRows(this.prisma, ontologyId),
    };
    run.change(countSteps(run.steps, remaining));
    run.countedAlready = true;
  }

  /**
   * The fence first (#772): that waits for an open write of a build that lost
   * its claim, and refuses a later one, so the nodes deleted next are the last.
   */
  private async deleteGraph(ontologyId: string, hooks: DeleteHooks): Promise<void> {
    await hooks.beforeBatch();
    await this.neoOntology.fence.remove(ontologyId);
    await this.neoOntology.deleteGraph(ontologyId, hooks);
    if ((await this.neoOntology.countNodes(ontologyId)) > 0) throw new GraphNotEmptyError();
  }

  private async deleteProjection(ontologyId: string, hooks: DeleteHooks): Promise<void> {
    await this.projection.removeAll(ontologyId, hooks);
    if ((await this.projection.countNodes(ontologyId)) > 0) throw new GraphNotEmptyError();
  }

  private dropCaches(ontologyId: string): void {
    this.joinPaths.invalidate(ontologyId);
    this.grounding?.invalidate(ontologyId);
  }
}

const classify = (error: unknown): ReturnType<typeof classifyDeletionError> =>
  error instanceof GraphNotEmptyError ? { code: 'internal', transient: true } : classifyDeletionError(error);

/** The body code of a refusal of the store. */
function codeOf(error: unknown): unknown {
  return error instanceof HttpException ? (error.getResponse() as { code?: unknown } | null)?.code : undefined;
}

function stoppedError(ontologyId: string, errorCode: string | null): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: ONTOLOGY_DELETION_STOPPED,
    message: 'The deletion of the ontology stopped before the end. It can be continued.',
    details: { ontologyId, errorCode },
  });
}

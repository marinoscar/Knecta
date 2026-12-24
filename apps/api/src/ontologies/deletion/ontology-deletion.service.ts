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
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { BusinessProjectionService } from '../business/business-projection.service';
import { GroundingService } from '../grounding/grounding.service';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../neo-ontology.service';
import { announceDeletion } from '../ontology-events';
import { ValueIndexService } from '../value-index/value-index.service';
import { ABANDONED_CHECK_INTERVAL_MS, HEARTBEAT_INTERVAL_MS } from '../worker-claim';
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
import { advanceStep, countSteps, DELETION_STEP_KEYS, endStep, failStep, startStep, type DeletionStepKey } from './deletion-steps';
import { DELETION_RUNNING, OntologyDeletionStore, type DeletionClaim } from './ontology-deletion.store';

/** Progress is stored with a batch, at most this often. */
export const PROGRESS_INTERVAL_MS = 1_000;
/** Waits between the three tries of a step that failed for a passing reason. */
export const RETRY_WAITS_MS = [2_000, 8_000] as const;
/** How often `deleteAndWait` looks at a deletion another process runs. */
const POLL_MS = 1_000;

/** Body code of the 503 of `deleteAndWait` when the deletion stopped. */
export const ONTOLOGY_DELETION_STOPPED = 'ONTOLOGY_DELETION_STOPPED';

/** The deletion is another worker's now, or was given back: stop without marking anything. */
class ClaimLostError extends Error {}

/** Nodes appeared while the graph was being deleted: a batch another process had already sent. Another try removes them. */
class GraphNotEmptyError extends Error {}

type Outcome = { status: 'deleted' | 'lost' } | { status: 'stopped'; code: DeletionErrorCode };

/** A claim while this process works on it. */
interface Run extends DeletionClaim {
  countedAlready: boolean;
  savedAt: number;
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
  /** The deletions this process runs. The promises never reject. */
  private readonly active = new Map<string, { run: Run; done: Promise<Outcome> }>();
  private resumeTimer?: NodeJS.Timeout;
  private resuming = false;
  private closing = false;
  /** Replaced in tests. */
  wait: (ms: number) => Promise<void> = sleep;

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: OntologyDeletionStore,
    private readonly neoOntology: NeoOntologyService,
    private readonly projection: BusinessProjectionService,
    private readonly joinPaths: JoinPathResolverService,
    @Optional() private readonly grounding?: GroundingService,
    @Optional() private readonly valueIndex?: ValueIndexService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly host?: HttpAdapterHost,
  ) {}

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Goes on with abandoned deletions, now and every `ABANDONED_CHECK_INTERVAL_MS`: after
   * a quick restart the last sign of life is still recent, and another API
   * process can die while this one runs. Start-up does not wait for it. A
   * maintenance command, which has no server, resumes nothing.
   */
  onApplicationBootstrap(): void {
    if (this.host && !this.host.httpAdapter) return;
    void this.resumeAbandoned();
    this.resumeTimer = setInterval(() => void this.resumeAbandoned(), ABANDONED_CHECK_INTERVAL_MS);
    this.resumeTimer.unref();
  }

  /** Gives the running deletions back, so the next process takes them over at once. A batch under way ends; the next one is not started. A signal calls it too (`common/shutdown.ts`). */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    clearInterval(this.resumeTimer);
    await Promise.all(
      [...this.active.values()].map(({ run }) =>
        this.store.release(run).catch((error) =>
          this.logger.warn(`Could not give back the deletion of ontology ${run.ontologyId} (${errorKind(error)})`),
        ),
      ),
    );
  }

  /** One at a time. Never throws. */
  async resumeAbandoned(): Promise<void> {
    if (this.resuming || this.closing) return;
    this.resuming = true;
    try {
      for (const ontologyId of await this.store.findAbandoned()) {
        if (this.closing) return;
        if (this.active.has(ontologyId)) continue;
        const claim = await this.store.takeOver(ontologyId);
        if (!claim) continue;
        this.logger.log(`Going on with the deletion of ontology ${ontologyId}, whose process ended`);
        await this.launch(claim);
      }
    } catch (error) {
      this.logger.error(`Could not look for interrupted ontology deletions (${errorKind(error)})`);
    } finally {
      this.resuming = false;
    }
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
      void this.launch(claim);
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
      const running = claim ? this.launch(claim) : this.active.get(ontologyId)?.done;
      claim = null;
      const outcome = running && (await running);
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

  private launch(claim: DeletionClaim): Promise<Outcome> {
    const run: Run = { ...claim, countedAlready: false, savedAt: 0 };
    const done = this.execute(run).finally(() => {
      if (this.active.get(run.ontologyId)?.run === run) this.active.delete(run.ontologyId);
    });
    this.active.set(run.ontologyId, { run, done });
    return done;
  }

  /** Never rejects. */
  private async execute(run: Run): Promise<Outcome> {
    const { ontologyId } = run;
    // The proof before each batch finds a lost claim; this only says that the worker lives
    const heartbeat = setInterval(() => void this.store.hold(run).catch(() => undefined), HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();
    let key: DeletionStepKey = DELETION_STEP_KEYS[0];
    try {
      for (key of DELETION_STEP_KEYS) {
        if (run.steps.find((s) => s.key === key)!.state !== 'done') await this.withRetries(run, key, () => this.runStep(run, key));
      }
      this.logger.log(`Ontology ${ontologyId} deleted`);
      return { status: 'deleted' };
    } catch (error) {
      if (error instanceof ClaimLostError) {
        this.logger.warn(`Deletion of ontology ${ontologyId}: this process no longer holds it (step ${key})`);
        return { status: 'lost' };
      }
      return this.stop(run, key, error);
    } finally {
      clearInterval(heartbeat);
      this.dropCaches(ontologyId);
    }
  }

  private async stop(run: Run, key: DeletionStepKey, error: unknown): Promise<Outcome> {
    const { code } = classify(error);
    this.logger.error(`Deletion of ontology ${run.ontologyId} stopped at step ${key} (${code}, ${errorKind(error)})`);
    run.steps = failStep(run.steps, key, code);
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
        if (error instanceof ClaimLostError || !classify(error).transient) throw error;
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
      beforeBatch: () => this.prove(run),
      onProgress: (count) => {
        run.steps = advanceStep(run.steps, key, count);
      },
    };
    run.steps = startStep(run.steps, key);
    if (key !== 'take_out_of_use') await this.countOnce(run);
    await this.save(run);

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
        run.steps = endStep(run.steps, key);
        if (!(await this.store.finish(run))) throw new ClaimLostError();
        return;
    }
    run.steps = endStep(run.steps, key);
    await this.save(run);
  }

  /** Nothing new starts since the claim; this ends what was running. */
  private async takeOutOfUse(ontologyId: string): Promise<void> {
    this.valueIndex?.stop(ontologyId);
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
    run.steps = countSteps(run.steps, remaining);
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

  /** Proof of the claim before a batch, with the progress when the last one stored is old enough. */
  private async prove(run: Run): Promise<void> {
    if (Date.now() - run.savedAt >= PROGRESS_INTERVAL_MS) return this.save(run);
    if (!(await this.store.hold(run))) throw new ClaimLostError();
  }

  private async save(run: Run): Promise<void> {
    if (!(await this.store.hold(run, run.steps))) throw new ClaimLostError();
    run.savedAt = Date.now();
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

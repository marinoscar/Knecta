import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import { ABANDONED_CHECK_INTERVAL_MS, abandoned, CLAIM_STALE_MS } from '../worker-claim';
import { errorClass } from './build-error-code';
import {
  CREATION_INTERRUPTED_MESSAGE,
  initialSteps,
  interruptedBuild,
  isFinished,
  parseSteps,
  retrySteps,
  type BuildKind,
  type BuildReport,
  type BuildStepKey,
} from './build-steps';
import { BuildClaimLostError, OntologyBuildRecorder, type AlongsideWrite, type BuildSnapshot } from './ontology-build-recorder';

/** Body code of the 409 that refuses to delete, rebuild or retry an ontology while a build of it runs. */
export const ONTOLOGY_BUILDING = 'ONTOLOGY_BUILDING';

/** Body code of the 409 of a retry when no step of the last build failed. */
export const NOTHING_TO_RETRY = 'NOTHING_TO_RETRY';

/** A build the caller may run: nobody else can start one, or delete the ontology, until it ends. */
export interface BuildClaim {
  recorder: OntologyBuildRecorder;
  /** The step it starts from. `load_graph`: a full build, and the ontology is `creating`; otherwise it stays `ready`. */
  from: BuildStepKey;
}

/** Message of the 409 that refuses a deletion. */
export const ONTOLOGY_BUILDING_MESSAGE =
  'The ontology is still being built. Wait until the build ends, then delete it.';

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

const INTERRUPTED = { status: 'failed' as const, errorMessage: CREATION_INTERRUPTED_MESSAGE };

/** Longer than the defaults: a build of another ontology can keep the database busy. */
const CLAIM_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

interface ClaimState {
  status: string;
  build: { kind: BuildKind; status: string; steps: unknown; report: unknown } | null;
}

/**
 * Whether a build of the ontology runs. A creation, a rebuild and a full retry
 * keep it `creating` until they end, together with their row; only a retry of
 * the later steps runs on a `ready` one. So any other `running` row beside
 * another status is a build whose last write was lost, and it blocks nothing.
 */
export const isRunning = ({ status, build }: { status: string; build: { kind: BuildKind; status: string } | null }): boolean =>
  status === 'creating' || (build?.status === 'running' && build.kind === 'retry');

const newBuild = (ontologyId: string, kind: BuildKind, userId: string | null | undefined): BuildSnapshot => ({
  ontologyId,
  claimToken: randomUUID(),
  kind,
  status: 'running',
  steps: initialSteps(),
  report: null,
  startedByUserId: userId ?? null,
  startedAt: new Date(),
  finishedAt: null,
});

/** The columns of a build's row; each write is a sign of life too. */
const toRow = ({ ontologyId: _, steps, report, ...columns }: BuildSnapshot) => ({
  ...columns,
  steps: asJson(steps),
  report: report === null ? Prisma.DbNull : asJson(report),
  heartbeatAt: new Date(),
});

/**
 * The progress of ontology builds, one row of `ontology_builds` per ontology
 * (OB.4, #694). A build never fails because its progress could not be
 * written. Logs hold ids and error classes only.
 *
 * It also decides who may build (#696): a rebuild, a retry and a deletion each
 * claim the ontology in a transaction that holds the lock of its row, so one of
 * several requests wins, also when they reach different API processes. The
 * winner holds the build by a token in its row and a sign of life (#772): every
 * write is conditional on the token, and any API process ends a build without
 * a recent sign of life.
 */
@Injectable()
export class OntologyBuildService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OntologyBuildService.name);
  /** The builds this process runs: the claim token by ontology. */
  private readonly active = new Map<string, string>();
  private sweepTimer?: NodeJS.Timeout;
  private sweeping = false;
  private closing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly host?: HttpAdapterHost,
  ) {}

  /**
   * The first build of an ontology. `row` is written together with the
   * ontology, so none is `creating` without a build; `start` then records it.
   */
  creation(userId: string | null | undefined) {
    const build = newBuild('', 'create', userId);
    return { row: toRow(build), start: (ontologyId: string) => this.record({ ...build, ontologyId }) };
  }

  /** Claims an ontology for a rebuild. 404 when it is gone, 409 `ONTOLOGY_BUILDING` while a build of it runs. */
  async claimRebuild(ontologyId: string, userId: string): Promise<BuildClaim> {
    const snapshot = newBuild(ontologyId, 'rebuild', userId);
    await this.whileIdle(ontologyId, 'Ontology graph is already being built', (tx) => this.startFull(tx, snapshot));
    return { recorder: this.record(snapshot), from: 'load_graph' };
  }

  /**
   * Claims an ontology for a retry of its last build. 409 `ONTOLOGY_BUILDING`
   * while a build runs, `NOTHING_TO_RETRY` when no step failed.
   *
   * A `ready` ontology continues from its first failed step and stays `ready`.
   * One that is `failed` starts again from step 1, also when that step was done
   * and a restart cut a later one short: its row never got the counts and the
   * model hash of that graph, so nothing says which model it was built from.
   */
  async claimRetry(ontologyId: string, userId: string): Promise<BuildClaim> {
    const snapshot = newBuild(ontologyId, 'retry', userId);
    const from = await this.whileIdle(ontologyId, 'A build of this ontology is already running', async (tx, { status, build }) => {
      // `running` here is a build whose last write was lost (see `isRunning`).
      const stored = parseSteps(build?.steps);
      const steps = build?.status === 'running' ? interruptedBuild(status, stored).steps : stored;
      if (status !== 'ready' || (build && steps[0].state !== 'done')) {
        await this.startFull(tx, snapshot);
        return 'load_graph';
      }
      if (!build || steps.every(isFinished)) {
        throw new ConflictException({ code: NOTHING_TO_RETRY, message: 'No step of the last build failed: there is nothing to retry' });
      }
      snapshot.steps = retrySteps(steps);
      // What the rebuild reported still holds, and the person may not have seen it.
      snapshot.report = (build.report as BuildReport | null) ?? null;
      await this.claimRow(tx, snapshot);
      return snapshot.steps.find((step) => !isFinished(step))!.key;
    });
    return { recorder: this.record(snapshot), from };
  }

  /**
   * Claims an ontology for its deletion (#747), by the status `deleting`: 409
   * `ONTOLOGY_BUILDING` while a build runs, and no build can start afterwards.
   * `record` writes the deletion in the same transaction.
   */
  async claimDeletion(ontologyId: string, record: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    await this.whileIdle(ontologyId, ONTOLOGY_BUILDING_MESSAGE, async (tx) => {
      await tx.ontology.updateMany({ where: { id: ontologyId }, data: { status: 'deleting', errorMessage: null } });
      await record(tx);
    });
  }

  // ─── Abandoned builds ─────────────────────────────────────────────────────

  /**
   * Ends builds whose process died, now and every `ABANDONED_CHECK_INTERVAL_MS`:
   * after a crash the last sign of life is still recent, and another API
   * process can die while this one runs. Start-up does not wait for it. A
   * maintenance command, which has no server, ends nothing.
   */
  onApplicationBootstrap(): void {
    if (this.host && !this.host.httpAdapter) return;
    void this.sweepAbandoned();
    this.sweepTimer = setInterval(() => void this.sweepAbandoned(), ABANDONED_CHECK_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  /**
   * Gives the running builds back, so the next process ends them at once. This
   * one then finds its claims lost and stops before the next batch. A signal
   * calls it too (`common/shutdown.ts`).
   */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    clearInterval(this.sweepTimer);
    const claims = [...this.active].map(([ontologyId, claimToken]) => ({ ontologyId, claimToken }));
    if (claims.length === 0) return;
    try {
      await this.prisma.ontologyBuild.updateMany({ where: { status: 'running', OR: claims }, data: { claimToken: null } });
    } catch (error) {
      this.logger.warn(`Could not give back ${claims.length} ontology builds (${errorClass(error)})`);
    }
  }

  /**
   * Ends the builds nobody works on, and fails the ontologies they leave
   * `creating`, so a person can try the build again or delete the ontology.
   * Those this process runs are left alone. One at a time. Never throws.
   */
  async sweepAbandoned(): Promise<void> {
    if (this.sweeping || this.closing) return;
    this.sweeping = true;
    try {
      const rows = (await this.prisma.ontologyBuild.findMany({ where: abandoned(), select: { ontologyId: true } })) ?? [];
      const ended: string[] = [];
      for (const { ontologyId } of rows) {
        if (!this.active.has(ontologyId) && (await this.endAbandoned(ontologyId))) ended.push(ontologyId);
      }
      if (ended.length > 0) {
        this.logger.warn(`Ended ${ended.length} ontology builds interrupted by an API restart (${ended.join(', ')})`);
      }
      await this.failWithoutBuild();
    } catch (error) {
      this.logger.error(`Could not check for interrupted ontology builds (${errorClass(error)})`);
    } finally {
      this.sweeping = false;
    }
  }

  /** False when another process was faster, or the build gave a sign of life. */
  private async endAbandoned(ontologyId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lockOntology(tx, ontologyId);
      const row = await tx.ontologyBuild.findFirst({ where: { ontologyId, ...abandoned() }, select: { steps: true } });
      if (!current || !row) return false;
      const wasCreating = current.status === 'creating';
      const { status, steps } = interruptedBuild(wasCreating ? 'failed' : current.status, parseSteps(row.steps));
      // The condition again: its process can have written since. Without the token, that process finds its claim lost
      const { count } = await tx.ontologyBuild.updateMany({
        where: { ontologyId, ...abandoned() },
        data: { status, steps: asJson(steps), finishedAt: new Date(), claimToken: null },
      });
      if (count > 0 && wasCreating) await tx.ontology.updateMany({ where: { id: ontologyId }, data: INTERRUPTED });
      return count > 0;
    }, CLAIM_TX_OPTIONS);
  }

  /** An ontology `creating` beside no running build: an older version wrote it, and nothing will finish it. */
  private async failWithoutBuild(): Promise<void> {
    const where = {
      status: 'creating' as const,
      updatedAt: { lt: new Date(Date.now() - CLAIM_STALE_MS) },
      OR: [{ build: null }, { build: { status: { not: 'running' as const } } }],
    };
    const ids = ((await this.prisma.ontology.findMany({ where, select: { id: true } })) ?? []).map((row) => row.id);
    if (ids.length === 0) return;
    const { count } = await this.prisma.ontology.updateMany({ where: { ...where, id: { in: ids } }, data: INTERRUPTED });
    this.logger.warn(`Marked ${count} ontologies failed that no build was working on (${ids.join(', ')})`);
  }

  // ─── Writes of a build ────────────────────────────────────────────────────

  private record(snapshot: BuildSnapshot): OntologyBuildRecorder {
    const { ontologyId, claimToken } = snapshot;
    this.active.set(ontologyId, claimToken);
    const hold = async (client: Prisma.TransactionClient, next?: BuildSnapshot) => {
      const { count } = await client.ontologyBuild.updateMany({
        where: { ontologyId, claimToken, status: 'running' },
        data: next ? toRow(next) : { heartbeatAt: new Date() },
      });
      return count > 0;
    };
    return new OntologyBuildRecorder(snapshot, {
      hold: (next) => hold(this.prisma, next),
      holdIn: (tx) => hold(tx),
      end: (next, alongside) => this.end(ontologyId, claimToken, next, alongside),
      onWriteError: (error) =>
        this.logger.warn(`Could not record the build progress of ontology ${ontologyId} (${errorClass(error)})`),
      onClosed: () => {
        // A newer build of this process may stand there
        if (this.active.get(ontologyId) === claimToken) this.active.delete(ontologyId);
      },
    });
  }

  /**
   * The token alone is the condition, not the status: it stays in the row this
   * worker ended, so a repeated write whose first commit was not confirmed
   * writes the same again. Whoever takes a build away replaces or clears it.
   */
  private async end<T>(
    ontologyId: string,
    claimToken: string,
    snapshot: BuildSnapshot | null,
    alongside?: AlongsideWrite<T>,
  ): Promise<T | undefined> {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lockOntology(tx, ontologyId);
      if (!current || current.status === 'deleting') throw new BuildClaimLostError();
      const { count } = await tx.ontologyBuild.updateMany({
        where: { ontologyId, claimToken },
        data: snapshot ? toRow(snapshot) : { heartbeatAt: new Date() },
      });
      if (count === 0) throw new BuildClaimLostError();
      return alongside?.(tx);
    }, CLAIM_TX_OPTIONS);
  }

  /** The claim of a build: replaces the row of the one before. */
  private async claimRow(tx: Prisma.TransactionClient, snapshot: BuildSnapshot): Promise<void> {
    const { ontologyId } = snapshot;
    const data = toRow(snapshot);
    await tx.ontologyBuild.upsert({ where: { ontologyId }, create: { ontologyId, ...data }, update: data });
  }

  /**
   * Locks the ontology until the transaction ends, and reads it as the last
   * one left it. Every claim and every end of a build locks it first.
   * NO KEY UPDATE, the lock of an ordinary update: a business write in
   * progress, which holds KEY SHARE, does not block it.
   */
  private async lockOntology(tx: Prisma.TransactionClient, ontologyId: string) {
    await tx.$executeRaw`SELECT 1 FROM ontologies WHERE id = ${ontologyId}::uuid FOR NO KEY UPDATE`;
    return tx.ontology.findUnique({
      where: { id: ontologyId },
      select: { status: true, build: { select: { kind: true, status: true, steps: true, report: true } } },
    });
  }

  /**
   * Runs `claim` while it holds the lock of the ontology's row, and only when
   * no build of it runs and it is not being deleted: a second claim waits for the first to commit, then
   * reads what it wrote.
   */
  private async whileIdle<T>(
    ontologyId: string,
    busyMessage: string,
    claim: (tx: Prisma.TransactionClient, current: ClaimState) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lockOntology(tx, ontologyId);
      if (!current) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
      assertNotDeleting(current);
      if (isRunning(current)) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: busyMessage });
      return claim(tx, current);
    }, CLAIM_TX_OPTIONS);
  }

  private async startFull(tx: Prisma.TransactionClient, snapshot: BuildSnapshot): Promise<void> {
    await this.setCreating(tx, snapshot.ontologyId);
    await this.claimRow(tx, snapshot);
  }

  private async setCreating(tx: Prisma.TransactionClient, ontologyId: string): Promise<void> {
    await tx.ontology.updateMany({ where: { id: ontologyId }, data: { status: 'creating', errorMessage: null } });
  }
}

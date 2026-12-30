import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { itemNotFound } from '../../access/access-items';
import { rowHooks } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { JOB_STARTER_SELECT, type JobStarter } from '../../common/jobs/job-steps';
import { LIVE_FIRST, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import { bumpGraphVersion } from '../graph-version';
import { holdModelUnlessDeleting } from '../../semantic-models/deletion/model-deletion-guard';
import { assertHasNoSemanticModel } from '../no-semantic-model';
import { abandoned, CLAIM_STALE_MS } from '../worker-claim';
import { errorClass } from './build-error-code';
import {
  buildProgressView,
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
import { BuildClaimLostError, OntologyBuildRecorder, type BuildSnapshot } from './ontology-build-recorder';

/** The job type of the builds. */
export const ONTOLOGY_BUILD = 'ontology_build';

/** Body code of the 409 that refuses to delete, rebuild or retry an ontology while a build of it runs. */
export const ONTOLOGY_BUILDING = 'ONTOLOGY_BUILDING';

/** Body code of the 409 of a retry when no step of the last build failed. */
export const NOTHING_TO_RETRY = 'NOTHING_TO_RETRY';

/** A build the caller may run: nobody else can start one, or delete the ontology, until it ends. */
export interface BuildClaim {
  recorder: OntologyBuildRecorder;
  /** The step it starts from. `load_graph`: a full build, and the ontology is `creating`; otherwise it stays `ready`. */
  from: BuildStepKey;
  /** Who asked for it, for the answer of the request. */
  startedByUser: JobStarter | null;
}

/** The runner of a service without the build table: its builds are not recorded, so none is ever abandoned. */
export function unrecordedJobs(): JobRunner {
  const jobs = new JobRunner();
  jobs.register({
    name: ONTOLOGY_BUILD,
    noun: 'ontology builds',
    findAbandoned: async () => [],
    onAbandoned: 'interrupt',
    recover: async () => false,
    release: async () => undefined,
  });
  return jobs;
}

const BUILD_RUNNING_MESSAGE = 'A build of this ontology is already running';

/** Message of the 409 that refuses a deletion. */
export const ONTOLOGY_BUILDING_MESSAGE =
  'The ontology is still being built. Wait until the build ends, then delete it.';

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

const INTERRUPTED = { status: 'failed' as const, errorMessage: CREATION_INTERRUPTED_MESSAGE };

/** Longer than the defaults: a build of another ontology can keep the database busy. */
const CLAIM_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

interface ClaimState {
  status: string;
  semanticModelId: string | null;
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
  readonly jobs: JobRunner;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() host?: HttpAdapterHost,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner(host);
    this.jobs.register({
      name: ONTOLOGY_BUILD,
      noun: 'ontology builds',
      findAbandoned: async () => {
        const rows = await this.prisma.ontologyBuild.findMany({ where: abandoned(), select: { ontologyId: true } });
        return (rows ?? []).map(({ ontologyId }) => ({ id: ontologyId }));
      },
      onAbandoned: 'interrupt',
      recover: ({ id }) => this.endAbandoned(id),
      release: (claims) =>
        this.prisma.ontologyBuild.updateMany({
          where: { status: 'running', OR: claims.map(({ id, token }) => ({ ontologyId: id, claimToken: token })) },
          data: { claimToken: null },
        }),
      swept: async (ended) => {
        if (ended.length > 0) {
          this.logger.warn(`Ended ${ended.length} ontology builds interrupted by an API restart (${ended.map(({ id }) => id).join(', ')})`);
        }
        await this.failWithoutBuild();
      },
      mine: { permission: PERMISSIONS.ONTOLOGIES_READ, listMine: (query) => this.mine(query) },
    });
  }

  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.ontologyBuild.findMany({
      where: { startedByUserId: userId, OR: [{ status: 'running' }, { finishedAt: { gte: since } }] },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: {
        ontologyId: true,
        kind: true,
        status: true,
        steps: true,
        startedAt: true,
        finishedAt: true,
        updatedAt: true,
        startedByUser: JOB_STARTER_SELECT,
        ontology: { select: { name: true, status: true } },
      },
    });
    return rows.map(({ ontologyId: id, ontology, ...row }) => ({
      id,
      subject: { kind: 'ontology', id, name: ontology.name },
      progress: buildProgressView(row, ontology.status),
      href: `/ontologies/${id}`,
    }));
  }

  /**
   * The first build of an ontology. `row` is written together with the
   * ontology, so none is `creating` without a build; `start` then records it.
   */
  creation(userId: string | null | undefined) {
    const build = newBuild('', 'create', userId);
    return { row: toRow(build), start: (ontologyId: string) => this.record({ ...build, ontologyId }) };
  }

  /** Claims an ontology for a rebuild. 404 when it is gone, 409 `ONTOLOGY_BUILDING` while a build of it runs. */
  async claimRebuild(ontologyId: string, userId: string | null): Promise<BuildClaim> {
    const snapshot = newBuild(ontologyId, 'rebuild', userId);
    const startedByUser = await this.whileIdle(ontologyId, 'Ontology graph is already being built', (tx) =>
      this.startFull(tx, snapshot),
    );
    return { recorder: this.record(snapshot), from: 'load_graph', startedByUser };
  }

  /**
   * Claims an ontology for the first build of a semantic model that `write`
   * connects to it (BF.9, #1236). `write` runs a transaction and calls `claim`
   * last in it, again when it tries again: the model is set, the ontology is
   * `creating` and the build has its row, or nothing is changed. 409
   * `ONTOLOGY_HAS_SEMANTIC_MODEL` when another request was faster.
   */
  async claimConnection(
    ontologyId: string,
    semanticModelId: string,
    userId: string,
    write: (claim: (tx: Prisma.TransactionClient) => Promise<void>) => Promise<unknown>,
  ): Promise<BuildClaim> {
    let claimed: { snapshot: BuildSnapshot; startedByUser: JobStarter | null } | undefined;
    await write(async (tx) => {
      const snapshot = newBuild(ontologyId, 'rebuild', userId);
      const startedByUser = await this.idleIn(tx, ontologyId, BUILD_RUNNING_MESSAGE, async (_tx, current) => {
        assertHasNoSemanticModel(current);
        await holdModelUnlessDeleting(tx, semanticModelId);
        await tx.ontology.updateMany({ where: { id: ontologyId }, data: { semanticModelId } });
        return this.startFull(tx, snapshot);
      });
      claimed = { snapshot, startedByUser };
    });
    if (!claimed) throw new Error('The connection was written without its build');
    return { recorder: this.record(claimed.snapshot), from: 'load_graph', startedByUser: claimed.startedByUser };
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
  async claimRetry(ontologyId: string, userId: string | null): Promise<BuildClaim> {
    const snapshot = newBuild(ontologyId, 'retry', userId);
    const claim = await this.whileIdle(ontologyId, BUILD_RUNNING_MESSAGE, async (tx, { status, build }) => {
      // `running` here is a build whose last write was lost (see `isRunning`).
      const stored = parseSteps(build?.steps);
      const steps = build?.status === 'running' ? interruptedBuild(status, stored).steps : stored;
      if (status !== 'ready' || (build && steps[0].state !== 'done')) {
        return { from: 'load_graph' as const, startedByUser: await this.startFull(tx, snapshot) };
      }
      if (!build || steps.every(isFinished)) {
        throw new ConflictException({ code: NOTHING_TO_RETRY, message: 'No step of the last build failed: there is nothing to retry' });
      }
      snapshot.steps = retrySteps(steps);
      // What the rebuild reported still holds, and the person may not have seen it.
      snapshot.report = (build.report as BuildReport | null) ?? null;
      const startedByUser = await this.claimRow(tx, snapshot);
      return { from: snapshot.steps.find((step) => !isFinished(step))!.key, startedByUser };
    });
    return { recorder: this.record(snapshot), ...claim };
  }

  /**
   * Claims an ontology for its deletion (#747), by the status `deleting`: 409
   * `ONTOLOGY_BUILDING` while a build runs, and no build can start afterwards.
   * `record` writes the deletion in the same transaction.
   */
  async claimDeletion(ontologyId: string, record: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    await this.whileIdle(ontologyId, ONTOLOGY_BUILDING_MESSAGE, async (tx) => {
      await tx.ontology.updateMany({ where: { id: ontologyId }, data: { status: 'deleting', errorMessage: null } });
      await bumpGraphVersion(tx, ontologyId);
      await record(tx);
    });
  }

  // ─── Abandoned builds ─────────────────────────────────────────────────────

  /** The runner does this for every type of job; these three are for a service that stands alone. */
  onApplicationBootstrap(): void {
    this.jobs.onApplicationBootstrap();
  }

  /** Gives the running builds back. This process then finds its claims lost and stops before the next batch. */
  async onModuleDestroy(): Promise<void> {
    await this.jobs.close(ONTOLOGY_BUILD);
  }

  /**
   * Ends the builds nobody works on, and fails the ontologies they leave
   * `creating`, so a person can try the build again or delete the ontology.
   * Those this process runs are left alone. One at a time. Never throws.
   */
  async sweepAbandoned(): Promise<void> {
    await this.jobs.sweep(ONTOLOGY_BUILD);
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
      // Its process may have written part of the graph, or vectors of a later step
      if (count > 0) await bumpGraphVersion(tx, ontologyId);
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
    for (const id of ids) await bumpGraphVersion(this.prisma, id);
    this.logger.warn(`Marked ${count} ontologies failed that no build was working on (${ids.join(', ')})`);
  }

  // ─── Writes of a build ────────────────────────────────────────────────────

  private record(snapshot: BuildSnapshot): OntologyBuildRecorder {
    const { ontologyId, claimToken } = snapshot;
    const recorder = new OntologyBuildRecorder(snapshot, {
      ...rowHooks<BuildSnapshot, ReturnType<typeof toRow>>({
        prisma: this.prisma,
        token: claimToken,
        update: (client, where, data) => client.ontologyBuild.updateMany({ where: { ontologyId, ...where }, data }),
        toRow,
        lock: async (tx) => {
          const current = await this.lockOntology(tx, ontologyId);
          if (!current || current.status === 'deleting') throw new BuildClaimLostError();
        },
        transaction: CLAIM_TX_OPTIONS,
      }),
      onWriteError: (error) =>
        this.logger.warn(`Could not record the build progress of ontology ${ontologyId} (${errorClass(error)})`),
    });
    this.jobs.hold(ONTOLOGY_BUILD, recorder);
    return recorder;
  }

  /** The claim of a build: replaces the row of the one before. */
  private async claimRow(tx: Prisma.TransactionClient, snapshot: BuildSnapshot): Promise<JobStarter | null> {
    const { ontologyId } = snapshot;
    const data = toRow(snapshot);
    const row = await tx.ontologyBuild.upsert({
      where: { ontologyId },
      create: { ontologyId, ...data },
      update: data,
      include: { startedByUser: JOB_STARTER_SELECT },
    });
    return row?.startedByUser ?? null;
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
      select: { status: true, semanticModelId: true, build: { select: { kind: true, status: true, steps: true, report: true } } },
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
    return this.prisma.$transaction((tx) => this.idleIn(tx, ontologyId, busyMessage, claim), CLAIM_TX_OPTIONS);
  }

  /** `whileIdle` in a transaction of the caller. */
  private async idleIn<T>(
    tx: Prisma.TransactionClient,
    ontologyId: string,
    busyMessage: string,
    claim: (tx: Prisma.TransactionClient, current: ClaimState) => Promise<T>,
  ): Promise<T> {
    const current = await this.lockOntology(tx, ontologyId);
    if (!current) throw itemNotFound('ontology', ontologyId);
    assertNotDeleting(current);
    if (isRunning(current)) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: busyMessage });
    return claim(tx, current);
  }

  private async startFull(tx: Prisma.TransactionClient, snapshot: BuildSnapshot): Promise<JobStarter | null> {
    await this.setCreating(tx, snapshot.ontologyId);
    return this.claimRow(tx, snapshot);
  }

  private async setCreating(tx: Prisma.TransactionClient, ontologyId: string): Promise<void> {
    await tx.ontology.updateMany({ where: { id: ontologyId }, data: { status: 'creating', errorMessage: null } });
  }
}

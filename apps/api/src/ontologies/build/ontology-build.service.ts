import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import { errorClass } from './build-error-code';
import {
  initialSteps,
  interruptedBuild,
  isFinished,
  parseSteps,
  retrySteps,
  type BuildKind,
  type BuildReport,
  type BuildStepKey,
} from './build-steps';
import { OntologyBuildRecorder, type AlongsideWrite, type BuildSnapshot } from './ontology-build-recorder';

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
  kind,
  status: 'running',
  steps: initialSteps(),
  report: null,
  startedByUserId: userId ?? null,
  startedAt: new Date(),
  finishedAt: null,
});

/**
 * The progress of ontology builds, one row of `ontology_builds` per ontology
 * (OB.4, #694). Recording never throws: a build never fails because its
 * progress could not be written. Logs hold ids and error classes only.
 *
 * It also decides who may build (#696): a rebuild, a retry and a deletion each
 * claim the ontology in a transaction that holds the lock of its row, so one of
 * several requests wins, also when they reach different API processes.
 */
@Injectable()
export class OntologyBuildService {
  private readonly logger = new Logger(OntologyBuildService.name);
  /** Ontologies whose build this process is recording. */
  private readonly active = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** Starts recording the first build of an ontology just created in `creating`: nobody else can claim it. */
  async start(ontologyId: string, userId: string | null | undefined): Promise<OntologyBuildRecorder> {
    const recorder = this.record(newBuild(ontologyId, 'create', userId));
    await recorder.save();
    return recorder;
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
      await this.save(tx, snapshot);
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

  /**
   * Start-up sweep: a build lives in the API process, so one that is still
   * `running` when the API starts was cut short. Runs after the sweep of the
   * ontologies, which turns `creating` into `failed`; an ontology that is
   * still `creating` because that sweep could not write is treated the same.
   * `runningHere` are the ontologies this process is building.
   */
  async sweepInterrupted(runningHere: ReadonlySet<string> = new Set()): Promise<void> {
    try {
      const rows =
        (await this.prisma.ontologyBuild.findMany({
          where: { status: 'running' },
          select: { ontologyId: true, steps: true, ontology: { select: { status: true } } },
        })) ?? [];
      const swept: string[] = [];
      for (const row of rows) {
        if (runningHere.has(row.ontologyId) || this.active.has(row.ontologyId)) continue;
        const { status, steps } = interruptedBuild(row.ontology.status, parseSteps(row.steps));
        const { count } = await this.prisma.ontologyBuild.updateMany({
          where: { ontologyId: row.ontologyId, status: 'running' },
          data: { status, steps: asJson(steps), finishedAt: new Date() },
        });
        if (count > 0) swept.push(row.ontologyId);
      }
      if (swept.length > 0) {
        this.logger.warn(`Ended ${swept.length} ontology builds interrupted by an API restart (${swept.join(', ')})`);
      }
    } catch (error) {
      this.logger.error(`Could not check for interrupted ontology builds at start-up (${errorClass(error)})`);
    }
  }

  private record(snapshot: BuildSnapshot): OntologyBuildRecorder {
    const { ontologyId } = snapshot;
    this.active.add(ontologyId);
    return new OntologyBuildRecorder(snapshot, {
      write: (next, alongside) => this.write(next, alongside),
      onWriteError: (error) =>
        this.logger.warn(`Could not record the build progress of ontology ${ontologyId} (${errorClass(error)})`),
      onFinished: () => this.active.delete(ontologyId),
    });
  }

  private async write<T>(snapshot: BuildSnapshot, alongside?: AlongsideWrite<T>): Promise<T | undefined> {
    const row = this.save(this.prisma, snapshot);
    if (alongside) return (await this.prisma.$transaction([alongside(), row]))[0];
    await row;
    return undefined;
  }

  private save(client: Prisma.TransactionClient, { ontologyId, steps, report, ...columns }: BuildSnapshot) {
    const data = { ...columns, steps: asJson(steps), report: report === null ? Prisma.DbNull : asJson(report) };
    return client.ontologyBuild.upsert({ where: { ontologyId }, create: { ontologyId, ...data }, update: data });
  }

  /**
   * Runs `claim` while it holds the lock of the ontology's row, and only when
   * no build of it runs and it is not being deleted: a second claim waits for the first to commit, then
   * reads what it wrote. Every claim locks the ontology first.
   */
  private async whileIdle<T>(
    ontologyId: string,
    busyMessage: string,
    claim: (tx: Prisma.TransactionClient, current: ClaimState) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      // NO KEY UPDATE, the lock of an ordinary update: a business write in progress, which holds KEY SHARE, does not block it.
      await tx.$executeRaw`SELECT 1 FROM ontologies WHERE id = ${ontologyId}::uuid FOR NO KEY UPDATE`;
      const current = await tx.ontology.findUnique({
        where: { id: ontologyId },
        select: { status: true, build: { select: { kind: true, status: true, steps: true, report: true } } },
      });
      if (!current) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
      assertNotDeleting(current);
      if (isRunning(current)) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: busyMessage });
      return claim(tx, current);
    }, CLAIM_TX_OPTIONS);
  }

  private async startFull(tx: Prisma.TransactionClient, snapshot: BuildSnapshot): Promise<void> {
    await this.setCreating(tx, snapshot.ontologyId);
    await this.save(tx, snapshot);
  }

  private async setCreating(tx: Prisma.TransactionClient, ontologyId: string): Promise<void> {
    await tx.ontology.updateMany({ where: { id: ontologyId }, data: { status: 'creating', errorMessage: null } });
  }
}

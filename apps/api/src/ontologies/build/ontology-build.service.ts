import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { errorClass } from './build-error-code';
import { initialSteps, interruptedBuild, parseSteps, retrySteps, type BuildKind, type BuildStep } from './build-steps';
import { OntologyBuildRecorder, type AlongsideWrite, type BuildSnapshot } from './ontology-build-recorder';

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/**
 * The progress of ontology builds, one row of `ontology_builds` per ontology
 * (OB.4, #694). Nothing here throws: a build never fails because its progress
 * could not be recorded. Logs hold ids and error classes only.
 */
@Injectable()
export class OntologyBuildService {
  private readonly logger = new Logger(OntologyBuildService.name);
  /** Ontologies whose build this process is recording. */
  private readonly active = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Starts recording a build and replaces the row of the previous one. A
   * `retry` keeps the steps that are done.
   *
   * The caller has claimed the ontology. A retry on a `ready` ontology has to
   * claim the build row itself (#696): there, replace the first `save` with a
   * conditional `updateMany` (`status` not `running`) of the same snapshot, and
   * go on with `record` when it changed a row.
   */
  async start(ontologyId: string, kind: BuildKind, userId: string | null | undefined): Promise<OntologyBuildRecorder> {
    // Before the first await, so the start-up sweep leaves this build alone.
    this.active.add(ontologyId);
    const steps = kind === 'retry' ? await this.stepsToRetry(ontologyId) : initialSteps();
    const recorder = this.record({
      ontologyId,
      kind,
      status: 'running',
      steps,
      report: null,
      startedByUserId: userId ?? null,
      startedAt: new Date(),
      finishedAt: null,
    });
    await recorder.save();
    return recorder;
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

  private async write<T>(
    { ontologyId, steps, report, ...columns }: BuildSnapshot,
    alongside?: AlongsideWrite<T>,
  ): Promise<T | undefined> {
    const data = { ...columns, steps: asJson(steps), report: report === null ? Prisma.DbNull : asJson(report) };
    const row = this.prisma.ontologyBuild.upsert({ where: { ontologyId }, create: { ontologyId, ...data }, update: data });
    if (alongside) return (await this.prisma.$transaction([alongside(), row]))[0];
    await row;
    return undefined;
  }

  private async stepsToRetry(ontologyId: string): Promise<BuildStep[]> {
    try {
      const row = await this.prisma.ontologyBuild.findUnique({ where: { ontologyId }, select: { steps: true } });
      return row ? retrySteps(parseSteps(row.steps)) : initialSteps();
    } catch (error) {
      this.logger.warn(`Could not read the previous build of ontology ${ontologyId} (${errorClass(error)})`);
      return initialSteps();
    }
  }
}

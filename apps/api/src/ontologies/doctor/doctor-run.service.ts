/**
 * Starts, runs, cancels and records check-ups (OD.6, #574). Design record:
 * docs/research/ontology-doctor.md, sections 6.7, 6.9, 6.12 and 6.13.
 *
 * - A run is a job of the job module (#824): the API process that started it
 *   holds it by a token and a sign of life, and records its steps. A sweep of
 *   any process ends a run without a recent one. Its stages share one context
 *   and one abort signal (`doctor-pipeline.service.ts`).
 * - Every write that moves a status is conditional on the token, so a
 *   cancelled, timed-out or swept run never becomes completed.
 *   Findings are written in the transaction that completes the run: a run that
 *   ended otherwise has none.
 * - Logs and audit rows hold ids, codes, counts and timings only. An error is
 *   logged by its class: its message can quote SQL or a value.
 */
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { SpanKind, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';
import { itemNotFound } from '../../access/access-items';
import { JobCancelledError, JobClaimLostError } from '../../common/jobs/job-claim';
import { JobRecorder, rowHooks, type JobState } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { interruptSteps, isFinished } from '../../common/jobs/job-steps';
import { LIVE_FIRST, MY_JOBS_ENDED_MS, type MyJobRow, type MyJobsQuery } from '../../common/jobs/my-jobs';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ago, CLAIM_STALE_MS } from '../../common/jobs/job-timing';
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import { assertHasSemanticModel } from '../no-semantic-model';
import { ONTOLOGY_DELETION_STARTED_EVENT, type OntologyDeletionStartedEvent } from '../ontology-events';
import { DoctorAlertService } from './doctor-alert.service';
import { DoctorPipeline, type DoctorRunContext } from './doctor-pipeline.service';
import { DoctorRunStop, LIVE_RUN_STATUSES, isLiveRun, type DoctorProgress, type DoctorRunErrorCode, type DoctorRunStatus, type DoctorTrigger } from './doctor-run.types';
import { DOCTOR_STEPS, doctorProgressView, PROGRESS_STARTER, storedProgress, storedSteps, type DoctorStep } from './doctor-steps';
import type { DoctorTier } from './doctor.types';
import { prepareFindings, type PreparedFinding } from './prepare-findings';
import { judgeRun, type DoctorJudgement } from './verdict';

const tracer = trace.getTracer('enterprise-app-api');

/** Findings per insert. */
const FINDINGS_PER_INSERT = 500;
/** Limit of the transaction that stores the findings and completes the run. */
const SAVE_TIMEOUT_MS = 60_000;
/** A live run without any sign of life, started by a version that gave none (#824), has no process behind it this long after its time limit. */
const ABANDONED_GRACE_MS = 5 * 60_000;

/** The name of the job type. */
export const DOCTOR_CHECK_UP = 'doctor_check_up';

const live = { in: [...LIVE_RUN_STATUSES] };

export interface StartDoctorRunInput {
  tier: DoctorTier;
  trigger: DoctorTrigger;
  /** Null when no person started it. */
  userId: string | null;
}

interface StartedRun extends StartDoctorRunInput {
  id: string;
  ontologyId: string;
}

/** What the recorder writes of a run. */
interface RunState extends JobState {
  steps: DoctorStep[];
  startedAt?: Date;
  durationMs?: number;
  modelVersion?: number;
  modelHash?: string;
}
type RunRecorder = JobRecorder<RunState>;

/** A column that is undefined is not written. */
const toColumns = ({ status, steps, ...columns }: RunState) =>
  ({ ...columns, status: status as DoctorRunStatus, progress: storedProgress(steps), heartbeatAt: new Date() }) satisfies Prisma.OntologyDoctorRunUpdateManyMutationInput;

/** A live run that nobody works on. */
interface AbandonedRun {
  id: string;
  heartbeatAt: Date | null;
  steps: DoctorStep[] | null;
}

/** Without the token, the process that held the run finds its claim lost. */
const interrupted = (steps: DoctorStep[] | null) =>
  ({
    status: 'failed',
    errorCode: 'interrupted',
    finishedAt: new Date(),
    claimToken: null,
    ...(steps ? { progress: storedProgress(interruptSteps(steps, 'interrupted')) } : {}),
  }) satisfies Prisma.OntologyDoctorRunUpdateManyMutationInput;

const errorClass = (error: unknown): string => (error instanceof Error ? error.constructor?.name || error.name : typeof error);

/** The Prisma code tells what failed without the message. */
export const errorLabel = (error: unknown): string =>
  error instanceof Prisma.PrismaClientKnownRequestError ? `${errorClass(error)} ${error.code}` : errorClass(error);

const timeoutSecondsOf = (settings: OntologyDoctorSettings, tier: DoctorTier): number => settings[tier].timeoutSeconds;

@Injectable()
export class DoctorRunService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DoctorRunService.name);
  private readonly jobs: JobRunner;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly pipeline: DoctorPipeline,
    @Optional() host?: HttpAdapterHost,
    @Optional() private readonly alerts?: DoctorAlertService,
    @Optional() jobs?: JobRunner,
  ) {
    this.jobs = jobs ?? new JobRunner(host);
    this.jobs.register<AbandonedRun>({
      name: DOCTOR_CHECK_UP,
      noun: 'doctor runs',
      findAbandoned: () => this.findAbandoned(),
      onAbandoned: 'interrupt',
      recover: (found) => this.endAbandoned(found),
      // Nobody goes on with these, and a live row blocks the next check-up: they end now
      release: (claims) => Promise.all((claims as RunRecorder[]).map((run) => this.endReleased(run))),
      errorCode: () => 'internal_error' satisfies DoctorRunErrorCode,
      mine: { permission: PERMISSIONS.ONTOLOGIES_READ, listMine: (query) => this.mine(query) },
    });
  }

  /** Not the scheduled and triggered ones, also when a change of this person triggered them. */
  private async mine({ userId, since, take }: MyJobsQuery): Promise<MyJobRow[]> {
    const rows = await this.prisma.ontologyDoctorRun.findMany({
      where: {
        startedByUserId: userId,
        trigger: 'manual',
        // No run lasts a day. It keeps the read to a recent part of the index on (ontology_id, created_at)
        createdAt: { gte: new Date(since.getTime() - MY_JOBS_ENDED_MS) },
        OR: [{ status: live }, { finishedAt: { gte: since } }],
      },
      orderBy: { finishedAt: LIVE_FIRST },
      take,
      select: {
        id: true,
        ontologyId: true,
        tier: true,
        trigger: true,
        status: true,
        progress: true,
        errorCode: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        heartbeatAt: true,
        ...PROGRESS_STARTER,
        ontology: { select: { name: true } },
      },
    });
    return rows.map((run) => ({
      id: run.id,
      subject: { kind: 'ontology', id: run.ontologyId, name: run.ontology.name },
      progress: doctorProgressView(run),
      href: `/ontologies/${run.ontologyId}?section=doctor`,
    }));
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /** The runner does this for every type of job; these three are for a service that stands alone. */
  onApplicationBootstrap(): void {
    this.jobs.onApplicationBootstrap();
  }

  /** Ends the runs of this process as interrupted, and waits for their work to stop. */
  async onModuleDestroy(): Promise<void> {
    const work = [...this.jobs.held(DOCTOR_CHECK_UP).values()].map(({ run }) => run?.done);
    await this.jobs.close(DOCTOR_CHECK_UP);
    await Promise.all(work);
  }

  /** Ends the runs nobody works on. Those of this process are left alone. Never throws. */
  async sweepAbandoned(): Promise<void> {
    await this.jobs.sweep(DOCTOR_CHECK_UP);
  }

  /** Resolves when this process has ended the run; at once for a run it does not hold. */
  async waitForIdle(runId: string): Promise<void> {
    await this.jobs.held(DOCTOR_CHECK_UP).get(runId)?.run?.done;
  }

  /** The live runs (of one ontology) without a recent sign of life. */
  private async findAbandoned(ontologyId?: string): Promise<AbandonedRun[]> {
    const rows = await this.prisma.ontologyDoctorRun.findMany({
      where: { ...(ontologyId ? { ontologyId } : {}), status: live, OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: ago(CLAIM_STALE_MS) } }] },
      select: { id: true, tier: true, createdAt: true, heartbeatAt: true, progress: true },
    });
    if (rows.length === 0) return [];
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    return rows
      .filter(({ tier, createdAt, heartbeatAt }) => heartbeatAt !== null || createdAt < ago(timeoutSecondsOf(settings, tier) * 1000 + ABANDONED_GRACE_MS))
      .map(({ id, heartbeatAt, progress }) => ({ id, heartbeatAt, steps: storedSteps(progress) }));
  }

  /** False when another process was faster, or the run gave a sign of life. */
  private async endAbandoned({ id, heartbeatAt, steps }: AbandonedRun): Promise<boolean> {
    const { count } = await this.prisma.ontologyDoctorRun.updateMany({
      where: { id, status: live, heartbeatAt: heartbeatAt && { lt: ago(CLAIM_STALE_MS) } },
      data: interrupted(steps),
    });
    return count > 0;
  }

  private async endReleased(run: RunRecorder): Promise<void> {
    const { count } = await this.prisma.ontologyDoctorRun.updateMany({
      where: { id: run.id, claimToken: run.token, status: live },
      data: interrupted(run.snapshot().steps),
    });
    if (count > 0) this.logger.warn(`Doctor run ${run.id} ended: status=failed reason=interrupted, the API stops`);
  }

  // ─── Start ────────────────────────────────────────────────────────────────

  /** Records a queued run and executes it in the background; the caller does not wait for it. */
  async startRun(ontologyId: string, input: StartDoctorRunInput): Promise<{ runId: string; status: 'queued' }> {
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    if (!settings.enabled) {
      throw new ForbiddenException({ code: 'DOCTOR_DISABLED', message: 'The Ontology Doctor is switched off in system settings' });
    }
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true, semanticModelId: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    assertNotDeleting(ontology);
    assertHasSemanticModel(ontology);
    if (ontology.status === 'creating') {
      throw new ConflictException({
        code: 'ONTOLOGY_BUILDING',
        message: 'The ontology is still being built. Wait until it is ready or failed, then run the check-up.',
      });
    }

    // Those the sweep has not reached yet would block this one
    for (const found of await this.findAbandoned(ontologyId)) {
      if (!this.jobs.held(DOCTOR_CHECK_UP).has(found.id) && (await this.endAbandoned(found))) this.logger.warn(`Ended abandoned doctor run ${found.id} of ontology ${ontologyId}`);
    }
    const run: StartedRun = { id: randomUUID(), ontologyId, ...input };
    const token = randomUUID();
    const steps = DOCTOR_STEPS.initial([...this.pipeline.stagesOf(input.tier).map((stage) => stage.name), 'saving']);
    try {
      await this.prisma.$transaction([
        this.prisma.ontologyDoctorRun.create({
          data: {
            id: run.id,
            ontologyId,
            tier: input.tier,
            trigger: input.trigger,
            status: 'queued',
            startedByUserId: input.userId,
            progress: storedProgress(steps),
            claimToken: token,
            heartbeatAt: new Date(),
          },
        }),
        this.audit(run, 'ontology.doctor_run_started', { runId: run.id, tier: input.tier, trigger: input.trigger }),
      ]);
    } catch (error) {
      // The partial unique index allows one live run per ontology, in any process
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ code: 'DOCTOR_RUNNING', message: 'A check-up of this ontology is already running' });
      }
      throw error;
    }
    this.jobs.start(DOCTOR_CHECK_UP, this.record(run, token, steps), (job) => this.execute(run, settings, job));
    return { runId: run.id, status: 'queued' };
  }

  private record(run: StartedRun, token: string, steps: DoctorStep[]): RunRecorder {
    const { id } = run;
    return new JobRecorder<RunState>({ id, token }, { status: 'running', steps, startedAt: new Date() }, {
      ...rowHooks<RunState, ReturnType<typeof toColumns>>({
        prisma: this.prisma,
        token,
        // A queued run is held too: its first step makes it `running`
        update: (client, { claimToken, status }, data) =>
          client.ontologyDoctorRun.updateMany({ where: { id, claimToken, ...(status ? { status: live } : {}) }, data }),
        toRow: toColumns,
        isCancelRequested: async () =>
          (await this.prisma.ontologyDoctorRun.count({ where: { id, claimToken: token, cancelRequestedAt: { not: null } } })) > 0,
      }),
      onWriteError: (error) => this.logger.warn(`Could not record the progress of doctor run ${id} of ontology ${run.ontologyId} (${errorLabel(error)})`),
    });
  }

  // ─── Cancel ───────────────────────────────────────────────────────────────

  /**
   * Asks a live run to stop. A run of this process stops at once; another
   * process reads the request with its next progress or sign of life.
   */
  async cancelRun(ontologyId: string, runId: string): Promise<{ runId: string; status: 'cancelling' }> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({ where: { id: runId, ontologyId }, select: { status: true } });
    if (!run) throw new NotFoundException(`Doctor run with ID ${runId} not found`);
    const asked =
      isLiveRun(run.status) &&
      (await this.prisma.ontologyDoctorRun.updateMany({ where: { id: runId, status: live }, data: { cancelRequestedAt: new Date() } })).count > 0;
    if (!asked) throw new ConflictException({ code: 'DOCTOR_NOT_LIVE', message: 'This check-up has already ended' });
    this.jobs.cancel(DOCTOR_CHECK_UP, runId);
    this.logger.log(`Doctor run ${runId} of ontology ${ontologyId}: cancel requested`);
    return { runId, status: 'cancelling' };
  }

  /** Ends the check-ups of an ontology that is being deleted, and waits for those of this process. */
  @OnEvent(ONTOLOGY_DELETION_STARTED_EVENT)
  async onDeletionStarted({ ontologyId }: OntologyDeletionStartedEvent): Promise<void> {
    try {
      const runs = await this.prisma.ontologyDoctorRun.findMany({ where: { ontologyId, status: live }, select: { id: true } });
      for (const { id } of runs) {
        await this.cancelRun(ontologyId, id).catch((error) => {
          // It ended by itself in between
          if (!(error instanceof ConflictException) && !(error instanceof NotFoundException)) throw error;
        });
        await this.waitForIdle(id);
      }
    } catch (error) {
      this.logger.warn(`Could not cancel the check-up of ontology ${ontologyId}, which is being deleted (${errorLabel(error)})`);
    }
  }

  // ─── Execution ────────────────────────────────────────────────────────────

  /** Ends the run itself, whatever happens: the runner is left with nothing to write. */
  private async execute(run: StartedRun, settings: OntologyDoctorSettings, job: RunRecorder): Promise<void> {
    const attributes: Attributes = {
      'doctor.run_id': run.id,
      'doctor.ontology_id': run.ontologyId,
      'doctor.tier': run.tier,
      'doctor.trigger': run.trigger,
    };
    const label = `Doctor run ${run.id} of ontology ${run.ontologyId}`;
    await this.inSpan('ontology.doctor.run', attributes, async (span) => {
      const { startedAt = new Date() } = job.snapshot();
      const timeLimit = new AbortController();
      const signal = AbortSignal.any([job.signal, timeLimit.signal]);
      const ctx = this.pipeline.createContext({ run, settings, signal, startedAt, progress: (p) => this.reportProgress(job, signal, p) });
      const timer = setTimeout(() => timeLimit.abort(new DoctorRunStop('timeout')), timeoutSecondsOf(settings, run.tier) * 1000);
      this.logger.log(`${label} started: tier=${run.tier} trigger=${run.trigger}`);
      try {
        const result = await this.examine(run, ctx, job, attributes);
        const durationMs = Date.now() - startedAt.getTime();
        for (const [severity, count] of Object.entries(result.counts)) span.setAttribute(`doctor.findings.${severity}`, count);
        span.setAttributes({ 'doctor.status': 'completed', 'doctor.verdict': result.verdict, 'doctor.duration_ms': durationMs });
        const { breaking, degraded, inconclusive, info } = result.counts;
        this.logger.log(
          `${label} completed: verdict=${result.verdict} breaking=${breaking} degraded=${degraded} inconclusive=${inconclusive} info=${info} durationMs=${durationMs}`,
        );
        await this.afterCompletion(run, result, durationMs, settings);
      } catch (error) {
        await this.endWithoutResult(ctx, job, error, span, label);
      } finally {
        clearTimeout(timer);
        ctx.gate?.close();
        job.close();
      }
    });
  }

  private async examine(run: StartedRun, ctx: DoctorRunContext, job: RunRecorder, attributes: Attributes): Promise<DoctorJudgement> {
    for (const stage of this.pipeline.stagesOf(run.tier)) {
      await job.stepStarted(stage.name);
      ctx.signal.throwIfAborted();
      const layerAttributes = { ...attributes, 'doctor.stage': stage.name, ...(stage.layer ? { 'doctor.layer': stage.layer } : {}) };
      await this.inSpan(`ontology.doctor.${stage.name}`, layerAttributes, async (span) => {
        const before = ctx.findings.length;
        // A stage that does not watch the signal is left behind; it can no longer write
        await orAborted(stage.run(ctx), ctx.signal);
        const layer = stage.layer && ctx.layers.get(stage.layer);
        if (layer) span.setAttributes({ 'doctor.layer.status': layer.status, 'doctor.layer.checked': layer.checked });
        span.setAttribute('doctor.findings.count', Math.max(0, ctx.findings.length - before));
      });
      await job.stepEnded(stage.name, 'done');
    }
    await job.stepStarted('saving');
    await orAborted(this.pipeline.takeOverFullResults(ctx), ctx.signal);
    return this.save(run, ctx, job);
  }

  /** The recorder writes it, at most once per second. */
  private async reportProgress(job: RunRecorder, signal: AbortSignal, { stage, done, total }: DoctorProgress): Promise<void> {
    signal.throwIfAborted();
    job.advance(stage, done, total);
  }

  // ─── End ──────────────────────────────────────────────────────────────────

  /** In a transaction of its own, not `job.end`: when it fails, or a cancel or the time limit comes in between, the run ends without a result. */
  private async save(run: StartedRun, ctx: DoctorRunContext, job: RunRecorder): Promise<DoctorJudgement> {
    const now = new Date();
    const firstSeen = await this.firstSeenOfPreviousRun(run.ontologyId);
    const sources = ctx.source?.inputs.semanticModel.sources ?? [];
    const findings = prepareFindings({
      findings: ctx.findings,
      firstSeen,
      now,
      treatment: ctx.source && { index: ctx.source.index, connection: { dbType: sources[0]?.dbType ?? '' }, dbTypes: new Map(sources.map((s) => [s.key, s.dbType])) },
    });
    const result = judgeRun([...ctx.layers.values()], findings);
    const { verdict, counts, affectedConcepts, layers } = result;

    await this.prisma.$transaction(
      async (tx) => {
        const { count } = await tx.ontologyDoctorRun.updateMany({
          where: { id: run.id, claimToken: job.token, status: live },
          data: {
            status: 'completed',
            verdict,
            counts: { ...counts, affectedConcepts },
            layers: layers as unknown as Prisma.InputJsonValue,
            progress: storedProgress(job.snapshot().steps.map((step) => (isFinished(step) ? step : { ...step, state: 'done' }))),
            claimToken: null,
            heartbeatAt: new Date(),
            ...this.modelOf(ctx),
            ...this.ending(ctx),
          },
        });
        if (count === 0) throw new JobClaimLostError();
        for (let i = 0; i < findings.length; i += FINDINGS_PER_INSERT) {
          ctx.signal.throwIfAborted();
          await tx.ontologyDoctorFinding.createMany({ data: findings.slice(i, i + FINDINGS_PER_INSERT).map((f) => this.toRow(run, f)) });
        }
        // The last moment a cancel or the time limit still counts: the run is rolled back to running
        ctx.signal.throwIfAborted();
      },
      { timeout: SAVE_TIMEOUT_MS },
    );
    return result;
  }

  private modelOf(ctx: DoctorRunContext) {
    return ctx.source ? { modelVersion: ctx.source.modelVersion, modelHash: ctx.source.modelHash } : {};
  }

  private ending(ctx: DoctorRunContext) {
    const finishedAt = new Date();
    return { finishedAt, durationMs: finishedAt.getTime() - ctx.startedAt.getTime() };
  }

  private toRow(run: StartedRun, f: PreparedFinding): Prisma.OntologyDoctorFindingCreateManyInput {
    return {
      runId: run.id,
      ontologyId: run.ontologyId,
      fingerprint: f.fingerprint,
      code: f.code,
      severity: f.severity,
      layer: f.layer,
      subject: f.subject as unknown as Prisma.InputJsonValue,
      concepts: f.concepts,
      causedBy: f.causedBy,
      affects: f.affects as unknown as Prisma.InputJsonValue,
      evidence: f.evidence,
      treatment: f.treatment as unknown as Prisma.InputJsonValue,
      firstSeenAt: f.firstSeenAt,
      carriedFromRunId: f.carriedFromRunId ?? null,
      carriedFromCheckedAt: f.carriedFromCheckedAt ?? null,
    };
  }

  private async firstSeenOfPreviousRun(ontologyId: string): Promise<Map<string, Date>> {
    const previous = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!previous) return new Map();
    const rows = await this.prisma.ontologyDoctorFinding.findMany({ where: { runId: previous.id }, select: { fingerprint: true, firstSeenAt: true } });
    return new Map(rows.map((r) => [r.fingerprint, r.firstSeenAt]));
  }

  /** The run is completed: what fails from here on is logged and changes nothing. */
  private async afterCompletion(run: StartedRun, result: DoctorJudgement, durationMs: number, settings: OntologyDoctorSettings): Promise<void> {
    try {
      await this.audit(run, 'ontology.doctor_run_completed', { runId: run.id, verdict: result.verdict, counts: result.counts, durationMs });
    } catch (error) {
      this.logger.error(`Could not audit doctor run ${run.id} (${errorLabel(error)})`);
    }
    try {
      await this.prune(run.ontologyId, settings.retention.runsPerOntology);
    } catch (error) {
      this.logger.warn(`Could not prune the doctor runs of ontology ${run.ontologyId} (${errorLabel(error)})`);
    }
    try {
      await this.alerts?.announce(run);
    } catch (error) {
      this.logger.warn(`Could not announce doctor run ${run.id} of ontology ${run.ontologyId} (${errorLabel(error)})`);
    }
  }

  private async endWithoutResult(ctx: DoctorRunContext, job: RunRecorder, error: unknown, span: Span, label: string): Promise<void> {
    // An aborted signal says why, whatever error the abort caused in the stage
    const cause: unknown = ctx.signal.aborted ? ctx.signal.reason : error;
    const lost = cause instanceof JobClaimLostError;
    const reason = lost ? 'not_live' : cause instanceof JobCancelledError ? 'cancelled' : cause instanceof DoctorRunStop ? cause.reason : 'internal_error';
    span.setAttribute('doctor.status', reason === 'cancelled' ? 'cancelled' : 'failed');
    span.setAttribute('doctor.stop_reason', reason);
    if (reason === 'internal_error') this.logger.error(`${label} failed (${errorLabel(error)})`);
    const status = reason === 'cancelled' ? 'cancelled' : 'failed';
    const ending = this.ending(ctx);
    try {
      if (reason === 'not_live') throw cause;
      const written = await job.end(status, {
        ...(reason === 'cancelled' ? {} : { errorCode: reason }),
        set: { ...this.modelOf(ctx), ...ending },
        alongside: async () => true,
      });
      if (written) this.logger.log(`${label} ended: status=${status} reason=${reason} durationMs=${ending.durationMs}`);
      else this.logger.error(`${label} could not be ended`);
    } catch (endError) {
      if (!(endError instanceof JobClaimLostError)) throw endError;
      this.logger.warn(`${label} stopped: it was ended elsewhere`);
    }
  }

  /**
   * Keeps the newest completed runs, and as many that ended otherwise, so that
   * failures never push a report out. The latest completed full examination
   * stays whatever its age: the quick check-ups carry its findings.
   */
  private async prune(ontologyId: string, keep: number): Promise<void> {
    const lastFull = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, tier: 'full', status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    for (const statuses of [['completed'], ['failed', 'cancelled']] as const) {
      const old = await this.prisma.ontologyDoctorRun.findMany({
        where: { ontologyId, status: { in: [...statuses] } },
        orderBy: { createdAt: 'desc' },
        skip: keep,
        select: { id: true },
      });
      const ids = old.map((r) => r.id).filter((id) => id !== lastFull?.id);
      if (ids.length > 0) await this.prisma.ontologyDoctorRun.deleteMany({ where: { id: { in: ids } } });
    }
  }

  // ─── Audit and spans ──────────────────────────────────────────────────────

  private audit(run: StartedRun, action: string, meta: Prisma.InputJsonObject) {
    return this.prisma.auditEvent.create({
      data: { actorUserId: run.userId, action, targetType: 'ontology', targetId: run.ontologyId, meta },
    });
  }

  private inSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T>): Promise<T> {
    return tracer.startActiveSpan(name, { kind: SpanKind.INTERNAL, attributes }, async (span) => {
      const startedAt = Date.now();
      try {
        return await fn(span);
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: errorClass(error) });
        throw error;
      } finally {
        span.setAttribute('doctor.duration_ms', Date.now() - startedAt);
        span.end();
      }
    });
  }
}

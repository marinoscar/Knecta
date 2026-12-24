/**
 * Starts, runs, cancels and records check-ups (OD.6, #574). Design record:
 * docs/research/ontology-doctor.md, sections 6.7, 6.9, 6.12 and 6.13.
 *
 * - A run lives in the API process that started it. Its stages share one
 *   context and one abort signal (`doctor-pipeline.service.ts`).
 * - Every write that moves a status is conditional on the row still being
 *   live, so a cancelled, timed-out or swept run never becomes completed.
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
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { orAborted } from '../../semantic-models/catalog/catalog-listing';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import { ONTOLOGY_DELETION_STARTED_EVENT, type OntologyDeletionStartedEvent } from '../ontology-events';
import { servesRequests } from './automatic-start';
import { DoctorAlertService } from './doctor-alert.service';
import { DoctorPipeline, type DoctorRunContext } from './doctor-pipeline.service';
import { DoctorRunStop, LIVE_RUN_STATUSES, isLiveRun, type DoctorProgress, type DoctorRunStatus, type DoctorTrigger } from './doctor-run.types';
import type { DoctorTier } from './doctor.types';
import { prepareFindings, type PreparedFinding } from './prepare-findings';
import { judgeRun, type DoctorJudgement } from './verdict';

const tracer = trace.getTracer('enterprise-app-api');

/** Findings per insert. */
const FINDINGS_PER_INSERT = 500;
/** Limit of the transaction that stores the findings and completes the run. */
const SAVE_TIMEOUT_MS = 60_000;
/** A live run this much past its time limit has no process behind it. */
const ABANDONED_GRACE_MS = 5 * 60_000;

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

interface ActiveRun {
  controller: AbortController;
  done: Promise<void>;
}

const errorClass = (error: unknown): string => (error instanceof Error ? error.constructor?.name || error.name : typeof error);

/** The Prisma code tells what failed without the message. */
export const errorLabel = (error: unknown): string =>
  error instanceof Prisma.PrismaClientKnownRequestError ? `${errorClass(error)} ${error.code}` : errorClass(error);

const timeoutSecondsOf = (settings: OntologyDoctorSettings, tier: DoctorTier): number => settings[tier].timeoutSeconds;

@Injectable()
export class DoctorRunService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DoctorRunService.name);
  /** Runs of this process, by run id. */
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly pipeline: DoctorPipeline,
    @Optional() private readonly host?: HttpAdapterHost,
    @Optional() private readonly alerts?: DoctorAlertService,
  ) {}

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Start-up sweep: a run lives in the API process, so one that is still live
   * when the API starts was cut short. A maintenance command sweeps nothing:
   * the API may be running beside it. Never throws.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!servesRequests(this.host)) return;
    try {
      const { count } = await this.prisma.ontologyDoctorRun.updateMany({
        where: { status: live, id: { notIn: [...this.active.keys()] } },
        data: { status: 'failed', errorCode: 'interrupted', finishedAt: new Date() },
      });
      if (count > 0) this.logger.warn(`Marked ${count} doctor runs failed: they were interrupted by an API restart`);
    } catch (error) {
      this.logger.error(`Could not check for interrupted doctor runs at start-up (${errorLabel(error)})`);
    }
  }

  /** Ends the runs of this process as interrupted. */
  async onModuleDestroy(): Promise<void> {
    const runs = [...this.active.values()];
    for (const run of runs) run.controller.abort(new DoctorRunStop('interrupted'));
    await Promise.all(runs.map((run) => run.done));
  }

  /** Resolves when this process has ended the run; at once for a run it does not hold. */
  async waitForIdle(runId: string): Promise<void> {
    await this.active.get(runId)?.done;
  }

  // ─── Start ────────────────────────────────────────────────────────────────

  /** Records a queued run and executes it in the background; the caller does not wait for it. */
  async startRun(ontologyId: string, input: StartDoctorRunInput): Promise<{ runId: string; status: 'queued' }> {
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    if (!settings.enabled) {
      throw new ForbiddenException({ code: 'DOCTOR_DISABLED', message: 'The Ontology Doctor is switched off in system settings' });
    }
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    assertNotDeleting(ontology);
    if (ontology.status === 'creating') {
      throw new ConflictException({
        code: 'ONTOLOGY_BUILDING',
        message: 'The ontology is still being built. Wait until it is ready or failed, then run the check-up.',
      });
    }

    await this.endAbandonedRuns(ontologyId, settings);
    const run: StartedRun = { id: randomUUID(), ontologyId, ...input };
    try {
      await this.prisma.$transaction([
        this.prisma.ontologyDoctorRun.create({
          data: { id: run.id, ontologyId, tier: input.tier, trigger: input.trigger, status: 'queued', startedByUserId: input.userId },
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
    this.executeInBackground(run, settings);
    return { runId: run.id, status: 'queued' };
  }

  /**
   * A run whose process died, or that could not record its end, would block
   * every later one until a restart. It ends once it is well past its limit.
   */
  private async endAbandonedRuns(ontologyId: string, settings: OntologyDoctorSettings): Promise<void> {
    const now = Date.now();
    const { count } = await this.prisma.ontologyDoctorRun.updateMany({
      where: {
        ontologyId,
        status: live,
        id: { notIn: [...this.active.keys()] },
        OR: (['quick', 'full'] as const).map((tier) => ({
          tier,
          createdAt: { lt: new Date(now - timeoutSecondsOf(settings, tier) * 1000 - ABANDONED_GRACE_MS) },
        })),
      },
      data: { status: 'failed', errorCode: 'interrupted', finishedAt: new Date(now) },
    });
    if (count > 0) this.logger.warn(`Ended ${count} abandoned doctor runs of ontology ${ontologyId}`);
  }

  // ─── Cancel ───────────────────────────────────────────────────────────────

  /**
   * Asks a live run to stop. A run of this process stops at once; another
   * process reads the request between two stages.
   */
  async cancelRun(ontologyId: string, runId: string): Promise<{ runId: string; status: 'cancelling' }> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({ where: { id: runId, ontologyId }, select: { status: true } });
    if (!run) throw new NotFoundException(`Doctor run with ID ${runId} not found`);
    const asked =
      isLiveRun(run.status) &&
      (await this.prisma.$executeRaw(Prisma.sql`
        UPDATE ontology_doctor_runs SET progress = COALESCE(progress, '{}'::jsonb) || '{"cancelRequested": true}'::jsonb
        WHERE id = ${runId}::uuid AND status IN ('queued', 'running')`)) > 0;
    if (!asked) throw new ConflictException({ code: 'DOCTOR_NOT_LIVE', message: 'This check-up has already ended' });
    this.active.get(runId)?.controller.abort(new DoctorRunStop('cancelled'));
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

  private executeInBackground(run: StartedRun, settings: OntologyDoctorSettings): void {
    const controller = new AbortController();
    const done = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.execute(run, settings, controller))
      .catch((error) => this.logger.error(`Doctor run ${run.id} of ontology ${run.ontologyId} could not be ended (${errorLabel(error)})`))
      .finally(() => this.active.delete(run.id));
    this.active.set(run.id, { controller, done });
  }

  private async execute(run: StartedRun, settings: OntologyDoctorSettings, controller: AbortController): Promise<void> {
    const attributes: Attributes = {
      'doctor.run_id': run.id,
      'doctor.ontology_id': run.ontologyId,
      'doctor.tier': run.tier,
      'doctor.trigger': run.trigger,
    };
    const label = `Doctor run ${run.id} of ontology ${run.ontologyId}`;
    await this.inSpan('ontology.doctor.run', attributes, async (span) => {
      const startedAt = new Date();
      const { signal } = controller;
      const ctx = this.pipeline.createContext({ run, settings, signal, startedAt, progress: (p) => this.reportProgress(run.id, signal, p) });
      const timer = setTimeout(() => controller.abort(new DoctorRunStop('timeout')), timeoutSecondsOf(settings, run.tier) * 1000);
      this.logger.log(`${label} started: tier=${run.tier} trigger=${run.trigger}`);
      try {
        await this.claim(run.id, signal, startedAt);
        const result = await this.examine(run, ctx, attributes);
        const durationMs = Date.now() - startedAt.getTime();
        for (const [severity, count] of Object.entries(result.counts)) span.setAttribute(`doctor.findings.${severity}`, count);
        span.setAttributes({ 'doctor.status': 'completed', 'doctor.verdict': result.verdict, 'doctor.duration_ms': durationMs });
        const { breaking, degraded, inconclusive, info } = result.counts;
        this.logger.log(
          `${label} completed: verdict=${result.verdict} breaking=${breaking} degraded=${degraded} inconclusive=${inconclusive} info=${info} durationMs=${durationMs}`,
        );
        await this.afterCompletion(run, result, durationMs, settings);
      } catch (error) {
        await this.endWithoutResult(run, ctx, error, span, label);
      } finally {
        clearTimeout(timer);
        ctx.gate?.close();
      }
    });
  }

  private async claim(runId: string, signal: AbortSignal, startedAt: Date): Promise<void> {
    signal.throwIfAborted();
    const { count } = await this.prisma.ontologyDoctorRun.updateMany({ where: { id: runId, status: 'queued' }, data: { status: 'running', startedAt } });
    if (count === 0) throw new DoctorRunStop('not_live');
  }

  private async examine(run: StartedRun, ctx: DoctorRunContext, attributes: Attributes): Promise<DoctorJudgement> {
    const stages = this.pipeline.stagesOf(run.tier);
    const total = stages.length + 1;
    for (const [done, stage] of stages.entries()) {
      // A stage that counts its own items reports the total once it knows it
      await ctx.progress(stage.countsItems ? { stage: stage.name, done: 0, total: 0 } : { stage: stage.name, done, total });
      const layerAttributes = { ...attributes, 'doctor.stage': stage.name, ...(stage.layer ? { 'doctor.layer': stage.layer } : {}) };
      await this.inSpan(`ontology.doctor.${stage.name}`, layerAttributes, async (span) => {
        const before = ctx.findings.length;
        // A stage that does not watch the signal is left behind; it can no longer write
        await orAborted(stage.run(ctx), ctx.signal);
        const layer = stage.layer && ctx.layers.get(stage.layer);
        if (layer) span.setAttributes({ 'doctor.layer.status': layer.status, 'doctor.layer.checked': layer.checked });
        span.setAttribute('doctor.findings.count', Math.max(0, ctx.findings.length - before));
      });
    }
    await ctx.progress({ stage: 'saving', done: stages.length, total });
    await orAborted(this.pipeline.takeOverFullResults(ctx), ctx.signal);
    return this.save(run, ctx);
  }

  /**
   * Merges the progress into the row and reads a cancel request in the same
   * statement, so that neither overwrites the other.
   */
  private async reportProgress(runId: string, signal: AbortSignal, progress: DoctorProgress): Promise<void> {
    signal.throwIfAborted();
    const rows = await this.prisma.$queryRaw<{ cancelRequested: boolean }[]>(Prisma.sql`
      UPDATE ontology_doctor_runs SET progress = COALESCE(progress, '{}'::jsonb) || ${JSON.stringify(progress)}::jsonb
      WHERE id = ${runId}::uuid AND status = 'running'
      RETURNING COALESCE((progress->>'cancelRequested')::boolean, false) AS "cancelRequested"`);
    signal.throwIfAborted();
    if (rows.length === 0) throw new DoctorRunStop('not_live');
    if (rows[0].cancelRequested) throw new DoctorRunStop('cancelled');
  }

  // ─── End ──────────────────────────────────────────────────────────────────

  private async save(run: StartedRun, ctx: DoctorRunContext): Promise<DoctorJudgement> {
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
          where: { id: run.id, status: 'running' },
          data: {
            status: 'completed',
            verdict,
            counts: { ...counts, affectedConcepts },
            layers: layers as unknown as Prisma.InputJsonValue,
            progress: Prisma.DbNull,
            ...this.modelOf(ctx),
            ...this.ending(ctx),
          },
        });
        if (count === 0) throw new DoctorRunStop('not_live');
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

  private async endWithoutResult(run: StartedRun, ctx: DoctorRunContext, error: unknown, span: Span, label: string): Promise<void> {
    // An aborted signal says why, whatever error the abort caused in the stage
    const cause = ctx.signal.aborted ? ctx.signal.reason : error;
    const reason = cause instanceof DoctorRunStop ? cause.reason : 'internal_error';
    span.setAttribute('doctor.status', reason === 'cancelled' ? 'cancelled' : 'failed');
    span.setAttribute('doctor.stop_reason', reason);
    if (reason === 'internal_error') this.logger.error(`${label} failed (${errorLabel(error)})`);
    if (reason === 'not_live') {
      this.logger.warn(`${label} stopped: it was ended elsewhere`);
      return;
    }
    const status: DoctorRunStatus = reason === 'cancelled' ? 'cancelled' : 'failed';
    const ending = this.ending(ctx);
    const { count } = await this.prisma.ontologyDoctorRun.updateMany({
      where: { id: run.id, status: live },
      data: { status, errorCode: reason === 'cancelled' ? null : reason, ...this.modelOf(ctx), ...ending },
    });
    if (count > 0) this.logger.log(`${label} ended: status=${status} reason=${reason} durationMs=${ending.durationMs}`);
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

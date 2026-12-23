/**
 * Starts the scheduled check-ups (OD.13, #581). Every 15 minutes it looks for
 * ontologies whose daily quick check-up or weekly full examination is due
 * (`doctor-schedule.ts`) and works through them, at most two at a time.
 *
 * - Settings, switches and runs are read again before every start, so a long
 *   tick follows a switch that is turned off and a run started elsewhere.
 * - One tick runs at a time in a process. Between processes, the start lock
 *   and the runs already stored keep a slot to one run (`automatic-start.ts`).
 * - Never throws. What could not be started in this tick is tried in the next.
 */
import { ConflictException, Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Cron } from '@nestjs/schedule';
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { NOT_A_BENCHMARK_ONTOLOGY, servesRequests, withStartLock } from './automatic-start';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';
import { DoctorPipeline } from './doctor-pipeline.service';
import { DoctorRunService, errorLabel } from './doctor-run.service';
import { TICK_MINUTES, isDue, slotOf } from './doctor-schedule';
import { DEFAULT_DOCTOR_SWITCHES, SWITCH_COLUMNS } from './doctor-schedule.service';
import type { DoctorTier } from './doctor.types';

/** Scheduled runs in progress at once in one process. */
export const MAX_SCHEDULED_AT_ONCE = 2;

const TIERS = ['quick', 'full'] as const satisfies readonly DoctorTier[];

export interface DoctorTickResult {
  /** `already_running`: the previous tick of this process is still at work. */
  status: 'done' | 'already_running' | 'failed';
  started: number;
}

/** What one tick has started or tried, so that it does not try it twice. */
interface Tick {
  tried: Set<string>;
  /** Ontologies a worker of this tick is on. */
  busy: Set<string>;
  started: number;
}

interface DueRun {
  ontologyId: string;
  tier: DoctorTier;
}

@Injectable()
export class DoctorScheduleTask implements OnModuleDestroy {
  private readonly logger = new Logger(DoctorScheduleTask.name);
  private running = false;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly pipeline: DoctorPipeline,
    private readonly runs: DoctorRunService,
    @Optional() @Inject(DOCTOR_CLOCK) private readonly clock: DoctorClock = () => new Date(),
    @Optional() private readonly host?: HttpAdapterHost,
  ) {}

  onModuleDestroy(): void {
    this.stopping = true;
  }

  @Cron(`*/${TICK_MINUTES} * * * *`, { name: 'ontology-doctor-schedule' })
  async handleCron(): Promise<void> {
    if (servesRequests(this.host)) await this.tick();
  }

  /** One tick; resolves when the check-ups it started have ended. */
  async tick(): Promise<DoctorTickResult> {
    if (this.running) return { status: 'already_running', started: 0 };
    this.running = true;
    const tick: Tick = { tried: new Set(), busy: new Set(), started: 0 };
    try {
      const workers = await Promise.allSettled(Array.from({ length: MAX_SCHEDULED_AT_ONCE }, () => this.work(tick)));
      const failed = workers.find((w) => w.status === 'rejected');
      if (failed) this.logger.error(`Could not look for due doctor runs (${errorLabel(failed.reason)})`);
      if (tick.started > 0) this.logger.log(`Scheduled doctor runs: ${tick.started} started`);
      return { status: failed ? 'failed' : 'done', started: tick.started };
    } finally {
      this.running = false;
    }
  }

  private async work(tick: Tick): Promise<void> {
    for (;;) {
      const due = await this.dueRuns();
      const next = due.find((run) => !tick.busy.has(run.ontologyId) && !tick.tried.has(keyOf(run)));
      if (!next || this.stopping) return;
      tick.tried.add(keyOf(next));
      tick.busy.add(next.ontologyId);
      try {
        const runId = await this.start(next);
        if (runId) {
          tick.started++;
          await this.runs.waitForIdle(runId);
        }
      } catch (error) {
        // Another run got there first, or the graph is being built
        if (!(error instanceof ConflictException)) {
          this.logger.warn(`Could not start the scheduled ${next.tier} doctor run of ontology ${next.ontologyId} (${errorLabel(error)})`);
        }
      } finally {
        tick.busy.delete(next.ontologyId);
      }
    }
  }

  /** Looks again under the lock; null when another process has served the slot since. */
  private start({ ontologyId, tier }: DueRun): Promise<string | null> {
    return withStartLock(this.prisma, ontologyId, async () => {
      const stillDue = (await this.dueRuns(ontologyId)).some((run) => run.tier === tier);
      if (!stillDue || this.stopping) return null;
      return (await this.runs.startRun(ontologyId, { tier, trigger: 'schedule', userId: null })).runId;
    });
  }

  /** The check-ups that are due now, quick ones first. */
  private async dueRuns(ontologyId?: string): Promise<DueRun[]> {
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    const slots = this.slots(settings);
    if (slots.length === 0) return [];
    const ontologies = await this.prisma.ontology.findMany({
      where: { ...(ontologyId ? { id: ontologyId } : {}), status: 'ready', ...NOT_A_BENCHMARK_ONTOLOGY },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, doctorSchedule: { select: SWITCH_COLUMNS } },
    });
    if (ontologies.length === 0) return [];
    const runs = await this.prisma.ontologyDoctorRun.findMany({
      where: {
        ...(ontologyId ? { ontologyId } : {}),
        OR: slots.map(({ tier, since }) => ({ tier, createdAt: { gte: since } })),
      },
      select: { ontologyId: true, tier: true, trigger: true, status: true, createdAt: true },
    });
    const runsOf = new Map<string, typeof runs>();
    for (const run of runs) runsOf.set(run.ontologyId, [...(runsOf.get(run.ontologyId) ?? []), run]);
    return slots.flatMap(({ tier, since }) =>
      ontologies
        .filter(({ id, doctorSchedule }) => {
          const switches = doctorSchedule ?? DEFAULT_DOCTOR_SWITCHES;
          return (tier === 'quick' ? switches.quickEnabled : switches.fullEnabled) && isDue(runsOf.get(id) ?? [], tier, since);
        })
        .map(({ id }) => ({ ontologyId: id, tier })),
    );
  }

  /** The current slot of each tier that can run; none while the Doctor or its schedule is off. */
  private slots(settings: OntologyDoctorSettings): { tier: DoctorTier; since: Date }[] {
    if (!settings.enabled || !settings.schedule.enabled) return [];
    const now = this.clock();
    return TIERS.filter((tier) => this.pipeline.supports(tier)).map((tier) => ({ tier, since: slotOf(settings.schedule, tier, now).since }));
  }
}

const keyOf = (run: DueRun): string => `${run.tier}:${run.ontologyId}`;

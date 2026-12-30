/**
 * Requests a quick check-up after a change (OD.13, #581): a semantic model
 * whose version rose, or a rebuilt ontology. The services that make the change
 * announce it as an event and wait for nothing; they do not know the Doctor.
 *
 * A request is dropped, not queued, when a check-up of the ontology is live or
 * a triggered one started less than five minutes ago. The daily check-up sees
 * what a dropped request would have. Never throws: a failure is logged with ids.
 *
 * A rebuild answers what the check-up after the edit before it reported ("out
 * of date"), so only a recent check-up after another rebuild holds it back, and
 * it waits for a live run of this process to end instead of being dropped.
 */
import { ConflictException, Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { isStopping } from '../../common/shutdown';
import { PrismaService } from '../../prisma/prisma.service';
import { SEMANTIC_MODEL_CHANGED_EVENT, type SemanticModelChangedEvent } from '../../semantic-models/semantic-model-events';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ONTOLOGY_REBUILT_EVENT, type OntologyRebuiltEvent } from '../ontology-events';
import { EXAMINED_AUTOMATICALLY, servesRequests, withStartLock } from './automatic-start';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';
import { DoctorRunService, errorLabel } from './doctor-run.service';
import { LIVE_RUN_STATUSES } from './doctor-run.types';
import { DEFAULT_DOCTOR_SWITCHES, SWITCH_COLUMNS } from './doctor-schedule.service';

/** At most one check-up per ontology after a rebuild in this time, and none after a model change when any triggered one started. */
export const TRIGGER_DEBOUNCE_MS = 5 * 60_000;

export type DoctorChangeTrigger = 'model_change' | 'rebuild';

/** The triggers whose recent run holds a request back. */
const HELD_BACK_BY: Readonly<Record<DoctorChangeTrigger, DoctorChangeTrigger[]>> = {
  model_change: ['model_change', 'rebuild'],
  rebuild: ['rebuild'],
};

/** `liveRunId`: the run that was in the way. */
interface Decision {
  runId?: string;
  liveRunId?: string;
}

@Injectable()
export class DoctorTriggerService implements OnModuleDestroy {
  private readonly logger = new Logger(DoctorTriggerService.name);
  /** Requests being decided, by ontology: a burst of edits is one request. They never reject. */
  private readonly deciding = new Map<string, Promise<Decision>>();
  /** Ontologies with a rebuild that waits for a live run to end. */
  private readonly waiting = new Set<string>();
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly runs: DoctorRunService,
    @Optional() @Inject(DOCTOR_CLOCK) private readonly clock: DoctorClock = () => new Date(),
    @Optional() private readonly host?: HttpAdapterHost,
  ) {}

  onModuleDestroy(): void {
    this.stopping = true;
  }

  @OnEvent(ONTOLOGY_REBUILT_EVENT)
  async onOntologyRebuilt({ ontologyId, userId }: OntologyRebuiltEvent): Promise<void> {
    const { liveRunId } = await this.decideRebuild(ontologyId, userId);
    // A live run may have read the ontology before the rebuild. One more attempt after it, however many rebuilds came meanwhile.
    if (!liveRunId || this.waiting.has(ontologyId)) return;
    this.waiting.add(ontologyId);
    try {
      await this.runs.waitForIdle(liveRunId);
    } finally {
      this.waiting.delete(ontologyId);
    }
    await this.decideRebuild(ontologyId, userId);
  }

  /** The ontologies built on the model, one after the other: they share its warehouse. */
  @OnEvent(SEMANTIC_MODEL_CHANGED_EVENT)
  async onModelChanged({ semanticModelId, userId }: SemanticModelChangedEvent): Promise<void> {
    try {
      const ontologies = await this.prisma.ontology.findMany({ where: { semanticModelId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      for (const { id } of ontologies) {
        const runId = await this.requestCheckup(id, 'model_change', userId);
        if (runId) await this.runs.waitForIdle(runId);
      }
    } catch (error) {
      this.logger.warn(`Could not request check-ups after a change of semantic model ${semanticModelId} (${errorLabel(error)})`);
    }
  }

  /**
   * The id of the run it started, or null when the request was dropped or
   * failed. `userId` is who made the change. Never rejects.
   */
  async requestCheckup(ontologyId: string, trigger: DoctorChangeTrigger, userId: string | null = null): Promise<string | null> {
    return (await this.decide(ontologyId, trigger, userId)).runId ?? null;
  }

  /** The request of an edit at the same moment may start nothing where a rebuild would, so the rebuild decides after it. */
  private async decideRebuild(ontologyId: string, userId: string | null): Promise<Decision> {
    await this.deciding.get(ontologyId);
    return this.decide(ontologyId, 'rebuild', userId);
  }

  private async decide(ontologyId: string, trigger: DoctorChangeTrigger, userId: string | null): Promise<Decision> {
    if (this.stopping || isStopping() || !servesRequests(this.host) || this.deciding.has(ontologyId)) return {};
    const decision = this.startUnlessExamined(ontologyId, trigger, userId);
    this.deciding.set(ontologyId, decision);
    try {
      return await decision;
    } finally {
      this.deciding.delete(ontologyId);
    }
  }

  private async startUnlessExamined(ontologyId: string, trigger: DoctorChangeTrigger, userId: string | null): Promise<Decision> {
    try {
      if (!(await this.wanted(ontologyId))) return {};
      return await withStartLock(this.prisma, ontologyId, async () => {
        const liveRunId = await this.liveRunId(ontologyId);
        if (liveRunId) return { liveRunId };
        if (await this.recentlyExamined(ontologyId, trigger)) return {};
        return { runId: (await this.runs.startRun(ontologyId, { tier: 'quick', trigger, userId })).runId };
      });
    } catch (error) {
      // A run got there first, or the graph is being built
      if (!(error instanceof ConflictException)) {
        this.logger.warn(`Could not start a doctor run of ontology ${ontologyId} after a change (trigger=${trigger}, ${errorLabel(error)})`);
      }
      return {};
    }
  }

  private async wanted(ontologyId: string): Promise<boolean> {
    if (!(await this.systemSettings.getSettings()).ontologyDoctor.enabled) return false;
    const ontology = await this.prisma.ontology.findFirst({
      where: { id: ontologyId, ...EXAMINED_AUTOMATICALLY },
      select: { doctorSchedule: { select: SWITCH_COLUMNS } },
    });
    return ontology !== null && (ontology.doctorSchedule ?? DEFAULT_DOCTOR_SWITCHES).onChangeEnabled;
  }

  /** The live run of the ontology, of any trigger and in any process. */
  private async liveRunId(ontologyId: string): Promise<string | null> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({ where: { ontologyId, status: { in: [...LIVE_RUN_STATUSES] } }, select: { id: true } });
    return run?.id ?? null;
  }

  /** A run that answers this request started within the debounce time, in any process. */
  private async recentlyExamined(ontologyId: string, trigger: DoctorChangeTrigger): Promise<boolean> {
    const after = new Date(this.clock().getTime() - TRIGGER_DEBOUNCE_MS);
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, trigger: { in: HELD_BACK_BY[trigger] }, createdAt: { gt: after } },
      select: { id: true },
    });
    return run !== null;
  }
}

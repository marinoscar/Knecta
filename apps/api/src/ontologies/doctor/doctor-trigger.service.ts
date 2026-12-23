/**
 * Requests a quick check-up after a change (OD.13, #581): a semantic model
 * whose version rose, or a rebuilt ontology. The services that make the change
 * announce it as an event and wait for nothing; they do not know the Doctor.
 *
 * A request is dropped, not queued, when a check-up of the ontology is live or
 * a triggered one started less than five minutes ago. The daily check-up sees
 * what a dropped request would have. Never throws: a failure is logged with ids.
 */
import { ConflictException, Inject, Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { SEMANTIC_MODEL_CHANGED_EVENT, type SemanticModelChangedEvent } from '../../semantic-models/semantic-model-events';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ONTOLOGY_REBUILT_EVENT, type OntologyRebuiltEvent } from '../ontology-events';
import { NOT_A_BENCHMARK_ONTOLOGY, servesRequests, withStartLock } from './automatic-start';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';
import { DoctorRunService, errorLabel } from './doctor-run.service';
import { LIVE_RUN_STATUSES } from './doctor-run.types';
import { DEFAULT_DOCTOR_SWITCHES, SWITCH_COLUMNS } from './doctor-schedule.service';

/** At most one triggered check-up per ontology in this time. */
export const TRIGGER_DEBOUNCE_MS = 5 * 60_000;

export type DoctorChangeTrigger = 'model_change' | 'rebuild';

@Injectable()
export class DoctorTriggerService implements OnModuleDestroy {
  private readonly logger = new Logger(DoctorTriggerService.name);
  /** Ontologies whose request is being decided: a burst of edits is one request. */
  private readonly deciding = new Set<string>();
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
    await this.requestCheckup(ontologyId, 'rebuild', userId);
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
    if (this.stopping || !servesRequests(this.host) || this.deciding.has(ontologyId)) return null;
    this.deciding.add(ontologyId);
    try {
      if (!(await this.wanted(ontologyId))) return null;
      return await withStartLock(this.prisma, ontologyId, async () => {
        if (await this.recentlyExamined(ontologyId)) return null;
        return (await this.runs.startRun(ontologyId, { tier: 'quick', trigger, userId })).runId;
      });
    } catch (error) {
      // A run got there first, or the graph is being built
      if (!(error instanceof ConflictException)) {
        this.logger.warn(`Could not start a doctor run of ontology ${ontologyId} after a change (trigger=${trigger}, ${errorLabel(error)})`);
      }
      return null;
    } finally {
      this.deciding.delete(ontologyId);
    }
  }

  private async wanted(ontologyId: string): Promise<boolean> {
    if (!(await this.systemSettings.getSettings()).ontologyDoctor.enabled) return false;
    const ontology = await this.prisma.ontology.findFirst({
      where: { id: ontologyId, ...NOT_A_BENCHMARK_ONTOLOGY },
      select: { doctorSchedule: { select: SWITCH_COLUMNS } },
    });
    return ontology !== null && (ontology.doctorSchedule ?? DEFAULT_DOCTOR_SWITCHES).onChangeEnabled;
  }

  /** A run is live, or a triggered one started within the debounce time, in any process. */
  private async recentlyExamined(ontologyId: string): Promise<boolean> {
    const after = new Date(this.clock().getTime() - TRIGGER_DEBOUNCE_MS);
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: {
        ontologyId,
        OR: [{ status: { in: [...LIVE_RUN_STATUSES] } }, { trigger: { in: ['model_change', 'rebuild'] }, createdAt: { gt: after } }],
      },
      select: { id: true },
    });
    return run !== null;
  }
}

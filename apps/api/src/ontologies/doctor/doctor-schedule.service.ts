/**
 * The check-up switches of an ontology and when its next check-up is
 * (OD.13, #581). The times are system settings, the same for every ontology;
 * the switches are one row per ontology, and a missing row means the defaults.
 */
import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { OntologyDoctorSettings } from '../../common/schemas/settings.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { NOT_A_BENCHMARK_ONTOLOGY } from './automatic-start';
import { DoctorAlertService } from './doctor-alert.service';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';
import { DoctorPipeline } from './doctor-pipeline.service';
import { isDue, nextTick, slotOf } from './doctor-schedule';
import type { DoctorTier } from './doctor.types';
import type { DoctorScheduleSwitches } from './dto/doctor.dto';

/** What a missing `ontology_doctor_schedules` row means; the same as the column defaults. */
export const DEFAULT_DOCTOR_SWITCHES: DoctorScheduleSwitches = {
  quickEnabled: true,
  fullEnabled: false,
  onChangeEnabled: true,
  emailEnabled: false,
};

export const SWITCH_COLUMNS = { quickEnabled: true, fullEnabled: true, onChangeEnabled: true, emailEnabled: true } as const;

export interface DoctorScheduleView extends DoctorScheduleSwitches {
  /** Whether this deployment can send an email. When false, `emailEnabled` is stored and has no effect. */
  emailAvailable: boolean;
  quickTimeUtc: string;
  /** 0 is Sunday. */
  fullWeekday: number;
  fullTimeUtc: string;
  /** Null when no quick check-up is scheduled. */
  nextQuickAt: string | null;
  /** Null when no full examination is scheduled. */
  nextFullAt: string | null;
}

@Injectable()
export class DoctorScheduleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly pipeline: DoctorPipeline,
    private readonly alerts: DoctorAlertService,
    @Optional() @Inject(DOCTOR_CLOCK) private readonly clock: DoctorClock = () => new Date(),
  ) {}

  async getSchedule(ontologyId: string): Promise<DoctorScheduleView> {
    const switches = await this.switchesOf(ontologyId);
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    const { quickTimeUtc, fullWeekday, fullTimeUtc } = settings.schedule;
    return {
      ...switches,
      emailAvailable: this.alerts.emailAvailable(),
      quickTimeUtc,
      fullWeekday,
      fullTimeUtc,
      ...(await this.nextRuns(ontologyId, switches, settings)),
    };
  }

  async putSchedule(ontologyId: string, next: DoctorScheduleSwitches, userId: string): Promise<DoctorScheduleView> {
    const before = await this.switchesOf(ontologyId);
    const { quickEnabled, fullEnabled, onChangeEnabled, emailEnabled } = next;
    const switches: DoctorScheduleSwitches = { quickEnabled, fullEnabled, onChangeEnabled, emailEnabled };
    const changed = (Object.keys(switches) as (keyof DoctorScheduleSwitches)[]).filter((key) => switches[key] !== before[key]);
    if (changed.length > 0) {
      await this.prisma.$transaction([
        this.prisma.ontologyDoctorSchedule.upsert({
          where: { ontologyId },
          create: { ontologyId, ...switches, updatedByUserId: userId },
          update: { ...switches, updatedByUserId: userId },
        }),
        this.prisma.auditEvent.create({
          data: {
            actorUserId: userId,
            action: 'ontology.doctor_schedule_changed',
            targetType: 'ontology',
            targetId: ontologyId,
            meta: { ...switches, changed },
          },
        }),
      ]);
    }
    return this.getSchedule(ontologyId);
  }

  /** The next scheduled check-up of either tier. */
  async nextRunAt(ontologyId: string): Promise<string | null> {
    const switches = await this.switchesOf(ontologyId);
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    const { nextQuickAt, nextFullAt } = await this.nextRuns(ontologyId, switches, settings);
    return [nextQuickAt, nextFullAt].filter((at): at is string => at !== null).sort()[0] ?? null;
  }

  private async switchesOf(ontologyId: string): Promise<DoctorScheduleSwitches> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { doctorSchedule: { select: SWITCH_COLUMNS } },
    });
    if (!ontology) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    return ontology.doctorSchedule ?? DEFAULT_DOCTOR_SWITCHES;
  }

  private async nextRuns(
    ontologyId: string,
    switches: DoctorScheduleSwitches,
    settings: OntologyDoctorSettings,
  ): Promise<Pick<DoctorScheduleView, 'nextQuickAt' | 'nextFullAt'>> {
    const now = this.clock();
    const next = async (tier: DoctorTier, enabled: boolean): Promise<string | null> => {
      if (!enabled || !this.pipeline.supports(tier)) return null;
      const slot = slotOf(settings.schedule, tier, now);
      const runs = await this.prisma.ontologyDoctorRun.findMany({
        where: { ontologyId, tier, createdAt: { gte: slot.since } },
        select: { tier: true, trigger: true, status: true, createdAt: true },
      });
      return (isDue(runs, tier, slot.since) ? nextTick(now) : slot.next).toISOString();
    };
    const scheduled =
      settings.enabled &&
      settings.schedule.enabled &&
      (await this.prisma.ontology.count({ where: { id: ontologyId, status: 'ready', ...NOT_A_BENCHMARK_ONTOLOGY } })) > 0;
    if (!scheduled) return { nextQuickAt: null, nextFullAt: null };
    return { nextQuickAt: await next('quick', switches.quickEnabled), nextFullAt: await next('full', switches.fullEnabled) };
  }
}

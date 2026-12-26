/**
 * The check-up switches of an ontology and when its next check-up is
 * (OD.13, #581), and the schedule itself for administrators (TZ.8, #1158). The
 * times are system settings, the same for every ontology; the switches are one row per ontology, and a missing row means the defaults.
 */
import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  doctorClockSchedule,
  isDefaultDoctorSchedule,
  withDoctorUtcTimes,
  type DoctorScheduleSettings,
  type OntologyDoctorSettings,
} from '../../common/schemas/settings.schema';
import { scheduleSlot, utcClock, type ClockSchedule } from '../../common/time/schedule-slot';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { NOT_A_BENCHMARK_ONTOLOGY } from './automatic-start';
import { DoctorAlertService } from './doctor-alert.service';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';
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
  quickTime: string;
  quickTimeZone: string;
  /** 0 is Sunday; a weekday in `fullTimeZone`. */
  fullWeekday: number;
  fullTime: string;
  fullTimeZone: string;
  /** Deprecated: the UTC clock of the next slot. */
  quickTimeUtc: string;
  /** Deprecated. */
  fullTimeUtc: string;
  /** Null when no quick check-up is scheduled. */
  nextQuickAt: string | null;
  /** Null when no full examination is scheduled. */
  nextFullAt: string | null;
}

/** One of the two schedules as an administrator sees it. */
export interface DoctorGlobalScheduleEntry {
  time: string;
  timeZone: string;
  source: 'default' | 'set';
  /** Null when no change is recorded or the account is gone. Never an email address. */
  changedBy: { id: string; displayName: string | null } | null;
  changedAt: string | null;
  nextRunAt: string;
  /** The UTC clock of `nextRunAt`. */
  utcTime: string;
}

export interface DoctorGlobalScheduleView {
  enabled: boolean;
  quick: DoctorGlobalScheduleEntry;
  full: DoctorGlobalScheduleEntry & { weekday: number; utcWeekday: number };
}

export interface DoctorSchedulePreview {
  nextRunAt: string;
  utcTime: string;
  utcWeekday: number;
  adjusted: 'none' | 'skipped' | 'repeated';
}

@Injectable()
export class DoctorScheduleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly alerts: DoctorAlertService,
    @Optional() @Inject(DOCTOR_CLOCK) private readonly clock: DoctorClock = () => new Date(),
  ) {}

  async getSchedule(ontologyId: string): Promise<DoctorScheduleView> {
    const switches = await this.switchesOf(ontologyId);
    const settings = (await this.systemSettings.getSettings()).ontologyDoctor;
    const { quickTime, quickTimeZone, fullWeekday, fullTime, fullTimeZone, quickTimeUtc, fullTimeUtc } = withDoctorUtcTimes(
      settings.schedule,
      this.clock(),
    );
    return {
      ...switches,
      emailAvailable: this.alerts.emailAvailable(),
      quickTime,
      quickTimeZone,
      fullWeekday,
      fullTime,
      fullTimeZone,
      quickTimeUtc,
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

  /** The two schedules and their next slots, whatever the ontologies' switches say. */
  async getGlobalSchedule(): Promise<DoctorGlobalScheduleView> {
    const { schedule } = (await this.systemSettings.getSettings()).ontologyDoctor;
    const ids = [schedule.quickChangedByUserId, schedule.fullChangedByUserId].filter((id): id is string => !!id);
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, displayName: true, providerDisplayName: true },
        })
      : [];
    const now = this.clock();
    const entry = (tier: DoctorTier) => this.globalEntry(schedule, tier, users, now);
    const full = entry('full');
    return {
      enabled: schedule.enabled,
      quick: entry('quick'),
      full: { ...full, weekday: schedule.fullWeekday, utcWeekday: new Date(full.nextRunAt).getUTCDay() },
    };
  }

  /** When a schedule that is not saved yet would run next. */
  preview(schedule: ClockSchedule): DoctorSchedulePreview {
    const { next, adjusted } = scheduleSlot(schedule, this.clock());
    return { nextRunAt: next.toISOString(), utcTime: utcClock(next), utcWeekday: next.getUTCDay(), adjusted };
  }

  private globalEntry(
    schedule: DoctorScheduleSettings,
    tier: DoctorTier,
    users: { id: string; displayName: string | null; providerDisplayName: string | null }[],
    now: Date,
  ): DoctorGlobalScheduleEntry {
    const clockSchedule = doctorClockSchedule(schedule, tier);
    const { next } = scheduleSlot(clockSchedule, now);
    const user = users.find((u) => u.id === schedule[`${tier}ChangedByUserId`]);
    return {
      time: clockSchedule.time,
      timeZone: clockSchedule.timeZone,
      source: isDefaultDoctorSchedule(schedule, tier) ? 'default' : 'set',
      changedBy: user ? { id: user.id, displayName: user.displayName ?? user.providerDisplayName } : null,
      changedAt: schedule[`${tier}ChangedAt`] ?? null,
      nextRunAt: next.toISOString(),
      utcTime: utcClock(next),
    };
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
      if (!enabled) return null;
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

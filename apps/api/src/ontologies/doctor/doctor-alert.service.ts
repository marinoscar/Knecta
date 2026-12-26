/**
 * Tells administrators about a new breaking finding (OD.14, #582). Rules:
 * docs/specs/ONTOLOGY-DOCTOR.md, section 11.3.
 *
 * The run engine calls it once, in the process that completed the run and
 * after the result was stored, so a run is announced at most once and nothing
 * here can change it. A manual run is not announced: a person is looking at it.
 *
 * A message holds the ontology's name, a count, finding codes and the time the
 * run finished (in the zone of the administrator who gets it) only.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ROLES } from '../../common/constants/roles.constants';
import { formatZonedDateTime, isValidTimeZone, zonedDateKey } from '../../common/time/time-zone';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DoctorAcknowledgementService } from './doctor-acknowledgement.service';
import type { DoctorTrigger } from './doctor-run.types';
import type { DoctorSeverity } from './doctor.types';
import { previousCompletedRunId } from './previous-run';

/** How long a run waits for its messages to be sent. A slower channel goes on without it. */
export const ALERT_WAIT_MS = 10_000;

export interface CompletedDoctorRun {
  id: string;
  ontologyId: string;
  trigger: DoctorTrigger;
}

@Injectable()
export class DoctorAlertService {
  private readonly logger = new Logger(DoctorAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly acknowledgements: DoctorAcknowledgementService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  /** Whether this deployment can send an email. */
  emailAvailable(): boolean {
    return this.notifications.getEnabledChannels().includes('email');
  }

  /** One message per active administrator when the run has a new breaking finding. Rejects only when it cannot tell. */
  async announce(run: CompletedDoctorRun): Promise<void> {
    if (run.trigger === 'manual' || !this.emailAvailable()) return;
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: run.ontologyId },
      select: { name: true, doctorSchedule: { select: { emailEnabled: true } } },
    });
    if (!ontology?.doctorSchedule?.emailEnabled) return;

    const { codes, finishedAt } = await this.newBreakingFindings(run);
    if (codes.length === 0) return;
    const administrators = await this.prisma.user.findMany({
      where: { isActive: true, userRoles: { some: { role: { name: ROLES.ADMIN } } } },
      select: { id: true, userSettings: { select: { value: true } } },
    });

    const sending = Promise.allSettled(
      administrators.map(async ({ id: userId, userSettings }) => {
        try {
          await this.notifications.notify({
            title: `Ontology Doctor: ${ontology.name} needs treatment`,
            body: [
              `New breaking findings: ${codes.length} (${[...new Set(codes)].sort().join(', ')})`,
              ...(finishedAt ? [checkedLine(finishedAt, savedZone(userSettings?.value))] : []),
            ].join('\n'),
            module: 'ontologies',
            severity: 'error',
            clickUrl: this.doctorUrl(run.ontologyId),
            userId,
          });
        } catch (error) {
          this.logger.warn(
            `Could not notify user ${userId} of doctor run ${run.id} of ontology ${run.ontologyId} (${error instanceof Error ? error.name : typeof error})`,
          );
        }
      }),
    );
    const inTime = await withinLimit(sending);
    this.logger.log(
      `Doctor run ${run.id} of ontology ${run.ontologyId}: ${codes.length} new breaking findings, ${administrators.length} administrators notified${inTime ? '' : ' (still sending)'}`,
    );
  }

  /**
   * The breaking findings that stand on their own, are not acknowledged and
   * are not in the completed run before this one (their codes), with the time
   * the run finished; null when there are none or it is not stored. Without
   * such a run every one is new: nobody has been told of them. A carried
   * finding was in an earlier run.
   */
  private async newBreakingFindings({
    id: runId,
    ontologyId,
  }: CompletedDoctorRun): Promise<{ codes: string[]; finishedAt: Date | null }> {
    const breaking = await this.prisma.ontologyDoctorFinding.findMany({
      where: { runId, severity: 'breaking' satisfies DoctorSeverity, causedBy: null, carriedFromRunId: null, carriedFromCheckedAt: null },
      select: { fingerprint: true, code: true },
    });
    if (breaking.length === 0) return { codes: [], finishedAt: null };
    const { createdAt, finishedAt } = await this.prisma.ontologyDoctorRun.findUniqueOrThrow({
      where: { id: runId },
      select: { createdAt: true, finishedAt: true },
    });
    const [acknowledged, previousRunId] = await Promise.all([
      this.acknowledgements.inForce(ontologyId),
      previousCompletedRunId(this.prisma, { id: runId, ontologyId, createdAt }),
    ]);
    const before = previousRunId
      ? await this.prisma.ontologyDoctorFinding.findMany({
          where: { runId: previousRunId, fingerprint: { in: breaking.map((f) => f.fingerprint) } },
          select: { fingerprint: true },
        })
      : [];
    const known = new Set(before.map((f) => f.fingerprint));
    const fresh = breaking.filter((f) => !known.has(f.fingerprint) && !acknowledged.has(f.fingerprint));
    return { codes: fresh.map((f) => f.code), finishedAt };
  }

  private doctorUrl(ontologyId: string): string {
    const appUrl = (this.config.get<string>('appUrl') ?? '').replace(/\/+$/, '');
    return `${appUrl}/ontologies/${ontologyId}?section=doctor`;
  }
}

/** The zone a person saved in their settings, or null. */
function savedZone(settings: unknown): string | null {
  const zone = (settings as { timeZone?: unknown } | null | undefined)?.timeZone;
  return typeof zone === 'string' && isValidTimeZone(zone) ? zone : null;
}

/**
 * `Checked Dec 26, 2026, 06:00 America/Mexico_City (12:00 UTC).`, with the UTC
 * date too when that day differs; `Checked Dec 26, 2026, 12:00 UTC.` without a zone.
 */
function checkedLine(at: Date, zone: string | null): string {
  const utc = formatZonedDateTime(at, 'UTC');
  if (!zone || zone === 'UTC') return `Checked ${utc} UTC.`;
  const sameDay = zonedDateKey(at, zone) === zonedDateKey(at, 'UTC');
  // The clock time is the last five characters
  return `Checked ${formatZonedDateTime(at, zone)} ${zone} (${sameDay ? utc.slice(-5) : utc} UTC).`;
}

/** False when the time is up first; the work then goes on. */
async function withinLimit(work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ALERT_WAIT_MS);
  });
  try {
    return await Promise.race([work.then(() => true as const), limit]);
  } finally {
    clearTimeout(timer);
  }
}

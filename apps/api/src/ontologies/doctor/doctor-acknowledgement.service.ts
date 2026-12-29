/**
 * Acknowledged findings (OD.11, #579). Design record:
 * docs/research/ontology-doctor.md, section 6.2.
 *
 * An acknowledgement belongs to an ontology and a fingerprint, and is in force
 * until its end time. It says how the latest completed run is read now
 * (`doctor-read.service.ts`): no stored run or finding is changed, and an
 * older run is always read as it was recorded.
 */
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import { PrismaService } from '../../prisma/prisma.service';
import { DOCTOR_CLOCK, type DoctorClock } from './doctor-clock';

const DAY_MS = 24 * 60 * 60 * 1000;
/** `findingFingerprint`: sha256 in hex. */
const FINGERPRINT = /^[0-9a-f]{64}$/;

export interface AcknowledgementInForce {
  until: Date;
  /** Null once the user who acknowledged it was deleted. */
  byUserId: string | null;
}

/** By fingerprint. */
export type AcknowledgementsInForce = ReadonlyMap<string, AcknowledgementInForce>;

@Injectable()
export class DoctorAcknowledgementService {
  private readonly logger = new Logger(DoctorAcknowledgementService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DOCTOR_CLOCK) private readonly now: DoctorClock,
  ) {}

  /** Snoozes a finding of the latest completed run from now on; replaces the acknowledgement it has. */
  async acknowledge(ontologyId: string, fingerprint: string, days: number, userId: string): Promise<{ fingerprint: string; until: string }> {
    await this.requireOntology(ontologyId);
    const code = await this.codeInLatestRun(ontologyId, fingerprint);
    if (code === null) throw new NotFoundException('The latest check-up of this ontology has no finding with this fingerprint');

    const now = this.now();
    const snoozedUntil = new Date(now.getTime() + days * DAY_MS);
    const values = { snoozedUntil, acknowledgedByUserId: userId, createdAt: now };
    await this.prisma.$transaction([
      this.prisma.ontologyDoctorAcknowledgement.upsert({
        where: { ontologyId_fingerprint: { ontologyId, fingerprint } },
        create: { ontologyId, fingerprint, ...values },
        update: values,
      }),
      this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'ontology.doctor_finding_acknowledged',
          targetType: 'ontology',
          targetId: ontologyId,
          meta: { fingerprint, code, days },
        },
      }),
    ]);
    this.logger.log(`Doctor finding ${fingerprint} (${code}) of ontology ${ontologyId} acknowledged for ${days} days`);
    return { fingerprint, until: snoozedUntil.toISOString() };
  }

  /** The finding counts again. Also succeeds when there is nothing to remove. */
  async remove(ontologyId: string, fingerprint: string): Promise<void> {
    await this.requireOntology(ontologyId);
    if (!FINGERPRINT.test(fingerprint)) return;
    const { count } = await this.prisma.ontologyDoctorAcknowledgement.deleteMany({ where: { ontologyId, fingerprint } });
    if (count > 0) this.logger.log(`Acknowledgement of doctor finding ${fingerprint} of ontology ${ontologyId} removed`);
  }

  /** The run acknowledgements apply to. */
  async latestCompletedRunId(ontologyId: string): Promise<string | null> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, status: 'completed' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    return run?.id ?? null;
  }

  async inForce(ontologyId: string): Promise<AcknowledgementsInForce> {
    return (await this.inForceByOntology([ontologyId])).get(ontologyId) ?? new Map();
  }

  /** In one query. An ontology that has none is left out. */
  async inForceByOntology(ontologyIds: string[]): Promise<ReadonlyMap<string, AcknowledgementsInForce>> {
    const rows = await this.prisma.ontologyDoctorAcknowledgement.findMany({
      where: { ontologyId: { in: ontologyIds }, snoozedUntil: { gt: this.now() } },
      select: { ontologyId: true, fingerprint: true, snoozedUntil: true, acknowledgedByUserId: true },
    });
    const byOntology = new Map<string, Map<string, AcknowledgementInForce>>();
    for (const row of rows) {
      const own = byOntology.get(row.ontologyId) ?? new Map<string, AcknowledgementInForce>();
      byOntology.set(row.ontologyId, own.set(row.fingerprint, { until: row.snoozedUntil, byUserId: row.acknowledgedByUserId }));
    }
    return byOntology;
  }

  private async codeInLatestRun(ontologyId: string, fingerprint: string): Promise<string | null> {
    if (!FINGERPRINT.test(fingerprint)) return null;
    const runId = await this.latestCompletedRunId(ontologyId);
    if (!runId) return null;
    const finding = await this.prisma.ontologyDoctorFinding.findFirst({ where: { runId, fingerprint }, select: { code: true } });
    return finding?.code ?? null;
  }

  private async requireOntology(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
  }
}

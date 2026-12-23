/**
 * The download of a check-up (OD.12, #580). Reads the stored run and audits
 * the export with ids and counts only; `doctor-export.ts` decides what is in
 * the file.
 */
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { reportFilename, toReportJson, toReportMarkdown } from './doctor-export';
import { DoctorReadService } from './doctor-read.service';
import type { DoctorExportFormat } from './dto/doctor.dto';

/** Sent as an attachment, never in the `{ data }` envelope. */
export interface DoctorExportFile {
  filename: string;
  contentType: string;
  body: string;
}

@Injectable()
export class DoctorExportService {
  private readonly logger = new Logger(DoctorExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly read: DoctorReadService,
  ) {}

  async exportRun(ontologyId: string, runId: string, format: DoctorExportFormat, userId: string): Promise<DoctorExportFile> {
    const { ontology, run, findings } = await this.read.getRunWithFindings(ontologyId, runId);
    const { verdict, finishedAt } = run;
    if (run.status !== 'completed' || !verdict || !finishedAt) {
      // A run without a result has no findings: a file of it would read as "no problems"
      throw new ConflictException({ code: 'DOCTOR_NOT_COMPLETED', message: 'Only a completed check-up can be exported' });
    }
    const completed = { ...run, verdict, finishedAt };
    const file: DoctorExportFile = {
      filename: reportFilename(ontology.name, finishedAt, format),
      ...(format === 'md'
        ? { contentType: 'text/markdown; charset=utf-8', body: toReportMarkdown(completed, findings, ontology) }
        : { contentType: 'application/json; charset=utf-8', body: `${JSON.stringify(toReportJson(completed, findings, ontology), null, 2)}\n` }),
    };
    await this.audit(ontologyId, userId, { runId, format, findingCount: findings.length });
    return file;
  }

  /** A failed audit write never fails the download. */
  private async audit(ontologyId: string, userId: string, meta: { runId: string; format: DoctorExportFormat; findingCount: number }): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId: userId, action: 'ontology.doctor_exported', targetType: 'ontology', targetId: ontologyId, meta },
      });
    } catch (error) {
      this.logger.warn(`Audit ontology.doctor_exported for run ${meta.runId} not written (${error instanceof Error ? error.name : 'unknown error'})`);
    }
  }
}

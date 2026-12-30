/**
 * What the check and the import of an ontology file have in common, a workbook
 * (XL.8) or a YAML or JSON document (OSL.8): what refuses one before a job
 * starts, and the code a refusal of the write ends a job with.
 */
import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import { ExcelJobError, type ExcelJobFormat } from '../../excel-jobs/excel-job';
import type { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { isRunning, ONTOLOGY_BUILDING } from '../build/ontology-build.service';
import { assertNotDeleting } from '../deletion/deletion-guard';
import type { OntologyWorkbookReport } from './excel/ontology-report';

export interface FileImportBody {
  checkJobId: string;
  acceptOutdated?: boolean;
  dataLinks?: 'use_fitting' | 'leave_out';
}

/** 404, 409 `ONTOLOGY_DELETING` or `ONTOLOGY_BUILDING`. */
export async function requireImportable(prisma: PrismaService, id: string): Promise<void> {
  const ontology = await prisma.ontology.findUnique({
    where: { id },
    select: { status: true, build: { select: { kind: true, status: true } } },
  });
  if (!ontology) throw itemNotFound('ontology', id);
  assertNotDeleting(ontology);
  if (isRunning(ontology as Parameters<typeof isRunning>[0])) {
    throw new ConflictException({ code: ONTOLOGY_BUILDING, message: 'The ontology is being built. Try again when the build has ended.' });
  }
}

/**
 * The completed check an import applies, and the layer version it read: 404
 * `EXCEL_JOB_NOT_FOUND`, 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`,
 * `WORKBOOK_OUTDATED`, `LAYER_VERSION_STALE`.
 */
export async function importableCheck(
  prisma: PrismaService,
  jobs: ExcelJobsService,
  ontologyId: string,
  body: FileImportBody,
  userId: string,
  format: ExcelJobFormat,
): Promise<{ jobId: string; version: number }> {
  const check = await jobs.get({ ontologyId }, body.checkJobId, { id: userId }, format);
  if (check.kind !== 'check') throw new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
  const report = check.report as OntologyWorkbookReport | null;
  if (check.progress.status !== 'completed' || !report) {
    throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
  }
  if (!report.valid) {
    throw new ConflictException({ code: 'CHECK_HAS_PROBLEMS', message: 'This file has problems; fix them and check it again' });
  }
  if (report.outdated && body.acceptOutdated !== true) {
    throw new ConflictException({
      code: 'WORKBOOK_OUTDATED',
      message: 'The ontology changed after this file was exported. Look at the changes, then import with acceptOutdated.',
      details: { fileVersion: report.outdated.fileVersion, currentVersion: report.outdated.currentVersion },
    });
  }
  const row = await prisma.excelJob.findUniqueOrThrow({ where: { id: check.jobId }, select: { subjectVersion: true } });
  const version = row.subjectVersion!;
  const model = await prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
  const current = model?.version ?? 0;
  if (version !== current) {
    throw new ConflictException({
      code: 'LAYER_VERSION_STALE',
      message: 'The ontology changed since the file was checked; check it again',
      details: { layerVersion: current },
    });
  }
  return { jobId: check.jobId, version };
}

/** A refusal of the write as the code of the job; anything else as it is. */
export function jobErrorOf(error: unknown): unknown {
  if (error instanceof Error && error.name === 'WorkbookRefused') return new ExcelJobError('import_refused');
  if (!(error instanceof HttpException)) return error;
  const response = error.getResponse() as { code?: string; details?: { reason?: string } } | null;
  if (response?.code === 'ONTOLOGY_DELETING') return new ExcelJobError('subject_deleting');
  if (response?.details?.reason === 'stale' || response?.details?.reason === 'concurrent_write') return new ExcelJobError('version_stale');
  if (response?.code === 'BULK_TIMEOUT') return new ExcelJobError('write_too_slow');
  return error.getStatus() === 422 ? new ExcelJobError('import_refused') : error;
}

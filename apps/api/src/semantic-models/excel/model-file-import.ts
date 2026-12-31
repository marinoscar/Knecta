/**
 * What the import of a file into a semantic model checks before a job starts,
 * of a workbook (XL.5) or of a YAML or JSON document (OSL.14).
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { itemNotFound } from '../../access/access-items';
import type { ExcelJobFormat } from '../../excel-jobs/excel-job';
import type { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import type { ModelWorkbookReport } from './model-report';

/** 404, 409 `SEMANTIC_MODEL_DELETING`. */
export async function requireModel(prisma: PrismaService, id: string) {
  const model = await prisma.semanticModel.findUnique({ where: { id }, select: { status: true, modelVersion: true } });
  if (!model) throw itemNotFound('semantic_model', id);
  assertModelNotDeleting(model);
  return model;
}

/**
 * The completed check an import applies, its report and the model version it
 * read: 404 `EXCEL_JOB_NOT_FOUND`, 409 `CHECK_NOT_COMPLETED`,
 * `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED`, `MODEL_VERSION_STALE`.
 */
export async function importableModelCheck(
  prisma: PrismaService,
  jobs: ExcelJobsService,
  semanticModelId: string,
  body: { checkJobId: string; acceptOutdated?: boolean },
  userId: string,
  format: ExcelJobFormat,
): Promise<{ jobId: string; version: number; report: ModelWorkbookReport }> {
  const model = await requireModel(prisma, semanticModelId);
  const check = await jobs.get({ semanticModelId }, body.checkJobId, { id: userId }, format);
  if (check.kind !== 'check') throw new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
  const report = check.report as ModelWorkbookReport | null;
  if (check.progress.status !== 'completed' || !report) {
    throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
  }
  if (!report.valid) {
    throw new ConflictException({
      code: 'CHECK_HAS_PROBLEMS',
      message: format === 'xlsx' ? 'Rows of this file need fixing; fix them and check it again' : 'This file has problems; fix them and check it again',
    });
  }
  if (report.outdated && body.acceptOutdated !== true) {
    throw new ConflictException({
      code: 'WORKBOOK_OUTDATED',
      message: 'The model changed after this file was exported. Look at the changes, then import with acceptOutdated.',
      details: { fileVersion: report.outdated.fileVersion, currentVersion: report.outdated.currentVersion },
    });
  }
  const row = await prisma.excelJob.findUniqueOrThrow({ where: { id: check.jobId }, select: { subjectVersion: true } });
  const version = row.subjectVersion!;
  if (version !== model.modelVersion) {
    throw new ConflictException({
      code: 'MODEL_VERSION_STALE',
      message: 'The semantic model changed since the file was checked; check it again',
      details: { modelVersion: model.modelVersion },
    });
  }
  return { jobId: check.jobId, version, report };
}

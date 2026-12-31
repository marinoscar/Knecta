/**
 * The workbook of a semantic model (XL.4, #1261; `docs/specs/EXCEL-WORKBOOKS.md`):
 * the export job, the blank template and the person's own jobs on a model.
 *
 * An export reads the model and writes nothing to it, but the element rows of a
 * model that has none yet: their ids are the Knecta ID of each row. Logs and the
 * audit hold ids and counts only.
 */
import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { WorkbookProcess } from '../../common/excel/workbook-process';
import { ExcelJobError, type ExcelJobFile, type ExcelJobKind } from '../../excel-jobs/excel-job';
import { excelExportWork, WorkbookTemplate, type ExcelExportContent } from '../../excel-jobs/excel-export';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../prisma/prisma.service';
import { assertModelNotDeleting, holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { elementId } from '../elements/element-document';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { semanticModelExportFileName } from '../export-file-name';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import { MODEL_SHEET_KEYS, modelWorkbook, templateWorkbook } from './model-workbook';

export const MODEL_TEMPLATE_FILE_NAME = 'knecta-semantic-model-template.xlsx';

@Injectable()
export class SemanticModelExcelService {
  private readonly exports = new ExcelRateLimit('excel.model.export');
  private readonly blank = new WorkbookTemplate(MODEL_TEMPLATE_FILE_NAME, templateWorkbook);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly workbooks: WorkbookProcess,
    private readonly elements: SemanticModelElementsService,
    private readonly sources: SemanticModelSourcesService,
  ) {}

  template(): Promise<ExcelJobFile> {
    return this.blank.file(this.workbooks);
  }

  /** Starts the export in the background: 404, 409 `MODEL_EMPTY`, `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`, 429. */
  async export(semanticModelId: string, userId: string) {
    await this.exports.assert(userId);
    const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { status: true, model: true } });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    return this.jobs.start({
      kind: 'export',
      subject: { semanticModelId },
      userId,
      guard: (tx) => holdModelUnlessDeleting(tx, semanticModelId),
      work: excelExportWork(
        this.workbooks,
        () => this.content(semanticModelId),
        ({ counts }) =>
          this.prisma.auditEvent.create({
            data: {
              actorUserId: userId,
              action: 'semantic_model.exported',
              targetType: 'semantic_model',
              targetId: semanticModelId,
              meta: { semanticModelId, format: 'xlsx', ...counts } as Prisma.InputJsonValue,
            },
          }),
      ),
    });
  }

  latest(semanticModelId: string, kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest({ semanticModelId }, kind, userId);
  }

  job(semanticModelId: string, jobId: string, userId: string) {
    return this.jobs.get({ semanticModelId }, jobId, { id: userId });
  }

  cancel(semanticModelId: string, jobId: string, userId: string) {
    return this.jobs.cancel({ semanticModelId }, jobId, { id: userId });
  }

  file(semanticModelId: string, jobId: string, userId: string) {
    return this.jobs.file({ semanticModelId }, jobId, { id: userId });
  }

  /** What the workbook holds, read as the model stood at one moment. */
  private async content(semanticModelId: string): Promise<ExcelExportContent> {
    const first = await this.elements.ensureRows(semanticModelId);
    if (first.status === 'deleting') throw new ExcelJobError('subject_deleting');
    const sources = await this.sources.sourcesOf(semanticModelId);
    // One snapshot: the ids, the document and the version belong together
    const [model, rows] = await this.prisma.$transaction(
      async (tx) => [
        await tx.semanticModel.findUniqueOrThrow({
          where: { id: semanticModelId },
          select: { name: true, description: true, model: true, modelVersion: true },
        }),
        await tx.semanticModelElement.findMany({ where: { semanticModelId, inModel: true }, select: { id: true, kind: true, key: true } }),
      ] as const,
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const workbook = modelWorkbook({
      modelId: semanticModelId,
      modelName: model.name,
      description: model.description,
      version: model.modelVersion,
      exportedAt: new Date(),
      document: model.model,
      ids: new Map(rows.map((row) => [elementId(row.kind, row.key), row.id])),
      sources,
      connections: [...new Set(sources.map((source) => source.connectionName))],
      ontologies: await this.prisma.ontology.count({ where: { semanticModelId } }),
    });
    const rowsOf = new Map(workbook.sheets.map((sheet) => [sheet.spec.key, sheet.rows.length]));
    return {
      workbook,
      fileName: semanticModelExportFileName(model.name, '0.1.1', 'xlsx'),
      version: model.modelVersion,
      counts: Object.fromEntries(MODEL_SHEET_KEYS.map((key) => [key, rowsOf.get(key) ?? 0])),
    };
  }
}

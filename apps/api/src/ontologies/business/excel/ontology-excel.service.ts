/**
 * The workbook of an ontology's business concepts (XL.7, #1264;
 * `docs/specs/EXCEL-WORKBOOKS.md`): the export job, the blank template and the
 * person's own jobs on an ontology.
 *
 * An export reads the business layer and writes nothing to it. It does not reach
 * the write service. Logs and the audit hold ids and counts only.
 */
import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../../access/access-items';
import { WorkbookProcess } from '../../../common/excel/workbook-process';
import type { ExcelJobFile, ExcelJobKind } from '../../../excel-jobs/excel-job';
import { excelExportWork, WorkbookTemplate, type ExcelExportContent } from '../../../excel-jobs/excel-export';
import { ExcelJobsService } from '../../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../../prisma/prisma.service';
import { SemanticModelSourcesService } from '../../../semantic-models/sources/semantic-model-sources.service';
import { assertNotDeleting, lockUnlessDeleting } from '../../deletion/deletion-guard';
import { BusinessOntologyReadService, fileStem } from '../business-ontology-read.service';
import { hereModel, type MaySeeSemanticModel } from '../here-model';
import { ontologyTemplate, ontologyWorkbook, type OntologyWorkbookInput } from './ontology-workbook';

export const ONTOLOGY_TEMPLATE_FILE_NAME = 'knecta-ontology-template.xlsx';

/** One snapshot of a large layer is read in pages: more than the 5 s of a transaction by default. It only reads. */
const SNAPSHOT = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 40_000 };

@Injectable()
export class OntologyExcelService {
  private readonly exports = new ExcelRateLimit('excel.ontology.export');
  private readonly blank = new WorkbookTemplate(ONTOLOGY_TEMPLATE_FILE_NAME, ontologyTemplate);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly workbooks: WorkbookProcess,
    private readonly reader: BusinessOntologyReadService,
    private readonly sources: SemanticModelSourcesService,
  ) {}

  template(): Promise<ExcelJobFile> {
    return this.blank.file(this.workbooks);
  }

  /** Starts the export in the background: 404, 409 `BUSINESS_MODEL_EMPTY`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`, 429. */
  async export(ontologyId: string, userId: string, maySeeSemanticModel: MaySeeSemanticModel) {
    await this.exports.assert(userId);
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    assertNotDeleting(ontology);
    // The workbook holds entity concepts; value types are the kinds of their attributes
    if ((await this.prisma.ontologyConcept.count({ where: { ontologyId, type: 'entity' } })) === 0) {
      throw new ConflictException({ code: 'BUSINESS_MODEL_EMPTY', message: 'The ontology has no business concepts' });
    }

    return this.jobs.start({
      kind: 'export',
      subject: { ontologyId },
      userId,
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: excelExportWork(
        this.workbooks,
        () => this.content(ontologyId, maySeeSemanticModel),
        ({ counts }) =>
          this.prisma.auditEvent.create({
            data: {
              actorUserId: userId,
              action: 'ontology.business_exported',
              targetType: 'ontology',
              targetId: ontologyId,
              meta: { ontologyId, format: 'xlsx', ...counts } as Prisma.InputJsonValue,
            },
          }),
      ),
    });
  }

  latest(ontologyId: string, kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest({ ontologyId }, kind, userId);
  }

  job(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.get({ ontologyId }, jobId, { id: userId });
  }

  cancel(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.cancel({ ontologyId }, jobId, { id: userId });
  }

  file(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.file({ ontologyId }, jobId, { id: userId });
  }

  /** What the workbook holds, read as the layer stood at one moment. */
  private async content(ontologyId: string, maySeeSemanticModel: MaySeeSemanticModel): Promise<ExcelExportContent> {
    // The semantic model too, else the data columns cannot tell a status or a declared relationship
    const layer = await this.prisma.$transaction(
      (tx) => this.reader.loadLayer(ontologyId, { withSemanticModel: true, client: tx }),
      SNAPSHOT,
    );
    const workbook = ontologyWorkbook({ layer, exportedAt: new Date(), model: await this.modelOf(layer.ontology.semanticModelId ?? null, maySeeSemanticModel) });
    const [domains, concepts, attributes, relationships] = workbook.sheets.map((sheet) => sheet.rows.length);
    return {
      workbook,
      fileName: `${fileStem(layer.ontology.name)}.xlsx`,
      version: layer.model?.version ?? 0,
      counts: { domains, concepts, attributes, relationships },
    };
  }

  /** The semantic model the workbook names, with its connections; nothing of one the person may not use. */
  private async modelOf(semanticModelId: string | null, maySeeSemanticModel: MaySeeSemanticModel): Promise<OntologyWorkbookInput['model']> {
    const model = await hereModel(this.prisma, semanticModelId, maySeeSemanticModel);
    if (!model) return null;
    if (model.hidden) return 'hidden';
    const connections = [...new Set((await this.sources.sourcesOf(model.id)).map((s) => s.connectionName))];
    return { id: model.id, name: model.name, version: model.version, connections };
  }
}

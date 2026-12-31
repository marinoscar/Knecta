/**
 * The export of an ontology package (OSL.10, #1513; `docs/specs/ONTOLOGY.md`,
 * "Package"): a background job of format `package` that reads the ontology, its
 * data links and its semantic model as they stood at one moment.
 *
 * It writes nothing to either. A person who may not use the semantic model gets
 * no package and no file. Logs, the job and the audit hold ids and counts only.
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { itemNotFound } from '../../access/access-items';
import { ExcelJobError, type ExcelJob, type ExcelJobFile } from '../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../prisma/prisma.service';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../../semantic-models/sources/source-rows';
import {
  BusinessOntologyReadService,
  fileStem,
  mappingExportDocument,
  ontologyExportDocument,
} from '../business/business-ontology-read.service';
import type { MaySeeSemanticModel } from '../business/here-model';
import { assertNotDeleting, lockUnlessDeleting } from '../deletion/deletion-guard';
import { PACKAGE_ENTRIES, PACKAGE_EXTENSION } from './package-format';
import { packageModelDocument, packageTables } from './package-model';
import { writePackage, type PackageContent } from './package-write';

/** One snapshot of a large layer is read in pages: more than the 5 s of a transaction by default. It only reads. */
const SNAPSHOT = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 40_000 };

@Injectable()
export class OntologyPackageService {
  private readonly exports = new ExcelRateLimit('package.ontology.export');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly reader: BusinessOntologyReadService,
  ) {}

  /** Starts the export: 404, 403 `PACKAGE_MODEL_NO_ACCESS`, 409 `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`, 429. */
  async export(ontologyId: string, userId: string, maySeeSemanticModel: MaySeeSemanticModel) {
    await this.exports.assert(userId);
    await this.assertMayTake(ontologyId, maySeeSemanticModel);
    return this.jobs.start({
      kind: 'export',
      format: 'package',
      subject: { ontologyId },
      userId,
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: (job) => this.work(job, ontologyId, userId, maySeeSemanticModel),
    });
  }

  latest(ontologyId: string, userId: string) {
    return this.jobs.latest({ ontologyId }, 'export', userId, 'package');
  }

  job(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.get({ ontologyId }, jobId, { id: userId }, 'package');
  }

  cancel(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.cancel({ ontologyId }, jobId, { id: userId }, 'package');
  }

  /** The file of a completed export, for a person who may still use the semantic model. */
  async file(ontologyId: string, jobId: string, userId: string, maySeeSemanticModel: MaySeeSemanticModel): Promise<ExcelJobFile> {
    // Another person's job is 404 before anything is said of the model
    await this.jobs.get({ ontologyId }, jobId, { id: userId }, 'package');
    await this.assertMayTake(ontologyId, maySeeSemanticModel);
    return this.jobs.file({ ontologyId }, jobId, { id: userId }, 'package');
  }

  /** The ontology is there and not being deleted, and the person may use its model. The refusal never names it. */
  private async assertMayTake(ontologyId: string, maySeeSemanticModel: MaySeeSemanticModel): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { status: true, semanticModelId: true },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    assertNotDeleting(ontology);
    if (ontology.semanticModelId && !(await maySeeSemanticModel(ontology.semanticModelId))) {
      throw new ForbiddenException({
        code: 'PACKAGE_MODEL_NO_ACCESS',
        message: 'You cannot use the semantic model of this ontology, so you cannot export it with the ontology',
      });
    }
  }

  private async work(job: ExcelJob, ontologyId: string, userId: string, maySeeSemanticModel: MaySeeSemanticModel): Promise<void> {
    const content = await this.content(job, ontologyId, maySeeSemanticModel);
    const { ontology, semanticModel } = content;
    job.record({
      subjectVersion: ontology.layerVersion,
      fileVersion: ontology.layerVersion,
      counts: { concepts: ontology.concepts, tables: semanticModel?.tables ?? 0 },
    });

    await job.stepStarted('write_package');
    const bytes = await writePackage(content);
    await job.stepEnded('write_package', 'done');

    await job.stepStarted('store_file');
    await job.storeFile({ bytes, name: `${fileStem(ontology.name)}${PACKAGE_EXTENSION}` });
    await job.stepEnded('store_file', 'done');

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'ontology.package_exported',
        targetType: 'ontology',
        targetId: ontologyId,
        meta: {
          ontologyId,
          semanticModelId: semanticModel?.id ?? null,
          layerVersion: ontology.layerVersion,
          semanticModelVersion: semanticModel?.version ?? null,
          concepts: ontology.concepts,
          tables: semanticModel?.tables ?? 0,
          bytes: bytes.length,
        },
      },
    });
  }

  /** The ontology and the model in one repeatable-read transaction, so that they belong together. */
  private content(job: ExcelJob, ontologyId: string, maySeeSemanticModel: MaySeeSemanticModel): Promise<PackageContent> {
    const exportedAt = new Date();
    return this.prisma.$transaction(async (tx) => {
      await job.stepStarted('read_content');
      const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true, client: tx });
      const row = await tx.ontology.findUniqueOrThrow({ where: { id: ontologyId }, select: { status: true } });
      if (row.status === 'deleting') throw new ExcelJobError('subject_deleting');
      const ontology = {
        id: ontologyId,
        name: layer.ontology.name,
        layerVersion: layer.model?.version ?? 0,
        concepts: layer.concepts.filter((c) => c.document.type === 'EntityType').length,
      };
      const documents = { ontology: ontologyExportDocument(layer, ontologyId, exportedAt), mapping: null, semanticModel: null };
      await job.stepEnded('read_content', 'done');

      const { semanticModelId } = layer.ontology;
      if (!semanticModelId) {
        await job.skip('read_model', 'not_needed');
        return { exportedAt, ontology, semanticModel: null, documents };
      }
      await job.stepStarted('read_model');
      // Asked again: the access may have been taken away since the job was started
      if (!(await maySeeSemanticModel(semanticModelId))) throw new ExcelJobError('package_model_no_access');
      const model = await tx.semanticModel.findUniqueOrThrow({
        where: { id: semanticModelId },
        select: { name: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
      });
      const document = packageModelDocument(layer.ontology.semanticModel);
      const semanticModel = {
        id: semanticModelId,
        name: model.name,
        version: model.modelVersion,
        ...packageTables(document, toModelSources(model.sources)),
      };
      const mapping = layer.mappings.length
        ? mappingExportDocument(layer, ontologyId, {
            model: { id: semanticModelId, name: model.name, version: model.modelVersion },
            ontologyIri: `./${PACKAGE_ENTRIES.ontology}`,
            semanticModelIri: () => `./${PACKAGE_ENTRIES.semanticModel}`,
            at: exportedAt,
          })
        : null;
      job.advance('read_model', semanticModel.tables, semanticModel.tables);
      await job.stepEnded('read_model', 'done');
      return { exportedAt, ontology, semanticModel, documents: { ...documents, mapping, semanticModel: document } };
    }, SNAPSHOT);
  }
}

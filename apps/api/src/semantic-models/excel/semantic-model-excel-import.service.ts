/**
 * The check and the import of a semantic model workbook (XL.5, #1262;
 * `docs/specs/EXCEL-WORKBOOKS.md`), as background jobs. A check changes nothing
 * and stores a report; the import reads the stored file again, repeats every
 * check and writes through the import of a document.
 *
 * Logs, the audit and a job's steps and counts hold ids, codes and numbers
 * only: never a cell, a name of an element or of a file, or a person's name.
 */
import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { WorkbookProcess } from '../../common/excel/workbook-process';
import type { ReadWorkbook } from '../../common/excel/workbook.types';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobMode } from '../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../prisma/prisma.service';
import { assertModelNotDeleting, holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { elementId, type ElementKind } from '../elements/element-document';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { SemanticModelInterchangeService, type WorkbookImportResult } from '../interchange/semantic-model-interchange.service';
import { NO_IMPACT } from '../interchange/import-impact';
import { formulaEngineOfDataset } from '../sources/run-sources';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import {
  MAX_REPORTED,
  countChanges,
  modelDocumentOr,
  orderChanges,
  orderProblems,
  placeProblems,
  type ModelWorkbookReport,
  type ReportChange,
} from './model-report';
import { overlayModelYielding, type ModelOverlayResult } from './model-overlay';
import { MODEL_FORMAT } from './model-workbook';
import { changedSince } from './workbook-outdated';
import { readModelWorkbook } from './read-model-workbook';

interface ReadModel {
  name: string;
  document: unknown;
  version: number;
  ids: Map<string, string>;
}

/** What a check and an import both do with the file: read it, and lay it over the model. */
interface Laid {
  model: ReadModel;
  sources: Awaited<ReturnType<SemanticModelSourcesService['sourcesOf']>>;
  overlay: ModelOverlayResult;
  file: ModelWorkbookReport['file'];
  /** The version the file was exported from, when it is of this model and older. */
  olderVersion: number | null;
  foreign: boolean;
}

@Injectable()
export class SemanticModelExcelImportService {
  private readonly checks = new ExcelRateLimit('excel.model.check');
  private readonly imports = new ExcelRateLimit('excel.model.import');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly workbooks: WorkbookProcess,
    private readonly elements: SemanticModelElementsService,
    private readonly sources: SemanticModelSourcesService,
    private readonly interchange: SemanticModelInterchangeService,
  ) {}

  /** Counts a check against the limit of its person, before the upload is read. */
  async assertMayCheck(userId: string): Promise<void> {
    await this.checks.assert(userId);
  }

  /** Starts a check of an uploaded file: 404, 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`. */
  async check(semanticModelId: string, file: ExcelJobFile, mode: ExcelJobMode, person: PersonActor) {
    await this.requireModel(semanticModelId);
    return this.jobs.start({
      kind: 'check',
      subject: { semanticModelId },
      userId: person.id,
      mode,
      file,
      guard: (tx) => holdModelUnlessDeleting(tx, semanticModelId),
      work: (job) => this.runCheck(job, semanticModelId, person),
    });
  }

  /**
   * Starts the import of one completed check, on the version it read: 404
   * `EXCEL_JOB_NOT_FOUND`, 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`,
   * `WORKBOOK_OUTDATED`, `MODEL_VERSION_STALE`, `EXCEL_JOB_RUNNING`, 429.
   */
  async import(semanticModelId: string, body: { checkJobId: string; acceptOutdated?: boolean }, person: PersonActor) {
    const { id: userId } = person;
    await this.imports.assert(userId);
    const model = await this.requireModel(semanticModelId);
    const check = await this.jobs.get({ semanticModelId }, body.checkJobId, { id: userId });
    if (check.kind !== 'check') throw new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
    const report = check.report as ModelWorkbookReport | null;
    if (check.progress.status !== 'completed' || !report) {
      throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
    }
    if (!report.valid) {
      throw new ConflictException({ code: 'CHECK_HAS_PROBLEMS', message: 'Rows of this file need fixing; fix them and check it again' });
    }
    if (report.outdated && body.acceptOutdated !== true) {
      throw new ConflictException({
        code: 'WORKBOOK_OUTDATED',
        message: 'The model changed after this file was exported. Look at the changes, then import with acceptOutdated.',
        details: { fileVersion: report.outdated.fileVersion, currentVersion: report.outdated.currentVersion },
      });
    }
    const row = await this.prisma.excelJob.findUniqueOrThrow({ where: { id: check.jobId }, select: { subjectVersion: true } });
    const version = row.subjectVersion!;
    if (version !== model.modelVersion) {
      throw new ConflictException({
        code: 'MODEL_VERSION_STALE',
        message: 'The semantic model changed since the file was checked; check it again',
        details: { modelVersion: model.modelVersion },
      });
    }
    return this.jobs.start({
      kind: 'import',
      subject: { semanticModelId },
      userId,
      checkJobId: check.jobId,
      guard: (tx) => holdModelUnlessDeleting(tx, semanticModelId),
      work: (job) => this.runImport(job, semanticModelId, version, person),
    });
  }

  private async requireModel(id: string) {
    const model = await this.prisma.semanticModel.findUnique({ where: { id }, select: { status: true, modelVersion: true } });
    if (!model) throw itemNotFound('semantic_model', id);
    assertModelNotDeleting(model);
    return model;
  }

  // ─── The jobs ──────────────────────────────────────────────────────────────

  private async runCheck(job: ExcelJob, semanticModelId: string, person: PersonActor): Promise<void> {
    await job.stepStarted('read_file');
    const { file, workbook } = await this.readFile(job);
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_rows');
    const mode = job.info.mode ?? 'merge';
    const laid = await this.layOver(semanticModelId, file, workbook, mode);
    job.record({
      subjectVersion: laid.model.version,
      ...(laid.file.version !== null ? { fileVersion: laid.file.version } : {}),
      counts: { rows: laid.file.rows },
    });
    await job.stepEnded('check_rows', 'done');

    const { result } = await this.importWorkbook(job, semanticModelId, laid, person, true);

    await job.stepStarted('compare');
    const report = await this.report(semanticModelId, laid, result, mode, person);
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(job: ExcelJob, semanticModelId: string, version: number, person: PersonActor): Promise<void> {
    await job.stepStarted('read_file');
    const { file, workbook } = await this.readFile(job);
    const mode = job.info.mode ?? 'merge';
    const laid = await this.layOver(semanticModelId, file, workbook, mode);
    if (laid.model.version !== version) throw new ExcelJobError('version_stale');
    job.record({
      subjectVersion: version,
      ...(laid.file.version !== null ? { fileVersion: laid.file.version } : {}),
      counts: { rows: laid.file.rows },
    });
    await job.stepEnded('read_file', 'done');
    if (laid.overlay.problems.some((p) => p.severity === 'error')) throw new ExcelJobError('import_refused');

    // Before the write: the history it reads is that of the version the check saw, and the impact that of the model as it was
    const before = await this.report(semanticModelId, laid, null, mode, person);
    const { result, warnings } = await this.importWorkbook(job, semanticModelId, laid, person, false);
    const report: ModelWorkbookReport = {
      ...before,
      valid: true,
      problems: orderProblems([...before.problems, ...warnings]).slice(0, MAX_REPORTED),
      problemsTotal: before.problemsTotal + warnings.length,
      sources: result.sources,
      modelVersion: result.modelVersion,
      needsReview: laid.overlay.changes.filter((c) => c.change === 'added' && c.kind !== 'domain').length,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  private async readFile(job: ExcelJob): Promise<{ file: ExcelJobFile; workbook: ReadWorkbook }> {
    return readModelWorkbook(job, this.workbooks);
  }

  private async readModel(semanticModelId: string): Promise<ReadModel> {
    const first = await this.elements.ensureRows(semanticModelId);
    if (first.status === 'deleting') throw new ExcelJobError('subject_deleting');
    // One snapshot: the ids, the document and the version belong together
    const [model, rows] = await this.prisma.$transaction(
      async (tx) => [
        await tx.semanticModel.findUniqueOrThrow({ where: { id: semanticModelId }, select: { name: true, model: true, modelVersion: true } }),
        await tx.semanticModelElement.findMany({ where: { semanticModelId, inModel: true }, select: { id: true, kind: true, key: true } }),
      ] as const,
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return {
      name: model.name,
      document: model.model,
      version: model.modelVersion,
      ids: new Map(rows.map((row) => [elementId(row.kind as ElementKind, row.key), row.id])),
    };
  }

  private async layOver(semanticModelId: string, file: ExcelJobFile, workbook: ReadWorkbook, mode: ExcelJobMode): Promise<Laid> {
    const model = await this.readModel(semanticModelId);
    const sources = await this.sources.sourcesOf(semanticModelId);
    const { meta } = workbook;
    const known = meta.format === MODEL_FORMAT;
    const sameSubject = known && meta.semantic_model_id === semanticModelId;
    const foreign = known && !!meta.semantic_model_id && !sameSubject;
    const fileVersion = known && meta.model_version ? Number(meta.model_version) : null;
    const version = fileVersion !== null && Number.isInteger(fileVersion) && fileVersion >= 0 ? fileVersion : null;
    // Ids are of the model they were exported from; without one, names are used
    const sheets = sameSubject
      ? workbook.sheets
      : Object.fromEntries(Object.entries(workbook.sheets).map(([key, s]) => [key, { ...s, rows: s.rows.map((r) => ({ ...r, id: null })) }]));
    const overlay = await overlayModelYielding({
      stored: modelDocumentOr(model.document, model.name),
      ids: model.ids,
      sources,
      databaseType: sources[0]?.dbType ?? null,
      engineOf: (dataset) => formulaEngineOfDataset(dataset, sources),
      workbook: { meta, sheets },
      mode,
    });
    return {
      model,
      sources,
      overlay,
      file: {
        name: file.name,
        exportedAt: known ? (meta.exported_at ?? null) : null,
        version,
        sameSubject,
        rows: Object.values(workbook.sheets).reduce((sum, s) => sum + s.rows.length, 0),
      },
      // A version that cannot be told counts as the oldest, never as the current one
      olderVersion: sameSubject && (version ?? 0) < model.version ? (version ?? 0) : null,
      foreign,
    };
  }

  /** The checks of the import, and the write unless `dryRun`, with the steps of the job. */
  private async importWorkbook(
    job: ExcelJob,
    semanticModelId: string,
    { model, overlay, file }: Laid,
    person: PersonActor,
    dryRun: boolean,
  ): Promise<{ result: WorkbookImportResult; warnings: ReturnType<typeof placeProblems> }> {
    const { changes, renames } = overlay;
    const keys = (change: ReportChange['change']) =>
      changes.flatMap((c) => (c.change === change && c.kind !== 'domain' ? [{ kind: c.kind, key: c.key }] : []));
    let running: 'check_document' | 'look_up_tables' | 'save' | null = null;
    const onStep = async (step: 'check_document' | 'look_up_tables' | 'save') => {
      if (running) await job.stepEnded(running, 'done');
      await job.stepStarted(step);
      running = step;
    };
    let result: WorkbookImportResult;
    try {
      result = await this.interchange.importWorkbookDocument(
        semanticModelId,
        {
          document: overlay.document,
          previous: overlay.previous,
          renames,
          proposalRenames: overlay.proposalRenames,
          added: keys('added'),
          removed: keys('removed'),
          stale: overlay.stale,
          mode: job.info.mode ?? 'merge',
          dryRun,
          fileName: file.name,
          onStep,
        },
        model.version,
        person,
      );
    } catch (error) {
      throw jobErrorOf(error);
    }
    if (running) await job.stepEnded(running, 'done');
    return { result, warnings: placeProblems(result.warnings, overlay) };
  }

  private async report(
    semanticModelId: string,
    { model, sources, overlay, file, olderVersion, foreign }: Laid,
    result: WorkbookImportResult | null,
    mode: ExcelJobMode,
    person: PersonActor,
  ): Promise<ModelWorkbookReport> {
    const since = olderVersion === null ? null : await changedSince(this.prisma, semanticModelId, olderVersion, model.version);
    const changes: ReportChange[] = overlay.changes.map((change) => ({ ...change, changedSince: since?.touches(change) ?? false }));
    const problems = orderProblems([
      ...(foreign
        ? [
            {
              severity: 'warning' as const,
              code: 'FROM_ANOTHER_MODEL',
              sheet: null,
              row: null,
              column: null,
              message: 'This file was exported from another model. Its rows are matched by name.',
            },
          ]
        : []),
      ...overlay.problems,
      ...(result ? placeProblems([...result.errors, ...result.warnings], overlay) : []),
    ]);
    const valid = !problems.some((p) => p.severity === 'error');
    // Of a file that cannot be imported, or that says what the model holds, nothing is lost
    const impact = valid && changes.length > 0
      ? await this.interchange.impactOfImport(person, { semanticModelId, sources, before: model.document, after: overlay.document, renames: overlay.renames })
      : NO_IMPACT;
    return {
      kind: 'semantic_model',
      mode,
      valid,
      impact,
      file,
      outdated: since?.outdated ?? null,
      counts: countChanges(model.document, changes),
      changes: orderChanges(changes).slice(0, MAX_REPORTED),
      changesTotal: changes.length,
      problems: problems.slice(0, MAX_REPORTED),
      problemsTotal: problems.length,
      sources: result?.sources ?? { status: 'skipped', checked: 0, missing: [], unchecked: [] },
    };
  }
}

/** A refusal of the import as the code of the job; anything else as it is. */
function jobErrorOf(error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  const code = (error.getResponse() as { code?: string } | null)?.code;
  if (code === 'IMPORT_TOO_LARGE') return new ExcelJobError('workbook_too_large');
  // 403: a connection was taken away after the check
  return error.getStatus() === 422 || error.getStatus() === 403 ? new ExcelJobError('import_refused') : error;
}

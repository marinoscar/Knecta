/**
 * The check and the import of a YAML or JSON document into a semantic model
 * (OSL.14, #1536), as background jobs of `excel_jobs` (format `document`). The
 * checks and the write are those of `SemanticModelInterchangeService.importDocument`,
 * as `POST :id/import` runs them. A check changes nothing and stores a report;
 * the import reads the stored file again, on the version the check read.
 *
 * Logs, the audit and a job's steps and counts hold ids, codes and numbers
 * only: never a text, a name of an element or of a file.
 */
import { HttpException, Injectable } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { StructuredFileProcess } from '../../common/structured-files/structured-file-process';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobKind, type ExcelJobMode } from '../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../prisma/prisma.service';
import { holdModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { importableModelCheck, requireModel } from '../excel/model-file-import';
import type { ModelWorkbookReport } from '../excel/model-report';
import { refusalOf } from '../excel/new-model-job';
import { SourceUnanswered } from '../interchange/import-checks';
import { datasetsOf, type LocatedProblem } from '../interchange/import-document';
import { SemanticModelInterchangeService, type ImportResult } from '../interchange/semantic-model-interchange.service';
import { databaseOfSource } from '../sources/dataset-source';
import { documentReport, reportProblem, type DocumentProblem } from './model-document-report';
import { LISTING_LIMIT_MS, MAX_DOCUMENT_JOB_VALUES, readModelDocument, type ModelDocumentFile } from './read-model-document';

interface Before {
  name: string;
  model: unknown;
  version: number;
}

/** What a check or an import tells of the model it read. */
type Run = { before: Before; read: ModelDocumentFile; mode: ExcelJobMode; sourceMap?: Record<string, string> };

@Injectable()
export class SemanticModelDocumentImportService {
  /** Not a setting: only a test changes it. */
  listingLimitMs = LISTING_LIMIT_MS;
  private readonly checks = new ExcelRateLimit('document.model.check');
  private readonly imports = new ExcelRateLimit('document.model.import');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly files: StructuredFileProcess,
    private readonly interchange: SemanticModelInterchangeService,
  ) {}

  /** Counts a check against the limit of its person, before the upload is read. */
  async assertMayCheck(userId: string): Promise<void> {
    await this.checks.assert(userId);
  }

  /** Starts a check of an uploaded file: 404, 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`. */
  async check(semanticModelId: string, file: ExcelJobFile, mode: ExcelJobMode, sourceMap: Record<string, string> | undefined, person: PersonActor) {
    await requireModel(this.prisma, semanticModelId);
    return this.jobs.start({
      kind: 'check',
      format: 'document',
      subject: { semanticModelId },
      userId: person.id,
      mode,
      file,
      guard: (tx) => holdModelUnlessDeleting(tx, semanticModelId),
      work: (job) => this.runCheck(job, semanticModelId, sourceMap, person),
    });
  }

  /** Starts the import of one completed check, on the version it read; the refusals of a workbook's import, 429. */
  async import(semanticModelId: string, body: { checkJobId: string; acceptOutdated?: boolean }, person: PersonActor) {
    await this.imports.assert(person.id);
    const check = await importableModelCheck(this.prisma, this.jobs, semanticModelId, body, person.id, 'document');
    return this.jobs.start({
      kind: 'import',
      format: 'document',
      subject: { semanticModelId },
      userId: person.id,
      checkJobId: check.jobId,
      guard: (tx) => holdModelUnlessDeleting(tx, semanticModelId),
      work: (job) => this.runImport(job, semanticModelId, check.version, check.report.modelSourceMap, person),
    });
  }

  job(semanticModelId: string, jobId: string, userId: string) {
    return this.jobs.get({ semanticModelId }, jobId, { id: userId }, 'document');
  }

  latest(semanticModelId: string, kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest({ semanticModelId }, kind, userId, 'document');
  }

  cancel(semanticModelId: string, jobId: string, userId: string) {
    return this.jobs.cancel({ semanticModelId }, jobId, { id: userId }, 'document');
  }

  // ─── The jobs ──────────────────────────────────────────────────────────────

  private async runCheck(job: ExcelJob, id: string, sourceMap: Record<string, string> | undefined, person: PersonActor): Promise<void> {
    await job.stepStarted('read_file');
    const read = await readModelDocument(job, this.files);
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_document');
    const run: Run = { before: await this.readModel(id), read, mode: job.info.mode ?? 'merge', sourceMap };
    job.record({ subjectVersion: run.before.version, counts: { rows: datasetsOf(read.document).length } });
    let running: 'check_document' | 'look_up_tables' = 'check_document';
    let report: ModelWorkbookReport;
    try {
      const done = await this.apply(job, id, run, person, true, async (step) => {
        await job.stepEnded(running, 'done');
        await job.stepStarted(step);
        running = step as 'look_up_tables';
      });
      report = this.report(run, done.result, done.after);
    } catch (error) {
      report = await this.refused(job, run, error);
    }
    await job.stepEnded(running, 'done');
    // A file that was refused before the tables had none to look up
    if (running === 'check_document') await job.skip('look_up_tables', 'not_needed');

    await job.stepStarted('compare');
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(job: ExcelJob, id: string, version: number, sourceMap: Record<string, string> | undefined, person: PersonActor) {
    await job.stepStarted('read_file');
    const read = await readModelDocument(job, this.files);
    const before = await this.readModel(id);
    if (before.version !== version) throw new ExcelJobError('version_stale');
    const run: Run = { before, read, mode: job.info.mode ?? 'merge', sourceMap };
    job.record({ subjectVersion: version, counts: { rows: datasetsOf(read.document).length } });
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_document');
    let running: 'check_document' | 'look_up_tables' | 'save' = 'check_document';
    let done: { result: ImportResult; after: unknown };
    try {
      done = await this.apply(job, id, run, person, false, async (step) => {
        await job.stepEnded(running, 'done');
        await job.stepStarted(step);
        running = step;
      });
    } catch (error) {
      if (error instanceof SourceUnanswered) await this.refused(job, run, error);
      throw jobErrorOf(error);
    }
    await job.stepEnded(running, 'done');
    // A file that changes nothing saves nothing
    if (!done.result.documentChanged) await job.skip('save', 'not_needed');

    const report: ModelWorkbookReport = {
      ...this.report(run, done.result, done.after),
      modelVersion: done.result.modelVersion,
      needsReview: done.result.elements ? done.result.elements.created + done.result.elements.reset : 0,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  /** The import itself, or its dry run, followed by the job. */
  private async apply(
    job: ExcelJob,
    id: string,
    { before, read, mode, sourceMap }: Run,
    person: PersonActor,
    dryRun: boolean,
    onStep: (step: 'look_up_tables' | 'save') => Promise<void>,
  ): Promise<{ result: ImportResult; after: unknown }> {
    let after: unknown = null;
    const result = await this.interchange.importDocument(
      id,
      { document: read.document, mode, dryRun, sourceMap, fileName: read.fileName },
      before.version,
      person,
      {
        maxValues: MAX_DOCUMENT_JOB_VALUES,
        format: read.format,
        signal: job.signal,
        listingLimitMs: this.listingLimitMs,
        onStep,
        onTables: (done, total) => job.advance('look_up_tables', done, total),
        onDocument: (document) => (after = document),
      },
    );
    return { result, after };
  }

  private report({ before, read, mode, sourceMap }: Run, result: ImportResult, after: unknown): ModelWorkbookReport {
    const problems = [...result.problems, ...result.warnings].map(reportProblem);
    return {
      ...documentReport({ mode, fileName: read.fileName, modelName: before.name, before: before.model, after: result.valid ? after : null, problems }),
      sources: result.sources,
      impact: result.impact,
      specVersion: result.specVersion,
      lossy: result.lossy,
      fixedIssues: result.fixedIssues,
      modelChanged: result.modelChanged,
      documentChanged: result.documentChanged,
      ...(result.sourceMapping ? { sourceMapping: result.sourceMapping } : {}),
      ...(sourceMap ? { modelSourceMap: sourceMap } : {}),
    };
  }

  /**
   * What an import refuses outright, as the report of a check: the person sees
   * why and what to do. Anything else ends the job.
   */
  private async refused(job: ExcelJob, { before, read, mode, sourceMap }: Run, error: unknown): Promise<ModelWorkbookReport> {
    const report = (problems: DocumentProblem[]): ModelWorkbookReport => ({
      ...documentReport({ mode, fileName: read.fileName, modelName: before.name, before: before.model, after: null, problems }),
      ...(sourceMap ? { modelSourceMap: sourceMap } : {}),
    });
    if (error instanceof SourceUnanswered) {
      const connection = await this.prisma.dataConnection.findUnique({ where: { id: error.connectionId }, select: { name: true } });
      await job.storeReport({ ...report([]), valid: false, unavailable: [{ connectionId: error.connectionId, connectionName: connection?.name ?? '' }] });
      throw new ExcelJobError('source_unavailable');
    }
    const { code, details } = refusalOf(error);
    const message = error instanceof HttpException ? (error.getResponse() as { message?: string }).message ?? '' : '';
    if (code === 'IMPORT_SOURCE_UNMAPPED') {
      // Not a problem of the file: the person says which source of the model each is, and checks again
      return { ...report([]), valid: false, unmapped: unmappedSources(details.unmapped as { dataset: string; source: string }[]) };
    }
    if (code === 'CONNECTION_ACCESS_REQUIRED') {
      return report([{ severity: 'error', code, sheet: null, row: null, column: null, message }]);
    }
    if (code === 'OSSIE_VERSION_UNSUPPORTED') return report((details.problems as LocatedProblem[]).map(reportProblem));
    throw jobErrorOf(error);
  }

  private async readModel(id: string): Promise<Before> {
    const row = await this.prisma.semanticModel.findUnique({ where: { id }, select: { name: true, model: true, modelVersion: true } });
    if (!row) throw new ExcelJobError('subject_deleting');
    return { name: row.name, model: row.model, version: row.modelVersion };
  }
}

/** The unmapped datasets by the name `sourceMap` takes for them: their database, '' for those that name none. */
function unmappedSources(unmapped: { dataset: string; source: string }[]): NonNullable<ModelWorkbookReport['unmapped']> {
  const bySource = new Map<string, string[]>();
  for (const { dataset, source } of unmapped) {
    const key = databaseOfSource(source) ?? '';
    bySource.set(key, [...(bySource.get(key) ?? []), dataset]);
  }
  return [...bySource].map(([key, datasets]) => ({ key, datasets, databases: key ? [key] : [] }));
}

/** A refusal of the import as the code of the job; anything else (a slow write, a stop) as it is. */
function jobErrorOf(error: unknown): unknown {
  if (error instanceof SourceUnanswered) return new ExcelJobError('source_unavailable');
  if (!(error instanceof HttpException)) return error;
  const { code } = refusalOf(error);
  if (code === 'IMPORT_TOO_LARGE') return new ExcelJobError('document_too_complex');
  if (code === 'IMPORT_UNREADABLE') return new ExcelJobError('document_unreadable');
  // 403: a connection was taken away after the check
  return error.getStatus() === 422 || error.getStatus() === 403 ? new ExcelJobError('import_refused') : error;
}

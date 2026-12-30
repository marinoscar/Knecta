/**
 * The check and the import of an ontology workbook (XL.8, #1265;
 * `docs/specs/EXCEL-WORKBOOKS.md`), as background jobs. A check changes nothing
 * and stores a report; the import reads the stored file again, repeats every
 * check and writes one version of the business layer.
 *
 * The write itself is given by the business controller: nothing here reaches
 * the write service. Logs, the audit and a job's steps and counts hold ids,
 * codes and numbers only: never a cell, a name or a description.
 */
import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { itemNotFound } from '../../../access/access-items';
import { WorkbookProcess } from '../../../common/excel/workbook-process';
import type { ReadWorkbook } from '../../../common/excel/workbook.types';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobMode } from '../../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../../prisma/prisma.service';
import { isRunning, ONTOLOGY_BUILDING } from '../../build/ontology-build.service';
import { assertNotDeleting, lockUnlessDeleting } from '../../deletion/deletion-guard';
import { BusinessOntologyReadService, type BusinessLayer } from '../business-ontology-read.service';
import { changedSince, ontologyReport, type OntologyWorkbookReport } from './ontology-report';
import { ONTOLOGY_FORMAT, ontologySheetSpecs } from './ontology-workbook';
import type { ImportOntologyWorkbook, OntologyWorkbookWrite, OntologyWorkbookWritten } from './ontology-workbook-write';

interface Read {
  file: ExcelJobFile;
  workbook: ReadWorkbook;
  info: OntologyWorkbookReport['file'];
  /** The version the file was exported from, when it is of this ontology. */
  version: number | null;
  foreign: boolean;
}

@Injectable()
export class OntologyExcelImportService {
  private readonly checks = new ExcelRateLimit('excel.ontology.check');
  private readonly imports = new ExcelRateLimit('excel.ontology.import');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly workbooks: WorkbookProcess,
    private readonly reader: BusinessOntologyReadService,
  ) {}

  /** Counts a check against the limit of its person, before the upload is read. */
  async assertMayCheck(userId: string): Promise<void> {
    await this.checks.assert(userId);
  }

  /** Starts a check of an uploaded file: 404, 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`. */
  async check(ontologyId: string, file: ExcelJobFile, mode: ExcelJobMode, userId: string, write: ImportOntologyWorkbook) {
    await this.requireOntology(ontologyId);
    return this.jobs.start({
      kind: 'check',
      subject: { ontologyId },
      userId,
      mode,
      file,
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: (job) => this.runCheck(job, ontologyId, write),
    });
  }

  /**
   * Starts the import of one completed check, on the layer version it read: 404
   * `EXCEL_JOB_NOT_FOUND`, 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`,
   * `WORKBOOK_OUTDATED`, `LAYER_VERSION_STALE`, `ONTOLOGY_BUILDING`,
   * `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`, 429.
   */
  async import(ontologyId: string, body: { checkJobId: string; acceptOutdated?: boolean }, userId: string, write: ImportOntologyWorkbook) {
    await this.imports.assert(userId);
    await this.requireOntology(ontologyId);
    const check = await this.jobs.get({ ontologyId }, body.checkJobId, { id: userId });
    if (check.kind !== 'check') throw new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
    const report = check.report as OntologyWorkbookReport | null;
    if (check.progress.status !== 'completed' || !report) {
      throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
    }
    if (!report.valid) {
      throw new ConflictException({ code: 'CHECK_HAS_PROBLEMS', message: 'Rows of this file need fixing; fix them and check it again' });
    }
    if (report.outdated && body.acceptOutdated !== true) {
      throw new ConflictException({
        code: 'WORKBOOK_OUTDATED',
        message: 'The ontology changed after this file was exported. Look at the changes, then import with acceptOutdated.',
        details: { fileVersion: report.outdated.fileVersion, currentVersion: report.outdated.currentVersion },
      });
    }
    const row = await this.prisma.excelJob.findUniqueOrThrow({ where: { id: check.jobId }, select: { subjectVersion: true } });
    const version = row.subjectVersion!;
    const current = await this.layerVersion(ontologyId);
    if (version !== current) {
      throw new ConflictException({
        code: 'LAYER_VERSION_STALE',
        message: 'The ontology changed since the file was checked; check it again',
        details: { layerVersion: current },
      });
    }
    return this.jobs.start({
      kind: 'import',
      subject: { ontologyId },
      userId,
      checkJobId: check.jobId,
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: (job) => this.runImport(job, ontologyId, version, write),
    });
  }

  private async requireOntology(id: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id },
      select: { status: true, build: { select: { kind: true, status: true } } },
    });
    if (!ontology) throw itemNotFound('ontology', id);
    assertNotDeleting(ontology);
    if (isRunning(ontology as Parameters<typeof isRunning>[0])) throw new ConflictException({ code: ONTOLOGY_BUILDING, message: 'The ontology is being built. Try again when the build has ended.' });
  }

  private async layerVersion(ontologyId: string): Promise<number> {
    const model = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
    return model?.version ?? 0;
  }

  // ─── The jobs ──────────────────────────────────────────────────────────────

  private async runCheck(job: ExcelJob, ontologyId: string, write: ImportOntologyWorkbook): Promise<void> {
    await job.stepStarted('read_file');
    const read = await this.readFile(job, ontologyId);
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_rows');
    const layer = await this.layer(ontologyId);
    const written = await this.lay(job, layer, read, true, write, async () => {
      await job.stepEnded('check_rows', 'done');
      await job.stepStarted('check_document');
    });
    await job.stepEnded('check_document', 'done');

    await job.stepStarted('compare');
    const report = await this.report(ontologyId, layer, read, written, job.info.mode ?? 'merge');
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(job: ExcelJob, ontologyId: string, version: number, write: ImportOntologyWorkbook): Promise<void> {
    await job.stepStarted('read_file');
    const read = await this.readFile(job, ontologyId);
    // The layer the report and its history are read against: that of the version the check saw
    const layer = await this.layer(ontologyId);
    if ((layer.model?.version ?? 0) !== version) throw new ExcelJobError('version_stale');
    job.record({ subjectVersion: version });
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_document');
    const before = read.version !== null && read.version < version ? await changedSince(this.prisma, ontologyId, read.version, version, layer) : null;
    let running = 'check_document' as 'check_document' | 'save' | 'update_graph';
    const written = await this.lay(job, layer, read, false, write, async (step) => {
      await job.stepEnded(running, 'done');
      await job.stepStarted(step);
      running = step;
    });
    // A file that changes nothing saves nothing
    if (running === 'check_document') {
      await job.stepEnded(running, 'done');
      await job.skip('save', 'not_needed');
      await job.skip('update_graph', 'not_needed');
    } else {
      await job.stepEnded(running, 'done');
    }

    const report: OntologyWorkbookReport = {
      ...ontologyReport({
        mode: job.info.mode ?? 'merge',
        file: read.info,
        foreign: read.foreign,
        overlay: written.overlay,
        problems: written.problems,
        since: before,
      }),
      modelVersion: written.layerVersion,
      needsReview: 0,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  private async readFile(job: ExcelJob, ontologyId: string): Promise<Read> {
    const file = await job.readFile();
    const workbook = await this.workbooks.read(file.bytes, Object.values(ontologySheetSpecs()), job.signal, job.info.userId);
    // Before the sheets: a semantic model workbook has a sheet of the same name
    const { meta } = workbook;
    if (meta.format?.startsWith('knecta.semantic')) throw new ExcelJobError('workbook_wrong_kind');
    if (Object.keys(workbook.sheets).length === 0) throw new ExcelJobError('workbook_not_knecta');
    const known = meta.format === ONTOLOGY_FORMAT;
    const sameSubject = known && meta.ontology_id === ontologyId;
    const foreign = known && !!meta.ontology_id && !sameSubject;
    const number = known && meta.layer_version ? Number(meta.layer_version) : null;
    const version = number !== null && Number.isInteger(number) && number >= 0 ? number : null;
    // Ids are of the ontology they were exported from; without one, names are used
    const sheets = sameSubject
      ? workbook.sheets
      : Object.fromEntries(Object.entries(workbook.sheets).map(([key, s]) => [key, { ...s, rows: s.rows.map((r) => ({ ...r, id: null })) }]));
    const info = {
      name: file.name,
      exportedAt: known ? (meta.exported_at ?? null) : null,
      version,
      sameSubject,
      rows: Object.values(workbook.sheets).reduce((sum, s) => sum + s.rows.length, 0),
    };
    job.record({ ...(version !== null ? { fileVersion: version } : {}), counts: { rows: info.rows } });
    // A version that cannot be told counts as the oldest, never as the current one
    return { file, workbook: { meta, sheets }, info, version: sameSubject ? (version ?? 0) : null, foreign };
  }

  private layer(ontologyId: string): Promise<BusinessLayer> {
    return this.reader.loadLayer(ontologyId, { withSemanticModel: false });
  }

  /** The overlay, the checks of a write and, unless `dryRun`, the write. */
  private async lay(
    job: ExcelJob,
    layer: BusinessLayer,
    read: Read,
    dryRun: boolean,
    write: ImportOntologyWorkbook,
    onStep: OntologyWorkbookWrite['onStep'],
  ): Promise<OntologyWorkbookWritten> {
    const version = layer.model?.version ?? 0;
    if (dryRun) job.record({ subjectVersion: version });
    const request: OntologyWorkbookWrite = {
      workbook: read.workbook,
      mode: job.info.mode ?? 'merge',
      dryRun,
      fileName: read.file.name,
      onStep,
    };
    try {
      return await write(request, version);
    } catch (error) {
      throw jobErrorOf(error);
    }
  }

  private async report(
    ontologyId: string,
    layer: BusinessLayer,
    read: Read,
    written: OntologyWorkbookWritten,
    mode: ExcelJobMode,
  ): Promise<OntologyWorkbookReport> {
    const current = layer.model?.version ?? 0;
    const since =
      read.version !== null && read.version < current ? await changedSince(this.prisma, ontologyId, read.version, current, layer) : null;
    return ontologyReport({ mode, file: read.info, foreign: read.foreign, overlay: written.overlay, problems: written.problems, since });
  }
}

/** A refusal of the write as the code of the job; anything else as it is. */
function jobErrorOf(error: unknown): unknown {
  if (error instanceof Error && error.name === 'WorkbookRefused') return new ExcelJobError('import_refused');
  if (!(error instanceof HttpException)) return error;
  const response = error.getResponse() as { code?: string; details?: { reason?: string } } | null;
  if (response?.code === 'ONTOLOGY_DELETING') return new ExcelJobError('subject_deleting');
  if (response?.details?.reason === 'stale' || response?.details?.reason === 'concurrent_write') return new ExcelJobError('version_stale');
  if (response?.code === 'BULK_TIMEOUT') return new ExcelJobError('write_too_slow');
  return error.getStatus() === 422 ? new ExcelJobError('import_refused') : error;
}

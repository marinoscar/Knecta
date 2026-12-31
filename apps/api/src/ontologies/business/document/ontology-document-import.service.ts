/**
 * The check and the import of a YAML or JSON ontology document, with its
 * mapping document if there is one (OSL.8), as background jobs of
 * `excel_jobs` (format `document`). A check changes nothing and stores a
 * report; the import reads the stored files again, repeats every check and
 * writes one version of the business layer. The files are parsed outside the
 * API process.
 *
 * The write itself is given by the business controller: nothing here reaches
 * the write service. Logs, the audit and a job's steps and counts hold ids,
 * codes and numbers only: never a name, a description or a file name.
 */
import { Injectable } from '@nestjs/common';
import { StructuredFileProcess } from '../../../common/structured-files/structured-file-process';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobKind, type ExcelJobMode } from '../../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../../excel-jobs/excel-rate-limit';
import { packFiles, unpackFiles } from '../../../excel-jobs/packed-files';
import { PrismaService } from '../../../prisma/prisma.service';
import { lockUnlessDeleting } from '../../deletion/deletion-guard';
import { changedSince, type OntologyWorkbookReport } from '../excel/ontology-report';
import { importableCheck, jobErrorOf, requireImportable, type FileImportBody } from '../ontology-file-import';
import { documentReport } from './ontology-document-report';
import type { DocumentImported, ImportOntologyDocument, OntologyDocumentWrite } from './ontology-document-write';

export interface OntologyDocumentFiles {
  ontology: ExcelJobFile;
  mapping?: ExcelJobFile;
}

interface Read {
  documents: unknown[];
  fileName: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

@Injectable()
export class OntologyDocumentImportService {
  private readonly checks = new ExcelRateLimit('document.ontology.check');
  private readonly imports = new ExcelRateLimit('document.ontology.import');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly files: StructuredFileProcess,
  ) {}

  /** Counts a check against the limit of its person, before the upload is read. */
  async assertMayCheck(userId: string): Promise<void> {
    await this.checks.assert(userId);
  }

  /** Starts a check: 404, 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`. */
  async check(ontologyId: string, files: OntologyDocumentFiles, mode: ExcelJobMode, userId: string, write: ImportOntologyDocument) {
    await requireImportable(this.prisma, ontologyId);
    const parts = [files.ontology, ...(files.mapping ? [files.mapping] : [])];
    return this.jobs.start({
      kind: 'check',
      format: 'document',
      subject: { ontologyId },
      userId,
      mode,
      file: { name: files.ontology.name, bytes: packFiles(parts) },
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: (job) => this.runCheck(job, ontologyId, write),
    });
  }

  /** Starts the import of one completed check: the refusals of a workbook's import. */
  async import(ontologyId: string, body: FileImportBody, userId: string, write: ImportOntologyDocument) {
    await this.imports.assert(userId);
    await requireImportable(this.prisma, ontologyId);
    const check = await importableCheck(this.prisma, this.jobs, ontologyId, body, userId, 'document');
    return this.jobs.start({
      kind: 'import',
      format: 'document',
      subject: { ontologyId },
      userId,
      checkJobId: check.jobId,
      guard: (tx) => lockUnlessDeleting(tx, ontologyId),
      work: (job) => this.runImport(job, ontologyId, check.version, body.dataLinks, write),
    });
  }

  job(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.get({ ontologyId }, jobId, { id: userId }, 'document');
  }

  latest(ontologyId: string, kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest({ ontologyId }, kind, userId, 'document');
  }

  cancel(ontologyId: string, jobId: string, userId: string) {
    return this.jobs.cancel({ ontologyId }, jobId, { id: userId }, 'document');
  }

  // ─── The jobs ──────────────────────────────────────────────────────────────

  private async runCheck(job: ExcelJob, ontologyId: string, write: ImportOntologyDocument): Promise<void> {
    await job.stepStarted('read_file');
    const read = await this.readFiles(job);
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_document');
    const written = await this.lay(job, read, true, undefined, write, async () => {
      await job.stepEnded('check_document', 'done');
      await job.stepStarted('check_links');
    });
    job.record({ subjectVersion: written.result.layerVersion });
    await job.stepEnded('check_links', 'done');

    await job.stepStarted('compare');
    const report = await this.report(job, ontologyId, read, written);
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(
    job: ExcelJob,
    ontologyId: string,
    version: number,
    dataLinks: FileImportBody['dataLinks'],
    write: ImportOntologyDocument,
  ): Promise<void> {
    await job.stepStarted('read_file');
    const read = await this.readFiles(job);
    job.record({ subjectVersion: version });
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_document');
    let running = 'check_document' as 'check_document' | 'save' | 'update_graph';
    const written = await this.lay(job, read, false, { version, dataLinks }, write, async (step) => {
      // The links are judged within the check of the document
      if (step === 'check_links') return job.prove();
      await job.stepEnded(running, 'done');
      await job.stepStarted(step);
      running = step;
    });
    await job.stepEnded(running, 'done');
    // A file that changes nothing saves nothing
    if (running === 'check_document') {
      await job.skip('save', 'not_needed');
      await job.skip('update_graph', 'not_needed');
    }

    const report: OntologyWorkbookReport = {
      ...(await this.report(job, ontologyId, read, written)),
      modelVersion: written.result.layerVersion,
      needsReview: 0,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  private async readFiles(job: ExcelJob): Promise<Read> {
    const stored = await job.readFile();
    const parts = unpackFiles(stored.bytes);
    const documents = await this.files.read(parts.map((p) => p.bytes), job.signal, job.info.userId);
    if (!documents.every(isObject)) throw new ExcelJobError('document_unreadable');
    const concepts = (documents[0] as { concepts?: unknown }).concepts;
    job.record({ counts: { rows: Array.isArray(concepts) ? concepts.length : 0 } });
    return { documents, fileName: stored.name };
  }

  /** The checks of an import and, unless `dryRun`, the write. */
  private async lay(
    job: ExcelJob,
    read: Read,
    dryRun: boolean,
    apply: { version: number; dataLinks: FileImportBody['dataLinks'] } | undefined,
    write: ImportOntologyDocument,
    onStep: OntologyDocumentWrite['onStep'],
  ): Promise<DocumentImported> {
    const version = apply?.version ?? (await this.layerVersion((job.info.subject as { ontologyId: string }).ontologyId));
    const request: OntologyDocumentWrite = {
      ontology: read.documents[0],
      mapping: read.documents[1],
      mode: job.info.mode ?? 'merge',
      dryRun,
      fileName: read.fileName,
      dataLinks: apply?.dataLinks,
      onStep,
    };
    try {
      return await write(request, version);
    } catch (error) {
      throw jobErrorOf(error);
    }
  }

  private async layerVersion(ontologyId: string): Promise<number> {
    const model = await this.prisma.ontologyBusinessModel.findUnique({ where: { ontologyId }, select: { version: true } });
    return model?.version ?? 0;
  }

  private async report(
    job: ExcelJob,
    ontologyId: string,
    read: Read,
    written: DocumentImported,
  ): Promise<OntologyWorkbookReport> {
    const { result, before, facts } = written;
    const current = before.model?.version ?? 0;
    const sameSubject = facts?.ontologyId === ontologyId;
    const since = result.outdated
      ? await changedSince(this.prisma, ontologyId, result.outdated.exportedVersion, current, before)
      : null;
    const concepts = (read.documents[0] as { concepts?: unknown }).concepts;
    return documentReport({
      mode: job.info.mode ?? 'merge',
      file: {
        name: read.fileName,
        exportedAt: facts?.exportedAt ?? null,
        version: facts?.layerVersion ?? null,
        sameSubject,
        rows: Array.isArray(concepts) ? concepts.length : 0,
      },
      foreign: !!facts && !sameSubject,
      changes: {
        before,
        // Documents that are not ontologies change nothing: the problems say why
        after: Array.isArray(written.ontology?.concepts)
          ? { ontology: written.ontology, mappings: written.mappings }
          : { ontology: before.document, mappings: before.mappings },
        changed: result.changed,
        hidden: written.hidden,
      },
      problems: result.problems,
      valid: result.valid,
      since,
      dataLinks: result.dataLinks,
      losingData: result.losingData,
    });
  }
}

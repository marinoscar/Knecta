/**
 * The background job of an Excel export, check or import (#1260, epic #1257):
 * its steps, its codes, and the recorder the work of a caller writes through.
 *
 * A job's row holds codes, numbers and times only. The file and the report of a
 * job are content: they stay in `excel_job_contents`, never in a log line, the
 * audit, `steps` or `counts`.
 */
import { HttpException } from '@nestjs/common';
import type { ExcelJobFormat, Prisma } from '@prisma/client';
import { JobClaimLostError } from '../common/jobs/job-claim';
import { JobRecorder, type JobState, type RecorderHooks } from '../common/jobs/job-recorder';
import { JobSteps, type JobProgressView, type JobStep, type JobStepDefinition } from '../common/jobs/job-steps';
import { WorkbookError, type WorkbookErrorCode } from '../common/excel/workbook.types';
import { StructuredFileError } from '../common/structured-files/structured-file-process';

export type ExcelJobKind = 'export' | 'check' | 'import';
export type ExcelJobMode = 'merge' | 'replace';
/** `xlsx`: an Excel workbook; `document`: YAML or JSON documents; `package`: an ontology with its semantic model. */
export type { ExcelJobFormat };

/** What a job works on. `newModelName`: a model that does not exist yet. */
export type ExcelJobSubject = { semanticModelId: string } | { ontologyId: string } | { newModelName: string };

export type ExcelStepKey =
  | 'read_content'
  | 'read_model'
  | 'write_package'
  | 'write_workbook'
  | 'store_file'
  | 'read_file'
  | 'check_rows'
  | 'check_document'
  | 'look_up_tables'
  | 'compare'
  | 'check_links'
  | 'save'
  | 'update_graph';

const CODES = [
  'workbook_unreadable',
  'workbook_too_large',
  'workbook_too_complex',
  'workbook_process_stopped',
  'workbook_too_slow',
  'workbook_not_knecta',
  'workbook_wrong_kind',
  'version_stale',
  'subject_deleting',
  'source_unavailable',
  'import_refused',
  'write_too_slow',
  'document_unreadable',
  'document_too_complex',
  'document_process_stopped',
  'document_too_slow',
  'package_too_large',
  'package_model_no_access',
  // Not an error: the reason of a step a job that completed had no use for
  'not_needed',
] as const;

/** The codes a job or a step can have, besides `internal` and `interrupted`. */
export type ExcelJobCode = WorkbookErrorCode | (typeof CODES)[number];

const steps = (...definitions: [ExcelStepKey, number][]) =>
  new JobSteps<ExcelStepKey, ExcelJobCode>(
    definitions.map(([key, weight]): JobStepDefinition<ExcelStepKey> => ({ key, weight })),
    CODES,
  );

const EXPORT_STEPS = steps(['read_content', 25], ['write_workbook', 65], ['store_file', 10]);
// An ontology package (OSL.10); `read_model` is skipped without a semantic model
const PACKAGE_EXPORT_STEPS = steps(['read_content', 20], ['read_model', 40], ['write_package', 30], ['store_file', 10]);
// `check` and `import` differ for an ontology: it reads no data source, and an import updates its graph
const CHECK_MODEL_STEPS = steps(['read_file', 30], ['check_rows', 20], ['check_document', 15], ['look_up_tables', 25], ['compare', 10]);
const CHECK_ONTOLOGY_STEPS = steps(['read_file', 30], ['check_rows', 20], ['check_document', 15], ['compare', 10]);
const IMPORT_MODEL_STEPS = steps(['read_file', 20], ['check_document', 20], ['look_up_tables', 20], ['save', 40]);
const IMPORT_ONTOLOGY_STEPS = steps(['read_file', 20], ['check_document', 20], ['save', 40], ['update_graph', 20]);

// YAML or JSON documents (OSL.8, OSL.14); their import takes the steps of a workbook's
const CHECK_DOCUMENT_STEPS = steps(['read_file', 30], ['check_document', 40], ['check_links', 15], ['compare', 15]);
const CHECK_MODEL_DOCUMENT_STEPS = steps(['read_file', 25], ['check_document', 25], ['look_up_tables', 40], ['compare', 10]);

/** `ontology`: the job works on an ontology; else on a semantic model, new ones included. */
export function excelJobSteps(
  kind: ExcelJobKind,
  ontology: boolean,
  format: ExcelJobFormat = 'xlsx',
): JobSteps<ExcelStepKey, ExcelJobCode> {
  if (kind === 'export') return format === 'package' ? PACKAGE_EXPORT_STEPS : EXPORT_STEPS;
  if (kind === 'check' && format === 'document') return ontology ? CHECK_DOCUMENT_STEPS : CHECK_MODEL_DOCUMENT_STEPS;
  if (kind === 'check') return ontology ? CHECK_ONTOLOGY_STEPS : CHECK_MODEL_STEPS;
  return ontology ? IMPORT_ONTOLOGY_STEPS : IMPORT_MODEL_STEPS;
}

/** `kind` of the progress view: the web tells these apart from the other kinds of job by it. */
export const excelProgressKind = (kind: ExcelJobKind, format: ExcelJobFormat = 'xlsx'): `${'excel' | 'document' | 'package'}_${ExcelJobKind}` =>
  `${format === 'xlsx' ? 'excel' : format}_${kind}`;

/** What the work of a job throws to end it with a code. `WorkbookError` needs no wrapping. */
export class ExcelJobError extends Error {
  constructor(readonly code: ExcelJobCode) {
    super(`The Excel job failed: ${code}`);
    this.name = 'ExcelJobError';
  }
}

/** Body codes of refusals of the writes a caller passes in; told by code, so that no module is imported. */
const HTTP_CODES: Record<string, ExcelJobCode> = {
  SEMANTIC_MODEL_DELETING: 'subject_deleting',
  ONTOLOGY_DELETING: 'subject_deleting',
  MODEL_VERSION_STALE: 'version_stale',
  LAYER_VERSION_STALE: 'version_stale',
  BULK_TIMEOUT: 'write_too_slow',
};

export function excelJobCodeOf(error: unknown): ExcelJobCode | 'internal' {
  if (error instanceof ExcelJobError || error instanceof WorkbookError || error instanceof StructuredFileError) return error.code;
  if (error instanceof HttpException) {
    const code = (error.getResponse() as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(HTTP_CODES, code)) return HTTP_CODES[code];
  }
  return 'internal';
}

/** Numbers and flags, nested at will: a name or a text cannot be put into `counts`. */
export type ExcelCount = number | boolean | { [key: string]: ExcelCount };
export type ExcelJobCounts = Record<string, ExcelCount>;

export interface ExcelJobFile {
  bytes: Buffer;
  name: string;
}

export interface ExcelJobState extends JobState {
  steps: JobStep<ExcelStepKey, ExcelJobCode | 'internal' | 'interrupted'>[];
  counts: ExcelJobCounts;
  subjectVersion: number | null;
  fileVersion: number | null;
}

/** The reads and writes of a job's content, and of the subject of a new model; the service gives them. */
export interface ExcelJobStorage {
  readFile(): Promise<ExcelJobFile | null>;
  /** Both in a transaction that proves the job is held. */
  storeFile(job: ExcelJob, file: ExcelJobFile): Promise<void>;
  storeReport(job: ExcelJob, report: unknown): Promise<void>;
  adoptModel(tx: Prisma.TransactionClient, job: ExcelJob, semanticModelId: string): Promise<void>;
}

export interface ExcelJobInfo {
  kind: ExcelJobKind;
  format: ExcelJobFormat;
  subject: ExcelJobSubject;
  userId: string;
  mode: ExcelJobMode | null;
  checkJobId: string | null;
}

/**
 * The job as the work of a caller sees it: the steps of `JobRecorder`
 * (`stepStarted`, `advance`, `stepEnded`, `skip`, `prove`, `proveIn`,
 * `signal`), and what an Excel job keeps besides them. The work does not end
 * the job: it returns (completed; the steps it did not reach are skipped) or
 * throws (failed, with `excelJobCodeOf`).
 */
export class ExcelJob extends JobRecorder<ExcelJobState> {
  constructor(
    job: { id: string; token: string },
    state: ExcelJobState,
    hooks: RecorderHooks<ExcelJobState>,
    readonly info: ExcelJobInfo,
    private readonly storage: ExcelJobStorage,
  ) {
    super(job, state, hooks);
  }

  /** Written with the next step or progress, or with the end. `counts` are merged by key. */
  record(change: { counts?: ExcelJobCounts; subjectVersion?: number; fileVersion?: number }): void {
    if (change.counts) this.state.counts = { ...this.state.counts, ...change.counts };
    if (change.subjectVersion !== undefined) this.state.subjectVersion = change.subjectVersion;
    if (change.fileVersion !== undefined) this.state.fileVersion = change.fileVersion;
  }

  /** The uploaded file of a `check` or an `import`. */
  async readFile(): Promise<ExcelJobFile> {
    const file = await this.storage.readFile();
    if (file) return file;
    // The row went with its subject or its person: stop as such a job does
    await this.prove();
    throw new ExcelJobError('workbook_unreadable');
  }

  /** The workbook of an `export`. Rejects when the job must stop. */
  async storeFile(file: ExcelJobFile): Promise<void> {
    await this.storage.storeFile(this, file);
  }

  /** The report of a `check` or an `import`. It may hold content. Rejects when the job must stop. */
  async storeReport(report: unknown): Promise<void> {
    await this.storage.storeReport(this, report);
  }

  /**
   * For the import that creates a model: call it in the transaction that
   * creates it, so that the job names the model if and only if it exists. It
   * holds the row of the job until the commit: call no other method of the job
   * after it inside that transaction.
   */
  async adoptModel(tx: Prisma.TransactionClient, semanticModelId: string): Promise<void> {
    if (this.stopReason) throw this.stopReason;
    if (!('newModelName' in this.info.subject)) throw new JobClaimLostError();
    await this.storage.adoptModel(tx, this, semanticModelId);
  }
}

export interface ExcelJobView {
  jobId: string;
  kind: ExcelJobKind;
  progress: JobProgressView;
  /** Null while the job runs, and when it stored none. */
  report: unknown;
  /** Of a completed export only. */
  file: { name: string; size: number; version: number | null; availableUntil: string } | null;
  /** Only of a job of a new model, once the model exists. */
  semanticModelId?: string;
}

/**
 * A new semantic model from a workbook (XL.6, #1263;
 * `docs/specs/EXCEL-WORKBOOKS.md`, "A new model from a workbook"), as
 * background jobs. The rows become a document (`model-from-rows.ts`), which is
 * checked and created as a new model from a file is (#958): the caller passes
 * that in as `create`, from a person's request. A check writes nothing; the
 * import reads the stored file again and repeats every check.
 *
 * Logs, the audit and a job's steps and counts hold ids, codes and numbers
 * only: never a cell, a name of an element or of a file.
 */
import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { WorkbookProcess } from '../../common/excel/workbook-process';
import type { ReadWorkbook } from '../../common/excel/workbook.types';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobKind, type ExcelJobSubject } from '../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { definitionOf } from '../elements/element-document';
import type { SourceChoices } from '../interchange/file-sources';
import { type NewModelHooks, type SourceCheck, readRequestDocument } from '../interchange/import-checks';
import type { LocatedProblem } from '../interchange/import-document';
import type { ReadDocument } from '../interchange/import-ossie-03';
import { SemanticModelsService } from '../semantic-models.service';
import type { ModelSource } from '../sources/source-rows';
import { modelFromRows } from './model-from-rows';
import type { ModelOverlayResult } from './model-overlay';
import {
  MAX_REPORTED,
  countChanges,
  modelDocumentOr,
  orderChanges,
  orderProblems,
  placeProblems,
  type ModelWorkbookReport,
  type NewModelChoices,
  type ReportChange,
} from './model-report';
import { MODEL_FORMAT } from './model-workbook';
import { readModelWorkbook } from './read-model-workbook';

/** The width of `excel_jobs.new_model_name`; a model's name may be longer. */
const MAX_JOB_NAME = 200;
/** Any name: the jobs of new models are told apart by their person. */
const ANY_NEW_MODEL: ExcelJobSubject = { newModelName: '' };

/** What a new model from a document answers, as far as a job reads it. */
export interface NewModelOutcome {
  problems: LocatedProblem[];
  warnings: LocatedProblem[];
  sources: SourceCheck;
  modelSources: ModelSource[];
  sourceMapping: { dataset: string; sourceKey: string }[];
  databasesChanged: { from: string; to: string; datasets: number }[];
  semanticModel: { id: string; name: string; modelVersion: number } | null;
}

/** The new model from a document that is already read, as the controller gives it. */
export type NewModelCreator = (
  read: ReadDocument,
  request: SourceChoices & { name: string; dryRun: boolean; fileName?: string },
  person: PersonActor,
  hooks: NewModelHooks,
) => Promise<NewModelOutcome>;

/** The rows of a file as the document and changes of a model of this name. */
interface Rows {
  overlay: ModelOverlayResult;
  file: ModelWorkbookReport['file'];
}

@Injectable()
export class SemanticModelExcelNewModelService {
  private readonly checks = new ExcelRateLimit('excel.new-model.check');
  private readonly imports = new ExcelRateLimit('excel.new-model.import');

  constructor(
    private readonly jobs: ExcelJobsService,
    private readonly workbooks: WorkbookProcess,
    private readonly semanticModels: SemanticModelsService,
  ) {}

  /** Counts a check against the limit of its person, before the upload is read. */
  async assertMayCheck(userId: string): Promise<void> {
    await this.checks.assert(userId);
  }

  /**
   * Starts a check of an uploaded file, or again of the file of the check
   * `checkJobId`: 409 `SEMANTIC_MODEL_NAME_TAKEN`, `EXCEL_JOB_RUNNING`,
   * `CHECK_NOT_COMPLETED`; 404 `EXCEL_JOB_NOT_FOUND` or a connection; 422
   * `SOURCE_NOT_DISCOVERABLE`.
   */
  async check(input: { file?: ExcelJobFile; checkJobId?: string; choices: NewModelChoices }, person: PersonActor, create: NewModelCreator) {
    const { file, checkJobId, choices } = input;
    await this.semanticModels.assertNameFree(choices.name);
    await this.assertConnections(choices, person);
    return this.jobs.start({
      kind: 'check',
      subject: subjectOf(choices.name),
      userId: person.id,
      file,
      checkJobId,
      work: (job) => this.runCheck(job, choices, person, create),
    });
  }

  /**
   * Starts the import of one completed check, which creates the model. What the
   * body leaves out is as the check was asked: 404 `EXCEL_JOB_NOT_FOUND`, 409
   * `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `SEMANTIC_MODEL_NAME_TAKEN`,
   * `EXCEL_JOB_RUNNING`, 429.
   */
  async import(body: { checkJobId: string } & Partial<NewModelChoices>, person: PersonActor, create: NewModelCreator) {
    const userId = person.id;
    await this.imports.assert(userId);
    const report = await this.requireCheck(body.checkJobId, userId);
    if (!report.valid || !report.choices) {
      throw new ConflictException({
        code: 'CHECK_HAS_PROBLEMS',
        message: 'This file cannot be imported as checked; fix its rows or choose its connections, and check it again',
      });
    }
    const choices: NewModelChoices = {
      name: body.name ?? report.choices.name,
      sourceMap: body.sourceMap ?? report.choices.sourceMap,
      defaultSource: body.defaultSource ?? report.choices.defaultSource,
    };
    await this.semanticModels.assertNameFree(choices.name);
    await this.assertConnections(choices, person);
    return this.jobs.start({
      kind: 'import',
      subject: subjectOf(choices.name),
      userId,
      checkJobId: body.checkJobId,
      work: (job) => this.runImport(job, choices, person, create),
    });
  }

  latest(kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest(ANY_NEW_MODEL, kind, userId);
  }

  job(jobId: string, userId: string) {
    return this.jobs.get(ANY_NEW_MODEL, jobId, { id: userId });
  }

  cancel(jobId: string, userId: string) {
    return this.jobs.cancel(ANY_NEW_MODEL, jobId, { id: userId });
  }

  /** The report of the person's own completed check of a new model. */
  private async requireCheck(jobId: string, userId: string): Promise<ModelWorkbookReport> {
    const check = await this.job(jobId, userId);
    if (check.kind !== 'check') throw new NotFoundException({ code: 'EXCEL_JOB_NOT_FOUND', message: 'No Excel job found' });
    const report = check.report as ModelWorkbookReport | null;
    if (check.progress.status !== 'completed' || !report) {
      throw new ConflictException({ code: 'CHECK_NOT_COMPLETED', message: 'The check of this file has not completed' });
    }
    return report;
  }

  /** Told at once, not by a failed job: the person reaches each chosen connection and its tables can be listed. */
  private async assertConnections({ sourceMap = {}, defaultSource }: NewModelChoices, person: PersonActor): Promise<void> {
    const targets = [...Object.values(sourceMap), ...(defaultSource ? [defaultSource] : [])];
    if (targets.length > 0) await this.semanticModels.assertNewSources(targets.map((t) => t.connectionId), person);
  }

  // ─── The jobs ──────────────────────────────────────────────────────────────

  private async readRows(job: ExcelJob, name: string): Promise<Rows> {
    const { file, workbook } = await readModelWorkbook(job, this.workbooks);
    return rowsOf(file, workbook, name);
  }

  private async runCheck(job: ExcelJob, choices: NewModelChoices, person: PersonActor, create: NewModelCreator): Promise<void> {
    await job.stepStarted('read_file');
    const { file, workbook } = await readModelWorkbook(job, this.workbooks);
    await job.stepEnded('read_file', 'done');

    await job.stepStarted('check_rows');
    const rows = rowsOf(file, workbook, choices.name);
    job.record({ counts: { rows: rows.file.rows } });
    await job.stepEnded('check_rows', 'done');

    let outcome: NewModelOutcome | null = null;
    let unmapped: ModelWorkbookReport['unmapped'];
    let severalDatabases: ModelWorkbookReport['severalDatabases'];
    // Without a dataset there is no document to check
    if ((definitionOf(rows.overlay.document)?.datasets as unknown[] | undefined)?.length) {
      const steps = stepsOf(job);
      try {
        outcome = await this.run(rows, choices, person, create, { onStep: steps.start }, true);
      } catch (error) {
        const { code, details } = refusalOf(error);
        // Not a failure of the check: the person says where each source is and checks again
        if (code === 'IMPORT_SOURCE_UNMAPPED') unmapped = unmappedOf(details);
        else if (code === 'SOURCE_SEVERAL_DATABASES') severalDatabases = [{ key: details.name as string, databases: details.databases as string[] }];
        else throw jobErrorOf(error);
      }
      await steps.end();
    }

    await job.stepStarted('compare');
    const report = this.report(rows, choices, outcome);
    if (unmapped) report.unmapped = unmapped;
    if (severalDatabases) {
      report.severalDatabases = severalDatabases;
      const [{ key, databases }] = severalDatabases;
      report.problems = [
        {
          severity: 'error' as const,
          code: 'SOURCE_SEVERAL_DATABASES',
          sheet: null,
          row: null,
          column: null,
          message: `The source “${key}” covers ${databases.length} databases and cannot become one; let it keep its databases.`,
        },
        ...report.problems,
      ];
      report.problemsTotal += 1;
    }
    report.valid = !unmapped && !report.problems.some((p) => p.severity === 'error');
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(job: ExcelJob, choices: NewModelChoices, person: PersonActor, create: NewModelCreator): Promise<void> {
    await job.stepStarted('read_file');
    const rows = await this.readRows(job, choices.name);
    job.record({ counts: { rows: rows.file.rows } });
    await job.stepEnded('read_file', 'done');
    if (rows.overlay.problems.some((p) => p.severity === 'error')) throw new ExcelJobError('import_refused');

    const steps = stepsOf(job);
    let outcome: NewModelOutcome;
    try {
      outcome = await this.run(rows, choices, person, create, { onStep: steps.start, onCreated: (tx, id) => job.adoptModel(tx, id) }, false);
    } catch (error) {
      throw jobErrorOf(error);
    }
    await steps.end();

    const report: ModelWorkbookReport = {
      ...this.report(rows, choices, outcome),
      modelVersion: outcome.semanticModel!.modelVersion,
      needsReview: rows.overlay.changes.filter((c) => c.change === 'added' && c.kind !== 'domain').length,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  /** The new model from the rows: a dry run, or the model itself. */
  private run({ overlay, file }: Rows, choices: NewModelChoices, person: PersonActor, create: NewModelCreator, hooks: NewModelHooks, dryRun: boolean) {
    const read = readRequestDocument({ document: overlay.document });
    return create(read, { ...choices, dryRun, fileName: file.name }, person, { ...hooks, format: 'xlsx' });
  }

  private report({ overlay, file }: Rows, choices: NewModelChoices, outcome: NewModelOutcome | null): ModelWorkbookReport {
    const empty = modelDocumentOr(null, choices.name);
    const changes: ReportChange[] = overlay.changes.map((change) => ({ ...change, changedSince: false }));
    const problems = orderProblems([...overlay.problems, ...(outcome ? placeProblems([...outcome.problems, ...outcome.warnings], overlay) : [])]);
    return {
      kind: 'semantic_model',
      mode: 'merge',
      valid: !problems.some((p) => p.severity === 'error'),
      file,
      outdated: null,
      counts: countChanges(empty, changes),
      changes: orderChanges(changes).slice(0, MAX_REPORTED),
      changesTotal: changes.length,
      problems: problems.slice(0, MAX_REPORTED),
      problemsTotal: problems.length,
      sources: outcome?.sources ?? { status: 'skipped', checked: 0, missing: [], unchecked: [] },
      choices,
      ...(outcome && outcome.modelSources.length > 0
        ? { modelSources: outcome.modelSources, sourceMapping: outcome.sourceMapping, databasesChanged: outcome.databasesChanged }
        : {}),
    };
  }
}

function rowsOf(file: ExcelJobFile, workbook: ReadWorkbook, name: string): Rows {
  const known = workbook.meta.format === MODEL_FORMAT;
  const version = known && workbook.meta.model_version ? Number(workbook.meta.model_version) : null;
  return {
    overlay: modelFromRows(workbook, name),
    file: {
      name: file.name,
      exportedAt: known ? (workbook.meta.exported_at ?? null) : null,
      version: version !== null && Number.isInteger(version) && version >= 0 ? version : null,
      sameSubject: false,
      rows: Object.values(workbook.sheets).reduce((sum, s) => sum + s.rows.length, 0),
    },
  };
}

const subjectOf = (name: string): { newModelName: string } => ({ newModelName: Array.from(name).slice(0, MAX_JOB_NAME).join('') });

/** Each step the creation says it starts ends the one before. */
function stepsOf(job: ExcelJob) {
  let running: 'check_document' | 'look_up_tables' | 'save' | null = null;
  const end = async () => {
    if (running) await job.stepEnded(running, 'done');
    running = null;
  };
  return {
    end,
    start: async (step: 'check_document' | 'look_up_tables' | 'save') => {
      await end();
      await job.stepStarted(step);
      running = step;
    },
  };
}

function refusalOf(error: unknown): { code: string | undefined; details: Record<string, unknown> } {
  const body = error instanceof HttpException ? (error.getResponse() as { code?: string; details?: Record<string, unknown> }) : null;
  return { code: body?.code, details: body?.details ?? {} };
}

function unmappedOf(details: Record<string, unknown>): NonNullable<ModelWorkbookReport['unmapped']> {
  const names = (details.names ?? []) as { name: string; databases: string[]; datasets: string[] }[];
  const unnamed = (details.unnamed ?? []) as string[];
  return [
    ...names.map(({ name, databases, datasets }) => ({ key: name, datasets, databases })),
    ...(unnamed.length > 0 ? [{ key: '', datasets: unnamed, databases: [] }] : []),
  ];
}

/** A refusal of the new model as the code of the job; anything else (a slow write, a stop) as it is. */
function jobErrorOf(error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  if (refusalOf(error).code === 'IMPORT_TOO_LARGE') return new ExcelJobError('workbook_too_large');
  // 422 of the document, a connection that is gone (404), a name taken meanwhile (409)
  return [404, 409, 422].includes(error.getStatus()) ? new ExcelJobError('import_refused') : error;
}

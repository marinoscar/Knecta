/**
 * A new semantic model from a YAML or JSON document (OSL.14, #1536), as
 * background jobs. The document is checked and created as `POST
 * /semantic-models/import` does: the caller passes that in as `create`, from a
 * person's request. A check writes nothing; the import reads the stored file
 * again and repeats every check.
 *
 * Logs, the audit and a job's steps and counts hold ids, codes and numbers
 * only: never a text, a name of an element or of a file.
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { StructuredFileProcess } from '../../common/structured-files/structured-file-process';
import { ExcelJobError, type ExcelJob, type ExcelJobFile, type ExcelJobKind } from '../../excel-jobs/excel-job';
import { ExcelJobsService } from '../../excel-jobs/excel-jobs.service';
import { ExcelRateLimit } from '../../excel-jobs/excel-rate-limit';
import { PrismaService } from '../../prisma/prisma.service';
import type { ModelWorkbookReport, NewModelChoices } from '../excel/model-report';
import { ANY_NEW_MODEL, newModelJobError, refusalOf, severalDatabasesProblem, stepsOf, subjectOf, unmappedOf } from '../excel/new-model-job';
import type { NewModelCreator, NewModelOutcome } from '../excel/semantic-model-excel-new-model.service';
import { SourceUnanswered, readRequestDocument } from '../interchange/import-checks';
import { datasetsOf, type LocatedProblem } from '../interchange/import-document';
import { SemanticModelsService } from '../semantic-models.service';
import { documentReport, reportProblem, type DocumentProblem } from './model-document-report';
import { LISTING_LIMIT_MS, MAX_DOCUMENT_JOB_VALUES, readModelDocument, type ModelDocumentFile } from './read-model-document';

interface Checked {
  outcome: NewModelOutcome | null;
  /** The document of the model to be. */
  after: unknown;
}

@Injectable()
export class SemanticModelDocumentNewModelService {
  /** Not a setting: only a test changes it. */
  listingLimitMs = LISTING_LIMIT_MS;
  private readonly checks = new ExcelRateLimit('document.new-model.check');
  private readonly imports = new ExcelRateLimit('document.new-model.import');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: ExcelJobsService,
    private readonly files: StructuredFileProcess,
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
      format: 'document',
      subject: subjectOf(choices.name),
      userId: person.id,
      file,
      checkJobId,
      work: (job) => this.runCheck(job, choices, person, create),
    });
  }

  /** Starts the import of one completed check, which creates the model; what the body leaves out is as the check was asked. */
  async import(body: { checkJobId: string } & Partial<NewModelChoices>, person: PersonActor, create: NewModelCreator) {
    await this.imports.assert(person.id);
    const report = await this.requireCheck(body.checkJobId, person.id);
    if (!report.valid || !report.choices) {
      throw new ConflictException({
        code: 'CHECK_HAS_PROBLEMS',
        message: 'This file cannot be imported as checked; fix it or choose its connections, and check it again',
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
      format: 'document',
      subject: subjectOf(choices.name),
      userId: person.id,
      checkJobId: body.checkJobId,
      work: (job) => this.runImport(job, choices, person, create),
    });
  }

  latest(kind: ExcelJobKind | undefined, userId: string) {
    return this.jobs.latest(ANY_NEW_MODEL, kind, userId, 'document');
  }

  job(jobId: string, userId: string) {
    return this.jobs.get(ANY_NEW_MODEL, jobId, { id: userId }, 'document');
  }

  cancel(jobId: string, userId: string) {
    return this.jobs.cancel(ANY_NEW_MODEL, jobId, { id: userId }, 'document');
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

  private async readFile(job: ExcelJob): Promise<ModelDocumentFile> {
    await job.stepStarted('read_file');
    const read = await readModelDocument(job, this.files);
    job.record({ counts: { rows: datasetsOf(read.document).length } });
    await job.stepEnded('read_file', 'done');
    return read;
  }

  private async runCheck(job: ExcelJob, choices: NewModelChoices, person: PersonActor, create: NewModelCreator): Promise<void> {
    const read = await this.readFile(job);
    const steps = stepsOf(job);
    await steps.start('check_document');
    const checked: Checked = { outcome: null, after: null };
    let unmapped: ModelWorkbookReport['unmapped'];
    let severalDatabases: ModelWorkbookReport['severalDatabases'];
    let refused: DocumentProblem[] = [];
    try {
      // The creation says it starts to check the document, which has started
      await this.run(job, read, choices, person, create, checked, { onStep: async (step) => void (step !== 'check_document' && (await steps.start(step))) }, true);
    } catch (error) {
      if (error instanceof SourceUnanswered) await this.unanswered(job, read, choices, error);
      const { code, details } = refusalOf(error);
      // Not a failure of the check: the person says where each source is and checks again
      if (code === 'IMPORT_SOURCE_UNMAPPED') unmapped = unmappedOf(details);
      else if (code === 'SOURCE_SEVERAL_DATABASES') severalDatabases = [{ key: details.name as string, databases: details.databases as string[] }];
      else if (code === 'OSSIE_VERSION_UNSUPPORTED') refused = (details.problems as LocatedProblem[]).map(reportProblem);
      else throw documentError(error);
    }
    await steps.end();
    // A file that was refused before the tables had none to look up
    await job.skip('look_up_tables', 'not_needed');

    await job.stepStarted('compare');
    const report = this.report(read, choices, checked, [...(severalDatabases ? [severalDatabasesProblem(severalDatabases[0])] : []), ...refused]);
    if (unmapped) {
      report.unmapped = unmapped;
      report.valid = false;
    }
    if (severalDatabases) report.severalDatabases = severalDatabases;
    job.record({ counts: { changes: report.changesTotal, problems: report.problemsTotal } });
    await job.storeReport(report);
    await job.stepEnded('compare', 'done');
  }

  private async runImport(job: ExcelJob, choices: NewModelChoices, person: PersonActor, create: NewModelCreator): Promise<void> {
    const read = await this.readFile(job);
    const steps = stepsOf(job);
    const checked: Checked = { outcome: null, after: null };
    try {
      await this.run(job, read, choices, person, create, checked, { onStep: steps.start, onCreated: (tx, id) => job.adoptModel(tx, id) }, false);
    } catch (error) {
      if (error instanceof SourceUnanswered) await this.unanswered(job, read, choices, error);
      throw documentError(error);
    }
    await steps.end();

    const built = this.report(read, choices, checked, []);
    const report: ModelWorkbookReport = {
      ...built,
      modelVersion: checked.outcome!.semanticModel!.modelVersion,
      needsReview: built.changesTotal - built.counts.domain.added,
    };
    job.record({ counts: { changes: report.changesTotal } });
    await job.storeReport(report);
  }

  /** The new model from the document: a dry run, or the model itself. */
  private async run(
    job: ExcelJob,
    read: ModelDocumentFile,
    choices: NewModelChoices,
    person: PersonActor,
    create: NewModelCreator,
    checked: Checked,
    hooks: Parameters<NewModelCreator>[3],
    dryRun: boolean,
  ): Promise<void> {
    const document = readRequestDocument({ document: read.document }, MAX_DOCUMENT_JOB_VALUES);
    checked.outcome = await create(document, { ...choices, dryRun, fileName: read.fileName }, person, {
      ...hooks,
      format: read.format,
      signal: job.signal,
      listingLimitMs: this.listingLimitMs,
      onTables: (done, total) => job.advance('look_up_tables', done, total),
      onDocument: (result) => (checked.after = result),
    });
  }

  private report(read: ModelDocumentFile, choices: NewModelChoices, { outcome, after }: Checked, refused: DocumentProblem[]): ModelWorkbookReport {
    const problems = [...refused, ...(outcome ? [...outcome.problems, ...outcome.warnings].map(reportProblem) : [])];
    return {
      ...documentReport({ mode: 'merge', fileName: read.fileName, modelName: choices.name, before: null, after, problems }),
      sources: outcome?.sources ?? { status: 'skipped', checked: 0, missing: [], unchecked: [] },
      choices,
      ...(outcome ? { specVersion: outcome.specVersion, lossy: outcome.lossy, fixedIssues: outcome.fixedIssues } : {}),
      ...(outcome && outcome.modelSources.length > 0
        ? { modelSources: outcome.modelSources, sourceMapping: outcome.sourceMapping, databasesChanged: outcome.databasesChanged }
        : {}),
    };
  }

  /** Ends the job `source_unavailable`, with the connection that did not answer in its report. */
  private async unanswered(job: ExcelJob, read: ModelDocumentFile, choices: NewModelChoices, { connectionId }: SourceUnanswered): Promise<never> {
    const connection = await this.prisma.dataConnection.findUnique({ where: { id: connectionId }, select: { name: true } });
    const report = this.report(read, choices, { outcome: null, after: null }, []);
    await job.storeReport({ ...report, valid: false, unavailable: [{ connectionId, connectionName: connection?.name ?? '' }] });
    throw new ExcelJobError('source_unavailable');
  }
}

function documentError(error: unknown): unknown {
  const code = refusalOf(error).code;
  if (code === 'IMPORT_TOO_LARGE') return new ExcelJobError('document_too_complex');
  if (code === 'IMPORT_UNREADABLE') return new ExcelJobError('document_unreadable');
  return newModelJobError(error);
}

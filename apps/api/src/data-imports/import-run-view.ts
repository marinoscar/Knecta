import { DataImportRunStatus, DataImportStatus, type DataImport, type DataImportRun, type Prisma } from '@prisma/client';
import { interruptSteps, JobSteps, type JobProgressView, type JobStarter, type JobStatus, type JobStep } from '../common/jobs/job-steps';
import { withoutJobColumns } from '../common/jobs/job-columns';
import { LEFT_BEHIND_MESSAGE } from '../common/jobs/live-rows';
import type { DataImportStreamEvent, ImportRunError, ImportRunErrorCode, OutputTable } from './data-imports.types';

/** The steps of an import run (#823). Their keys are the run statuses of the same name. */
export type ImportStepKey = 'parsing' | 'converting' | 'uploading' | 'connecting';
/** `tables_failed`: some tables could not be converted; the others were imported. */
export type ImportStepCode = ImportRunErrorCode | 'tables_failed';
export type ImportStep = ReturnType<typeof IMPORT_STEPS.initial>[number];

export const IMPORT_STEPS = new JobSteps<ImportStepKey, ImportStepCode>(
  [
    { key: 'parsing', weight: 45 },
    { key: 'converting', weight: 40 },
    { key: 'uploading', weight: 13 },
    { key: 'connecting', weight: 2 },
  ],
  ['import_failed', 'no_table_converted', 'file_too_complex', 'file_reader_stopped', 'file_read_too_slow', 'cancelled', 'abandoned', 'tables_failed'],
);

/** `DataImportRun.progress`, as stored. A run from before #823 has the fields of `LegacyProgress` instead of steps. */
export interface StoredImportProgress {
  steps?: JobStep[];
  rowsDone?: number;
  /** Absent when there are none. */
  sheetsWithoutData?: number;
  /** Absent when there are none. A job row holds counts only: which columns is on the import. */
  unfitValues?: number;
  code?: string | null;
}
interface LegacyProgress extends StoredImportProgress {
  phase?: ImportStepKey;
  tablesDone?: number;
  tablesTotal?: number;
}

/**
 * `progress` of a run in the API. `phase`, `tablesDone`, `tablesTotal` and
 * `code` are deprecated: `steps` and `errorCode` say the same.
 */
export type ImportRunProgress = JobProgressView & {
  /** Rows converted so far, of all tables. */
  rowsDone: number;
  /** Sheets that were left out because nothing is in them; they are no failure. */
  sheetsWithoutData: number;
  /** Values left empty because their column's type cannot hold them (#1134). */
  unfitValues: number;
  phase: ImportStepKey | null;
  tablesDone: number;
  tablesTotal: number;
  code?: string;
};

export type RunWithStarter = DataImportRun & { createdByUser?: JobStarter | null };

/** What the progress is made of. */
type ProgressColumns = Pick<RunWithStarter, 'status' | 'currentPhase' | 'progress' | 'createdAt' | 'startedAt' | 'completedAt' | 'updatedAt' | 'createdByUser'>;

export const CANCELLED_MESSAGE = 'Cancelled';

/** The stored steps. Those of a run without any follow from its phase. */
function stepsOf(run: Pick<DataImportRun, 'status' | 'currentPhase'>, progress: LegacyProgress): ImportStep[] {
  if (progress.steps) return IMPORT_STEPS.parse(progress.steps);
  const steps = IMPORT_STEPS.initial();
  if (run.status === DataImportRunStatus.completed) return steps.map((step) => ({ ...step, state: 'done' }));
  const at = steps.findIndex(({ key }) => key === (progress.phase ?? run.currentPhase ?? run.status));
  return steps.map((step, i) => {
    if (i < at) return { ...step, state: 'done' };
    if (i > at) return step;
    return { ...step, state: 'running', done: progress.tablesDone ?? null, total: progress.tablesTotal ?? null };
  });
}

function jobStatus(status: DataImportRunStatus, steps: readonly ImportStep[]): JobStatus {
  switch (status) {
    case 'pending':
      return 'queued';
    case 'completed':
      return steps.every((step) => step.state !== 'failed') ? 'completed' : 'partial';
    case 'failed':
    case 'cancelled':
      return status;
    default:
      return 'running';
  }
}

export function progressOf(run: ProgressColumns): ImportRunProgress {
  const stored = (run.progress ?? {}) as LegacyProgress;
  let steps = stepsOf(run, stored);
  const status = jobStatus(run.status, steps);
  // Whoever ended the run was not its worker, which alone writes the steps
  if (status === 'cancelled') steps = steps.map((step) => (step.state === 'running' ? { ...step, state: 'waiting' } : step));
  if (status === 'failed') steps = interruptSteps(steps, (stored.code ?? 'import_failed') as ImportStepCode);

  const view = IMPORT_STEPS.view(
    {
      kind: 'import',
      status,
      steps,
      errorCode: stored.code,
      startedAt: run.startedAt ?? run.createdAt,
      finishedAt: run.completedAt,
      updatedAt: run.updatedAt,
      startedByUser: run.createdByUser,
    },
    { cancel: true, retry: true },
  )!;
  const at = steps[view.stepIndex - 1];
  const counted = at.key === 'connecting' ? steps[view.stepIndex - 2] : at;
  return {
    ...view,
    rowsDone: stored.rowsDone ?? 0,
    sheetsWithoutData: stored.sheetsWithoutData ?? 0,
    unfitValues: stored.unfitValues ?? 0,
    phase: status === 'queued' ? null : at.key,
    tablesDone: counted.done ?? 0,
    tablesTotal: counted.total ?? 0,
    ...(stored.code ? { code: stored.code } : {}),
  };
}

/** A run as the API shows it: without the columns of its worker (#819), and with the progress of its job. */
export function publicRun({ createdByUser, ...run }: RunWithStarter) {
  return { ...withoutJobColumns(run), progress: progressOf({ ...run, createdByUser }) };
}
export type PublicImportRun = ReturnType<typeof publicRun>;

/** The last event of a stream, from what is stored. A run that is gone was cancelled and replaced, or deleted with its import. */
export function finalEvent(
  run: PublicImportRun | null,
  dataImport: Pick<DataImport, 'status' | 'outputTables' | 'totalRowCount' | 'totalSizeBytes'> | null,
): DataImportStreamEvent {
  const timestamp = new Date().toISOString();
  if (run?.status === DataImportRunStatus.completed) {
    const data = {
      importId: run.importId,
      runId: run.id,
      status: dataImport?.status ?? DataImportStatus.ready,
      totalTables: ((dataImport?.outputTables ?? []) as unknown as OutputTable[]).length,
      totalRows: Number(dataImport?.totalRowCount ?? 0),
      totalBytes: Number(dataImport?.totalSizeBytes ?? 0),
    };
    return { type: 'run_complete', data, timestamp };
  }
  const error: ImportRunError =
    run?.status === DataImportRunStatus.failed
      ? { code: (run.progress.code ?? 'import_failed') as ImportRunErrorCode, message: run.errorMessage ?? LEFT_BEHIND_MESSAGE.interrupted }
      : { code: 'cancelled', message: CANCELLED_MESSAGE };
  return { type: 'run_error', data: error, timestamp };
}

export const asStored = (progress: StoredImportProgress): Prisma.InputJsonObject => progress as unknown as Prisma.InputJsonObject;

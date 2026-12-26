import type { DataImport, DataImportProgress, DataImportRun } from '../../types';
import type { JobProgressStep } from '../../types/jobProgress';

const KEYS = ['parsing', 'converting', 'uploading', 'connecting'];

/** The four steps with the step `at` (from 1) in `state`, those before it done and those after it waiting. */
export const importRunSteps = (at: number, state: JobProgressStep['state'], counts: Partial<JobProgressStep>[] = []): JobProgressStep[] =>
  KEYS.map((key, i) => ({
    key,
    state: i + 1 < at ? 'done' : i + 1 === at ? state : 'waiting',
    done: null,
    total: null,
    errorCode: null,
    ...counts[i],
  }));

export const importProgress = (overrides: Partial<DataImportProgress> = {}): DataImportProgress => ({
  kind: 'import',
  status: 'running',
  percent: 36,
  stepIndex: 2,
  stepCount: 4,
  steps: importRunSteps(2, 'running', [{ done: 7, total: 7 }, { done: 3, total: 7 }]),
  startedAt: '2026-02-01T10:00:00Z',
  finishedAt: null,
  updatedAt: '2026-02-01T10:00:20Z',
  startedBy: { id: 'user-1', name: 'Lucía Fernández' },
  errorCode: null,
  canCancel: true,
  canRetry: false,
  rowsDone: 1204880,
  sheetsWithoutData: 0,
  ...overrides,
});

const ENDED = { finishedAt: '2026-02-01T10:02:05Z', canCancel: false } as const;

/** Progress of a run in each state it can show. */
export const IMPORT_PROGRESS = {
  queued: importProgress({ status: 'queued', percent: 0, stepIndex: 1, steps: importRunSteps(1, 'waiting'), rowsDone: 0 }),
  running: importProgress(),
  completed: importProgress({ ...ENDED, status: 'completed', percent: 100, stepIndex: 4, steps: importRunSteps(4, 'done', [{ done: 7, total: 7 }, { done: 7, total: 7 }, { done: 7, total: 7 }]), rowsDone: 2410022 }),
  partial: importProgress({
    ...ENDED,
    status: 'partial',
    percent: 100,
    steps: importRunSteps(4, 'done', [{ done: 7, total: 7 }, { state: 'failed', done: 5, total: 7, errorCode: 'tables_failed' }, { done: 5, total: 5 }]),
    canRetry: true,
  }),
  failed: importProgress({ ...ENDED, status: 'failed', steps: importRunSteps(2, 'failed', [{ done: 7, total: 7 }, { done: 3, total: 7 }]), errorCode: 'file_too_complex', canRetry: true }),
  cancelled: importProgress({ ...ENDED, status: 'cancelled', steps: importRunSteps(2, 'waiting', [{ done: 7, total: 7 }]), canRetry: true }),
};

export function buildImportRun(overrides: Partial<DataImportRun> = {}): DataImportRun {
  return {
    id: 'run-1',
    importId: 'import-1',
    status: 'converting',
    currentPhase: 'converting',
    progress: IMPORT_PROGRESS.running,
    config: null,
    errorMessage: null,
    startedAt: '2026-02-01T10:00:00Z',
    completedAt: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    ...overrides,
  };
}

export function buildDataImport(overrides: Partial<DataImport> = {}): DataImport {
  return {
    id: 'import-1',
    name: 'Ventas 2026',
    sourceFileName: 'ventas.xlsx',
    sourceFileType: 'excel',
    sourceFileSizeBytes: 2048,
    sourceStoragePath: 'data-imports/import-1/source/ventas.xlsx',
    status: 'pending',
    config: null,
    parseResult: null,
    outputTables: null,
    plannedTables: null,
    totalRowCount: null,
    totalSizeBytes: null,
    errorMessage: null,
    connectionId: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    liveRun: null,
    ...overrides,
  };
}

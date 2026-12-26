import type { JobProgressStep, JobProgressView } from '../../types/jobProgress';
import type { SampleDataState, SampleDataView } from '../../types/sampleData';

export const SAMPLE_STEPS = {
  install: ['download', 'verify', 'create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'add_questions'],
  remove: ['delete_ontology', 'delete_model', 'delete_connection', 'drop_database'],
} as const;

/** An install or removal at step `at` (its key); the steps before it are done. */
export function sampleJob(kind: 'install' | 'remove', at: string, step: Partial<JobProgressStep> = {}, over: Partial<JobProgressView> = {}): JobProgressView {
  const keys: readonly string[] = SAMPLE_STEPS[kind];
  const index = keys.indexOf(at);
  const now = new Date().toISOString();
  return {
    kind,
    status: 'running',
    percent: 20,
    stepIndex: index + 1,
    stepCount: keys.length,
    steps: keys.map((key, i) => ({ key, state: i < index ? 'done' : i === index ? 'running' : 'waiting', done: null, total: null, errorCode: null, ...(i === index && step) })),
    startedAt: now,
    finishedAt: null,
    updatedAt: now,
    startedBy: { id: 'u-1', name: 'María López' },
    errorCode: null,
    canCancel: false,
    canRetry: false,
    ...over,
  };
}

export const failedSampleJob = (kind: 'install' | 'remove', at: string, errorCode: string, step: Partial<JobProgressStep> = {}): JobProgressView =>
  sampleJob(kind, at, { state: 'failed', errorCode, ...step }, { status: 'failed', errorCode, canRetry: true, finishedAt: new Date().toISOString() });

export function sampleData(state: SampleDataState, over: Partial<SampleDataView> = {}): SampleDataView {
  const ready = state === 'ready';
  return {
    state,
    complete: ready,
    databaseName: 'knecta_sample_adventureworks',
    sample: {
      key: 'adventure-works',
      title: 'Adventure Works',
      description: 'Sales and products of a bicycle company.',
      tables: 13,
      datasets: 14,
      questions: 40,
      downloadBytes: 22_400_000,
      downloadHost: 'raw.githubusercontent.com',
      sourceUrl: 'https://github.com/microsoft/sql-server-samples',
      licence: 'MIT',
    },
    embeddingsAvailable: true,
    blocker: null,
    progress: null,
    errorCode: null,
    connection: ready ? { id: 'c-9', name: 'Adventure Works (sample)' } : null,
    semanticModel: ready ? { id: 'm-9', name: 'Adventure Works (sample)' } : null,
    ontology: ready ? { id: 'o-9', name: 'Adventure Works (sample)', status: 'ready' } : null,
    questionsAdded: ready ? 40 : 0,
    installedAt: ready ? '2026-12-25T10:00:00.000Z' : null,
    ...over,
  };
}

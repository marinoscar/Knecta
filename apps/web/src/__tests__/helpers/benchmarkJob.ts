import type { JobProgressStep, JobProgressView } from '../../types/jobProgress';

/** Steps per kind, as apps/api/src/benchmarks/suites/suite-job-steps.ts plans them. */
export const JOB_STEPS: Record<string, string[]> = {
  install: ['create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'index_values'],
  reload_data: ['create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'index_values'],
  restore: ['create_database', 'load_data', 'create_connection', 'create_model', 'build_ontology', 'index_values'],
  uninstall: ['delete_generated', 'delete_ontology', 'delete_model', 'delete_connection', 'drop_database'],
  generate: ['generate_model', 'build_ontology', 'score'],
  remove_generated: ['delete_ontology', 'delete_model'],
  pack_install: ['download', 'verify', 'load_data', 'check_reference_sql'],
  pack_uninstall: ['delete_generated', 'delete_connection', 'drop_database', 'delete_files'],
  component_checks: ['context_pack_recall', 'join_paths', 'value_index_matches', 'semantic_model_vs_gold'],
};

function job(kind: string, at: string, over: Partial<JobProgressView>, current: Partial<JobProgressStep>): JobProgressView {
  const keys = JOB_STEPS[kind];
  const index = keys.indexOf(at);
  return {
    kind,
    status: 'running',
    percent: 34,
    stepIndex: index + 1,
    stepCount: keys.length,
    steps: keys.map((key, i) => ({ key, state: i < index ? 'done' : 'waiting', done: null, total: null, errorCode: null, ...(i === index && current) })),
    startedAt: new Date(Date.now() - 80_000).toISOString(),
    finishedAt: null,
    updatedAt: new Date().toISOString(),
    startedBy: null,
    errorCode: null,
    canCancel: false,
    canRetry: false,
    ...over,
  };
}

/** Running at step `at`, with its counts. */
export const runningJob = (kind: string, at: string, counts: { done: number; total: number } | null = null): JobProgressView => job(kind, at, {}, { state: 'running', ...counts });

/** Failed at step `at`; every failure can be tried again. */
export const failedJob = (kind: string, at: string, errorCode: string): JobProgressView =>
  job(kind, at, { status: 'failed', finishedAt: new Date().toISOString(), errorCode, canRetry: true }, { state: 'failed', errorCode });

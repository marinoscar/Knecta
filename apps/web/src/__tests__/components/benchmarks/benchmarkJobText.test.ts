// The words of the background work on benchmark suites (#829).
import { describe, it, expect } from 'vitest';
import {
  jobErrorDetail,
  jobErrorText,
  jobListLine,
  jobOfState,
  jobStepCount,
  jobStepDetail,
  jobStepStateText,
  jobStepTitle,
  suiteJobStatus,
} from '../../../components/benchmarks/jobs/benchmarkJobText';
import { suiteRetry } from '../../../components/benchmarks/jobs/retrySuiteJob';
import { failedJob, JOB_STEPS, runningJob } from '../../helpers/benchmarkJob';
import type { JobProgressStep } from '../../../types/jobProgress';

const step = (over: Partial<JobProgressStep>): JobProgressStep => ({ key: 'load_data', state: 'running', done: null, total: null, errorCode: null, ...over });

describe('steps', () => {
  it('names every step of every kind', () => {
    for (const [kind, keys] of Object.entries(JOB_STEPS)) for (const key of keys) expect(jobStepTitle(key, { kind }), `${kind} ${key}`).not.toBe('Another step');
    expect(jobStepTitle('step_of_a_later_version', { kind: 'install' })).toBe('Another step');
    expect(jobStepTitle('constructor', { kind: 'constructor' })).toBe('Another step');
  });

  it.each([
    ['load_data', 8, 13, '8 of 13 tables'],
    ['index_values', 45, 100, '45%'],
    ['generate_model', 0, 100, '0%'],
    ['download', 312_000_000, 800_943_648, '312 MB of 801 MB'],
    ['check_reference_sql', 1200, 1500, '1,200 of 1,500 questions'],
    ['context_pack_recall', 9, 83, '9 of 83 questions'],
    ['drop_database', 1, 2, '1 of 2 databases'],
    ['drop_database', 0, 1, null],
    ['create_model', null, null, null],
  ])('%s with %s of %s reads %s', (key, done, total, text) => {
    expect(jobStepCount({ key, done, total })).toBe(text);
  });

  it('a check that could not run is inconclusive, and one that ended is never "Passed" or "Done"', () => {
    const job = runningJob('component_checks', 'join_paths');
    const skipped = step({ key: 'join_paths', state: 'skipped', errorCode: 'inconclusive' });
    expect(jobStepStateText(skipped, job)).toBe('Inconclusive');
    expect(jobStepDetail(skipped, job)).toMatch(/could not run/);
    expect(jobStepStateText(step({ key: 'join_paths', state: 'done' }), job)).toBe('Checked');
  });

  it('a step skipped for a reason this version does not know reads "Skipped", never the code', () => {
    const skipped = step({ state: 'skipped', errorCode: 'a_new_reason' });
    expect(jobStepStateText(skipped, runningJob('install', 'load_data'))).toBe('Skipped');
    expect(jobStepDetail(skipped, { kind: 'install' })).toBeNull();
  });

  it('a step after the failed one was not started', () => {
    expect(jobStepStateText(step({ state: 'waiting' }), failedJob('install', 'load_data', 'internal'))).toBe('Not started');
  });
});

describe('failures', () => {
  const CODES = ['insufficient_privilege', 'embeddings_unavailable', 'embeddings_incomplete', 'relationship_not_confirmed', 'ontology_failed', 'value_index_failed',
    'agent_failed', 'checksum_mismatch', 'download_failed', 'pack_empty', 'in_use', 'interrupted'];
  it('has its own sentence for every code, and the general one for another', () => {
    const general = jobErrorText('internal');
    expect(new Set([general, ...CODES.map(jobErrorText)]).size).toBe(CODES.length + 1);
    expect(jobErrorText('a_new_code')).toBe(general);
    expect(jobErrorText(null)).toBe(general);
  });

  it("adds the server's words, but not to a restart", () => {
    expect(jobErrorDetail({ errorCode: 'internal' }, 'connection reset')).toBe('connection reset');
    expect(jobErrorDetail({ errorCode: 'interrupted' }, 'Knecta restarted')).toBeNull();
  });
});

describe('a suite in a list', () => {
  const suite = { key: 's', title: 'Knecta fixture' };

  it('never shows an older job as the current one', () => {
    const old = failedJob('install', 'load_data', 'internal');
    expect(jobOfState(old, 'installing')).toBeNull();
    expect(jobOfState(old, 'factory')).toBeNull();
    expect(jobOfState(old, 'failed')).toBe(old);
    expect(suiteJobStatus({ ...suite, state: 'installing', progress: old })).toMatchObject({ line: 'Its steps were not recorded', percent: null });
  });

  it('says the step while it runs and where it stopped', () => {
    expect(jobListLine(runningJob('install', 'load_data'))).toBe('Step 2 of 6 · Load the data');
    expect(suiteJobStatus({ ...suite, state: 'failed', progress: failedJob('restore', 'build_ontology', 'ontology_failed') })).toMatchObject({
      statusLabel: 'Restore failed',
      line: 'Stopped at step 5 of 6 · Rebuild the ontology',
    });
    expect(suiteJobStatus({ ...suite, state: 'factory', progress: null })).toMatchObject({ line: null });
  });

  it('retries the operation that failed, with the permission it needs', () => {
    const all = { run: true, writeOntology: true };
    const retry = (kind: string, at: string, can = all) => suiteRetry({ key: 's', state: 'failed', progress: failedJob(kind, at, 'internal') }, can)?.noun ?? null;
    expect(retry('install', 'load_data')).toBe('install');
    expect(retry('reload_data', 'load_data')).toBe('reload');
    expect(retry('restore', 'load_data')).toBe('restore');
    expect(retry('uninstall', 'drop_database')).toBe('uninstall');
    expect(retry('pack_uninstall', 'drop_database')).toBe('uninstall');
    expect(retry('pack_install', 'download')).toBeNull();
    expect(retry('install', 'load_data', { run: true, writeOntology: false })).toBeNull();
    expect(retry('uninstall', 'drop_database', { run: true, writeOntology: false })).toBe('uninstall');
    expect(retry('uninstall', 'drop_database', { run: false, writeOntology: true })).toBeNull();
    expect(suiteRetry({ key: 's', state: 'failed', progress: null }, all)?.noun).toBe('install');
    expect(suiteRetry({ key: 's', state: 'factory', progress: null }, all)).toBeNull();
  });
});

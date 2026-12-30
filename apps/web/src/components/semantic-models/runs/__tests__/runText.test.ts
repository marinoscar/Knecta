/** #822: every word about a run, from its progress. */
import { describe, it, expect } from 'vitest';
import type { CheckedRelationship } from '../../../../services/semanticModelRunProgress';
import type { JobProgressStep } from '../../../../types/jobProgress';
import { cardStatus, cardTitle, foundSentence, footerText, progressOfRun, runErrorText, runJobStatus, stepDetail, stepStateText, stepTitle, stopRunBody } from '../runText';
import { COUNTS, liveRun, progressAt, run, stoppedRun, type ProgressAt } from './fixtures';

const words = (at: ProgressAt) => {
  const p = progressAt(at);
  return p.steps.map((s) => stepStateText(s, p));
};
const step = (key: string, over: Partial<JobProgressStep> = {}): JobProgressStep => ({ key, state: 'done', done: null, total: null, errorCode: null, ...over });

describe('the steps', () => {
  it('counts what a step did, and the tables that failed where they are counted', () => {
    expect(words({ steps: COUNTS, failedTables: ['a', 'b'] })).toEqual(['Done · 120 tables', '46 of 120, 2 failed', 'Waiting', 'Waiting', 'Waiting', 'Waiting']);
    expect(words({ at: 'profile_tables', steps: { profile_tables: { done: 23, total: 66 } }, failedTables: ['a'] })[0]).toBe('23 of 66, 1 failed');
    expect(words({ at: 'profile_tables' })[0]).toBe('Working');
    expect(words({ at: 'check_metrics', steps: { describe_datasets: { done: 120, total: 120 }, prove_relationships: { done: 61, total: 61 } }, failedTables: ['a', 'b'] }).slice(1, 4)).toEqual([
      'Done · 118 tables, 2 failed',
      'Done · 61 checked',
      'Done',
    ]);
    // Nothing to count
    expect(words({ at: 'check_metrics', steps: { prove_relationships: { done: 0, total: 0 } } })[2]).toBe('Done');
  });

  it('says where a run stopped, and what it never started', () => {
    expect(words({ at: 'prove_relationships', status: 'failed', steps: { prove_relationships: { state: 'failed', done: 14, total: 61 } } }).slice(2, 4)).toEqual(['Stopped at 14 of 61', 'Not started']);
    expect(words({ status: 'cancelled', steps: { describe_datasets: { state: 'waiting', done: 46, total: 120 } } }).slice(1, 3)).toEqual(['Stopped at 46 of 120', 'Not started']);
    expect(words({ status: 'partial', steps: { describe_datasets: { state: 'failed', done: 3, total: 3 } } })[1]).toBe('Failed');
  });

  it('tells the two kinds of relationships apart only over several connections', () => {
    expect(stepTitle('prove_relationships', progressAt().steps)).toBe('Find and prove relationships');
    expect(stepTitle('prove_relationships', progressAt({ across: true }).steps)).toBe('Relationships inside each connection');
    expect(stepTitle('cross_source_relationships', [])).toBe('Relationships across connections');
    expect(stepTitle('constructor', [])).toBe('Another step');
  });

  it('says why a step was skipped, and what a lost one means', () => {
    const p = progressAt({ status: 'partial' });
    expect(stepDetail(step('check_metrics', { state: 'skipped', errorCode: 'not_requested' }), p)).toBe('This run was not asked to do this step.');
    expect(stepDetail(step('suggest_domains', { state: 'skipped', errorCode: 'switched_off' }), p)).toBe('This step is switched off in the settings.');
    expect(stepDetail(step('check_metrics', { state: 'failed', errorCode: 'llm_error' }), p)).toBe('The AI model did not answer as expected. The rest of the model is saved.');
    expect(stepDetail(step('suggest_domains'), p)).toBe('A business domain for each table');
  });
});

describe('the outcome', () => {
  it('says what a stopped run keeps, by kind', () => {
    const failed = progressAt({ at: 'prove_relationships', status: 'failed', errorCode: 'internal' });
    expect(cardTitle(failed)).toBe('The run stopped at step 3');
    expect(cardStatus(failed, true)).toBe(
      'Something went wrong on the server: start again, and tell your administrator if it happens again. No model was saved. The tables, the name and the context you chose are kept for the next try.',
    );
    expect(cardStatus(progressAt({ status: 'cancelled', kind: 'regenerate' }))).toBe('The model was not changed.');
    expect(cardStatus(progressAt({ status: 'cancelled' }))).toBe('No model was saved.');
    expect(cardStatus(progressAt({ status: 'failed', kind: 'regenerate', errorCode: 'model_not_found' }))).toBe('The semantic model was deleted while the run worked.');
  });

  it('says what a partial model lacks', () => {
    const p = progressAt({ status: 'partial', at: 'verify_and_save', steps: { suggest_domains: { state: 'failed' }, check_metrics: { state: 'failed' } } });
    expect(cardTitle(p)).toBe('The model is ready, but no domains were suggested and no metrics were proposed');
  });

  it.each([
    'switched_off', 'nothing_to_do', 'not_requested', 'no_tables_read', 'no_tables_described', 'llm_error', 'llm_key_refused', 'llm_not_configured', 'model_invalid', 'merge_failed',
    'model_not_found', 'context_exceeds_model_window', 'abandoned', 'interrupted',
  ])('has its own sentence for %s, without the code', (code) => {
    expect(runErrorText(code)).not.toBe(runErrorText('internal'));
    expect(runErrorText(code)).not.toContain(code);
    expect(runErrorText(code)).toMatch(/\.$/);
  });

  it('never shows a code it does not know', () => {
    for (const code of ['toString', 'something_new', null, undefined]) expect(runErrorText(code)).toBe(runErrorText('internal'));
  });

  it('promises that the run goes on without the browser, not without Knecta', () => {
    expect(footerText(progressAt())).toBe('You can leave this page or close the browser: the run continues. The model opens for review when all steps are done.');
    expect(footerText(progressAt({ kind: 'regenerate' }))).toContain('The model is updated when all steps are done.');
    expect(footerText(progressAt({ status: 'failed' }))).toBeNull();
    expect(stopRunBody({ kind: 'regenerate' })).toContain('the model stays as it is');
  });
});

describe('a run in a list', () => {
  it('says how far it is, or where it stopped', () => {
    expect(runJobStatus(liveRun(), 'Ventas')).toEqual({ status: 'generating', statusLabel: 'Generating', line: 'Step 2 of 6 · Describe tables and fields', percent: 31, percentLabel: 'Progress of: Ventas' });
    expect(runJobStatus(stoppedRun('failed', { at: 'prove_relationships' }), 'Ventas')).toEqual({ status: 'failed', statusLabel: 'Run stopped', line: 'Stopped at step 3 of 6' });
    expect(runJobStatus(stoppedRun('cancelled'), 'Ventas')).toEqual({ status: 'cancelled', statusLabel: undefined });
    expect(runJobStatus(run(), 'Ventas')).toEqual({ status: 'completed' });
  });

  it('makes a progress for a run of an API that gives none', () => {
    expect(progressOfRun(liveRun({}, { progress: null }))).toMatchObject({ status: 'running', steps: [], canCancel: true, finishedAt: null });
    expect(progressOfRun(run())).toMatchObject({ status: 'completed', finishedAt: '2026-12-21T09:18:12Z', canCancel: false });
  });
});

it('words a proof that says nothing, and a join that is empty', () => {
  const checked: CheckedRelationship = { fromDataset: 'a', fromColumns: ['id'], toDataset: 'b', toColumns: ['id'], crossSource: true, outcome: 'inconclusive', reasonCode: 'dense_integer_keys', engine: 'duckdb' };
  expect(foundSentence(checked)).toBe('Not proven: both sides use serial numbers, so a match says little; name the link in the generation context, or decide yourself');
  expect(foundSentence({ ...checked, crossSource: false, engine: 'warehouse', outcome: 'failed', reasonCode: 'join_empty' })).toBe('Not added: join returned no rows');
});

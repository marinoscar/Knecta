/** The progress card of a check-up (#824): its words, its states and the phone. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { DoctorEndedCard, DoctorProgressCard, type DoctorProgressCardProps } from '../../../../components/ontologies/doctor/DoctorProgressCard';
import { endedText, stepDetail, stepStateText, stepTitle, starterText } from '../../../../components/ontologies/doctor/doctorProgressText';
import type { DoctorLiveRun } from '../../../../services/ontologyDoctor';
import { render } from '../../../utils/test-utils';
import { mockViewportWidth } from '../../../utils/viewport';
import { FULL_STEPS, progressAt, run } from './fixtures';

const live = (over: Partial<DoctorLiveRun> = {}): DoctorLiveRun => ({
  runId: 'run-2', tier: 'full', trigger: 'manual', status: 'running', startedAt: '2026-12-22T06:00:01Z',
  progress: progressAt('proving_relationships', { done: 86, total: 200 }), ...over,
});

let restore: () => void = () => undefined;
afterEach(() => restore());
const show = (props: Partial<DoctorProgressCardProps> = {}) =>
  render(<DoctorProgressCard live={live()} canStop stopping={false} onStop={vi.fn()} {...props} />);

describe('DoctorProgressCard', () => {
  it('shows the ten steps of a full examination, who started it and for how long it runs', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Examining this ontology' })).toBeInTheDocument();
    expect(screen.getByText('44%')).toBeInTheDocument();
    const steps = within(screen.getByRole('list', { name: 'Steps of the check-up' })).getAllByRole('listitem');
    expect(steps).toHaveLength(10);
    expect(steps[0]).toHaveTextContent('Read the ontologyDone');
    expect(steps[6]).toHaveTextContent('Prove relationships86 of 200Each join is run on the warehouse, read-only');
    expect(steps[6]).toHaveAttribute('aria-current', 'step');
    expect(steps[9]).toHaveTextContent('Save the diagnosisWaiting');
    expect(screen.getByRole('region')).toHaveTextContent(/Started by María López .*· Running for /);
    // Only the step is read out: not the counts, not the time.
    expect(screen.getByRole('status')).toHaveTextContent(/^Step 7 of 10: Prove relationships$/);
  });

  it('shows the seven steps of a quick check-up', () => {
    show({ live: live({ tier: 'quick', progress: progressAt('semantic_model') }) });
    expect(screen.getByRole('heading', { name: 'Checking this ontology' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    expect(screen.queryByText('Prove relationships')).not.toBeInTheDocument();
  });

  it('is shorter on a phone', () => {
    restore = mockViewportWidth(390);
    show();
    expect(screen.queryByText('Each join is run on the warehouse, read-only')).not.toBeInTheDocument();
    expect(screen.getByText('86 of 200')).toBeInTheDocument();
  });

  it('shows only the state of a run without steps', () => {
    show({ live: live({ progress: null, startedAt: null }) });
    expect(screen.getByRole('status')).toHaveTextContent('Running');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop the check-up' })).toBeEnabled();
  });

  it('does not count the time of a run that waits', () => {
    show({ live: live({ status: 'queued', progress: progressAt('loading', {}, { status: 'queued', percent: 0 }) }) });
    expect(screen.getByRole('status')).toHaveTextContent('Waiting to start');
    expect(screen.queryByText(/Running for/)).not.toBeInTheDocument();
  });

  it('has no button without the permission, or once the run cannot be stopped', () => {
    const { rerender } = show({ canStop: false });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<DoctorProgressCard live={live({ progress: progressAt('saving', {}, { canCancel: false }) })} canStop stopping={false} onStop={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('tells a cancelled check-up apart from a failed one', () => {
    const progress = progressAt('catalog', {}, { status: 'cancelled' });
    render(<DoctorEndedCard run={run({ status: 'cancelled', verdict: null })} progress={progress} back={{ to: '/x', label: 'Go to the latest' }} />);
    expect(screen.getByRole('heading', { name: 'The check-up was stopped at step 2' })).toBeInTheDocument();
    const steps = screen.getAllByRole('listitem');
    expect(steps[1]).toHaveTextContent('Read the tables and columnsStopped');
    expect(steps[2]).toHaveTextContent('Not started');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});

describe('words of a check-up', () => {
  it('has a title and a description for every step', () => {
    for (const key of FULL_STEPS) {
      expect(stepTitle(key)).toMatch(/^[A-Z][^_]+$/);
      expect(stepDetail(key), key).toBeTruthy();
    }
    expect(stepTitle('a_new_step')).toBe('A new step');
    expect(stepDetail('constructor')).toBeNull();
  });

  it('says who or what started it', () => {
    const progress = progressAt('catalog', {}, { startedBy: null });
    expect(starterText(live({ trigger: 'schedule', progress }))).toBe('Scheduled');
    expect(starterText(live({ trigger: 'model_change', progress }))).toBe('Model edit');
    expect(starterText(live({ trigger: 'rebuild', progress }))).toBe('Rebuild');
    expect(starterText(live({ progress }))).toMatch(/^Started .*at /);
    expect(starterText(live({ progress: null, startedAt: null }))).toBeNull();
  });

  it('counts what a finished step did, and says nothing of zero', () => {
    const done = (total: number) => stepStateText({ key: 'dry_running_metrics', state: 'done', done: total, total, errorCode: null }, { status: 'running' });
    expect(done(1)).toBe('Done · 1 metric');
    expect(done(1200)).toBe('Done · 1,200 metrics');
    expect(done(0)).toBe('Done');
  });

  it('has a sentence with a next action per error code, and never the code', () => {
    for (const errorCode of ['timeout', 'interrupted', 'internal_error', 'model_unreadable', 'internal', 'new_code', null]) {
      expect(endedText({ status: 'failed', errorCode })).toMatch(/run it again/i);
      expect(endedText({ status: 'failed', errorCode })).not.toContain('_');
    }
  });
});

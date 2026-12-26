/** #823: what the API says of an import run, from what its worker stored and from runs of before. */
import { randomUUID } from 'crypto';
import type { DataImportRun } from '@prisma/client';
import { finalEvent, IMPORT_STEPS, publicRun, type ImportStep, type ImportStepKey } from '../../src/data-imports/import-run-view';

const at = new Date('2026-12-01T10:00:00Z');

function run(overrides: Partial<Record<keyof DataImportRun, unknown>> & { createdByUser?: unknown } = {}) {
  return {
    id: randomUUID(),
    importId: randomUUID(),
    status: 'parsing',
    currentPhase: null,
    config: {},
    progress: null,
    errorMessage: null,
    createdByUserId: null,
    startedAt: at,
    completedAt: null,
    createdAt: at,
    updatedAt: at,
    heartbeatAt: at,
    claimToken: randomUUID(),
    ...overrides,
  } as Parameters<typeof publicRun>[0];
}

type Change = Partial<Pick<ImportStep, 'state' | 'done' | 'total' | 'errorCode'>>;
/** The stored steps, with the changes of some of them. */
const steps = (changes: Partial<Record<ImportStepKey, Change>>) =>
  IMPORT_STEPS.initial().map((step) => ({ ...step, ...changes[step.key] }));
const states = (view: { steps: ReadonlyArray<{ state: string }> }) => view.steps.map((step) => step.state);

const done = (count: number): Change => ({ state: 'done', done: count, total: count });
const running = (count: number, total: number): Change => ({ state: 'running', done: count, total });

describe('publicRun', () => {
  it('leaves the columns of the worker out and names who started it, without the email', () => {
    const shown = publicRun(run({ createdByUser: { id: 'u1', displayName: null, providerDisplayName: 'Lucía Ramírez', email: 'lucia@example.com' } }));

    expect(shown).not.toHaveProperty('claimToken');
    expect(shown).not.toHaveProperty('heartbeatAt');
    expect(shown).not.toHaveProperty('createdByUser');
    expect(shown.progress.startedBy).toEqual({ id: 'u1', name: 'Lucía Ramírez' });
  });

  it('never lowers the percentage over an import with a table that fails, and ends it partial', () => {
    const converting = (count: number) => steps({ parsing: done(3), converting: running(count, 3) });
    const partly: Change = { state: 'failed', done: 2, total: 3, errorCode: 'tables_failed' };
    const uploading = (count: number) => steps({ parsing: done(3), converting: partly, uploading: running(count, 2) });
    const stored: Array<[string, ImportStep[]]> = [
      ['parsing', steps({ parsing: { state: 'running' } })],
      ['parsing', steps({ parsing: running(0, 3) })],
      ['parsing', steps({ parsing: running(2, 3) })],
      ['parsing', steps({ parsing: done(3) })],
      ['converting', converting(0)],
      ['converting', converting(2)],
      ['converting', steps({ parsing: done(3), converting: partly })],
      ['uploading', uploading(0)],
      ['uploading', uploading(1)],
      ['connecting', steps({ parsing: done(3), converting: partly, uploading: done(2), connecting: { state: 'running' } })],
      ['completed', steps({ parsing: done(3), converting: partly, uploading: done(2), connecting: { state: 'done' } })],
    ];

    const views = stored.map(([status, entries]) => publicRun(run({ status, progress: { steps: entries, rowsDone: 4 } })).progress);

    const percents = views.map((view) => view.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(views.at(-1)).toMatchObject({ status: 'partial', canCancel: false, canRetry: true, errorCode: null, rowsDone: 4 });
    expect(views.at(-1)!.percent).toBeLessThan(100);
    // `connecting` counts nothing: the tables are those stored before it
    expect(views.at(-2)).toMatchObject({ phase: 'connecting', tablesDone: 2, tablesTotal: 2, stepIndex: 4 });
  });

  it('is 100 percent only when every table made it', () => {
    const all = steps({ parsing: done(1), converting: done(1), uploading: done(1), connecting: { state: 'done' } });

    expect(publicRun(run({ status: 'completed', progress: { steps: all, rowsDone: 2 } })).progress).toMatchObject({
      status: 'completed',
      percent: 100,
      canRetry: false,
      canCancel: false,
    });
  });

  it('says how many sheets were left out for having no data, without calling the run partial', () => {
    const all = steps({ parsing: done(2), converting: done(1), uploading: done(1), connecting: { state: 'done' } });
    const shown = (progress: object) => publicRun(run({ status: 'completed', progress: { steps: all, ...progress } })).progress;

    expect(shown({ sheetsWithoutData: 1 })).toMatchObject({ status: 'completed', canRetry: false, sheetsWithoutData: 1 });
    expect(shown({}).sheetsWithoutData).toBe(0);
  });

  it.each(['parsing', 'converting', 'uploading'] as const)('keeps what a run cancelled while %s reached, with no step running', (phase) => {
    const keys: ImportStepKey[] = ['parsing', 'converting', 'uploading'];
    const entries = steps(Object.fromEntries(keys.slice(0, keys.indexOf(phase) + 1).map((key) => [key, key === phase ? running(1, 2) : done(2)])));
    const before = publicRun(run({ status: phase, progress: { steps: entries } })).progress;

    const after = publicRun(run({ status: 'cancelled', completedAt: at, progress: { steps: entries } })).progress;

    expect(after).toMatchObject({ status: 'cancelled', percent: before.percent, stepIndex: before.stepIndex, phase, canCancel: false, canRetry: true });
    expect(states(after)).not.toContain('running');
    expect(states(after)).not.toContain('failed');
  });

  it.each([
    ['import_failed', 'import_failed'],
    ['file_too_complex', 'file_too_complex'],
    ['file_read_too_slow', 'file_read_too_slow'],
    ['interrupted', 'interrupted'],
    ['something of another version', 'internal'],
  ])('marks the running step of a run that failed with %s', (code, shown) => {
    const view = publicRun(run({ status: 'failed', progress: { steps: steps({ parsing: done(1), converting: running(0, 2) }), code } })).progress;

    expect(view).toMatchObject({ status: 'failed', errorCode: shown, stepIndex: 2, canRetry: true });
    expect(view.steps[1]).toMatchObject({ state: 'failed', errorCode: shown });
  });

  // ─── Runs stored before #823 ──────────────────────────────────────────────

  it('shows a pending run of an older version as queued, which can be cancelled', () => {
    const { progress } = publicRun(run({ status: 'pending', startedAt: null }));

    expect(progress).toMatchObject({ status: 'queued', percent: 0, stepIndex: 1, stepCount: 4, phase: null, rowsDone: 0, canCancel: true });
    expect(progress.startedAt).toBe(at.toISOString());
    expect(states(progress)).toEqual(['waiting', 'waiting', 'waiting', 'waiting']);
  });

  it('shows a completed run without progress as done', () => {
    const { progress } = publicRun(run({ status: 'completed', completedAt: at }));

    expect(progress).toMatchObject({ status: 'completed', percent: 100, stepIndex: 4, finishedAt: at.toISOString() });
    expect(states(progress)).toEqual(['done', 'done', 'done', 'done']);
  });

  it('builds the steps of a live run from its phase and counts', () => {
    const { progress } = publicRun(run({ status: 'converting', progress: { phase: 'converting', tablesDone: 1, tablesTotal: 4 } }));

    expect(progress).toMatchObject({ status: 'running', phase: 'converting', tablesDone: 1, tablesTotal: 4, stepIndex: 2 });
    expect(states(progress)).toEqual(['done', 'running', 'waiting', 'waiting']);
  });

  it.each([
    ['failed', { phase: 'uploading' }, null, ['done', 'done', 'failed', 'waiting']],
    ['failed', null, null, ['failed', 'waiting', 'waiting', 'waiting']],
    ['cancelled', null, 'converting', ['done', 'waiting', 'waiting', 'waiting']],
  ])('reads a %s run with progress %j', (status, stored, currentPhase, expected) => {
    const { progress } = publicRun(run({ status, progress: stored, currentPhase }));

    expect(progress.status).toBe(status);
    expect(states(progress)).toEqual(expected);
  });
});

describe('finalEvent', () => {
  it('says cancelled of a run that is gone', () => {
    expect(finalEvent(null, null)).toMatchObject({ type: 'run_error', data: { code: 'cancelled' } });
  });

  it('gives a failed run with no sentence or code the common ones', () => {
    const event = finalEvent(publicRun(run({ status: 'failed' })), null);

    expect(event).toMatchObject({ type: 'run_error', data: { code: 'import_failed', message: expect.stringContaining(' ') } });
  });
});

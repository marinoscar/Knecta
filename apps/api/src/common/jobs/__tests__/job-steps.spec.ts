/** #820: the steps of a job and its view: weights, the percentage and what is read of a stored row. */
import {
  interruptSteps,
  JobSteps,
  resumeSteps,
  stepIndexOf,
  toStartedBy,
  type JobRow,
  type JobStep,
} from '../job-steps';

const STEPS = new JobSteps(
  [
    { key: 'read', weight: 20 },
    { key: 'write', weight: 70 },
    { key: 'index', weight: 10 },
  ],
  ['unreadable', 'no_provider'],
);

const step = (key: string, state: JobStep['state'], done: number | null = null, total: number | null = null): JobStep => ({
  key,
  state,
  done,
  total,
  errorCode: null,
});

const row = (change: Partial<JobRow> = {}): JobRow => ({
  kind: 'load',
  status: 'running',
  steps: STEPS.initial(),
  startedAt: new Date('2026-12-01T10:00:00.000Z'),
  finishedAt: null,
  updatedAt: new Date('2026-12-01T10:00:05.000Z'),
  ...change,
});

describe('JobSteps percent', () => {
  it('weighs each step by its own weight and by what it did of its total', () => {
    const steps = [step('read', 'done'), step('write', 'running', 1, 2), step('index', 'waiting')];
    expect(STEPS.percent('running', steps)).toBe(55);
  });

  it('counts nothing for a step whose total is not known', () => {
    expect(STEPS.percent('running', [step('read', 'running', 5, null), step('write', 'waiting')])).toBe(0);
  });

  it('counts a skipped step as finished, and keeps what a failed one reached', () => {
    expect(STEPS.percent('running', [step('read', 'skipped'), step('write', 'failed', 1, 2), step('index', 'waiting')])).toBe(55);
  });

  it('leaves a step the run does not have out of the whole', () => {
    const steps = STEPS.initial(['read', 'index']);
    expect(steps.map((s) => s.key)).toEqual(['read', 'index']);
    steps[1].state = 'done';
    expect(STEPS.percent('running', steps)).toBe(33);
  });

  it('is below 100 until the job completed, also when every step ended', () => {
    const steps = [step('read', 'done'), step('write', 'done'), step('index', 'skipped')];
    for (const status of ['running', 'partial', 'failed', 'stopped', 'cancelled'] as const) {
      expect(STEPS.percent(status, steps)).toBe(99);
    }
    expect(STEPS.percent('completed', steps)).toBe(100);
  });

  it('is not above the weight of a step that reports more than its total', () => {
    expect(STEPS.percent('running', [step('read', 'running', 50, 10), step('write', 'waiting')])).toBe(22);
  });
});

describe('JobSteps view', () => {
  it('gives the shape of the epic, with dates as ISO strings and unknown totals as null', () => {
    const view = STEPS.view(row({ startedByUser: { id: 'u1', displayName: null, providerDisplayName: 'María Gómez' } }));
    expect(view).toEqual({
      kind: 'load',
      status: 'running',
      percent: 0,
      stepIndex: 1,
      stepCount: 3,
      steps: ['read', 'write', 'index'].map((key) => step(key, 'waiting')),
      startedAt: '2026-12-01T10:00:00.000Z',
      finishedAt: null,
      updatedAt: '2026-12-01T10:00:05.000Z',
      startedBy: { id: 'u1', name: 'María Gómez' },
      errorCode: null,
      canCancel: false,
      canRetry: false,
    });
  });

  it('is null without a row', () => {
    expect(STEPS.view(null)).toBeNull();
    expect(STEPS.view(undefined)).toBeNull();
  });

  it('offers to cancel only a live job, and to retry only one that ended short', () => {
    const can = { cancel: true, retry: true };
    const offers = (status: JobRow['status']) => {
      const view = STEPS.view(row({ status }), can)!;
      return [view.canCancel, view.canRetry];
    };
    expect(offers('queued')).toEqual([true, false]);
    expect(offers('running')).toEqual([true, false]);
    expect(offers('completed')).toEqual([false, false]);
    for (const status of ['partial', 'failed', 'stopped', 'cancelled'] as const) expect(offers(status)).toEqual([false, true]);
  });

  it('never lets an unknown code out, of the job or of a step', () => {
    const view = STEPS.view(
      row({
        status: 'failed',
        errorCode: 'password authentication failed for user "x"',
        steps: [{ key: 'read', state: 'failed', errorCode: 'SELECT secret' }],
      }),
    )!;
    expect(view.errorCode).toBe('internal');
    expect(view.steps[0].errorCode).toBe('internal');
  });

  it('keeps a known code and the codes every job has', () => {
    expect(STEPS.view(row({ status: 'failed', errorCode: 'unreadable' }))!.errorCode).toBe('unreadable');
    expect(STEPS.view(row({ status: 'failed', errorCode: 'interrupted' }))!.errorCode).toBe('interrupted');
  });
});

describe('JobSteps parse of what is stored', () => {
  const waiting = STEPS.initial();

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'read'],
    ['an object', { read: 'done' }],
    ['an empty list', []],
    ['nulls and numbers', [null, 7]],
    ['only unknown steps', [{ key: 'drop_table', state: 'done' }]],
  ])('%s gives all steps, waiting', (_name, stored) => {
    expect(STEPS.parse(stored)).toEqual(waiting);
  });

  it('ignores an unknown state, unknown keys and extra properties', () => {
    const parsed = STEPS.parse([
      { key: 'read', state: 'exploded', done: 3, total: 4 },
      { key: 'write', state: 'running', done: 1, total: 4, sql: 'SELECT 1' },
      { key: 'other', state: 'done' },
    ]);
    expect(parsed).toEqual([step('read', 'waiting'), step('write', 'running', 1, 4)]);
  });

  it('reads counts that are not whole, positive numbers as whole numbers or 0', () => {
    const [read] = STEPS.parse([{ key: 'read', state: 'running', done: -3, total: 2.7 }]);
    expect(read).toMatchObject({ done: 0, total: 2 });
    const [again] = STEPS.parse([{ key: 'read', state: 'running', done: 'many', total: Infinity }]);
    expect(again).toMatchObject({ done: 0, total: 0 });
  });

  it('returns the steps in the order of the definitions', () => {
    expect(STEPS.parse([{ key: 'index', state: 'waiting' }, { key: 'read', state: 'done' }]).map((s) => s.key)).toEqual(['read', 'index']);
  });
});

describe('the step a job is at', () => {
  it('is the running one, else the failed one, else the last', () => {
    expect(stepIndexOf('running', [step('a', 'failed'), step('b', 'running')])).toBe(2);
    expect(stepIndexOf('failed', [step('a', 'done'), step('b', 'failed'), step('c', 'waiting')])).toBe(2);
    expect(stepIndexOf('completed', [step('a', 'done'), step('b', 'done')])).toBe(2);
  });

  it('is the next one between two steps of a live job, and the one a cancelled job was stopped in', () => {
    const steps = [step('a', 'done'), step('b', 'waiting'), step('c', 'waiting')];
    expect(stepIndexOf('running', steps)).toBe(2);
    expect(stepIndexOf('cancelled', steps)).toBe(2);
  });
});

describe('resumed and interrupted steps', () => {
  it('a resumed job keeps what is finished and the counts it reached', () => {
    const failed: JobStep = { ...step('write', 'failed', 4, 10), errorCode: 'interrupted' };
    const resumed = resumeSteps([step('read', 'done'), failed, step('index', 'skipped')]);
    expect(resumed).toEqual([step('read', 'done'), step('write', 'waiting', 4, 10), step('index', 'skipped')]);
    expect(STEPS.percent('running', resumed)).toBe(58);
  });

  it('fails the running step, or else the next one', () => {
    expect(interruptSteps([step('a', 'done'), step('b', 'running'), step('c', 'waiting')], 'interrupted').map((s) => s.state)).toEqual([
      'done',
      'failed',
      'waiting',
    ]);
    expect(interruptSteps([step('a', 'done'), step('b', 'waiting')], 'interrupted')[1]).toMatchObject({
      state: 'failed',
      errorCode: 'interrupted',
    });
  });

  it('adds no second failure after a failed step', () => {
    const steps = [step('a', 'failed'), step('b', 'waiting')];
    expect(interruptSteps(steps, 'interrupted')).toEqual(steps);
  });

  it('fails the last step when only the end of the job was not written', () => {
    expect(interruptSteps([step('a', 'done'), step('b', 'done')], 'interrupted')[1].state).toBe('failed');
  });
});

describe('who started a job', () => {
  it('prefers the name the person chose, and is null without any name', () => {
    expect(toStartedBy({ id: 'u', displayName: 'Ana Ruiz', providerDisplayName: 'A. R.' })).toEqual({ id: 'u', name: 'Ana Ruiz' });
    expect(toStartedBy({ id: 'u', displayName: null, providerDisplayName: null })).toBeNull();
    expect(toStartedBy(null)).toBeNull();
  });
});

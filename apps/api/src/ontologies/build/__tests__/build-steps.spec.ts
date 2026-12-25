import {
  BUILD_STEPS,
  buildPercent,
  buildStepIndex,
  initialSteps,
  interruptedBuild,
  parseSteps,
  retrySteps,
  toBuildView,
  type BuildStep,
} from '../build-steps';

/** Five steps from short forms: 'done', 'waiting', ['running', 6400, 10500]. */
type Short = BuildStep['state'] | [BuildStep['state'], number, number];
const steps = (...shorts: Short[]): BuildStep[] =>
  initialSteps().map((step, i) => {
    const s = shorts[i] ?? 'waiting';
    return typeof s === 'string' ? { ...step, state: s } : { ...step, state: s[0], done: s[1], total: s[2] };
  });

describe('build steps', () => {
  it('has the five steps of the epic in order, with weights that add up to 100', () => {
    expect(BUILD_STEPS.map((s) => [s.key, s.weight])).toEqual([
      ['load_graph', 15],
      ['embed_graph', 20],
      ['seed_concepts', 10],
      ['project_concepts', 15],
      ['embed_concepts', 40],
    ]);
    expect(BUILD_STEPS.reduce((sum, s) => sum + s.weight, 0)).toBe(100);
  });
});

describe('buildPercent', () => {
  it('gives 27 for the example of the epic', () => {
    expect(buildPercent('running', steps('done', ['running', 6400, 10500]))).toBe(27);
  });

  it.each([
    [0, []],
    [15, ['done']],
    [35, ['done', 'done']],
    [45, ['done', 'done', 'done']],
    [60, ['done', 'done', 'done', 'done']],
    [99, ['done', 'done', 'done', 'done', 'done']],
  ] as [number, Short[]][])('is %i at a step boundary while running', (percent, shorts) => {
    expect(buildPercent('running', steps(...shorts))).toBe(percent);
  });

  it('is 100 only when the build is completed', () => {
    const all = steps('done', 'done', 'done', 'done', 'done');
    expect(buildPercent('completed', all)).toBe(100);
    for (const status of ['running', 'partial', 'failed'] as const) expect(buildPercent(status, all)).toBe(99);
  });

  it('counts a skipped step with its whole weight', () => {
    expect(buildPercent('running', steps('done', 'skipped'))).toBe(35);
    expect(buildPercent('completed', steps('done', 'skipped', 'skipped', 'skipped', 'skipped'))).toBe(100);
  });

  it('is safe with zero totals and with more done than the total', () => {
    expect(buildPercent('running', steps('done', ['running', 0, 0]))).toBe(15);
    expect(buildPercent('running', steps('done', ['done', 0, 0]))).toBe(35);
    expect(buildPercent('running', steps('done', ['running', 30, 10]))).toBe(35);
    expect(buildPercent('running', [])).toBe(0);
  });

  it('never goes down through a whole build, a failed step included', () => {
    const states: BuildStep[][] = [steps()];
    for (const failing of [false, true]) {
      for (let i = 0; i < 5; i++) {
        const before: Short[] = Array.from({ length: i }, (_, j) => (failing && j === 1 ? ['failed', 3, 7] : 'done'));
        const last = failing && i === 1 ? 3 : 7;
        for (let done = 0; done <= last; done++) states.push(steps(...before, ['running', done, 7]));
        states.push(steps(...before, failing && i === 1 ? ['failed', 3, 7] : 'done'));
      }
      const percents = states.map((s) => buildPercent('running', s));
      expect(percents).toEqual([...percents].sort((a, b) => a - b));
      expect(percents.every(Number.isInteger)).toBe(true);
      states.length = 1;
    }
  });
});

describe('buildStepIndex', () => {
  it.each([
    ['running', 2, ['done', 'running']],
    ['running', 3, ['done', 'failed', 'running']],
    ['running', 1, []],
    ['running', 4, ['done', 'failed', 'done']],
    ['running', 5, ['done', 'done', 'done', 'done', 'done']],
    ['partial', 2, ['done', 'failed', 'done', 'failed']],
    ['failed', 1, ['failed']],
    ['completed', 5, ['done', 'skipped', 'done', 'done', 'skipped']],
  ] as ['running' | 'partial' | 'failed' | 'completed', number, Short[]][])('%s build: %i', (status, index, shorts) => {
    expect(buildStepIndex(status, steps(...shorts))).toBe(index);
  });
});

describe('toBuildView', () => {
  const startedAt = new Date('2026-12-23T10:00:00Z');

  it('is null without a row', () => {
    expect(toBuildView(null)).toBeNull();
    expect(toBuildView(undefined)).toBeNull();
  });

  it('gives the JSON of the issue', () => {
    const view = toBuildView({
      kind: 'create',
      status: 'running',
      steps: steps(['done', 10501, 10501], ['running', 6400, 10500]),
      report: null,
      startedAt,
      finishedAt: null,
    });
    const waiting = { state: 'waiting', done: 0, total: 0, errorCode: null };
    expect(JSON.parse(JSON.stringify(view))).toEqual({
      kind: 'create',
      status: 'running',
      percent: 27,
      stepIndex: 2,
      stepCount: 5,
      startedAt: '2026-12-23T10:00:00.000Z',
      finishedAt: null,
      steps: [
        { key: 'load_graph', state: 'done', done: 10501, total: 10501, errorCode: null },
        { key: 'embed_graph', state: 'running', done: 6400, total: 10500, errorCode: null },
        { key: 'seed_concepts', ...waiting },
        { key: 'project_concepts', ...waiting },
        { key: 'embed_concepts', ...waiting },
      ],
      report: null,
    });
  });

  it('returns the report when one is stored', () => {
    const row = { kind: 'rebuild', status: 'completed', steps: [], startedAt, finishedAt: startedAt } as const;
    expect(toBuildView({ ...row, report: { conceptsChecked: 3 } })?.report).toEqual({ conceptsChecked: 3 });
  });
});

describe('toBuildView: the fields every job has (#820)', () => {
  const startedAt = new Date('2026-12-23T10:00:00Z');
  const row = { kind: 'create', steps: [], startedAt, finishedAt: null, updatedAt: startedAt } as const;

  it('gives the time of the last write and who started it, without the email', () => {
    const startedByUser = { id: 'u-1', displayName: null, providerDisplayName: 'Lucía Herrera', email: 'lucia@example.com' };
    const view = toBuildView({ ...row, status: 'running', startedByUser })!;
    expect(view.updatedAt).toBe(startedAt);
    expect(view.startedBy).toEqual({ id: 'u-1', name: 'Lucía Herrera' });
  });

  it('can never be cancelled; only a build that ended short can be retried, and not while its ontology is deleted', () => {
    const offers = (status: 'running' | 'completed' | 'partial' | 'failed', ontologyStatus?: string) => {
      const view = toBuildView({ ...row, status }, ontologyStatus)!;
      return [view.canCancel, view.canRetry];
    };
    expect(offers('running')).toEqual([false, false]);
    expect(offers('completed')).toEqual([false, false]);
    expect(offers('partial', 'ready')).toEqual([false, true]);
    expect(offers('failed', 'failed')).toEqual([false, true]);
    expect(offers('failed', 'deleting')).toEqual([false, false]);
  });
});

describe('parseSteps', () => {
  it('always gives five steps in order and drops what it does not know', () => {
    const parsed = parseSteps([
      { key: 'embed_graph', state: 'failed', done: 2.7, total: -4, errorCode: 'secret provider message', message: 'x' },
      { key: 'unknown', state: 'done' },
      { key: 'load_graph', state: 'exploded', done: 1, total: 1 },
      null,
    ]);
    expect(parsed).toEqual([
      initialSteps()[0],
      { key: 'embed_graph', state: 'failed', done: 2, total: 0, errorCode: 'internal' },
      ...initialSteps().slice(2),
    ]);
  });

  it.each([null, undefined, 'x', {}])('gives the initial steps for %p', (stored) => {
    expect(parseSteps(stored)).toEqual(initialSteps());
  });
});

describe('retrySteps', () => {
  const states = (list: BuildStep[]) => list.map((s) => s.state);

  it('keeps the done steps and resets the others', () => {
    const next = retrySteps(steps(['done', 9, 9], ['failed', 3, 7], ['done', 4, 4], ['failed', 1, 4]));
    expect(states(next)).toEqual(['done', 'waiting', 'done', 'waiting', 'waiting']);
    expect(next[0]).toMatchObject({ done: 9, total: 9 });
    expect(next[1]).toMatchObject({ done: 0, total: 0, errorCode: null });
  });

  it('keeps a skipped step before the failed one, not after it', () => {
    expect(states(retrySteps(steps('done', 'skipped', 'failed')))).toEqual(['done', 'skipped', 'waiting', 'waiting', 'waiting']);
    expect(states(retrySteps(steps('done', 'done', 'done', 'failed', 'skipped')))).toEqual(['done', 'done', 'done', 'waiting', 'waiting']);
  });

  it('runs all five again when the graph was not loaded', () => {
    expect(retrySteps(steps('failed'))).toEqual(initialSteps());
  });
});

describe('interruptedBuild', () => {
  it.each([
    ['failed', 'failed'],
    ['creating', 'failed'],
    ['ready', 'partial'],
  ])('ontology %s: build %s, and the running step failed with interrupted', (ontology, build) => {
    const result = interruptedBuild(ontology, steps('done', ['running', 3, 7]));
    expect(result.status).toBe(build);
    expect(result.steps[1]).toEqual({ key: 'embed_graph', state: 'failed', done: 3, total: 7, errorCode: 'interrupted' });
    expect(result.steps[2].state).toBe('waiting');
  });

  it('marks the next step when it stopped between two', () => {
    expect(interruptedBuild('failed', steps('done')).steps[1]).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
  });

  it('adds no second failure to a build that had stopped after a failed step', () => {
    const stored = steps('done', 'done', 'failed');
    expect(interruptedBuild('ready', stored)).toEqual({ status: 'partial', steps: stored });
  });

  it('completes a build whose last write only was missing, when the ontology is ready', () => {
    const all = steps('done', 'skipped', 'done', 'done', 'done');
    expect(interruptedBuild('ready', all)).toEqual({ status: 'completed', steps: all });
    const failed = interruptedBuild('failed', all);
    expect(failed.status).toBe('failed');
    expect(failed.steps[4]).toMatchObject({ state: 'failed', errorCode: 'interrupted' });
  });
});

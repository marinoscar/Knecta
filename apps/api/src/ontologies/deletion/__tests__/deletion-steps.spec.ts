import {
  advanceStep,
  countSteps,
  deletionPercent,
  deletionStepIndex,
  endStep,
  failStep,
  initialDeletionSteps,
  parseDeletionSteps,
  resumeSteps,
  startStep,
  toDeletionView,
  type DeletionStep,
} from '../deletion-steps';

const COUNTS = { delete_graph: 40, delete_glossary: 30, delete_chats: 10, delete_rest: 20 };
const byKey = (steps: DeletionStep[], key: string) => steps.find((s) => s.key === key)!;

describe('deletion steps', () => {
  it('start with five steps in order, nothing counted, at 0 percent', () => {
    const steps = initialDeletionSteps();
    expect(steps.map((s) => s.key)).toEqual(['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest']);
    expect(steps.every((s) => s.state === 'waiting' && s.done === 0 && s.total === null)).toBe(true);
    expect(deletionPercent(steps)).toBe(0);
    expect(deletionStepIndex(steps)).toBe(1);
  });

  it('the percentage is items deleted over items counted in all steps', () => {
    let steps = countSteps(endStep(initialDeletionSteps(), 'take_out_of_use'), COUNTS);
    expect(byKey(steps, 'take_out_of_use').total).toBeNull();
    steps = advanceStep(startStep(steps, 'delete_graph'), 'delete_graph', 25);
    expect(deletionPercent(steps)).toBe(25);
    steps = endStep(advanceStep(steps, 'delete_graph', 15), 'delete_graph');
    steps = advanceStep(startStep(steps, 'delete_glossary'), 'delete_glossary', 9);
    expect(deletionPercent(steps)).toBe(49);
    expect(deletionStepIndex(steps)).toBe(3);
  });

  it('never reaches 100, and is 0 when there is nothing to delete', () => {
    let steps = countSteps(initialDeletionSteps(), { ...COUNTS });
    for (const [key, n] of Object.entries(COUNTS)) steps = endStep(advanceStep(steps, key as any, n), key as any);
    expect(deletionPercent(steps)).toBe(99);
    expect(deletionPercent(countSteps(initialDeletionSteps(), { delete_graph: 0, delete_glossary: 0, delete_chats: 0, delete_rest: 0 }))).toBe(0);
  });

  it('more than was counted raises the total; done never passes it', () => {
    const steps = advanceStep(countSteps(initialDeletionSteps(), COUNTS), 'delete_chats', 14);
    expect(byKey(steps, 'delete_chats')).toMatchObject({ done: 14, total: 14 });
  });

  it('the total of a finished step is what was really deleted', () => {
    const steps = endStep(advanceStep(countSteps(initialDeletionSteps(), COUNTS), 'delete_chats', 7), 'delete_chats');
    expect(byKey(steps, 'delete_chats')).toMatchObject({ state: 'done', done: 7, total: 7 });
  });

  it('a stopped deletion that goes on keeps its percentage, and catches up with items deleted after the last stored progress', () => {
    let steps = endStep(countSteps(initialDeletionSteps(), COUNTS), 'take_out_of_use');
    steps = failStep(advanceStep(startStep(steps, 'delete_graph'), 'delete_graph', 10), 'delete_graph', 'graph_unavailable');
    const before = deletionPercent(steps);
    const resumed = resumeSteps(steps);
    expect(byKey(resumed, 'take_out_of_use').state).toBe('done');
    expect(byKey(resumed, 'delete_graph')).toMatchObject({ state: 'waiting', done: 10, total: 40, errorCode: null });
    expect(deletionPercent(resumed)).toBe(before);
    // 25 left of 40: 15 are gone, though only 10 were stored
    expect(byKey(countSteps(resumed, { ...COUNTS, delete_graph: 25 }), 'delete_graph')).toMatchObject({ done: 15, total: 40 });
    // More left than expected never lowers what was done
    expect(byKey(countSteps(resumed, { ...COUNTS, delete_graph: 99 }), 'delete_graph')).toMatchObject({ done: 10, total: 40 });
  });

  it('the percentage never goes down over any run of batches, finds, stops and resumes', () => {
    const keys = ['delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest'] as const;
    // A fixed pseudo-random sequence: a failure can be repeated
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      let steps = countSteps(initialDeletionSteps(), { delete_graph: next(50), delete_glossary: next(50), delete_chats: next(50), delete_rest: next(50) });
      let last = 0;
      const check = () => {
        const percent = deletionPercent(steps);
        expect(percent).toBeGreaterThanOrEqual(last);
        last = percent;
      };
      for (const key of keys) {
        steps = startStep(steps, key);
        for (let i = 0; i < 5; i++) {
          steps = advanceStep(steps, key, next(20));
          check();
          if (next(4) === 0) {
            steps = resumeSteps(failStep(steps, key, 'internal'));
            check();
            steps = countSteps(steps, { delete_graph: next(60), delete_glossary: next(60), delete_chats: next(60), delete_rest: next(60) });
            check();
          }
        }
        steps = endStep(steps, key);
        check();
      }
    }
  });

  it('parses only what it knows', () => {
    const steps = parseDeletionSteps([
      { key: 'delete_graph', state: 'failed', done: 5, total: 3, errorCode: 'SELECT secreto', title: 'Ventas de Lucía' },
      { key: 'delete_chats', state: 'dancing', done: 5 },
      null,
    ]);
    expect(steps).toHaveLength(5);
    expect(byKey(steps, 'delete_graph')).toEqual({ key: 'delete_graph', state: 'failed', done: 5, total: 5, errorCode: 'internal' });
    expect(byKey(steps, 'delete_chats').state).toBe('waiting');
    expect(parseDeletionSteps('nonsense')).toEqual(initialDeletionSteps());
  });

  it('the view names who started it, never by email', () => {
    const startedAt = new Date();
    const row = { status: 'running' as const, steps: initialDeletionSteps(), errorCode: null, startedAt, stoppedAt: null };
    expect(toDeletionView(null)).toBeNull();
    expect(toDeletionView({ ...row, startedByUser: null })).toMatchObject({ startedBy: null, percent: 0, stepIndex: 1, stepCount: 5 });
    const user = { id: 'u-1', displayName: null, providerDisplayName: 'Lucía Herrera', email: 'lucia@example.com' };
    expect(toDeletionView({ ...row, startedByUser: user })!.startedBy).toEqual({ id: 'u-1', displayName: 'Lucía Herrera' });
  });

  it('the view can never be cancelled, and can go on only when it stopped (#820)', () => {
    const startedAt = new Date();
    const row = { steps: initialDeletionSteps(), errorCode: null, startedAt, stoppedAt: null, updatedAt: startedAt };
    expect(toDeletionView({ ...row, status: 'running' })).toMatchObject({ updatedAt: startedAt, canCancel: false, canRetry: false });
    expect(toDeletionView({ ...row, status: 'stopped' })).toMatchObject({ canCancel: false, canRetry: true });
  });
});

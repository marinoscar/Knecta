import { ActivityProgress, PROGRESS_INTERVAL_MS } from '../activity-progress';

const activity = (phase: string, subQuestionId?: string) => ({ type: 'activity', phase, subQuestionId });

describe('ActivityProgress (#817)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => jest.useRealTimers());

  const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

  it('writes at a phase change only', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    const progress = new ActivityProgress(write);

    progress.note({ type: 'message_chunk' });
    await tick(PROGRESS_INTERVAL_MS);
    expect(write).not.toHaveBeenCalled();

    progress.note(activity('router'));
    await tick();
    expect(write).toHaveBeenCalledTimes(1);

    progress.note(activity('router'));
    await tick(PROGRESS_INTERVAL_MS * 3);
    expect(write).toHaveBeenCalledTimes(1);

    progress.note(activity('router', 'sq1'));
    await tick();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('writes at most once a second, and the last change is not lost', async () => {
    const at: number[] = [];
    const progress = new ActivityProgress(async () => at.push(Date.now()));

    progress.note(activity('router'));
    await tick(10);
    for (const phase of ['planner', 'grounding', 'sql']) {
      progress.note(activity(phase));
      await tick(10);
    }
    expect(at).toHaveLength(1);

    await tick(PROGRESS_INTERVAL_MS);
    expect(at).toHaveLength(2);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(PROGRESS_INTERVAL_MS);
    await tick(PROGRESS_INTERVAL_MS * 3);
    expect(at).toHaveLength(2);
  });

  it('does not run two writes at once, and a failed one does not end the next', async () => {
    let fail!: (e: Error) => void;
    const write = jest
      .fn()
      .mockImplementationOnce(() => new Promise((_r, reject) => (fail = reject)))
      .mockResolvedValue(undefined);
    const progress = new ActivityProgress(write);

    progress.note(activity('router'));
    await tick();
    progress.note(activity('planner'));
    await tick(PROGRESS_INTERVAL_MS * 3);
    expect(write).toHaveBeenCalledTimes(1);

    fail(new Error('down'));
    await tick();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('writes nothing once closed, also with a write waiting', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    const progress = new ActivityProgress(write);
    progress.note(activity('router'));
    await tick();
    progress.note(activity('planner'));
    progress.close();
    progress.note(activity('sql'));
    await tick(PROGRESS_INTERVAL_MS * 3);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

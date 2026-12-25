/** #820: the recorder of a job: at most one progress write a second, its end, and the hooks of a row. */
import { JobCancelledError, JobClaimLostError } from '../job-claim';
import {
  FINAL_WRITE_ATTEMPTS,
  JobRecorder,
  PROGRESS_INTERVAL_MS,
  rowHooks,
  type JobState,
  type RecorderHooks,
} from '../job-recorder';
import { JobSteps } from '../job-steps';

const STEPS = new JobSteps(
  [
    { key: 'read', weight: 50 },
    { key: 'write', weight: 50 },
  ],
  ['unreadable', 'no_provider'],
);

describe('JobRecorder', () => {
  let writes: (JobState | undefined)[];
  let ends: (JobState | null)[];
  let hold: jest.Mock;
  let end: jest.Mock;
  const open: JobRecorder[] = [];

  const recorder = (hooks: Partial<RecorderHooks<JobState>> = {}) => {
    const made = new JobRecorder(
      { id: 'job-1', token: 'token-1' },
      { status: 'running', steps: STEPS.initial() } as JobState,
      { hold, end: end as never, ...hooks },
    );
    open.push(made);
    return made;
  };
  const stepOf = (state: JobState | null | undefined, key = 'read') => state!.steps.find((s) => s.key === key)!;
  const percent = (state: JobState) => STEPS.percent(state.status, state.steps);

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
    writes = [];
    ends = [];
    hold = jest.fn(async (snapshot?: JobState) => (writes.push(snapshot), true));
    end = jest.fn(async (snapshot: JobState | null, alongside?: (tx: unknown) => Promise<unknown>) => {
      ends.push(snapshot);
      return alongside?.('tx');
    });
  });
  afterEach(() => {
    open.splice(0).forEach((r) => r.close());
    jest.useRealTimers();
  });

  describe('write rate', () => {
    it('writes a step change at once', async () => {
      const job = recorder();
      await job.stepStarted('read', 100);
      await job.stepEnded('read', 'done');
      await job.stepStarted('write');
      expect(writes).toHaveLength(3);
      expect(stepOf(writes[1])).toMatchObject({ state: 'done', done: 100, total: 100 });
    });

    it('writes progress at most once a second, and the newest value when no advance follows', async () => {
      const job = recorder();
      await job.stepStarted('read', 100);
      writes = [];

      for (let done = 1; done <= 40; done++) {
        job.advance('read', done);
        await jest.advanceTimersByTimeAsync(100);
      }
      await jest.advanceTimersByTimeAsync(PROGRESS_INTERVAL_MS);

      // 4 s of advances
      expect(writes.length).toBeGreaterThanOrEqual(4);
      expect(writes.length).toBeLessThanOrEqual(5);
      expect(stepOf(writes.at(-1)).done).toBe(40);
    });

    it('does not start a second progress write while one is slow', async () => {
      const job = recorder();
      await job.stepStarted('read', 100);
      await jest.advanceTimersByTimeAsync(PROGRESS_INTERVAL_MS);
      let answer!: () => void;
      hold.mockClear();
      hold.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(true))));

      job.advance('read', 1);
      await jest.advanceTimersByTimeAsync(3 * PROGRESS_INTERVAL_MS);
      job.advance('read', 2);
      await jest.advanceTimersByTimeAsync(3 * PROGRESS_INTERVAL_MS);
      expect(hold).toHaveBeenCalledTimes(1);

      answer();
      await jest.advanceTimersByTimeAsync(PROGRESS_INTERVAL_MS);
      expect(hold).toHaveBeenCalledTimes(2);
    });

    it('prove carries the progress that is due, in one write', async () => {
      const job = recorder();
      await job.stepStarted('read', 100);
      job.advance('read', 5);
      writes = [];
      jest.setSystemTime(Date.now() + PROGRESS_INTERVAL_MS);

      await job.prove();

      expect(writes).toHaveLength(1);
      expect(stepOf(writes[0]).done).toBe(5);
    });
  });

  describe('percent never goes down', () => {
    it('ignores a smaller count and a total that changes, and accepts a late total', async () => {
      const job = recorder();
      await job.stepStarted('read');
      const seen = [percent(job.snapshot())];

      job.advance('read', 3);
      seen.push(percent(job.snapshot()));
      job.advance('read', 5, 10);
      seen.push(percent(job.snapshot()));
      job.advance('read', 2, 10);
      job.advance('read', 6, 1000);
      seen.push(percent(job.snapshot()));
      job.advance('read', 99);
      seen.push(percent(job.snapshot()));

      expect(seen).toEqual([0, 0, 25, 30, 50]);
      expect(stepOf(job.snapshot())).toMatchObject({ done: 10, total: 10 });
    });

    it('takes a total for a step that was started with 0', async () => {
      const job = recorder();
      await job.stepStarted('read', 0);
      job.advance('read', 2, 8);
      expect(stepOf(job.snapshot())).toMatchObject({ done: 2, total: 8 });
    });

    it('a resumed step that has counted keeps its total; one that has not takes the new one', async () => {
      const resumed = async (done: number | null, total: number | null) => {
        const steps = STEPS.initial();
        Object.assign(steps[0], { done, total });
        const job = new JobRecorder({ id: 'job-1', token: 'token-1' }, { status: 'running', steps } as JobState, { hold });
        open.push(job);
        const before = percent(job.snapshot());
        await job.stepStarted('read', 200);
        expect(percent(job.snapshot())).toBe(before);
        return stepOf(job.snapshot());
      };
      expect(await resumed(50, 100)).toMatchObject({ state: 'running', done: 50, total: 100 });
      expect(await resumed(0, 100)).toMatchObject({ done: 0, total: 200 });
      expect(await resumed(null, null)).toMatchObject({ done: null, total: 200 });
    });

    it('changes nothing of a step that ended, and only advances a running one', async () => {
      const job = recorder();
      job.advance('read', 3, 10);
      expect(stepOf(job.snapshot()).done).toBeNull();
      await job.stepStarted('read', 10);
      await job.stepEnded('read', 'done');
      job.advance('read', 1, 1);
      await job.stepStarted('read', 500);
      await job.stepEnded('read', 'failed');
      expect(stepOf(job.snapshot())).toMatchObject({ state: 'done', done: 10, total: 10 });
      expect(job.isOpen('read')).toBe(false);
      expect(job.isOpen('write')).toBe(true);
    });
  });

  it('a skipped step keeps its reason and counts as finished; a failed one without a code is internal', async () => {
    const job = recorder();
    await job.skip('read', 'no_provider');
    await job.stepStarted('write');
    await job.stepEnded('write', 'failed');
    expect(stepOf(job.snapshot())).toMatchObject({ state: 'skipped', errorCode: 'no_provider' });
    expect(stepOf(job.snapshot(), 'write')).toMatchObject({ state: 'failed', errorCode: 'internal' });
  });

  it('a write that fails does not fail the job, and the next one carries all of it', async () => {
    const onWriteError = jest.fn();
    const job = recorder({ onWriteError });
    hold.mockRejectedValueOnce(new Error('down'));

    await expect(job.stepStarted('read', 4)).resolves.toBeUndefined();
    await job.stepEnded('read', 'done');

    expect(onWriteError).toHaveBeenCalledTimes(1);
    expect(stepOf(writes.at(-1))).toMatchObject({ state: 'done', total: 4 });
  });

  it('writes nothing more once the claim is lost', async () => {
    const job = recorder();
    hold.mockResolvedValueOnce(false);

    await expect(job.stepStarted('read', 4)).rejects.toBeInstanceOf(JobClaimLostError);
    job.advance('read', 2);
    await jest.advanceTimersByTimeAsync(60_000);
    await expect(job.stepEnded('read', 'done')).rejects.toBeInstanceOf(JobClaimLostError);
    await expect(job.end('completed')).rejects.toBeInstanceOf(JobClaimLostError);

    expect(hold).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
  });

  describe('end', () => {
    it('writes the status, the time and the alongside together, once', async () => {
      const job = recorder();
      await job.skip('read', 'no_provider');
      await job.stepStarted('write');
      await job.stepEnded('write', 'done');
      const alongside = jest.fn(async (tx: unknown) => `written with ${tx as string}`);

      await expect(job.end('completed', { alongside })).resolves.toBe('written with tx');
      await expect(job.end('failed')).resolves.toBeUndefined();

      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({ status: 'completed', finishedAt: new Date() });
      expect(percent(ends[0]!)).toBe(100);
    });

    it('is partial when a step neither finished nor was skipped', async () => {
      const job = recorder();
      await job.stepStarted('read');
      await job.stepEnded('read', 'done');
      await job.end('completed');
      expect(ends[0]!.status).toBe('partial');
    });

    it('fails a step that was still running; a cancelled job leaves it waiting with its counts', async () => {
      const failed = recorder();
      await failed.stepStarted('read', 10);
      await failed.end('failed', { errorCode: 'unreadable' });
      expect(ends[0]).toMatchObject({ status: 'failed', errorCode: 'unreadable' });
      expect(stepOf(ends[0])).toMatchObject({ state: 'failed', errorCode: 'unreadable' });

      const cancelled = recorder();
      await cancelled.stepStarted('read', 10);
      cancelled.advance('read', 4);
      await cancelled.end('cancelled');
      expect(stepOf(ends[1])).toMatchObject({ state: 'waiting', done: 4, total: 10, errorCode: null });
    });

    it('tries the last write again, and gives the job up to the caller when each try fails', async () => {
      const onWriteError = jest.fn();
      const job = recorder({ onWriteError });
      end.mockRejectedValue(new Error('down'));

      const ended = job.end('completed', { alongside: async () => 'x' });
      await jest.advanceTimersByTimeAsync(5_000);

      await expect(ended).resolves.toBeUndefined();
      expect(end).toHaveBeenCalledTimes(FINAL_WRITE_ATTEMPTS);
      expect(onWriteError).toHaveBeenCalledTimes(FINAL_WRITE_ATTEMPTS);

      end.mockImplementation(async (_snapshot, alongside) => alongside('tx'));
      await expect(job.writeAlone(async () => 'alone')).resolves.toBe('alone');
      expect(end.mock.calls.at(-1)[0]).toBeNull();
    });

    it('a second try that succeeds ends the job', async () => {
      const job = recorder();
      end.mockRejectedValueOnce(new Error('down'));
      const ended = job.end('completed', { alongside: async () => 'ok' });
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(ended).resolves.toBe('ok');
      expect(end).toHaveBeenCalledTimes(2);
    });

    it('a last write that finds the row taken is not tried again', async () => {
      const job = recorder();
      end.mockRejectedValue(new JobClaimLostError());
      await expect(job.end('completed')).rejects.toBeInstanceOf(JobClaimLostError);
      expect(end).toHaveBeenCalledTimes(1);
      expect(job.stopReason).toBeInstanceOf(JobClaimLostError);
    });

    it('gives no sign of life afterwards, and no late progress write', async () => {
      const job = recorder();
      await job.stepStarted('read', 10);
      job.advance('read', 3);
      writes = [];
      await job.end('failed');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(writes).toEqual([]);
    });
  });

  describe('settle: how the work was left', () => {
    const finish = async (job: JobRecorder) => {
      for (const key of ['read', 'write']) {
        await job.stepStarted(key);
        await job.stepEnded(key, 'done');
      }
    };
    const status = () => ends.map((s) => s!.status);

    it('work that returned completed the job, or left it partial', async () => {
      const done = recorder();
      await finish(done);
      await done.settle();
      await recorder().settle();
      expect(status()).toEqual(['completed', 'partial']);
    });

    it('work that threw failed it, with the code of its type', async () => {
      const job = recorder();
      await job.stepStarted('read');
      await job.settle({ errorCode: 'unreadable' });
      expect(ends[0]).toMatchObject({ status: 'failed', errorCode: 'unreadable' });
    });

    it('a job cancelled before its last step is cancelled; after it, completed', async () => {
      const early = recorder();
      early.cancel();
      await early.settle({ errorCode: 'internal' });

      const late = recorder();
      await finish(late);
      late.cancel();
      await late.settle();

      expect(status()).toEqual(['cancelled', 'completed']);
      expect(early.stopReason).toBeInstanceOf(JobCancelledError);
    });

    it('does nothing for a job that ended already', async () => {
      const job = recorder();
      await job.end('failed');
      await job.settle();
      expect(end).toHaveBeenCalledTimes(1);
    });
  });
});

describe('rowHooks', () => {
  const state: JobState = { status: 'running', steps: STEPS.initial() };
  const setUp = (count = 1) => {
    const order: string[] = [];
    const update = jest.fn(async (_client: unknown, _where: unknown, _data: unknown) => (order.push('update'), { count }));
    const prisma = { $transaction: jest.fn(async (work: (tx: string) => unknown) => work('tx')) };
    const isCancelRequested = jest.fn(async () => false);
    const hooks = rowHooks({
      prisma: prisma as never,
      token: 'token-1',
      update: update as never,
      toRow: (snapshot: JobState) => ({ status: snapshot.status }),
      isCancelRequested,
      lock: async () => void order.push('lock'),
    });
    return { hooks, update, isCancelRequested, order };
  };

  it('writes only the running row that has its token', async () => {
    const { hooks, update } = setUp();
    await expect(hooks.hold()).resolves.toBe(true);
    await hooks.hold(state);
    expect(update.mock.calls[0].slice(1)).toEqual([{ claimToken: 'token-1', status: 'running' }, { heartbeatAt: expect.any(Date) }]);
    expect(update.mock.calls[1].slice(1)).toEqual([{ claimToken: 'token-1', status: 'running' }, { status: 'running' }]);
  });

  it('answers cancel when the row asks for it, and false when the row is gone', async () => {
    const { hooks, isCancelRequested } = setUp();
    isCancelRequested.mockResolvedValue(true);
    await expect(hooks.hold()).resolves.toBe('cancel');
    await expect(setUp(0).hooks.hold()).resolves.toBe(false);
  });

  it('ends the row by the token alone, after the lock and before the alongside', async () => {
    const { hooks, update, order } = setUp();
    await expect(hooks.end(state, async () => (order.push('alongside'), 'r'))).resolves.toBe('r');
    expect(order).toEqual(['lock', 'update', 'alongside']);
    expect(update.mock.calls[0].slice(0, 2)).toEqual(['tx', { claimToken: 'token-1' }]);
  });

  it('writes no alongside when the job was taken away', async () => {
    const alongside = jest.fn(async () => undefined);
    await expect(setUp(0).hooks.end(state, alongside)).rejects.toBeInstanceOf(JobClaimLostError);
    expect(alongside).not.toHaveBeenCalled();
  });
});

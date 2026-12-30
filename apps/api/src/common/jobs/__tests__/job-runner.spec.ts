/** #820: the runner: work outside the request, cancel, a shutdown that gives rows back, one registration per type. */
import { Logger } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { requestBudgetSignal, runWithRequestBudget } from '../../request-budget';
import { JobCancelledError, JobClaim, JobClaimLostError } from '../job-claim';
import { JobRecorder, type JobState } from '../job-recorder';
import { JobRunner } from '../job-runner';
import { JobSteps } from '../job-steps';
import type { JobType } from '../job-sweep';

const STEPS = new JobSteps([{ key: 'work', weight: 1 }], ['file_unreadable']);
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('JobRunner', () => {
  let logs: string[];
  let ends: JobState[];
  const claims: JobClaim<any>[] = [];

  const job = (id = 'job-1') => {
    const made = new JobRecorder(
      { id, token: `token of ${id}` },
      { status: 'running', steps: STEPS.initial() } as JobState,
      { hold: async () => true, end: async (snapshot: any) => void ends.push(snapshot) as never },
    );
    claims.push(made);
    return made;
  };
  const type = <C extends Partial<JobType>>(change: C = {} as C) => ({
    name: 'imports',
    noun: 'imports',
    onAbandoned: 'interrupt' as const,
    findAbandoned: jest.fn(async () => [] as { id: string }[]),
    recover: jest.fn(async () => true),
    release: jest.fn(async (_claims: readonly JobClaim<any>[]) => undefined as unknown),
    ...change,
  });
  const runner = (jobType = type(), host?: HttpAdapterHost) => {
    const made = new JobRunner(host);
    made.register(jobType);
    return made;
  };
  /** Work that lasts until the test ends it, or until it is told to stop. */
  const lasting = () => {
    let finish!: (value: string) => void;
    const work = jest.fn(
      (_job: JobClaim<any>, signal: AbortSignal) =>
        new Promise<string>((resolve, reject) => {
          finish = resolve;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    return { work, finish: (value = 'done') => finish(value) };
  };

  beforeEach(() => {
    logs = [];
    ends = [];
    for (const level of ['warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: any[]) => void logs.push(String(args[0])));
    }
  });
  afterEach(() => {
    claims.splice(0).forEach((c) => c.close());
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('returns at once, holds the job while it runs and ends it as partial or completed', async () => {
    const jobs = runner();
    const { work, finish } = lasting();

    const run = jobs.start('imports', job(), work);

    expect(run.id).toBe('job-1');
    expect([...jobs.held('imports').keys()]).toEqual(['job-1']);
    expect(ends).toEqual([]);
    finish();
    await expect(run.done).resolves.toBe('done');
    expect(ends.map((s) => s.status)).toEqual(['partial']);
    expect(jobs.held('imports').size).toBe(0);
  });

  it('gives the work no time limit of the request that started it (#828)', async () => {
    const jobs = runner();
    const signals: unknown[] = [];

    await runWithRequestBudget(60_000, async () => {
      signals.push(requestBudgetSignal());
      await jobs.start('imports', job(), async () => void signals.push(requestBudgetSignal())).done;
    });

    expect(signals).toEqual([expect.any(AbortSignal), undefined]);
  });

  it('leaves the end to work that ended the job itself', async () => {
    const jobs = runner();
    await jobs.start('imports', job(), async (own) => {
      await own.stepStarted('work');
      await own.stepEnded('work', 'done');
      await own.end('completed');
    }).done;
    expect(ends.map((s) => s.status)).toEqual(['completed']);
  });

  it('work that throws fails the job with the code of its type, and nobody gets the error', async () => {
    const jobs = runner(type({ errorCode: () => 'file_unreadable' }));
    const run = jobs.start('imports', job(), async () => {
      throw new TypeError('the value was Lucía');
    });
    await expect(run.done).resolves.toBeUndefined();
    expect(ends[0]).toMatchObject({ status: 'failed', errorCode: 'file_unreadable' });
    expect(logs).toEqual(['job-1 of the imports failed (TypeError)']);
  });

  it('cancel stops the work here and ends the job as cancelled; false for a job it does not run', async () => {
    const jobs = runner();
    const { work } = lasting();
    const run = jobs.start('imports', job(), work);

    expect(jobs.cancel('imports', 'another')).toBe(false);
    expect(jobs.cancel('imports', 'job-1')).toBe(true);

    await expect(run.done).resolves.toBeUndefined();
    expect(work.mock.calls[0][1].reason).toBeInstanceOf(JobCancelledError);
    expect(ends.map((s) => s.status)).toEqual(['cancelled']);
  });

  it('shutdown stops the work first, then gives the rows back, and writes no end', async () => {
    const order: string[] = [];
    const jobType = type({
      release: jest.fn(async (given) => void order.push(`released ${given.map((c) => c.token).join(', ')}`)),
    });
    const jobs = runner(jobType);
    const { work } = lasting();
    const one = job();
    const run = jobs.start('imports', one, work);
    one.signal.addEventListener('abort', () => order.push('stopped'));

    await jobs.shutdown();
    await run.done;

    expect(order).toEqual(['stopped', 'released token of job-1']);
    expect(one.stopReason).toBeInstanceOf(JobClaimLostError);
    await expect(one.prove()).rejects.toBeInstanceOf(JobClaimLostError);
    expect(ends).toEqual([]);
    expect(jobs.held('imports').size).toBe(0);

    await jobs.shutdown();
    await jobs.onModuleDestroy();
    expect(jobType.release).toHaveBeenCalledTimes(1);
  });

  it('shutdown does not throw when the rows cannot be given back, and reaches every type', async () => {
    const jobs = runner(type({ release: jest.fn(async () => Promise.reject(new Error('down'))) }));
    const builds = type({ name: 'builds', noun: 'builds' });
    jobs.register(builds);
    jobs.hold('imports', job('a'));
    jobs.hold('builds', job('b'));

    await expect(jobs.shutdown()).resolves.toBeUndefined();

    expect(builds.release).toHaveBeenCalledTimes(1);
    expect(logs).toEqual(['Could not give back 1 imports (Error)']);
  });

  it('a claim that closed is held no more, and a newer claim of the same job stays', () => {
    const jobs = runner();
    const older = job();
    const newer = job();
    jobs.hold('imports', older);
    jobs.hold('imports', newer);
    older.close();
    expect(jobs.held('imports').get('job-1')?.claim).toBe(newer);
    newer.close();
    expect(jobs.held('imports').size).toBe(0);
  });

  it('a claim that closed before it was held or started is never held, and displaces no newer one', async () => {
    const jobType = type({ findAbandoned: jest.fn(async () => [{ id: 'job-1' }]) });
    const jobs = runner(jobType);
    const older = job();
    older.lose();

    jobs.hold('imports', older);
    expect(jobs.held('imports').size).toBe(0);
    await jobs.start('imports', older, (own) => own.prove()).done;
    expect(jobs.held('imports').size).toBe(0);
    await jobs.sweep('imports');
    expect(jobType.recover).toHaveBeenCalledTimes(1);

    const newer = job();
    jobs.hold('imports', newer);
    jobs.hold('imports', older);
    expect(jobs.held('imports').get('job-1')?.claim).toBe(newer);
  });

  it('a second close stops what started since the first', async () => {
    const jobType = type();
    const jobs = runner(jobType);
    await jobs.close('imports');
    const { work } = lasting();
    const run = jobs.start('imports', job(), work);

    await jobs.close('imports');
    await run.done;

    expect(jobType.release.mock.calls.map(([given]) => given.map((c) => c.id))).toEqual([['job-1']]);
    expect(jobs.held('imports').size).toBe(0);
  });

  it('a claim found lost inside a transaction of the work stops the job: no error in the log, no end', async () => {
    const jobs = runner();
    await jobs.start('imports', job(), async () => {
      throw new JobClaimLostError();
    }).done;
    expect(logs).toEqual(['Stopped job-1 of the imports: The job was stopped: this process no longer holds it']);
    expect(ends).toEqual([]);
  });

  it('refuses a second registration of a name, and a type that is not registered', () => {
    const jobs = runner();
    expect(() => jobs.register(type())).toThrow('The job type imports is registered twice');
    expect(() => jobs.start('builds', job(), async () => undefined)).toThrow('The job type builds is not registered');
  });

  it('sweeps on the start of a server, and not in a command without one', async () => {
    jest.useFakeTimers();
    const served = type();
    const offline = type();
    const server = runner(served, { httpAdapter: {} } as unknown as HttpAdapterHost);
    const command = runner(offline, {} as HttpAdapterHost);

    server.onApplicationBootstrap();
    command.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);

    expect(served.findAbandoned).toHaveBeenCalledTimes(1);
    expect(offline.findAbandoned).not.toHaveBeenCalled();
    await server.shutdown();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not recover a job it runs itself, also when its heartbeat is late', async () => {
    const jobType = type({ findAbandoned: jest.fn(async () => [{ id: 'job-1' }, { id: 'job-2' }]) });
    const jobs = runner(jobType);
    const { work, finish } = lasting();
    const run = jobs.start('imports', job(), work);

    await jobs.sweep('imports');
    expect(jobType.recover.mock.calls).toEqual([[{ id: 'job-2' }]]);
    finish();
    await run.done;
    await tick();
    await jobs.sweep('imports');
    expect(jobType.recover).toHaveBeenCalledTimes(3);
  });
});

describe('JobRunner.beginDrain (#1405)', () => {
  it('gives back the jobs of every type but those that drain, which shutdown ends later', async () => {
    const released: string[] = [];
    const jobs = new JobRunner();
    for (const [name, drains] of [['answers', true], ['imports', false]] as const) {
      jobs.register({
        name,
        noun: name,
        drains,
        findAbandoned: async () => [],
        onAbandoned: 'interrupt',
        recover: async () => false,
        release: async (claims) => void released.push(...claims.map(({ id }) => id)),
      });
      jobs.hold(name, new JobClaim({ id: `${name}-1`, token: 't' }, { hold: async () => true }));
    }

    await jobs.beginDrain();
    expect(released).toEqual(['imports-1']);
    expect([...jobs.held('answers').keys()]).toEqual(['answers-1']);

    await jobs.shutdown();
    expect(released).toEqual(['imports-1', 'answers-1']);
  });
});

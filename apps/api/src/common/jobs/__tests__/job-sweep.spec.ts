/** #820: the one sweep of all job types: interrupt and resume, one failing row, registration. */
import { Logger } from '@nestjs/common';
import { JobSweep, type JobType } from '../job-sweep';
import { ABANDONED_CHECK_INTERVAL_MS } from '../job-timing';

describe('JobSweep', () => {
  let logs: string[];
  const held = new Set<string>();
  const sweeps: JobSweep[] = [];

  const sweep = () => {
    const made = new JobSweep((type, id) => held.has(`${type}:${id}`));
    sweeps.push(made);
    return made;
  };
  const type = <C extends Partial<JobType>>(ids: string[], change: C = {} as C) => ({
    name: 'imports',
    noun: 'imports',
    onAbandoned: 'interrupt' as const,
    findAbandoned: jest.fn(async () => ids.map((id) => ({ id }))),
    recover: jest.fn(async (_found: { id: string }) => true),
    release: jest.fn(async () => undefined),
    ...change,
  });

  beforeEach(() => {
    held.clear();
    logs = [];
    for (const level of ['warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: any[]) => void logs.push(String(args[0])));
    }
  });
  afterEach(() => {
    sweeps.splice(0).forEach((s) => ['imports', 'builds'].forEach((name) => s.close(name)));
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    ['interrupt', 'Ended 2 imports'],
    ['resume', 'Went on with 2 imports'],
  ] as const)('recovers each abandoned row of a type that wants to %s, and logs ids', async (onAbandoned, message) => {
    const jobs = type(['a', 'b'], { onAbandoned });
    const swept = sweep();
    swept.register(jobs);
    await swept.sweep('imports');
    expect(jobs.recover.mock.calls).toEqual([[{ id: 'a' }], [{ id: 'b' }]]);
    expect(logs).toEqual([`${message} whose process stopped (a, b)`]);
  });

  it('leaves alone what this process holds', async () => {
    held.add('imports:a');
    const jobs = type(['a', 'b']);
    const swept = sweep();
    swept.register(jobs);
    await swept.sweep('imports');
    expect(jobs.recover.mock.calls).toEqual([[{ id: 'b' }]]);
  });

  it('tells the type which rows it recovered, instead of logging them', async () => {
    const told = jest.fn();
    const jobs = type(['a', 'b'], { swept: told, recover: jest.fn(async ({ id }) => id === 'b') });
    const swept = sweep();
    swept.register(jobs);
    await swept.sweep('imports');
    expect(told).toHaveBeenCalledWith([{ id: 'b' }]);
    expect(logs).toEqual([]);
  });

  it('one row that cannot be recovered does not keep the others waiting, and is logged without its message', async () => {
    const recover = jest.fn(async ({ id }: { id: string }) => {
      if (id === 'a') throw new TypeError('password=secret');
      return true;
    });
    const swept = sweep();
    swept.register(type(['a', 'b'], { recover }));
    await swept.sweep('imports');
    expect(recover).toHaveBeenCalledTimes(2);
    expect(logs).toEqual(['Could not interrupt a of the imports (TypeError)', 'Ended 1 imports whose process stopped (b)']);
  });

  it('never throws when the rows cannot be read, and looks again next time', async () => {
    const jobs = type([]);
    jobs.findAbandoned.mockRejectedValueOnce(new Error('down'));
    const swept = sweep();
    swept.register(jobs);
    await expect(swept.sweep('imports')).resolves.toBeUndefined();
    await swept.sweep('imports');
    expect(jobs.findAbandoned).toHaveBeenCalledTimes(2);
  });

  it('takes rows from a generator one after the other', async () => {
    const order: string[] = [];
    const jobs = type([], {
      findAbandoned: async function* () {
        for (const id of ['a', 'b']) {
          order.push(`found ${id}`);
          yield { id };
        }
      },
      recover: async ({ id }) => (order.push(`recovered ${id}`), true),
    });
    const swept = sweep();
    swept.register(jobs);
    await swept.sweep('imports');
    expect(order).toEqual(['found a', 'recovered a', 'found b', 'recovered b']);
  });

  it('runs one round of a type at a time, and the types do not wait for each other', async () => {
    let finish!: () => void;
    const slow = type([], { findAbandoned: jest.fn(() => new Promise<never[]>((resolve) => (finish = () => resolve([])))) });
    const builds = type(['x'], { name: 'builds' });
    const swept = sweep();
    swept.register(slow);
    swept.register(builds);

    const first = swept.sweep('imports');
    await swept.sweep('imports');
    await swept.sweep('builds');
    expect(slow.findAbandoned).toHaveBeenCalledTimes(1);
    expect(builds.recover).toHaveBeenCalled();
    finish();
    await first;
  });

  it('refuses a name that is registered already', () => {
    const swept = sweep();
    swept.register(type([]));
    expect(() => swept.register(type([]))).toThrow('The job type imports is registered twice');
  });

  it('looks at once and then every 30 seconds, until every type is closed', async () => {
    jest.useFakeTimers();
    const imports = type([]);
    const builds = type([], { name: 'builds' });
    const swept = sweep();
    swept.register(imports);
    swept.register(builds);
    swept.start();
    swept.start();

    expect(imports.findAbandoned).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(ABANDONED_CHECK_INTERVAL_MS);
    expect(imports.findAbandoned).toHaveBeenCalledTimes(2);

    swept.close('imports');
    await jest.advanceTimersByTimeAsync(ABANDONED_CHECK_INTERVAL_MS);
    expect([imports.findAbandoned.mock.calls.length, builds.findAbandoned.mock.calls.length]).toEqual([2, 3]);

    swept.close('builds');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('gives a type with its own interval its own rounds, until that type is closed (#1405)', async () => {
    jest.useFakeTimers();
    const sweep = new JobSweep(() => false);
    const rounds = { shared: 0, fast: 0 };
    for (const name of ['shared', 'fast'] as const) {
      sweep.register({
        name,
        noun: name,
        ...(name === 'fast' ? { sweepEveryMs: 5_000 } : {}),
        findAbandoned: async () => (rounds[name]++, []),
        onAbandoned: 'interrupt',
        recover: async () => false,
        release: async () => undefined,
      });
    }
    sweep.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(rounds).toEqual({ shared: 2, fast: 7 });
    sweep.close('fast');
    await jest.advanceTimersByTimeAsync(30_000);
    expect(rounds).toEqual({ shared: 3, fast: 7 });
    sweep.close('shared');
    jest.useRealTimers();
  });
});

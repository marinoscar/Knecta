import { JobRecorder, type JobState } from '../../common/jobs/job-recorder';
import { JobRunner } from '../../common/jobs/job-runner';
import { JobSteps } from '../../common/jobs/job-steps';
import {
  assertAiBudget,
  assertAiBudgetForCall,
  clearAiBudgetGate,
  countsTowardCap,
  currentAiUsage,
  setAiBudgetGate,
  startAiUsage,
  withAiUsageDefault,
  type AiUsageContext,
} from '../ai-usage-context';
import { TokenBudgetExceededException } from '../token-budget.exception';
import { capReached } from '../../../test/helpers/budget-gate';
import { AI_FEATURES } from '../ai-usage-features';

const outer: AiUsageContext = { userId: 'user-1', feature: 'benchmarks', countsTowardCap: false };
const inner: AiUsageContext = { userId: 'user-2', feature: 'data_agent' };
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('AI usage context', () => {
  it('startAiUsage replaces the current context and gives it back at the end', async () => {
    expect(currentAiUsage()).toBeUndefined();
    await startAiUsage(outer, async () => {
      await startAiUsage(inner, async () => {
        await tick();
        expect(currentAiUsage()).toBe(inner);
      });
      expect(currentAiUsage()).toBe(outer);
    });
    expect(currentAiUsage()).toBeUndefined();
  });

  it('withAiUsageDefault keeps an outer context and sets its own without one', async () => {
    await startAiUsage(outer, () => withAiUsageDefault(inner, async () => expect(currentAiUsage()).toBe(outer)));
    await withAiUsageDefault(inner, async () => {
      await tick();
      expect(currentAiUsage()).toBe(inner);
    });
  });

  it('gives back the result and the error of the work', async () => {
    await expect(startAiUsage(inner, async () => 7)).resolves.toBe(7);
    await expect(startAiUsage(inner, async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(startAiUsage(inner, () => { throw new Error('at once'); })).rejects.toThrow('at once');
  });

  it('keeps two pieces of work at the same time apart', async () => {
    const seen = await Promise.all([outer, inner].map((ctx) => startAiUsage(ctx, async () => { await tick(); return currentAiUsage(); })));
    expect(seen).toEqual([outer, inner]);
  });

  it('holds inside a job of JobRunner.start, after the request that started it has ended', async () => {
    const jobs = new JobRunner();
    jobs.register({
      name: 'sample', noun: 'samples', onAbandoned: 'interrupt',
      findAbandoned: async () => [], recover: async () => true, release: async () => undefined,
    });
    const steps = new JobSteps([{ key: 'work', weight: 1 }], []);
    const job = new JobRecorder(
      { id: 'job-1', token: 'token' },
      { status: 'running', steps: steps.initial() } as JobState,
      { hold: async () => true, end: async () => undefined as never },
    );
    const run = await startAiUsage(outer, async () =>
      jobs.start('sample', job, () => startAiUsage(inner, async () => { await tick(); return currentAiUsage(); })),
    );
    await expect(run.done).resolves.toBe(inner);
    job.close();
  });

  it('counts toward the cap of a person, never for a benchmark or a call of nobody', () => {
    expect(AI_FEATURES).toHaveLength(12);
    expect(countsTowardCap(inner)).toBe(true);
    expect(countsTowardCap({ ...inner, countsTowardCap: false })).toBe(false);
    expect(countsTowardCap({ ...inner, userId: null })).toBe(false);
    expect(countsTowardCap({ userId: 'user-1', feature: 'benchmarks', countsTowardCap: true })).toBe(false);
    expect(countsTowardCap(undefined)).toBe(false);
  });

  describe('the daily cap (#991)', () => {
    afterEach(() => setAiBudgetGate(null));
    const work = () => jest.fn(async () => 'done');

    it('refuses work inside a request before it starts, once', async () => {
      const gate = capReached();
      const fn = work();
      await expect(startAiUsage(inner, fn)).rejects.toBeInstanceOf(TokenBudgetExceededException);
      expect(fn).not.toHaveBeenCalled();
      expect(gate.mock.calls).toEqual([[inner.userId]]);
    });

    it('work inside a request that has started always finishes', async () => {
      capReached(1);
      await expect(startAiUsage(inner, async () => (await assertAiBudgetForCall(), 'done'))).resolves.toBe('done');
    });

    it('checks the work of a background job before each call, not at its start', async () => {
      const gate = capReached(1);
      const calls: number[] = [];
      const job = startAiUsage({ ...inner, checkEachCall: true }, async () => {
        for (const n of [1, 2]) {
          await assertAiBudgetForCall();
          calls.push(n);
        }
      });
      await expect(job).rejects.toBeInstanceOf(TokenBudgetExceededException);
      expect(calls).toEqual([1]);
      expect(gate).toHaveBeenCalledTimes(2);
    });

    it.each<[string, AiUsageContext]>([
      ['a benchmark', { userId: 'user-1', feature: 'benchmarks', checkEachCall: true }],
      ['work marked as not counting', { ...inner, countsTowardCap: false, checkEachCall: true }],
      ['a read or edit that only counts', { ...inner, countOnly: true, checkEachCall: true }],
      ['work of nobody', { ...inner, userId: null, checkEachCall: true }],
    ])('never refuses %s', async (_name, ctx) => {
      const gate = capReached();
      await assertAiBudget(ctx);
      await expect(startAiUsage({ ...ctx, checkEachCall: false }, work())).resolves.toBe('done');
      await expect(startAiUsage(ctx, async () => (await assertAiBudgetForCall(), 'done'))).resolves.toBe('done');
      expect(gate).not.toHaveBeenCalled();
    });

    it('withAiUsageDefault never refuses, and neither does a process without a gate', async () => {
      capReached();
      await expect(withAiUsageDefault(inner, work())).resolves.toBe('done');
      setAiBudgetGate(null);
      await expect(startAiUsage(inner, work())).resolves.toBe('done');
    });

    it('an application that closes removes its own gate only', async () => {
      const first = capReached();
      const second = capReached();
      clearAiBudgetGate(first);
      await expect(startAiUsage(inner, work())).rejects.toBeInstanceOf(TokenBudgetExceededException);
      clearAiBudgetGate(second);
      await expect(startAiUsage(inner, work())).resolves.toBe('done');
    });
  });
});

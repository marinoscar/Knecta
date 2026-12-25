import { JobClaimLostError } from '../job-claim';
import { RETRY_WAITS_MS, withRetries, type StepRetry } from '../step-retry';

const passing = new Error('passing');

function retry(over: Partial<StepRetry> = {}) {
  const waits: number[] = [];
  const retried: unknown[] = [];
  return {
    waits,
    retried,
    options: {
      isPassing: (error: unknown) => error === passing,
      done: () => 0,
      wait: async (ms: number) => void waits.push(ms),
      onRetry: (error: unknown) => retried.push(error),
      ...over,
    } satisfies StepRetry,
  };
}

/** Fails with each of `errors` in turn, then returns 'ok'. */
const failing = (...errors: unknown[]) =>
  jest.fn(async () => {
    if (errors.length > 0) throw errors.shift();
    return 'ok';
  });

describe('withRetries', () => {
  it('returns what the work returns, without waiting', async () => {
    const { options, waits } = retry();
    await expect(withRetries(options, failing())).resolves.toBe('ok');
    expect(waits).toEqual([]);
  });

  it('tries three times in all, with growing waits', async () => {
    const { options, waits, retried } = retry();
    const work = failing(passing, passing);
    await expect(withRetries(options, work)).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([...RETRY_WAITS_MS]);
    expect(retried).toEqual([passing, passing]);
  });

  it('gives up after the third failure', async () => {
    const { options } = retry();
    const work = failing(passing, passing, passing);
    await expect(withRetries(options, work)).rejects.toBe(passing);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['another try cannot help', new Error('final')],
    ['the claim is lost', new JobClaimLostError()],
  ])('does not try again when %s', async (_why, error) => {
    const { options, waits } = retry({ isPassing: () => !(error instanceof Error && error.message === 'final') });
    const work = failing(error);
    await expect(withRetries(options, work)).rejects.toBe(error);
    expect(work).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it('starts the count again after a try that got something done', async () => {
    let done = 0;
    let calls = 0;
    const { options, waits } = retry({ done: () => done });

    await withRetries(options, async () => {
      // Five tries each delete something and then fail
      if (++calls <= 5) {
        done++;
        throw passing;
      }
    });

    expect(calls).toBe(6);
    expect(waits).toEqual(Array(5).fill(RETRY_WAITS_MS[0]));
  });

  it('counts the failures without progress after the last progress', async () => {
    let done = 0;
    let calls = 0;
    const { options } = retry({ done: () => done });

    await expect(
      withRetries(options, async () => {
        if (++calls === 1) done++;
        throw passing;
      }),
    ).rejects.toBe(passing);

    expect(calls).toBe(3);
  });
});

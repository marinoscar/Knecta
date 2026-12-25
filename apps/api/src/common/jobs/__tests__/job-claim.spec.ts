/** #820: the claim of a job: signs of life, a lost claim, a cancellation and a database that does not answer. */
import { abandoned, JobCancelledError, JobClaim, JobClaimLostError, type ClaimHooks, type HoldResult } from '../job-claim';
import { CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from '../job-timing';

const NOW = new Date('2026-12-01T10:00:00.000Z').getTime();

describe('job claims', () => {
  let hold: jest.Mock<Promise<HoldResult>, [unknown?]>;
  const open: JobClaim<any>[] = [];
  const claim = (hooks: Partial<ClaimHooks> = {}) => {
    const made = new JobClaim({ id: 'job-1', token: 'token-1' }, { hold, ...hooks });
    open.push(made);
    return made;
  };
  const down = () => hold.mockRejectedValue(new Error('the database is down'));

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    hold = jest.fn().mockResolvedValue(true);
  });
  afterEach(() => {
    open.splice(0).forEach((c) => c.close());
    jest.useRealTimers();
  });

  it('a row is abandoned when it runs without a token or a sign of life for the stale limit', () => {
    expect(abandoned()).toEqual({
      status: 'running',
      OR: [{ claimToken: null }, { heartbeatAt: { lt: new Date(NOW - CLAIM_STALE_MS) } }],
    });
    expect(CLAIM_STALE_MS).toBe(120_000);
  });

  it('gives a sign of life every 20 seconds, and none after it is closed', async () => {
    const held = claim();
    await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
    expect(hold).toHaveBeenCalledTimes(3);
    held.close();
    await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
    expect(hold).toHaveBeenCalledTimes(3);
  });

  it('stops for good when the row is not its own any more', async () => {
    const closed = jest.fn();
    const held = claim({ onClosed: closed });
    hold.mockResolvedValue(false);

    await expect(held.prove()).rejects.toBeInstanceOf(JobClaimLostError);
    expect(held.signal.aborted).toBe(true);
    expect(await held.isHeld()).toBe(false);
    await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
    expect(hold).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('learns of a cancellation at its next sign of life, and stays the holder', async () => {
    const held = claim();
    hold.mockResolvedValue('cancel');

    await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);

    expect(held.stopReason).toBeInstanceOf(JobCancelledError);
    expect(held.signal.aborted).toBe(true);
    await expect(held.prove()).rejects.toBeInstanceOf(JobCancelledError);
  });

  it('a cancellation that reached this process stops at once; a lost claim overrides it', async () => {
    const held = claim();
    held.cancel();
    expect(held.signal.reason).toBeInstanceOf(JobCancelledError);
    await expect(held.prove()).rejects.toBeInstanceOf(JobCancelledError);

    held.lose();
    expect(held.stopReason).toBeInstanceOf(JobClaimLostError);
  });

  it('a database that does not answer stops nothing while no other process can take the job', async () => {
    const held = claim();
    down();

    await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS - HEARTBEAT_INTERVAL_MS);
    await expect(held.prove()).resolves.toBeUndefined();
    expect(held.signal.aborted).toBe(false);
  });

  it('gives the job up when the database was silent for the stale limit', async () => {
    const held = claim();
    down();

    await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS);

    expect(held.stopReason).toBeInstanceOf(JobClaimLostError);
    await expect(held.prove()).rejects.toBeInstanceOf(JobClaimLostError);
  });

  it('counts the stale limit from the last sign of life the database confirmed', async () => {
    const held = claim();
    await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS);
    down();
    await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS - HEARTBEAT_INTERVAL_MS);
    expect(held.stopReason).toBeNull();
    await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(held.stopReason).toBeInstanceOf(JobClaimLostError);
  });

  it('a strict claim says that the database did not answer', async () => {
    const held = claim({ strict: true });
    down();
    await expect(held.prove()).rejects.toThrow('the database is down');
  });

  it('proveIn takes no grace: only a confirmed row passes', async () => {
    const holdIn = jest.fn().mockResolvedValue(true);
    const held = claim({ holdIn });
    await expect(held.proveIn({} as never)).resolves.toBeUndefined();

    holdIn.mockResolvedValue(false);
    await expect(held.proveIn({} as never)).rejects.toBeInstanceOf(JobClaimLostError);
    holdIn.mockRejectedValue(new Error('the transaction is gone'));
    await expect(held.proveIn({} as never)).rejects.toThrow('the transaction is gone');
  });
});

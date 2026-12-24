import type { BuildStep } from '../build-steps';
import { buildPercent, initialSteps } from '../build-steps';
import { CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from '../../worker-claim';
import { BuildClaimLostError, OntologyBuildRecorder, type BuildSnapshot } from '../ontology-build-recorder';

/** `write` replaces both kinds of write; `writes` holds the rows written, without the signs of life. */
function setup(write?: jest.Mock) {
  const writes: BuildSnapshot[] = [];
  const keep = async (snapshot?: BuildSnapshot | null) => {
    if (snapshot) writes.push(snapshot);
    return true;
  };
  const hooks = {
    hold: jest.fn(write ? async (snapshot?: BuildSnapshot) => ((await write(snapshot)), true) : keep),
    end: (write ?? jest.fn(keep)) as jest.Mock,
    holdIn: jest.fn(async (_tx: any) => true),
    onWriteError: jest.fn(),
    onClosed: jest.fn(),
  };
  const recorder = new OntologyBuildRecorder(
    {
      ontologyId: 'ont-1',
      claimToken: 't-1',
      kind: 'create',
      status: 'running',
      steps: initialSteps(),
      report: null,
      startedByUserId: 'user-1',
      startedAt: new Date(),
      finishedAt: null,
    },
    hooks,
  );
  return { recorder, hooks, writes, last: () => writes[writes.length - 1] };
}
const doneOf = (snapshot: BuildSnapshot, i = 0) => snapshot.steps[i].done;

describe('OntologyBuildRecorder', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('writes at once when a step starts, ends or is skipped', async () => {
    const { recorder, writes } = setup();
    await recorder.stepStarted('load_graph', 10);
    await recorder.stepEnded('load_graph', 'done');
    await recorder.skip('embed_graph', 'no_embedding_provider');
    await recorder.stepStarted('seed_concepts', 4);
    await recorder.stepEnded('seed_concepts', 'failed', 'timeout');
    expect(writes).toHaveLength(5);
    expect(writes[4].steps.slice(0, 3)).toEqual([
      { key: 'load_graph', state: 'done', done: 10, total: 10, errorCode: null },
      { key: 'embed_graph', state: 'skipped', done: 0, total: 0, errorCode: 'no_embedding_provider' },
      { key: 'seed_concepts', state: 'failed', done: 0, total: 4, errorCode: 'timeout' },
    ]);
  });

  it('writes at most once per second while a step runs, always the newest count', async () => {
    const { recorder, writes, last } = setup();
    await recorder.stepStarted('load_graph', 1000);
    for (let i = 1; i <= 100; i++) {
      recorder.advance('load_graph', i);
      await jest.advanceTimersByTimeAsync(50); // 5 s
    }
    expect(writes.length).toBeGreaterThanOrEqual(5);
    expect(writes.length).toBeLessThanOrEqual(7);

    // The last value is written although no further advance comes.
    await jest.advanceTimersByTimeAsync(1000);
    expect(doneOf(last())).toBe(100);
    const count = writes.length;
    await jest.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(count);
  });

  it('does not lose the last count when a step fails, and writes nothing later', async () => {
    const { recorder, writes, last } = setup();
    await recorder.stepStarted('load_graph', 10);
    recorder.advance('load_graph', 7);
    await recorder.stepEnded('load_graph', 'failed', 'graph_out_of_memory');
    expect(last().steps[0]).toEqual({ key: 'load_graph', state: 'failed', done: 7, total: 10, errorCode: 'graph_out_of_memory' });
    await jest.advanceTimersByTimeAsync(5000);
    expect(writes).toHaveLength(2);
    expect(jest.getTimerCount()).toBe(1); // the sign of life
  });

  it('never goes back: not in counts, nor in a step that ended', async () => {
    const { recorder, writes, last } = setup();
    await recorder.stepStarted('load_graph', 10);
    recorder.advance('load_graph', 8);
    recorder.advance('load_graph', 3);
    recorder.advance('load_graph', 99);
    recorder.advance('embed_graph', 5); // not started
    await jest.advanceTimersByTimeAsync(1000);
    expect(doneOf(last())).toBe(10);
    expect(doneOf(last(), 1)).toBe(0);

    await recorder.stepEnded('load_graph', 'done');
    const count = writes.length;
    await recorder.stepStarted('load_graph', 50);
    await recorder.stepEnded('load_graph', 'failed', 'timeout');
    await recorder.skip('load_graph', 'no_datasets');
    recorder.advance('load_graph', 1);
    expect(writes).toHaveLength(count);
    const percents = writes.map((w) => buildPercent(w.status, w.steps));
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  it('writes one after the other, in order, when the database is slow', async () => {
    const seen: string[] = [];
    let running = 0;
    const write = jest.fn(async ({ steps }: { steps: BuildStep[] }) => {
      expect(++running).toBe(1);
      await new Promise((r) => setTimeout(r, seen.length === 0 ? 3000 : 10));
      seen.push(`${steps[0].state}:${steps[0].done}`);
      running--;
    });
    const { recorder } = setup(write as jest.Mock);
    void recorder.stepStarted('load_graph', 10);
    for (let i = 1; i <= 5; i++) {
      recorder.advance('load_graph', i);
      await jest.advanceTimersByTimeAsync(500);
    }
    void recorder.stepEnded('load_graph', 'done');
    await jest.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual(['running:0', 'done:10']);
  });

  it('a failed write never throws, and the next write repairs the row', async () => {
    const error = new Error('password=secret');
    const { recorder, hooks, writes } = setup();
    hooks.hold.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    await expect(recorder.stepStarted('load_graph', 10)).resolves.toBeUndefined();
    await expect(recorder.stepEnded('load_graph', 'done')).resolves.toBeUndefined();
    expect(hooks.onWriteError).toHaveBeenCalledTimes(2);
    await recorder.stepStarted('embed_graph', 3);
    expect(writes[0].steps.map((s) => s.state)).toEqual(['done', 'running', 'waiting', 'waiting', 'waiting']);
  });

  it('tries the final write again, and gives up without throwing', async () => {
    const write = jest.fn().mockRejectedValue(new Error('down'));
    const { recorder, hooks } = setup(write);
    const ended = recorder.finish('failed');
    await jest.advanceTimersByTimeAsync(5000);
    await expect(ended).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(3);
    expect(hooks.onClosed).toHaveBeenCalledTimes(1);
  });

  it('finish stores the outcome, the time and the report, once', async () => {
    const { recorder, writes, last, hooks } = setup();
    for (const { key } of initialSteps()) await recorder.stepEnded(key, 'done');
    await recorder.finish('completed', { concepts: { checked: 3, gaps: [] } });
    expect(last()).toMatchObject({ status: 'completed', report: { concepts: { checked: 3, gaps: [] } }, finishedAt: expect.any(Date) });
    const count = writes.length;
    await recorder.finish('failed');
    await recorder.stepStarted('embed_graph', 1);
    expect(writes).toHaveLength(count);
    expect(hooks.onClosed).toHaveBeenCalledTimes(1);
  });

  it('takes the total of a step that started without one with the first count, and never changes it', async () => {
    const { recorder, last } = setup();
    await recorder.stepStarted('load_graph', 0);
    recorder.advance('load_graph', 0, 40);
    await jest.advanceTimersByTimeAsync(1000);
    expect(last().steps[0]).toMatchObject({ done: 0, total: 40 });
    recorder.advance('load_graph', 10, 80);
    await jest.advanceTimersByTimeAsync(1000);
    expect(last().steps[0]).toMatchObject({ done: 10, total: 40 });
  });

  it('finish writes the statement of the caller with the last row and returns its result', async () => {
    const write = jest.fn(async (_snapshot, alongside) => alongside?.()) as jest.Mock;
    const { recorder } = setup(write);
    await recorder.stepStarted('load_graph', 1);
    const alongside = jest.fn(async () => 'ready') as jest.Mock;
    await expect(recorder.finish('failed', undefined, alongside)).resolves.toBe('ready');
    expect(alongside).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1]).toBeUndefined();
  });

  it('never calls a build completed when a step is missing', async () => {
    const { recorder, last } = setup();
    await recorder.stepEnded('load_graph', 'done');
    await recorder.stepStarted('embed_graph', 5);
    await recorder.finish('completed');
    expect(last().status).toBe('partial');
    expect(last().steps[1]).toMatchObject({ state: 'failed', errorCode: 'internal' });
  });

  describe('the claim (#772)', () => {
    const lost = expect.any(BuildClaimLostError);
    const settle = (work: Promise<unknown>) => work.then(() => 'ok', (error) => error);

    it('gives a sign of life every 20 s until the build ends', async () => {
      const { recorder, hooks } = setup();
      await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
      expect(hooks.hold.mock.calls).toEqual([[undefined], [undefined], [undefined]]);
      await recorder.finish('failed');
      await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
      expect(hooks.hold).toHaveBeenCalledTimes(3);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('close ends the signs of life of a build that an error cut short', async () => {
      const { recorder, hooks } = setup();
      recorder.close();
      recorder.close();
      await jest.advanceTimersByTimeAsync(3 * HEARTBEAT_INTERVAL_MS);
      expect(hooks.hold).not.toHaveBeenCalled();
      expect(hooks.onClosed).toHaveBeenCalledTimes(1);
    });

    it.each<[string, (r: OntologyBuildRecorder) => Promise<unknown>]>([
      ['the start of a step', (r) => r.stepStarted('load_graph', 1)],
      ['the end of a step', (r) => r.stepEnded('load_graph', 'done')],
      ['a skipped step', (r) => r.skip('load_graph', 'no_datasets')],
      ['the proof before a batch', (r) => r.prove()],
    ])('%s finds it lost: it rejects, and nothing is written afterwards', async (_name, write) => {
      const { recorder, hooks } = setup();
      hooks.hold.mockResolvedValue(false);
      expect(await settle(write(recorder))).toEqual(lost);
      expect(hooks.onClosed).toHaveBeenCalledTimes(1);

      expect(await settle(recorder.prove())).toEqual(lost);
      expect(await settle(recorder.stepStarted('embed_graph', 1))).toEqual(lost);
      expect(await settle(recorder.finish('completed'))).toEqual(lost);
      await jest.advanceTimersByTimeAsync(5 * HEARTBEAT_INTERVAL_MS);
      expect(hooks.hold).toHaveBeenCalledTimes(1);
      expect(hooks.end).not.toHaveBeenCalled();
      expect(hooks.onWriteError).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['a progress write', 'a sign of life'])('%s finds it lost: the next batch is not started', async (kind) => {
      const { recorder, hooks } = setup();
      await recorder.stepStarted('load_graph', 10);
      hooks.hold.mockResolvedValue(false);
      if (kind === 'a progress write') recorder.advance('load_graph', 5);
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
      expect(hooks.onClosed).toHaveBeenCalledTimes(1);
      expect(await recorder.isHeld()).toBe(false);
      expect(hooks.hold).toHaveBeenCalledTimes(2);
    });

    it('the last write finds it lost: it is not tried again', async () => {
      const { recorder, hooks } = setup();
      hooks.end.mockRejectedValue(new BuildClaimLostError());
      expect(await settle(recorder.finish('completed'))).toEqual(lost);
      expect(hooks.end).toHaveBeenCalledTimes(1);
      expect(hooks.onWriteError).not.toHaveBeenCalled();
      expect(hooks.onClosed).toHaveBeenCalledTimes(1);
    });

    it('goes on while the database is out of reach for less than 2 minutes, counted from the last answer', async () => {
      const { recorder, hooks } = setup();
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS); // confirmed
      hooks.hold.mockRejectedValue(new Error('down'));
      await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS - 1);
      await expect(recorder.prove()).resolves.toBeUndefined();
      await expect(recorder.stepStarted('load_graph', 1)).resolves.toBeUndefined();

      hooks.hold.mockResolvedValue(true);
      await recorder.prove(); // back: the 2 minutes start again
      hooks.hold.mockRejectedValue(new Error('down'));
      await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS - 1);
      await expect(recorder.prove()).resolves.toBeUndefined();
    });

    it('stops when it is out of reach for 2 minutes, also when it answers again later', async () => {
      const { recorder, hooks } = setup();
      hooks.hold.mockRejectedValue(new Error('down'));
      await jest.advanceTimersByTimeAsync(CLAIM_STALE_MS);
      expect(await settle(recorder.prove())).toEqual(lost);
      hooks.hold.mockResolvedValue(true);
      expect(await settle(recorder.prove())).toEqual(lost);
      expect(hooks.onClosed).toHaveBeenCalledTimes(1);
    });

    it('waits for an answer that takes long, and believes it', async () => {
      const { recorder, hooks } = setup();
      hooks.hold.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(true), 2 * CLAIM_STALE_MS)));
      const proof = settle(recorder.prove());
      await jest.advanceTimersByTimeAsync(2 * CLAIM_STALE_MS);
      expect(await proof).toBe('ok');
    });

    it('proves it inside a transaction of the caller, without the grace of `prove`', async () => {
      const { recorder, hooks } = setup();
      const tx = {} as any;
      await expect(recorder.proveIn(tx)).resolves.toBeUndefined();
      expect(hooks.holdIn).toHaveBeenCalledWith(tx);
      hooks.holdIn.mockRejectedValueOnce(new Error('down'));
      await expect(recorder.proveIn(tx)).rejects.toThrow('down');
      hooks.holdIn.mockResolvedValueOnce(false);
      expect(await settle(recorder.proveIn(tx))).toEqual(lost);
      recorder.close();
    });
  });
});

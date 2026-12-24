import type { BuildStep } from '../build-steps';
import { buildPercent, initialSteps } from '../build-steps';
import { OntologyBuildRecorder, type BuildSnapshot } from '../ontology-build-recorder';

function setup(write?: jest.Mock) {
  const writes: BuildSnapshot[] = [];
  const hooks = {
    write: write ?? jest.fn(async (snapshot: BuildSnapshot) => void writes.push(snapshot)),
    onWriteError: jest.fn(),
    onFinished: jest.fn(),
  };
  const recorder = new OntologyBuildRecorder(
    {
      ontologyId: 'ont-1',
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
    expect(jest.getTimerCount()).toBe(0);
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
    hooks.write.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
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
    expect(hooks.onFinished).toHaveBeenCalledTimes(1);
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
    expect(hooks.onFinished).toHaveBeenCalledTimes(1);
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
});

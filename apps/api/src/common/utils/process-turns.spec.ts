import { ProcessTurns } from './process-turns';

/** Work that ends when the test says so. */
function jobs(turns: ProcessTurns) {
  const started: string[] = [];
  const ends = new Map<string, () => void>();
  const run = (name: string, owner?: string) =>
    turns.run(owner, async () => {
      started.push(name);
      await new Promise<void>((resolve) => ends.set(name, resolve));
      return name;
    });
  const end = async (name: string) => {
    ends.get(name)!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { started, run, end };
}

describe('ProcessTurns', () => {
  it('runs at most two at once and one per person, whose other work does not hold up other people', async () => {
    const { started, run, end } = jobs(new ProcessTurns(2));
    const all = [run('ana-1', 'ana'), run('ana-2', 'ana'), run('luis-1', 'luis'), run('eva-1', 'eva')];
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual(['ana-1', 'luis-1']);

    await end('ana-1');
    // Eva waits for a process before Ana, whose next work only now joins that line
    expect(started).toEqual(['ana-1', 'luis-1', 'eva-1']);
    await end('luis-1');
    expect(started).toEqual(['ana-1', 'luis-1', 'eva-1', 'ana-2']);
    await end('eva-1');
    await end('ana-2');
    expect(await Promise.all(all)).toEqual(['ana-1', 'ana-2', 'luis-1', 'eva-1']);
  });

  it('gives the turn back after work that failed', async () => {
    const turns = new ProcessTurns(1);

    await expect(turns.run('ana', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(turns.run(undefined, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(turns.run('ana', async () => 'next')).resolves.toBe('next');
  });

  it('holds work without an owner to the number of processes only', async () => {
    const { started, run, end } = jobs(new ProcessTurns(2));
    const all = [run('a'), run('b'), run('c')];
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual(['a', 'b']);
    await end('a');
    await end('b');
    await end('c');
    await Promise.all(all);
  });
});

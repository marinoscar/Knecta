import { Remembered } from '../remembered';

describe('Remembered (#1349)', () => {
  const clock = jest.spyOn(Date, 'now');
  beforeEach(() => clock.mockReturnValue(1_000));
  afterAll(() => clock.mockRestore());

  it('shares one read between requests at the same time, and keeps the answer for its life', async () => {
    const memory = new Remembered<number>(100);
    let n = 0;
    const read = jest.fn(async () => ++n);

    await expect(Promise.all([memory.get('a', read), memory.get('a', read)])).resolves.toEqual([1, 1]);
    clock.mockReturnValue(1_099);
    await expect(memory.get('a', read)).resolves.toBe(1);
    clock.mockReturnValue(1_100);
    await expect(memory.get('a', read)).resolves.toBe(2);
    await expect(memory.get('b', read)).resolves.toBe(3);
  });

  it('asks again after an error, and after an answer it does not keep', async () => {
    const memory = new Remembered<string>(100, (value) => value === 'yes');
    const read = jest.fn<Promise<string>, []>().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('no').mockResolvedValue('yes');

    await expect(memory.get('a', read)).rejects.toThrow('down');
    await expect(memory.get('a', read)).resolves.toBe('no');
    await expect(memory.get('a', read)).resolves.toBe('yes');
    await expect(memory.get('a', read)).resolves.toBe('yes');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('keeps no more answers than its limit: the oldest goes', async () => {
    const memory = new Remembered<string>(100, undefined, 2);
    const read = jest.fn(async () => 'x');
    for (const key of ['a', 'b', 'c']) await memory.get(key, read);

    await memory.get('b', read);
    await memory.get('c', read);
    expect(read).toHaveBeenCalledTimes(3);
    await memory.get('a', read);
    expect(read).toHaveBeenCalledTimes(4);
  });
});

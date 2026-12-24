/** Each case loads the module anew, over stand-ins for `process.on` and `process.exit`. */
describe('beforeExit', () => {
  let handlers: Record<string, () => void>;
  let exit: jest.SpyInstance;
  let beforeExit: typeof import('./shutdown').beforeExit;
  let timeout: number;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    handlers = {};
    ({ beforeExit, SHUTDOWN_TIMEOUT_MS: timeout } = require('./shutdown'));
    jest.spyOn(process, 'on').mockImplementation(((signal: string, handler: () => void) => {
      if (handlers[signal]) throw new Error('installed twice');
      handlers[signal] = handler;
      return process;
    }) as any);
    exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const after = (ms: number) => jest.fn(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  it.each([
    ['SIGTERM', undefined, 143],
    ['SIGINT', undefined, 130],
    ['SIGTERM', 0, 0],
    ['SIGINT', 0, 130],
  ])('%s with exitCode %s: exits with %i once all the work is done', async (signal, exitCode, code) => {
    const work = [after(10), after(200)];
    beforeExit(work[0], { exitCode });
    beforeExit(work[1]);
    expect(work[0]).not.toHaveBeenCalled();
    handlers[signal]();
    await jest.advanceTimersByTimeAsync(199);
    expect(exit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(exit.mock.calls).toEqual([[code]]);
    work.forEach((w) => expect(w).toHaveBeenCalledTimes(1));
  });

  it('exits when work fails, by a rejection or at once', async () => {
    const work = after(10);
    beforeExit(() => {
      throw new Error('at once');
    });
    beforeExit(async () => Promise.reject(new Error('later')));
    beforeExit(work);
    handlers.SIGTERM();
    await jest.advanceTimersByTimeAsync(10);
    expect(work).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('does not wait longer than the limit', async () => {
    beforeExit(() => new Promise(() => undefined));
    handlers.SIGTERM();
    await jest.advanceTimersByTimeAsync(timeout - 1);
    expect(exit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('a second signal neither repeats the work nor ends it early', async () => {
    const work = after(100);
    beforeExit(work);
    handlers.SIGINT();
    handlers.SIGINT();
    handlers.SIGTERM();
    await jest.advanceTimersByTimeAsync(99);
    expect(exit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[130]]);
  });
});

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

/** #1405: with a drain, the process first waits for what it is doing. */
describe('drainBeforeExit', () => {
  let handlers: Record<string, () => void>;
  let exit: jest.SpyInstance;
  let shutdown: typeof import('./shutdown');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    handlers = {};
    shutdown = require('./shutdown');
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

  function setUp(limitMs: number, pending: () => number) {
    const atSignal = jest.fn().mockResolvedValue(undefined);
    const final = jest.fn().mockResolvedValue(undefined);
    shutdown.beforeExit(final);
    shutdown.drainBeforeExit({ limitMs, atSignal, pending: async () => pending() });
    return { atSignal, final };
  }
  const at = (ms: number) => jest.advanceTimersByTimeAsync(ms);

  it.each([
    [undefined, 0],
    ['', 0],
    ['0', 0],
    ['-5', 0],
    ['2.5', 0],
    ['abc', 0],
    ['60', 60_000],
    [' 360 ', 360_000],
    ['999999999', 86_400_000],
  ])('SHUTDOWN_DRAIN_SECONDS=%s is %i ms', (value, ms) => {
    expect(shutdown.drainLimitMs(value)).toBe(ms);
  });

  it('gives back at the signal, waits for the answers, then runs the other tasks and exits', async () => {
    let pending = 1;
    const { atSignal, final } = setUp(60_000, () => pending);
    expect([shutdown.isStopping(), shutdown.isDraining()]).toEqual([false, false]);
    handlers.SIGTERM();
    expect([shutdown.isStopping(), shutdown.isDraining()]).toEqual([true, true]);
    await at(20_000);
    expect(atSignal).toHaveBeenCalledTimes(1);
    expect(final).not.toHaveBeenCalled();
    pending = 0;
    await at(1_000);
    expect(final).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[143]]);
  });

  it('waits 10 seconds also with nothing to wait for, and with a limit below that', async () => {
    setUp(2_000, () => 0);
    handlers.SIGTERM();
    await at(shutdown.MIN_DRAIN_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    await at(1_000);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('stops waiting at the limit, also when the count never answers', async () => {
    const atSignal = () => new Promise<void>(() => undefined);
    const final = jest.fn().mockResolvedValue(undefined);
    shutdown.beforeExit(final);
    shutdown.drainBeforeExit({ limitMs: 30_000, atSignal, pending: () => new Promise<number>(() => undefined) });
    handlers.SIGTERM();
    await at(29_999);
    expect(final).not.toHaveBeenCalled();
    await at(1);
    expect(final).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('a second signal changes nothing', async () => {
    const { atSignal } = setUp(30_000, () => 1);
    handlers.SIGTERM();
    await at(5_000);
    handlers.SIGTERM();
    handlers.SIGINT();
    await at(24_999);
    expect(exit).not.toHaveBeenCalled();
    await at(1);
    expect(atSignal).toHaveBeenCalledTimes(1);
    expect(exit.mock.calls).toEqual([[143]]);
  });
});

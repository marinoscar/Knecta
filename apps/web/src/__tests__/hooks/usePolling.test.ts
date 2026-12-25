import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { POLL_FAILING_AFTER, POLL_MAX_WAIT_MS, POLL_MS, usePolling, type PollingOptions } from '../../hooks/usePolling';

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const renderPolling = (refresh: () => void | Promise<void>, active = true) =>
  renderHook((props: { active: boolean }) => usePolling(refresh, props), {
    initialProps: { active },
  });

describe('usePolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every 3 seconds by default', () => {
    expect(POLL_MS).toBe(3000);
  });

  it('calls refresh once per interval while active', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    renderPolling(refresh);

    await advance(POLL_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    await advance(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('sets no timer and never calls refresh while inactive', async () => {
    const refresh = vi.fn();
    renderPolling(refresh, false);

    expect(vi.getTimerCount()).toBe(0);
    await advance(POLL_MS * 3);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops when active turns false', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderPolling(refresh);
    await advance(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    rerender({ active: false });

    expect(vi.getTimerCount()).toBe(0);
    await advance(POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stops on unmount', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { unmount } = renderPolling(refresh);
    await advance(POLL_MS);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
    await advance(POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not start a second refresh while one is pending', async () => {
    let settle: () => void = () => undefined;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    renderPolling(refresh);

    await advance(POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(POLL_MS * 5);
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => settle());
    await advance(POLL_MS - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not schedule again when a pending refresh settles after unmount', async () => {
    let settle: () => void = () => undefined;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const { unmount } = renderPolling(refresh);
    await advance(POLL_MS);

    unmount();
    await act(async () => settle());

    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps polling after a refresh rejects, after twice the wait', async () => {
    const refresh = vi.fn().mockRejectedValue(new Error('network down'));
    renderPolling(refresh);

    await advance(POLL_MS);
    await advance(POLL_MS * 2 - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(1);

    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

/** A call that stays open until the test answers it. */
const pending = () => {
  const open: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const fn = vi.fn(() => new Promise<void>((resolve, reject) => { open.push({ resolve, reject }); }));
  return { fn, open };
};

const renderWith = (fn: () => unknown, initialProps: PollingOptions = { active: true }) =>
  renderHook((options: PollingOptions) => usePolling(fn, options), { initialProps });

describe('usePolling after failures', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const down = () => Promise.reject(new Error('down'));

  it('doubles the wait after each failure, up to 15 seconds', async () => {
    const fn = vi.fn(down);
    renderWith(fn);
    await advance(POLL_MS);

    for (const [n, wait] of [6000, 12_000, POLL_MAX_WAIT_MS, POLL_MAX_WAIT_MS].entries()) {
      await advance(wait - 1);
      expect(fn).toHaveBeenCalledTimes(n + 1);
      await advance(1);
      expect(fn).toHaveBeenCalledTimes(n + 2);
    }
  });

  it('never waits less than an interval that is longer than 15 seconds', async () => {
    const fn = vi.fn(down);
    renderWith(fn, { active: true, intervalMs: 20_000 });
    await advance(20_000);
    await advance(19_999);
    expect(fn).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('goes back to the interval after a success', async () => {
    const fn = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    renderWith(fn);
    await advance(POLL_MS + 6000 + 12_000);
    expect(fn).toHaveBeenCalledTimes(3);

    await advance(POLL_MS);
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it(`says "failing" after ${POLL_FAILING_AFTER} failures in a row, and no longer after a success`, async () => {
    const fn = vi.fn(down);
    const { result } = renderWith(fn);
    const started = result.current.lastSuccessAt;
    expect(started).toEqual(expect.any(Number));

    await advance(POLL_MS);
    expect(result.current.failing).toBe(false);
    await advance(6000);
    expect(result.current.failing).toBe(false);
    await advance(12_000);
    expect(result.current).toEqual({ failing: true, lastSuccessAt: started });

    fn.mockImplementation(() => Promise.resolve() as Promise<never>);
    await advance(POLL_MAX_WAIT_MS);
    expect(result.current.failing).toBe(false);
    expect(result.current.lastSuccessAt).toBeGreaterThan(started as number);
  });

  it('does not count failures that a success separates', async () => {
    const fn = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(undefined);
    const { result } = renderWith(fn);
    const waits = [POLL_MS, 6000, 12_000, POLL_MS, 6000];
    for (const wait of waits) {
      await advance(wait);
      expect(result.current.failing).toBe(false);
    }
    expect(fn).toHaveBeenCalledTimes(waits.length);
  });

  it('clears "failing" when the work stops', async () => {
    const { result, rerender } = renderWith(vi.fn(down));
    await advance(POLL_MS + 6000 + 12_000);
    expect(result.current.failing).toBe(true);

    rerender({ active: false });

    expect(result.current).toEqual({ failing: false, lastSuccessAt: null });
  });

  it.each(['resolve', 'reject'] as const)('does not count an answer that arrives after stopping (%s)', async (answer) => {
    const { fn, open } = pending();
    const { result, rerender } = renderWith(fn);
    await advance(POLL_MS);
    await act(async () => open[0].reject(new Error('down')));
    await advance(6000);
    await act(async () => open[1].reject(new Error('down')));
    await advance(12_000);

    rerender({ active: false });
    await act(async () => (answer === 'resolve' ? open[2].resolve() : open[2].reject(new Error('down'))));
    expect(result.current).toEqual({ failing: false, lastSuccessAt: null });

    // A new round starts clean: the plain interval, and nothing counted.
    rerender({ active: true });
    await advance(POLL_MS);
    expect(fn).toHaveBeenCalledTimes(4);
    expect(result.current.failing).toBe(false);
  });
});

describe('usePolling in a hidden tab', () => {
  let hidden = false;
  const show = (visible: boolean) =>
    act(async () => {
      hidden = !visible;
      document.dispatchEvent(new Event('visibilitychange'));
    });

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  });

  afterEach(() => {
    delete (document as { hidden?: boolean }).hidden;
    vi.useRealTimers();
  });

  it('asks nothing while hidden, once at once on return, then at the interval', async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    renderWith(fn);
    await advance(POLL_MS);

    await show(false);
    await advance(POLL_MS * 20);
    expect(fn).toHaveBeenCalledTimes(1);

    await show(true);
    expect(fn).toHaveBeenCalledTimes(2);
    await advance(POLL_MS - 1);
    expect(fn).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('asks nothing when the work starts in a hidden tab', async () => {
    hidden = true;
    const fn = vi.fn().mockResolvedValue(undefined);
    renderWith(fn);
    await advance(POLL_MS * 3);
    expect(fn).not.toHaveBeenCalled();

    await show(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('plans nothing when a call settles in a hidden tab, and asks at once on return', async () => {
    const { fn, open } = pending();
    renderWith(fn);
    await advance(POLL_MS);
    await show(false);
    await act(async () => open[0].resolve());
    await advance(POLL_MS * 5);
    expect(fn).toHaveBeenCalledTimes(1);

    await show(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('asks at once after the call that is still in flight when the tab shows again', async () => {
    const { fn, open } = pending();
    renderWith(fn);
    await advance(POLL_MS);
    await show(false);
    await show(true);
    expect(fn).toHaveBeenCalledTimes(1); // never two at once

    await act(async () => open[0].resolve());
    await advance(0);

    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('asks nothing on return once stopped', async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderWith(fn);
    rerender({ active: false });
    await show(false);
    await show(true);
    await advance(POLL_MS * 3);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('usePolling when the interval changes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [15_000, 3000],
    [3000, 15_000],
  ])('replaces a wait of %i ms with %i ms', async (from, to) => {
    const fn = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderWith(fn, { active: true, intervalMs: from });

    rerender({ active: true, intervalMs: to });

    expect(vi.getTimerCount()).toBe(1);
    await advance(to - 1);
    expect(fn).not.toHaveBeenCalled();
    await advance(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('keeps one call in flight', async () => {
    const { fn, open } = pending();
    const { rerender } = renderWith(fn);
    await advance(POLL_MS);

    rerender({ active: true, intervalMs: 1000 });
    await advance(5000);
    expect(fn).toHaveBeenCalledTimes(1);

    await act(async () => open[0].resolve());
    await advance(1000);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

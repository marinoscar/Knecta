import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { ONTOLOGY_BUILD_POLL_MS, useOntologyBuildPolling } from '../../hooks/useOntologyBuildPolling';

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const renderPolling = (refresh: () => void | Promise<void>, active = true) =>
  renderHook((props: { active: boolean }) => useOntologyBuildPolling(props.active, refresh), {
    initialProps: { active },
  });

describe('useOntologyBuildPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every 3 seconds by default', () => {
    expect(ONTOLOGY_BUILD_POLL_MS).toBe(3000);
  });

  it('calls refresh once per interval while active', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    renderPolling(refresh);

    await advance(ONTOLOGY_BUILD_POLL_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(ONTOLOGY_BUILD_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    await advance(ONTOLOGY_BUILD_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('sets no timer and never calls refresh while inactive', async () => {
    const refresh = vi.fn();
    renderPolling(refresh, false);

    expect(vi.getTimerCount()).toBe(0);
    await advance(ONTOLOGY_BUILD_POLL_MS * 3);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops when active turns false', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderPolling(refresh);
    await advance(ONTOLOGY_BUILD_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    rerender({ active: false });

    expect(vi.getTimerCount()).toBe(0);
    await advance(ONTOLOGY_BUILD_POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stops on unmount', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { unmount } = renderPolling(refresh);
    await advance(ONTOLOGY_BUILD_POLL_MS);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
    await advance(ONTOLOGY_BUILD_POLL_MS * 3);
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

    await advance(ONTOLOGY_BUILD_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(ONTOLOGY_BUILD_POLL_MS * 5);
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => settle());
    await advance(ONTOLOGY_BUILD_POLL_MS - 1);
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
    await advance(ONTOLOGY_BUILD_POLL_MS);

    unmount();
    await act(async () => settle());

    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps polling after a refresh rejects', async () => {
    const refresh = vi.fn().mockRejectedValue(new Error('network down'));
    renderPolling(refresh);

    await advance(ONTOLOGY_BUILD_POLL_MS);
    await advance(ONTOLOGY_BUILD_POLL_MS);

    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

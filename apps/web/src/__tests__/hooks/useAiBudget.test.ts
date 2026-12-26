import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAiBudget } from '../../hooks/useAiBudget';
import { getMyBudget } from '../../services/aiUsage';
import { aiBudget } from '../helpers/aiBudget';

vi.mock('../../services/aiUsage', () => ({ getMyBudget: vi.fn() }));
const read = vi.mocked(getMyBudget);
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const RESET = '2026-12-26T00:00:00.000Z';
const none = () => aiBudget({ limit: null, source: 'none', used: 0, remaining: null, state: 'none', resetsAt: RESET });
const reached = () => aiBudget({ resetsAt: RESET });

describe('useAiBudget', () => {
  beforeEach(() => {
    read.mockReset();
    vi.useFakeTimers({ now: new Date('2026-12-25T21:46:00Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('reads once when the page opens and does not poll', async () => {
    read.mockResolvedValue(none());
    const { result } = renderHook(() => useAiBudget());
    await advance(0);
    expect(result.current.budget?.state).toBe('none');
    expect(result.current.reached).toBe(false);
    await advance(24 * 60 * 60 * 1000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads nothing while it is off', async () => {
    const { result } = renderHook(() => useAiBudget({ enabled: false }));
    act(() => result.current.refresh());
    await advance(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('is no budget when the read fails', async () => {
    read.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useAiBudget());
    await advance(0);
    expect(result.current).toMatchObject({ budget: null, reached: false });
  });

  it('reads again on refresh', async () => {
    read.mockResolvedValueOnce(none()).mockResolvedValue(reached());
    const { result } = renderHook(() => useAiBudget());
    await advance(0);
    act(() => result.current.refresh());
    await advance(0);
    expect(result.current.reached).toBe(true);
  });

  it('is reached at once after a refusal, also when the read after it fails', async () => {
    read.mockResolvedValueOnce(none()).mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useAiBudget());
    await advance(0);
    act(() => result.current.refused({ limit: 100, used: 120, resetsAt: RESET }));
    expect(result.current.reached).toBe(true);
    await advance(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.budget).toMatchObject({ limit: 100, used: 120, state: 'reached' });
  });

  it('reads once when the count starts again, and is open again', async () => {
    read.mockResolvedValueOnce(reached()).mockResolvedValue({ ...none(), resetsAt: '2026-12-27T00:00:00.000Z' });
    const { result } = renderHook(() => useAiBudget());
    await advance(0);
    expect(result.current.reached).toBe(true);
    await advance(2 * 60 * 60 * 1000 + 13 * 60 * 1000);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(62 * 1000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.reached).toBe(false);
  });

  it('waits a minute when the server still says reached after the reset', async () => {
    read.mockImplementation(async () => reached());
    renderHook(() => useAiBudget());
    await advance(0);
    await advance(2 * 60 * 60 * 1000 + 14 * 60 * 1000 + 1000);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(59_000);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(1000);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

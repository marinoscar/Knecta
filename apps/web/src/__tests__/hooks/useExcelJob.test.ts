/** The first read of the latest Excel job (#1463): a passing failure is asked again. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useExcelJob } from '../../components/excel/useExcelJob';
import { ApiError } from '../../services/api';
import { cancelExcelJob, getExcelJob, getLatestExcelJob, ontologyExcelRoutes, type ExcelJob } from '../../services/excelWorkbooks';

vi.mock('../../services/excelWorkbooks', async (actual) => ({
  ...(await actual<typeof import('../../services/excelWorkbooks')>()),
  getLatestExcelJob: vi.fn(),
  getExcelJob: vi.fn(),
  cancelExcelJob: vi.fn(),
}));

const latest = vi.mocked(getLatestExcelJob);
const byId = vi.mocked(getExcelJob);
const routes = ontologyExcelRoutes('o-x');

const job = (jobId: string, status = 'running') =>
  ({ jobId, kind: 'import', progress: { status }, report: null, file: null }) as unknown as ExcelJob;

const failure = (status: number) => new ApiError('failed', status);

const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const open = () => renderHook(() => useExcelJob(routes, 'import'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(cancelExcelJob).mockReset();
  latest.mockReset();
  byId.mockReset().mockImplementation(async (_routes, id) => job(id));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useExcelJob, first read', () => {
  it.each([
    ['a 500', failure(500)],
    ['a network error', new ApiError('offline', 0, undefined, undefined, 'network')],
    ['a 429', failure(429)],
  ])('is asked again after %s, and the running job is shown', async (_name, error) => {
    latest.mockRejectedValueOnce(error).mockResolvedValue(job('j1'));
    const { result } = open();
    await wait();
    expect(result.current.job).toBeNull();
    expect(result.current.failing).toBe(false);

    await wait(3000);
    expect(result.current.job?.jobId).toBe('j1');
    expect(result.current.live).toBe(true);
    expect(latest).toHaveBeenCalledTimes(2);

    // Answered: not asked again; the job itself is followed
    await wait(30_000);
    expect(latest).toHaveBeenCalledTimes(2);
    expect(byId).toHaveBeenCalledWith(routes, 'j1');
  });

  it('goes on asking, quietly, while it keeps failing', async () => {
    latest.mockRejectedValue(failure(503));
    const { result } = open();
    await wait();
    await wait(60_000);
    expect(latest.mock.calls.length).toBeGreaterThan(4);
    expect(result.current.failing).toBe(false);
  });

  it.each([404, 403])('is not asked again after a %i', async (status) => {
    latest.mockRejectedValue(failure(status));
    const { result } = open();
    await wait();
    await wait(30_000);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(result.current.job).toBeNull();
  });

  it('stops asking when the page closes', async () => {
    latest.mockRejectedValue(failure(500));
    const { unmount } = open();
    await wait();
    await wait(3000);
    expect(latest).toHaveBeenCalledTimes(2);
    unmount();
    await wait(60_000);
    expect(latest).toHaveBeenCalledTimes(2);
  });

  it('still finds the running job after a start that failed', async () => {
    let fail!: (err: unknown) => void;
    latest.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject))).mockResolvedValue(job('j1'));
    const { result } = open();
    await act(async () => {
      await expect(result.current.start(() => Promise.reject(failure(500)))).rejects.toThrow('failed');
    });
    // The first answer comes too late to count
    await act(async () => fail(failure(500)));

    await wait(3000);
    expect(result.current.job?.jobId).toBe('j1');
  });

  it('does not replace a started job with a late first answer', async () => {
    let answer!: (value: ExcelJob) => void;
    latest.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { result } = open();
    await act(async () => {
      await result.current.start(async () => ({ jobId: 'new', progress: job('new').progress }));
    });
    await act(async () => answer(job('old', 'completed')));
    await wait(30_000);
    expect(result.current.job?.jobId).toBe('new');
    expect(latest).toHaveBeenCalledTimes(1);
  });
});

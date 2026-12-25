import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDataImportRun } from '../../hooks/useDataImportRun';
import { POLL_MS } from '../../hooks/usePolling';
import { server } from '../mocks/server';
import { IMPORT_PROGRESS, buildDataImport, buildImportRun } from '../utils/importRuns';

// The page view of this hook is covered in data-imports/DataImportDetailPage.liveRun.test.tsx.

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const ended = buildImportRun({ id: 'run-0', status: 'failed', progress: IMPORT_PROGRESS.failed });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe('useDataImportRun', () => {
  it('shows a run that has ended without asking again', async () => {
    const onEnded = vi.fn();
    const { result } = renderHook(() => useDataImportRun({ onEnded }));
    act(() => result.current.follow(ended));
    await wait(POLL_MS);
    expect(result.current).toMatchObject({ run: { id: 'run-0' }, isLive: false });
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('never replaces the live run by one that ended before it', () => {
    const { result } = renderHook(() => useDataImportRun());
    act(() => result.current.follow(buildImportRun()));
    act(() => result.current.follow(ended));
    expect(result.current).toMatchObject({ run: { id: 'run-1' }, isLive: true });
  });

  it('stops when the run was deleted, and tells the page once', async () => {
    server.use(http.get('*/api/data-imports/runs/run-1', () => HttpResponse.json({ message: 'Not found' }, { status: 404 })));
    const onEnded = vi.fn();
    const { result } = renderHook(() => useDataImportRun({ onEnded }));
    act(() => result.current.follow(buildImportRun()));
    await wait(POLL_MS);
    await waitFor(() => expect(result.current).toMatchObject({ run: null, isLive: false }));
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it('follows the live run when the request to start got no answer', async () => {
    server.use(
      http.post('*/api/data-imports/runs', () => HttpResponse.error()),
      http.get('*/api/data-imports/import-1', () => HttpResponse.json({ data: buildDataImport({ status: 'importing', liveRun: buildImportRun() }) })),
    );
    const { result } = renderHook(() => useDataImportRun());
    await act(() => result.current.start('import-1'));
    expect(result.current).toMatchObject({ run: { id: 'run-1' }, isLive: true, isStarting: false });
  });

  it('rejects when the import may not start', async () => {
    server.use(http.post('*/api/data-imports/runs', () => HttpResponse.json({ message: 'This import has no file.' }, { status: 400 })));
    const { result } = renderHook(() => useDataImportRun());
    await act(() => expect(result.current.start('import-1')).rejects.toThrow('This import has no file.'));
    expect(result.current).toMatchObject({ run: null, isStarting: false });
  });

  it('shows how a run ended that was over before the cancel', async () => {
    server.use(
      http.post('*/api/data-imports/runs/run-1/cancel', () => HttpResponse.json({ code: 'IMPORT_RUN_NOT_LIVE', message: 'It has ended.' }, { status: 409 })),
      http.get('*/api/data-imports/runs/run-1', () => HttpResponse.json({ data: buildImportRun({ status: 'completed', progress: IMPORT_PROGRESS.completed }) })),
    );
    const { result } = renderHook(() => useDataImportRun());
    act(() => result.current.follow(buildImportRun()));
    await act(() => result.current.cancel());
    expect(result.current).toMatchObject({ run: { status: 'completed' }, isLive: false, cancelError: null });
  });
});

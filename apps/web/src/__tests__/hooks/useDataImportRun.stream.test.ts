import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { useDataImportRun } from '../../hooks/useDataImportRun';
import { api } from '../../services/api';
import type { DataImportRun } from '../../types';

// The stream of an import run goes through the same request helper (#815), and
// its end is not the end of the import (#818).

const RUN = '*/api/data-imports/runs/run-1';
const STREAM = `${RUN}/stream`;

function buildRun(overrides: Partial<DataImportRun> = {}): DataImportRun {
  return {
    id: 'run-1',
    importId: 'import-1',
    status: 'pending',
    currentPhase: null,
    progress: null,
    config: null,
    errorMessage: null,
    startedAt: null,
    completedAt: null,
    createdByUserId: 'user-1',
    createdAt: '2026-02-01T10:00:00Z',
    updatedAt: '2026-02-01T10:00:00Z',
    ...overrides,
  };
}

const converting = buildRun({ status: 'converting', progress: { phase: 'converting', tablesDone: 1, tablesTotal: 3, rowsDone: 40 } });

beforeEach(() => api.setAccessToken('old-token'));
afterEach(() => api.setAccessToken(null));

function follow() {
  const hook = renderHook(() => useDataImportRun());
  act(() => hook.result.current.follow(buildRun()));
  return hook.result;
}

describe('useDataImportRun stream', () => {
  it('refreshes the token on a 401 and opens the stream again', async () => {
    const tokens: (string | null)[] = [];
    server.use(
      http.post(STREAM, ({ request }) => {
        tokens.push(request.headers.get('Authorization'));
        return tokens.length === 1
          ? new HttpResponse(null, { status: 401 })
          : new HttpResponse('data: {"type":"run_complete","data":{}}\n');
      }),
      http.post('*/api/auth/refresh', () => HttpResponse.json({ data: { accessToken: 'fresh-token' } })),
      http.get(RUN, () => HttpResponse.json({ data: buildRun({ status: 'completed' }) })),
    );
    const result = follow();
    await waitFor(() => expect(result.current.isLive).toBe(false));
    expect(tokens).toEqual(['Bearer old-token', 'Bearer fresh-token']);
    expect(result.current.events.map((e) => e.type)).toEqual(['run_complete']);
    expect(result.current.run?.status).toBe('completed');
  });

  it.each([
    ['no connection', () => HttpResponse.error()],
    ['a proxy 504', () => new HttpResponse('<html></html>', { status: 504 })],
    [
      'a connection that drops mid-stream',
      () =>
        new HttpResponse(
          new ReadableStream({
            start: (controller) => controller.error(new TypeError('network error')),
          }),
        ),
    ],
    ['an end with no final event', () => new HttpResponse('data: {"type":"phase_start","data":{"phase":"parsing"}}\n')],
    ['a run that already executes', () => HttpResponse.json({ code: 'IMPORT_RUN_ALREADY_EXECUTING', message: 'x' }, { status: 409 })],
  ])('%s is not a failure: the run is still followed', async (_name, answer) => {
    server.use(
      http.post(STREAM, () => answer()),
      http.get(RUN, () => HttpResponse.json({ data: converting })),
    );
    const result = follow();
    await waitFor(() => expect(result.current.run?.status).toBe('converting'));
    expect(result.current.isLive).toBe(true);
    expect(result.current.run?.progress?.tablesDone).toBe(1);
    expect(result.current.startError).toBeNull();
  });

  it('says why when the server refuses to start a waiting run', async () => {
    server.use(
      http.post(STREAM, () => HttpResponse.json({ message: 'You may not start imports' }, { status: 403 })),
      http.get(RUN, () => HttpResponse.json({ data: buildRun() })),
    );
    const result = follow();
    await waitFor(() => expect(result.current.startError).toBe('You may not start imports'));
    expect(result.current.isLive).toBe(true);
  });
});

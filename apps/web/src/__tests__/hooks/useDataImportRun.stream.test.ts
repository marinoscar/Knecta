import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { useDataImportRun } from '../../hooks/useDataImportRun';
import { api } from '../../services/api';
import { NETWORK_ERROR_MESSAGE, UNAVAILABLE_ERROR_MESSAGE } from '../../services/http';

// The stream of an import run goes through the same request helper (#815).

const STREAM = '*/api/data-imports/runs/run-1/stream';

beforeEach(() => api.setAccessToken('old-token'));
afterEach(() => api.setAccessToken(null));

async function startStream() {
  const hook = renderHook(() => useDataImportRun());
  act(() => hook.result.current.startStream('run-1'));
  await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));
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
          : new HttpResponse('data: {"type":"progress","data":{"percentComplete":40,"message":"Leyendo"}}\n');
      }),
      http.post('*/api/auth/refresh', () => HttpResponse.json({ data: { accessToken: 'fresh-token' } })),
    );
    const result = await startStream();
    expect(tokens).toEqual(['Bearer old-token', 'Bearer fresh-token']);
    expect(result.current.progress?.percentComplete).toBe(40);
    expect(result.current.error).toBeNull();
  });

  it.each([
    ['no connection', () => HttpResponse.error(), NETWORK_ERROR_MESSAGE],
    ['a proxy 504', () => new HttpResponse('<html></html>', { status: 504 }), UNAVAILABLE_ERROR_MESSAGE],
    [
      'a connection that drops mid-stream',
      () =>
        new HttpResponse(
          new ReadableStream({
            start: (controller) => controller.error(new TypeError('network error')),
          }),
        ),
      NETWORK_ERROR_MESSAGE,
    ],
  ])('%s gives the plain sentence', async (_name, answer, message) => {
    server.use(http.post(STREAM, () => answer()));
    const result = await startStream();
    expect(result.current.error).toBe(message);
  });
});

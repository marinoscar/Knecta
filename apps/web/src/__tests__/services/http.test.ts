import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { api, ApiError, uploadDataImportFile } from '../../services/api';
import {
  GET_RETRY_DELAY_MS,
  NETWORK_ERROR_MESSAGE,
  REQUEST_ERROR_MESSAGE,
  REQUEST_TIMED_OUT_MESSAGE,
  UNAVAILABLE_ERROR_MESSAGE,
  UNREADABLE_ANSWER_MESSAGE,
  errorFromResponse,
  fetchWithSession,
  gotNoAnswer,
  isTemporaryFailure,
  readBody,
  send,
} from '../../services/http';

// What the person is told when a request fails (#815).

const failure = async (request: Promise<unknown>): Promise<ApiError> => {
  const err = await request.then(
    () => {
      throw new Error('expected the request to fail');
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
};

const proxyPage = (status: number) =>
  new HttpResponse('<html><body><h1>Bad Gateway</h1></body></html>', {
    status,
    headers: { 'Content-Type': 'text/html' },
  });

const unauthorized = () => HttpResponse.json({ message: 'Unauthorized' }, { status: 401 });
const newToken = () => HttpResponse.json({ data: { accessToken: 'fresh-token', expiresIn: 900 } });

beforeEach(() => api.setAccessToken(null));
afterEach(() => api.setAccessToken(null));

describe('error kinds', () => {
  it('a dropped connection is `network`', async () => {
    server.use(http.post('*/api/things', () => HttpResponse.error()));
    expect(await failure(api.post('/things', { a: 1 }))).toMatchObject({
      kind: 'network', status: 0, message: NETWORK_ERROR_MESSAGE,
    });
  });

  it('a request that ran out of time is `timeout`', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('signal timed out', 'TimeoutError'));
    try {
      expect(await failure(api.post('/things'))).toMatchObject({
        kind: 'timeout', status: 0, message: UNAVAILABLE_ERROR_MESSAGE,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([502, 503, 504])('the proxy page of a %i is `unavailable`', async (status) => {
    server.use(http.get('*/api/things', () => proxyPage(status)));
    expect(await failure(api.get('/things'))).toMatchObject({
      kind: 'unavailable', status, message: UNAVAILABLE_ERROR_MESSAGE,
    });
  });

  it.each([400, 409, 500, 503])('a %i with a JSON code keeps the message and code of the API', async (status) => {
    server.use(
      http.get('*/api/things', () =>
        HttpResponse.json({ code: 'SOME_CODE', message: 'The API says why', details: { n: 1 } }, { status }),
      ),
    );
    expect(await failure(api.get('/things'))).toMatchObject({
      kind: 'http', status, code: 'SOME_CODE', message: 'The API says why', details: { n: 1 },
    });
  });

  it('a request the API stopped says that nothing was changed, and is not the proxy giving up', async () => {
    server.use(
      http.post('*/api/things', () =>
        HttpResponse.json({ statusCode: 504, code: 'REQUEST_TIMED_OUT', message: 'The request took too long.' }, { status: 504 }),
      ),
    );
    const err = await failure(api.post('/things'));
    expect(err).toMatchObject({ kind: 'http', status: 504, code: 'REQUEST_TIMED_OUT', message: REQUEST_TIMED_OUT_MESSAGE });
    expect(REQUEST_TIMED_OUT_MESSAGE).toContain('Nothing was changed');
    expect(gotNoAnswer(err)).toBe(false);
  });

  it('an error answer that does not say why gets a plain sentence', async () => {
    server.use(http.get('*/api/things', () => new HttpResponse('boom', { status: 500 })));
    expect(await failure(api.get('/things'))).toMatchObject({ kind: 'http', status: 500, message: REQUEST_ERROR_MESSAGE });
  });

  it('a 2xx that is not JSON is `http`, without the parse error', async () => {
    server.use(http.get('*/api/things', () => new HttpResponse('<html>sign in to the wifi</html>', { status: 200 })));
    expect(await failure(api.get('/things'))).toMatchObject({ kind: 'http', status: 200, message: UNREADABLE_ANSWER_MESSAGE });
  });

  it('a body that breaks off is `network`, an abort stays an AbortError', async () => {
    expect(await failure(readBody(() => Promise.reject(new TypeError('network error'))))).toMatchObject({
      kind: 'network', message: NETWORK_ERROR_MESSAGE,
    });
    await expect(readBody(() => Promise.reject(new DOMException('Aborted', 'AbortError')))).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('tells an answer of the API from no answer, and what is worth trying again', async () => {
    const http404 = await errorFromResponse(new Response('', { status: 404 }));
    const http500 = await errorFromResponse(new Response('', { status: 500 }));
    const gateway = await errorFromResponse(new Response('', { status: 504 }));
    expect([http404, http500, gateway].map(gotNoAnswer)).toEqual([false, false, true]);
    expect([http404, http500, gateway].map(isTemporaryFailure)).toEqual([false, true, true]);
    expect(gotNoAnswer(new Error('x'))).toBe(true);
    expect(isTemporaryFailure(new Error('x'))).toBe(false);
  });
});

describe('sending again', () => {
  const offline = () => new TypeError('Failed to fetch');
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn().mockRejectedValue(offline());
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([{}, { method: 'GET' }])('a GET (%o) is sent once more after 500 ms, and only once', async (init) => {
    const result = failure(send('/api/things', init));
    await vi.advanceTimersByTimeAsync(GET_RETRY_DELAY_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await result).toMatchObject({ kind: 'network', message: NETWORK_ERROR_MESSAGE });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(GET_RETRY_DELAY_MS).toBe(500);
  });

  it('a GET that gets through the second time succeeds', async () => {
    fetchMock.mockReset().mockRejectedValueOnce(offline()).mockResolvedValue(new Response('ok'));
    const result = send('/api/things', { method: 'GET' });
    await vi.advanceTimersByTimeAsync(GET_RETRY_DELAY_MS);
    expect((await result).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([500, 502, 503, 504])('a GET answered with %i is not sent again', async (status) => {
    fetchMock.mockReset().mockResolvedValue(new Response('', { status }));
    expect((await send('/api/things', { method: 'GET' })).status).toBe(status);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('a %s is never sent again', async (method) => {
    const result = failure(send('/api/things', { method }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toMatchObject({ kind: 'network' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('an abort during the wait is an AbortError at once, and nothing more is sent', async () => {
    const controller = new AbortController();
    const result = send('/api/things', { method: 'GET', signal: controller.signal }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    // no timer is advanced: the wait ends with the abort
    const err = await result;
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['GET', 'POST'])('an abort during the fetch of a %s stays an AbortError and is not retried', async (method) => {
    fetchMock.mockReset().mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    const err = await send('/api/things', { method }).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('headers', () => {
  const seen: (string | null)[] = [];
  const record = ({ request }: { request: Request }) => {
    seen.push(request.headers.get('Content-Type'));
    return new HttpResponse(null, { status: 204 });
  };

  beforeEach(() => {
    seen.length = 0;
    server.use(http.all('*/api/things', record));
  });

  it('sends the JSON Content-Type only with a body', async () => {
    await api.post('/things');
    await api.put('/things');
    await api.patch('/things');
    await api.delete('/things');
    await api.get('/things');
    expect(seen).toEqual([null, null, null, null, null]);
    await api.post('/things', { a: 1 });
    expect(seen.at(-1)).toBe('application/json');
  });
});

describe('the 401 refresh', () => {
  it.each([401, 403])('a refresh refused with %i drops the token and the request is a 401', async (status) => {
    server.use(
      http.get('*/api/things', unauthorized),
      http.post('*/api/auth/refresh', () => new HttpResponse(null, { status })),
    );
    api.setAccessToken('old-token');
    expect(await failure(api.get('/things'))).toMatchObject({ kind: 'http', status: 401 });
    expect(api.getAccessToken()).toBeNull();
  });

  it.each([
    ['no connection', () => HttpResponse.error(), 'network', NETWORK_ERROR_MESSAGE],
    ['500', () => new HttpResponse(null, { status: 500 }), 'unavailable', UNAVAILABLE_ERROR_MESSAGE],
    ['a proxy 502', () => proxyPage(502), 'unavailable', UNAVAILABLE_ERROR_MESSAGE],
    ['429', () => HttpResponse.json({ message: 'slow down' }, { status: 429 }), 'unavailable', UNAVAILABLE_ERROR_MESSAGE],
  ])('a refresh that meets %s keeps the token', async (_name, answer, kind, message) => {
    let refreshes = 0;
    server.use(
      http.get('*/api/things', unauthorized),
      http.post('*/api/auth/refresh', () => {
        refreshes += 1;
        return answer();
      }),
    );
    api.setAccessToken('old-token');
    expect(await failure(api.get('/things'))).toMatchObject({ kind, message });
    expect(api.getAccessToken()).toBe('old-token');
    // a POST: never sent again
    expect(refreshes).toBe(1);
  });

  it('a refresh answered by a page that is not JSON keeps the token', async () => {
    api.setAccessToken('old-token');
    server.use(http.post('*/api/auth/refresh', () => proxyPage(200)));
    expect(await failure(api.refreshToken())).toMatchObject({ kind: 'unavailable', message: UNAVAILABLE_ERROR_MESSAGE });
    expect(api.getAccessToken()).toBe('old-token');
  });

  it('two requests with a 401 share one refresh', async () => {
    let refreshes = 0;
    server.use(
      http.get('*/api/things/:id', ({ request, params }) =>
        request.headers.get('Authorization') === 'Bearer fresh-token'
          ? HttpResponse.json({ data: params.id })
          : unauthorized(),
      ),
      http.post('*/api/auth/refresh', async () => {
        refreshes += 1;
        await delay(50);
        return newToken();
      }),
    );
    api.setAccessToken('old-token');
    await expect(Promise.all([api.get('/things/1'), api.get('/things/2')])).resolves.toEqual(['1', '2']);
    expect(refreshes).toBe(1);
  });

  it('a stream is opened again with the new token', async () => {
    const tokens: (string | null)[] = [];
    server.use(
      http.post('*/api/runs/r1/stream', ({ request }) => {
        tokens.push(request.headers.get('Authorization'));
        return tokens.length === 1 ? unauthorized() : new HttpResponse('data: {}\n\n');
      }),
      http.post('*/api/auth/refresh', newToken),
    );
    api.setAccessToken('old-token');
    const response = await fetchWithSession(api, '/runs/r1/stream', { method: 'POST' });
    expect(await response.text()).toBe('data: {}\n\n');
    expect(tokens).toEqual(['Bearer old-token', 'Bearer fresh-token']);
  });

  describe('upload', () => {
    const file = () => new File(['a,b\n1,2'], 'ventas.csv', { type: 'text/csv' });

    it('is sent again with the new token, as a form', async () => {
      const seen: { token: string | null; type: string | null }[] = [];
      server.use(
        http.post('*/api/data-imports/upload', ({ request }) => {
          seen.push({ token: request.headers.get('Authorization'), type: request.headers.get('Content-Type') });
          return seen.length === 1 ? unauthorized() : HttpResponse.json({ data: { id: 'imp-1' } });
        }),
        http.post('*/api/auth/refresh', newToken),
      );
      api.setAccessToken('old-token');
      await expect(uploadDataImportFile(file())).resolves.toEqual({ id: 'imp-1' });
      expect(seen.map((s) => s.token)).toEqual(['Bearer old-token', 'Bearer fresh-token']);
      expect(seen.every((s) => s.type?.startsWith('multipart/form-data'))).toBe(true);
    });

    it('tells how much was sent', async () => {
      server.use(http.post('*/api/data-imports/upload', () => HttpResponse.json({ data: { id: 'imp-1' } })));
      const seen: number[] = [];
      await uploadDataImportFile(file(), 'ventas', (percent) => seen.push(percent));
      expect(seen.at(-1)).toBe(100);
    });

    it.each([
      ['a dropped connection', () => HttpResponse.error(), 'network', NETWORK_ERROR_MESSAGE],
      ['a proxy 504', () => proxyPage(504), 'unavailable', UNAVAILABLE_ERROR_MESSAGE],
    ])('%s gives the same error as any request', async (_name, answer, kind, message) => {
      server.use(http.post('*/api/data-imports/upload', () => answer()));
      expect(await failure(uploadDataImportFile(file()))).toMatchObject({ kind, message });
    });
  });
});

// The diagnostics client (DIAG.6, #520): the owner's downloads (DIAG.3) and
// the administrator's list, row download and export (DIAG.4).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError } from '../../services/api';
import {
  DiagnosticsRateLimitError,
  downloadChatDiagnostics,
  downloadMessageDiagnostics,
  downloadOntologyMessageDiagnostics,
  exportOntologyDiagnostics,
  getOntologyDiagnostics,
} from '../../services/diagnostics';

const fetchMock = vi.fn();
const urlOf = (call = 0) => String(fetchMock.mock.calls[call][0]);
const pathOf = (call = 0) => urlOf(call).replace(/^.*?\/api\//, '/');
const paramsOf = (call = 0) => new URL(urlOf(call), 'http://localhost').searchParams;
const file = (headers: Record<string, string> = {}) => new Response('{"a":1}', { status: 200, headers });
const failure = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const list = () =>
  new Response(JSON.stringify({ data: { items: [], total: 0, page: 1, pageSize: 25, totalPages: 0 } }), { status: 200 });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => file());
  vi.stubGlobal('fetch', fetchMock);
  api.setAccessToken('secret-token-1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  api.setAccessToken(null);
});

describe('paths, query strings and fallback names', () => {
  it('downloads one answer of the owner', async () => {
    const result = await downloadMessageDiagnostics('c 1', 'm/1', 'json', 'shareable');
    expect(pathOf()).toBe('/data-agent/chats/c%201/messages/m%2F1/diagnostics?format=json&level=shareable');
    expect(result.filename).toBe('diagnostics-m/1-shareable.json');
  });

  it('downloads a whole chat', async () => {
    const result = await downloadChatDiagnostics('c1', 'jsonl', 'full');
    expect(pathOf()).toBe('/data-agent/chats/c1/diagnostics?format=jsonl&level=full');
    expect(result.filename).toBe('diagnostics-chat-c1-full.jsonl');
  });

  it('downloads one answer of an ontology', async () => {
    const result = await downloadOntologyMessageDiagnostics('o1', 'm1', 'md', 'full');
    expect(pathOf()).toBe('/ontologies/o1/diagnostics/m1?format=md&level=full');
    expect(result.filename).toBe('diagnostics-m1-full.md');
  });

  it('exports the filtered answers, leaving empty filters out', async () => {
    const result = await exportOntologyDiagnostics(
      'o1',
      { outcome: 'error', from: '', to: undefined, mode: undefined, signal: '' },
      'jsonl',
      'shareable',
    );
    expect(pathOf()).toBe('/ontologies/o1/diagnostics/export?outcome=error&format=jsonl&level=shareable');
    expect(result.filename).toBe('diagnostics-ontology-o1-shareable.jsonl');
  });

  it('lists with no query string when nothing is set', async () => {
    fetchMock.mockImplementation(async () => list());
    await getOntologyDiagnostics('o1');
    expect(pathOf()).toBe('/ontologies/o1/diagnostics');
  });

  it('lists with every filter and the page', async () => {
    fetchMock.mockImplementation(async () => list());
    await getOntologyDiagnostics('o1', {
      outcome: 'answer',
      mode: 'deep_research',
      rating: 'down',
      signal: 'slow_call',
      userId: 'u1',
      page: 2,
      pageSize: 50,
    });
    expect(Object.fromEntries(paramsOf())).toEqual({
      outcome: 'answer',
      mode: 'deep_research',
      rating: 'down',
      signal: 'slow_call',
      userId: 'u1',
      page: '2',
      pageSize: '50',
    });
  });

  it('never asks for more than 100 rows a page', async () => {
    fetchMock.mockImplementation(async () => list());
    await getOntologyDiagnostics('o1', { pageSize: 500 });
    expect(paramsOf().get('pageSize')).toBe('100');
  });
});

describe('the date range', () => {
  beforeEach(() => vi.stubEnv('TZ', 'America/Costa_Rica'));

  it('runs from the local start of the first day to the start of the day after the last', async () => {
    fetchMock.mockImplementation(async () => list());
    await getOntologyDiagnostics('o1', { from: '2026-12-01', to: '2026-12-01' });
    expect(paramsOf().get('from')).toBe('2026-12-01T06:00:00.000Z');
    expect(paramsOf().get('to')).toBe('2026-12-02T06:00:00.000Z');
  });

  it('crosses the end of a year, in the export too', async () => {
    await exportOntologyDiagnostics('o1', { to: '2026-12-31' }, 'md', 'full');
    expect(paramsOf().get('to')).toBe('2027-01-01T06:00:00.000Z');
    expect(paramsOf().has('from')).toBe(false);
  });

  it('leaves out a day that is not a date', async () => {
    await exportOntologyDiagnostics('o1', { from: 'nope', to: 'nope' }, 'md', 'full');
    expect(paramsOf().has('from')).toBe(false);
    expect(paramsOf().has('to')).toBe(false);
  });
});

describe('the response', () => {
  it('takes the file name from Content-Disposition and returns the body', async () => {
    fetchMock.mockImplementation(async () => file({ 'Content-Disposition': 'attachment; filename="answer-maria.json"' }));
    const result = await downloadMessageDiagnostics('c1', 'm1', 'json', 'shareable');
    expect(result.filename).toBe('answer-maria.json');
    expect(await result.blob.text()).toBe('{"a":1}');
    expect(result).toMatchObject({ truncated: false, count: null, total: null });
  });

  it('reads the truncation headers', async () => {
    fetchMock.mockImplementation(async () =>
      file({ 'X-Diagnostics-Truncated': 'true', 'X-Diagnostics-Count': '500', 'X-Diagnostics-Total': '812' }),
    );
    const result = await exportOntologyDiagnostics('o1', {}, 'jsonl', 'shareable');
    expect(result).toMatchObject({ truncated: true, count: 500, total: 812 });
  });

  it('counts a header that is not a number as absent', async () => {
    fetchMock.mockImplementation(async () => file({ 'X-Diagnostics-Truncated': 'false', 'X-Diagnostics-Count': 'many' }));
    const result = await exportOntologyDiagnostics('o1', {}, 'jsonl', 'shareable');
    expect(result).toMatchObject({ truncated: false, count: null });
  });
});

describe('failures', () => {
  const download = () => downloadMessageDiagnostics('c1', 'm1', 'json', 'shareable');

  it.each([
    ['30', 'Too many downloads. Try again in 30 seconds.', 30],
    ['1', 'Too many downloads. Try again in 1 second.', 1],
    ['1.2', 'Too many downloads. Try again in 2 seconds.', 2],
  ])('429 with Retry-After %s says how long to wait', async (header, message, seconds) => {
    fetchMock.mockImplementation(async () => failure(429, {}, { 'Retry-After': header }));
    const err = await download().catch((e) => e);
    expect(err).toBeInstanceOf(DiagnosticsRateLimitError);
    expect(err).toMatchObject({ message, status: 429, retryAfterSeconds: seconds });
  });

  it.each([{}, { 'Retry-After': 'Tue, 22 Dec 2026 10:00:00 GMT' }, { 'Retry-After': '0' }])(
    '429 without usable seconds (%o) still says what to do',
    async (headers) => {
      fetchMock.mockImplementation(async () => failure(429, {}, headers as Record<string, string>));
      const err = await download().catch((e) => e);
      expect(err.message).toBe('Too many downloads. Try again in a minute.');
      expect(err.retryAfterSeconds).toBeNull();
    },
  );

  it('404 says diagnostics are not available, whatever the body says', async () => {
    fetchMock.mockImplementation(async () => failure(404, { code: 'NOT_FOUND', message: 'Chat not found' }));
    const err = await download().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, message: 'Diagnostics are not available here.' });
  });

  it('keeps the message of another failure, or says that Knecta did not answer', async () => {
    fetchMock.mockImplementationOnce(async () => failure(403, { code: 'FORBIDDEN', message: 'Not allowed' }));
    await expect(download()).rejects.toMatchObject({ status: 403, message: 'Not allowed', code: 'FORBIDDEN' });
    fetchMock.mockImplementationOnce(async () => new Response('<html>', { status: 502 }));
    await expect(download()).rejects.toMatchObject({ status: 502, message: 'Knecta did not answer in time. It may still be working; try again in a moment.' });
  });
});

describe('the web token', () => {
  const refreshed = () => new Response(JSON.stringify({ data: { accessToken: 'secret-token-2' } }), { status: 200 });
  const download = () => downloadChatDiagnostics('c1', 'md', 'shareable');

  it('is sent as a bearer header with cookies, never in the URL', async () => {
    await download();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      credentials: 'include',
      headers: { Authorization: 'Bearer secret-token-1' },
    });
    expect(urlOf()).not.toContain('secret-token');
  });

  it('is left out when there is none', async () => {
    api.setAccessToken(null);
    await download();
    expect(fetchMock.mock.calls[0][1].headers).toEqual({});
  });

  it('is refreshed once on a 401 and the download retried with the new one', async () => {
    fetchMock
      .mockImplementationOnce(async () => failure(401))
      .mockImplementationOnce(async () => refreshed())
      .mockImplementationOnce(async () => file());
    await download();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(pathOf(1)).toBe('/auth/refresh');
    expect(fetchMock.mock.calls[2][1].headers).toEqual({ Authorization: 'Bearer secret-token-2' });
  });

  it('is not refreshed a second time, and never appears in the error', async () => {
    fetchMock
      .mockImplementationOnce(async () => failure(401))
      .mockImplementationOnce(async () => refreshed())
      .mockImplementationOnce(async () => failure(401, { message: 'Unauthorized' }));
    const err = await download().catch((e) => e);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(err).toMatchObject({ status: 401, message: 'Unauthorized' });
    expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain('secret-token');
  });

  it('gives up when the refresh fails', async () => {
    fetchMock.mockImplementationOnce(async () => failure(401)).mockImplementationOnce(async () => failure(401));
    const err = await download().catch((e) => e);
    expect(err.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(`${err.message} ${JSON.stringify(err)}`).not.toContain('secret-token');
  });
});

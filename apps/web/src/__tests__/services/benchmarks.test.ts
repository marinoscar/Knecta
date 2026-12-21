// The benchmark detail's service calls (issue #253): trials with filters, and
// the export download (an attachment, not the `{ data }` envelope).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError } from '../../services/api';
import { exportBenchmark, getBenchmarkTrials } from '../../services/benchmarks';

describe('benchmark detail services', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    api.setAccessToken('token-1');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    api.setAccessToken(null);
  });

  it('getBenchmarkTrials sends only the filters that are set', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { items: [], total: 0, page: 1, pageSize: 50, totalPages: 0 } }), { status: 200 }));
    await getBenchmarkTrials('b1', { page: 1, pageSize: 50, verdict: 'fail', arm: 'a2', category: undefined });
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/b1/trials?page=1&pageSize=50&verdict=fail&arm=a2')).toBe(true);
  });

  it('exportBenchmark returns the file and its name, with the web token', async () => {
    fetchMock.mockResolvedValue(
      new Response('arm,accuracy\n', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="benchmark-b1.csv"' } }),
    );
    const file = await exportBenchmark('b1', 'csv');
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/b1/export?format=csv')).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer token-1' });
    expect(file.filename).toBe('benchmark-b1.csv');
    expect(await file.blob.text()).toBe('arm,accuracy\n');
  });

  it('exportBenchmark turns a 429 into a readable error', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }), { status: 429 }));
    const err = await exportBenchmark('b1', 'json').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.message).toBe('Too many exports; try again in a minute');
  });
});

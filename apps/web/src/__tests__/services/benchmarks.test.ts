// The benchmark detail's service calls (issue #253): trials with filters, and
// the export download (an attachment, not the `{ data }` envelope).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError } from '../../services/api';
import { estimateGeneratedSemantics, exportBenchmark, generateSemantics, getBenchmarkTrials, removeGeneratedSemantics, restoreBenchmarkSuite, uninstallBenchmarkSuite } from '../../services/benchmarks';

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

describe('generated semantics services (BM.28, #295)', () => {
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

  const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

  it('generateSemantics posts regenerate only when asked', async () => {
    fetchMock.mockImplementation(async () => ok({ key: 'knecta-fixture', status: 'generating', reused: false }));
    await generateSemantics('knecta-fixture');
    await generateSemantics('knecta-fixture', { regenerate: true });
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/suites/knecta-fixture/generated')).toBe(true);
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({});
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ regenerate: true });
  });

  it('removeGeneratedSemantics sends DELETE', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { key: 'knecta-fixture', status: 'uninstalling', progress: null } }), { status: 202 }));
    expect(await removeGeneratedSemantics('knecta-fixture')).toMatchObject({ status: 'uninstalling' });
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });

  it('uninstallBenchmarkSuite sends DELETE and returns the uninstall that started (#829)', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { key: 'knecta-fixture', status: 'uninstalling', progress: null } }), { status: 202 }));
    expect(await uninstallBenchmarkSuite('knecta-fixture')).toMatchObject({ status: 'uninstalling' });
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/suites/knecta-fixture')).toBe(true);
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });

  it('restoreBenchmarkSuite sends removeGenerated only when asked (#829)', async () => {
    fetchMock.mockImplementation(async () => ok({ key: 'knecta-fixture', status: 'restoring', progress: null }));
    await restoreBenchmarkSuite('knecta-fixture');
    await restoreBenchmarkSuite('knecta-fixture', { removeGenerated: true });
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ removeGenerated: true });
  });

  it('estimateGeneratedSemantics asks for a one-arm generated estimate and returns its generation line', async () => {
    const generation = { cached: false, needsGeneration: true, usd: 0.4, known: true, basis: 'last_generation', lastCost: null, arms: ['arm-1'] };
    fetchMock.mockResolvedValue(ok({ trials: 1, generation }));
    expect(await estimateGeneratedSemantics('knecta-fixture')).toEqual(generation);
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/estimate')).toBe(true);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.suite).toBe('knecta-fixture');
    expect(body.arms).toEqual([expect.objectContaining({ mode: 'ontology', semantics: 'generated' })]);
  });
});

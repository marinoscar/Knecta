// The export download of the AI usage client (AIU.9, #996).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError } from '../../services/api';
import { downloadUsageExport } from '../../services/aiUsage';

const fetchMock = vi.fn();
const file = (headers: Record<string, string> = {}) => new Response('day,person', { status: 200, headers });
const download = () => downloadUsageExport({ from: '2026-12-01', to: '2026-12-25', userId: 'u-6' }, 'daily', 'csv');

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => file());
  vi.stubGlobal('fetch', fetchMock);
  api.setAccessToken('secret-token-1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  api.setAccessToken(null);
});

describe('downloadUsageExport', () => {
  it('asks with the filters, the detail and the format, and names the file itself without a header', async () => {
    const result = await download();
    expect(String(fetchMock.mock.calls[0][0])).toContain('/ai-usage/export?from=2026-12-01&to=2026-12-25&userId=u-6&detail=daily&format=csv');
    expect(result).toMatchObject({ filename: 'knecta-ai-usage-daily.csv', truncated: false, count: null, total: null });
  });

  it('takes the file name from Content-Disposition and returns the body', async () => {
    fetchMock.mockImplementation(async () => file({ 'Content-Disposition': 'attachment; filename="usage-paola.csv"' }));
    const result = await download();
    expect(result.filename).toBe('usage-paola.csv');
    expect(await result.blob.text()).toBe('day,person');
  });

  it('reads the truncation headers', async () => {
    fetchMock.mockImplementation(async () =>
      file({ 'X-AI-Usage-Truncated': 'true', 'X-AI-Usage-Count': '100000', 'X-AI-Usage-Total': '240113' }),
    );
    expect(await download()).toMatchObject({ truncated: true, count: 100_000, total: 240_113 });
  });

  it('rejects a 429 with the sentence of the API', async () => {
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' }), { status: 429 }),
    );
    const err = await download().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 429, code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' });
  });
});

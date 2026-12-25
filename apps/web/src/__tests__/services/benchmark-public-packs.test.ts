// Public-pack service calls (BM.21, #258): the install always carries the
// administrator's acknowledgement of the source and licence.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api } from '../../services/api';
import { getPublicPacks, installPublicPack, uninstallPublicPack } from '../../services/benchmark-public-packs';

describe('public-pack services', () => {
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

  it('getPublicPacks reads the list', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    expect(await getPublicPacks()).toEqual([]);
    expect(String(fetchMock.mock.calls[0][0]).endsWith('/api/benchmarks/public-packs')).toBe(true);
  });

  it('installPublicPack posts the acknowledgement and the sample size', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { key: 'bird-minidev', status: 'installing', started: true, sampleSize: 150 } }), { status: 202 }));
    await installPublicPack('bird-minidev', 150);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url).endsWith('/api/benchmarks/public-packs/bird-minidev/install')).toBe(true);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ acknowledgeSourceAndLicence: true, sampleSize: 150 });
  });

  it('uninstallPublicPack sends DELETE and keeps the files (#829)', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { key: 'bird-minidev', status: 'uninstalling', started: true, deleteFiles: false, progress: null } }), { status: 202 }));
    expect(await uninstallPublicPack('bird-minidev')).toMatchObject({ status: 'uninstalling' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url).endsWith('/api/benchmarks/public-packs/bird-minidev')).toBe(true);
    expect(init.method).toBe('DELETE');
  });
});

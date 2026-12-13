import { FakeFetchTransport } from '../../../test/helpers/fake-fetch-transport';
import { SafeFetchError, cacheLifetimeMs, safeFetch, safeFetchJson } from './safe-fetch';

const URL_A = 'https://client.example/meta.json';

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SafeFetchError);
    return (error as SafeFetchError).code;
  }
  throw new Error('expected a SafeFetchError');
}

describe('safeFetch (SSRF rules)', () => {
  let t: FakeFetchTransport;
  beforeEach(() => {
    t = new FakeFetchTransport();
  });

  it('fetches a public https document', async () => {
    t.json(URL_A, { ok: true });
    const res = await safeFetchJson(URL_A, t);
    expect(res.json).toEqual({ ok: true });
    expect(t.requests).toEqual([{ url: URL_A, address: '93.184.216.34' }]);
  });

  it('refuses http, credentials and localhost before any network access', async () => {
    expect(await errorCode(safeFetch('http://client.example/meta.json', t))).toBe('not_https');
    expect(await errorCode(safeFetch('https://user:pw@client.example/x', t))).toBe('invalid_url');
    expect(await errorCode(safeFetch('https://localhost/x', t))).toBe('blocked_address');
    expect(await errorCode(safeFetch('not a url', t))).toBe('invalid_url');
    expect(t.lookups).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it.each(['127.0.0.1', '10.1.2.3', '192.168.0.10', '169.254.169.254', '::1', 'fd00::1', 'fe80::1'])(
    'refuses a host that resolves to %s (after DNS, before connecting)',
    async (address) => {
      t.resolve('client.example', address).json(URL_A, { ok: true });
      expect(await errorCode(safeFetch(URL_A, t))).toBe('blocked_address');
      expect(t.requests).toEqual([]);
    },
  );

  it('refuses when any of several addresses is private', async () => {
    t.resolve('client.example', '93.184.216.34', '10.0.0.1').json(URL_A, {});
    expect(await errorCode(safeFetch(URL_A, t))).toBe('blocked_address');
  });

  it('refuses IP literals in private ranges', async () => {
    expect(await errorCode(safeFetch('https://127.0.0.1/x', t))).toBe('blocked_address');
    expect(await errorCode(safeFetch('https://[::1]/x', t))).toBe('blocked_address');
    expect(t.requests).toEqual([]);
  });

  it('re-checks every redirect hop', async () => {
    t.route(URL_A, { status: 302, headers: { location: 'https://internal.example/meta.json' } })
      .resolve('internal.example', '10.0.0.7')
      .json('https://internal.example/meta.json', {});
    expect(await errorCode(safeFetch(URL_A, t))).toBe('blocked_address');
    expect(t.requests.map((r) => r.url)).toEqual([URL_A]);
  });

  it('refuses a redirect to http', async () => {
    t.route(URL_A, { status: 301, headers: { location: 'http://client.example/meta.json' } });
    expect(await errorCode(safeFetch(URL_A, t))).toBe('not_https');
  });

  it('follows at most 3 redirects', async () => {
    const hop = (n: number) => `https://client.example/hop${n}`;
    t.route(URL_A, { status: 302, headers: { location: hop(1) } })
      .route(hop(1), { status: 302, headers: { location: hop(2) } })
      .route(hop(2), { status: 302, headers: { location: hop(3) } })
      .json(hop(3), { hops: 3 });
    expect((await safeFetchJson(URL_A, t)).json).toEqual({ hops: 3 });

    t.route(hop(3), { status: 302, headers: { location: hop(4) } }).json(hop(4), {});
    expect(await errorCode(safeFetch(URL_A, t))).toBe('too_many_redirects');
  });

  it('caps the body at 64 KB (declared or streamed)', async () => {
    t.route(URL_A, { status: 200, headers: { 'content-length': String(70_000) }, body: 'x' });
    expect(await errorCode(safeFetch(URL_A, t))).toBe('too_large');
    t.route(URL_A, { status: 200, body: Buffer.alloc(64 * 1024 + 1, 0x20) });
    expect(await errorCode(safeFetch(URL_A, t))).toBe('too_large');
    t.route(URL_A, { status: 200, body: Buffer.alloc(64 * 1024, 0x20) });
    await expect(safeFetch(URL_A, t)).resolves.toBeDefined();
  });

  it('times out', async () => {
    t.route(URL_A, { hang: true });
    expect(await errorCode(safeFetch(URL_A, t, { timeoutMs: 50 }))).toBe('timeout');
  });

  it('reports unreachable hosts, HTTP errors, DNS failures and bad JSON', async () => {
    t.route(URL_A, { fail: true });
    expect(await errorCode(safeFetch(URL_A, t))).toBe('network_error');
    t.route(URL_A, { status: 404, body: 'no' });
    expect(await errorCode(safeFetch(URL_A, t))).toBe('http_error');
    t.resolve('client.example');
    expect(await errorCode(safeFetch(URL_A, t))).toBe('dns_failed');
    t.dns.clear();
    t.route(URL_A, { status: 200, body: 'not json' });
    expect(await errorCode(safeFetchJson(URL_A, t))).toBe('invalid_json');
    t.route(URL_A, { status: 200, body: '[1,2]' });
    expect(await errorCode(safeFetchJson(URL_A, t))).toBe('invalid_json');
  });
});

describe('cacheLifetimeMs', () => {
  const MIN = 5 * 60 * 1000;
  const MAX = 24 * 60 * 60 * 1000;

  it('uses max-age and s-maxage, minus Age, clamped to 5 min .. 24 h', () => {
    expect(cacheLifetimeMs({ 'cache-control': 'public, max-age=3600' }, MIN, MAX)).toBe(3600_000);
    expect(cacheLifetimeMs({ 'cache-control': 'max-age=3600, s-maxage=7200' }, MIN, MAX)).toBe(7200_000);
    expect(cacheLifetimeMs({ 'cache-control': 'max-age=3600', age: '600' }, MIN, MAX)).toBe(3000_000);
    expect(cacheLifetimeMs({ 'cache-control': 'max-age=60' }, MIN, MAX)).toBe(MIN);
    expect(cacheLifetimeMs({ 'cache-control': 'max-age=604800' }, MIN, MAX)).toBe(MAX);
  });

  it('no-store, no-cache or no header → the minimum; Expires is used', () => {
    expect(cacheLifetimeMs({ 'cache-control': 'no-store' }, MIN, MAX)).toBe(MIN);
    expect(cacheLifetimeMs({ 'cache-control': 'no-cache, max-age=9999' }, MIN, MAX)).toBe(MIN);
    expect(cacheLifetimeMs({}, MIN, MAX)).toBe(MIN);
    const now = Date.parse('2026-12-13T10:00:00Z');
    expect(cacheLifetimeMs({ expires: 'Sun, 13 Dec 2026 12:00:00 GMT' }, MIN, MAX, now)).toBe(2 * 3600_000);
  });
});

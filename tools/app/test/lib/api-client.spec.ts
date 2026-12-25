/** The headers `apiRequest` sends (#829): the API answers 400 to an empty body with a JSON content type. */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';

jest.unstable_mockModule('../../src/utils/config.js', () => ({ config: { apiUrl: 'http://api.test/api' } }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
  saveTokens: jest.fn(),
  isTokenExpired: () => false,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ refreshAccessToken: jest.fn() }));

const { apiRequest } = await import('../../src/lib/api-client.js');

const realFetch = globalThis.fetch;
const fetchMock = jest.fn<typeof fetch>();

/** What the last request puts on the wire. */
const sent = () => new Request(...(fetchMock.mock.calls.at(-1) as [string, RequestInit]));

describe('apiRequest headers', () => {
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response('{}'));
    globalThis.fetch = fetchMock;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('sends JSON as the content type of a body', async () => {
    await apiRequest('/allowlist', { method: 'POST', body: '{"email":"lucia@example.com"}' });
    expect(sent().url).toBe('http://api.test/api/allowlist');
    expect(sent().headers.get('content-type')).toBe('application/json');
    expect(sent().headers.get('authorization')).toBe('Bearer access');
  });

  it.each(['GET', 'POST', 'DELETE'])('sends no content type on a %s without a body', async (method) => {
    await apiRequest('/benchmarks/suites/knecta-fixture', { method });
    expect(sent().method).toBe(method);
    expect(sent().headers.has('content-type')).toBe(false);
    expect(sent().headers.get('authorization')).toBe('Bearer access');
  });

  it("keeps the caller's own headers, whatever their case or form", async () => {
    await apiRequest('/x', { method: 'POST', body: 'a: 1', headers: { 'content-type': 'application/yaml', 'If-Match': '3' } });
    expect(sent().headers.get('content-type')).toBe('application/yaml');
    expect(sent().headers.get('if-match')).toBe('3');

    await apiRequest('/x', { method: 'DELETE', headers: new Headers({ 'If-Match': '4' }) });
    expect(sent().headers.get('if-match')).toBe('4');
    expect(sent().headers.has('content-type')).toBe(false);
  });

  it('sends no token when none is required', async () => {
    await apiRequest('/health/live', { requireAuth: false });
    expect(sent().headers.has('authorization')).toBe(false);
  });
});

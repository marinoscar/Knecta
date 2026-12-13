import {
  isLoopbackRedirectUri,
  redirectUriMatches,
  findMatchingRedirectUri,
  redirectHost,
} from './redirect-uri.util';

describe('redirect-uri.util', () => {
  describe('redirectUriMatches', () => {
    it('matches identical non-loopback URIs only', () => {
      const r = 'https://claude.ai/api/mcp/auth_callback';
      expect(redirectUriMatches(r, r)).toBe(true);
      expect(redirectUriMatches(r, `${r}/`)).toBe(false);
      expect(redirectUriMatches(r, 'https://CLAUDE.ai/api/mcp/auth_callback')).toBe(false);
      expect(redirectUriMatches(r, 'https://claude.ai:443/api/mcp/auth_callback?x=1')).toBe(false);
      expect(redirectUriMatches(r, 'https://evil.claude.ai/api/mcp/auth_callback')).toBe(false);
    });

    it.each([
      ['http://127.0.0.1/callback', 'http://127.0.0.1:1234/callback'],
      ['http://127.0.0.1:9999/callback', 'http://127.0.0.1:1234/callback'],
      ['http://localhost/callback', 'http://localhost:33418/callback'],
      ['http://[::1]/cb', 'http://[::1]:8080/cb'],
    ])('loopback %s matches %s on any port', (registered, requested) => {
      expect(redirectUriMatches(registered, requested)).toBe(true);
    });

    it.each([
      ['http://127.0.0.1/callback', 'http://127.0.0.1:1234/other'],
      ['http://127.0.0.1/callback', 'http://localhost:1234/callback'],
      ['http://127.0.0.1/callback', 'https://127.0.0.1:1234/callback'],
      ['http://127.0.0.1/callback', 'http://127.0.0.1:1234/callback?x=1'],
      ['http://127.0.0.1/callback', 'http://127.0.0.1:1234/callback#frag'],
      ['http://127.0.0.1/callback', 'http://user:pw@127.0.0.1:1234/callback'],
      ['https://app.example/cb', 'http://127.0.0.1:1234/cb'],
      ['http://127.0.0.1/cb', 'not a url'],
    ])('loopback %s does not match %s', (registered, requested) => {
      expect(redirectUriMatches(registered, requested)).toBe(false);
    });

    it('empty values never match', () => {
      expect(redirectUriMatches('', '')).toBe(false);
      expect(findMatchingRedirectUri(['https://a.example/cb'], undefined)).toBe(false);
      expect(findMatchingRedirectUri([], 'https://a.example/cb')).toBe(false);
    });
  });

  it('isLoopbackRedirectUri', () => {
    expect(isLoopbackRedirectUri('http://localhost:1/x')).toBe(true);
    expect(isLoopbackRedirectUri('https://localhost:1/x')).toBe(false);
    expect(isLoopbackRedirectUri('http://10.0.0.1/x')).toBe(false);
  });

  it('redirectHost', () => {
    expect(redirectHost('https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai');
    expect(redirectHost('http://127.0.0.1:5000/cb')).toBe('127.0.0.1:5000');
  });
});

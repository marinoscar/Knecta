import Fastify from 'fastify';
import cors from '@fastify/cors';
import {
  buildCorsOptions,
  corsOptionsFor,
  corsPolicyFor,
  resolveDefaultCorsOrigin,
} from './oauth-cors';

describe('oauth-cors', () => {
  it('classifies paths', () => {
    expect(corsPolicyFor('/api/oauth/.well-known/oauth-authorization-server')).toBe('discovery');
    expect(corsPolicyFor('/api/oauth/.well-known/oauth-protected-resource/api/data-agent/mcp')).toBe('discovery');
    expect(corsPolicyFor('/api/oauth/token')).toBe('oauth_post');
    expect(corsPolicyFor('/api/oauth/token?x=1')).toBe('oauth_post');
    expect(corsPolicyFor('/api/oauth/revoke')).toBe('oauth_post');
    expect(corsPolicyFor('/api/data-agent/mcp')).toBe('mcp');
    expect(corsPolicyFor('/api/oauth/requests/abc/decision')).toBe('default');
    expect(corsPolicyFor('/api/users')).toBe('default');
  });

  it('never allows credentials on the open endpoints', () => {
    for (const url of ['/api/oauth/token', '/api/oauth/.well-known/openid-configuration', '/api/data-agent/mcp']) {
      expect(corsOptionsFor(url)).toMatchObject({ origin: '*', credentials: false });
    }
    expect(corsOptionsFor('/api/users', 'https://app.example')).toEqual({
      origin: 'https://app.example',
      credentials: true,
    });
  });

  describe('with @fastify/cors', () => {
    const app = Fastify();
    beforeAll(async () => {
      await app.register(cors, buildCorsOptions('https://app.example') as any);
      app.get('/api/oauth/.well-known/oauth-authorization-server', async () => ({ ok: true }));
      app.post('/api/oauth/token', async () => ({ ok: true }));
      app.get('/api/users', async () => ({ ok: true }));
      await app.ready();
    });
    afterAll(() => app.close());

    it('discovery GET from any origin, no credentials', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/oauth/.well-known/oauth-authorization-server',
        headers: { origin: 'https://claude.ai' },
      });
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('token preflight allows POST from any origin', async () => {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/api/oauth/token',
        headers: {
          origin: 'https://claude.ai',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.headers['access-control-allow-methods']).toBe('POST');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('other routes keep the app origin policy', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { origin: 'https://evil.example' },
      });
      expect(res.headers['access-control-allow-origin']).toBe('https://app.example');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });
  });
});

/**
 * An explicit `undefined` argument takes the parameter's default, which reads
 * the environment (`.env.test` sets APP_URL), so "unset" means both variables
 * are removed for the duration of a test.
 */
function withoutCorsEnv() {
  const saved = { CORS_ORIGIN: process.env.CORS_ORIGIN, APP_URL: process.env.APP_URL };
  beforeEach(() => {
    delete process.env.CORS_ORIGIN;
    delete process.env.APP_URL;
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

describe('resolveDefaultCorsOrigin (#783)', () => {
  withoutCorsEnv();

  it('uses the local default when both are unset, without warnings', () => {
    expect(resolveDefaultCorsOrigin(undefined, undefined)).toEqual({
      origin: 'http://localhost:8319',
      warnings: [],
    });
  });

  it.each([
    ['https://app.example/', 'https://app.example'],
    ['https://app.example/some/path?x=1#y', 'https://app.example'],
    ['https://app.example:8443/base/', 'https://app.example:8443'],
    ['http://10.0.0.5:8319', 'http://10.0.0.5:8319'],
    ['  https://APP.example  ', 'https://app.example'],
    ['https://app.example:443', 'https://app.example'],
  ])('reduces APP_URL %j to the bare origin', (appUrl, origin) => {
    expect(resolveDefaultCorsOrigin(undefined, appUrl)).toEqual({ origin, warnings: [] });
  });

  it.each(['not a url', 'app.example', 'ftp://app.example', 'javascript:alert(1)'])(
    'allows nothing for an APP_URL that is not http(s): %j',
    (appUrl) => {
      const result = resolveDefaultCorsOrigin(undefined, appUrl);
      expect(result.origin).toBe(false);
      expect(result.warnings).toHaveLength(1);
    },
  );

  it('lets a single CORS_ORIGIN override APP_URL and strips its trailing slash', () => {
    expect(resolveDefaultCorsOrigin('https://ui.example/', 'https://app.example')).toEqual({
      origin: 'https://ui.example',
      warnings: [],
    });
  });

  it('turns a comma list into a de-duplicated array', () => {
    expect(
      resolveDefaultCorsOrigin(
        ' https://a.example , https://b.example,, https://a.example/ ,',
        'https://app.example',
      ),
    ).toEqual({ origin: ['https://a.example', 'https://b.example'], warnings: [] });
  });

  it('falls back to APP_URL for "*" alone, with warnings', () => {
    const result = resolveDefaultCorsOrigin('*', 'https://app.example');
    expect(result.origin).toBe('https://app.example');
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('"*"');
    expect(result.warnings[1]).toContain('falling back');
  });

  it('keeps the valid origin mixed with "*"', () => {
    const result = resolveDefaultCorsOrigin('*,https://ui.example', 'https://app.example');
    expect(result.origin).toBe('https://ui.example');
    expect(result.warnings).toHaveLength(1);
  });

  it.each(['garbage-entry', 'null', 'ftp://x'])('drops %j without echoing it', (entry) => {
    const result = resolveDefaultCorsOrigin(entry, 'https://app.example');
    expect(result.origin).toBe('https://app.example');
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.join(' | ')).not.toContain(entry === 'null' ? '"null"' : entry);
  });

  it('allows nothing for "*" with an unusable APP_URL', () => {
    expect(resolveDefaultCorsOrigin('*', 'nope').origin).toBe(false);
  });

  it('never yields true or a wildcard', () => {
    const corsOrigins = [
      undefined, '', ' ', ',', '*', '*,*', '*,https://a.example', 'garbage', 'null', 'ftp://x',
      'https://a.example/', 'https://a.example,https://b.example', 'https://*.example',
      'http://*', 'true',
    ];
    const appUrls = [undefined, '', 'https://app.example', 'nope', 'ftp://x', '*', 'https://*.example'];
    for (const corsOrigin of corsOrigins) {
      for (const appUrl of appUrls) {
        const { origin } = resolveDefaultCorsOrigin(corsOrigin, appUrl);
        expect(origin).not.toBe(true);
        // A `*` inside a host name is a literal string to the CORS plugin, not a
        // wildcard; the bare wildcard is what must never appear.
        for (const value of origin === false ? [] : [origin].flat()) expect(value).not.toBe('*');
      }
    }
  });
});

describe('corsOptionsFor and buildCorsOptions (#783)', () => {
  withoutCorsEnv();

  it('sends no credentials when the default origin is false', () => {
    expect(corsOptionsFor('/api/users', undefined, 'nope')).toEqual({ origin: false });
  });

  it.each([
    [undefined, undefined],
    ['*', 'nope'],
    ['https://ui.example', 'https://app.example'],
    ['https://a.example,https://b.example', undefined],
  ])('keeps the open endpoints open without credentials (CORS_ORIGIN %j, APP_URL %j)', (corsOrigin, appUrl) => {
    for (const url of [
      '/api/oauth/.well-known/oauth-authorization-server',
      '/api/oauth/token',
      '/api/oauth/revoke',
      '/api/oauth/register',
      '/api/data-agent/mcp',
    ]) {
      expect(corsOptionsFor(url, corsOrigin, appUrl)).toMatchObject({ origin: '*', credentials: false });
    }
  });

  it('warns once per problem at build time and not per request', () => {
    const warn = jest.fn();
    const options = buildCorsOptions('*,garbage', 'https://app.example', warn);
    const atBuild = warn.mock.calls.length;
    expect(atBuild).toBe(3); // "*", the unreadable entry, the fallback

    const callback = jest.fn();
    options.delegator({ url: '/api/users' }, callback);
    options.delegator({ url: '/api/users' }, callback);
    options.delegator({ url: '/api/oauth/token' }, callback);
    expect(warn).toHaveBeenCalledTimes(atBuild);
    expect(callback).toHaveBeenNthCalledWith(1, null, { origin: 'https://app.example', credentials: true });
  });

  it('does not warn for a valid configuration', () => {
    const warn = jest.fn();
    buildCorsOptions('https://a.example,https://b.example', 'https://app.example', warn);
    buildCorsOptions(undefined, undefined, warn);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('oauth-cors over HTTP (#783)', () => {
  withoutCorsEnv();

  async function appWith(corsOrigin: string | undefined, appUrl: string | undefined) {
    const app = Fastify();
    await app.register(cors, buildCorsOptions(corsOrigin, appUrl, () => {}) as any);
    app.get('/api/users', async () => ({ ok: true }));
    app.post('/api/data-agent/mcp', async () => ({ ok: true }));
    await app.ready();
    return app;
  }

  const get = (app: Awaited<ReturnType<typeof appWith>>, origin: string) =>
    app.inject({ method: 'GET', url: '/api/users', headers: { origin } });

  const preflight = (app: Awaited<ReturnType<typeof appWith>>, origin: string) =>
    app.inject({
      method: 'OPTIONS',
      url: '/api/users',
      headers: { origin, 'access-control-request-method': 'GET' },
    });

  it('regression: does not reflect a foreign origin when CORS_ORIGIN is unset', async () => {
    const app = await appWith(undefined, 'https://app.example');

    const foreign = await get(app, 'https://evil.example');
    expect(foreign.headers['access-control-allow-origin']).not.toBe('https://evil.example');
    expect(foreign.headers['access-control-allow-origin']).not.toBe('*');

    const foreignPreflight = await preflight(app, 'https://evil.example');
    expect(foreignPreflight.headers['access-control-allow-origin']).not.toBe('https://evil.example');

    const own = await get(app, 'https://app.example');
    expect(own.headers['access-control-allow-origin']).toBe('https://app.example');
    expect(own.headers['access-control-allow-credentials']).toBe('true');
    await app.close();
  });

  it('echoes only listed origins in list mode, on requests and preflights', async () => {
    const app = await appWith('https://a.example,https://b.example', 'https://app.example');

    for (const origin of ['https://a.example', 'https://b.example']) {
      for (const res of [await get(app, origin), await preflight(app, origin)]) {
        expect(res.headers['access-control-allow-origin']).toBe(origin);
        expect(res.headers['access-control-allow-credentials']).toBe('true');
      }
    }
    for (const res of [await get(app, 'https://app.example'), await preflight(app, 'https://evil.example')]) {
      // @fastify/cors still sends Allow-Credentials to an unlisted origin; without
      // Allow-Origin the browser refuses the response all the same.
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
    await app.close();
  });

  it('sends no access-control header for an unusable APP_URL and still serves the request', async () => {
    const app = await appWith(undefined, 'not-a-url');
    const res = await get(app, 'https://evil.example');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    await app.close();
  });

  it.each([undefined, '*'])('still allows an MCP preflight from another origin (CORS_ORIGIN %j)', async (value) => {
    const app = await appWith(value, 'https://app.example');
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/data-agent/mcp',
      headers: {
        origin: 'https://claude.ai',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'mcp-session-id, authorization',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-allow-headers']).toContain('Mcp-Session-Id');
    expect(res.headers['access-control-allow-headers']).toContain('Authorization');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    await app.close();
  });
});

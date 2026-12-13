import Fastify from 'fastify';
import cors from '@fastify/cors';
import { buildCorsOptions, corsOptionsFor, corsPolicyFor } from './oauth-cors';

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

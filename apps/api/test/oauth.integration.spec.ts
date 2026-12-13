import request from 'supertest';
import { createHash, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockTestUser,
  createMockInactiveUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';
import { installOAuthStore, OAuthStore } from './helpers/oauth-store.helper';
import { hashClientSecret } from '../src/oauth/client-secret.util';
import { hashRefreshToken } from '../src/oauth/oauth-tokens.service';
import { OAUTH_GRANT_REVOKED_EVENT } from '../src/oauth/oauth-events';

/**
 * OAuth 2.1 authorization server for MCP hosted clients
 * (#93 discovery, #94 client registry, #95 consent, #96 tokens).
 */
describe('OAuth 2.1 Integration', () => {
  let context: TestContext;
  let appUrl: string;
  let mcpResource: string;
  let store: OAuthStore;

  const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
  const CLIENT_ID = 'kn_testclient000000000000';

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    appUrl = context.module.get(ConfigService).get<string>('appUrl')!.replace(/\/+$/, '');
    mcpResource = `${appUrl}/api/data-agent/mcp`;
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    store = installOAuthStore(context.prismaMock);
  });

  // ==========================================================================
  // Helpers
  // ==========================================================================

  const http = () => request(context.app.getHttpServer());

  function pkce() {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    return { codeVerifier, codeChallenge };
  }

  function addClient(overrides: Record<string, unknown> = {}) {
    return store.addClient({ clientId: CLIENT_ID, redirectUris: [REDIRECT], ...overrides });
  }

  function authorizeQuery(challenge: string, overrides: Record<string, string | undefined> = {}) {
    const q: Record<string, string | undefined> = {
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'ontologies:read data_agent:read',
      state: 'st-123',
      resource: mcpResource,
      ...overrides,
    };
    return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined));
  }

  function setMcpSettings(mcp: Record<string, unknown>) {
    context.prismaMock.systemSettings.findUnique.mockResolvedValue({
      id: 'settings-id',
      key: 'global',
      value: { ui: { allowUserThemeOverride: true }, features: {}, mcp },
      version: 1,
      updatedByUserId: null,
      updatedAt: new Date(),
    });
  }

  async function startAuthorization(challenge: string, overrides: Record<string, string | undefined> = {}) {
    const res = await http().get('/api/oauth/authorize').query(authorizeQuery(challenge, overrides)).redirects(0);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(`${appUrl}/oauth/consent`);
    return location.searchParams.get('request')!;
  }

  async function approve(user: TestUser, requestId: string, scopes?: string[]) {
    const res = await http()
      .post(`/api/oauth/requests/${requestId}/decision`)
      .set(authHeader(user.accessToken))
      .send(scopes ? { approve: true, scopes } : { approve: true })
      .expect(200);
    return new URL(res.body.data.redirectTo);
  }

  /** authorize → consent → code → token. */
  async function connect(user: TestUser, scope = 'ontologies:read data_agent:read', approvedScopes?: string[]) {
    const { codeVerifier, codeChallenge } = pkce();
    const requestId = await startAuthorization(codeChallenge, { scope });
    const redirect = await approve(user, requestId, approvedScopes);
    const code = redirect.searchParams.get('code')!;
    const res = await http()
      .post('/api/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        resource: mcpResource,
      })
      .expect(200);
    return res.body as { access_token: string; refresh_token: string; scope: string; expires_in: number };
  }

  // ==========================================================================
  // #93 Discovery
  // ==========================================================================

  describe('discovery (#93)', () => {
    // nginx maps /.well-known/* to /api/oauth/.well-known/*
    const prmPaths = [
      '/api/oauth/.well-known/oauth-protected-resource/api/data-agent/mcp',
      '/api/oauth/.well-known/oauth-protected-resource',
      '/api/oauth/.well-known/protected-resource',
    ];
    const asPaths = [
      '/api/oauth/.well-known/oauth-authorization-server',
      '/api/oauth/.well-known/openid-configuration',
      '/api/oauth/.well-known/authorization-server',
    ];

    it.each(prmPaths)('%s returns protected resource metadata (raw JSON)', async (path) => {
      const res = await http().get(path).expect(200);
      expect(res.body).toEqual({
        resource: mcpResource,
        authorization_servers: [appUrl],
        scopes_supported: ['ontologies:read', 'data_agent:read', 'data_agent:write'],
        bearer_methods_supported: ['header'],
        resource_name: 'Knecta',
      });
    });

    it.each(asPaths)('%s returns authorization server metadata (raw JSON)', async (path) => {
      const res = await http().get(path).expect(200);
      expect(res.body.data).toBeUndefined();
      expect(res.body.issuer).toBe(appUrl);
      expect(res.body.authorization_endpoint).toBe(`${appUrl}/api/oauth/authorize`);
      expect(res.body.token_endpoint).toBe(`${appUrl}/api/oauth/token`);
      expect(res.body.revocation_endpoint).toBe(`${appUrl}/api/oauth/revoke`);
      expect(res.body.response_types_supported).toEqual(['code']);
      expect(res.body.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
      expect(res.body.code_challenge_methods_supported).toEqual(['S256']);
      expect(res.body.scopes_supported).toEqual(['ontologies:read', 'data_agent:read', 'data_agent:write']);
      expect(res.body.token_endpoint_auth_methods_supported).toEqual(
        expect.arrayContaining(['none', 'client_secret_post', 'client_secret_basic']),
      );
      expect(res.body.authorization_response_iss_parameter_supported).toBe(true);
      // Defaults (MCP.5): both registration paths on; switches are covered in
      // oauth-registration.integration.spec.ts
      expect(res.body.client_id_metadata_document_supported).toBe(true);
      expect(res.body.registration_endpoint).toBe(`${appUrl}/api/oauth/register`);
      expect(res.body.token_endpoint_auth_methods_supported).toContain('private_key_jwt');
      // No OIDC scopes advertised
      expect(res.body.scopes_supported).not.toContain('openid');
    });

    it('builds every URL from APP_URL without a trailing slash', async () => {
      const res = await http().get('/api/oauth/.well-known/oauth-authorization-server').expect(200);
      for (const key of ['issuer', 'authorization_endpoint', 'token_endpoint', 'revocation_endpoint']) {
        expect(res.body[key]).not.toMatch(/\/\/api|\/$/);
        expect(res.body[key].startsWith(appUrl)).toBe(true);
      }
    });
  });

  // ==========================================================================
  // #94 Client registry and return addresses
  // ==========================================================================

  describe('GET /api/oauth/authorize: client and return address (#94)', () => {
    it('unknown client_id → error page, never the client', async () => {
      const { codeChallenge } = pkce();
      const res = await http().get('/api/oauth/authorize').query(authorizeQuery(codeChallenge)).redirects(0);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_client`);
      expect(store.pending.size).toBe(0);
    });

    it('disabled client → error page', async () => {
      addClient({ disabledAt: new Date() });
      const { codeChallenge } = pkce();
      const res = await http().get('/api/oauth/authorize').query(authorizeQuery(codeChallenge)).redirects(0);
      expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_client`);
    });

    it('unregistered redirect_uri → error page, no redirect to it', async () => {
      addClient();
      const { codeChallenge } = pkce();
      const res = await http()
        .get('/api/oauth/authorize')
        .query(authorizeQuery(codeChallenge, { redirect_uri: 'https://evil.example/cb' }))
        .redirects(0);
      expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_redirect_uri`);
      expect(res.headers.location).not.toContain('evil.example');
    });

    it('redirect_uri must match exactly (no prefix or extra path)', async () => {
      addClient();
      const { codeChallenge } = pkce();
      const res = await http()
        .get('/api/oauth/authorize')
        .query(authorizeQuery(codeChallenge, { redirect_uri: `${REDIRECT}/extra` }))
        .redirects(0);
      expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_redirect_uri`);
    });

    it('missing client_id or redirect_uri → error page', async () => {
      addClient();
      const { codeChallenge } = pkce();
      const a = await http().get('/api/oauth/authorize').query(authorizeQuery(codeChallenge, { client_id: undefined })).redirects(0);
      expect(a.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_client`);
      const b = await http().get('/api/oauth/authorize').query(authorizeQuery(codeChallenge, { redirect_uri: undefined })).redirects(0);
      expect(b.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_redirect_uri`);
    });

    it('MCP disabled → error page', async () => {
      addClient();
      setMcpSettings({ enabled: false });
      const { codeChallenge } = pkce();
      const res = await http().get('/api/oauth/authorize').query(authorizeQuery(codeChallenge)).redirects(0);
      expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=mcp_disabled`);
    });

    describe('loopback return addresses (RFC 8252)', () => {
      it.each([
        ['http://127.0.0.1/callback', 'http://127.0.0.1:53682/callback'],
        ['http://localhost:3000/callback', 'http://localhost:8123/callback'],
      ])('registered %s matches %s (any port)', async (registered, requested) => {
        addClient({ redirectUris: [registered] });
        const { codeChallenge } = pkce();
        const res = await http()
          .get('/api/oauth/authorize')
          .query(authorizeQuery(codeChallenge, { redirect_uri: requested }))
          .redirects(0);
        expect(res.headers.location.startsWith(`${appUrl}/oauth/consent?request=`)).toBe(true);
      });

      it.each([
        ['http://127.0.0.1/callback', 'http://127.0.0.1:5000/other'],
        ['http://127.0.0.1/callback', 'http://localhost:5000/callback'],
        ['http://127.0.0.1/callback', 'https://127.0.0.1:5000/callback'],
        ['https://claude.ai/api/mcp/auth_callback', 'https://claude.ai:8443/api/mcp/auth_callback'],
      ])('registered %s does not match %s', async (registered, requested) => {
        addClient({ redirectUris: [registered] });
        const { codeChallenge } = pkce();
        const res = await http()
          .get('/api/oauth/authorize')
          .query(authorizeQuery(codeChallenge, { redirect_uri: requested }))
          .redirects(0);
        expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_redirect_uri`);
      });

      it('a non-loopback registration never gets the any-port rule', async () => {
        addClient({ redirectUris: ['https://app.example/cb'] });
        const { codeChallenge } = pkce();
        const res = await http()
          .get('/api/oauth/authorize')
          .query(authorizeQuery(codeChallenge, { redirect_uri: 'http://127.0.0.1:5000/cb' }))
          .redirects(0);
        expect(res.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_redirect_uri`);
      });
    });
  });

  describe('GET /api/oauth/authorize: request errors go to the client with state and iss (#94, RFC 9207)', () => {
    beforeEach(() => addClient());

    it.each([
      [{ response_type: 'token' }, 'invalid_request'],
      [{ code_challenge: undefined }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ scope: 'ontologies:read admin:everything' }, 'invalid_scope'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ])('%o → error=%s', async (override, error) => {
      const { codeChallenge } = pkce();
      const res = await http()
        .get('/api/oauth/authorize')
        .query(authorizeQuery(codeChallenge, override as any))
        .redirects(0);
      expect(res.status).toBe(302);
      const loc = new URL(res.headers.location);
      expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
      expect(loc.searchParams.get('error')).toBe(error);
      expect(loc.searchParams.get('error_description')).toBeTruthy();
      expect(loc.searchParams.get('state')).toBe('st-123');
      expect(loc.searchParams.get('iss')).toBe(appUrl);
      expect(loc.searchParams.get('code')).toBeNull();
    });
  });

  // ==========================================================================
  // #95 Pending authorization and consent
  // ==========================================================================

  describe('pending authorization and consent (#95)', () => {
    beforeEach(() => addClient());

    it('authorize stores a 10-minute pending request and redirects to /oauth/consent (no code issued)', async () => {
      const { codeChallenge } = pkce();
      const before = Date.now();
      const requestId = await startAuthorization(codeChallenge);
      const pending = store.pending.get(requestId);
      expect(pending).toBeDefined();
      expect(pending.scopes).toEqual(['ontologies:read', 'data_agent:read']);
      expect(pending.state).toBe('st-123');
      expect(pending.resource).toBe(mcpResource);
      const ttl = pending.expiresAt.getTime() - before;
      expect(ttl).toBeGreaterThan(9 * 60 * 1000);
      expect(ttl).toBeLessThanOrEqual(10 * 60 * 1000 + 1000);
      expect(store.codes.size).toBe(0);
    });

    it('no scope requested → all three; offline_access is ignored', async () => {
      const { codeChallenge } = pkce();
      const id1 = await startAuthorization(codeChallenge, { scope: undefined });
      expect(store.pending.get(id1).scopes).toEqual(['ontologies:read', 'data_agent:read', 'data_agent:write']);
      const id2 = await startAuthorization(codeChallenge, { scope: 'data_agent:write offline_access' });
      expect(store.pending.get(id2).scopes).toEqual(['data_agent:write']);
    });

    it('signed-out user: the consent API needs a sign-in (401), the request survives for after login', async () => {
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge);
      await http().get(`/api/oauth/requests/${requestId}`).expect(401);
      await http().post(`/api/oauth/requests/${requestId}/decision`).send({ approve: true }).expect(401);
      expect(store.pending.get(requestId).consumedAt).toBeNull();

      // After sign-in the same request is shown and approved.
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      await http().get(`/api/oauth/requests/${requestId}`).set(authHeader(user.accessToken)).expect(200);
      const redirect = await approve(user, requestId);
      expect(redirect.searchParams.get('code')).toBeTruthy();
    });

    it('GET /api/oauth/requests/:id describes the client, account and scopes', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor', email: 'ana@example.com' });
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge);

      const res = await http().get(`/api/oauth/requests/${requestId}`).set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data).toMatchObject({
        id: requestId,
        client: { name: 'Test AI App', clientId: CLIENT_ID, source: 'admin', redirectHost: 'claude.ai' },
        account: { email: 'ana@example.com' },
        scopes: [
          { scope: 'ontologies:read', label: 'See your ontologies and their datasets', previouslyGranted: false },
          { scope: 'data_agent:read', label: 'Read your Data Agent chats', previouslyGranted: false },
        ],
        coveredByExistingGrant: false,
      });
    });

    it('unknown, expired and consumed requests are 404', async () => {
      const user = await createMockTestUser(context);
      const { codeChallenge } = pkce();
      await http()
        .get('/api/oauth/requests/00000000-0000-4000-8000-000000000000')
        .set(authHeader(user.accessToken))
        .expect(404);

      const expiredId = await startAuthorization(codeChallenge);
      store.pending.get(expiredId).expiresAt = new Date(Date.now() - 1000);
      await http().get(`/api/oauth/requests/${expiredId}`).set(authHeader(user.accessToken)).expect(404);

      const usedId = await startAuthorization(codeChallenge);
      await approve(user, usedId);
      await http().get(`/api/oauth/requests/${usedId}`).set(authHeader(user.accessToken)).expect(404);
      // Single use: a second decision is refused
      await http()
        .post(`/api/oauth/requests/${usedId}/decision`)
        .set(authHeader(user.accessToken))
        .send({ approve: true })
        .expect(404);
    });

    it('Allow issues a 60 s single-use code bound to the grant, PKCE, return address and resource; redirect has state and iss', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge);
      const redirect = await approve(user, requestId);

      expect(`${redirect.origin}${redirect.pathname}`).toBe(REDIRECT);
      expect(redirect.searchParams.get('state')).toBe('st-123');
      expect(redirect.searchParams.get('iss')).toBe(appUrl);
      const code = store.codes.get(redirect.searchParams.get('code')!);
      expect(code).toMatchObject({
        userId: user.id,
        clientId: CLIENT_ID,
        redirectUri: REDIRECT,
        scope: 'ontologies:read data_agent:read',
        codeChallenge,
        codeChallengeMethod: 'S256',
        resource: mcpResource,
        used: false,
      });
      expect(code.grantId).toBeDefined();
      expect(code.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60 * 1000);

      const audit = context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data);
      expect(audit).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'oauth.grant_created', actorUserId: user.id })]),
      );
      // No code in any audit event
      expect(JSON.stringify(audit)).not.toContain(redirect.searchParams.get('code'));
    });

    it('Deny redirects with error=access_denied, state and iss; no grant, no code', async () => {
      const user = await createMockTestUser(context);
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge);
      const res = await http()
        .post(`/api/oauth/requests/${requestId}/decision`)
        .set(authHeader(user.accessToken))
        .send({ approve: false })
        .expect(200);
      const loc = new URL(res.body.data.redirectTo);
      expect(loc.searchParams.get('error')).toBe('access_denied');
      expect(loc.searchParams.get('state')).toBe('st-123');
      expect(loc.searchParams.get('iss')).toBe(appUrl);
      expect(loc.searchParams.get('code')).toBeNull();
      expect(store.grants.size).toBe(0);
      expect(store.codes.size).toBe(0);
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'oauth.consent_denied' }),
      });
    });

    it('only the scopes the person approved end up in the grant and the token', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      const tokens = await connect(user, 'ontologies:read data_agent:read data_agent:write', ['ontologies:read']);
      expect(tokens.scope).toBe('ontologies:read');
      const [grant] = [...store.grants.values()];
      expect(grant.scopes).toEqual(['ontologies:read']);
      const claims = context.module.get(JwtService).decode(tokens.access_token) as any;
      expect(claims.scope).toBe('ontologies:read');
    });

    it('a step-up approving only the extra scope issues a token with the full grant scopes', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      const first = await connect(user, 'ontologies:read');
      expect(first.scope).toBe('ontologies:read');

      // The client asks again for everything it needs; the person approves only the new scope.
      const stepped = await connect(user, 'ontologies:read data_agent:write', ['data_agent:write']);
      expect(stepped.scope).toBe('ontologies:read data_agent:write');
      const claims = context.module.get(JwtService).decode(stepped.access_token) as any;
      expect(claims.scope).toBe(stepped.scope);
      const [grant] = [...store.grants.values()];
      expect(grant.scopes).toEqual(['ontologies:read', 'data_agent:write']);

      // The refresh path issues the same scopes as the code exchange.
      const refreshed = await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: stepped.refresh_token, client_id: CLIENT_ID })
        .expect(200);
      expect(refreshed.body.scope).toBe(stepped.scope);
    });

    it('approved scopes must be a non-empty subset of the requested ones', async () => {
      const user = await createMockTestUser(context);
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge, { scope: 'ontologies:read' });
      for (const scopes of [[], ['data_agent:write']]) {
        await http()
          .post(`/api/oauth/requests/${requestId}/decision`)
          .set(authHeader(user.accessToken))
          .send({ approve: true, scopes })
          .expect(400);
      }
      expect(store.pending.get(requestId).consumedAt).toBeNull();
    });

    it('reconnecting with the same or fewer scopes is covered by the grant; more scopes show only the new ones (step-up)', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      await connect(user, 'ontologies:read data_agent:read');

      const { codeChallenge } = pkce();
      const same = await startAuthorization(codeChallenge, { scope: 'ontologies:read' });
      const sameView = await http().get(`/api/oauth/requests/${same}`).set(authHeader(user.accessToken)).expect(200);
      expect(sameView.body.data.coveredByExistingGrant).toBe(true);

      const more = await startAuthorization(codeChallenge, { scope: 'ontologies:read data_agent:read data_agent:write' });
      const moreView = await http().get(`/api/oauth/requests/${more}`).set(authHeader(user.accessToken)).expect(200);
      expect(moreView.body.data.coveredByExistingGrant).toBe(false);
      const newOnes = moreView.body.data.scopes.filter((s: any) => !s.previouslyGranted).map((s: any) => s.scope);
      expect(newOnes).toEqual(['data_agent:write']);

      await approve(user, more);
      const [grant] = [...store.grants.values()];
      expect(grant.scopes).toEqual(['ontologies:read', 'data_agent:read', 'data_agent:write']);
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'oauth.grant_step_up' }),
      });
    });

    it('CSRF: the consent API ignores cookies and needs the Bearer header', async () => {
      const user = await createMockTestUser(context);
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge);
      await http()
        .post(`/api/oauth/requests/${requestId}/decision`)
        .set('Cookie', `access_token=${user.accessToken}; refresh_token=whatever`)
        .set('Origin', 'https://evil.example')
        .send({ approve: true })
        .expect(401);
      expect(store.pending.get(requestId).consumedAt).toBeNull();
      expect(store.codes.size).toBe(0);
    });

    it('an MCP access token cannot drive the consent API', async () => {
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      const tokens = await connect(user);
      const { codeChallenge } = pkce();
      const requestId = await startAuthorization(codeChallenge, { scope: 'data_agent:write' });
      await http()
        .post(`/api/oauth/requests/${requestId}/decision`)
        .set(authHeader(tokens.access_token))
        .send({ approve: true })
        .expect(401);
    });
  });

  // ==========================================================================
  // Token endpoint: authorization_code (#93 form body, #94 re-checks, #96 tokens)
  // ==========================================================================

  describe('POST /api/oauth/token: authorization_code', () => {
    let user: TestUser;
    let codeVerifier: string;
    let code: string;

    beforeEach(async () => {
      addClient();
      user = await createMockTestUser(context, { roleName: 'contributor' });
      const p = pkce();
      codeVerifier = p.codeVerifier;
      const requestId = await startAuthorization(p.codeChallenge);
      code = (await approve(user, requestId)).searchParams.get('code')!;
    });

    const body = (over: Record<string, string | undefined> = {}) =>
      Object.fromEntries(
        Object.entries({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          redirect_uri: REDIRECT,
          client_id: CLIENT_ID,
          ...over,
        }).filter(([, v]) => v !== undefined),
      );

    it('accepts a form-encoded body and returns raw RFC 6749 JSON with no-store', async () => {
      const res = await http().post('/api/oauth/token').type('form').send(body()).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.data).toBeUndefined();
      expect(res.body).toEqual({
        access_token: expect.any(String),
        token_type: 'Bearer',
        expires_in: 900,
        refresh_token: expect.any(String),
        scope: 'ontologies:read data_agent:read',
      });
    });

    it('a JSON body is handled exactly like the form body', async () => {
      const res = await http().post('/api/oauth/token').send(body()).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(
        ['access_token', 'expires_in', 'refresh_token', 'scope', 'token_type'],
      );
    });

    it('the access token is an MCP token: aud, iss, token_use, scope, client_id, gid, 15 min', async () => {
      const res = await http().post('/api/oauth/token').type('form').send(body()).expect(200);
      const claims = context.module.get(JwtService).decode(res.body.access_token) as any;
      const [grant] = [...store.grants.values()];
      expect(claims).toMatchObject({
        sub: user.id,
        token_use: 'mcp',
        aud: mcpResource,
        iss: appUrl,
        scope: 'ontologies:read data_agent:read',
        client_id: CLIENT_ID,
        gid: grant.id,
      });
      expect(claims.exp - claims.iat).toBe(15 * 60);
      // Opaque refresh token, stored only as a sha256 hash
      expect(res.body.refresh_token.split('.').length).toBe(1);
      const stored = [...store.refreshTokens.values()];
      expect(stored).toHaveLength(1);
      expect(stored[0].tokenHash).toBe(hashRefreshToken(res.body.refresh_token));
      expect(stored[0].grantId).toBe(grant.id);
    });

    it('updates lastUsedAt on the client and the grant', async () => {
      await http().post('/api/oauth/token').type('form').send(body()).expect(200);
      expect([...store.clients.values()][0].lastUsedAt).toBeInstanceOf(Date);
      expect([...store.grants.values()][0].lastUsedAt).toBeInstanceOf(Date);
    });

    it.each([
      ['missing code_verifier', 400, 'invalid_request', { code_verifier: undefined }],
      ['unknown code', 400, 'invalid_grant', { code: 'nope' }],
      ['other redirect_uri', 400, 'invalid_grant', { redirect_uri: 'https://claude.ai/other' }],
      ['wrong verifier', 400, 'invalid_grant', { code_verifier: randomBytes(32).toString('base64url') }],
      ['other resource', 400, 'invalid_target', { resource: 'https://other.example/mcp' }],
      ['unknown client', 401, 'invalid_client', { client_id: 'someone-else' }],
      ['no client_id', 401, 'invalid_client', { client_id: undefined }],
    ])('%s → %i %s', async (_label, status, error, over) => {
      const res = await http().post('/api/oauth/token').type('form').send(body(over as any)).expect(status);
      expect(res.body).toEqual({ error, error_description: expect.any(String) });
    });

    it('a code issued to another client is invalid_grant for this client', async () => {
      store.addClient({ clientId: 'kn_other', redirectUris: [REDIRECT] });
      const res = await http().post('/api/oauth/token').type('form').send(body({ client_id: 'kn_other' })).expect(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    it('expired code → invalid_grant', async () => {
      store.codes.get(code).expiresAt = new Date(Date.now() - 1);
      const res = await http().post('/api/oauth/token').type('form').send(body()).expect(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    it('code reuse is refused and revokes the refresh tokens issued from the grant', async () => {
      const first = await http().post('/api/oauth/token').type('form').send(body()).expect(200);
      const second = await http().post('/api/oauth/token').type('form').send(body()).expect(400);
      expect(second.body.error).toBe('invalid_grant');
      const [rt] = [...store.refreshTokens.values()];
      expect(rt.revokedAt).toBeInstanceOf(Date);
      await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: CLIENT_ID })
        .expect(400);
    });

    it('disabled client is refused at the token endpoint', async () => {
      [...store.clients.values()][0].disabledAt = new Date();
      const res = await http().post('/api/oauth/token').type('form').send(body()).expect(401);
      expect(res.body.error).toBe('invalid_client');
    });

    it('inactive user → invalid_grant', async () => {
      const inactive = await createMockInactiveUser(context);
      store.codes.get(code).userId = inactive.id;
      const res = await http().post('/api/oauth/token').type('form').send(body()).expect(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    it('a public client must not present a secret', async () => {
      const res = await http().post('/api/oauth/token').type('form').send(body({ client_secret: 'x' })).expect(401);
      expect(res.body.error).toBe('invalid_client');
    });
  });

  describe('POST /api/oauth/token: grant types and confidential clients', () => {
    it('missing grant_type → invalid_request; unknown → unsupported_grant_type', async () => {
      expect((await http().post('/api/oauth/token').type('form').send({}).expect(400)).body.error).toBe('invalid_request');
      expect(
        (await http().post('/api/oauth/token').type('form').send({ grant_type: 'client_credentials' }).expect(400)).body.error,
      ).toBe('unsupported_grant_type');
    });

    it('confidential client: client_secret_basic and client_secret_post work; a missing or wrong secret does not', async () => {
      const secret = 'top-secret-value';
      store.addClient({
        clientId: 'kn_conf',
        redirectUris: [REDIRECT],
        type: 'confidential',
        secretHash: await hashClientSecret(secret),
      });
      const user = await createMockTestUser(context, { roleName: 'contributor' });

      const runFlow = async () => {
        const p = pkce();
        const res = await http()
          .get('/api/oauth/authorize')
          .query({ ...authorizeQuery(p.codeChallenge), client_id: 'kn_conf' })
          .redirects(0);
        const requestId = new URL(res.headers.location).searchParams.get('request')!;
        const code = (await approve(user, requestId)).searchParams.get('code')!;
        return { code, verifier: p.codeVerifier };
      };
      const base = (code: string, verifier: string) => ({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
      });

      // basic
      const a = await runFlow();
      await http()
        .post('/api/oauth/token')
        .type('form')
        .set('Authorization', `Basic ${Buffer.from(`kn_conf:${secret}`).toString('base64')}`)
        .send(base(a.code, a.verifier))
        .expect(200);

      // post
      const b = await runFlow();
      await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ ...base(b.code, b.verifier), client_id: 'kn_conf', client_secret: secret })
        .expect(200);

      // none (public-style) for a confidential client
      const c = await runFlow();
      const noneRes = await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ ...base(c.code, c.verifier), client_id: 'kn_conf' })
        .expect(401);
      expect(noneRes.body.error).toBe('invalid_client');

      // wrong secret
      const wrong = await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ ...base(c.code, c.verifier), client_id: 'kn_conf', client_secret: 'nope' })
        .expect(401);
      expect(wrong.body.error).toBe('invalid_client');
    });
  });

  // ==========================================================================
  // Token endpoint: refresh_token (#96)
  // ==========================================================================

  describe('POST /api/oauth/token: refresh_token rotation and reuse detection (#96)', () => {
    let user: TestUser;
    let tokens: { access_token: string; refresh_token: string };

    beforeEach(async () => {
      addClient();
      user = await createMockTestUser(context, { roleName: 'contributor' });
      tokens = await connect(user);
    });

    const refresh = (refreshToken: string, extra: Record<string, string> = {}) =>
      http()
        .post('/api/oauth/token')
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID, ...extra });

    it('rotates the refresh token on every use', async () => {
      const res = await refresh(tokens.refresh_token).expect(200);
      expect(res.body.refresh_token).not.toBe(tokens.refresh_token);
      expect(res.body.scope).toBe('ontologies:read data_agent:read');
      const old = [...store.refreshTokens.values()].find((r) => r.tokenHash === hashRefreshToken(tokens.refresh_token));
      expect(old.rotatedAt).toBeInstanceOf(Date);
      await refresh(res.body.refresh_token).expect(200);
    });

    it('reusing a rotated token revokes the whole grant, emits the grant-revoked event and audits it', async () => {
      const events = context.module.get(EventEmitter2);
      const listener = jest.fn();
      events.on(OAUTH_GRANT_REVOKED_EVENT, listener);

      const next = await refresh(tokens.refresh_token).expect(200);
      const reuse = await refresh(tokens.refresh_token).expect(400);
      expect(reuse.body.error).toBe('invalid_grant');

      const [grant] = [...store.grants.values()];
      expect(grant.revokedAt).toBeInstanceOf(Date);
      expect([...store.refreshTokens.values()].every((r) => r.revokedAt || r.rotatedAt)).toBe(true);
      // The newest token is dead too
      expect((await refresh(next.body.refresh_token).expect(400)).body.error).toBe('invalid_grant');

      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ grantId: grant.id, userId: user.id, reason: 'refresh_reuse_detected' }),
      );
      events.off(OAUTH_GRANT_REVOKED_EVENT, listener);

      const audit = context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data);
      const reuseEvent = audit.find((a: any) => a.action === 'oauth.refresh_reuse_detected');
      expect(reuseEvent).toMatchObject({ targetType: 'oauth_grant', targetId: grant.id });
      expect(JSON.stringify(audit)).not.toContain(tokens.refresh_token);
    });

    it('a narrower scope is allowed; a wider one is invalid_scope', async () => {
      const narrow = await refresh(tokens.refresh_token, { scope: 'ontologies:read' }).expect(200);
      expect(narrow.body.scope).toBe('ontologies:read');
      const wide = await refresh(narrow.body.refresh_token, { scope: 'data_agent:write' }).expect(400);
      expect(wide.body.error).toBe('invalid_scope');
    });

    it('the client must match the grant (no reuse penalty)', async () => {
      store.addClient({ clientId: 'kn_other', redirectUris: [REDIRECT] });
      const res = await refresh(tokens.refresh_token, { client_id: 'kn_other' }).expect(400);
      expect(res.body.error).toBe('invalid_grant');
      expect([...store.grants.values()][0].revokedAt).toBeNull();
    });

    it('disabled client is refused at refresh', async () => {
      [...store.clients.values()][0].disabledAt = new Date();
      expect((await refresh(tokens.refresh_token).expect(401)).body.error).toBe('invalid_client');
    });

    it('expired refresh token → invalid_grant', async () => {
      [...store.refreshTokens.values()][0].expiresAt = new Date(Date.now() - 1);
      expect((await refresh(tokens.refresh_token).expect(400)).body.error).toBe('invalid_grant');
    });

    it('a web refresh token is not an MCP refresh token', async () => {
      expect((await refresh('not-a-real-token').expect(400)).body.error).toBe('invalid_grant');
    });
  });

  // ==========================================================================
  // Revocation, connected apps and mcp-info
  // ==========================================================================

  describe('POST /api/oauth/revoke (RFC 7009)', () => {
    let tokens: { refresh_token: string };

    beforeEach(async () => {
      addClient();
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      tokens = await connect(user);
    });

    it('revokes the refresh token only; always 200', async () => {
      await http().post('/api/oauth/revoke').type('form').send({ token: tokens.refresh_token, client_id: CLIENT_ID }).expect(200);
      const [rt] = [...store.refreshTokens.values()];
      expect(rt.revokedAt).toBeInstanceOf(Date);
      expect([...store.grants.values()][0].revokedAt).toBeNull();
      await http().post('/api/oauth/revoke').type('form').send({ token: 'unknown', client_id: CLIENT_ID }).expect(200);
    });

    it('token_type_hint=grant revokes the whole grant', async () => {
      await http()
        .post('/api/oauth/revoke')
        .type('form')
        .send({ token: tokens.refresh_token, token_type_hint: 'grant', client_id: CLIENT_ID })
        .expect(200);
      expect([...store.grants.values()][0].revokedAt).toBeInstanceOf(Date);
    });

    it('another client cannot revoke the token', async () => {
      store.addClient({ clientId: 'kn_other', redirectUris: [REDIRECT] });
      await http().post('/api/oauth/revoke').type('form').send({ token: tokens.refresh_token, client_id: 'kn_other' }).expect(200);
      expect([...store.refreshTokens.values()][0].revokedAt).toBeNull();
    });
  });

  describe('connected apps: GET/DELETE /api/oauth/grants', () => {
    it('lists own active grants and revokes them (tokens, event, audit)', async () => {
      addClient();
      const user = await createMockTestUser(context, { roleName: 'contributor' });
      const other = await createMockTestUser(context, { roleName: 'contributor' });
      await connect(user);

      const list = await http().get('/api/oauth/grants').set(authHeader(user.accessToken)).expect(200);
      expect(list.body.data).toEqual([
        {
          id: expect.any(String),
          client: { name: 'Test AI App', clientId: CLIENT_ID, redirectHost: 'claude.ai', source: 'admin' },
          scopes: ['ontologies:read', 'data_agent:read'],
          createdAt: expect.any(String),
          lastUsedAt: expect.any(String),
        },
      ]);
      const grantId = list.body.data[0].id;

      // Someone else's grant is not found
      await http().delete(`/api/oauth/grants/${grantId}`).set(authHeader(other.accessToken)).expect(404);

      const events = context.module.get(EventEmitter2);
      const listener = jest.fn();
      events.on(OAUTH_GRANT_REVOKED_EVENT, listener);
      await http().delete(`/api/oauth/grants/${grantId}`).set(authHeader(user.accessToken)).expect(204);
      events.off(OAUTH_GRANT_REVOKED_EVENT, listener);

      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ grantId, reason: 'user_revoked' }));
      expect(store.grants.get(grantId).revokedAt).toBeInstanceOf(Date);
      expect([...store.refreshTokens.values()].every((r) => r.revokedAt)).toBe(true);
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'oauth.grant_revoked', targetId: grantId }),
      });

      const after = await http().get('/api/oauth/grants').set(authHeader(user.accessToken)).expect(200);
      expect(after.body.data).toEqual([]);
      await http().delete(`/api/oauth/grants/${grantId}`).set(authHeader(user.accessToken)).expect(404);
    });

    it('requires a web session', async () => {
      await http().get('/api/oauth/grants').expect(401);
    });
  });

  describe('GET /api/oauth/mcp-info', () => {
    it('returns the MCP URL, scopes and registration settings to any signed-in user', async () => {
      const user = await createMockTestUser(context, { roleName: 'viewer' });
      const res = await http().get('/api/oauth/mcp-info').set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data).toEqual({
        enabled: true,
        mcpUrl: mcpResource,
        scopes: [
          { scope: 'ontologies:read', label: 'See your ontologies and their datasets' },
          { scope: 'data_agent:read', label: 'Read your Data Agent chats' },
          { scope: 'data_agent:write', label: 'Ask the Data Agent questions (creates chats)' },
        ],
        allowDynamicRegistration: true,
        acceptClientMetadataDocuments: true,
      });
    });

    it('reflects the mcp settings block', async () => {
      setMcpSettings({ enabled: false, allowDynamicRegistration: false });
      const user = await createMockTestUser(context);
      const res = await http().get('/api/oauth/mcp-info').set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data.enabled).toBe(false);
      expect(res.body.data.allowDynamicRegistration).toBe(false);
      expect(res.body.data.acceptClientMetadataDocuments).toBe(true);
    });

    it('requires a web session', async () => {
      await http().get('/api/oauth/mcp-info').expect(401);
    });
  });

  // ==========================================================================
  // #96 MCP tokens are refused by the web API
  // ==========================================================================

  describe('MCP access tokens on the web API (#96)', () => {
    it.each(['/api/users', '/api/connections', '/api/auth/me', '/api/system-settings', '/api/oauth/grants'])(
      'an MCP token is refused by %s',
      async (path) => {
        addClient();
        const admin = await createMockTestUser(context, { roleName: 'admin' });
        const tokens = await connect(admin);
        await http().get(path).set(authHeader(tokens.access_token)).expect(401);
        // the web token still works there
        const ok = await http().get(path).set(authHeader(admin.accessToken));
        expect(ok.status).not.toBe(401);
      },
    );
  });
});

import request from 'supertest';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { SignJWT, exportJWK, generateKeyPair, KeyLike } from 'jose';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { installOAuthStore, OAuthStore } from './helpers/oauth-store.helper';
import { installMcpSessionStore } from './helpers/mcp-test-utils';
import { FakeFetchTransport } from './helpers/fake-fetch-transport';
import { initializeRpc, mcpPost } from './helpers/mcp-rpc.helper';
import { nodeSafeFetchTransport } from '../src/oauth/ssrf/safe-fetch';
import { OAuthRegistrationController } from '../src/oauth/oauth-registration.controller';
import { verifyClientSecret } from '../src/oauth/client-secret.util';

const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/**
 * MCP.5 (#97): dynamic client registration (RFC 7591), client metadata
 * documents fetched under the SSRF rules, and private_key_jwt for them.
 * Documents and JWKS are served by an in-memory transport behind the real
 * SSRF-checking fetcher (DNS is mocked too).
 */
describe('OAuth registration paths (MCP.5)', () => {
  let context: TestContext;
  let store: OAuthStore;
  let fake: FakeFetchTransport;
  let appUrl: string;
  let mcpResource: string;
  let user: TestUser;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    appUrl = context.module.get(ConfigService).get<string>('appUrl')!.replace(/\/+$/, '');
    mcpResource = `${appUrl}/api/data-agent/mcp`;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = installOAuthStore(context.prismaMock);
    installMcpSessionStore(context.prismaMock.mcpSession, new Map());
    await context.module.get(OAuthRegistrationController).limiter.reset();
    fake = new FakeFetchTransport();
    jest.spyOn(nodeSafeFetchTransport, 'lookup').mockImplementation((h) => fake.lookup(h));
    jest.spyOn(nodeSafeFetchTransport, 'get').mockImplementation((u, a, s) => fake.get(u, a, s));
    user = await createMockContributorUser(context);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const http = () => request(context.app.getHttpServer());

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

  function pkce() {
    const codeVerifier = randomBytes(32).toString('base64url');
    return { codeVerifier, codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') };
  }

  const authorize = (clientId: string, redirectUri: string, challenge: string) =>
    http()
      .get('/api/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'ontologies:read',
        state: 's1',
        resource: mcpResource,
      })
      .redirects(0);

  /** authorize → consent approve → code. */
  async function getCode(clientId: string, redirectUri: string) {
    const { codeVerifier, codeChallenge } = pkce();
    const res = await authorize(clientId, redirectUri, codeChallenge);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(`${appUrl}/oauth/consent`);
    const requestId = location.searchParams.get('request')!;
    const view = await http().get(`/api/oauth/requests/${requestId}`).set(authHeader(user.accessToken)).expect(200);
    const decision = await http()
      .post(`/api/oauth/requests/${requestId}/decision`)
      .set(authHeader(user.accessToken))
      .send({ approve: true })
      .expect(200);
    const code = new URL(decision.body.data.redirectTo).searchParams.get('code')!;
    return { code, codeVerifier, view: view.body.data };
  }

  const exchange = (fields: Record<string, string>, basic?: string) => {
    const req = http().post('/api/oauth/token').type('form');
    if (basic) req.set('Authorization', `Basic ${basic}`);
    return req.send({ grant_type: 'authorization_code', resource: mcpResource, ...fields });
  };

  const errorPage = (code: string) => `${appUrl}/oauth/error?code=${code}`;

  // ==========================================================================
  // Discovery reflects the switches
  // ==========================================================================

  describe('authorization server metadata', () => {
    const meta = async () =>
      (await http().get('/api/oauth/.well-known/oauth-authorization-server').expect(200)).body;

    it('defaults: registration endpoint, metadata documents, private_key_jwt with RS256/ES256', async () => {
      const body = await meta();
      expect(body.registration_endpoint).toBe(`${appUrl}/api/oauth/register`);
      expect(body.client_id_metadata_document_supported).toBe(true);
      expect(body.token_endpoint_auth_methods_supported).toEqual([
        'none',
        'client_secret_post',
        'client_secret_basic',
        'private_key_jwt',
      ]);
      expect(body.token_endpoint_auth_signing_alg_values_supported).toEqual(['RS256', 'ES256']);
      expect(body.authorization_response_iss_parameter_supported).toBe(true);
    });

    it('dynamic registration off → no registration_endpoint', async () => {
      setMcpSettings({ allowDynamicRegistration: false });
      const body = await meta();
      expect(body.registration_endpoint).toBeUndefined();
      expect(body.client_id_metadata_document_supported).toBe(true);
    });

    it('metadata documents off → not advertised, and no private_key_jwt', async () => {
      setMcpSettings({ acceptClientMetadataDocuments: false });
      const body = await meta();
      expect(body.client_id_metadata_document_supported).toBe(false);
      expect(body.token_endpoint_auth_methods_supported).not.toContain('private_key_jwt');
      expect(body.token_endpoint_auth_signing_alg_values_supported).toBeUndefined();
      expect(body.registration_endpoint).toBeDefined();
    });
  });

  // ==========================================================================
  // POST /api/oauth/register (RFC 7591)
  // ==========================================================================

  describe('dynamic client registration', () => {
    const register = (body: unknown, ip = '203.0.114.9') =>
      http().post('/api/oauth/register').set('X-Forwarded-For', ip).send(body as any);

    it('a full sign-in works starting from the MCP URL only', async () => {
      // 1. The MCP endpoint points to its metadata; the metadata to the AS
      const challenge = await http().post('/api/data-agent/mcp').send({}).expect(401);
      const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers['www-authenticate'])![1];
      const prm = await http().get(`/api/oauth${new URL(prmUrl).pathname}`).expect(200);
      expect(prm.body.authorization_servers).toEqual([appUrl]);
      const as = await http().get('/api/oauth/.well-known/oauth-authorization-server').expect(200);
      expect(new URL(as.body.registration_endpoint).pathname).toBe('/api/oauth/register');

      // 2. Register (Claude-style public client)
      const reg = await register({
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'web',
      }).expect(201);
      expect(reg.headers['cache-control']).toBe('no-store');
      expect(reg.body).toEqual({
        client_id: expect.stringMatching(/^kn_[0-9A-Za-z]{24}$/),
        client_id_issued_at: expect.any(Number),
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'web',
      });
      const row = [...store.clients.values()].find((c) => c.clientId === reg.body.client_id);
      expect(row).toEqual(expect.objectContaining({ source: 'dynamic', type: 'public', secretHash: null }));

      // 3. authorize → consent (shows the self-declared name and the source) → token → MCP
      const { code, codeVerifier, view } = await getCode(reg.body.client_id, 'https://claude.ai/api/mcp/auth_callback');
      expect(view.client).toEqual(
        expect.objectContaining({ name: 'Claude', source: 'dynamic', redirectHost: 'claude.ai' }),
      );
      const token = await exchange({
        code,
        code_verifier: codeVerifier,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        client_id: reg.body.client_id,
      }).expect(200);
      const init = await mcpPost(context.app.getHttpServer(), token.body.access_token, initializeRpc());
      expect(init.status).toBe(200);
      expect(init.headers['mcp-session-id']).toBeTruthy();

      // Audit: registered, without any secret
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'oauth.client_registered',
          actorUserId: null,
          meta: { clientId: reg.body.client_id, type: 'public', redirectHosts: ['claude.ai'] },
        }),
      });
    });

    it('registers a confidential client (M365): the secret is returned once and works with basic and post', async () => {
      const redirect = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect';
      const reg = await register({
        client_name: 'Microsoft 365 Copilot',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'client_secret_basic',
      }).expect(201);
      expect(reg.body.client_secret).toEqual(expect.any(String));
      expect(reg.body.client_secret_expires_at).toBe(0);
      expect(reg.body.token_endpoint_auth_method).toBe('client_secret_basic');
      const row = [...store.clients.values()].find((c) => c.clientId === reg.body.client_id);
      expect(row.type).toBe('confidential');
      expect(row.secretHash).not.toContain(reg.body.client_secret);
      expect(await verifyClientSecret(reg.body.client_secret, row.secretHash)).toBe(true);
      expect(JSON.stringify(row.metadata)).not.toContain(reg.body.client_secret);
      const audits = JSON.stringify(context.prismaMock.auditEvent.create.mock.calls);
      expect(audits).not.toContain(reg.body.client_secret);

      const basic = Buffer.from(`${reg.body.client_id}:${reg.body.client_secret}`).toString('base64');
      const a = await getCode(reg.body.client_id, redirect);
      await exchange({ code: a.code, code_verifier: a.codeVerifier, redirect_uri: redirect }, basic).expect(200);

      const b = await getCode(reg.body.client_id, redirect);
      await exchange({
        code: b.code,
        code_verifier: b.codeVerifier,
        redirect_uri: redirect,
        client_id: reg.body.client_id,
        client_secret: reg.body.client_secret,
      }).expect(200);

      const c = await getCode(reg.body.client_id, redirect);
      const wrong = await exchange({
        code: c.code,
        code_verifier: c.codeVerifier,
        redirect_uri: redirect,
        client_id: reg.body.client_id,
        client_secret: 'wrong',
      }).expect(401);
      expect(wrong.body.error).toBe('invalid_client');
      await exchange({ code: c.code, code_verifier: c.codeVerifier, redirect_uri: redirect, client_id: reg.body.client_id }).expect(401);
    });

    it.each([
      [{}, 'invalid_redirect_uri'],
      [{ redirect_uris: [] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['http://evil.example/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://a.example/cb#frag'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['javascript:alert(1)'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://a.example/cb'], token_endpoint_auth_method: 'private_key_jwt' }, 'invalid_client_metadata'],
      [{ redirect_uris: ['https://a.example/cb'], grant_types: ['client_credentials'] }, 'invalid_client_metadata'],
      [{ redirect_uris: ['https://a.example/cb'], application_type: 'service' }, 'invalid_client_metadata'],
      [{ redirect_uris: ['https://a.example/cb'], jwks_uri: 'https://a.example/jwks' }, 'invalid_client_metadata'],
    ])('refuses %j with %s', async (body, error) => {
      const res = await register(body).expect(400);
      expect(res.body.error).toBe(error);
      expect(store.clients.size).toBe(0);
    });

    it('accepts a loopback return address (native app)', async () => {
      const res = await register({
        client_name: 'Claude Code',
        redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
        application_type: 'native',
      }).expect(201);
      expect(res.body.token_endpoint_auth_method).toBe('none');
    });

    it('the return host allowlist applies (loopback only when listed)', async () => {
      setMcpSettings({ redirectHostAllowlist: ['claude.ai', 'localhost'] });
      await register({ redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }).expect(400);
      await register({ redirect_uris: ['http://127.0.0.1/callback'] }).expect(400);
      await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }).expect(201);
      await register({ redirect_uris: ['http://localhost/callback'] }).expect(201);
    });

    it('switched off (or MCP off) → 404', async () => {
      setMcpSettings({ allowDynamicRegistration: false });
      await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }).expect(404);
      setMcpSettings({ enabled: false });
      await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }).expect(404);
      expect(store.clients.size).toBe(0);
    });

    it('rate limit: 20 per IP per hour, then 429 with Retry-After', async () => {
      const body = { redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] };
      for (let i = 0; i < 20; i++) await register(body, '198.51.101.7').expect(201);
      const limited = await register(body, '198.51.101.7').expect(429);
      expect(limited.body.error).toBe('too_many_requests');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      // Invalid requests count too, and another address is not affected
      await register({}, '198.51.101.7').expect(429);
      await register(body, '198.51.101.8').expect(201);
    });
  });

  // ==========================================================================
  // Client metadata documents
  // ==========================================================================

  describe('client metadata documents', () => {
    const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    const CLAUDE_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
    const claudeDoc = (overrides: Record<string, unknown> = {}) => ({
      client_id: CLAUDE,
      client_name: 'Claude',
      redirect_uris: [CLAUDE_REDIRECT],
      grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...overrides,
    });

    it('a public document client signs in; the document is cached per its headers', async () => {
      fake.json(CLAUDE, claudeDoc(), { 'cache-control': 'public, max-age=600' });
      const before = Date.now();
      const { code, codeVerifier, view } = await getCode(CLAUDE, CLAUDE_REDIRECT);
      expect(view.client).toEqual(
        expect.objectContaining({ name: 'Claude', clientId: CLAUDE, source: 'metadata_document' }),
      );
      const row = [...store.clients.values()].find((c) => c.clientId === CLAUDE);
      expect(row).toEqual(
        expect.objectContaining({ source: 'metadata_document', type: 'public', redirectUris: [CLAUDE_REDIRECT] }),
      );
      const ttl = row.metadataExpiresAt.getTime() - before;
      expect(ttl).toBeGreaterThan(590_000);
      expect(ttl).toBeLessThan(610_000);

      await exchange({ code, code_verifier: codeVerifier, redirect_uri: CLAUDE_REDIRECT, client_id: CLAUDE }).expect(200);
      // authorize + token used the cache: one fetch only
      expect(fake.requests).toHaveLength(1);

      // Expired → refreshed on next use (and the new name is taken)
      row.metadataExpiresAt = new Date(Date.now() - 1000);
      fake.json(CLAUDE, claudeDoc({ client_name: 'Claude (renamed)' }));
      await getCode(CLAUDE, CLAUDE_REDIRECT);
      expect(fake.requests).toHaveLength(2);
      expect(row.name).toBe('Claude (renamed)');
      // No cache headers → the 5 minute minimum
      const ttl2 = row.metadataExpiresAt.getTime() - Date.now();
      expect(ttl2).toBeGreaterThan(290_000);
      expect(ttl2).toBeLessThanOrEqual(300_000);
    });

    it('a cache lifetime above 24 h is clamped to 24 h', async () => {
      fake.json(CLAUDE, claudeDoc(), { 'cache-control': 'max-age=31536000' });
      await getCode(CLAUDE, CLAUDE_REDIRECT);
      const row = [...store.clients.values()].find((c) => c.clientId === CLAUDE);
      expect(row.metadataExpiresAt.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
      expect(row.metadataExpiresAt.getTime() - Date.now()).toBeGreaterThan(24 * 3600_000 - 5000);
    });

    it('a document whose client_id does not equal its URL is refused', async () => {
      fake.json(CLAUDE, claudeDoc({ client_id: 'https://claude.ai/other' }));
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
      expect(store.clients.size).toBe(0);
    });

    it('an unreachable document is refused', async () => {
      fake.route(CLAUDE, { fail: true });
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
      fake.route(CLAUDE, { status: 404 });
      const res2 = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res2.headers.location).toBe(errorPage('invalid_client'));
    });

    it.each(['10.0.0.8', '127.0.0.1', '169.254.169.254', 'fd00::5'])(
      'a document host resolving to %s is refused without connecting',
      async (address) => {
        fake.resolve('claude.ai', address).json(CLAUDE, claudeDoc());
        const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
        expect(res.headers.location).toBe(errorPage('invalid_client'));
        expect(fake.requests).toHaveLength(0);
      },
    );

    it('a redirect to a private address is refused', async () => {
      fake
        .route(CLAUDE, { status: 302, headers: { location: 'https://metadata.internal/doc' } })
        .resolve('metadata.internal', '192.168.1.20')
        .json('https://metadata.internal/doc', claudeDoc());
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
      expect(fake.requests.map((r) => r.url)).toEqual([CLAUDE]);
    });

    it('a document over 64 KB is refused', async () => {
      fake.json(CLAUDE, { ...claudeDoc(), padding: 'x'.repeat(70_000) });
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
    });

    it('a return address not in the document is refused', async () => {
      fake.json(CLAUDE, claudeDoc());
      const res = await authorize(CLAUDE, 'https://evil.example/cb', pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_redirect_uri'));
    });

    it('the host allowlist applies to documents', async () => {
      setMcpSettings({ redirectHostAllowlist: ['chatgpt.com'] });
      fake.json(CLAUDE, claudeDoc());
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
    });

    it('a document that declares a client secret method is refused', async () => {
      fake.json(CLAUDE, claudeDoc({ token_endpoint_auth_method: 'client_secret_post' }));
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
    });

    it('switched off → refused at authorize and at the token endpoint, even when cached', async () => {
      fake.json(CLAUDE, claudeDoc());
      const { code, codeVerifier } = await getCode(CLAUDE, CLAUDE_REDIRECT);
      setMcpSettings({ acceptClientMetadataDocuments: false });
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
      const token = await exchange({ code, code_verifier: codeVerifier, redirect_uri: CLAUDE_REDIRECT, client_id: CLAUDE }).expect(401);
      expect(token.body.error).toBe('invalid_client');
    });

    it('a disabled document client is refused without fetching', async () => {
      store.addClient({ clientId: CLAUDE, redirectUris: [CLAUDE_REDIRECT], source: 'metadata_document', disabledAt: new Date() });
      fake.json(CLAUDE, claudeDoc());
      const res = await authorize(CLAUDE, CLAUDE_REDIRECT, pkce().codeChallenge).expect(302);
      expect(res.headers.location).toBe(errorPage('invalid_client'));
      expect(fake.requests).toHaveLength(0);
    });

    it('a public document client must not present an assertion', async () => {
      fake.json(CLAUDE, claudeDoc());
      const { code, codeVerifier } = await getCode(CLAUDE, CLAUDE_REDIRECT);
      await exchange({
        code,
        code_verifier: codeVerifier,
        redirect_uri: CLAUDE_REDIRECT,
        client_id: CLAUDE,
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: 'a.b.c',
      }).expect(401);
    });
  });

  // ==========================================================================
  // private_key_jwt (contract §10.3)
  // ==========================================================================

  describe('private_key_jwt for metadata-document clients', () => {
    const CHATGPT = 'https://chatgpt.com/oauth/client.json';
    const JWKS = 'https://chatgpt.com/oauth/jwks.json';
    const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const CLAUDE_CONF = 'https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client';
    const CLAUDE_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
    let rsa: { publicKey: KeyLike; privateKey: KeyLike };
    let ec: { publicKey: KeyLike; privateKey: KeyLike };
    let other: { publicKey: KeyLike; privateKey: KeyLike };

    beforeAll(async () => {
      rsa = await generateKeyPair('RS256');
      ec = await generateKeyPair('ES256');
      other = await generateKeyPair('RS256');
    });

    async function serveChatGpt() {
      fake.json(CHATGPT, {
        client_id: CHATGPT,
        client_name: 'ChatGPT',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        token_endpoint_auth_signing_alg: 'RS256',
        jwks_uri: JWKS,
      });
      fake.json(JWKS, { keys: [{ ...(await exportJWK(rsa.publicKey)), kid: 'cimd-1', alg: 'RS256', use: 'sig' }] });
    }

    async function assertion(
      overrides: { iss?: string; sub?: string; aud?: string | string[]; expSeconds?: number; jti?: string } = {},
      key: KeyLike = rsa.privateKey,
      alg = 'RS256',
      kid = 'cimd-1',
      clientId = CHATGPT,
    ) {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ jti: overrides.jti ?? randomUUID() })
        .setProtectedHeader({ alg, kid })
        .setIssuer(overrides.iss ?? clientId)
        .setSubject(overrides.sub ?? clientId)
        .setAudience(overrides.aud ?? `${appUrl}/api/oauth/token`)
        .setIssuedAt(now)
        .setExpirationTime(now + (overrides.expSeconds ?? 120))
        .sign(key);
    }

    async function codeFor(clientId = CHATGPT, redirect = REDIRECT) {
      return getCode(clientId, redirect);
    }

    const withAssertion = (c: { code: string; codeVerifier: string }, jwt: string, redirect = REDIRECT, clientId: string | undefined = CHATGPT) =>
      exchange({
        code: c.code,
        code_verifier: c.codeVerifier,
        redirect_uri: redirect,
        ...(clientId ? { client_id: clientId } : {}),
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: jwt,
      });

    it('RS256 assertion against the jwks_uri works (ChatGPT); client_id may be omitted', async () => {
      await serveChatGpt();
      const a = await codeFor();
      const res = await withAssertion(a, await assertion()).expect(200);
      expect(res.body.token_type).toBe('Bearer');
      const row = [...store.clients.values()].find((c) => c.clientId === CHATGPT);
      expect(row.type).toBe('confidential');

      const b = await codeFor();
      await withAssertion(b, await assertion(), REDIRECT, undefined).expect(200);
      // The JWKS was fetched once and cached
      expect(fake.requests.filter((r) => r.url === JWKS)).toHaveLength(1);
    });

    it('a replayed jti is refused', async () => {
      await serveChatGpt();
      const jwt = await assertion({ jti: 'fixed-jti' });
      await withAssertion(await codeFor(), jwt).expect(200);
      const replay = await withAssertion(await codeFor(), jwt).expect(401);
      expect(replay.body.error).toBe('invalid_client');
    });

    it('a wrong audience is refused; the issuer as audience is accepted', async () => {
      await serveChatGpt();
      await withAssertion(await codeFor(), await assertion({ aud: 'https://other.example/token' })).expect(401);
      await withAssertion(await codeFor(), await assertion({ aud: appUrl })).expect(200);
    });

    it('wrong iss/sub, a long lifetime, a foreign key or no assertion are refused', async () => {
      await serveChatGpt();
      await withAssertion(await codeFor(), await assertion({ iss: 'https://evil.example/client.json' })).expect(401);
      await withAssertion(await codeFor(), await assertion({ sub: 'someone-else' })).expect(401);
      await withAssertion(await codeFor(), await assertion({ expSeconds: 3600 })).expect(401);
      await withAssertion(await codeFor(), await assertion({}, other.privateKey)).expect(401);
      await withAssertion(await codeFor(), await assertion({}, other.privateKey, 'RS256', 'unknown-kid')).expect(401);
      const c = await codeFor();
      await exchange({ code: c.code, code_verifier: c.codeVerifier, redirect_uri: REDIRECT, client_id: CHATGPT }).expect(401);
      await exchange({
        code: c.code,
        code_verifier: c.codeVerifier,
        redirect_uri: REDIRECT,
        client_id: CHATGPT,
        client_secret: 'guess',
      }).expect(401);
      // After all the refusals the code is still valid for a correct assertion
      await withAssertion(c, await assertion()).expect(200);
    });

    it('an assertion with the wrong client_assertion_type is refused', async () => {
      await serveChatGpt();
      const c = await codeFor();
      await exchange({
        code: c.code,
        code_verifier: c.codeVerifier,
        redirect_uri: REDIRECT,
        client_id: CHATGPT,
        client_assertion_type: 'urn:something:else',
        client_assertion: await assertion(),
      }).expect(401);
    });

    it('a JWKS on a private address is refused', async () => {
      await serveChatGpt();
      const c = await codeFor();
      fake.resolve('chatgpt.com', '10.10.10.10');
      await withAssertion(c, await assertion()).expect(401);
    });

    it('ES256 with inline jwks works (Claude confidential document)', async () => {
      fake.json(CLAUDE_CONF, {
        client_id: CLAUDE_CONF,
        client_name: 'Claude',
        redirect_uris: [CLAUDE_REDIRECT],
        token_endpoint_auth_method: 'private_key_jwt',
        jwks: { keys: [{ ...(await exportJWK(ec.publicKey)), kid: 'es-1', alg: 'ES256' }] },
      });
      const c = await codeFor(CLAUDE_CONF, CLAUDE_REDIRECT);
      const jwt = await assertion({}, ec.privateKey, 'ES256', 'es-1', CLAUDE_CONF);
      await withAssertion(c, jwt, CLAUDE_REDIRECT, CLAUDE_CONF).expect(200);
    });

    it('an admin client cannot authenticate with an assertion', async () => {
      store.addClient({ clientId: 'kn_admin00000000000000000000', redirectUris: [REDIRECT] });
      const c = await codeFor('kn_admin00000000000000000000', REDIRECT);
      await withAssertion(c, await assertion({}, rsa.privateKey, 'RS256', 'cimd-1', 'kn_admin00000000000000000000'), REDIRECT, 'kn_admin00000000000000000000').expect(401);
    });
  });
});

import request from 'supertest';
import { createHash, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';
import { installOAuthStore, OAuthStore } from './helpers/oauth-store.helper';
import { installMcpSessionStore } from './helpers/mcp-test-utils';
import { initializeRpc, mcpPost, toolsListRpc } from './helpers/mcp-rpc.helper';
import { verifyClientSecret } from '../src/oauth/client-secret.util';

/**
 * Admin OAuth client management (MCP.6 #98) and the API side of MCP.9 (#101):
 * create, list (activeGrantCount), update, disable (revokes grants and closes
 * sessions), rotate the secret; confidential token exchange; audit events.
 */
describe('Admin OAuth clients (MCP.6, MCP.9)', () => {
  let context: TestContext;
  let store: OAuthStore;
  let sessions: Map<string, any>;
  let appUrl: string;
  let mcpResource: string;
  let admin: TestUser;
  let user: TestUser;

  const REDIRECT = 'https://global.consent.azure-apim.net/redirect/knecta-123';

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    appUrl = context.module.get(ConfigService).get<string>('appUrl')!.replace(/\/+$/, '');
    mcpResource = `${appUrl}/api/data-agent/mcp`;
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = installOAuthStore(context.prismaMock);
    sessions = installMcpSessionStore(context.prismaMock.mcpSession, new Map());
    admin = await createMockAdminUser(context);
    user = await createMockContributorUser(context);
  });

  const http = () => request(context.app.getHttpServer());

  const createClient = (body: Record<string, unknown>, as: TestUser = admin) =>
    http().post('/api/oauth/clients').set(authHeader(as.accessToken)).send(body);

  function audits(action: string) {
    return context.prismaMock.auditEvent.create.mock.calls
      .map((c: any[]) => c[0].data)
      .filter((d: any) => d.action === action);
  }

  async function getCode(clientId: string) {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const res = await http()
      .get('/api/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: 'ontologies:read',
      })
      .redirects(0)
      .expect(302);
    const requestId = new URL(res.headers.location).searchParams.get('request');
    expect(requestId).toBeTruthy();
    const decision = await http()
      .post(`/api/oauth/requests/${requestId}/decision`)
      .set(authHeader(user.accessToken))
      .send({ approve: true })
      .expect(200);
    return { code: new URL(decision.body.data.redirectTo).searchParams.get('code')!, codeVerifier };
  }

  const exchange = (fields: Record<string, string>, basic?: { id: string; secret: string }) => {
    const req = http().post('/api/oauth/token').type('form');
    if (basic) req.set('Authorization', `Basic ${Buffer.from(`${basic.id}:${basic.secret}`).toString('base64')}`);
    return req.send({ grant_type: 'authorization_code', redirect_uri: REDIRECT, resource: mcpResource, ...fields });
  };

  describe('permissions', () => {
    it('a non-admin can neither list nor create clients', async () => {
      const viewer = await createMockViewerUser(context);
      await http().get('/api/oauth/clients').set(authHeader(viewer.accessToken)).expect(403);
      await http().get('/api/oauth/clients').set(authHeader(user.accessToken)).expect(403);
      await createClient({ name: 'x', redirectUris: [REDIRECT], type: 'public' }, user).expect(403);
      await http().get('/api/oauth/clients').expect(401);
    });
  });

  describe('create a confidential client (Copilot Studio)', () => {
    it('shows the secret once and stores only its hash', async () => {
      const res = await createClient({ name: 'Copilot Studio', redirectUris: [REDIRECT], type: 'confidential' }).expect(201);
      const { client, clientSecret } = res.body.data;
      expect(client).toEqual(
        expect.objectContaining({
          clientId: expect.stringMatching(/^kn_[0-9A-Za-z]{24}$/),
          name: 'Copilot Studio',
          type: 'confidential',
          source: 'admin',
          redirectUris: [REDIRECT],
          activeGrantCount: 0,
          disabledAt: null,
        }),
      );
      expect(client.secretHash).toBeUndefined();
      expect(clientSecret).toEqual(expect.any(String));
      expect(clientSecret.length).toBeGreaterThanOrEqual(40);

      const row = store.clients.get(client.id);
      expect(row.secretHash).toMatch(/^scrypt\$/);
      expect(row.secretHash).not.toContain(clientSecret);
      expect(row.createdById).toBe(admin.id);
      expect(await verifyClientSecret(clientSecret, row.secretHash)).toBe(true);

      // Never shown again
      const list = await http().get('/api/oauth/clients').set(authHeader(admin.accessToken)).expect(200);
      expect(JSON.stringify(list.body)).not.toContain(clientSecret);
      expect(JSON.stringify(list.body)).not.toContain('secretHash');

      // Audit without the secret
      expect(audits('oauth.client_created')).toEqual([
        expect.objectContaining({ actorUserId: admin.id, targetId: client.id, meta: { clientId: client.clientId, type: 'confidential' } }),
      ]);
      expect(JSON.stringify(context.prismaMock.auditEvent.create.mock.calls)).not.toContain(clientSecret);
    });

    it('a public client gets no secret', async () => {
      const res = await createClient({ name: 'Local app', redirectUris: ['http://localhost/callback'], type: 'public' }).expect(201);
      expect(res.body.data.clientSecret).toBeUndefined();
      expect(store.clients.get(res.body.data.client.id).secretHash).toBeNull();
    });

    it.each([
      [{ name: '', redirectUris: [REDIRECT], type: 'public' }],
      [{ name: 'x', redirectUris: [], type: 'public' }],
      [{ name: 'x', redirectUris: ['http://not-loopback.example/cb'], type: 'public' }],
      [{ name: 'x', redirectUris: [REDIRECT], type: 'other' }],
    ])('refuses invalid input %j', async (body) => {
      await createClient(body).expect(400);
      expect(store.clients.size).toBe(0);
    });
  });

  describe('token exchange with a confidential client', () => {
    let clientId: string;
    let secret: string;
    let id: string;

    beforeEach(async () => {
      const res = await createClient({ name: 'Copilot Studio', redirectUris: [REDIRECT], type: 'confidential' }).expect(201);
      clientId = res.body.data.client.clientId;
      id = res.body.data.client.id;
      secret = res.body.data.clientSecret;
    });

    it('client_secret_basic and client_secret_post work; a wrong secret is refused', async () => {
      const a = await getCode(clientId);
      const basic = await exchange({ code: a.code, code_verifier: a.codeVerifier }, { id: clientId, secret }).expect(200);
      expect(basic.body.refresh_token).toBeTruthy();

      const b = await getCode(clientId);
      await exchange({ code: b.code, code_verifier: b.codeVerifier, client_id: clientId, client_secret: secret }).expect(200);

      const c = await getCode(clientId);
      const wrong = await exchange({ code: c.code, code_verifier: c.codeVerifier }, { id: clientId, secret: `${secret}x` }).expect(401);
      expect(wrong.body.error).toBe('invalid_client');
      await exchange({ code: c.code, code_verifier: c.codeVerifier, client_id: clientId, client_secret: 'nope' }).expect(401);

      // Refresh needs the secret too
      await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: basic.body.refresh_token, client_id: clientId })
        .expect(401);
      await http()
        .post('/api/oauth/token')
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: basic.body.refresh_token, client_id: clientId, client_secret: secret })
        .expect(200);
    });

    it("a public client cannot use a confidential client's id without its secret", async () => {
      const a = await getCode(clientId);
      const res = await exchange({ code: a.code, code_verifier: a.codeVerifier, client_id: clientId }).expect(401);
      expect(res.body.error).toBe('invalid_client');
    });

    it('rotate-secret: the old secret stops working, the new one works, audited', async () => {
      const rotated = await http()
        .post(`/api/oauth/clients/${id}/rotate-secret`)
        .set(authHeader(admin.accessToken))
        .expect(200);
      const next = rotated.body.data.clientSecret;
      expect(next).toEqual(expect.any(String));
      expect(next).not.toBe(secret);

      const a = await getCode(clientId);
      await exchange({ code: a.code, code_verifier: a.codeVerifier }, { id: clientId, secret }).expect(401);
      await exchange({ code: a.code, code_verifier: a.codeVerifier }, { id: clientId, secret: next }).expect(200);

      expect(audits('oauth.client_secret_rotated')).toEqual([
        expect.objectContaining({ actorUserId: admin.id, targetId: id, meta: { clientId } }),
      ]);
      expect(JSON.stringify(context.prismaMock.auditEvent.create.mock.calls)).not.toContain(next);
    });

    it('rotate-secret is refused for a public client and needs oauth_clients:write', async () => {
      const pub = await createClient({ name: 'Public', redirectUris: [REDIRECT], type: 'public' }).expect(201);
      await http()
        .post(`/api/oauth/clients/${pub.body.data.client.id}/rotate-secret`)
        .set(authHeader(admin.accessToken))
        .expect(400);
      await http().post(`/api/oauth/clients/${id}/rotate-secret`).set(authHeader(user.accessToken)).expect(403);
      await http()
        .post('/api/oauth/clients/00000000-0000-4000-8000-000000000000/rotate-secret')
        .set(authHeader(admin.accessToken))
        .expect(404);
    });
  });

  describe('list, update and disable (#101)', () => {
    async function connectPublic() {
      const res = await createClient({ name: 'Claude', redirectUris: [REDIRECT], type: 'public' }).expect(201);
      const { clientId, id } = res.body.data.client;
      const a = await getCode(clientId);
      const tokens = await exchange({ code: a.code, code_verifier: a.codeVerifier, client_id: clientId }).expect(200);
      return { clientId, id, tokens: tokens.body };
    }

    it('lists clients with activeGrantCount; filters by source and disabled state', async () => {
      const { id } = await connectPublic();
      store.addClient({ clientId: 'kn_dyn00000000000000000000', redirectUris: [REDIRECT], source: 'dynamic' });
      store.addClient({ clientId: 'kn_off00000000000000000000', redirectUris: [REDIRECT], disabledAt: new Date() });

      const all = await http().get('/api/oauth/clients').set(authHeader(admin.accessToken)).expect(200);
      expect(all.body.data.map((c: any) => c.clientId)).not.toContain('kn_off00000000000000000000');
      const mine = all.body.data.find((c: any) => c.id === id);
      expect(mine).toEqual(
        expect.objectContaining({ activeGrantCount: 1, source: 'admin', type: 'public', lastUsedAt: expect.any(String) }),
      );

      const dynamic = await http()
        .get('/api/oauth/clients?source=dynamic')
        .set(authHeader(admin.accessToken))
        .expect(200);
      expect(dynamic.body.data.map((c: any) => c.clientId)).toEqual(['kn_dyn00000000000000000000']);

      const withDisabled = await http()
        .get('/api/oauth/clients?includeDisabled=true')
        .set(authHeader(admin.accessToken))
        .expect(200);
      expect(withDisabled.body.data.map((c: any) => c.clientId)).toContain('kn_off00000000000000000000');

      await http().get('/api/oauth/clients?source=bogus').set(authHeader(admin.accessToken)).expect(400);
    });

    it('PATCH name and return addresses (audited)', async () => {
      const res = await createClient({ name: 'Old', redirectUris: [REDIRECT], type: 'public' }).expect(201);
      const id = res.body.data.client.id;
      const updated = await http()
        .patch(`/api/oauth/clients/${id}`)
        .set(authHeader(admin.accessToken))
        .send({ name: 'New', redirectUris: [REDIRECT, 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect'] })
        .expect(200);
      expect(updated.body.data).toEqual(expect.objectContaining({ name: 'New', redirectUris: expect.arrayContaining([REDIRECT]) }));
      expect(audits('oauth.client_updated')).toEqual([
        expect.objectContaining({ meta: expect.objectContaining({ fields: ['name', 'redirectUris'] }) }),
      ]);
      await http().patch(`/api/oauth/clients/${id}`).set(authHeader(admin.accessToken)).send({}).expect(400);
      await http()
        .patch(`/api/oauth/clients/${id}`)
        .set(authHeader(admin.accessToken))
        .send({ redirectUris: ['ftp://x.example/cb'] })
        .expect(400);
      await http().patch(`/api/oauth/clients/${id}`).set(authHeader(user.accessToken)).send({ name: 'x' }).expect(403);
    });

    it("a metadata-document client's name and return addresses cannot be edited, but it can be disabled", async () => {
      const row = store.addClient({
        clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
        redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
        source: 'metadata_document',
      });
      await http().patch(`/api/oauth/clients/${row.id}`).set(authHeader(admin.accessToken)).send({ name: 'x' }).expect(400);
      await http().patch(`/api/oauth/clients/${row.id}`).set(authHeader(admin.accessToken)).send({ disabled: true }).expect(200);
      expect(row.disabledAt).toBeInstanceOf(Date);
    });

    it('disabling a client revokes its grants, closes their MCP sessions and the next MCP call gets 401', async () => {
      const { id, clientId, tokens } = await connectPublic();
      const init = await mcpPost(context.app.getHttpServer(), tokens.access_token, initializeRpc());
      expect(init.status).toBe(200);
      const sessionId = init.headers['mcp-session-id'];

      const res = await http()
        .patch(`/api/oauth/clients/${id}`)
        .set(authHeader(admin.accessToken))
        .send({ disabled: true })
        .expect(200);
      expect(res.body.data.disabledAt).toEqual(expect.any(String));
      expect(res.body.data.activeGrantCount).toBe(0);

      const grant = [...store.grants.values()].find((g) => g.oauthClientId === id);
      expect(grant.revokedAt).toBeInstanceOf(Date);
      expect([...store.refreshTokens.values()].every((t) => t.revokedAt)).toBe(true);
      expect(sessions.get(sessionId).closedAt).toBeInstanceOf(Date);

      const after = await mcpPost(context.app.getHttpServer(), tokens.access_token, toolsListRpc(), sessionId);
      expect(after.status).toBe(401);

      // The client is unknown to authorize and token while disabled
      const authorize = await http()
        .get('/api/oauth/authorize')
        .query({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })
        .redirects(0)
        .expect(302);
      expect(authorize.headers.location).toBe(`${appUrl}/oauth/error?code=invalid_client`);

      expect(audits('oauth.client_disabled')).toEqual([
        expect.objectContaining({ actorUserId: admin.id, targetId: id, meta: { clientId, revokedGrants: 1 } }),
      ]);
      expect(audits('oauth.grant_revoked')).toEqual([
        expect.objectContaining({ targetId: grant.id, meta: { clientId, reason: 'client_disabled' } }),
      ]);

      // Enabling it again works (grants stay revoked; users reconnect)
      const enabled = await http()
        .patch(`/api/oauth/clients/${id}`)
        .set(authHeader(admin.accessToken))
        .send({ disabled: false })
        .expect(200);
      expect(enabled.body.data.disabledAt).toBeNull();
      expect(audits('oauth.client_updated')).toEqual([
        expect.objectContaining({ meta: expect.objectContaining({ fields: ['enabled'] }) }),
      ]);
    });
  });

  describe('MCP master switch (#101)', () => {
    it('MCP off → authorize goes to the error page and the MCP endpoint answers 503', async () => {
      const res = await createClient({ name: 'Claude', redirectUris: [REDIRECT], type: 'public' }).expect(201);
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 's',
        key: 'global',
        value: { ui: { allowUserThemeOverride: true }, features: {}, mcp: { enabled: false } },
        version: 1,
        updatedAt: new Date(),
      });
      const authorize = await http()
        .get('/api/oauth/authorize')
        .query({ response_type: 'code', client_id: res.body.data.client.clientId, redirect_uri: REDIRECT })
        .redirects(0)
        .expect(302);
      expect(authorize.headers.location).toBe(`${appUrl}/oauth/error?code=mcp_disabled`);
      const mcp = await mcpPost(context.app.getHttpServer(), 'any', initializeRpc());
      expect(mcp.status).toBe(503);
      expect(mcp.body.error).toBe('mcp_disabled');
    });
  });
});

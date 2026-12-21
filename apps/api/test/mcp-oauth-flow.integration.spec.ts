import request from 'supertest';
import { createHash, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';
import { installOAuthStore, OAuthStore } from './helpers/oauth-store.helper';
import { installMcpSessionStore } from './helpers/mcp-test-utils';
import {
  initializeRpc,
  initializedNotification,
  mcpPost,
  toolCallRpc,
  toolsListRpc,
} from './helpers/mcp-rpc.helper';

const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

/**
 * End to end, through the real HTTP routes, guard and controller:
 * admin-registered public client → authorize → consent → token (form) →
 * MCP initialize → tools/list → tools/call → refresh → revoke.
 */
describe('MCP OAuth flow (end to end)', () => {
  let context: TestContext;
  let store: OAuthStore;
  let sessions: Map<string, any>;
  let appUrl: string;
  let mcpResource: string;

  const REDIRECT = 'http://127.0.0.1/callback';
  const REDIRECT_WITH_PORT = 'http://127.0.0.1:53682/callback';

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
    sessions = installMcpSessionStore(context.prismaMock.mcpSession, new Map());
    context.prismaMock.ontology.findMany.mockResolvedValue([
      {
        id: ONTOLOGY_ID,
        name: 'Sales',
        description: 'Sales data',
        status: 'ready',
        semanticModel: { tableCount: 4, relationshipCount: 3 },
      },
    ]);
  });

  const http = () => request(context.app.getHttpServer());

  async function connect(user: TestUser, clientId: string) {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const authorize = await http()
      .get('/api/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT_WITH_PORT,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: 'ontologies:read data_agent:read offline_access',
        state: 'xyz',
        resource: mcpResource,
      })
      .redirects(0)
      .expect(302);
    const consent = new URL(authorize.headers.location);
    expect(`${consent.origin}${consent.pathname}`).toBe(`${appUrl}/oauth/consent`);
    const requestId = consent.searchParams.get('request')!;

    const view = await http()
      .get(`/api/oauth/requests/${requestId}`)
      .set(authHeader(user.accessToken))
      .expect(200);
    expect(view.body.data.client.name).toBe('Claude Code (test)');
    expect(view.body.data.client.redirectHost).toBe('127.0.0.1:53682');

    const decision = await http()
      .post(`/api/oauth/requests/${requestId}/decision`)
      .set(authHeader(user.accessToken))
      .send({ approve: true })
      .expect(200);
    const back = new URL(decision.body.data.redirectTo);
    expect(`${back.origin}${back.pathname}`).toBe('http://127.0.0.1:53682/callback');
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(appUrl);

    const token = await http()
      .post('/api/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        code_verifier: codeVerifier,
        redirect_uri: REDIRECT_WITH_PORT,
        client_id: clientId,
        resource: mcpResource,
      })
      .expect(200);
    expect(token.headers['cache-control']).toBe('no-store');
    return token.body as { access_token: string; refresh_token: string; scope: string };
  }

  it('connects, uses the MCP tools, refreshes, and stops working once revoked', async () => {
    const admin = await createMockAdminUser(context);
    const user = await createMockContributorUser(context);

    // 1. The admin registers a public client
    const created = await http()
      .post('/api/oauth/clients')
      .set(authHeader(admin.accessToken))
      .send({ name: 'Claude Code (test)', redirectUris: [REDIRECT], type: 'public' })
      .expect(201);
    const clientId: string = created.body.data.client.clientId;
    expect(clientId).toMatch(/^kn_[0-9A-Za-z]{24}$/);
    expect(created.body.data.clientSecret).toBeUndefined();

    // 2. authorize → consent → token
    const tokens = await connect(user, clientId);
    expect(tokens.scope).toBe('ontologies:read data_agent:read');

    // 3. MCP initialize → tools/list → tools/call list_ontologies
    const init = await mcpPost(context.app.getHttpServer(), tokens.access_token, initializeRpc());
    expect(init.status).toBe(200);
    expect(init.message.result.serverInfo).toBeDefined();
    const sessionId = init.headers['mcp-session-id'];
    expect(sessions.get(sessionId)).toEqual(
      expect.objectContaining({ userId: user.id, scopes: ['ontologies:read', 'data_agent:read'] }),
    );
    const notified = await mcpPost(context.app.getHttpServer(), tokens.access_token, initializedNotification, sessionId);
    expect(notified.status).toBe(202);

    const list = await mcpPost(context.app.getHttpServer(), tokens.access_token, toolsListRpc(), sessionId);
    expect(list.status).toBe(200);
    expect(list.message.result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(['list_ontologies', 'get_ontology', 'get_dataset_schema', 'list_concepts', 'get_concept', 'ask_question']),
    );

    const call = await mcpPost(
      context.app.getHttpServer(),
      tokens.access_token,
      toolCallRpc('list_ontologies'),
      sessionId,
    );
    expect(call.status).toBe(200);
    expect(call.message.result.isError).toBeFalsy();
    expect(call.message.result.structuredContent.ontologies[0]).toEqual(
      expect.objectContaining({ id: ONTOLOGY_ID, name: 'Sales', datasetCount: 4 }),
    );
    expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'mcp.tool_called',
        meta: { tool: 'list_ontologies', clientId, outcome: 'success' },
      }),
    });

    // 4. refresh (rotated) → the new access token works on the same session
    const refreshed = await http()
      .post('/api/oauth/token')
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId })
      .expect(200);
    expect(refreshed.body.refresh_token).not.toBe(tokens.refresh_token);
    const again = await mcpPost(
      context.app.getHttpServer(),
      refreshed.body.access_token,
      toolCallRpc('list_ontologies', {}, 4),
      sessionId,
    );
    expect(again.status).toBe(200);

    // 5. The user disconnects the app (revokes the grant)
    const grants = await http().get('/api/oauth/grants').set(authHeader(user.accessToken)).expect(200);
    expect(grants.body.data).toHaveLength(1);
    await http()
      .delete(`/api/oauth/grants/${grants.body.data[0].id}`)
      .set(authHeader(user.accessToken))
      .expect(204);

    // The grant-revoked event closed the session
    expect(sessions.get(sessionId).closedAt).toBeInstanceOf(Date);

    // The access token → 401; the refresh token → invalid_grant
    const after = await mcpPost(
      context.app.getHttpServer(),
      refreshed.body.access_token,
      toolCallRpc('list_ontologies', {}, 5),
      sessionId,
    );
    expect(after.status).toBe(401);
    expect(after.headers['www-authenticate']).toContain('error="invalid_token"');
    await http()
      .post('/api/oauth/token')
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: clientId })
      .expect(400);

    // Reconnecting gives a working token, but the old session stays gone → 404
    const fresh = await connect(user, clientId);
    const stale = await mcpPost(
      context.app.getHttpServer(),
      fresh.access_token,
      toolCallRpc('list_ontologies', {}, 6),
      sessionId,
    );
    expect(stale.status).toBe(404);
    const reinit = await mcpPost(context.app.getHttpServer(), fresh.access_token, initializeRpc());
    expect(reinit.status).toBe(200);
  });
});

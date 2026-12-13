import request from 'supertest';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockTestUser,
  authHeader,
} from './helpers/auth-mock.helper';
import { installOAuthStore, OAuthStore } from './helpers/oauth-store.helper';
import { installMcpSessionStore } from './helpers/mcp-test-utils';
import {
  initializeRpc,
  mcpPost,
  toolCallRpc,
} from './helpers/mcp-rpc.helper';
import { OAuthTokensService } from '../src/oauth/oauth-tokens.service';
import { createMockUserWithRelations } from './fixtures/test-data.factory';

const ALL = 'ontologies:read data_agent:read data_agent:write';

/**
 * The real McpAuthGuard in front of the real (stateless) McpController
 * (MCP.4 #96, MCP.8, contract §4, §6, §10.5).
 */
describe('MCP auth: real guard and controller', () => {
  let context: TestContext;
  let store: OAuthStore;
  let appUrl: string;
  let prm: string;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    appUrl = context.module.get(ConfigService).get<string>('appUrl')!.replace(/\/+$/, '');
    prm = `${appUrl}/.well-known/oauth-protected-resource/api/data-agent/mcp`;
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    store = installOAuthStore(context.prismaMock);
    installMcpSessionStore(context.prismaMock.mcpSession, new Map());
    context.prismaMock.ontology.findMany.mockResolvedValue([]);
  });

  const server = () => context.app.getHttpServer();

  /** A live grant plus a signed MCP access token for it. */
  async function mcpToken(
    user: { id: string },
    scopes: string[],
    clientOverrides: Record<string, unknown> = {},
  ) {
    const client = store.addClient({
      clientId: `kn_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      ...clientOverrides,
    });
    const grant = {
      id: randomUUID(),
      userId: user.id,
      oauthClientId: client.id,
      scopes,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastUsedAt: null,
      revokedAt: null as Date | null,
    };
    store.grants.set(grant.id, grant);
    const token = await context.module
      .get(OAuthTokensService)
      .signAccessToken(user.id, client, grant, scopes);
    return { token, client, grant };
  }

  /** initialize, returning the session id. */
  async function initialize(token: string): Promise<string> {
    const res = await mcpPost(server(), token, initializeRpc());
    expect(res.status).toBe(200);
    const sessionId = res.headers['mcp-session-id'];
    expect(sessionId).toBeTruthy();
    return sessionId;
  }

  describe('401 without a valid MCP token', () => {
    it.each(['post', 'get', 'delete'] as const)(
      '%s without a token → 401 with the discovery challenge',
      async (method) => {
        const res = await (request(server()) as any)[method]('/api/data-agent/mcp').expect(401);
        expect(res.headers['www-authenticate']).toBe(
          `Bearer resource_metadata="${prm}", scope="${ALL}"`,
        );
      },
    );

    it('a web session token is refused', async () => {
      const user = await createMockAdminUser(context);
      const res = await request(server())
        .post('/api/data-agent/mcp')
        .set(authHeader(user.accessToken))
        .send(initializeRpc())
        .expect(401);
      expect(res.headers['www-authenticate']).toContain('error="invalid_token"');
      expect(res.headers['www-authenticate']).toContain(`resource_metadata="${prm}"`);
      expect(res.body.error).toBe('invalid_token');
    });

    it('a token for another audience is refused', async () => {
      const user = await createMockContributorUser(context);
      const { grant, client } = await mcpToken(user, ['ontologies:read']);
      const token = await context.module.get(JwtService).signAsync(
        { sub: user.id, token_use: 'mcp', scope: 'ontologies:read', client_id: client.clientId, gid: grant.id },
        { audience: 'https://other.example/mcp', issuer: appUrl },
      );
      expect((await mcpPost(server(), token, initializeRpc())).status).toBe(401);
    });

    it('a revoked grant, a disabled client or an inactive user is refused', async () => {
      const user = await createMockContributorUser(context);
      const a = await mcpToken(user, ['ontologies:read']);
      a.grant.revokedAt = new Date();
      expect((await mcpPost(server(), a.token, initializeRpc())).status).toBe(401);

      const b = await mcpToken(user, ['ontologies:read'], { disabledAt: new Date() });
      expect((await mcpPost(server(), b.token, initializeRpc())).status).toBe(401);

      const inactive = await createMockTestUser(context, { isActive: false });
      const c = await mcpToken(inactive, ['ontologies:read']);
      expect((await mcpPost(server(), c.token, initializeRpc())).status).toBe(401);
    });

    it("a token naming another user's grant is refused", async () => {
      const user = await createMockContributorUser(context);
      const other = await createMockContributorUser(context);
      const { grant, client } = await mcpToken(other, ['ontologies:read']);
      const token = await context.module
        .get(OAuthTokensService)
        .signAccessToken(user.id, client, grant, ['ontologies:read']);
      expect((await mcpPost(server(), token, initializeRpc())).status).toBe(401);
    });
  });

  describe('a valid token reaches the stateless controller', () => {
    it('initialize issues a session; tools/call works on it', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['ontologies:read']);
      const sessionId = await initialize(token);
      const res = await mcpPost(server(), token, toolCallRpc('list_ontologies'), sessionId);
      expect(res.status).toBe(200);
      expect(res.message.result.isError).toBeFalsy();
      expect(res.message.result.structuredContent).toEqual({ ontologies: [] });
    });
  });

  describe('step-up (contract §10.5)', () => {
    it('other clients: a tools/call without the scope → 403 listing every scope needed', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['ontologies:read', 'data_agent:read']);
      const sessionId = await initialize(token);
      const res = await mcpPost(server(), token, toolCallRpc('ask_question', { ontologyId: 'x', question: 'q' }), sessionId);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('insufficient_scope');
      const header = res.headers['www-authenticate'];
      expect(header).toContain('error="insufficient_scope"');
      expect(header).toContain(`scope="${ALL}"`);
      expect(header).toContain(`resource_metadata="${prm}"`);
    });

    it('other clients: resources/read without ontologies:read → 403', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['data_agent:read']);
      const res = await mcpPost(server(), token, {
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: 'knecta://ontologies' },
      });
      expect(res.status).toBe(403);
      expect(res.headers['www-authenticate']).toContain('scope="ontologies:read data_agent:read"');
    });

    it('ChatGPT: the guard lets the call through and the tool answers with _meta["mcp/www_authenticate"]', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['ontologies:read', 'data_agent:read'], {
        clientId: 'https://chatgpt.com/oauth/client.json',
        source: 'metadata_document',
        redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      });
      const sessionId = await initialize(token);
      const res = await mcpPost(
        server(),
        token,
        toolCallRpc('ask_question', { ontologyId: randomUUID(), question: 'q' }),
        sessionId,
      );
      expect(res.status).toBe(200);
      const result = res.message.result;
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('insufficient_scope');
      // An array of WWW-Authenticate values (OpenAI's tool-level form)
      const [header] = result._meta['mcp/www_authenticate'];
      expect(header).toContain('error="insufficient_scope"');
      expect(header).toContain(`scope="${ALL}"`);
    });

    it('ChatGPT: resources/read without the scope also passes the guard (no 403)', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['data_agent:read'], {
        clientId: 'https://chatgpt.com/oauth/client.json',
        redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      });
      const sessionId = await initialize(token);
      const res = await mcpPost(
        server(),
        token,
        { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'knecta://ontologies' } },
        sessionId,
      );
      expect(res.status).toBe(200);
      // The MCP server refuses it itself (error or isError), never with data
      const failed = !!res.message?.error || res.message?.result?.isError === true ||
        JSON.stringify(res.message ?? {}).includes('insufficient_scope');
      expect(failed).toBe(true);
    });

    it('a user whose role loses a permission loses it on the next call', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['ontologies:read', 'data_agent:read', 'data_agent:write']);
      const sessionId = await initialize(token);

      const demoted = createMockUserWithRelations({ id: user.id, email: user.email, roleName: 'viewer' });
      context.prismaMock.user.findUnique.mockResolvedValue(demoted);
      const res = await mcpPost(server(), token, toolCallRpc('ask_question', { ontologyId: 'x', question: 'q' }), sessionId);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('forbidden');
    });
  });

  describe('switches', () => {
    it('MCP disabled → 503 { error: "mcp_disabled" }, even with a valid token', async () => {
      const user = await createMockContributorUser(context);
      const { token } = await mcpToken(user, ['ontologies:read']);
      context.prismaMock.systemSettings.findUnique.mockResolvedValue({
        id: 's',
        key: 'global',
        value: { ui: { allowUserThemeOverride: true }, features: {}, mcp: { enabled: false } },
        version: 1,
        updatedAt: new Date(),
      });
      const res = await mcpPost(server(), token, initializeRpc());
      expect(res.status).toBe(503);
      expect(res.body).toEqual(expect.objectContaining({ error: 'mcp_disabled' }));
    });
  });
});

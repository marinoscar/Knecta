import request from 'supertest';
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
import { FakeFetchTransport } from './helpers/fake-fetch-transport';
import { HostedMcpClient, PROFILES, ProfileName, ALL_SCOPES } from './helpers/hosted-mcp-client';
import { initializeRpc, mcpPost, toolCallRpc } from './helpers/mcp-rpc.helper';
import { nodeSafeFetchTransport } from '../src/oauth/ssrf/safe-fetch';
import { OAuthRegistrationController } from '../src/oauth/oauth-registration.controller';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';
import { ENVIRONMENT_CHOICE } from './helpers/model-choice';
import { testAnswerModel } from './helpers/answer-model';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';
const MAX_OAUTH_MS = 2000;

const ONLY_DATE = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame',
  'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate',
  'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
] as const;

describe('Hosted MCP clients (MCP.10)', () => {
  let context: TestContext;
  let store: OAuthStore;
  let fake: FakeFetchTransport;
  let appUrl: string;
  let user: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    appUrl = context.module.get(ConfigService).get<string>('appUrl')!.replace(/\/+$/, '');
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await closeTestApp(context);
  });

  /** Fresh stores, fake vendor hosts, data for the tools, a fake Data Agent. */
  async function resetWorld() {
    resetPrismaMock();
    setupBaseMocks();
    store = installOAuthStore(context.prismaMock);
    installMcpSessionStore(context.prismaMock.mcpSession, new Map());
    await context.module.get(OAuthRegistrationController).limiter.reset();
    fake = new FakeFetchTransport();
    jest.spyOn(nodeSafeFetchTransport, 'lookup').mockImplementation((h) => fake.lookup(h));
    jest.spyOn(nodeSafeFetchTransport, 'get').mockImplementation((u, a, s) => fake.get(u, a, s));
    user = await createMockContributorUser(context);
    admin = await createMockAdminUser(context);

    context.prismaMock.ontology.findMany.mockResolvedValue([
      { id: ONTOLOGY_ID, name: 'Sales', description: 'Sales data', status: 'ready', semanticModel: { tableCount: 4, relationshipCount: 3 } },
    ]);
    context.prismaMock.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY_ID, name: 'Sales', status: 'ready' });
    (context.module.get(NeoOntologyService).getDatasetsByNames as jest.Mock).mockResolvedValue([
      {
        name: 'orders',
        description: 'Orders',
        source: 'db.public.orders',
        yaml: 'name: orders\nfields:\n  - name: status\n    ai_context:\n      data_type: text\n',
      },
    ]);
    jest.spyOn(context.module.get(SystemSettingsService), 'getSettings').mockResolvedValue({ agentConfigs: {} } as any);
    const dataAgent = context.module.get(DataAgentService);
    jest.spyOn(dataAgent, 'createChat').mockResolvedValue({ id: 'chat-42' } as any);
    jest.spyOn(dataAgent, 'createMessagePair').mockResolvedValue({ userMessage: { id: 'u1' }, assistantMessage: { id: 'a1' } } as any);
    jest.spyOn(dataAgent, 'claimMessage').mockResolvedValue(true);
    jest.spyOn(dataAgent, 'modelForAnswer').mockResolvedValue(ENVIRONMENT_CHOICE);
    jest.spyOn(context.module.get(DataAgentAgentService), 'resolveAnswerModel').mockResolvedValue(testAnswerModel());
    jest.spyOn(context.module.get(DataAgentAgentService), 'executeAgent').mockImplementation(async (_c, _m, _q, _u, onEvent: any) => {
      onEvent({
        type: 'message_complete',
        status: 'complete',
        content: 'Sales were 42.',
        metadata: { stepResults: [], dataLineage: { datasets: ['orders'] } },
      });
    });
  }

  const newClient = (name: ProfileName) =>
    new HostedMcpClient(PROFILES[name], { server: context.app.getHttpServer(), appUrl, fake, user, admin });

  // ==========================================================================
  // Each product, the whole flow
  // ==========================================================================

  describe.each(Object.keys(PROFILES) as ProfileName[])('%s', (name) => {
    let client: HostedMcpClient;
    let oldSessionId: string;
    let oldRefresh: string;

    beforeAll(async () => {
      await resetWorld();
      client = newClient(name);
    });

    afterAll(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('401 → discovery → registration → authorize → consent with a reduced scope set', async () => {
      await client.discover();
      expect(client.challenge).toContain('resource_metadata=');
      expect(client.asMetadata.authorization_response_iss_parameter_supported).toBe(true);
      const clientId = await client.registerClient();
      expect(clientId).toBeTruthy();

      const tokens = await client.connect({ scopes: ['ontologies:read'] });
      expect(tokens.scope).toBe('ontologies:read');
      expect(tokens.token_type).toBe('Bearer');
      expect(tokens.refresh_token).toBeTruthy();
      expect(client.lastConsentView!.scopes.map((s) => s.scope)).toEqual(['ontologies:read']);
      expect(client.lastConsentView!.client.name).toBe(PROFILES[name].displayName);
      const source = { metadata_document: 'metadata_document', dynamic: 'dynamic', admin: 'admin' }[PROFILES[name].registration];
      expect(client.lastConsentView!.client.source).toBe(source);
    });

    it('initialize → tools/list (hints, title, securitySchemes) → read tools work', async () => {
      const init = await client.initialize();
      expect(init.status).toBe(200);
      expect(client.sessionId).toBeTruthy();

      const tools = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['ask_question', 'get_concept', 'get_dataset_schema', 'get_ontology', 'list_concepts', 'list_ontologies']);
      for (const tool of tools) {
        expect(tool.title).toBeTruthy();
        for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
          expect(typeof tool.annotations?.[hint]).toBe('boolean');
        }
        expect(tool._meta.securitySchemes).toEqual([{ type: 'oauth2', scopes: expect.any(Array) }]);
        expect(tool._meta.securitySchemes[0].scopes).toHaveLength(1);
      }
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      expect(byName.ask_question._meta.securitySchemes[0].scopes).toEqual(['data_agent:write']);
      expect(byName.list_ontologies._meta.securitySchemes[0].scopes).toEqual(['ontologies:read']);
      expect(byName.ask_question.annotations.readOnlyHint).toBe(false);
      expect(byName.list_ontologies.annotations.readOnlyHint).toBe(true);

      const list = await client.callTool('list_ontologies');
      expect(list.status).toBe(200);
      expect(list.message.result.isError).toBeFalsy();
      expect(list.message.result.structuredContent.ontologies[0]).toEqual(expect.objectContaining({ id: ONTOLOGY_ID, name: 'Sales' }));

      const schema = await client.callTool('get_dataset_schema', { ontologyId: ONTOLOGY_ID, dataset: 'orders' }, 11);
      expect(schema.message.result.isError).toBeFalsy();
      expect(schema.message.result.structuredContent.columns).toEqual([
        { name: 'status', type: 'text', description: '', nullable: null },
      ]);
    });

    it('ask_question triggers step-up in this product\'s style', async () => {
      const res = await client.callTool('ask_question', { ontologyId: ONTOLOGY_ID, question: 'Total sales?' }, 12);
      const scopes = client.stepUpScopes(res);
      expect(scopes).not.toBeNull();
      // Granted and missing scopes are all listed
      expect(scopes).toContain('ontologies:read');
      expect(scopes).toContain('data_agent:write');
      if (PROFILES[name].stepUp === 'http-403') {
        expect(res.status).toBe(403);
        expect(res.headers['www-authenticate']).toContain('resource_metadata=');
      } else {
        expect(res.status).toBe(200);
        expect(res.message.result.content[0].text).toContain('insufficient_scope');
      }
    });

    it('re-consent shows the earlier scope as granted; ask_question then works', async () => {
      const probe = await client.callTool('ask_question', { ontologyId: ONTOLOGY_ID, question: 'Total sales?' }, 13);
      const needed = client.stepUpScopes(probe)!;
      const tokens = await client.connect({ scopes: needed });
      const view = client.lastConsentView!;
      expect(view.scopes.find((s) => s.scope === 'ontologies:read')!.previouslyGranted).toBe(true);
      expect(view.scopes.find((s) => s.scope === 'data_agent:write')!.previouslyGranted).toBe(false);
      expect(view.coveredByExistingGrant).toBe(false);
      // The grant holds the union, and the new access token carries all of it
      expect(tokens.scope.split(' ').sort()).toEqual(['data_agent:write', 'ontologies:read']);
      expect([...store.grants.values()][0].scopes.sort()).toEqual(['data_agent:write', 'ontologies:read']);

      // One grant per user and client, widened
      expect([...store.grants.values()]).toHaveLength(1);

      const init = await client.initialize();
      expect(init.status).toBe(200);
      const ask = await client.callTool('ask_question', { ontologyId: ONTOLOGY_ID, question: 'Total sales?' }, 14);
      expect(ask.status).toBe(200);
      expect(ask.message.result.isError).toBeFalsy();
      expect(ask.message.result.structuredContent).toEqual(
        expect.objectContaining({ chatId: 'chat-42', answer: 'Sales were 42.', status: 'complete' }),
      );
      oldSessionId = client.sessionId!;
      oldRefresh = client.tokens!.refresh_token;
    });

    it('expiry → refresh works → reusing the old refresh token revokes the grant', async () => {
      const first = client.tokens!;
      jest.useFakeTimers({ now: Date.now(), doNotFake: [...ONLY_DATE] });
      jest.setSystemTime(Date.now() + 16 * 60_000);

      const expired = await client.rpc(toolCallRpc('list_ontologies', {}, 20));
      expect(expired.status).toBe(401);
      expect(expired.headers['www-authenticate']).toContain('error="invalid_token"');

      const refreshed = await client.refresh(first.refresh_token);
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.refresh_token).not.toBe(first.refresh_token);
      const ok = await client.rpc(toolCallRpc('list_ontologies', {}, 21), refreshed.body.access_token);
      expect(ok.status).toBe(200);

      // The old (rotated) refresh token is used again: the whole grant is revoked
      const reuse = await client.refresh(first.refresh_token);
      expect(reuse.status).toBe(400);
      expect(reuse.body.error).toBe('invalid_grant');
      const after = await client.rpc(toolCallRpc('list_ontologies', {}, 22), refreshed.body.access_token);
      expect(after.status).toBe(401);
      const stillBad = await client.refresh(refreshed.body.refresh_token);
      expect(stillBad.status).toBe(400);
      expect(context.prismaMock.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'oauth.refresh_reuse_detected' }),
      });
      jest.useRealTimers();

      // Connecting again works, but the old session is gone: 404
      const fresh = await client.connect({ scopes: ALL_SCOPES });
      const stale = await client.rpc(toolCallRpc('list_ontologies', {}, 23), fresh.access_token, oldSessionId);
      expect(stale.status).toBe(404);
      expect(oldRefresh).toBeTruthy();
      const reinit = await client.initialize();
      expect(reinit.status).toBe(200);
    });

    it('disconnect via DELETE /api/oauth/grants/:id → 401', async () => {
      const grants = await request(context.app.getHttpServer()).get('/api/oauth/grants').set(authHeader(user.accessToken)).expect(200);
      expect(grants.body.data).toHaveLength(1);
      await request(context.app.getHttpServer())
        .delete(`/api/oauth/grants/${grants.body.data[0].id}`)
        .set(authHeader(user.accessToken))
        .expect(204);
      const res = await client.rpc(toolCallRpc('list_ontologies', {}, 30));
      expect(res.status).toBe(401);
      expect((await client.refresh()).status).toBe(400);
    });

    it(`every OAuth endpoint answered in under ${MAX_OAUTH_MS} ms`, () => {
      expect(client.timings.length).toBeGreaterThan(8);
      for (const t of client.timings) {
        expect({ label: t.label, fast: t.ms < MAX_OAUTH_MS }).toEqual({ label: t.label, fast: true });
      }
    });
  });

  // ==========================================================================
  // Product specifics
  // ==========================================================================

  describe('product specifics', () => {
    beforeAll(resetWorld);

    it('claude-code: a different loopback port on the second connection still works', async () => {
      const client = newClient('claude-code');
      await client.discover();
      await client.registerClient();
      const a = await client.connect({ scopes: ['ontologies:read'], redirectUri: 'http://127.0.0.1:41001/callback' });
      const b = await client.connect({ scopes: ['ontologies:read'], redirectUri: 'http://127.0.0.1:52002/callback' });
      expect(a.access_token).toBeTruthy();
      expect(b.access_token).toBeTruthy();
      expect(client.lastRedirectUri).toBe('http://127.0.0.1:52002/callback');
    });

    it('chatgpt: private_key_jwt is used and the JWKS comes through the SSRF-checked fetcher', async () => {
      const client = newClient('chatgpt');
      await client.discover();
      await client.registerClient();
      await client.connect({ scopes: ['ontologies:read'] });
      expect(fake.requests.some((r) => r.url === 'https://chatgpt.com/oauth/jwks.json')).toBe(true);
      expect(client.asMetadata.token_endpoint_auth_methods_supported).toContain('private_key_jwt');
    });

    it('m365-copilot: dynamic registration with client_secret_basic returns a secret; a wrong one is refused', async () => {
      const client = newClient('m365-copilot');
      await client.discover();
      await client.registerClient();
      expect(client.clientSecret).toBeTruthy();
      client.clientSecret = 'wrong-secret';
      await expect(client.connect({ scopes: ['ontologies:read'] })).rejects.toThrow(/token/);
    });
  });

  // ==========================================================================
  // Negative cases
  // ==========================================================================

  describe('negative cases', () => {
    beforeEach(resetWorld);

    it('a return address that is not registered goes to the error page, never to the client', async () => {
      const client = newClient('copilot-studio');
      await client.discover();
      await client.registerClient();
      const out = await client.authorize({
        scopes: ['ontologies:read'],
        redirectUri: 'https://evil.example/steal',
        codeChallenge: client.pkce().codeChallenge,
      });
      expect(out.errorCode).toBe('invalid_redirect_uri');
      expect(out.location.startsWith(`${appUrl}/oauth/error`)).toBe(true);
    });

    it('a metadata document whose client_id differs from its URL is refused', async () => {
      const client = newClient('claude');
      await client.discover();
      await client.serveDocument({ client_id: 'https://claude.ai/oauth/other-document' });
      client['clientId'] = PROFILES.claude.documentUrl!;
      const out = await client.authorize({
        scopes: ['ontologies:read'],
        codeChallenge: client.pkce().codeChallenge,
      });
      expect(out.errorCode).toBe('invalid_client');
      expect(store.clients.size).toBe(0);
    });

    it('MCP switched off: 503 on the MCP endpoint and the error page on authorize', async () => {
      const client = newClient('copilot-studio');
      await client.discover();
      await client.registerClient();
      const tokens = await client.connect({ scopes: ['ontologies:read'] });

      jest
        .spyOn(context.module.get(SystemSettingsService), 'getSettings')
        .mockResolvedValue({ agentConfigs: {}, mcp: { enabled: false } } as any);
      const res = await mcpPost(context.app.getHttpServer(), tokens.access_token, initializeRpc());
      expect(res.status).toBe(503);
      expect(res.body).toEqual(expect.objectContaining({ error: 'mcp_disabled' }));
      const out = await client.authorize({ scopes: ['ontologies:read'], codeChallenge: client.pkce().codeChallenge });
      expect(out.errorCode).toBe('mcp_disabled');
    });

    it('a web token on the MCP endpoint is 401', async () => {
      const res = await mcpPost(context.app.getHttpServer(), user.accessToken, initializeRpc());
      expect(res.status).toBe(401);
    });

    it('an MCP token on /api/users is 401', async () => {
      const client = newClient('copilot-studio');
      await client.discover();
      await client.registerClient();
      const tokens = await client.connect({ scopes: ALL_SCOPES });
      await request(context.app.getHttpServer()).get('/api/users').set(authHeader(tokens.access_token)).expect(401);
      await request(context.app.getHttpServer()).get('/api/auth/me').set(authHeader(tokens.access_token)).expect(401);
    });
  });
});

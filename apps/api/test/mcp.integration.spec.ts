import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  TestContext,
  createTestApp,
  closeTestApp,
} from './helpers/test-app.helper';
import {
  createMcpTestApp,
  McpTestApp,
  mcpTokens,
} from './helpers/mcp-test-app.helper';
import {
  FakeMcpClock,
  installMcpSessionStore,
  makeMcpAuth,
} from './helpers/mcp-test-utils';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { McpServerService } from '../src/mcp/mcp-server.service';
import { McpSessionsService } from '../src/mcp/mcp-sessions.service';
import { McpToolsService } from '../src/mcp/mcp-tools.service';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';
import { ENVIRONMENT_CHOICE } from './helpers/model-choice';
import { testAnswerModel } from './helpers/answer-model';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';
const ALL_SCOPES = ['ontologies:read', 'data_agent:read', 'data_agent:write'];
const PROTOCOL_VERSION = '2025-06-18';

/** Registers a token for an MCP auth context and returns the token */
function token(name: string, overrides: Parameters<typeof makeMcpAuth>[0] = {}) {
  mcpTokens.set(name, makeMcpAuth(overrides));
  return name;
}

async function connect(mcpUrl: URL, bearer: string, sessionId?: string) {
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    sessionId,
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  const client = new Client({ name: 'knecta-test-client', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

/** A raw JSON-RPC POST, for status-code assertions */
function rawPost(
  mcpUrl: URL,
  bearer: string,
  body: unknown,
  sessionId?: string,
) {
  return fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${bearer}`,
      'mcp-protocol-version': PROTOCOL_VERSION,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
}

const listToolsRpc = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} };

describe('MCP Integration', () => {
  let sessionRows: Map<string, any>;

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    sessionRows = installMcpSessionStore(prismaMock.mcpSession, new Map());
    prismaMock.auditEvent.create.mockResolvedValue({});
    mcpTokens.clear();
  });

  describe('real McpAuthGuard', () => {
    let context: TestContext;

    beforeAll(async () => {
      context = await createTestApp({ useMockDatabase: true });
    });

    afterAll(async () => {
      await closeTestApp(context);
    });

    it.each(['post', 'get', 'delete'] as const)(
      '%s returns 401 with WWW-Authenticate without a token',
      async (method) => {
        const response = await request(context.app.getHttpServer())
          [method]('/api/data-agent/mcp')
          .expect(401);
        expect(response.headers['www-authenticate']).toContain('resource_metadata=');
        expect(response.headers['www-authenticate']).toContain('api/data-agent/mcp');
      },
    );

    it('exports McpSessionsService from McpModule for the OAuth module', () => {
      expect(context.module.get(McpSessionsService)).toBeDefined();
      expect(context.module.get(McpSessionsService).closeForGrant).toBeInstanceOf(Function);
      expect(context.module.get(McpServerService)).toBeDefined();
    });
  });

  describe('with an MCP auth context', () => {
    let t: McpTestApp;
    const clients: Client[] = [];

    beforeAll(async () => {
      t = await createMcpTestApp();
    });

    afterAll(async () => {
      await t.app.close();
    });

    afterEach(async () => {
      while (clients.length) {
        await clients.pop()!.close().catch(() => undefined);
      }
      jest.restoreAllMocks();
    });

    const open = async (bearer: string) => {
      const c = await connect(t.mcpUrl, bearer);
      clients.push(c.client);
      return c;
    };

    describe('tools/list (MCP.7)', () => {
      it('returns the six tools with schemas, titles, annotations and securitySchemes', async () => {
        const { client } = await open(token('all'));
        const { tools } = await client.listTools();

        expect(tools.map((tool) => tool.name).sort()).toEqual([
          'ask_question',
          'get_concept',
          'get_dataset_schema',
          'get_ontology',
          'list_concepts',
          'list_ontologies',
        ]);
        for (const tool of tools) {
          expect(tool.title).toBeTruthy();
          expect(tool.description).toBeTruthy();
          expect(tool.inputSchema.type).toBe('object');
          expect(tool.outputSchema?.type).toBe('object');
          expect(typeof tool.annotations?.readOnlyHint).toBe('boolean');
          expect(tool.annotations?.destructiveHint).toBe(false);
          expect(tool.annotations?.openWorldHint).toBe(false);
          expect((tool._meta as any)?.securitySchemes?.[0]?.type).toBe('oauth2');
        }
        const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
        expect(byName.ask_question.annotations?.readOnlyHint).toBe(false);
        expect(byName.list_ontologies.annotations?.readOnlyHint).toBe(true);
        for (const name of ['list_concepts', 'get_concept']) {
          expect(byName[name].annotations).toEqual(
            expect.objectContaining({ readOnlyHint: true, destructiveHint: false, openWorldHint: false }),
          );
          expect((byName[name]._meta as any).securitySchemes).toEqual([
            { type: 'oauth2', scopes: ['ontologies:read'] },
          ]);
        }
        expect((byName.ask_question._meta as any).securitySchemes).toEqual([
          { type: 'oauth2', scopes: ['data_agent:write'] },
        ]);
        expect(byName.ask_question.inputSchema.required).toEqual(
          expect.arrayContaining(['ontologyId', 'question']),
        );
      });

      it('lists every tool even when the token cannot use them (for step-up)', async () => {
        const { client } = await open(token('none', { scopes: [], permissions: [] }));
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(6);
      });
    });

    describe('scope checks', () => {
      it.each([
        ['list_ontologies', 'ontologies:read', {}],
        ['get_ontology', 'ontologies:read', { ontologyId: ONTOLOGY_ID }],
        ['get_dataset_schema', 'ontologies:read', { ontologyId: ONTOLOGY_ID, dataset: 'orders' }],
        ['list_concepts', 'ontologies:read', { ontologyId: ONTOLOGY_ID }],
        ['get_concept', 'ontologies:read', { ontologyId: ONTOLOGY_ID, name: 'Customer' }],
        ['ask_question', 'data_agent:write', { ontologyId: ONTOLOGY_ID, question: 'Total sales?' }],
      ])('%s refuses without %s', async (name, scope, args) => {
        const granted = ALL_SCOPES.filter((s) => s !== scope);
        const { client } = await open(token('partial', { scopes: granted, permissions: granted }));
        const result: any = await client.callTool({ name, arguments: args });

        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(`insufficient_scope: needs ${scope}`);
        const challenge: string = result._meta['mcp/www_authenticate'][0];
        expect(challenge).toContain('Bearer error="insufficient_scope"');
        expect(challenge).toContain(`scope="${ALL_SCOPES.join(' ')}"`);
        expect(prismaMock.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            action: 'mcp.tool_called',
            meta: { tool: name, clientId: 'client-abc', outcome: 'insufficient_scope' },
          }),
        });
      });

      it('keeps the resources, behind ontologies:read', async () => {
        const { client } = await open(
          token('agent-only', { scopes: ['data_agent:write'], permissions: ['data_agent:write'] }),
        );
        await expect(client.readResource({ uri: 'knecta://ontologies' })).rejects.toThrow(
          /insufficient_scope/,
        );

        prismaMock.ontology.findMany.mockResolvedValue([]);
        prismaMock.ontology.count.mockResolvedValue(0);
        const { client: allowed } = await open(token('all'));
        const { resources } = await allowed.listResources();
        expect(resources.map((r) => r.uri)).toContain('knecta://ontologies');
        const read = await allowed.readResource({ uri: 'knecta://ontologies' });
        expect(read.contents[0].uri).toBe('knecta://ontologies');
      });

      it('resources leave a switched-off ontology out and read it like an unknown one', async () => {
        prismaMock.ontology.findMany.mockResolvedValue([]);
        prismaMock.ontology.count.mockResolvedValue(0);
        const { client } = await open(token('all'));
        await client.readResource({ uri: 'knecta://ontologies' });
        expect(prismaMock.ontology.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { AND: [{ dataAgentEnabled: true }, expect.anything()] } }),
        );

        t.neoOntologyMock.listDatasets.mockClear();
        t.neoOntologyMock.getDatasetsByNames.mockClear();
        const off = {
          id: ONTOLOGY_ID,
          name: 'Sales',
          status: 'ready',
          dataAgentEnabled: false,
          semanticModel: { name: 'M', status: 'ready' },
        };
        const reads = [
          `knecta://ontologies/${ONTOLOGY_ID}`,
          `knecta://ontologies/${ONTOLOGY_ID}/datasets/orders`,
        ];
        for (const uri of reads) {
          prismaMock.ontology.findUnique.mockResolvedValueOnce(null);
          const unknown = await client.readResource({ uri }).catch((e: Error) => e.message);
          prismaMock.ontology.findUnique.mockResolvedValueOnce(off);
          const switchedOff = await client.readResource({ uri }).catch((e: Error) => e.message);
          expect(typeof switchedOff).toBe('string');
          expect(switchedOff).toEqual(unknown);
        }
        expect(t.neoOntologyMock.listDatasets).not.toHaveBeenCalled();
        expect(t.neoOntologyMock.getDatasetsByNames).not.toHaveBeenCalled();
      });
    });

    describe('read tools', () => {
      it('list_ontologies returns structured content and a text summary', async () => {
        prismaMock.ontology.findMany.mockResolvedValue([
          {
            id: ONTOLOGY_ID,
            name: 'Sales',
            description: 'Sales data',
            status: 'ready',
            semanticModel: { tableCount: 4, relationshipCount: 3 },
          },
        ]);
        const { client } = await open(token('all'));
        const result: any = await client.callTool({ name: 'list_ontologies', arguments: {} });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({
          ontologies: [
            {
              id: ONTOLOGY_ID,
              name: 'Sales',
              description: 'Sales data',
              status: 'ready',
              datasetCount: 4,
              relationshipCount: 3,
            },
          ],
        });
        expect(result.content[0].type).toBe('text');
        expect(result.content[0].text).toContain('Sales');
        expect(prismaMock.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            action: 'mcp.tool_called',
            meta: { tool: 'list_ontologies', clientId: 'client-abc', outcome: 'success' },
          }),
        });
      });

      it('get_dataset_schema returns columns without sample values', async () => {
        prismaMock.ontology.findUnique.mockResolvedValue({
          id: ONTOLOGY_ID,
          name: 'Sales',
          status: 'ready',
        });
        t.neoOntologyMock.getDatasetsByNames.mockResolvedValue([
          {
            name: 'orders',
            description: 'Orders',
            source: 'db.public.orders',
            yaml: 'name: orders\nfields:\n  - name: status\n    ai_context:\n      data_type: text\n      sample_data: [VISIBLE_SAMPLE]\n',
          },
        ]);
        const { client } = await open(token('all'));
        const result: any = await client.callTool({
          name: 'get_dataset_schema',
          arguments: { ontologyId: ONTOLOGY_ID, dataset: 'orders' },
        });
        expect(result.structuredContent.columns).toEqual([
          { name: 'status', type: 'text', description: '', nullable: null },
        ]);
        expect(JSON.stringify(result)).not.toContain('VISIBLE_SAMPLE');
      });

      it('leaves a switched-off ontology out of list_ontologies, even with includeAll', async () => {
        prismaMock.ontology.findMany.mockResolvedValue([]);
        const { client } = await open(token('all'));
        await client.callTool({ name: 'list_ontologies', arguments: {} });
        await client.callTool({ name: 'list_ontologies', arguments: { includeAll: true } });
        const wheres = prismaMock.ontology.findMany.mock.calls.map((c: any[]) => c[0].where);
        // AND holds the filter of the caller's access (#1381)
        expect(wheres).toEqual([
          { status: 'ready', dataAgentEnabled: true, AND: [expect.anything()] },
          { status: { not: 'deleting' }, dataAgentEnabled: true, AND: [expect.anything()] },
        ]);
      });

      it('answers a switched-off ontology like an unknown one (get_ontology, get_dataset_schema, ask_question)', async () => {
        const dataAgent = t.module.get(DataAgentService);
        const createChat = jest.spyOn(dataAgent, 'createChat');
        t.neoOntologyMock.getDatasetsByNames.mockClear();
        t.neoOntologyMock.listDatasets.mockClear();
        const { client } = await open(token('all'));
        const calls = [
          { name: 'get_ontology', arguments: { ontologyId: ONTOLOGY_ID } },
          { name: 'get_dataset_schema', arguments: { ontologyId: ONTOLOGY_ID, dataset: 'orders' } },
          { name: 'ask_question', arguments: { ontologyId: ONTOLOGY_ID, question: 'Revenue?' } },
        ];
        for (const call of calls) {
          prismaMock.ontology.findUnique.mockResolvedValueOnce(null);
          const unknown: any = await client.callTool(call);
          prismaMock.ontology.findUnique.mockResolvedValueOnce({
            id: ONTOLOGY_ID,
            name: 'Sales',
            status: 'ready',
            dataAgentEnabled: false,
          });
          const off: any = await client.callTool(call);
          expect(off).toEqual(unknown);
          expect(off.isError).toBe(true);
          expect(off.content[0].text).toMatch(/^not_found:/);
        }
        expect(createChat).not.toHaveBeenCalled();
        expect(t.neoOntologyMock.getDatasetsByNames).not.toHaveBeenCalled();
        expect(t.neoOntologyMock.listDatasets).not.toHaveBeenCalled();
      });
    });

    describe('ask_question with a fake agent', () => {
      const setupAgent = (
        mcp: Record<string, unknown>,
        run: (onEvent: (e: any) => void) => Promise<void>,
      ) => {
        prismaMock.ontology.findUnique.mockResolvedValue({
          id: ONTOLOGY_ID,
          name: 'Sales',
          status: 'ready',
        });
        jest
          .spyOn(t.module.get(SystemSettingsService), 'getSettings')
          .mockResolvedValue({ agentConfigs: {}, mcp } as any);
        const dataAgent = t.module.get(DataAgentService);
        const createChat = jest
          .spyOn(dataAgent, 'createChat')
          .mockResolvedValue({ id: 'chat-42' } as any);
        jest
          .spyOn(dataAgent, 'createMessagePair')
          .mockResolvedValue({ userMessage: { id: 'u1' }, assistantMessage: { id: 'a1' } } as any);
        jest.spyOn(dataAgent, 'claimMessage').mockResolvedValue(true);
        jest.spyOn(dataAgent, 'modelForAnswer').mockResolvedValue(ENVIRONMENT_CHOICE);
        jest.spyOn(t.module.get(DataAgentAgentService), 'resolveAnswerModel').mockResolvedValue(testAnswerModel());
        jest
          .spyOn(t.module.get(DataAgentAgentService), 'executeAgent')
          .mockImplementation(async (_c, _m, _q, _u, onEvent) => run(onEvent));
        return { createChat };
      };

      it('sends progress notifications and returns the answer; the chat shows the client name', async () => {
        const { createChat } = setupAgent({}, async (onEvent) => {
          onEvent({ type: 'phase_start', phase: 'planner', description: 'Planning the analysis' });
          onEvent({ type: 'phase_start', phase: 'executor', description: 'Executing queries' });
          onEvent({
            type: 'message_complete',
            status: 'complete',
            content: 'Sales were 42.',
            metadata: { stepResults: [], dataLineage: { datasets: ['orders'] } },
          });
        });
        const { client } = await open(token('all', { clientName: 'ChatGPT' }));
        const progress: Array<{ progress: number; message?: string }> = [];
        const result: any = await client.callTool(
          { name: 'ask_question', arguments: { ontologyId: ONTOLOGY_ID, question: 'Total sales?' } },
          undefined,
          { onprogress: (p) => progress.push(p) },
        );

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({
          chatId: 'chat-42',
          answer: 'Sales were 42.',
          status: 'complete',
          model: 'test-model',
          lineage: { datasets: ['orders'] },
        });
        expect(progress.map((p) => p.message)).toEqual([
          'Starting the Data Agent',
          'Planning the analysis',
          'Executing queries',
        ]);
        expect(createChat).toHaveBeenCalledWith(
          expect.objectContaining({ name: '[ChatGPT] Total sales?' }),
          expect.objectContaining({ id: 'user-1' }),
        );
      });

      it('returns status partial with the chat id at mcp.askQuestionTimeoutSeconds', async () => {
        let release!: () => void;
        setupAgent({ askQuestionTimeoutSeconds: 1 }, (onEvent) => {
          onEvent({ type: 'phase_start', phase: 'planner', description: 'Planning' });
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        });
        const { client } = await open(token('all'));
        const started = Date.now();
        const result: any = await client.callTool({
          name: 'ask_question',
          arguments: { ontologyId: ONTOLOGY_ID, question: 'A slow question' },
        });
        const elapsed = Date.now() - started;
        release();

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual(
          expect.objectContaining({ chatId: 'chat-42', status: 'partial' }),
        );
        expect(elapsed).toBeGreaterThanOrEqual(900);
        expect(elapsed).toBeLessThan(10_000);
        expect(prismaMock.auditEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            meta: { tool: 'ask_question', clientId: 'client-abc', outcome: 'partial' },
          }),
        });
      });
    });

    describe('sessions (MCP.8)', () => {
      it('persists the session issued on initialize', async () => {
        const { transport } = await open(token('all'));
        const sessionId = transport.sessionId!;
        expect(sessionId).toBeTruthy();
        expect(sessionRows.get(sessionId)).toMatchObject({
          userId: 'user-1',
          oauthClientId: makeMcpAuth().oauthClientId,
          grantId: makeMcpAuth().grantId,
          scopes: ALL_SCOPES,
          clientInfo: { name: 'knecta-test-client', version: '1.0.0' },
          closedAt: null,
        });
        expect(typeof sessionRows.get(sessionId).protocolVersion).toBe('string');
      });

      it('returns 404 for an unknown session id', async () => {
        const res = await rawPost(t.mcpUrl, token('all'), listToolsRpc, 'not-a-session');
        expect(res.status).toBe(404);
        expect((await res.json()).error.code).toBe(-32001);
      });

      it('returns 400 without a session id on a non-initialize request', async () => {
        const res = await rawPost(t.mcpUrl, token('all'), listToolsRpc);
        expect(res.status).toBe(400);
      });

      it("refuses another user's token on a session (404)", async () => {
        const { transport } = await open(token('alice'));
        const res = await rawPost(
          t.mcpUrl,
          token('bob', { userId: 'user-2' }),
          listToolsRpc,
          transport.sessionId,
        );
        expect(res.status).toBe(404);
        // The owner still can
        const ok = await rawPost(t.mcpUrl, 'alice', listToolsRpc, transport.sessionId);
        expect(ok.status).toBe(200);
      });

      it("refuses another client's token for the same user (404)", async () => {
        const { transport } = await open(token('claude'));
        const res = await rawPost(
          t.mcpUrl,
          token('copilot', { oauthClientId: '99999999-9999-9999-9999-999999999999' }),
          listToolsRpc,
          transport.sessionId,
        );
        expect(res.status).toBe(404);
      });

      it('ends the session on DELETE, then 404', async () => {
        const { client, transport } = await open(token('all'));
        const sessionId = transport.sessionId!;
        await transport.terminateSession();
        expect(sessionRows.get(sessionId).closedAt).toBeInstanceOf(Date);
        const res = await rawPost(t.mcpUrl, 'all', listToolsRpc, sessionId);
        expect(res.status).toBe(404);
        await client.close();
      });

      it('closeForGrant ends the grant sessions (404 afterwards)', async () => {
        const { transport } = await open(token('all'));
        await t.module.get(McpSessionsService).closeForGrant(makeMcpAuth().grantId);
        const res = await rawPost(t.mcpUrl, 'all', listToolsRpc, transport.sessionId);
        expect(res.status).toBe(404);
      });

      it('answers GET with 405 (no standalone stream) and 404 for an unknown session', async () => {
        const { transport } = await open(token('all'));
        const headers = { authorization: 'Bearer all', accept: 'text/event-stream' };
        const ok = await fetch(t.mcpUrl, {
          headers: { ...headers, 'mcp-session-id': transport.sessionId! },
        });
        expect(ok.status).toBe(405);
        const missing = await fetch(t.mcpUrl, {
          headers: { ...headers, 'mcp-session-id': 'gone' },
        });
        expect(missing.status).toBe(404);
      });
    });
  });

  describe('sessions across a restart and the idle timeout', () => {
    it('a session keeps working after an API restart (fresh app, persisted row)', async () => {
      const first = await createMcpTestApp();
      const bearer = token('all');
      const { client, transport } = await connect(first.mcpUrl, bearer);
      const sessionId = transport.sessionId!;
      await client.listTools();
      await first.app.close();

      // Same persisted rows, brand-new application instance
      const second = await createMcpTestApp();
      try {
        expect(sessionRows.has(sessionId)).toBe(true);
        const resumed = await connect(second.mcpUrl, bearer, sessionId);
        const { tools } = await resumed.client.listTools();
        expect(tools).toHaveLength(6);
        expect(resumed.transport.sessionId).toBe(sessionId);
        await resumed.client.close();
      } finally {
        await second.app.close();
      }
    });

    it('an idle session expires and returns 404 (fake clock)', async () => {
      const clock = new FakeMcpClock();
      const t = await createMcpTestApp({ clock });
      try {
        jest
          .spyOn(t.module.get(SystemSettingsService), 'getSettings')
          .mockResolvedValue({ agentConfigs: {}, mcp: { sessionIdleMinutes: 30 } } as any);
        const bearer = token('all');
        const { client, transport } = await connect(t.mcpUrl, bearer);
        const sessionId = transport.sessionId!;

        clock.advanceMinutes(29);
        expect((await rawPost(t.mcpUrl, bearer, listToolsRpc, sessionId)).status).toBe(200);

        // Activity slid the expiry; 29 more minutes is still inside it
        clock.advanceMinutes(29);
        expect((await rawPost(t.mcpUrl, bearer, listToolsRpc, sessionId)).status).toBe(200);

        clock.advanceMinutes(31);
        const expired = await rawPost(t.mcpUrl, bearer, listToolsRpc, sessionId);
        expect(expired.status).toBe(404);
        expect(sessionRows.get(sessionId).closedAt).toBeInstanceOf(Date);
        await client.close().catch(() => undefined);
      } finally {
        jest.restoreAllMocks();
        await t.app.close();
      }
    });

    it('the sweep closes idle sessions', async () => {
      const clock = new FakeMcpClock();
      const t = await createMcpTestApp({ clock });
      try {
        const { client, transport } = await connect(t.mcpUrl, token('all'));
        clock.advanceMinutes(45);
        const swept = await t.module.get(McpSessionsService).sweep();
        expect(swept.expired).toBe(1);
        expect(sessionRows.get(transport.sessionId!).closedAt).toBeInstanceOf(Date);
        await client.close().catch(() => undefined);
      } finally {
        await t.app.close();
      }
    });
  });

  it('tool progress heartbeat is configurable for tests', () => {
    expect(McpToolsService.progressHeartbeatMs).toBeGreaterThan(0);
  });
});

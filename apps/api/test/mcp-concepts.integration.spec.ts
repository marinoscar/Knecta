import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import { mockDeep } from 'jest-mock-extended';
import { fillStore } from './helpers/business-concept-reads.fake';
import { installBusinessStore } from './helpers/business-store.fake';
import { createMcpTestApp, McpTestApp, mcpTokens } from './helpers/mcp-test-app.helper';
import { installMcpSessionStore, makeMcpAuth } from './helpers/mcp-test-utils';
import {
  initializedNotification,
  initializeRpc,
  mcpPost,
  McpRpcResponse,
  toolCallRpc,
  toolsListRpc,
} from './helpers/mcp-rpc.helper';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { makeBusinessLayer, SAMPLE_CONCEPTS } from './fixtures/business-layer.fixture';
import {
  BusinessOntologyReadService,
  describeConcept,
  findConcept,
} from '../src/ontologies/business/business-ontology-read.service';

/**
 * BO.14: the read-only concept tools over the real MCP endpoint (JSON-RPC
 * through the Streamable HTTP transport), with the business layer read
 * service stubbed to a fixture layer. Set MCP_TRANSCRIPT_OUT=<file> to write
 * a Markdown transcript of the exchange.
 */
const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

describe('MCP concept tools (integration, BO.14)', () => {
  let t: McpTestApp;
  let server: any;
  const layer = makeBusinessLayer(ONTOLOGY_ID);
  const transcript: Array<{ title: string; request: unknown; response: McpRpcResponse }> = [];

  beforeAll(async () => {
    t = await createMcpTestApp();
    server = t.app.getHttpServer();
  });

  afterAll(async () => {
    await t.app.close();
    const out = process.env.MCP_TRANSCRIPT_OUT;
    if (out && transcript.length) {
      const body = transcript
        .map(
          ({ title, request, response }) =>
            `### ${title}\n\nRequest:\n\n\`\`\`json\n${JSON.stringify(request, null, 2)}\n\`\`\`\n\n` +
            `Response (HTTP ${response.status}):\n\n\`\`\`json\n${JSON.stringify(response.message, null, 2)}\n\`\`\`\n`,
        )
        .join('\n');
      writeFileSync(
        out,
        '# MCP JSON-RPC transcript: list_concepts and get_concept (BO.14, #216)\n\n' +
          'Captured by `apps/api/test/mcp-concepts.integration.spec.ts` against the real MCP endpoint ' +
          '(`POST /api/data-agent/mcp`, Streamable HTTP) with a fixture business layer.\n\n' +
          body,
      );
    }
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    installMcpSessionStore(prismaMock.mcpSession, new Map());
    prismaMock.auditEvent.create.mockResolvedValue({});
    prismaMock.ontology.findUnique.mockResolvedValue({
      id: ONTOLOGY_ID,
      name: 'Sales',
      description: 'Sales data',
      status: 'ready',
    });
    const stored = mockDeep<PrismaClient>() as any;
    fillStore(installBusinessStore(stored), layer);
    const pages = new BusinessOntologyReadService(stored);
    const read = readService();
    jest.spyOn(read, 'listConcepts').mockImplementation((id, q) => pages.listConcepts(id, q));
    jest.spyOn(read, 'loadLayer');
    jest.spyOn(read, 'getConceptOverview').mockImplementation((id) => pages.getConceptOverview(id));
    jest.spyOn(read, 'getConcept').mockImplementation(async (_id: string, name: string) =>
      describeConcept(layer, findConcept(layer, name)),
    );
    mcpTokens.clear();
  });

  const readService = () => t.module.get(BusinessOntologyReadService, { strict: false });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function session(bearer: string): Promise<string> {
    const init = await mcpPost(server, bearer, initializeRpc());
    expect(init.status).toBe(200);
    const sessionId = init.headers['mcp-session-id'];
    expect(sessionId).toBeTruthy();
    await mcpPost(server, bearer, initializedNotification, sessionId);
    return sessionId;
  }

  async function rpc(title: string, bearer: string, body: any, sessionId: string, record = true) {
    const response = await mcpPost(server, bearer, body, sessionId);
    if (record) transcript.push({ title, request: body, response });
    return response;
  }

  it('tools/list, list_concepts (two pages) and get_concept over JSON-RPC', async () => {
    mcpTokens.set('all', makeMcpAuth());
    const sid = await session('all');

    const list = await rpc('tools/list (response shortened here to the two concept tools; the server lists six)', 'all', toolsListRpc(2), sid);
    expect(list.status).toBe(200);
    const tools = list.message.result.tools;
    const byName = Object.fromEntries(tools.map((tool: any) => [tool.name, tool]));
    for (const name of ['list_concepts', 'get_concept']) {
      expect(byName[name].annotations).toEqual(
        expect.objectContaining({ readOnlyHint: true, destructiveHint: false, openWorldHint: false }),
      );
      expect(byName[name]._meta.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['ontologies:read'] }]);
    }
    // Keep the transcript readable: only the two concept tools
    list.message = {
      ...list.message,
      result: { tools: tools.filter((tool: any) => ['list_concepts', 'get_concept'].includes(tool.name)) },
    };

    const page1 = await rpc(
      'tools/call list_concepts (first page)',
      'all',
      toolCallRpc('list_concepts', { ontologyId: ONTOLOGY_ID, domain: 'Sales', limit: 2 }, 3),
      sid,
    );
    const first = page1.message.result.structuredContent;
    expect(first.concepts.map((c: any) => c.name)).toEqual(['Customer', 'Order']);
    expect(first.concepts.map((c: any) => c.status)).toEqual(['none', 'none']);
    expect(first.total).toBe(3);
    expect(first.nextCursor).toEqual(expect.any(String));

    const page2 = await rpc(
      'tools/call list_concepts (next page)',
      'all',
      toolCallRpc('list_concepts', { ontologyId: ONTOLOGY_ID, domain: 'Sales', limit: 2, cursor: first.nextCursor }, 4),
      sid,
    );
    expect(page2.message.result.structuredContent.concepts.map((c: any) => c.name)).toEqual(['VipCustomer']);
    expect(page2.message.result.structuredContent.nextCursor).toBeNull();

    const concept = await rpc(
      'tools/call get_concept',
      'all',
      toolCallRpc('get_concept', { ontologyId: ONTOLOGY_ID, name: 'Order' }, 5),
      sid,
    );
    expect(concept.message.result.isError).toBeFalsy();
    expect(concept.message.result.structuredContent).toEqual(
      expect.objectContaining({
        name: 'Order',
        description: SAMPLE_CONCEPTS[1].description,
        status: 'none',
        statusReason: 'no_object_mapping',
        relationships: [expect.objectContaining({ key: 'Order.placedBy', sentences: ['Order is placed by Customer', 'Customer places Order'] })],
      }),
    );

    const mapped = await rpc(
      'tools/call get_concept (a mapped concept)',
      'all',
      toolCallRpc('get_concept', { ontologyId: ONTOLOGY_ID, name: 'Product' }, 8),
      sid,
    );
    expect(mapped.message.result.structuredContent).toEqual(
      expect.objectContaining({ name: 'Product', status: 'mapped', statusReason: null }),
    );
    expect(readService().listConcepts).toHaveBeenCalledWith(ONTOLOGY_ID, { domain: 'Sales', query: undefined, offset: 2, limit: 2 });
    expect(readService().loadLayer).not.toHaveBeenCalled();

    // One audit entry per call, with no concept text
    const audits = prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data);
    const toolAudits = audits.filter((d: any) => d.action === 'mcp.tool_called');
    expect(toolAudits.map((d: any) => d.meta)).toEqual([
      { tool: 'list_concepts', clientId: 'client-abc', outcome: 'success' },
      { tool: 'list_concepts', clientId: 'client-abc', outcome: 'success' },
      { tool: 'get_concept', clientId: 'client-abc', outcome: 'success' },
      { tool: 'get_concept', clientId: 'client-abc', outcome: 'success' },
    ]);
    expect(JSON.stringify(toolAudits)).not.toContain(SAMPLE_CONCEPTS[1].description!);
  });

  it('get_ontology carries conceptCount and domains', async () => {
    mcpTokens.set('all', makeMcpAuth());
    const sid = await session('all');
    const res = await rpc('tools/call get_ontology', 'all', toolCallRpc('get_ontology', { ontologyId: ONTOLOGY_ID }, 6), sid, false);
    expect(res.message.result.structuredContent).toEqual(
      expect.objectContaining({ conceptCount: 5, domains: ['Catalog', 'Sales'] }),
    );
  });

  it('a role without ontologies:read gets the final forbidden, with no step-up', async () => {
    mcpTokens.set('role-lost', makeMcpAuth({ scopes: ['ontologies:read'], permissions: [] }));
    const sid = await session('role-lost');
    const res = await rpc(
      'tools/call get_concept without the ontologies:read permission',
      'role-lost',
      toolCallRpc('get_concept', { ontologyId: ONTOLOGY_ID, name: 'Order' }, 7),
      sid,
    );
    expect(res.message.result.isError).toBe(true);
    expect(res.message.result.content[0].text).toBe('forbidden: your Knecta role does not allow ontologies:read');
    expect(res.message.result._meta).toBeUndefined();
  });
});

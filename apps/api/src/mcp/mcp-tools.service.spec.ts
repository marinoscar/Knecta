import { openAccess } from '../../test/helpers/open-access';
import { setAiBudgetGate } from '../ai-usage/ai-usage-context';
import { ProviderNotAvailableException } from '../llm/provider-ref';
import { capReached } from '../../test/helpers/budget-gate';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import {
  askQuestionWaitSeconds,
  McpToolsService,
  MCP_RESEARCH_REPORT_GRACE_SECONDS,
  MCP_RESEARCH_WAIT_CAP_SECONDS,
  MCP_TOOL_DEFINITIONS,
} from './mcp-tools.service';
import { makeMcpAuth } from '../../test/helpers/mcp-test-utils';
import { makeBusinessLayer } from '../../test/fixtures/business-layer.fixture';
import { readerOverLayer } from '../../test/helpers/business-concept-reads.fake';
import { testAnswerModel, testRegisteredModel } from '../../test/helpers/answer-model';
import { ModelNotAvailableException } from '../llm/model-choice.service';
import { ENVIRONMENT_CHOICE, fixedModelChoice } from '../../test/helpers/model-choice';

type Handler = { config: any; cb: (args: any, extra?: any) => Promise<any> };

describe('McpToolsService', () => {
  let prisma: any;
  let neo: any;
  let dataAgent: any;
  let agent: any;
  let models: ReturnType<typeof fixedModelChoice>;
  let systemSettings: any;
  let mcpSettings: { get: jest.Mock };
  let metrics: any;
  let config: any;
  let businessRead: { getConceptOverview: jest.Mock; getConcept: jest.Mock };
  let service: McpToolsService;

  const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';

  const register = (auth = makeMcpAuth()) => {
    const handlers: Record<string, Handler> = {};
    const server = {
      registerTool: (name: string, cfg: any, cb: any) => {
        handlers[name] = { config: cfg, cb };
      },
    };
    service.register(server as any, auth);
    return handlers;
  };

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    prisma.auditEvent.create.mockResolvedValue({});
    prisma.ontology.findUnique.mockResolvedValue({
      id: ONTOLOGY_ID,
      name: 'Sales',
      description: 'Sales data',
      status: 'ready',
    });
    neo = {
      listDatasets: jest.fn().mockResolvedValue([
        { name: 'orders', description: 'Orders', label: '', source: 'db.public.orders' },
      ]),
      getDatasetsByNames: jest.fn().mockResolvedValue([
        {
          name: 'orders',
          description: 'Orders',
          source: 'db.public.orders',
          yaml: [
            'name: orders',
            'fields:',
            '  - name: id',
            '    description: Order id',
            '    ai_context:',
            '      data_type: integer',
            '      is_nullable: false',
            '  - name: status',
            '    label: Status',
            '    ai_context:',
            '      data_type: text',
            '      sample_data: [SECRET_SAMPLE_VALUE]',
          ].join('\n'),
        },
      ]),
      getAllRelationships: jest.fn().mockResolvedValue([
        { fromDataset: 'orders', toDataset: 'customers', name: 'orders_customers', fromColumns: [], toColumns: [] },
      ]),
    };
    dataAgent = {
      createChat: jest.fn().mockResolvedValue({ id: 'chat-1' }),
      createMessagePair: jest.fn().mockResolvedValue({ assistantMessage: { id: 'msg-1' } }),
      claimMessage: jest.fn().mockResolvedValue(true),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
      failAnswer: jest.fn().mockResolvedValue(undefined),
    };
    agent = { executeAgent: jest.fn(), resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()) };
    models = fixedModelChoice();
    systemSettings = { getSettings: jest.fn().mockResolvedValue({ agentConfigs: {} }) };
    mcpSettings = {
      get: jest.fn().mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 }),
    };
    metrics = { toolCalled: jest.fn() };
    config = { get: jest.fn().mockReturnValue('https://knecta.example.com') };
    businessRead = {
      getConceptOverview: jest.fn((id: string) => readerOverLayer(makeBusinessLayer(ONTOLOGY_ID)).getConceptOverview(id)),
      getConcept: jest.fn(),
    };
    service = new McpToolsService(
      prisma,
      neo,
      dataAgent,
      agent,
      models,
      systemSettings,
      mcpSettings as any,
      metrics,
      config,
      businessRead as any,
      openAccess(prisma),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('registration', () => {
    it('registers six tools with titles, all three hints, schemas and securitySchemes', () => {
      const handlers = register();
      expect(Object.keys(handlers).sort()).toEqual(
        ['ask_question', 'get_concept', 'get_dataset_schema', 'get_ontology', 'list_concepts', 'list_ontologies'],
      );
      for (const [name, { config: cfg }] of Object.entries(handlers)) {
        const def = MCP_TOOL_DEFINITIONS[name as keyof typeof MCP_TOOL_DEFINITIONS];
        expect(cfg.title).toBe(def.title);
        expect(cfg.description).toBeTruthy();
        expect(cfg.inputSchema).toBeDefined();
        expect(cfg.outputSchema).toBeDefined();
        expect(cfg.annotations).toEqual(
          expect.objectContaining({
            readOnlyHint: def.readOnly,
            destructiveHint: false,
            openWorldHint: false,
          }),
        );
        expect(cfg._meta.securitySchemes).toEqual([{ type: 'oauth2', scopes: [def.scope] }]);
      }
      expect(handlers.ask_question.config.annotations.readOnlyHint).toBe(false);
    });
  });

  describe('scope checks', () => {
    it.each([
      ['list_ontologies', 'ontologies:read', {}],
      ['get_ontology', 'ontologies:read', { ontologyId: ONTOLOGY_ID }],
      ['get_dataset_schema', 'ontologies:read', { ontologyId: ONTOLOGY_ID, dataset: 'orders' }],
      ['list_concepts', 'ontologies:read', { ontologyId: ONTOLOGY_ID }],
      ['get_concept', 'ontologies:read', { ontologyId: ONTOLOGY_ID, name: 'Customer' }],
      ['ask_question', 'data_agent:write', { ontologyId: ONTOLOGY_ID, question: 'q?' }],
    ])('%s refuses without %s and carries a step-up challenge', async (tool, scope, args) => {
      const granted = ['data_agent:read'];
      const handlers = register(makeMcpAuth({ scopes: granted, permissions: granted }));
      const result = await handlers[tool].cb(args, {});

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(`insufficient_scope: needs ${scope}`);
      const [challenge] = result._meta['mcp/www_authenticate'];
      expect(challenge).toContain('error="insufficient_scope"');
      // All needed scopes: already granted plus the missing one
      const expected = ['ontologies:read', 'data_agent:read', 'data_agent:write'].filter(
        (s) => s === scope || granted.includes(s),
      );
      expect(challenge).toContain(`scope="${expected.join(' ')}"`);
      expect(challenge).toContain(
        'resource_metadata="https://knecta.example.com/.well-known/oauth-protected-resource/api/data-agent/mcp"',
      );
      expect(metrics.toolCalled).toHaveBeenCalledWith(tool, 'insufficient_scope');
      expect(prisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'mcp.tool_called',
          meta: { tool, clientId: 'client-abc', outcome: 'insufficient_scope' },
        }),
      });
      expect(dataAgent.createChat).not.toHaveBeenCalled();
    });

    it('refuses without a step-up challenge when the role, not the token, lacks the scope', async () => {
      const handlers = register(
        makeMcpAuth({ scopes: ['ontologies:read'], permissions: [] }),
      );
      const result = await handlers.list_ontologies.cb({}, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^forbidden:/);
      expect(result._meta).toBeUndefined();
    });
  });

  describe('read tools', () => {
    it('list_ontologies returns ready ontologies with counts', async () => {
      prisma.ontology.findMany.mockResolvedValue([
        {
          id: ONTOLOGY_ID,
          name: 'Sales',
          description: null,
          status: 'ready',
          semanticModel: { tableCount: 3, relationshipCount: 2 },
        },
      ]);
      const result = await register().list_ontologies.cb({}, {});
      expect(prisma.ontology.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: 'ready', dataAgentEnabled: true }) }),
      );
      expect(result.structuredContent).toEqual({
        ontologies: [
          { id: ONTOLOGY_ID, name: 'Sales', description: '', status: 'ready', datasetCount: 3, relationshipCount: 2 },
        ],
      });
      expect(result.content[0].text).toContain('Sales');

      // Switched-off ontologies and those being deleted stay out, includeAll or not
      await register().list_ontologies.cb({ includeAll: true }, {});
      expect(prisma.ontology.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: { not: 'deleting' }, dataAgentEnabled: true }) }),
      );
    });

    it('answers a switched-off ontology exactly like an unknown one', async () => {
      const handlers = register();
      const calls: Array<[string, any]> = [
        ['get_ontology', { ontologyId: ONTOLOGY_ID }],
        ['get_dataset_schema', { ontologyId: ONTOLOGY_ID, dataset: 'orders' }],
        ['ask_question', { ontologyId: ONTOLOGY_ID, question: 'Sales?' }],
      ];
      for (const [tool, args] of calls) {
        prisma.ontology.findUnique.mockResolvedValueOnce(null);
        const unknown = await handlers[tool].cb(args, {});
        prisma.ontology.findUnique.mockResolvedValueOnce({
          id: ONTOLOGY_ID,
          name: 'Sales',
          status: 'ready',
          dataAgentEnabled: false,
        });
        const off = await handlers[tool].cb(args, {});
        expect(off).toEqual(unknown);
        expect(off.isError).toBe(true);
        expect(off.content[0].text).toMatch(/^not_found:/);
        expect(metrics.toolCalled).toHaveBeenLastCalledWith(tool, 'not_found');
      }
      expect(neo.listDatasets).not.toHaveBeenCalled();
      expect(neo.getDatasetsByNames).not.toHaveBeenCalled();
      expect(dataAgent.createChat).not.toHaveBeenCalled();
      expect(agent.executeAgent).not.toHaveBeenCalled();
    });

    it('get_ontology returns datasets with column counts and relationships', async () => {
      const result = await register().get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result.structuredContent).toEqual({
        id: ONTOLOGY_ID,
        name: 'Sales',
        description: 'Sales data',
        status: 'ready',
        datasets: [{ name: 'orders', description: 'Orders', columnCount: 2 }],
        relationships: [{ from: 'orders', to: 'customers', name: 'orders_customers' }],
        conceptCount: 5,
        domains: ['Catalog', 'Sales'],
      });
      expect(businessRead.getConceptOverview).toHaveBeenCalledWith(ONTOLOGY_ID);
    });

    it('get_dataset_schema returns columns and never sample values', async () => {
      const result = await register().get_dataset_schema.cb(
        { ontologyId: ONTOLOGY_ID, dataset: 'orders' },
        {},
      );
      expect(result.structuredContent.columns).toEqual([
        { name: 'id', type: 'integer', description: 'Order id', nullable: false },
        { name: 'status', type: 'text', description: 'Status', nullable: null },
      ]);
      expect(JSON.stringify(result)).not.toContain('SECRET_SAMPLE_VALUE');
    });

    it('get_dataset_schema says what a dataset is read from, and never returns a query (#674)', async () => {
      const table = await register().get_dataset_schema.cb({ ontologyId: ONTOLOGY_ID, dataset: 'orders' }, {});
      expect(table.structuredContent.sourceKind).toBe('table');
      expect(table.structuredContent).not.toHaveProperty('sourceTables');

      neo.getDatasetsByNames.mockResolvedValueOnce([
        {
          name: 'big_customers',
          description: 'Customers worth more than 100',
          source: '',
          sourceKind: 'query',
          sourceTables: ['shop.sales.customers_raw'],
          yaml: 'name: big_customers\nfields:\n  - name: id\n    ai_context:\n      data_type: integer\n',
        },
      ]);
      const query = await register().get_dataset_schema.cb({ ontologyId: ONTOLOGY_ID, dataset: 'big_customers' }, {});
      expect(query.structuredContent).toMatchObject({
        dataset: 'big_customers',
        sourceKind: 'query',
        sourceTables: ['shop.sales.customers_raw'],
        columns: [{ name: 'id', type: 'integer', description: '', nullable: null }],
      });
      expect(JSON.stringify(query)).not.toMatch(/select/i);
    });

    it('a dataset whose query reads several connections is described like any query dataset (#676)', async () => {
      const node = {
        name: 'order_customers',
        description: 'Orders with the customer of the CRM',
        source: '',
        sourceKind: 'query',
        sourceTables: ['shop.public.orders', 'crm.public.customers'],
        sourceKeys: ['shop', 'crm'],
        yaml: 'name: order_customers\nfields:\n  - name: order_id\n    ai_context:\n      data_type: integer\n  - name: name\n',
      };
      neo.getDatasetsByNames.mockResolvedValueOnce([node]);
      const schema = await register().get_dataset_schema.cb({ ontologyId: ONTOLOGY_ID, dataset: 'order_customers' }, {});
      expect(schema.isError).toBeFalsy();
      expect(schema.structuredContent).toMatchObject({
        dataset: 'order_customers',
        sourceKind: 'query',
        sourceTables: ['shop.public.orders', 'crm.public.customers'],
        columns: [
          { name: 'order_id', type: 'integer', description: '', nullable: null },
          { name: 'name', type: 'unknown', description: '', nullable: null },
        ],
      });
      expect(JSON.stringify(schema)).not.toMatch(/select/i);

      neo.listDatasets.mockResolvedValueOnce([{ name: 'order_customers', description: node.description, source: '', sourceKind: 'query', sourceTables: node.sourceTables, sourceKeys: node.sourceKeys }]);
      neo.getDatasetsByNames.mockResolvedValueOnce([node]);
      const ontology = await register().get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(ontology.isError).toBeFalsy();
      expect(ontology.structuredContent.datasets).toEqual([{ name: 'order_customers', description: node.description, columnCount: 2 }]);
      expect(JSON.stringify(ontology)).not.toMatch(/select/i);
    });

    it('returns short error codes for unknown or unready ontologies', async () => {
      prisma.ontology.findUnique.mockResolvedValueOnce(null);
      let result = await register().get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result).toEqual(
        expect.objectContaining({ isError: true, content: [{ type: 'text', text: expect.stringMatching(/^not_found:/) }] }),
      );
      prisma.ontology.findUnique.mockResolvedValueOnce({ id: ONTOLOGY_ID, status: 'creating' });
      result = await register().get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result.content[0].text).toMatch(/^ontology_not_ready:/);
    });

    it('treats an ontology that is being deleted as unknown, also for a question (#747)', async () => {
      prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY_ID, status: 'deleting', dataAgentEnabled: true });
      const tools = register();
      for (const result of [
        await tools.get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {}),
        await tools.ask_question.cb({ ontologyId: ONTOLOGY_ID, question: '¿Cuántos pozos hay?' }, {}),
      ]) {
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/^not_found:/);
      }
    });

    it('never leaks an exception message or stack', async () => {
      neo.listDatasets.mockRejectedValue(new Error('neo4j://secret-host failed\n at stack'));
      const result = await register().get_ontology.cb({ ontologyId: ONTOLOGY_ID }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('internal_error: The tool failed. Try again later.');
      expect(metrics.toolCalled).toHaveBeenCalledWith('get_ontology', 'error');
    });
  });

  describe('the daily token cap (#991)', () => {
    afterEach(() => setAiBudgetGate(null));

    it.each([undefined, 'deep_research'])('ask_question (mode %s) answers budget_exceeded and creates no chat', async (mode) => {
      const auth = makeMcpAuth();
      const gate = capReached();
      const result = await register(auth).ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q', ...(mode ? { mode } : {}) }, {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('budget_exceeded');
      expect(JSON.stringify(result)).toContain('2099-01-02T00:00:00.000Z');
      expect(gate.mock.calls).toEqual([[auth.userId]]);
      expect(dataAgent.createChat).not.toHaveBeenCalled();
      expect(agent.executeAgent).not.toHaveBeenCalled();
      expect(prisma.auditEvent.create.mock.calls.at(-1)[0].data).toMatchObject({ action: 'mcp.tool_called' });
    });

    it('the reading tools are not refused', async () => {
      const gate = capReached();
      const tools = register();
      for (const name of ['list_ontologies', 'get_ontology', 'list_concepts', 'get_dataset_schema'] as const) {
        prisma.ontology.findMany.mockResolvedValue([]);
        const result = await tools[name].cb({ ontologyId: ONTOLOGY_ID, dataset: 'orders', datasetNames: ['orders'] }, {});
        expect(JSON.stringify(result)).not.toContain('budget_exceeded');
      }
      businessRead.getConcept.mockResolvedValue({ name: 'Customer' });
      expect(JSON.stringify(await tools.get_concept.cb({ ontologyId: ONTOLOGY_ID, name: 'Customer', concept: 'Customer' }, {}))).not.toContain('budget_exceeded');
      expect(businessRead.getConcept).toHaveBeenCalled();
      expect(gate).not.toHaveBeenCalled();
    });
  });

  describe('ask_question', () => {
    it.each([undefined, 'deep_research'])('mode %s: a model that goes off before the answer starts is provider_not_available, and ends the answer (#1393)', async (mode) => {
      agent.resolveAnswerModel.mockRejectedValue(new ProviderNotAvailableException());
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q', ...(mode ? { mode } : {}) }, {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('provider_not_available');
      expect(dataAgent.failAnswer.mock.calls).toEqual([['msg-1', 'provider_not_available']]);
      expect(agent.executeAgent).not.toHaveBeenCalled();
    });

    const progressExtra = () => {
      const notifications: any[] = [];
      return {
        notifications,
        extra: {
          _meta: { progressToken: 'tok-1' },
          sendNotification: jest.fn(async (n: any) => {
            notifications.push(n);
          }),
        },
      };
    };

    it('returns no activity: neither the activity events nor metadata.activity reach the MCP answer (DA5.1)', async () => {
      agent.executeAgent.mockImplementation(
        async (_c: string, _m: string, _q: string, _u: string, onEvent: (e: any) => void) => {
          onEvent({ type: 'activity', phase: 'router', kind: 'llm_thinking', detail: { callIndex: 0, text: 'PRIVATE_THINKING' }, atMs: 1 });
          onEvent({
            type: 'message_complete',
            content: 'Revenue grew 10%.',
            status: 'complete',
            metadata: { activity: [{ type: 'activity', phase: 'router', kind: 'llm_thinking', detail: { callIndex: 0, text: 'PRIVATE_THINKING' }, atMs: 1 }] },
          });
        },
      );
      const { extra, notifications } = progressExtra();
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'How did revenue change?' }, extra);
      expect(result.structuredContent).toEqual({ chatId: 'chat-1', answer: 'Revenue grew 10%.', status: 'complete', model: 'test-model' });
      expect(JSON.stringify(result)).not.toMatch(/PRIVATE_THINKING|activity/);
      expect(JSON.stringify(notifications)).not.toContain('PRIVATE_THINKING');
    });

    it('returns no diagnostics: metadata.diagnostics never reaches the MCP answer (DIAG.1, #515)', async () => {
      const diagnostics = {
        context: { schemaVersion: 1, commit: 'PRIVATE_COMMIT', settings: {} },
        signals: [{ code: 'repair_used' }],
        sqlErrors: [{ kind: 'answer', attempt: 'first', category: 'unknown_column', engineCode: '42703', identifiers: ['PRIVATE_FIELD'] }],
      };
      for (const metadata of [
        { diagnostics, dataLineage: { datasets: ['orders'], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 1 } },
        { diagnostics, clarificationQuestions: [{ question: 'Which year?', assumption: '2026' }] },
        { diagnostics, cannotAnswer: { reason: 'no_matching_data' } },
        { diagnostics, mode: 'deep_research', research: { report: { answer: 'EU', findings: [], unanswered: [], assumptions: [], stoppedBy: null } } },
      ]) {
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status: 'complete', content: 'Ten.', metadata });
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Ten?' }, {});
        expect(result.isError).toBeUndefined();
        expect(JSON.stringify(result)).not.toMatch(/diagnostics|PRIVATE_COMMIT|repair_used|sqlErrors|unknown_column|42703|PRIVATE_FIELD/);
      }
    });

    it.each([undefined, 'deep_research' as const])(
      "asks the agent as the token's user and leaves the zone to their profile (mode %p, #1160)",
      async (mode) => {
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status: 'complete', content: 'Ten.', metadata: {} });
        });
        const auth = makeMcpAuth({ userId: 'user-of-the-token' });
        await register(auth).ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Last month?', ...(mode ? { mode } : {}) }, {});
        const args = agent.executeAgent.mock.calls[0];
        expect(args[3]).toBe('user-of-the-token');
        expect(args[7]?.todayZone).toBeUndefined();
      },
    );

    it('creates a chat named with the client, sends progress and returns the answer', async () => {
      agent.executeAgent.mockImplementation(
        async (_c: string, _m: string, _q: string, _u: string, onEvent: (e: any) => void) => {
          onEvent({ type: 'phase_start', phase: 'planner', description: 'Planning the analysis' });
          onEvent({ type: 'phase_start', phase: 'executor', description: 'Executing queries' });
          onEvent({
            type: 'message_complete',
            content: 'Revenue grew 10%.',
            status: 'complete',
            metadata: {
              stepResults: [{ chartSpec: { type: 'bar', title: 'Revenue' } }],
              dataLineage: { datasets: ['orders'], joins: [], timeWindow: null, filters: [], grain: 'month', rowCount: 12 },
            },
          });
        },
      );
      const { extra, notifications } = progressExtra();
      const result = await register().ask_question.cb(
        { ontologyId: ONTOLOGY_ID, question: 'How did revenue change?' },
        extra,
      );

      expect(dataAgent.createChat).toHaveBeenCalledWith(
        expect.objectContaining({ name: '[Claude] How did revenue change?', ontologyId: ONTOLOGY_ID }),
        expect.objectContaining({ id: 'user-1' }),
      );
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({
        chatId: 'chat-1',
        answer: 'Revenue grew 10%.',
        model: 'test-model',
        status: 'complete',
        charts: [{ type: 'bar', title: 'Revenue' }],
        lineage: expect.objectContaining({ datasets: ['orders'] }),
      });
      expect(notifications.map((n) => n.params.message)).toEqual([
        'Starting the Data Agent',
        'Planning the analysis',
        'Executing queries',
      ]);
      const progress = notifications.map((n) => n.params.progress);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));
      expect(notifications.every((n) => n.method === 'notifications/progress' && n.params.progressToken === 'tok-1')).toBe(true);
      expect(metrics.toolCalled).toHaveBeenCalledWith('ask_question', 'success');
      // The audit event never holds the question
      expect(JSON.stringify(prisma.auditEvent.create.mock.calls)).not.toContain('revenue');
    });

    it('returns only the final answer when the agent streams text and early results (DA2.10)', async () => {
      agent.executeAgent.mockImplementation(
        async (_c: string, _m: string, _q: string, _u: string, onEvent: (e: any) => void) => {
          onEvent({ type: 'phase_start', phase: 'executor', description: 'Executing queries' });
          onEvent({ type: 'step_result', stepId: 1, columns: ['month', 'revenue'], rows: [['Jan', 10]], rowCount: 1, truncated: false });
          onEvent({ type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' });
          onEvent({ type: 'message_chunk', content: 'Revenue ' });
          onEvent({ type: 'message_chunk', content: 'grew 10%.' });
          onEvent({ type: 'text', content: 'Revenue grew 10%.' });
          onEvent({ type: 'message_complete', content: 'Revenue grew 10%.', status: 'complete', metadata: {} });
        },
      );
      const { extra, notifications } = progressExtra();
      const result = await register().ask_question.cb(
        { ontologyId: ONTOLOGY_ID, question: 'How did revenue change?' },
        extra,
      );

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ chatId: 'chat-1', answer: 'Revenue grew 10%.', status: 'complete' }),
      );
      // Chunks and early results send no progress notifications of their own
      expect(notifications.map((n) => n.params.message)).toEqual([
        'Starting the Data Agent',
        'Executing queries',
        'Synthesizing answer',
      ]);
    });

    it('returns status partial with the chat id at the configured time limit', async () => {
      jest.useFakeTimers();
      mcpSettings.get.mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 30 });
      let finishAgent!: () => void;
      agent.executeAgent.mockImplementation(
        (_c: string, _m: string, _q: string, _u: string, onEvent: (e: any) => void) => {
          onEvent({ type: 'phase_start', phase: 'planner', description: 'Planning' });
          return new Promise<void>((resolve) => {
            finishAgent = resolve;
          });
        },
      );
      const { extra, notifications } = progressExtra();
      const pending = register().ask_question.cb(
        { ontologyId: ONTOLOGY_ID, question: 'Slow question' },
        extra,
      );

      // Heartbeats keep the client informed while the agent runs
      await jest.advanceTimersByTimeAsync(McpToolsService.progressHeartbeatMs);
      expect(notifications.length).toBeGreaterThanOrEqual(3);

      await jest.advanceTimersByTimeAsync(30_000);
      const result = await pending;
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ chatId: 'chat-1', status: 'partial' }),
      );
      expect(result.content[0].text).toContain('chat-1');
      expect(metrics.toolCalled).toHaveBeenCalledWith('ask_question', 'partial');

      // No more progress after the result, even though the agent keeps going
      const sent = notifications.length;
      await jest.advanceTimersByTimeAsync(60_000);
      finishAgent();
      expect(notifications.length).toBe(sent);
    });

    describe('wait per mode (DRD.2, #448)', () => {
      it('askQuestionWaitSeconds: standard keeps the MCP timeout; research gets its budget plus grace, capped under the proxy', () => {
        expect(MCP_RESEARCH_REPORT_GRACE_SECONDS).toBe(60);
        expect(MCP_RESEARCH_WAIT_CAP_SECONDS).toBe(230);
        expect(askQuestionWaitSeconds(undefined, 120, 300)).toBe(120);
        expect(askQuestionWaitSeconds('standard', 120, 300)).toBe(120);
        expect(askQuestionWaitSeconds('deep_research', 30, 120)).toBe(180);
        expect(askQuestionWaitSeconds('deep_research', 120, 300)).toBe(230);
        expect(askQuestionWaitSeconds('deep_research', 120, 30)).toBe(120);
        expect(askQuestionWaitSeconds('deep_research', 220, 1800)).toBe(230);
        expect(askQuestionWaitSeconds('deep_research', 120, 150)).toBe(210);
      });

      const slowAgent = () => {
        const finish: { fn?: () => void } = {};
        agent.executeAgent.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finish.fn = resolve;
            }),
        );
        return finish;
      };
      const settle = async (p: Promise<any>) => {
        let done = false;
        p.then(() => (done = true));
        await jest.advanceTimersByTimeAsync(0);
        return () => done;
      };

      it('a standard question returns partial at askQuestionTimeoutSeconds even with a long research budget', async () => {
        jest.useFakeTimers();
        mcpSettings.get.mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 30 });
        systemSettings.getSettings.mockResolvedValue({ agentConfigs: {}, dataAgent: { research: { maxDurationSeconds: 600 } } });
        slowAgent();
        const pending = register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q' }, {});
        const isDone = await settle(pending);
        await jest.advanceTimersByTimeAsync(29_999);
        expect(isDone()).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect((await pending).structuredContent).toEqual(expect.objectContaining({ status: 'partial' }));
      });

      it('a deep_research question waits maxDurationSeconds + 60 and keeps the heartbeat', async () => {
        jest.useFakeTimers();
        mcpSettings.get.mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 30 });
        systemSettings.getSettings.mockResolvedValue({ agentConfigs: {}, dataAgent: { research: { maxDurationSeconds: 120 } } });
        slowAgent();
        const { extra, notifications } = progressExtra();
        const pending = register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q', mode: 'deep_research' }, extra);
        const isDone = await settle(pending);
        await jest.advanceTimersByTimeAsync(179_999);
        expect(isDone()).toBe(false);
        // the heartbeat ran the whole time (one start notification plus one every 15 s)
        expect(notifications.length).toBeGreaterThanOrEqual(1 + Math.floor(179_999 / McpToolsService.progressHeartbeatMs));
        await jest.advanceTimersByTimeAsync(1);
        const result = await pending;
        expect(result.structuredContent).toEqual(expect.objectContaining({ chatId: 'chat-1', status: 'partial' }));
        expect(metrics.toolCalled).toHaveBeenCalledWith('ask_question', 'partial');
      });

      it('a deep_research question with the default 300 s budget is capped at 230 s', async () => {
        jest.useFakeTimers();
        mcpSettings.get.mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 });
        slowAgent();
        const pending = register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q', mode: 'deep_research' }, {});
        const isDone = await settle(pending);
        await jest.advanceTimersByTimeAsync(229_999);
        expect(isDone()).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect((await pending).structuredContent).toEqual(expect.objectContaining({ status: 'partial' }));
      });

      it('a deep_research answer that finishes in time is returned, not partial', async () => {
        jest.useFakeTimers();
        mcpSettings.get.mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 30 });
        const finish = slowAgent();
        const pending = register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Q', mode: 'deep_research' }, {});
        await settle(pending);
        await jest.advanceTimersByTimeAsync(200_000);
        finish.fn!();
        const result = await pending;
        expect((result.structuredContent as any)?.status).not.toBe('partial');
      });
    });

    describe('the model of the run (#1393)', () => {
      const MODEL_ID = '7d3c4e8a-0b0e-4a43-9d3c-2f8a5a7c1e01';
      const choice = { model: { id: MODEL_ID, name: 'Fast model' }, ref: null };
      const answers = (metadata = {}, status = 'complete') =>
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status, content: 'Ten.', metadata });
        });
      const ask = (args = {}) => register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Ten?', ...args }, {});

      it.each([undefined, 'deep_research' as const])('is the one stored with the message, checked again (mode %p); the result names it', async (mode) => {
        const dataAgentConfigs = { openai: { reasoningLevel: 'high' } };
        const model = testRegisteredModel();
        systemSettings.getSettings.mockResolvedValue({ agentConfigs: { dataAgent: dataAgentConfigs } });
        dataAgent.modelForAnswer.mockResolvedValue(choice);
        agent.resolveAnswerModel.mockResolvedValue(model);
        answers();
        const result = await ask(mode ? { mode } : {});
        expect(models.named).not.toHaveBeenCalled();
        expect(dataAgent.createMessagePair.mock.calls[0][3]).toEqual({ mode });
        expect(dataAgent.modelForAnswer.mock.calls).toEqual([[expect.objectContaining({ roles: expect.any(Array) }), 'msg-1']]);
        expect(agent.resolveAnswerModel.mock.calls).toEqual([[choice, dataAgentConfigs]]);
        expect(agent.executeAgent.mock.calls.map((args: unknown[]) => args[5])).toEqual([model]);
        expect(result.structuredContent).toMatchObject({ model: 'Fast model' });
        expect(result.structuredContent).not.toHaveProperty('modelNotice');
        expect(JSON.stringify(result.content)).toContain('Model: Fast model');
      });

      it('named in the question: its id goes with the message', async () => {
        models.named.mockResolvedValue({ id: MODEL_ID });
        answers();
        await ask({ model: 'fast MODEL' });
        expect(models.named.mock.calls).toEqual([[expect.anything(), 'fast MODEL']]);
        expect(dataAgent.createMessagePair.mock.calls[0][3]).toEqual({ mode: undefined, modelId: MODEL_ID });
      });

      it.each([
        ['unknown', 'model_not_available', 'Available: Fast model; Careful model.'],
        ['ambiguous', 'model_ambiguous', 'Several models have this name: Fast model; Careful model.'],
      ])('%s: refused with the names the person may use, before the budget and with nothing stored', async (problem, code, text) => {
        const gate = capReached();
        try {
          models.named.mockResolvedValue({ problem, names: ['Fast model', 'Careful model'] });
          const result = await ask({ model: 'typed-by-the-client' });
          expect(result.isError).toBe(true);
          const said = JSON.stringify(result);
          expect(said).toContain(code);
          expect(said).toContain(text);
          expect(said).not.toContain('typed-by-the-client');
          expect(gate).not.toHaveBeenCalled();
          expect(dataAgent.createChat).not.toHaveBeenCalled();
          expect(agent.executeAgent).not.toHaveBeenCalled();
          expect(JSON.stringify(prisma.auditEvent.create.mock.calls)).not.toMatch(/typed-by-the-client|Fast model/);
        } finally {
          setAiBudgetGate(null);
        }
      });

      it('one lost between the check and the message is refused the same way', async () => {
        dataAgent.createMessagePair.mockRejectedValue(new ModelNotAvailableException());
        models.named.mockResolvedValue({ id: MODEL_ID });
        const result = await ask({ model: MODEL_ID });
        expect(JSON.stringify(result)).toContain('model_not_available');
        expect(agent.executeAgent).not.toHaveBeenCalled();
      });

      it.each(['complete', 'clarification_needed'])('a %s answer says that another model answered', async (status) => {
        agent.resolveAnswerModel.mockResolvedValue({ ...testRegisteredModel(), notice: { code: 'model_unavailable', from: 'Old model', to: 'Fast model' } });
        answers({ clarificationQuestions: [] }, status);
        const result = await ask();
        expect(result.structuredContent).toMatchObject({ model: 'Fast model', modelNotice: { from: 'Old model', to: 'Fast model' } });
        expect(JSON.stringify(result.content)).toContain('Old model is no longer available');
      });
    });

    describe('mode deep_research (DA4.15)', () => {
      const finding = (over: Record<string, unknown> = {}) => ({
        id: 'f1',
        subQuestionId: 'sq1',
        statement: 'EU leads with 40% of revenue',
        status: 'confirmed',
        primary: true,
        columns: ['region', 'revenue'],
        rowCount: 3,
        truncated: false,
        evidence: { datasets: ['orders'], queries: [{ queryId: 'q1', sql: 'SELECT 1' }] },
        ...over,
      });
      const researchMessage = (findings: unknown[]) => ({
        type: 'message_complete',
        status: 'complete',
        content: 'EU leads.',
        metadata: {
          mode: 'deep_research',
          research: {
            report: {
              answer: 'EU leads.',
              findings,
              unanswered: [{ what: 'Margin by region', reason: 'no data is mapped to margin yet' }],
              assumptions: ['Calendar year 2025'],
              stoppedBy: null,
              totals: { subQuestions: 2 },
              writer: 'model',
            },
          },
        },
      });

      it('declares mode in the input and report in the output schema; annotations and scope unchanged', () => {
        const handlers = register();
        expect(handlers.ask_question.config.inputSchema).toHaveProperty('mode');
        expect(handlers.ask_question.config.outputSchema).toHaveProperty('report');
        expect(handlers.ask_question.config.annotations).toEqual(
          expect.objectContaining({ readOnlyHint: false, destructiveHint: false }),
        );
      });

      it('runs the research mode and returns the report with findings, status, evidence and unanswered parts', async () => {
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent(researchMessage([finding()]));
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Why does EU lead?', mode: 'deep_research' }, {});

        expect(dataAgent.createMessagePair).toHaveBeenCalledWith('chat-1', 'Why does EU lead?', expect.objectContaining({ id: 'user-1' }), { mode: 'deep_research' });
        const call = agent.executeAgent.mock.calls[0];
        expect(call[6]).toBe(false);
        expect(call[7]).toEqual({ mode: 'deep_research' });
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toEqual(
          expect.objectContaining({
            status: 'complete',
            mode: 'deep_research',
            report: {
              answer: 'EU leads.',
              findings: [
                {
                  id: 'f1',
                  statement: 'EU leads with 40% of revenue',
                  status: 'confirmed',
                  primary: true,
                  columns: ['region', 'revenue'],
                  rowCount: 3,
                  evidence: { datasets: ['orders'], queries: [{ queryId: 'q1', sql: 'SELECT 1' }] },
                },
              ],
              unanswered: [{ what: 'Margin by region', reason: 'no data is mapped to margin yet' }],
              assumptions: ['Calendar year 2025'],
              stoppedBy: null,
            },
          }),
        );
        expect(result.content[0].text).toContain('Margin by region');
        expect(metrics.toolCalled).toHaveBeenCalledWith('ask_question', 'success');
        expect(JSON.stringify(prisma.auditEvent.create.mock.calls)).not.toContain('EU');
      });

      it('keeps the standard call unchanged when no mode is given', async () => {
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status: 'complete', content: 'Ten.', metadata: {} });
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Ten?' }, {});
        expect(dataAgent.createMessagePair).toHaveBeenCalledWith('chat-1', 'Ten?', expect.objectContaining({ id: 'user-1' }), { mode: undefined });
        expect(agent.executeAgent.mock.calls[0]).toHaveLength(6);
        expect(result.structuredContent).not.toHaveProperty('report');
        expect(result.structuredContent).not.toHaveProperty('mode');
      });

      it.each([
        ['default settings', undefined],
        ['a stored research.enabled: false (#540)', { research: { enabled: false } }],
      ])('accepts deep_research with %s', async (_name, stored) => {
        systemSettings.getSettings.mockResolvedValue({ agentConfigs: {}, dataAgent: stored });
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent(researchMessage([finding()]));
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Why?', mode: 'deep_research' }, {});
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toEqual(expect.objectContaining({ status: 'complete', mode: 'deep_research' }));
        expect(dataAgent.createMessagePair).toHaveBeenCalledWith('chat-1', 'Why?', expect.objectContaining({ id: 'user-1' }), { mode: 'deep_research' });
        expect(agent.executeAgent.mock.calls[0][7]).toEqual({ mode: 'deep_research' });
      });

      it('describes deep_research as slower and more expensive, with no administrator switch (#540)', () => {
        const { config } = register().ask_question;
        const mode = config.inputSchema.mode.description;
        for (const text of [config.description, mode]) {
          expect(text).toContain('minutes');
          expect(text).toMatch(/cost/);
          expect(text).not.toMatch(/administrator|RESEARCH_DISABLED/);
        }
      });

      it('carries the options of a research clarification', async () => {
        const questions = [{ question: 'Which revenue?', assumption: 'Net', options: [{ label: 'Net', interpretation: 'after refunds' }] }];
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status: 'clarification_needed', metadata: { mode: 'deep_research', clarificationQuestions: questions } });
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue?', mode: 'deep_research' }, {});
        expect(result.structuredContent).toEqual(
          expect.objectContaining({ status: 'clarification_needed', mode: 'deep_research', clarificationQuestions: questions }),
        );
        expect(result.content[0].text).toContain('after refunds');
      });

      it('drops the findings\' evidence first when the report is over the size cap', async () => {
        const big = { datasets: ['orders'], queries: [{ queryId: 'q1', sql: 'x'.repeat(120_000) }] };
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent(researchMessage([finding({ evidence: big })]));
        });
        const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Why?', mode: 'deep_research' }, {});
        const report = (result.structuredContent as any).report;
        expect((result.structuredContent as any).truncated).toBe(true);
        expect(report.findings[0]).not.toHaveProperty('evidence');
        expect(report.findings[0].statement).toBe('EU leads with 40% of revenue');
      });
    });

    it('says that the answer was stopped in Knecta, without the partial text (#817)', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'cancelled', content: 'PARTIAL_ANSWER', metadata: {} });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Sales?' }, {});
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('stopped');
      expect(JSON.stringify(result)).toContain('chat-1');
      expect(JSON.stringify(result)).not.toContain('PARTIAL_ANSWER');
    });

    it('reports clarification questions', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'clarification_needed',
          metadata: { clarificationQuestions: [{ question: 'Which year?', assumption: '2026' }] },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Sales?' }, {});
      expect(result.structuredContent).toEqual(
        expect.objectContaining({
          status: 'clarification_needed',
          clarificationQuestions: [{ question: 'Which year?', assumption: '2026' }],
        }),
      );
    });

    it('returns a no_matching_data refusal as a normal answer with status cannot_answer (DA3.1)', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'I cannot answer this question: the data available to me has nothing for "loyalty program".',
          metadata: {
            cannotAnswer: { reason: 'no_matching_data', missingConcepts: ['loyalty program'], availableDatasets: ['customers'] },
            routing: { fastPath: true, route: 'analytical', tier: 'analytical', escalated: false, repairs: 0, conceptCoverage: { checked: true, missing: ['loyalty program'] } },
            caveats: ['The ontology has no data for "loyalty program"; no query was run.'],
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'How many loyalty members?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ status: 'cannot_answer', missingConcepts: ['loyalty program'] }),
      );
      expect(result.content[0].text).toContain('loyalty program');
    });

    it('carries the no_data_yet reason of a business concept without data (BO.13); missingConcepts unchanged', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'I cannot answer this question yet. The business model defines Supplier, but no data is mapped to it yet. No query was run.',
          metadata: {
            cannotAnswer: {
              reason: 'no_data_yet',
              missingConcepts: ['suppliers'],
              availableDatasets: ['orders'],
              concepts: [{ name: 'Supplier', displayName: 'Supplier', definition: 'A company we buy from.' }],
            },
            caveats: ['The business model defines Supplier, but no data is mapped to it yet; no query was run.'],
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'How many suppliers do we have?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ status: 'cannot_answer', reason: 'no_data_yet', missingConcepts: ['suppliers'] }),
      );
      expect(result.content[0].text).toContain('The business model defines Supplier');
    });

    it('says no_data_for_period when the data has nothing for the period (#855)', async () => {
      const content = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';
      const filter = { dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: '2026-05-31' }, overlap: 'none' };
      const reply = (overlap: string) => async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content,
          metadata: { periodCoverage: { overlap, filters: [filter] }, caveats: [content], followUps: [{ text: 'Show the same for Q1 2026', kind: 'compare' }] },
        });
      };
      agent.executeAgent.mockImplementation(reply('none'));
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue last quarter?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({
          status: 'cannot_answer',
          reason: 'no_data_for_period',
          details: { requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { dataset: 'orders', min: '2023-01-02', max: '2026-05-31' } },
          followUps: [{ text: 'Show the same for Q1 2026', kind: 'compare' }],
        }),
      );

      // A part of the period, or a period that could not be checked, is a normal answer
      agent.executeAgent.mockImplementation(reply('partial'));
      const partial = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue last quarter?' }, {});
      expect(partial.structuredContent).toMatchObject({ status: 'complete' });
      expect(partial.structuredContent).not.toHaveProperty('reason');
    });

    it('does not say no_data_for_period for a filter the question did not ask for (#962)', async () => {
      const stated = { dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: '2026-05-31' }, overlap: 'none' };
      const reply = (filters: object[]) => async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content: 'No rows.', metadata: { periodCoverage: { overlap: 'none', filters } } });
      };
      agent.executeAgent.mockImplementation(reply([{ ...stated, assumed: true }]));
      const assumed = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Which customers underperform?' }, {});
      expect(assumed.structuredContent).toMatchObject({ status: 'complete' });
      expect(assumed.structuredContent).not.toHaveProperty('reason');

      // With a stated filter beside an assumed one, the stated one is the period reported
      const other = { ...stated, requested: { from: '2027-01-01', to: '2027-03-31' } };
      agent.executeAgent.mockImplementation(reply([{ ...other, assumed: true }, stated]));
      const both = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue last quarter?' }, {});
      expect(both.structuredContent).toMatchObject({ status: 'cannot_answer', reason: 'no_data_for_period', details: { requested: stated.requested } });
    });

    it('carries the read_only reason of a request to change data (DA6.12)', async () => {
      const content = 'I can only read data. I cannot change, add or delete anything in the warehouse.';
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content,
          metadata: {
            cannotAnswer: { reason: 'read_only', detail: content },
            routing: { fastPath: true, route: 'write_request', tier: 'write_request', escalated: false, repairs: 0 },
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Delete the downtime events for 2025' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(expect.objectContaining({ status: 'cannot_answer', reason: 'read_only', answer: content }));
      expect(result.structuredContent).not.toHaveProperty('caveats');
    });

    it('carries the source_changed reason of the source changes guard (OD.17)', async () => {
      const content = 'I cannot answer this now: amount on orders changed in the source (the column was removed). An administrator can see it in the Ontology Doctor.';
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content,
          metadata: {
            cannotAnswer: {
              reason: 'source_changed',
              detail: content,
              changedElements: [{ kind: 'column', name: 'orders.amount', findingCode: 'column_removed' }],
            },
            guards: { sourceChanges: { checked: true, matched: ['orders.amount'], findingCodes: ['column_removed'], runId: 'run-1', ageHours: 1 } },
            caveats: ['The Ontology Doctor reports a breaking problem on data this question needs, so it was not used: orders.amount (column_removed).'],
            followUps: [{ text: 'By month?', kind: 'drill' }],
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ status: 'cannot_answer', reason: 'source_changed', answer: content }),
      );
      expect(result.structuredContent).not.toHaveProperty('followUps');
      expect(result.structuredContent).not.toHaveProperty('evidence');
    });

    it.each(['connection_link_not_checked', 'input_truncated', 'cross_source_metric'])('carries the reason %s of an answer over several connections (#649)', async (reason) => {
      const content = 'I cannot answer this: the data is in two connections.';
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content, metadata: { cannotAnswer: { reason, detail: content, sourceKeys: ['ops', 'erp'] } } });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(expect.objectContaining({ status: 'cannot_answer', reason, answer: content }));
    });

    it('returns the evidence receipt of a data answer next to the lineage (DA4.4)', async () => {
      const evidence = {
        concepts: [], path: [], mappings: [],
        metrics: [{ name: 'net_revenue', expression: 'SUM(x)', fingerprint: 'abc', usage: 'verbatim' }],
        datasets: ['orders'], columns: ['orders.amount'], joins: [], filters: [], timeWindow: null, grain: null,
        queries: [{ queryId: 'step-1', sql: 'SELECT SUM(amount) FROM orders', engine: 'warehouse', rowCount: 1, truncated: false, executedAt: '2026-12-21T00:00:00.000Z' }],
        checks: [], caveats: [], source: 'parsed_sql',
      };
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Net revenue is 10.',
          metadata: {
            dataLineage: { datasets: ['orders'], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 1 },
            evidence,
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Net revenue?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({ status: 'complete', evidence, lineage: expect.objectContaining({ datasets: ['orders'] }) }),
      );
      expect(result.content[0].text).toContain('"evidence"');
    });

    it('declares evidence in the ask_question output schema and drops it before the lineage when over the cap (DA4.4)', async () => {
      const handlers = register();
      expect(handlers.ask_question.config.outputSchema).toHaveProperty('evidence');
      const huge = { queries: [{ queryId: 'step-1', sql: 'x'.repeat(120_000) }] };
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Ten.',
          metadata: { dataLineage: { datasets: ['orders'], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 1 }, evidence: huge },
        });
      });
      const result = await handlers.ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Ten?' }, {});
      expect(result.structuredContent).not.toHaveProperty('evidence');
      expect(result.structuredContent).toEqual(expect.objectContaining({ truncated: true, lineage: expect.any(Object) }));
    });

    it('returns the follow-up questions of a data answer and declares them in the output schema (DA4.22)', async () => {
      const handlers = register();
      expect(handlers.ask_question.config.outputSchema).toHaveProperty('followUps');
      const followUps = [
        { text: 'Net revenue by segment for 2024', kind: 'drill' },
        { text: 'Net revenue for 2023', kind: 'compare' },
      ];
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Net revenue is 10.',
          metadata: { followUps: [...followUps, { text: 'x', kind: 'invented' }] },
        });
      });
      const result = await handlers.ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Net revenue?' }, {});
      expect(result.structuredContent.followUps).toEqual(followUps);
      expect(result.content[0].text).toContain('Follow-up questions: Net revenue by segment for 2024 | Net revenue for 2023');

      // None stored (setting off, or nothing to build from): no followUps; never on a cannot-answer
      for (const metadata of [{}, { cannotAnswer: { reason: 'no_matching_data' }, followUps }]) {
        agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
          onEvent({ type: 'message_complete', status: 'complete', content: 'Ten.', metadata });
        });
        const none = await handlers.ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Ten?' }, {});
        expect(none.structuredContent).not.toHaveProperty('followUps');
      }
    });

    it('returns no evidence on a cannot-answer or a clarification (DA4.4)', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content: 'Cannot answer.', metadata: { cannotAnswer: { reason: 'no_matching_data' } } });
      });
      let result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Suppliers?' }, {});
      expect(result.structuredContent).not.toHaveProperty('evidence');

      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'clarification_needed',
          content: 'Which year?',
          metadata: { clarificationQuestions: [{ question: 'Which year?', assumption: '2024' }] },
        });
      });
      result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue?' }, {});
      expect(result.structuredContent).not.toHaveProperty('evidence');
    });

    it('returns an information answer (DA3.6) as a normal complete answer with no rows', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Net revenue is the sum of order line totals of orders that are not cancelled.',
          metadata: {
            plan: { complexity: 'information', steps: [] },
            routing: { fastPath: true, route: 'information', tier: 'information', escalated: false, repairs: 0 },
            caveats: ["Answered from the ontology's definitions; no data was queried."],
            dataLineage: { datasets: ['order_items', 'orders'], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'What does net revenue mean?' }, {});
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual(
        expect.objectContaining({
          status: 'complete',
          caveats: ["Answered from the ontology's definitions; no data was queried."],
          lineage: expect.objectContaining({ datasets: ['order_items', 'orders'], rowCount: null }),
        }),
      );
      expect(result.structuredContent).not.toHaveProperty('charts');
      expect(result.structuredContent).not.toHaveProperty('missingConcepts');
      expect(result.content[0].text).toContain('no data was queried');
    });

    it('keeps status complete for an ordinary answer', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content: 'Revenue is 10.', metadata: {} });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'Revenue?' }, {});
      expect(result.structuredContent).toEqual(expect.objectContaining({ status: 'complete' }));
      expect(result.structuredContent).not.toHaveProperty('missingConcepts');
    });

    it('maps agent errors to a short code', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_error', message: 'SQL error near password=hunter2' });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^agent_error:/);
      expect(result.content[0].text).not.toContain('hunter2');
    });

    it('reports a planning failure with its own code', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_error', message: 'internal detail', code: 'planning_failed' });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^planning_failed:/);
      expect(result.content[0].text).toContain('No data was queried');
      expect(result.content[0].text).not.toContain('internal detail');
    });

    it('carries the message caveats (repair, verification status, truncation)', async () => {
      const caveats = [
        'Step 1: the generated SQL failed and was repaired automatically before it ran; the repaired query may not match the original intent exactly.',
        'The results were not verified: verification is skipped for simple queries.',
      ];
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Revenue is 3.',
          metadata: {
            caveats,
            verificationReport: { status: 'skipped', passed: false, checks: [] },
          },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.structuredContent.caveats).toEqual(caveats);
      expect(result.content[0].text).toContain('repaired automatically');
    });

    it('carries the verified query flag when the answer used one (DA2.15)', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({
          type: 'message_complete',
          status: 'complete',
          content: 'Revenue is 3.',
          metadata: { verifiedQueryUsed: { id: 'vq-1', question: 'Revenue by region' } },
        });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.structuredContent.verifiedQueryUsed).toEqual({ id: 'vq-1', question: 'Revenue by region' });
      expect(result.content[0].text).toContain('Based on a verified query.');
    });

    it('has no verified query flag otherwise', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content: 'Revenue is 3.', metadata: {} });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.structuredContent).not.toHaveProperty('verifiedQueryUsed');
    });

    it('caps a huge answer at 100,000 characters', async () => {
      agent.executeAgent.mockImplementation(async (_c: any, _m: any, _q: any, _u: any, onEvent: any) => {
        onEvent({ type: 'message_complete', status: 'complete', content: 'a'.repeat(250_000), metadata: {} });
      });
      const result = await register().ask_question.cb({ ontologyId: ONTOLOGY_ID, question: 'x' }, {});
      expect(result.content[0].text.length).toBeLessThanOrEqual(100_000);
      expect(result.content[0].text).toContain('truncated');
      expect(JSON.stringify(result.structuredContent).length).toBeLessThanOrEqual(100_000);
      expect(result.structuredContent.truncated).toBe(true);
    });
  });
});

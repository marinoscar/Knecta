import { Test, TestingModule } from '@nestjs/testing';
import { Logger, NotFoundException } from '@nestjs/common';
import { DataAgentAgentService } from './agent.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import type { ContextPack } from '../../ontologies/grounding/grounding.types';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../../../test/mocks/prisma.mock';
import { DataAgentStateType } from './state';
import { buildConversationContext } from './conversation/conversation-context';
import { CONVERSATION_NOT_USED_CAVEAT } from './utils/result-caveats';

// Mock the graph builder module
jest.mock('./graph', () => ({
  buildDataAgentGraph: jest.fn(),
}));

// The real run-context builder, as a jest.fn so one test can make it throw (DIAG.1)
jest.mock('../diagnostics/build-run-context', () => {
  const actual = jest.requireActual('../diagnostics/build-run-context');
  return { ...actual, buildRunContext: jest.fn(actual.buildRunContext) };
});

import { buildDataAgentGraph } from './graph';
import { buildRunContext } from '../diagnostics/build-run-context';
import { SqlErrorLog } from '../diagnostics/sql-error-log';
import { DEFAULT_GUARD_SETTINGS, DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../common/schemas/settings.schema';
import { testAnswerModel, testRegisteredModel } from '../../../test/helpers/answer-model';

describe('DataAgentAgentService', () => {
  let service: DataAgentAgentService;
  let mockPrisma: MockPrismaService;
  let mockLlmService: jest.Mocked<LlmService>;
  let mockGroundingService: { buildContextPack: jest.Mock };
  let mockJoinPathResolver: { getTopology: jest.Mock; resolve: jest.Mock };
  let mockNeoOntologyService: jest.Mocked<NeoOntologyService>;
  let mockDiscoveryService: jest.Mocked<DiscoveryService>;
  let mockSandboxService: jest.Mocked<SandboxService>;
  let mockDataAgentService: jest.Mocked<DataAgentService>;

  const mockUserId = 'user-123';
  const mockChatId = 'chat-123';
  const mockMessageId = 'msg-123';
  const mockOntologyId = 'ontology-123';
  const mockConnectionId = 'connection-123';

  const mockChat = {
    id: mockChatId,
    name: 'Test Chat',
    ontologyId: mockOntologyId,
    ownerId: mockUserId,
    createdAt: new Date(),
    updatedAt: new Date(),
    ontology: {
      id: mockOntologyId,
      name: 'Test Ontology',
      status: 'ready',
      ownerId: mockUserId,
      semanticModelId: 'model-123',
      semanticModel: {
        id: 'model-123',
        sources: [
          {
            key: 'main',
            connectionId: mockConnectionId,
            databaseName: 'warehouse',
            connection: { name: 'Main', dbType: 'postgresql' },
          },
        ],
      },
    },
  };

  const mockMessages = [
    {
      id: 'prev-msg-1',
      chatId: mockChatId,
      role: 'user',
      content: 'Previous question',
      status: 'complete',
      metadata: {},
      createdAt: new Date('2024-01-01'),
    },
    {
      id: 'prev-msg-2',
      chatId: mockChatId,
      role: 'assistant',
      content: 'Previous answer',
      status: 'complete',
      metadata: {
        toolCalls: [
          {
            name: 'list_datasets',
            args: { ontologyId: mockOntologyId },
            result: 'Found 5 datasets',
          },
        ],
      },
      createdAt: new Date('2024-01-02'),
    },
  ];

  /** A context pack with Dataset1 and Dataset2 (graph version 1: no model). */
  function makePack(overrides: Partial<ContextPack> = {}): ContextPack {
    return {
      ontologyId: mockOntologyId,
      datasets: [
        {
          name: 'Dataset1',
          source: 'public.dataset1',
          description: 'First dataset',
          yaml: 'name: Dataset1\nfields:\n  - name: id\n    type: integer',
          role: 'candidate',
          matchedFields: ['id'],
          score: 0.03,
          reasons: ['retrieved'],
          trimmed: false,
        },
        {
          name: 'Dataset2',
          source: 'public.dataset2',
          description: 'Second dataset',
          yaml: 'name: Dataset2\nfields:\n  - name: id\n    type: integer',
          role: 'bridge',
          matchedFields: [],
          score: 0,
          reasons: ['bridge'],
          trimmed: false,
        },
      ],
      joins: { status: 'ok', tree: { datasets: ['Dataset1', 'Dataset2'], bridgeDatasets: [], edges: [] } },
      relationships: [],
      metrics: [],
      modelContext: null,
      model: null,
      graphVersion: 1,
      valueMatches: [],
      verifiedExamples: [],
      preferences: [],
      timings: { embeddingMs: 5, retrievalMs: 12, resolveMs: 1, yamlFetchMs: 4, totalMs: 18 },
      retrieval: [{ node: 'Dataset1', type: 'dataset', score: 0.0328, source: 'both' }],
      retrievalMode: 'datasets',
      trimming: { applied: false, budgetTokens: 30000, estimatedTokensBefore: 20, estimatedTokensAfter: 20, trimmedDatasets: [] },
      ontologyDatasetCount: 3,
      warnings: ['field_embeddings_missing'],
      ...overrides,
    };
  }

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();

    mockLlmService = {
      getChatModel: jest.fn().mockReturnValue({ model: 'mock-llm' }),
      getPhaseModels: jest.fn().mockImplementation(async () => {
        const keys = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart'];
        const models: Record<string, unknown> = {};
        const info: Record<string, unknown> = {};
        for (const k of keys) {
          models[k] = { model: `mock-llm-${k}` };
          info[k] = { model: `mock-model-${k}`, reasoningEffort: k === 'sql' ? 'medium' : 'low' };
        }
        return { models, info };
      }),
      getDefaultProvider: jest.fn().mockReturnValue('openai'),
      modelFacts: jest.fn().mockResolvedValue([]),
      resolveModelName: jest.fn().mockResolvedValue('mock-model'),
    } as any;

    mockGroundingService = {
      buildContextPack: jest.fn().mockImplementation(async () => makePack()),
    };

    mockJoinPathResolver = {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['Dataset1', 'Dataset2', 'Dataset3'], edges: [] }),
      resolve: jest.fn(),
    };

    mockNeoOntologyService = {
      listDatasets: jest.fn().mockResolvedValue([
        { name: 'Dataset1' },
        { name: 'Dataset2' },
        { name: 'Dataset3' },
      ]),
      getDatasetsByNames: jest.fn().mockResolvedValue([
        {
          name: 'Dataset1',
          description: 'First dataset',
          source: 'public.dataset1',
          yaml: 'name: Dataset1\nfields:\n  - name: id\n    type: integer',
        },
        {
          name: 'Dataset2',
          description: 'Second dataset',
          source: 'public.dataset2',
          yaml: 'name: Dataset2\nfields:\n  - name: id\n    type: integer',
        },
      ]),
    } as any;

    mockDiscoveryService = {} as any;
    mockSandboxService = {} as any;

    mockDataAgentService = {
      updateAssistantMessage: jest.fn().mockResolvedValue(undefined),
      failAnswer: jest.fn().mockResolvedValue(undefined),
      getEffectivePreferences: jest.fn().mockResolvedValue([]),
      createPreference: jest.fn().mockResolvedValue(undefined),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataAgentAgentService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: LlmService, useValue: mockLlmService },
        { provide: GroundingService, useValue: mockGroundingService },
        { provide: JoinPathResolverService, useValue: mockJoinPathResolver },
        { provide: NeoOntologyService, useValue: mockNeoOntologyService },
        { provide: DiscoveryService, useValue: mockDiscoveryService },
        { provide: SandboxService, useValue: mockSandboxService },
        { provide: DataAgentService, useValue: mockDataAgentService },
      ],
    }).compile();

    service = module.get<DataAgentAgentService>(DataAgentAgentService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Graph Routing', () => {
    // Note: These tests verify the routing logic implemented in graph.ts
    // The actual routing functions are tested indirectly through integration tests
    // Here we document the expected routing behavior

    describe('routeAfterPlanner', () => {
      it('should route simple plans to executor', () => {
        // Simple complexity → executor (bypasses navigator and sql_builder)
        const state: Partial<DataAgentStateType> = {
          plan: {
            complexity: 'simple',
            intent: 'Get count',
            metrics: ['count'],
            dimensions: [],
            timeWindow: null,
            filters: [],
            grain: 'total',
            ambiguities: [],
            acceptanceChecks: [],
            shouldClarify: false,
            clarificationQuestions: [],
            confidenceLevel: 'high',
            steps: [
              {
                id: 1,
                description: 'Count records',
                strategy: 'sql',
                dependsOn: [],
                datasets: ['Dataset1'],
                expectedOutput: 'count',
              },
            ],
          },
        };

        // Expected: executor
        expect(state.plan?.complexity).toBe('simple');
      });

      it('should route analytical plans to grounding', () => {
        // Analytical complexity → grounding (deterministic join trees)
        const state: Partial<DataAgentStateType> = {
          plan: {
            complexity: 'analytical',
            intent: 'Compare metrics across datasets',
            metrics: ['revenue', 'cost'],
            dimensions: ['region'],
            timeWindow: 'last 30 days',
            filters: ['status = active'],
            grain: 'per-region',
            ambiguities: [],
            acceptanceChecks: ['verify row count', 'check null values'],
            shouldClarify: false,
            clarificationQuestions: [],
            confidenceLevel: 'medium',
            steps: [
              {
                id: 1,
                description: 'Join datasets and aggregate',
                strategy: 'sql_then_python',
                dependsOn: [],
                datasets: ['Dataset1', 'Dataset2'],
                expectedOutput: 'aggregated results',
              },
            ],
          },
        };

        // Expected: grounding
        expect(state.plan?.complexity).toBe('analytical');
      });
    });

    describe('routeAfterVerification', () => {
      it('should route passed verification to explainer', () => {
        const state: Partial<DataAgentStateType> = {
          verificationReport: {
            status: 'passed',
            passed: true,
            checks: [
              { name: 'row_count', passed: true, message: 'Row count valid' },
            ],
            diagnosis: '',
            recommendedTarget: null,
          },
          revisionCount: 0,
        };

        // Expected: explainer
        expect(state.verificationReport?.passed).toBe(true);
      });

      it('should route failed verification with revisions < 3 to the SQL Builder (join issue)', () => {
        const state: Partial<DataAgentStateType> = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [
              {
                name: 'join_check',
                passed: false,
                message: 'Join produced unexpected results',
              },
            ],
            diagnosis: 'Join path needs revision',
            recommendedTarget: 'sql_builder',
          },
          revisionCount: 1,
        };

        // Expected: sql_builder (grounding is deterministic, no navigator)
        expect(state.verificationReport?.passed).toBe(false);
        expect(state.revisionCount).toBeLessThan(3);
        expect(state.verificationReport?.recommendedTarget).toBe('sql_builder');
      });

      it('should route failed verification with revisions < 3 to recommended target (sql_builder)', () => {
        const state: Partial<DataAgentStateType> = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [
              {
                name: 'sql_check',
                passed: false,
                message: 'SQL query needs refinement',
              },
            ],
            diagnosis: 'SQL logic issue',
            recommendedTarget: 'sql_builder',
          },
          revisionCount: 2,
        };

        // Expected: sql_builder
        expect(state.verificationReport?.passed).toBe(false);
        expect(state.revisionCount).toBeLessThan(3);
        expect(state.verificationReport?.recommendedTarget).toBe('sql_builder');
      });

      it('should route failed verification with revisions >= 3 to explainer with caveats', () => {
        const state: Partial<DataAgentStateType> = {
          verificationReport: {
            status: 'failed',
            passed: false,
            checks: [
              { name: 'final_check', passed: false, message: 'Still failing' },
            ],
            diagnosis: 'Max revisions reached',
            recommendedTarget: 'sql_builder',
          },
          revisionCount: 3,
        };

        // Expected: explainer (with caveats about failed verification)
        expect(state.verificationReport?.passed).toBe(false);
        expect(state.revisionCount).toBeGreaterThanOrEqual(3);
      });
    });
  });

  describe('executeAgent', () => {
    let mockGraph: { invoke: jest.Mock };
    let eventsEmitted: any[];

    beforeEach(() => {
      // Setup mock graph that resolves with a final state
      mockGraph = {
        invoke: jest.fn().mockResolvedValue({
          explainerOutput: {
            narrative: 'Test answer with detailed explanation',
            dataLineage: {
              datasets: ['Dataset1', 'Dataset2'],
              joins: [
                { from: 'Dataset1', to: 'Dataset2', on: 'id = dataset2_id' },
              ],
              timeWindow: null,
              filters: [],
              grain: 'row-level',
              rowCount: 42,
            },
            caveats: [],
            charts: [],
          },
          toolCalls: [
            {
              phase: 'executor',
              name: 'query_database',
              args: { ontologyId: mockOntologyId },
              result: 'Found 2 datasets',
            },
          ],
          tokensUsed: { prompt: 100, completion: 50, total: 150 },
          plan: {
            complexity: 'simple',
            intent: 'Test query',
            metrics: ['count'],
            dimensions: [],
            timeWindow: null,
            filters: [],
            grain: 'total',
            ambiguities: [],
            acceptanceChecks: [],
            shouldClarify: false,
            clarificationQuestions: [],
            confidenceLevel: 'high',
            steps: [
              {
                id: 1,
                description: 'Count records',
                strategy: 'sql',
                dependsOn: [],
                datasets: ['Dataset1'],
                expectedOutput: 'count',
              },
            ],
          },
          revisionCount: 0,
        }),
      };

      (buildDataAgentGraph as jest.Mock).mockReturnValue(mockGraph);

      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChatMessage.findMany.mockResolvedValue(mockMessages as any);

      eventsEmitted = [];
    });

    it('should call onEvent with message_start and message_complete', async () => {
      const onEvent = jest.fn((event) => eventsEmitted.push(event));

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'message_start' }),
      );
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'message_complete',
          content: 'Test answer with detailed explanation',
        }),
      );

      // Should have at least message_start and message_complete
      expect(eventsEmitted.length).toBeGreaterThanOrEqual(2);
      expect(eventsEmitted[0].type).toBe('message_start');
      expect(eventsEmitted[eventsEmitted.length - 1].type).toBe(
        'message_complete',
      );
    });

    it('should persist final response via dataAgentService.updateAssistantMessage', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        'Test answer with detailed explanation',
        expect.objectContaining({
          toolCalls: expect.any(Array),
          tokensUsed: { prompt: 100, completion: 50, total: 150 },
          datasetsUsed: ['Dataset1', 'Dataset2'],
          plan: expect.any(Object),
          dataLineage: expect.any(Object),
          revisionsUsed: 0,
        }),
        'complete',
      );
    });

    it('should build the context pack with the question, history, preferences and dialect', async () => {
      const prefs = [{ key: 'currency', value: 'USD', source: 'manual' }];
      mockDataAgentService.getEffectivePreferences.mockResolvedValue(prefs as any);

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());

      expect(mockGroundingService.buildContextPack).toHaveBeenCalledWith(
        mockOntologyId,
        'What is the count?',
        // findMany returns newest first; the service reverses to oldest first
        [
          expect.objectContaining({ role: 'assistant', content: 'Previous answer' }),
          expect.objectContaining({ role: 'user', content: 'Previous question' }),
        ],
        prefs,
        { databaseType: 'postgresql' },
      );
    });

    it('passes a benchmark hold-out to the context pack only when one is given (BM.20)', async () => {
      await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel(), false, {
        excludeVerifiedQueryIds: ['vq-under-test'],
      });
      expect(mockGroundingService.buildContextPack.mock.calls[0][4]).toEqual({
        databaseType: 'postgresql',
        excludeVerifiedQueryIds: ['vq-under-test'],
      });

      mockGroundingService.buildContextPack.mockClear();
      await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel(), false, {
        excludeVerifiedQueryIds: [],
      });
      // An empty list is the same call as a normal chat's
      expect(mockGroundingService.buildContextPack.mock.calls[0][4]).toEqual({ databaseType: 'postgresql' });
    });

    it('should emit discovery_complete with the existing fields plus the pack timings and retrieval', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());

      expect(onEvent).toHaveBeenCalledWith({
        type: 'discovery_complete',
        embeddingDurationMs: 5,
        vectorSearchDurationMs: 8,
        yamlFetchDurationMs: 4,
        matchedDatasets: [{ name: 'Dataset1', score: 0.03 }],
        datasetsWithYaml: 2,
        preferencesLoaded: 0,
        timings: { embeddingMs: 5, retrievalMs: 12, resolveMs: 1, yamlFetchMs: 4, totalMs: 18 },
        retrieval: [{ node: 'Dataset1', type: 'dataset', score: 0.0328, source: 'both' }],
        retrievalMode: 'datasets',
        packDatasets: [
          { name: 'Dataset1', source: 'public.dataset1', role: 'candidate', trimmed: false },
          { name: 'Dataset2', source: 'public.dataset2', role: 'bridge', trimmed: false },
        ],
        joinStatus: 'ok',
        trimmed: false,
        warnings: ['field_embeddings_missing'],
      });
    });

    it('should load conversation history, keeping each question before its answer on equal timestamps', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      // First call: load conversation history (complete + clarification_needed)
      expect(mockPrisma.dataChatMessage.findMany).toHaveBeenCalledWith({
        where: { chatId: mockChatId, status: { in: ['complete', 'clarification_needed'] } },
        orderBy: [{ createdAt: 'desc' }, { role: 'asc' }],
        take: 10,
      });

      // Second call: the assistant message just before this turn (clarification check)
      expect(mockPrisma.dataChatMessage.findMany).toHaveBeenCalledWith({
        where: { chatId: mockChatId, role: 'assistant', id: { not: mockMessageId } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });

      // Verify graph was invoked with conversation context
      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationContext: expect.stringContaining('User: Previous question'),
        }),
      );
    });

    it('should store a turnSummary with the executed SQL on a completed answer (DA2.16)', async () => {
      mockGraph.invoke.mockResolvedValueOnce({
        ...(await mockGraph.invoke()),
        querySpecs: [{ stepId: 1, description: 'Count', fullSql: 'SELECT COUNT(*) FROM dataset1', expectedColumns: ['count'], notes: '' }],
        stepResults: [{ stepId: 1, description: 'Count', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['count'], data: 'count\n42' } }],
      });

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());

      const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata.turnSummary).toEqual(
        expect.objectContaining({
          version: 1,
          question: 'What is the count?',
          route: 'simple',
          datasets: ['Dataset1', 'Dataset2'],
          metrics: ['count'],
          sql: ['SELECT COUNT(*) FROM dataset1'],
          resultShape: { columns: ['count'], rowCount: 1 },
        }),
      );
      // Privacy: no result rows in the summary
      expect(JSON.stringify(metadata.turnSummary)).not.toContain('42');
    });

    it('should pass the previous turn summary and its full SQL to the graph (DA2.16)', async () => {
      const previousSql = "SELECT status, COUNT(*) FROM orders WHERE status <> 'Cancelled' GROUP BY status";
      // findMany returns newest first
      mockPrisma.dataChatMessage.findMany.mockResolvedValueOnce([
        {
          id: 'a1', chatId: mockChatId, role: 'assistant', content: 'Orders by status ...', status: 'complete', createdAt: new Date('2024-01-02'),
          metadata: {
            turnSummary: {
              version: 1, question: 'Orders by status, without cancelled', route: 'simple', followUpOf: null,
              datasets: ['orders'], relationshipsUsed: [], metrics: ['order count'], metricDefinitions: [],
              filters: ["status <> 'Cancelled'"], timeWindow: null, grain: 'per status',
              sql: [previousSql], resultShape: { columns: ['status', 'count'], rowCount: 3 }, assumptions: [],
            },
          },
        },
        { id: 'u1', chatId: mockChatId, role: 'user', content: 'Orders by status, without cancelled', status: 'complete', metadata: {}, createdAt: new Date('2024-01-01') },
      ] as any);

      await service.executeAgent(mockChatId, mockMessageId, 'Now only for 2024', mockUserId, jest.fn(), testAnswerModel());

      const input = mockGraph.invoke.mock.calls[0][0];
      expect(input.previousTurn).toEqual(expect.objectContaining({ datasets: ['orders'], sql: [previousSql] }));
      expect(input.conversationContext).toContain(previousSql);
      expect(input.conversationContext).toContain("Filters: status <> 'Cancelled'");
    });

    it('should read the conversation budget from system settings', async () => {
      const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: { conversation: { contextBudgetTokens: 1000 } } }) };
      const withSettings = new DataAgentAgentService(
        mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
        mockDiscoveryService, mockSandboxService, mockDataAgentService, settings as any,
      );
      const longAnswer = 'x'.repeat(400);
      mockPrisma.dataChatMessage.findMany.mockResolvedValueOnce(
        Array.from({ length: 10 }, (_, i) => ({
          id: `m${i}`, chatId: mockChatId, role: i % 2 ? 'user' : 'assistant', content: `m${i} ${longAnswer}`,
          status: 'complete', metadata: {}, createdAt: new Date(),
        })) as any,
      );

      await withSettings.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());

      expect(settings.getSettings).toHaveBeenCalled();
      const ctx: string = mockGraph.invoke.mock.calls[0][0].conversationContext;
      expect(Math.ceil(ctx.length / 4)).toBeLessThanOrEqual(1000);
      expect(ctx).toContain('m0 '); // newest message kept (list is reversed to oldest first)
      expect(ctx).not.toContain('m9 ');
    });

    it('should pass the guards from system settings to the graph (epic #166)', async () => {
      const settings = {
        getSettings: jest.fn().mockResolvedValue({
          dataAgent: { guards: { answerNumbers: { enabled: true }, emptyResultProbe: { maxFilters: 2 } } },
        }),
      };
      const withSettings = new DataAgentAgentService(
        mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
        mockDiscoveryService, mockSandboxService, mockDataAgentService, settings as any,
      );

      await withSettings.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());

      expect(buildDataAgentGraph).toHaveBeenCalledWith(
        expect.objectContaining({
          guards: {
            ...DEFAULT_GUARD_SETTINGS,
            answerNumbers: { enabled: true },
            emptyResultProbe: { enabled: true, maxFilters: 2 },
          },
        }),
      );
    });

    it('the second look for a missing concept grounds on the phrases alone, with the options of the answer (#852)', async () => {
      await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel(), false, {
        excludeVerifiedQueryIds: ['vq-under-test'],
      });
      const { coverageRetry } = (buildDataAgentGraph as jest.Mock).mock.calls.at(-1)[0];
      mockGroundingService.buildContextPack.mockClear();
      await coverageRetry.lookAgain(['proved reserves', 'water cut']);

      expect(mockGroundingService.buildContextPack).toHaveBeenCalledTimes(1);
      expect(mockGroundingService.buildContextPack).toHaveBeenCalledWith(mockOntologyId, 'proved reserves water cut', [], [], {
        databaseType: 'postgresql',
        excludeVerifiedQueryIds: ['vq-under-test'],
      });
    });

    it.each([{ lookAgain: { enabled: false } }, { enabled: false }])('no second look with conceptCoverage %j (#852)', async (conceptCoverage) => {
      const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: { guards: { conceptCoverage } } }) };
      const withSettings = new DataAgentAgentService(
        mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
        mockDiscoveryService, mockSandboxService, mockDataAgentService, settings as any,
      );
      await withSettings.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());
      expect((buildDataAgentGraph as jest.Mock).mock.calls.at(-1)[0].coverageRetry).toBeNull();
    });

    it('a run that ended with a larger pack stores its datasets and grounding (#852)', async () => {
      const larger = makePack();
      larger.datasets = [...larger.datasets, { ...larger.datasets[0], name: 'Found', reasons: ['coverage_retry'] }] as any;
      const state = await mockGraph.invoke({});
      mockGraph.invoke.mockResolvedValueOnce({ ...state, contextPack: larger });
      await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());

      const stored = JSON.stringify(mockDataAgentService.updateAssistantMessage.mock.calls.at(-1));
      expect(stored).toContain('"Found"');
      expect(stored).toMatch(/"datasetsUsed":\[[^\]]*"Found"/);
    });

    it('should pass the default guards when the settings cannot be read (epic #166)', async () => {
      const settings = { getSettings: jest.fn().mockRejectedValue(new Error('db down')) };
      const withSettings = new DataAgentAgentService(
        mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
        mockDiscoveryService, mockSandboxService, mockDataAgentService, settings as any,
      );

      await withSettings.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());

      expect(buildDataAgentGraph).toHaveBeenCalledWith(expect.objectContaining({ guards: DEFAULT_GUARD_SETTINGS }));
    });

    it('should build and invoke graph with correct parameters', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(buildDataAgentGraph).toHaveBeenCalledWith({
        llm: { model: 'mock-llm-default' },
        structuredLlm: { model: 'mock-llm-default' },
        phaseModels: expect.objectContaining({ default: { model: 'mock-llm-default' } }),
        neoOntologyService: mockNeoOntologyService,
        joinPathResolver: mockJoinPathResolver,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: mockOntologyId,
        connectionId: mockConnectionId,
        databaseName: 'warehouse',
        databaseType: 'postgresql',
        // DA5.1: the run's emit records activity events for metadata.activity
        emit: expect.any(Function),
        tracer: expect.any(Object),
        webSearchTool: null,
        fastPath: true, // dataAgent.fastPath.enabled defaults to on (DA2.13)
        guards: DEFAULT_GUARD_SETTINGS, // dataAgent.guards defaults (epic #166)
        valueIndexDenyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS, // empty-result probe (DA3.2)
        evidenceInPrompt: false, // dataAgent.evidence.inPrompt defaults to off (DA4.4)
        sqlErrors: expect.any(SqlErrorLog), // DIAG2.2: for metadata.diagnostics.sqlErrors
        // dataAgent.guards.conceptCoverage.lookAgain.enabled defaults to on (#852)
        coverageRetry: { lookAgain: expect.any(Function), extendPack: expect.any(Function) },
        measureCatalog: null, // dataAgent.guards.competingMeasures defaults to off (#853)
        modelFormats: { formatOfColumn: expect.any(Function), formatOfMetric: expect.any(Function) }, // NF.4 (#1488)
      });

      expect(mockGraph.invoke).toHaveBeenCalledWith({
        userQuestion: 'What is the count?',
        chatId: mockChatId,
        messageId: mockMessageId,
        userId: mockUserId,
        ontologyId: mockOntologyId,
        connectionId: mockConnectionId,
        databaseName: 'warehouse',
        databaseType: 'postgresql',
        conversationContext: expect.any(String),
        previousTurn: null,
        relevantDatasets: ['Dataset1', 'Dataset2'],
        relevantDatasetDetails: expect.arrayContaining([
          expect.objectContaining({
            name: 'Dataset1',
            yaml: expect.any(String),
          }),
          expect.objectContaining({
            name: 'Dataset2',
            yaml: expect.any(String),
          }),
        ]),
        semanticContext: null,
        contextPack: expect.objectContaining({ ontologyId: mockOntologyId }),
        ontologyDatasetNames: ['Dataset1', 'Dataset2', 'Dataset3'],
        userPreferences: expect.any(Array),
        clarificationRound: 0,
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        todayKind: 'utc',
        todayZone: 'UTC',
      });
    });

    it('should pass the pack metrics and model context for a version 2 ontology', async () => {
      const modelContext = { name: 'Sales', description: '', aiContext: 'Fiscal year starts in April.', graphVersion: 2 };
      const metrics = [
        {
          name: 'total_revenue',
          description: '',
          expressions: { ANSI_SQL: 'SUM(x)' },
          expression: 'SUM(x)',
          synonyms: [],
          aiContext: '',
          datasets: ['Dataset1'],
          unresolved: false,
          matched: true,
        },
      ];
      mockGroundingService.buildContextPack.mockResolvedValue(
        makePack({ model: modelContext, modelContext: 'Fiscal year starts in April.', graphVersion: 2, metrics }),
      );

      await service.executeAgent(mockChatId, mockMessageId, 'What is total revenue?', mockUserId, jest.fn(), testAnswerModel());

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({ semanticContext: { metrics, modelContext } }),
      );
    });

    it('should pass the value index matches and small-field values to the prompts, also for a version 1 ontology', async () => {
      const valueMatches = [{ phrase: 'california', dataset: 'Dataset1', field: 'state', value: 'CA', matchType: 'exact' as const }];
      const fieldValues = [{ dataset: 'Dataset1', field: 'status', values: ['open'], distinctCount: 1 }];
      mockGroundingService.buildContextPack.mockResolvedValue(makePack({ valueMatches, fieldValues }));

      await service.executeAgent(mockChatId, mockMessageId, 'Orders in California', mockUserId, jest.fn(), testAnswerModel());

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          semanticContext: { metrics: [], modelContext: null, values: { matches: valueMatches, fieldValues } },
        }),
      );
    });

    it('should treat metrics as absent for a version 1 ontology (no OntologyMeta)', async () => {
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());

      expect(mockGraph.invoke).toHaveBeenCalledWith(expect.objectContaining({ semanticContext: null }));
    });

    it('should handle chat not found error', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(null);

      const onEvent = jest.fn();

      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow('Chat not found');

      // Should not invoke graph if chat not found
      expect(mockGraph.invoke).not.toHaveBeenCalled();
    });

    it('should handle ontology not found error', async () => {
      const chatWithoutOntology = {
        ...mockChat,
        ontology: null,
      };
      mockPrisma.dataChat.findFirst.mockResolvedValue(chatWithoutOntology as any);

      const onEvent = jest.fn();

      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow('Ontology not found');

      expect(mockGraph.invoke).not.toHaveBeenCalled();
    });

    it('should handle ontology not ready error', async () => {
      const chatWithCreatingOntology = {
        ...mockChat,
        ontology: {
          ...mockChat.ontology,
          status: 'creating',
        },
      };
      mockPrisma.dataChat.findFirst.mockResolvedValue(
        chatWithCreatingOntology as any,
      );

      const onEvent = jest.fn();

      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow('Ontology is not ready');

      expect(mockGraph.invoke).not.toHaveBeenCalled();
    });

    it('should handle semantic model not found error', async () => {
      const chatWithoutSemanticModel = {
        ...mockChat,
        ontology: {
          ...mockChat.ontology,
          semanticModel: null,
        },
      };
      mockPrisma.dataChat.findFirst.mockResolvedValue(
        chatWithoutSemanticModel as any,
      );

      const onEvent = jest.fn();

      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
          testAnswerModel(),
        ),
      ).rejects.toThrow('Semantic model not found');

      expect(mockGraph.invoke).not.toHaveBeenCalled();
    });

    it('should handle agent execution error', async () => {
      mockGraph.invoke.mockRejectedValue(new Error('Graph execution failed'));

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        '',
        expect.objectContaining({ error: 'Graph execution failed', diagnostics: expect.anything() }),
        'failed',
      );

      expect(onEvent).toHaveBeenCalledWith({
        type: 'message_error',
        message: 'Graph execution failed',
      });
    });

    describe('whose today the run counts from (#1160)', () => {
      /** 23:30 UTC on the 25th: already the 26th in Tokyo. */
      const NOW = Date.parse('2026-12-25T23:30:00.000Z');
      let now: jest.SpyInstance;

      beforeEach(() => {
        now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
      });
      afterEach(() => now.mockRestore());

      const saved = (timeZone: unknown) => mockPrisma.userSettings.findUnique.mockResolvedValue({ value: { timeZone } } as any);

      async function ask(options?: { todayZone: 'UTC' }) {
        const events: any[] = [];
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, (e) => events.push(e), testAnswerModel(), false, options);
        const [, , metadata] = mockDataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
        return { events, metadata: metadata as any, state: mockGraph.invoke.mock.calls.at(-1)![0] };
      }

      it('takes the day in the zone of the asker profile, and names the zone nowhere in the answer', async () => {
        saved('Asia/Tokyo');
        const { events, metadata, state } = await ask();

        expect(mockPrisma.userSettings.findUnique).toHaveBeenCalledWith({ where: { userId: mockUserId }, select: { value: true } });
        expect(state).toMatchObject({ today: '2026-12-26', todayKind: 'local_differs', todayZone: 'Asia/Tokyo' });
        expect(metadata.today).toEqual({ day: '2026-12-26', source: 'profile' });
        expect(JSON.stringify(metadata)).not.toContain('Tokyo');
        expect(JSON.stringify(events)).not.toContain('Tokyo');
      });

      it.each([
        ['no settings row', null],
        ['no saved zone', { value: {} }],
        ['a zone that is not one', { value: { timeZone: 'Mars/Olympus' } }],
      ])('counts in UTC with %s', async (_name, row) => {
        mockPrisma.userSettings.findUnique.mockResolvedValue(row as any);
        const { metadata, state } = await ask();
        expect(state).toMatchObject({ today: '2026-12-25', todayKind: 'utc', todayZone: 'UTC' });
        expect(metadata.today).toEqual({ day: '2026-12-25', source: 'utc' });
      });

      it('counts in UTC when the profile cannot be read, with a warning of the user id only', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        try {
          mockPrisma.userSettings.findUnique.mockRejectedValue(new Error('SECRET_DB_DETAIL'));
          const { metadata, state } = await ask();
          expect(state).toMatchObject({ today: '2026-12-25', todayKind: 'utc', todayZone: 'UTC' });
          expect(metadata.today).toEqual({ day: '2026-12-25', source: 'utc' });
          const warnings = warn.mock.calls.filter((c) => String(c[0]).includes('time zone'));
          expect(warnings).toEqual([[`Could not read the time zone of user ${mockUserId}; today is counted in UTC`]]);
        } finally {
          warn.mockRestore();
        }
      });

      it('todayZone UTC (benchmarks) does not read the profile, whatever is saved', async () => {
        saved('Asia/Tokyo');
        const { metadata, state } = await ask({ todayZone: 'UTC' });
        expect(mockPrisma.userSettings.findUnique).not.toHaveBeenCalled();
        expect(state).toMatchObject({ today: '2026-12-25', todayKind: 'utc', todayZone: 'UTC' });
        expect(metadata.today).toEqual({ day: '2026-12-25', source: 'utc' });
      });
    });

    describe('metadata.diagnostics (DIAG.1, #515)', () => {
      const finished = () =>
        mockGraph.invoke.mockResolvedValue({
          plan: { complexity: 'simple', steps: [] },
          explainerOutput: {
            narrative: 'PRIVATE_ANSWER',
            dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
            caveats: [],
            charts: [],
          },
          verificationReport: { status: 'skipped', passed: false, checks: [], diagnosis: '', recommendedTarget: null },
          toolCalls: [],
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });

      it('stores the run context and the derived signals on a finished Standard answer', async () => {
        finished();
        await service.executeAgent(mockChatId, mockMessageId, 'PRIVATE_QUESTION', mockUserId, jest.fn(), testAnswerModel());
        const [, , metadata, status] = mockDataAgentService.updateAssistantMessage.mock.calls[0];
        const { diagnostics } = metadata as any;
        expect(status).toBe('complete');
        expect(diagnostics.context).toMatchObject({
          schemaVersion: 1,
          mode: 'standard',
          provider: 'openai',
          modelsByPhase: { sql: { model: 'mock-model-sql', reasoningEffort: 'medium' } },
          settings: { agentConfig: null },
        });
        expect(diagnostics.context.settings.dataAgent.valueIndex.denyPatternsCount).toBe(
          DEFAULT_VALUE_INDEX_DENY_PATTERNS.length,
        );
        expect(diagnostics.signals).toContainEqual({ code: 'check_inconclusive', phase: 'verifier', name: 'verification_skipped' });
        expect(JSON.stringify(diagnostics)).not.toMatch(/PRIVATE_QUESTION|PRIVATE_ANSWER/);
      });

      it('stores the grounding decisions and the versions, and keeps the decisions out of discovery_complete (DIAG2.1, #543)', async () => {
        finished();
        const decisions: ContextPack['decisions'] = {
          datasets: [{ name: 'Dataset1', role: 'candidate', score: 0.03, reasons: ['retrieved'], matchedFields: ['id'] }],
          omittedDatasets: [{ name: 'Dataset3', score: 0.01, rank: 2, reason: 'over_dataset_cap' }],
          concepts: [],
          matchedConceptCount: 0,
          metrics: [],
          caps: { maxDatasets: 1, maxConcepts: 8, maxConceptDatasets: 4 },
          trimming: { applied: false, budgetTokens: 1, estimatedTokensBefore: 1, estimatedTokensAfter: 1, trimmedDatasets: [] },
        };
        mockGroundingService.buildContextPack.mockResolvedValue(makePack({ decisions }));
        const model = { semantic_model: [] };
        mockPrisma.dataChat.findFirst.mockResolvedValue({
          ...mockChat,
          ontology: {
            ...mockChat.ontology,
            sourceModelHash: 'sha256:older',
            semanticModel: { ...mockChat.ontology.semanticModel, modelVersion: 3 },
          },
        } as any);
        mockPrisma.semanticModel.findUnique.mockResolvedValue({ model, modelVersion: 3 } as any);
        const onEvent = jest.fn();
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());

        const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(metadata.discovery.decisions).toEqual(decisions);
        expect(metadata.diagnostics.context.versions).toEqual({
          semanticModelId: 'model-123',
          semanticModelVersion: 3,
          ontologySourceModelHash: 'sha256:older',
          ontologyOutOfDate: true,
          businessLayerVersion: null,
          graphVersion: 1,
        });
        const event = onEvent.mock.calls.map((c) => c[0]).find((e) => e.type === 'discovery_complete');
        expect(event).toHaveProperty('packDatasets');
        expect(event).not.toHaveProperty('decisions');
      });

      it('a failed version read leaves nulls and the answer completes', async () => {
        finished();
        mockPrisma.dataChat.findFirst.mockResolvedValue({ ...mockChat, ontology: { ...mockChat.ontology, sourceModelHash: 'sha256:x' } } as any);
        mockPrisma.semanticModel.findUnique.mockRejectedValue(new Error('db down'));
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());
        const [, content, metadata, status] = mockDataAgentService.updateAssistantMessage.mock.calls[0] as any;
        expect([content, status]).toEqual(['PRIVATE_ANSWER', 'complete']);
        expect(metadata.diagnostics.context.versions).toMatchObject({ semanticModelVersion: null, ontologyOutOfDate: null, businessLayerVersion: null });
      });

      it('a version read that never ends does not hold the answer back', async () => {
        finished();
        mockPrisma.dataChat.findFirst.mockResolvedValue({ ...mockChat, ontology: { ...mockChat.ontology, sourceModelHash: 'sha256:x' } } as any);
        mockPrisma.semanticModel.findUnique.mockReturnValue(new Promise(() => undefined) as any);
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());
        const [, , metadata, status] = mockDataAgentService.updateAssistantMessage.mock.calls[0] as any;
        expect(status).toBe('complete');
        expect(metadata.diagnostics.context.versions.ontologyOutOfDate).toBeNull();
      });

      it('stores the SQL errors the run recorded without their text, and no field when there was none (DIAG2.2, #544)', async () => {
        finished();
        await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());
        const clean = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(clean.diagnostics).not.toHaveProperty('sqlErrors');

        mockDataAgentService.updateAssistantMessage.mockClear();
        const result = await mockGraph.invoke();
        mockGraph.invoke.mockImplementation(async () => {
          const { sqlErrors } = (buildDataAgentGraph as jest.Mock).mock.calls.at(-1)![0];
          sqlErrors.record({ kind: 'answer', engine: 'postgresql', stepId: 1 }, [
            { attempt: 'first', stage: 'validate', message: 'invalid input syntax for type integer: "PRIVATE_VALUE"', code: '22P02' },
          ]);
          return result;
        });
        await service.executeAgent(mockChatId, mockMessageId, 'q', mockUserId, jest.fn(), testAnswerModel());
        const stored = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(stored.diagnostics.sqlErrors).toEqual([
          {
            kind: 'answer',
            stepId: 1,
            subQuestionId: null,
            queryId: null,
            attempt: 'first',
            stage: 'validate',
            engine: 'postgresql',
            category: 'type_mismatch',
            engineCode: '22P02',
            identifiers: [],
          },
        ]);
        expect(JSON.stringify(stored)).not.toContain('PRIVATE_VALUE');
      });

      it('does not fail the answer when the diagnostics cannot be built: the metadata is stored without them', async () => {
        finished();
        const spy = (buildRunContext as jest.Mock).mockImplementationOnce(() => {
          throw new Error('boom');
        });
        const onEvent = jest.fn();
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());
        expect(spy).toHaveBeenCalled();
        const [, content, metadata, status] = mockDataAgentService.updateAssistantMessage.mock.calls[0];
        expect(content).toBe('PRIVATE_ANSWER');
        expect(status).toBe('complete');
        expect(metadata).toHaveProperty('verificationReport');
        expect(metadata).not.toHaveProperty('diagnostics');
        expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message_complete' }));
        expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message_error' }));
      });
    });

    describe('the model of the answer (#1388)', () => {
      const RECORD = { id: testRegisteredModel().id, name: 'Fast model', provider: 'Main account' };
      const none = { toolCalls: [], tokensUsed: { prompt: 0, completion: 0, total: 0 } };
      const clarify = { shouldClarify: true, clarificationQuestions: [{ question: 'Which year?', assumption: '2024' }] };

      it.each([
        ['complete', () => undefined],
        ['clarification_needed', () => mockGraph.invoke.mockResolvedValue({ ...none, plan: { complexity: 'simple', steps: [], ...clarify } })],
        ['failed', () => mockGraph.invoke.mockRejectedValue(new Error('Graph execution failed'))],
      ])('is stored by the names people see on an answer that ends %s', async (status, arrange) => {
        arrange();
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testRegisteredModel());
        const [, , metadata, ended] = mockDataAgentService.updateAssistantMessage.mock.calls.at(-1) as any[];
        expect([ended, metadata.answerModel]).toEqual([status, RECORD]);
        // Diagnostics go on holding the type of the provider
        expect(metadata.diagnostics.context.provider).toBe('openai');
      });

      it('its provider and settings reach the clients', async () => {
        const { ref, config } = testRegisteredModel();
        await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testRegisteredModel());
        expect(mockLlmService.getPhaseModels).toHaveBeenCalledWith(ref, config, expect.anything());
      });
    });

    it('should end the run with a clear error when the planner failed (no plan)', async () => {
      mockGraph.invoke.mockResolvedValue({
        plan: null,
        error: 'Planning failed: provider timeout',
        explainerOutput: null,
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });

      const onEvent = jest.fn();
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        expect.stringContaining('did not return a usable plan'),
        expect.objectContaining({ error: 'planning_failed' }),
        'failed',
      );
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'message_error', code: 'planning_failed' }),
      );
      expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message_complete' }));
    });

    it('says that the model is retired when planning failed for it (#1569)', async () => {
      const sentence =
        'Anthropic does not offer the model "claude-sonnet-4-5-20250929": it is retired or its name is not known. ' +
        'An administrator can choose another model under Administration, LLM providers.';
      mockGraph.invoke.mockResolvedValue({
        plan: null,
        error: `Planning failed: ${sentence}`,
        explainerOutput: null,
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });

      const onEvent = jest.fn();
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());

      // The sentence without the node's "Planning failed: " prefix, and no advice to try again
      const message = `I could not work out how to answer this question. ${sentence} No data was queried.`;
      expect(onEvent).toHaveBeenCalledWith({ type: 'message_error', message, code: 'planning_failed' });
      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        message,
        expect.objectContaining({ error: 'planning_failed' }),
        'failed',
      );
    });

    it('should store verification status and caveats in the message metadata', async () => {
      mockGraph.invoke.mockResolvedValue({
        plan: { complexity: 'simple', steps: [] },
        explainerOutput: {
          narrative: 'Answer',
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: ['The results were not verified: verification is skipped for simple queries.'],
          charts: [],
        },
        verificationReport: { status: 'skipped', passed: false, checks: [], diagnosis: '', recommendedTarget: null },
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });

      const onEvent = jest.fn();
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent, testAnswerModel());

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        'Answer',
        expect.objectContaining({
          verificationReport: { status: 'skipped', passed: false, checks: [] },
          caveats: ['The results were not verified: verification is skipped for simple queries.'],
        }),
        'complete',
      );
    });


    it('stores the answer numbers check in the message metadata when present, and omits it otherwise (DA3.4)', async () => {
      const explainerOutput = {
        narrative: 'Result of the query:',
        dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
        caveats: ['The answer text cited figures that did not match the result, so it was replaced with the result rows.'],
        charts: [],
        answerCheck: { outcome: 'fallback', cited: 2, supported: 0 },
      };
      mockGraph.invoke.mockResolvedValue({
        plan: { complexity: 'simple', steps: [] },
        explainerOutput,
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());
      let metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata.answerCheck).toEqual({ outcome: 'fallback', cited: 2, supported: 0 });
      expect(metadata.caveats).toEqual(explainerOutput.caveats);

      mockDataAgentService.updateAssistantMessage.mockClear();
      const { answerCheck: _omit, ...withoutCheck } = explainerOutput;
      mockGraph.invoke.mockResolvedValue({
        plan: { complexity: 'simple', steps: [] },
        explainerOutput: withoutCheck,
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());
      metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata).not.toHaveProperty('answerCheck');
    });

    it('stores metadata.periodCoverage from the steps of the answer, and omits it when no step has one (#855)', async () => {
      const covered = { min: '2026-01-01', max: '2026-05-31' };
      const filter = { dataset: 'orders', column: 'ordered_on', requested: { from: '2026-07-01', to: '2026-09-30' }, covered };
      const state = (periodCoverage?: unknown) => ({
        plan: { complexity: 'simple', steps: [] },
        explainerOutput: { narrative: 'Answer', dataLineage: null, caveats: [], charts: [] },
        stepResults: [{ stepId: 1, description: '', strategy: 'sql', sqlResult: { rowCount: 0, columns: ['n'], data: '' }, ...(periodCoverage ? { periodCoverage } : {}) }],
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });
      const coverage = { overlap: 'none', filters: [filter] };

      mockGraph.invoke.mockResolvedValue(state(coverage));
      await service.executeAgent(mockChatId, mockMessageId, 'Orders last quarter?', mockUserId, jest.fn(), testAnswerModel());
      let metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata.periodCoverage).toEqual(coverage);

      mockDataAgentService.updateAssistantMessage.mockClear();
      mockGraph.invoke.mockResolvedValue(state());
      await service.executeAgent(mockChatId, mockMessageId, 'Orders last quarter?', mockUserId, jest.fn(), testAnswerModel());
      metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata).not.toHaveProperty('periodCoverage');
    });

    it('stores metadata.evidence and the metric conformance outcome of a data answer, and sends them in message_complete (DA4.4)', async () => {
      const evidence = {
        concepts: [], path: [], mappings: [], metrics: [], datasets: ['orders'], columns: ['orders.amount'], joins: [], filters: [],
        timeWindow: null, grain: null, checks: [], caveats: [], source: 'parsed_sql',
        queries: [{ queryId: 'step-1', sql: 'SELECT 1', engine: 'warehouse', rowCount: 1, truncated: false, executedAt: '2026-12-21T00:00:00.000Z' }],
      };
      const metricConformance = { checked: true, verbatim: 0, adapted: [] };
      mockGraph.invoke.mockResolvedValue({
        plan: { complexity: 'simple', steps: [] },
        explainerOutput: {
          narrative: 'One.',
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 1 },
          caveats: [],
          charts: [],
          evidence,
          metricConformance,
        },
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });
      const onEvent = jest.fn();
      await service.executeAgent(mockChatId, mockMessageId, 'How many?', mockUserId, onEvent, testAnswerModel());
      const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata.evidence).toEqual(evidence);
      expect(metadata.guards).toEqual({ metricConformance });
      const complete = onEvent.mock.calls.map((c) => c[0]).find((e) => e.type === 'message_complete');
      expect(complete.metadata.evidence).toEqual(evidence);
    });

    describe('follow-up questions (DA4.22)', () => {
      const evidence = {
        concepts: [], path: [], mappings: [], datasets: ['Dataset1'], columns: ['Dataset1.region_name'], joins: [], filters: [],
        metrics: [{ name: 'net_revenue', expression: 'SUM(x)', fingerprint: 'f', usage: 'verbatim' }],
        timeWindow: '2024', grain: 'Dataset1.region_name', checks: [], caveats: [], source: 'parsed_sql',
        queries: [{ queryId: 'step-1', sql: 'SELECT 1', engine: 'warehouse', rowCount: 2, truncated: false, executedAt: '2026-12-21T00:00:00.000Z' }],
      };
      const yaml = 'name: Dataset1\nprimary_key: [id]\nfields:\n  - name: id\n  - name: region_name\n  - name: segment\n';

      beforeEach(() => {
        mockGroundingService.buildContextPack.mockImplementation(async () => {
          const pack = makePack();
          return { ...pack, datasets: [{ ...pack.datasets[0], yaml }, pack.datasets[1]] };
        });
        mockGraph.invoke.mockResolvedValue({
          plan: { complexity: 'simple', steps: [] },
          explainerOutput: {
            narrative: 'Two.',
            dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: 2 },
            caveats: [],
            charts: [],
            evidence,
          },
          resultData: { 1: { columns: ['region_name', 'net_revenue'], rows: [['West', 10], ['East', 5]], rowCount: 2, truncated: false } },
          toolCalls: [],
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });
      });

      it('stores metadata.followUps built from the evidence and the pack, and sends them in message_complete', async () => {
        const onEvent = jest.fn();
        await service.executeAgent(mockChatId, mockMessageId, 'Net revenue by region in 2024', mockUserId, onEvent, testAnswerModel());
        const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(metadata.followUps).toEqual([
          { text: 'Net revenue by segment for 2024', kind: 'drill' },
          { text: 'Net revenue by region name for 2023', kind: 'compare' },
          { text: 'Net revenue for region name "West" by segment for 2024', kind: 'detail' },
        ]);
        const complete = onEvent.mock.calls.map((c) => c[0]).find((e) => e.type === 'message_complete');
        expect(complete.metadata.followUps).toEqual(metadata.followUps);
      });

      it('names the fields as the business model does; the labels stand when it cannot be read (#856)', async () => {
        const attributeDisplayNames = jest.fn().mockResolvedValueOnce(new Map([['dataset1.region_name', 'Sales area']])).mockRejectedValueOnce(new Error('down'));
        const withBusiness = new DataAgentAgentService(
          mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
          mockDiscoveryService, mockSandboxService, mockDataAgentService, undefined, { attributeDisplayNames, getLayerVersion: jest.fn().mockResolvedValue(1) } as any,
        );
        const compare = async () => {
          mockDataAgentService.updateAssistantMessage.mockClear();
          await withBusiness.executeAgent(mockChatId, mockMessageId, 'Net revenue by region in 2024', mockUserId, jest.fn(), testAnswerModel());
          return (mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any).followUps.find((f: any) => f.kind === 'compare').text;
        };
        expect(await compare()).toBe('Net revenue by sales area for 2023');
        expect(await compare()).toBe('Net revenue by region name for 2023');
        expect(attributeDisplayNames).toHaveBeenCalledWith(expect.any(String), ['Dataset1']);
      });

      it('stores no followUps when dataAgent.suggestions.enabled is off', async () => {
        const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: { suggestions: { enabled: false } } }) };
        const withSettings = new DataAgentAgentService(
          mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
          mockDiscoveryService, mockSandboxService, mockDataAgentService, settings as any,
        );
        await withSettings.executeAgent(mockChatId, mockMessageId, 'Net revenue by region in 2024', mockUserId, jest.fn(), testAnswerModel());
        const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(metadata.evidence).toBeDefined();
        expect(metadata).not.toHaveProperty('followUps');
      });

      it('never logs the text of a follow-up', async () => {
        const log = jest.spyOn((service as any).logger, 'log');
        await service.executeAgent(mockChatId, mockMessageId, 'Net revenue by region in 2024', mockUserId, jest.fn(), testAnswerModel());
        const lines = log.mock.calls.map((c) => String(c[0]));
        expect(lines.some((l) => l.startsWith('follow_ups count=3 kinds=drill,compare,detail'))).toBe(true);
        expect(lines.some((l) => /West|segment for 2024/.test(l))).toBe(false);
      });
    });

    it('stores no evidence on a conversational or cannot-answer message, nor on a clarification (DA4.4)', async () => {
      for (const extra of [{ plan: { complexity: 'conversational', steps: [] } }, { plan: { complexity: 'simple', steps: [] }, cannotAnswer: { reason: 'no data' } }]) {
        mockDataAgentService.updateAssistantMessage.mockClear();
        mockGraph.invoke.mockResolvedValue({
          ...extra,
          explainerOutput: { narrative: 'Hi.', dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null }, caveats: [], charts: [] },
          toolCalls: [],
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });
        await service.executeAgent(mockChatId, mockMessageId, 'Hello', mockUserId, jest.fn(), testAnswerModel());
        const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
        expect(metadata).not.toHaveProperty('evidence');
        expect(metadata).not.toHaveProperty('guards');
        expect(metadata).not.toHaveProperty('followUps');
      }

      mockDataAgentService.updateAssistantMessage.mockClear();
      mockGraph.invoke.mockResolvedValue({
        plan: { complexity: 'simple', steps: [], shouldClarify: true, clarificationQuestions: [{ question: 'Which year?', assumption: '2024' }] },
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      });
      await service.executeAgent(mockChatId, mockMessageId, 'Revenue?', mockUserId, jest.fn(), testAnswerModel());
      const [, , metadata, status] = mockDataAgentService.updateAssistantMessage.mock.calls[0] as any[];
      expect(status).toBe('clarification_needed');
      expect(metadata).not.toHaveProperty('evidence');
    });

    it('labels the answer when the generated SQL matches a retrieved verified query (DA2.15)', async () => {
      const example = {
        id: 'vq-1',
        question: 'Orders in 2023',
        sql: "SELECT COUNT(*) FROM public.dataset1 WHERE year = 2023",
        notes: null,
        score: 0.9,
        datasets: ['Dataset1'],
      };
      mockGroundingService.buildContextPack.mockResolvedValue(makePack({ verifiedExamples: [example] }));
      const finalState = {
        plan: { complexity: 'simple', steps: [] },
        explainerOutput: { narrative: 'Answer', dataLineage: null, caveats: [], charts: [] },
        querySpecs: [{ stepId: 1, fullSql: 'select count(*)\nfrom public.dataset1 where year = 2024;' }],
        toolCalls: [],
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      };
      mockGraph.invoke.mockResolvedValue(finalState);

      await service.executeAgent(mockChatId, mockMessageId, 'Orders in 2024?', mockUserId, jest.fn(), testAnswerModel());
      const metadata = mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any;
      expect(metadata.verifiedQueryUsed).toEqual({ id: 'vq-1', question: 'Orders in 2023' });
      expect(metadata.verifiedExamples).toEqual([{ id: 'vq-1', score: 0.9 }]);

      // A different structure is not labelled
      mockDataAgentService.updateAssistantMessage.mockClear();
      mockGraph.invoke.mockResolvedValue({
        ...finalState,
        querySpecs: [{ stepId: 1, fullSql: 'SELECT COUNT(DISTINCT id) FROM public.dataset1 WHERE year = 2024' }],
      });
      await service.executeAgent(mockChatId, mockMessageId, 'Orders in 2024?', mockUserId, jest.fn(), testAnswerModel());
      expect((mockDataAgentService.updateAssistantMessage.mock.calls[0][2] as any).verifiedQueryUsed).toBeUndefined();
    });

    it('should proceed with the graph when the pack is empty but the ontology has datasets', async () => {
      mockGroundingService.buildContextPack.mockResolvedValue(makePack({ datasets: [], ontologyDatasetCount: 3 }));

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({ relevantDatasets: [], relevantDatasetDetails: [] }),
      );
    });

    it('should handle no datasets found error', async () => {
      mockGroundingService.buildContextPack.mockResolvedValue(makePack({ datasets: [], ontologyDatasetCount: 0 }));

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        expect.stringContaining('No datasets found'),
        expect.objectContaining({ error: 'no_datasets', diagnostics: expect.anything() }),
        'complete',
      );

      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'message_complete',
          metadata: { error: 'no_datasets' },
        }),
      );

      // Should not invoke graph when no datasets
      expect(mockGraph.invoke).not.toHaveBeenCalled();
    });

    it('should handle explainer output with no narrative (fallback)', async () => {
      mockGraph.invoke.mockResolvedValue({
        explainerOutput: null,
        toolCalls: [],
        tokensUsed: { prompt: 50, completion: 25, total: 75 },
        plan: null,
        revisionCount: 0,
      });

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        'I was unable to generate a response. Please try again.',
        expect.any(Object),
        'complete',
      );
    });

    it('should include all metadata fields in final message', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        expect.any(String),
        expect.objectContaining({
          toolCalls: expect.any(Array),
          tokensUsed: expect.objectContaining({
            prompt: expect.any(Number),
            completion: expect.any(Number),
            total: expect.any(Number),
          }),
          datasetsUsed: expect.any(Array),
          plan: expect.any(Object),
          dataLineage: expect.any(Object),
          revisionsUsed: expect.any(Number),
        }),
        'complete',
      );
    });

    it('builds one model per phase from the provider config (DA2.9)', async () => {
      const onEvent = jest.fn();
      const providerConfig = {
        reasoningLevel: 'high',
        temperature: 0.5,
        model: 'gpt-5.2',
        phases: { explainer: { reasoningLevel: 'none' } },
      };

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel('openai', providerConfig),
      );

      expect(mockLlmService.getPhaseModels).toHaveBeenCalledTimes(1);
      // DA5.1: the clients get the call time limit and no client retries (the tracer retries, visibly)
      expect(mockLlmService.getPhaseModels).toHaveBeenCalledWith('openai', providerConfig, { maxRetries: 0, timeoutMs: 120000, maxOutputTokens: 16000 });
      // The old "structuredLlm without reasoning" second model is gone
      expect(mockLlmService.getChatModel).not.toHaveBeenCalled();
    });

    it('passes the phase model map into the graph builder', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel('anthropic', { reasoningLevel: 'adaptive', model: 'claude-sonnet-4-5-20250929' }),
      );

      expect(buildDataAgentGraph).toHaveBeenCalledWith(
        expect.objectContaining({
          llm: { model: 'mock-llm-default' },
          phaseModels: expect.objectContaining({
            planner: { model: 'mock-llm-planner' },
            sql: { model: 'mock-llm-sql' },
            repair: { model: 'mock-llm-repair' },
            verifier: { model: 'mock-llm-verifier' },
            explainer: { model: 'mock-llm-explainer' },
            chart: { model: 'mock-llm-chart' },
          }),
        }),
      );
    });

    it('should handle graph execution with verification failure', async () => {
      mockGraph.invoke.mockResolvedValue({
        explainerOutput: {
          narrative: 'Results with caveats',
          dataLineage: {
            datasets: ['Dataset1'],
            joins: [],
            timeWindow: null,
            filters: [],
            grain: 'row-level',
            rowCount: 10,
          },
          caveats: ['Verification failed after 3 attempts'],
          charts: [],
        },
        toolCalls: [],
        tokensUsed: { prompt: 200, completion: 100, total: 300 },
        plan: {
          complexity: 'analytical',
          intent: 'Complex query',
          metrics: [],
          dimensions: [],
          timeWindow: null,
          filters: [],
          grain: 'total',
          ambiguities: [],
          acceptanceChecks: [],
          shouldClarify: false,
          clarificationQuestions: [],
          confidenceLevel: 'medium',
          steps: [],
        },
        verificationReport: {
          passed: false,
          checks: [
            { name: 'final_check', passed: false, message: 'Still failing' },
          ],
        },
        revisionCount: 3,
      });

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        'Results with caveats',
        expect.objectContaining({
          verificationReport: expect.objectContaining({
            passed: false,
          }),
          revisionsUsed: 3,
        }),
        'complete',
      );
    });

    it('should count clarification rounds from conversation history', async () => {
      // Setup messages with clarification_needed status
      const clarificationMessages = [
        {
          id: 'msg-1',
          chatId: mockChatId,
          role: 'user',
          content: 'What is revenue?',
          status: 'complete',
          metadata: {},
          createdAt: new Date('2024-01-01'),
        },
        {
          id: 'msg-2',
          chatId: mockChatId,
          role: 'assistant',
          content: 'Clarification questions...',
          status: 'clarification_needed',
          metadata: {},
          createdAt: new Date('2024-01-02'),
        },
        {
          id: 'msg-3',
          chatId: mockChatId,
          role: 'user',
          content: 'I mean gross revenue',
          status: 'complete',
          metadata: {},
          createdAt: new Date('2024-01-03'),
        },
        {
          id: 'msg-4',
          chatId: mockChatId,
          role: 'assistant',
          content: 'More clarification needed...',
          status: 'clarification_needed',
          metadata: {},
          createdAt: new Date('2024-01-04'),
        },
      ];

      mockPrisma.dataChatMessage.findMany.mockResolvedValue(clarificationMessages as any);

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'Final question',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      // Should count 2 clarification_needed messages
      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          clarificationRound: 2,
        }),
      );
    });

    it('should pass clarificationRound=0 when no clarification_needed messages exist', async () => {
      const regularMessages = [
        {
          id: 'msg-1',
          chatId: mockChatId,
          role: 'user',
          content: 'Question 1',
          status: 'complete',
          metadata: {},
          createdAt: new Date('2024-01-01'),
        },
        {
          id: 'msg-2',
          chatId: mockChatId,
          role: 'assistant',
          content: 'Answer 1',
          status: 'complete',
          metadata: {},
          createdAt: new Date('2024-01-02'),
        },
      ];

      mockPrisma.dataChatMessage.findMany.mockResolvedValue(regularMessages as any);

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'New question',
        mockUserId,
        onEvent,
        testAnswerModel(),
      );

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          clarificationRound: 0,
        }),
      );
    });

    it('#850: a clarification reply is grounded and answered as the original question plus the reply', async () => {
      // Newest first, as stored: the reply itself, the clarification, the question, and an older exchange that is over
      const row = (role: string, content: string, status = 'complete', metadata: object = {}) => ({ role, content, status, metadata });
      mockPrisma.dataChatMessage.findMany.mockResolvedValueOnce([
        row('user', 'ship date'),
        row('assistant', 'Which date?', 'clarification_needed', { clarificationQuestions: [{ question: 'Which date field?', assumption: 'order date' }] }),
        row('user', 'Sales by month'),
        row('assistant', 'Answer 1'),
        row('user', 'USD'),
        row('assistant', 'Which currency?', 'clarification_needed'),
        row('user', 'Sales by region'),
      ] as any);
      mockGraph.invoke.mockResolvedValueOnce({
        ...(await mockGraph.invoke()),
        plan: { complexity: 'simple', intent: 'x', metrics: [], dimensions: [], filters: [], grain: '', ambiguities: [], steps: [{ id: 1, description: 's', strategy: 'sql', datasets: ['orders'] }] },
      });

      await service.executeAgent(mockChatId, mockMessageId, 'ship date', mockUserId, jest.fn(), testAnswerModel());

      const question = 'Sales by month\n\nClarification: ship date';
      expect(mockGroundingService.buildContextPack.mock.calls[0][1]).toBe(question);
      // The round counts the current chain only, not the older clarification
      expect(mockGraph.invoke).toHaveBeenLastCalledWith(expect.objectContaining({ userQuestion: question, clarificationRound: 1 }));
      const metadata = mockDataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
      expect(metadata.resolvedQuestion).toEqual({ isReply: true, rounds: 1 });
      expect(metadata.turnSummary.question).toBe('Sales by month');
    });

    describe('part of the conversation not used (#1107)', () => {
      /** A chat of `n` messages, newest first as the database returns it. */
      const chatOf = (n: number, text = (i: number) => `message ${i}`) =>
        Array.from({ length: n }, (_, i) => ({
          id: `m${i}`,
          chatId: mockChatId,
          role: i % 2 ? 'assistant' : 'user',
          content: text(i),
          status: 'complete',
          metadata: {},
          createdAt: new Date(2024, 0, 1, 0, i),
        })).reverse();

      /** Honours `take`; the clarification lookup of step 7 gets nothing. */
      function mockChatHistory(all: any[]) {
        mockPrisma.dataChatMessage.findMany.mockImplementation((async (args: any) =>
          args?.where?.role === 'assistant' ? [] : all.slice(0, args.take)) as any);
        mockPrisma.dataChatMessage.count.mockResolvedValue(all.length as any);
      }

      const withDataAgent = (dataAgent: Record<string, unknown>) =>
        new DataAgentAgentService(
          mockPrisma as any, mockLlmService, mockGroundingService as any, mockJoinPathResolver as any, mockNeoOntologyService,
          mockDiscoveryService, mockSandboxService, mockDataAgentService,
          { getSettings: jest.fn().mockResolvedValue({ dataAgent }) } as any,
        );

      const stored = () => mockDataAgentService.updateAssistantMessage.mock.calls.at(-1)![2] as any;
      const historyRead = () =>
        mockPrisma.dataChatMessage.findMany.mock.calls.map((c: any[]) => c[0]).find((a: any) => a.where.role === undefined) as any;
      const ask = (target = service) => target.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn(), testAnswerModel());

      it('stores the caveat and the counts when the chat is longer than what was read', async () => {
        mockChatHistory(chatOf(27));

        await ask();

        expect(historyRead().take).toBe(10);
        expect(mockPrisma.dataChatMessage.count).toHaveBeenCalledWith({
          where: { chatId: mockChatId, status: { in: ['complete', 'clarification_needed'] } },
        });
        expect(stored().conversation).toEqual({ read: 10, dataTurns: 0, droppedMessages: 0, droppedTurns: 0, olderMessages: 17 });
        expect(stored().caveats).toEqual([CONVERSATION_NOT_USED_CAVEAT]);
      });

      it('adds the caveat once, after the caveats of the answer', async () => {
        mockChatHistory(chatOf(27));
        mockGraph.invoke.mockResolvedValue({
          explainerOutput: { narrative: 'A', dataLineage: null, caveats: ['Own caveat', CONVERSATION_NOT_USED_CAVEAT], charts: [] },
          toolCalls: [],
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        });

        await ask();

        expect(stored().caveats).toEqual(['Own caveat', CONVERSATION_NOT_USED_CAVEAT]);
      });

      it('stores the caveat when messages were dropped to fit the budget, without counting a short chat', async () => {
        mockChatHistory(chatOf(9, (i) => `message ${i} ${'x'.repeat(490)}`));

        await ask(withDataAgent({ conversation: { contextBudgetTokens: 1000 } }));

        expect(mockPrisma.dataChatMessage.count).not.toHaveBeenCalled();
        expect(stored().conversation).toMatchObject({ read: 9, olderMessages: 0, droppedTurns: 0 });
        expect(stored().conversation.droppedMessages).toBeGreaterThan(0);
        expect(stored().caveats).toEqual([CONVERSATION_NOT_USED_CAVEAT]);
      });

      it('stores neither on a short chat, and does not count', async () => {
        mockChatHistory(chatOf(9));

        await ask();

        expect(mockPrisma.dataChatMessage.count).not.toHaveBeenCalled();
        expect(stored()).not.toHaveProperty('conversation');
        expect(stored().caveats).toBeUndefined();
      });

      it('stores neither when the chat is exactly as long as what was read', async () => {
        mockChatHistory(chatOf(10));

        await ask();

        expect(mockPrisma.dataChatMessage.count).toHaveBeenCalledTimes(1);
        expect(stored()).not.toHaveProperty('conversation');
        expect(stored().caveats).toBeUndefined();
      });

      it('reads as many messages as historyMessages says', async () => {
        mockChatHistory(chatOf(27));

        await ask(withDataAgent({ conversation: { historyMessages: 30 } }));

        expect(historyRead().take).toBe(30);
        expect(mockGroundingService.buildContextPack.mock.calls[0][2]).toHaveLength(27);
        expect(mockPrisma.dataChatMessage.count).not.toHaveBeenCalled();
        expect(stored()).not.toHaveProperty('conversation');
      });

      it('gives grounding and the graph the same inputs at the default, whether or not older messages exist', async () => {
        const last10 = chatOf(27).slice(0, 10);
        const inputs = async (all: any[]) => {
          mockChatHistory(all);
          await ask();
          return { graph: mockGraph.invoke.mock.calls.at(-1)![0], grounding: mockGroundingService.buildContextPack.mock.calls.at(-1) };
        };

        const short = await inputs(last10);
        const long = await inputs(chatOf(27));

        const { conversationContext, ...rest } = long.graph;
        const { conversationContext: shortContext, ...shortRest } = short.graph;
        // What the history read gave before #1107: the last 10 messages, oldest first, default budget
        expect(conversationContext).toBe(buildConversationContext([...last10].reverse(), 6000).text);
        expect(conversationContext).toBe(shortContext);
        expect(conversationContext).not.toContain(CONVERSATION_NOT_USED_CAVEAT);
        expect(long.grounding).toEqual(short.grounding);
        expect(JSON.stringify(rest, (k, v) => (/startedAt|At$/.test(k) ? undefined : v))).toBe(
          JSON.stringify(shortRest, (k, v) => (/startedAt|At$/.test(k) ? undefined : v)),
        );
      });

      it('resolves a clarification chain longer than 10 messages with historyMessages 30', async () => {
        const original = 'Which projects are over budget?';
        const oldestFirst: any[] = [{ role: 'user', content: original, status: 'complete', metadata: {} }];
        for (let i = 1; i <= 6; i++) {
          oldestFirst.push(
            { role: 'assistant', content: 'I need to clarify', status: 'clarification_needed', metadata: { clarificationQuestions: [{ question: `Q${i}?`, assumption: `a${i}` }] } },
            { role: 'user', content: `reply ${i}`, status: 'complete', metadata: {} },
          );
        }
        mockChatHistory([...oldestFirst].reverse());

        await withDataAgent({ conversation: { historyMessages: 30 } }).executeAgent(mockChatId, mockMessageId, 'reply 6', mockUserId, jest.fn(), testAnswerModel());

        const question = mockGroundingService.buildContextPack.mock.calls[0][1] as string;
        expect(question.startsWith(`${original}\n\nClarification: reply 1`)).toBe(true);
        expect(question.endsWith('Clarification: reply 6')).toBe(true);
        expect(stored().resolvedQuestion).toEqual({ isReply: true, rounds: 6 });
      });

      it('logs the counts and never the question or a message', async () => {
        mockChatHistory(chatOf(27, (i) => `secret message ${i}`));
        const log = jest.spyOn((service as any).logger, 'log');

        await service.executeAgent(mockChatId, mockMessageId, 'secret question', mockUserId, jest.fn(), testAnswerModel());

        const lines = log.mock.calls.map((c) => String(c[0]));
        const line = lines.find((l) => l.startsWith('Conversation context:'));
        expect(line).toMatch(
          /^Conversation context: 0 data turns, 10 messages, ~\d+\/6000 tokens, read=10 droppedMessages=0 droppedTurns=0 olderMessages=17$/,
        );
        expect(lines.some((l) => l.includes('secret'))).toBe(false);
      });
    });

    describe('Step 7: preference capture from a clarification reply', () => {
      const clarificationQuestions = [
        { question: 'Which date field?', assumption: 'order date' },
      ];
      const clarificationMsg = {
        id: 'clar-msg',
        chatId: mockChatId,
        role: 'assistant',
        content: 'I need to clarify',
        status: 'clarification_needed',
        metadata: { clarificationQuestions },
        createdAt: new Date('2024-01-03'),
      };

      /** Emulates the lookup: role/id filters, newest first, take 1; other calls get the history. */
      function mockHistory(messages: any[]) {
        mockPrisma.dataChatMessage.findMany.mockImplementation((async (args: any) => {
          if (args?.where?.role === 'assistant') {
            const notId = args.where.id?.not;
            return messages
              .filter((m) => m.role === 'assistant' && m.id !== notId)
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, args.take ?? messages.length);
          }
          return mockMessages;
        }) as any);
      }

      function setMode(mode: string) {
        mockDataAgentService.getEffectivePreferences.mockResolvedValue([
          { key: 'auto_capture_mode', value: mode },
        ] as any);
      }

      const notEmitted = (onEvent: jest.Mock) => {
        expect(onEvent).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'preference_auto_saved' }),
        );
        expect(onEvent).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'preference_suggested' }),
        );
      };

      it('stores the user answer with source auto_captured, not the assumption', async () => {
        mockHistory([clarificationMsg]);
        const onEvent = jest.fn();

        await service.executeAgent(
          mockChatId,
          mockMessageId,
          'Sales by month\n\nClarification: ship date',
          mockUserId,
          onEvent,
          testAnswerModel(),
        );

        expect(mockDataAgentService.createPreference).toHaveBeenCalledTimes(1);
        expect(mockDataAgentService.createPreference).toHaveBeenCalledWith(mockUserId, {
          ontologyId: mockOntologyId,
          key: 'Which date field?',
          value: 'ship date',
          source: 'auto_captured',
        });
        expect(onEvent).toHaveBeenCalledWith({
          type: 'preference_auto_saved',
          preferences: [
            { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
          ],
        });
      });

      it('stores the assumption with source auto_assumed when the user proceeds', async () => {
        mockHistory([clarificationMsg]);
        const onEvent = jest.fn();

        await service.executeAgent(
          mockChatId,
          mockMessageId,
          'Sales by month\n\nProceed with these assumptions: order date',
          mockUserId,
          onEvent,
          testAnswerModel(),
        );

        expect(mockDataAgentService.createPreference).toHaveBeenCalledWith(
          mockUserId,
          expect.objectContaining({
            key: 'Which date field?',
            value: 'order date',
            source: 'auto_assumed',
          }),
        );
        expect(onEvent).toHaveBeenCalledWith({
          type: 'preference_auto_saved',
          preferences: [
            { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
          ],
        });
      });

      it('does nothing when the previous assistant message is not a clarification', async () => {
        const olderClarification = {
          ...clarificationMsg,
          id: 'older-clar',
          createdAt: new Date('2024-01-01'),
        };
        const completeMsg = {
          ...clarificationMsg,
          id: 'latest-complete',
          status: 'complete',
          metadata: {},
          createdAt: new Date('2024-01-05'),
        };
        mockHistory([olderClarification, completeMsg]);
        const onEvent = jest.fn();

        await service.executeAgent(
          mockChatId,
          mockMessageId,
          'A later question\n\nClarification: ship date',
          mockUserId,
          onEvent,
          testAnswerModel(),
        );

        expect(mockDataAgentService.createPreference).not.toHaveBeenCalled();
        notEmitted(onEvent);
      });

      it("in 'ask' mode emits preference_suggested with the user's value and source", async () => {
        mockHistory([clarificationMsg]);
        setMode('ask');
        const onEvent = jest.fn();

        await service.executeAgent(
          mockChatId,
          mockMessageId,
          'Sales by month\n\nClarification: ship date',
          mockUserId,
          onEvent,
          testAnswerModel(),
        );

        expect(mockDataAgentService.createPreference).not.toHaveBeenCalled();
        expect(onEvent).toHaveBeenCalledWith({
          type: 'preference_suggested',
          suggestions: [
            {
              key: 'Which date field?',
              value: 'ship date',
              source: 'auto_captured',
              question: 'Which date field?',
            },
          ],
        });
      });

      it("in 'off' mode saves and emits nothing", async () => {
        mockHistory([clarificationMsg]);
        setMode('off');
        const onEvent = jest.fn();

        await service.executeAgent(
          mockChatId,
          mockMessageId,
          'Sales by month\n\nClarification: ship date',
          mockUserId,
          onEvent,
          testAnswerModel(),
        );

        expect(mockDataAgentService.createPreference).not.toHaveBeenCalled();
        notEmitted(onEvent);
      });
    });
  });
});

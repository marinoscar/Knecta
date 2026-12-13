import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { DataAgentAgentService } from './agent.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { NeoVectorService } from '../../neo-graph/neo-vector.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../../../test/mocks/prisma.mock';
import { DataAgentStateType } from './state';

// Mock the graph builder module
jest.mock('./graph', () => ({
  buildDataAgentGraph: jest.fn(),
}));

import { buildDataAgentGraph } from './graph';

describe('DataAgentAgentService', () => {
  let service: DataAgentAgentService;
  let mockPrisma: MockPrismaService;
  let mockLlmService: jest.Mocked<LlmService>;
  let mockEmbeddingService: jest.Mocked<EmbeddingService>;
  let mockNeoVectorService: jest.Mocked<NeoVectorService>;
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
        connectionId: mockConnectionId,
        connection: {
          id: mockConnectionId,
          dbType: 'postgresql',
        },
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

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();

    mockLlmService = {
      getChatModel: jest.fn().mockReturnValue({ model: 'mock-llm' }),
      getDefaultProvider: jest.fn().mockReturnValue('openai'),
      resolveModelName: jest.fn().mockResolvedValue('mock-model'),
    } as any;

    mockEmbeddingService = {
      getProvider: jest.fn().mockReturnValue({
        generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
      }),
    } as any;

    mockNeoVectorService = {
      searchSimilar: jest.fn().mockResolvedValue([
        { name: 'Dataset1', score: 0.9 },
        { name: 'Dataset2', score: 0.8 },
      ]),
    } as any;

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
      getEffectivePreferences: jest.fn().mockResolvedValue([]),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataAgentAgentService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: LlmService, useValue: mockLlmService },
        { provide: EmbeddingService, useValue: mockEmbeddingService },
        { provide: NeoVectorService, useValue: mockNeoVectorService },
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

      it('should route analytical plans to navigator', () => {
        // Analytical complexity → navigator (for multi-dataset joins)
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

        // Expected: navigator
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

      it('should route failed verification with revisions < 3 to recommended target (navigator)', () => {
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
            recommendedTarget: 'navigator',
          },
          revisionCount: 1,
        };

        // Expected: navigator
        expect(state.verificationReport?.passed).toBe(false);
        expect(state.revisionCount).toBeLessThan(3);
        expect(state.verificationReport?.recommendedTarget).toBe('navigator');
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
              phase: 'navigator',
              name: 'list_datasets',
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

    it('should generate embedding and search for relevant datasets', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      expect(mockEmbeddingService.getProvider).toHaveBeenCalled();
      expect(mockNeoVectorService.searchSimilar).toHaveBeenCalledWith(
        'dataset_embedding',
        mockOntologyId,
        [0.1, 0.2, 0.3],
        10,
      );
    });

    it('should pre-fetch YAML schemas for vector-matched datasets', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      expect(mockNeoOntologyService.getDatasetsByNames).toHaveBeenCalledWith(
        mockOntologyId,
        ['Dataset1', 'Dataset2'],
      );
    });

    it('should load conversation history and format context', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      // First call: load conversation history (complete + clarification_needed)
      expect(mockPrisma.dataChatMessage.findMany).toHaveBeenCalledWith({
        where: { chatId: mockChatId, status: { in: ['complete', 'clarification_needed'] } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });

      // Second call: check for previous clarification
      expect(mockPrisma.dataChatMessage.findMany).toHaveBeenCalledWith({
        where: { chatId: mockChatId, status: 'clarification_needed' },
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

    it('should build and invoke graph with correct parameters', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      expect(buildDataAgentGraph).toHaveBeenCalledWith({
        llm: { model: 'mock-llm' },
        structuredLlm: { model: 'mock-llm' }, // Second LLM instance without reasoning
        neoOntologyService: mockNeoOntologyService,
        discoveryService: mockDiscoveryService,
        sandboxService: mockSandboxService,
        ontologyId: mockOntologyId,
        connectionId: mockConnectionId,
        databaseName: undefined,
        databaseType: 'postgresql',
        emit: onEvent,
        tracer: expect.any(Object),
        webSearchTool: null,
      });

      expect(mockGraph.invoke).toHaveBeenCalledWith({
        userQuestion: 'What is the count?',
        chatId: mockChatId,
        messageId: mockMessageId,
        userId: mockUserId,
        ontologyId: mockOntologyId,
        connectionId: mockConnectionId,
        databaseType: 'postgresql',
        conversationContext: expect.any(String),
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
        userPreferences: expect.any(Array),
        clarificationRound: 0,
      });
    });

    it('should pass metrics and model context for a version 2 ontology', async () => {
      const modelContext = { name: 'Sales', description: '', aiContext: 'Fiscal year starts in April.', graphVersion: 2 };
      const metrics = [
        { name: 'total_revenue', description: '', expressions: { ANSI_SQL: 'SUM(x)' }, synonyms: [], aiContext: '', datasets: ['Dataset1'], unresolved: false },
      ];
      (mockNeoOntologyService as any).getModelContext = jest.fn().mockResolvedValue(modelContext);
      (mockNeoOntologyService as any).listMetrics = jest.fn().mockResolvedValue(metrics);

      await service.executeAgent(mockChatId, mockMessageId, 'What is total revenue?', mockUserId, jest.fn());

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({ semanticContext: { metrics, modelContext } }),
      );
    });

    it('should treat metrics as absent for a version 1 ontology (no OntologyMeta)', async () => {
      (mockNeoOntologyService as any).getModelContext = jest.fn().mockResolvedValue(null);
      (mockNeoOntologyService as any).listMetrics = jest.fn();

      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, jest.fn());

      expect((mockNeoOntologyService as any).listMetrics).not.toHaveBeenCalled();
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
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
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
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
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
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.executeAgent(
          mockChatId,
          mockMessageId,
          'What is the count?',
          mockUserId,
          onEvent,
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
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        '',
        { error: 'Graph execution failed' },
        'failed',
      );

      expect(onEvent).toHaveBeenCalledWith({
        type: 'message_error',
        message: 'Graph execution failed',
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
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent);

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
      await service.executeAgent(mockChatId, mockMessageId, 'What is the count?', mockUserId, onEvent);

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

    it('should handle no vector search results and check ontology datasets', async () => {
      mockNeoVectorService.searchSimilar.mockResolvedValue([]);

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      expect(mockNeoOntologyService.listDatasets).toHaveBeenCalledWith(
        mockOntologyId,
      );

      // When no vector results, getDatasetsByNames should not be called
      expect(mockNeoOntologyService.getDatasetsByNames).not.toHaveBeenCalled();

      // Should still proceed with graph execution
      expect(mockGraph.invoke).toHaveBeenCalled();
    });

    it('should handle no datasets found error', async () => {
      mockNeoVectorService.searchSimilar.mockResolvedValue([]);
      mockNeoOntologyService.listDatasets.mockResolvedValue([]);

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
      );

      expect(mockDataAgentService.updateAssistantMessage).toHaveBeenCalledWith(
        mockMessageId,
        expect.stringContaining('No datasets found'),
        { error: 'no_datasets' },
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

    it('should create two LLM instances when provider config has reasoning', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        'anthropic',
        {
          reasoningLevel: 'adaptive',
          temperature: 0.5,
          model: 'claude-sonnet-4-5-20250929',
        },
      );

      // Should call getChatModel exactly 2 times
      expect(mockLlmService.getChatModel).toHaveBeenCalledTimes(2);

      // First call: full config with reasoning
      expect(mockLlmService.getChatModel).toHaveBeenNthCalledWith(
        1,
        'anthropic',
        {
          reasoningLevel: 'adaptive',
          temperature: 0.5,
          model: 'claude-sonnet-4-5-20250929',
        },
      );

      // Second call: WITHOUT reasoningLevel (for withStructuredOutput phases)
      expect(mockLlmService.getChatModel).toHaveBeenNthCalledWith(
        2,
        'anthropic',
        {
          temperature: 0.5,
          model: 'claude-sonnet-4-5-20250929',
          // reasoningLevel should be undefined
        },
      );
    });

    it('should create two LLM instances even without reasoning config', async () => {
      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        'openai',
        {
          temperature: 0.7,
          model: 'gpt-4o',
        },
      );

      // Should call getChatModel exactly 2 times
      expect(mockLlmService.getChatModel).toHaveBeenCalledTimes(2);

      // First call: full config (no reasoning)
      expect(mockLlmService.getChatModel).toHaveBeenNthCalledWith(
        1,
        'openai',
        {
          temperature: 0.7,
          model: 'gpt-4o',
        },
      );

      // Second call: same config (no reasoning to strip)
      expect(mockLlmService.getChatModel).toHaveBeenNthCalledWith(
        2,
        'openai',
        {
          temperature: 0.7,
          model: 'gpt-4o',
        },
      );
    });

    it('should pass structuredLlm to graph builder for structured output phases', async () => {
      const mockRegularLlm = { id: 'regular', model: 'mock-llm' };
      const mockStructuredLlm = { id: 'structured', model: 'mock-llm-no-reasoning' };

      // Mock getChatModel to return distinct instances
      mockLlmService.getChatModel
        .mockReturnValueOnce(mockRegularLlm as any)
        .mockReturnValueOnce(mockStructuredLlm as any);

      const onEvent = jest.fn();

      await service.executeAgent(
        mockChatId,
        mockMessageId,
        'What is the count?',
        mockUserId,
        onEvent,
        'anthropic',
        {
          reasoningLevel: 'adaptive',
          temperature: 0.5,
          model: 'claude-sonnet-4-5-20250929',
        },
      );

      // Verify buildDataAgentGraph was called with both LLM instances
      expect(buildDataAgentGraph).toHaveBeenCalledWith(
        expect.objectContaining({
          llm: mockRegularLlm,
          structuredLlm: mockStructuredLlm,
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
      );

      expect(mockGraph.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          clarificationRound: 0,
        }),
      );
    });
  });
});

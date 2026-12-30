import { openAccess } from '../../test/helpers/open-access';
import { AccessService } from '../access/access.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SETUP_FAILURE_MESSAGE } from './answer-end';
import { ConfigService } from '@nestjs/config';
import { DataAgentService, shareEvidence } from './data-agent.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../../test/mocks/prisma.mock';
import { CreateChatDto } from './dto/create-chat.dto';
import { UpdateChatDto } from './dto/update-chat.dto';
import { ChatQueryDto } from './dto/chat-query.dto';
import { OntologyNotAvailableException } from './ontology-availability';
import { ModelChoiceService, ModelNotAvailableException } from '../llm/model-choice.service';
import { fixedModelChoice } from '../../test/helpers/model-choice';

describe('DataAgentService', () => {
  let service: DataAgentService;
  let mockPrisma: MockPrismaService;
  let models: ReturnType<typeof fixedModelChoice>;

  const mockUserId = 'user-123';
  const person = { id: mockUserId, roles: ['viewer'] };
  const mockOntologyId = 'ontology-123';
  const mockChatId = 'chat-123';

  const mockOntology = {
    id: mockOntologyId,
    name: 'Test Ontology',
    status: 'ready',
    dataAgentEnabled: true,
    createdByUserId: mockUserId,
    semanticModelId: 'model-123',
    semanticModel: {
      createdByUserId: mockUserId,
    },
  };

  const mockChat = {
    id: mockChatId,
    name: 'Test Chat',
    ontologyId: mockOntologyId,
    ownerId: mockUserId,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockMessage = {
    id: 'msg-123',
    chatId: mockChatId,
    role: 'user',
    content: 'Hello',
    status: 'complete',
    metadata: {},
    createdAt: new Date(),
  };

  let access: ReturnType<typeof openAccess>;
  const accessSettings = jest.fn();
  /** What a share is read with: its chat's ontology and owner. */
  const ownedChat = (owner: object = {}) => ({
    ontologyId: mockOntologyId,
    owner: { id: mockUserId, isActive: true, userRoles: [{ role: { name: 'contributor' } }], ...owner },
  });

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();
    models = fixedModelChoice();
    access = openAccess(mockPrisma);
    accessSettings.mockResolvedValue({ publicChatLinks: { enabled: true }, contributorsCreateConnections: false });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataAgentService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue(undefined) } },
        { provide: ModelChoiceService, useValue: models },
        { provide: AccessService, useValue: access },
        { provide: SystemSettingsService, useValue: { getAccessSettings: accessSettings, getSettings: jest.fn().mockResolvedValue({}) } },
      ],
    }).compile();

    service = module.get<DataAgentService>(DataAgentService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createChat', () => {
    it('should create chat when ontology exists and is ready', async () => {
      const dto: CreateChatDto = {
        name: 'New Chat',
        ontologyId: mockOntologyId,
      };

      mockPrisma.ontology.findUnique.mockResolvedValue(mockOntology as any);
      mockPrisma.dataChat.create.mockResolvedValue(mockChat as any);

      const result = await service.createChat(dto, person);

      expect(result).toEqual(mockChat);
      expect(mockPrisma.ontology.findUnique).toHaveBeenCalledWith({
        where: {
          id: mockOntologyId,
        },
      });
      expect(mockPrisma.dataChat.create).toHaveBeenCalledWith({
        data: {
          name: 'New Chat',
          ontologyId: mockOntologyId,
          ownerId: mockUserId,
          llmProvider: null,
        },
      });
    });

    it('ignores the llmProvider of an older client (#1393); only a benchmark stores its arm', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue(mockOntology as any);
      mockPrisma.dataChat.create.mockResolvedValue({ ...mockChat, llmModelId: 'm1', lastModelName: 'Fast' } as any);
      const dto: CreateChatDto = { name: 'New Chat', ontologyId: mockOntologyId, llmProvider: 'anthropic' };

      const result = await service.createChat(dto, person);
      await service.createChat(dto, person, { benchmarkId: 'b1' } as any);

      expect(result).toEqual(mockChat);
      const stored = mockPrisma.dataChat.create.mock.calls.map((c: any) => c[0].data);
      expect(stored[0]).toEqual({ name: 'New Chat', ontologyId: mockOntologyId, ownerId: mockUserId, llmProvider: null });
      expect(stored[1]).toMatchObject({ llmProvider: 'anthropic', benchmarkId: 'b1' });
    });

    it('should throw NotFoundException when ontology not found', async () => {
      const dto: CreateChatDto = {
        name: 'New Chat',
        ontologyId: 'nonexistent-id',
      };

      mockPrisma.ontology.findUnique.mockResolvedValue(null);

      await expect(service.createChat(dto, person)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.createChat(dto, person)).rejects.toThrow(
        'Ontology with ID nonexistent-id not found',
      );

      expect(mockPrisma.dataChat.create).not.toHaveBeenCalled();
    });

    it('should throw ConflictException when ontology not ready', async () => {
      const dto: CreateChatDto = {
        name: 'New Chat',
        ontologyId: mockOntologyId,
      };

      const creatingOntology = {
        ...mockOntology,
        status: 'creating',
      };

      mockPrisma.ontology.findUnique.mockResolvedValue(creatingOntology as any);

      await expect(service.createChat(dto, person)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.createChat(dto, person)).rejects.toThrow(
        'Ontology must be in ready status',
      );

      expect(mockPrisma.dataChat.create).not.toHaveBeenCalled();
    });

    it('should refuse a switched-off ontology with 409 ONTOLOGY_NOT_AVAILABLE', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue({
        ...mockOntology,
        dataAgentEnabled: false,
      } as any);

      const error = await service
        .createChat({ name: 'New Chat', ontologyId: mockOntologyId }, person)
        .catch((e) => e);

      expect(error).toBeInstanceOf(OntologyNotAvailableException);
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toEqual(
        expect.objectContaining({ code: 'ONTOLOGY_NOT_AVAILABLE' }),
      );
      expect(mockPrisma.dataChat.create).not.toHaveBeenCalled();
    });

    it('should let the benchmark bypass create a chat on a switched-off ontology', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue({
        ...mockOntology,
        dataAgentEnabled: false,
      } as any);
      mockPrisma.dataChat.create.mockResolvedValue(mockChat as any);

      // Only src/benchmarks/ may pass this (architecture test)
      await expect(
        service.createChat(
          { name: 'New Chat', ontologyId: mockOntologyId },
          person,
          { allowDisabled: true },
        ),
      ).resolves.toEqual(mockChat);
    });
  });

  describe('assertOntologyAvailableForAgent', () => {
    it('returns the ontology when it is switched on', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue(mockOntology as any);
      await expect(
        service.assertOntologyAvailableForAgent(person, mockOntologyId),
      ).resolves.toEqual(mockOntology);
    });

    it('throws NotFoundException for an unknown ontology', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue(null);
      await expect(
        service.assertOntologyAvailableForAgent(person, mockOntologyId),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws OntologyNotAvailableException when switched off', async () => {
      mockPrisma.ontology.findUnique.mockResolvedValue({
        ...mockOntology,
        dataAgentEnabled: false,
      } as any);
      await expect(
        service.assertOntologyAvailableForAgent(person, mockOntologyId),
      ).rejects.toThrow(OntologyNotAvailableException);
    });
  });

  describe('findChats', () => {
    it('should return paginated chats with search', async () => {
      const query: ChatQueryDto = {
        page: 1,
        pageSize: 20,
        search: 'test',
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      };

      const mockChats = [
        {
          ...mockChat,
          ontology: { name: 'Test Ontology', status: 'ready' },
        },
      ];

      mockPrisma.dataChat.findMany.mockResolvedValue(mockChats as any);
      mockPrisma.dataChat.count.mockResolvedValue(1);

      const result = await service.findChats(query, { id: mockUserId, permissions: [], roles: [] } as never);

      expect(result).toEqual({
        items: mockChats.map((c) => ({ ...c, lastAnswer: null, ontologyAccess: 'ok' })),
        total: 1,
        page: 1,
        pageSize: 20,
        totalPages: 1,
      });

      expect(mockPrisma.dataChat.findMany).toHaveBeenCalledWith({
        where: {
          ownerId: mockUserId,
          benchmarkId: null,
          name: { contains: 'test', mode: 'insensitive' },
        },
        skip: 0,
        take: 20,
        orderBy: { updatedAt: 'desc' },
        include: {
          ontology: {
            select: {
              name: true,
              status: true,
              dataAgentEnabled: true,
            },
          },
          messages: {
            where: { role: 'assistant' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true, metadata: true },
          },
        },
      });
    });

    it('should return empty results when no chats found', async () => {
      const query: ChatQueryDto = {
        page: 1,
        pageSize: 20,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      };

      mockPrisma.dataChat.findMany.mockResolvedValue([]);
      mockPrisma.dataChat.count.mockResolvedValue(0);

      const result = await service.findChats(query, { id: mockUserId, permissions: [], roles: [] } as never);

      expect(result.items).toHaveLength(0);
      expect(result.total).toBe(0);
      expect(result.totalPages).toBe(0);
    });

    it('should filter by ontologyId when provided', async () => {
      const query: ChatQueryDto = {
        page: 1,
        pageSize: 20,
        ontologyId: mockOntologyId,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      };

      mockPrisma.dataChat.findMany.mockResolvedValue([]);
      mockPrisma.dataChat.count.mockResolvedValue(0);

      await service.findChats(query, { id: mockUserId, permissions: [], roles: [] } as never);

      expect(mockPrisma.dataChat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ontologyId: mockOntologyId,
          }),
        }),
      );
    });

    describe('lastAnswer (HOME.8, #405)', () => {
      const baseQuery: ChatQueryDto = {
        page: 1,
        pageSize: 20,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      };

      function chatRow(i: number, messages: Array<{ status: string; metadata: unknown }>) {
        return {
          ...mockChat,
          id: `chat-${i}`,
          ontology: { name: 'Test Ontology', status: 'ready', dataAgentEnabled: true },
          messages,
        };
      }

      it('gives every item a lastAnswer derived from its last assistant message, or null', async () => {
        mockPrisma.dataChat.findMany.mockResolvedValue([
          chatRow(1, [
            {
              status: 'complete',
              metadata: {
                verifiedQueryUsed: { id: 'vq-1' },
                caveats: [{ kind: 'a' }, { kind: 'b' }],
                narrative: 'SECRET ANSWER TEXT',
              },
            },
          ]),
          chatRow(2, [{ status: 'generating', metadata: null }]),
          chatRow(3, [{ status: 'complete', metadata: { cannotAnswer: { reason: 'no_matching_data' } } }]),
          chatRow(4, [{ status: 'clarification_needed', metadata: { clarificationQuestions: [] } }]),
          chatRow(5, [{ status: 'failed', metadata: { error: 'boom' } }]),
          chatRow(6, [{ status: 'complete', metadata: { mode: 'deep_research' } }]),
          chatRow(7, []),
        ] as any);
        mockPrisma.dataChat.count.mockResolvedValue(7);

        const result = await service.findChats(baseQuery, { id: mockUserId, permissions: [], roles: [] } as never);

        expect(result.items.map((i: any) => i.lastAnswer)).toEqual([
          { status: 'answered', mode: 'standard', verified: true, caveatCount: 2 },
          { status: 'running', mode: 'standard', verified: false, caveatCount: 0 },
          { status: 'cannot_answer', mode: 'standard', verified: false, caveatCount: 0 },
          { status: 'clarification', mode: 'standard', verified: false, caveatCount: 0 },
          { status: 'failed', mode: 'standard', verified: false, caveatCount: 0 },
          { status: 'answered', mode: 'deep_research', verified: false, caveatCount: 0 },
          null,
        ]);
        // Neither the message rows nor their metadata are returned.
        for (const item of result.items as any[]) {
          expect(item).not.toHaveProperty('messages');
          expect(item).not.toHaveProperty('metadata');
        }
        expect(JSON.stringify(result)).not.toContain('SECRET ANSWER TEXT');
      });

      it('loads the last answers in the same single query whatever the page size', async () => {
        const run = async (n: number) => {
          mockPrisma.dataChat.findMany.mockClear();
          mockPrisma.dataChat.count.mockClear();
          mockPrisma.dataChatMessage.findMany.mockClear();
          mockPrisma.dataChatMessage.findFirst.mockClear();
          mockPrisma.dataChat.findMany.mockResolvedValue(
            Array.from({ length: n }, (_, i) =>
              chatRow(i, [{ status: 'complete', metadata: {} }]),
            ) as any,
          );
          mockPrisma.dataChat.count.mockResolvedValue(n);
          const result = await service.findChats({ ...baseQuery, pageSize: Math.max(n, 1) }, { id: mockUserId, permissions: [], roles: [] } as never);
          expect(result.items).toHaveLength(n);
          return (
            mockPrisma.dataChat.findMany.mock.calls.length +
            mockPrisma.dataChat.count.mock.calls.length +
            mockPrisma.dataChatMessage.findMany.mock.calls.length +
            mockPrisma.dataChatMessage.findFirst.mock.calls.length
          );
        };

        const one = await run(1);
        const twenty = await run(20);
        expect(one).toBe(2); // one findMany (with the nested last message) + one count
        expect(twenty).toBe(one);
      });

      it('lists only the caller\'s own, non-benchmark chats', async () => {
        mockPrisma.dataChat.findMany.mockResolvedValue([]);
        mockPrisma.dataChat.count.mockResolvedValue(0);

        await service.findChats({ ...baseQuery, search: 'x' }, { id: mockUserId, permissions: [], roles: [] } as never);

        const listWhere = (mockPrisma.dataChat.findMany.mock.calls[0][0] as any).where;
        const countWhere = (mockPrisma.dataChat.count.mock.calls[0][0] as any).where;
        for (const where of [listWhere, countWhere]) {
          expect(where.ownerId).toBe(mockUserId);
          expect(where.benchmarkId).toBeNull();
        }
      });

      it('filters to chats whose last answer is a Deep research run (mode=deep_research)', async () => {
        (mockPrisma.$queryRaw as any).mockResolvedValue([{ chat_id: 'chat-6' }, { chat_id: 'chat-9' }]);
        mockPrisma.dataChat.findMany.mockResolvedValue([
          chatRow(6, [{ status: 'generating', metadata: { claimed: true, mode: 'deep_research' } }]),
        ] as any);
        mockPrisma.dataChat.count.mockResolvedValue(1);

        const result = await service.findChats({ ...baseQuery, mode: 'deep_research' }, { id: mockUserId, permissions: [], roles: [] } as never);

        expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
        // The owner is bound as a parameter of the query, never concatenated into it.
        const sql = (mockPrisma.$queryRaw as any).mock.calls[0][0];
        expect(sql.values).toEqual([mockUserId]);
        expect(sql.strings.join('?')).toContain("metadata->>'mode' = 'deep_research'");
        expect(sql.strings.join('?')).toContain('benchmark_id IS NULL');
        const listWhere = (mockPrisma.dataChat.findMany.mock.calls[0][0] as any).where;
        const countWhere = (mockPrisma.dataChat.count.mock.calls[0][0] as any).where;
        for (const where of [listWhere, countWhere]) {
          expect(where.id).toEqual({ in: ['chat-6', 'chat-9'] });
          expect(where.ownerId).toBe(mockUserId);
          expect(where.benchmarkId).toBeNull();
        }
        expect(result.items[0].lastAnswer).toEqual({ status: 'running', mode: 'deep_research', verified: false, caveatCount: 0 });
      });

      it('runs no extra query without the mode filter', async () => {
        mockPrisma.dataChat.findMany.mockResolvedValue([]);
        mockPrisma.dataChat.count.mockResolvedValue(0);

        await service.findChats(baseQuery, { id: mockUserId, permissions: [], roles: [] } as never);

        expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
        expect((mockPrisma.dataChat.findMany.mock.calls[0][0] as any).where.id).toBeUndefined();
      });

      it('never logs the search text', async () => {
        const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
          jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
        );
        try {
          mockPrisma.dataChat.findMany.mockResolvedValue([
            chatRow(1, [{ status: 'complete', metadata: {} }]),
          ] as any);
          mockPrisma.dataChat.count.mockResolvedValue(1);

          await service.findChats({ ...baseQuery, search: 'quarterly revenue zeta' }, { id: mockUserId, permissions: [], roles: [] } as never);

          for (const spy of spies) {
            for (const call of spy.mock.calls) {
              expect(JSON.stringify(call)).not.toContain('quarterly revenue zeta');
            }
          }
        } finally {
          spies.forEach((s) => s.mockRestore());
        }
      });
    });

    it('never lists or counts benchmark chats (BM.8)', async () => {
      const query: ChatQueryDto = {
        page: 1,
        pageSize: 20,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      };
      mockPrisma.dataChat.findMany.mockResolvedValue([]);
      mockPrisma.dataChat.count.mockResolvedValue(0);

      await service.findChats(query, { id: mockUserId, permissions: [], roles: [] } as never);

      const listWhere = (mockPrisma.dataChat.findMany.mock.calls[0][0] as any).where;
      const countWhere = (mockPrisma.dataChat.count.mock.calls[0][0] as any).where;
      expect(listWhere.benchmarkId).toBeNull();
      expect(countWhere.benchmarkId).toBeNull();
    });
  });

  describe('findChatById', () => {
    it('should return chat with messages, the question before its answer on equal timestamps', async () => {
      const chatWithMessages = {
        ...mockChat,
        messages: [mockMessage],
        ontology: { name: 'Test Ontology', status: 'ready' },
      };

      mockPrisma.dataChat.findFirst.mockResolvedValue(chatWithMessages as any);

      const result = await service.findChatById(mockChatId, mockUserId);

      expect(result).toEqual(chatWithMessages);
      expect(mockPrisma.dataChat.findFirst).toHaveBeenCalledWith({
        where: {
          id: mockChatId,
          ownerId: mockUserId,
        },
        include: {
          messages: {
            orderBy: [{ createdAt: 'asc' }, { role: 'desc' }],
          },
          ontology: {
            select: {
              name: true,
              status: true,
              dataAgentEnabled: true,
            },
          },
        },
      });
    });

    it('should throw NotFoundException when chat not found', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(null);

      await expect(
        service.findChatById('nonexistent-id', mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.findChatById('nonexistent-id', mockUserId),
      ).rejects.toThrow('Chat with ID nonexistent-id not found');
    });
  });

  describe('updateChat', () => {
    it('should rename chat', async () => {
      const dto: UpdateChatDto = {
        name: 'Renamed Chat',
      };

      const updatedChat = {
        ...mockChat,
        name: 'Renamed Chat',
        updatedAt: new Date(),
      };

      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChat.update.mockResolvedValue(updatedChat as any);

      const result = await service.updateChat(mockChatId, dto, mockUserId);

      expect(result.name).toBe('Renamed Chat');
      expect(mockPrisma.dataChat.update).toHaveBeenCalledWith({
        where: { id: mockChatId },
        data: {
          name: 'Renamed Chat',
          updatedAt: expect.any(Date),
        },
      });
    });

    it.each(['openai', null])('ignores the llmProvider of an older client (%p, #1393) and never returns the model columns', async (llmProvider) => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChat.update.mockResolvedValue({ ...mockChat, name: 'New Name', llmModelId: 'm1', lastModelName: 'Fast' } as any);

      const result = await service.updateChat(mockChatId, { name: 'New Name', llmProvider } as UpdateChatDto, mockUserId);

      expect(result).toEqual({ ...mockChat, name: 'New Name' });
      expect(mockPrisma.dataChat.update).toHaveBeenCalledWith({
        where: { id: mockChatId },
        data: { name: 'New Name', updatedAt: expect.any(Date) },
      });
    });

    it('should throw NotFoundException when chat not found', async () => {
      const dto: UpdateChatDto = {
        name: 'Renamed Chat',
      };

      mockPrisma.dataChat.findFirst.mockResolvedValue(null);

      await expect(
        service.updateChat('nonexistent-id', dto, mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.updateChat('nonexistent-id', dto, mockUserId),
      ).rejects.toThrow('Chat with ID nonexistent-id not found');

      expect(mockPrisma.dataChat.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteChat', () => {
    it('should delete chat and cascade messages', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChat.delete.mockResolvedValue(mockChat as any);

      await service.deleteChat(mockChatId, mockUserId);

      expect(mockPrisma.dataChat.delete).toHaveBeenCalledWith({
        where: { id: mockChatId },
      });
    });

    it('should throw NotFoundException when chat not found', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(null);

      await expect(
        service.deleteChat('nonexistent-id', mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.deleteChat('nonexistent-id', mockUserId),
      ).rejects.toThrow('Chat with ID nonexistent-id not found');

      expect(mockPrisma.dataChat.delete).not.toHaveBeenCalled();
    });
  });

  describe('createMessagePair', () => {
    const choice = { model: { id: 'model-1', name: 'Fast' }, ref: null };
    const notice = { code: 'model_unavailable' as const, from: 'Old', to: 'Fast' };
    const gone = new Prisma.PrismaClientKnownRequestError('gone', { code: 'P2003', clientVersion: 'x' });
    const question = { ...mockMessage, modelChoice: null };
    const pending = { ...mockMessage, id: 'asst', role: 'assistant', content: '', status: 'generating', modelChoice: null };

    beforeEach(() => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.ontology.findUnique.mockResolvedValue(mockOntology as any);
      mockPrisma.$transaction.mockResolvedValue([question, pending, mockChat] as any);
      models.decide.mockResolvedValue(choice);
    });

    it('stores the question, the pending answer with its model and the last model of the chat in one transaction (#1393)', async () => {
      const result = await service.createMessagePair(mockChatId, 'Test question', person, { modelId: 'model-1' });

      const { modelChoice: _u, ...userMessage } = question;
      const { modelChoice: _a, ...assistantMessage } = pending;
      expect(result).toEqual({ userMessage, assistantMessage });
      expect(models.decide.mock.calls).toEqual([[person, { modelId: 'model-1', chat: mockChat }]]);
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      const stored = mockPrisma.dataChatMessage.create.mock.calls.map((c: any) => c[0].data);
      expect(stored[0]).not.toHaveProperty('modelChoice');
      expect(stored[1]).toMatchObject({ status: 'generating', metadata: {}, modelChoice: { id: 'model-1', name: 'Fast' } });
      expect(mockPrisma.dataChat.update).toHaveBeenCalledWith({
        where: { id: mockChatId },
        data: { updatedAt: expect.any(Date), llmModelId: 'model-1', lastModelName: 'Fast' },
      });
    });

    it('a refused model stores nothing', async () => {
      models.decide.mockRejectedValue(new ModelNotAvailableException());
      await expect(service.createMessagePair(mockChatId, 'Q', person, { modelId: 'other' })).rejects.toMatchObject({
        status: 403,
        response: { code: 'MODEL_NOT_AVAILABLE' },
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.dataChatMessage.create).not.toHaveBeenCalled();
    });

    it('the notice is stored with the answer and shown on the pending one', async () => {
      models.decide.mockResolvedValue({ ...choice, notice });
      mockPrisma.$transaction.mockResolvedValue([question, { ...pending, modelChoice: { id: 'model-1', name: 'Fast', notice } }, mockChat] as any);
      const { assistantMessage } = await service.createMessagePair(mockChatId, 'Q', person);
      expect((mockPrisma.dataChatMessage.create.mock.calls[1][0] as any).data.modelChoice).toEqual({ id: 'model-1', name: 'Fast', notice });
      expect(assistantMessage.metadata).toEqual({ modelNotice: notice });
    });

    it('a model deleted between the decision and the write is decided once more', async () => {
      const next = { model: { id: 'model-2', name: 'Default' }, ref: null };
      models.decide.mockResolvedValueOnce(choice).mockResolvedValueOnce(next);
      mockPrisma.$transaction.mockRejectedValueOnce(gone);
      mockPrisma.llmModel.count.mockResolvedValue(0);
      await service.createMessagePair(mockChatId, 'Q', person);
      expect((mockPrisma.dataChatMessage.create.mock.calls.at(-1)![0] as any).data.modelChoice).toMatchObject({ id: 'model-2' });
    });

    it('a chat deleted meanwhile is 404, not a loop', async () => {
      mockPrisma.$transaction.mockRejectedValue(gone);
      mockPrisma.llmModel.count.mockResolvedValue(1);
      await expect(service.createMessagePair(mockChatId, 'Q', person)).rejects.toThrow(NotFoundException);
      expect(models.decide).toHaveBeenCalledTimes(1);
    });

    it('a benchmark trial names its own model: nothing is decided or stored', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue({ ...mockChat, benchmarkId: 'b1' } as any);
      await service.createMessagePair(mockChatId, 'Q', person);
      expect(models.decide).not.toHaveBeenCalled();
      expect((mockPrisma.dataChatMessage.create.mock.calls[1][0] as any).data).not.toHaveProperty('modelChoice');
      expect(mockPrisma.dataChat.update).toHaveBeenCalledWith({ where: { id: mockChatId }, data: { updatedAt: expect.any(Date) } });
    });
  });

  describe('modelForAnswer (#1393)', () => {
    const chat = { id: mockChatId, llmModelId: 'model-1', lastModelName: 'Fast', llmProvider: null };
    const stored = { id: 'model-1', name: 'Fast' };

    it('writes nothing while the stored model can still be used', async () => {
      const choice = { model: stored, ref: null };
      mockPrisma.dataChatMessage.findUnique.mockResolvedValue({ modelChoice: stored, chat } as any);
      models.confirm.mockResolvedValue(choice);
      await expect(service.modelForAnswer(person, 'msg-1')).resolves.toBe(choice);
      expect(models.confirm.mock.calls).toEqual([[person, chat, stored]]);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('stores another one in its place, on the message and the chat', async () => {
      const notice = { code: 'model_unavailable' as const, from: 'Fast', to: 'Default' };
      mockPrisma.dataChatMessage.findUnique.mockResolvedValue({ modelChoice: stored, chat } as any);
      models.confirm.mockResolvedValue({ model: { id: 'model-2', name: 'Default' }, ref: null, notice });
      await service.modelForAnswer(person, 'msg-1');
      expect(mockPrisma.dataChatMessage.updateMany).toHaveBeenCalledWith({
        where: { id: 'msg-1' },
        data: { modelChoice: { id: 'model-2', name: 'Default', notice } },
      });
      expect(mockPrisma.dataChat.updateMany).toHaveBeenCalledWith({
        where: { id: mockChatId },
        data: { updatedAt: expect.any(Date), llmModelId: 'model-2', lastModelName: 'Default' },
      });
    });
  });

  describe('createMessagePair on a switched-off ontology', () => {
    it('refuses with 409 ONTOLOGY_NOT_AVAILABLE and writes nothing', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.ontology.findUnique.mockResolvedValue({
        ...mockOntology,
        dataAgentEnabled: false,
      } as any);

      await expect(
        service.createMessagePair(mockChatId, 'Test', person),
      ).rejects.toThrow(OntologyNotAvailableException);
      expect(mockPrisma.ontology.findUnique).toHaveBeenCalledWith({
        where: { id: mockOntologyId },
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.dataChat.update).not.toHaveBeenCalled();
    });
  });

  describe('claimMessage', () => {
    it('should claim generating message', async () => {
      mockPrisma.dataChatMessage.updateMany.mockResolvedValue({ count: 1 } as any);

      const result = await service.claimMessage('msg-123');

      expect(result).toBe(true);
      expect(mockPrisma.dataChatMessage.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'msg-123',
          status: 'generating',
          metadata: {
            equals: {},
          },
        },
        data: {
          metadata: {
            claimed: true,
          },
          heartbeatAt: expect.any(Date),
        },
      });
    });

    it('should return false when already claimed', async () => {
      mockPrisma.dataChatMessage.updateMany.mockResolvedValue({ count: 0 } as any);

      const result = await service.claimMessage('msg-123');

      expect(result).toBe(false);
    });

    it('should return false on error', async () => {
      mockPrisma.dataChatMessage.updateMany.mockRejectedValue(
        new Error('DB error'),
      );

      const result = await service.claimMessage('msg-123');

      expect(result).toBe(false);
    });
  });

  describe('claimMessage with a chat (#817)', () => {
    it('claims only a message of that chat', async () => {
      mockPrisma.dataChatMessage.updateMany.mockResolvedValue({ count: 0 } as any);

      await expect(service.claimMessage('msg-123', mockChatId)).resolves.toBe(false);

      const calls = mockPrisma.dataChatMessage.updateMany.mock.calls.map((c: any) => c[0].where);
      expect(calls).toHaveLength(2);
      for (const where of calls) expect(where).toMatchObject({ id: 'msg-123', chatId: mockChatId, status: 'generating' });
    });
  });

  describe('failAnswer (#817)', () => {
    const update = () => mockPrisma.dataChatMessage.update.mock.calls[0][0] as any;

    it.each(['setup_failed', 'no_user_message', 'provider_not_available'] as const)('ends the message failed with code %s', async (code) => {
      mockPrisma.dataChatMessage.findUnique.mockResolvedValue({ metadata: { claimed: true } } as any);
      mockPrisma.dataChatMessage.update.mockResolvedValue({ chatId: mockChatId } as any);

      await service.failAnswer('msg-123', code);

      // Only while it is still being written
      expect(update().where).toEqual({ id: 'msg-123', status: 'generating' });
      expect(update().data).toEqual({ status: 'failed', content: SETUP_FAILURE_MESSAGE[code], metadata: { error: code } });
    });

    it('keeps the mode of a Deep research message', async () => {
      mockPrisma.dataChatMessage.findUnique.mockResolvedValue({ metadata: { claimed: true, mode: 'deep_research' } } as any);
      mockPrisma.dataChatMessage.update.mockResolvedValue({ chatId: mockChatId } as any);

      await service.failAnswer('msg-123', 'setup_failed');

      expect(update().data.metadata).toEqual({ mode: 'deep_research', error: 'setup_failed' });
    });

    it.each([
      ['an answer that has ended', { status: 'complete' }],
      ['a deleted chat', null],
    ])('writes nothing over %s and does not throw', async (_what, row) => {
      mockPrisma.dataChatMessage.findUnique.mockResolvedValueOnce({ metadata: {} } as any).mockResolvedValueOnce(row as any);
      mockPrisma.dataChatMessage.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('gone', { code: 'P2025', clientVersion: 'test' }),
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await expect(service.failAnswer('msg-123', 'setup_failed')).resolves.toBeUndefined();

      expect(mockPrisma.dataChatMessage.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('does not throw when the database fails, and logs no message', async () => {
      mockPrisma.dataChatMessage.findUnique.mockRejectedValue(new Error('secret detail'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await expect(service.failAnswer('msg-123', 'setup_failed')).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain('secret detail');
      warn.mockRestore();
    });
  });

  describe('storeActivity (#817)', () => {
    const activity = [{ type: 'activity', phase: 'router' }];

    it.each([
      ['standard', { claimed: true, activity }],
      ['deep_research', { claimed: true, mode: 'deep_research', activity }],
    ] as const)('keeps the claim of a %s answer and writes only while it is generating', async (mode, metadata) => {
      mockPrisma.dataChatMessage.updateMany.mockResolvedValue({ count: 1 } as any);

      await service.storeActivity('msg-123', mode, activity);

      expect(mockPrisma.dataChatMessage.updateMany).toHaveBeenCalledWith({
        where: { id: 'msg-123', status: 'generating' },
        data: { metadata },
      });
    });
  });

  describe('auditAnswerStopped (#817)', () => {
    it('audits ids only, and a failed write fails nothing', async () => {
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      await service.auditAnswerStopped(mockUserId, mockChatId, 'msg-123');
      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: {
          actorUserId: mockUserId,
          action: 'data_agent.answer_stopped',
          targetType: 'data_chat_message',
          targetId: 'msg-123',
          meta: { chatId: mockChatId, messageId: 'msg-123' },
        },
      });

      mockPrisma.auditEvent.create.mockRejectedValue(new Error('down'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await expect(service.auditAnswerStopped(mockUserId, mockChatId, 'msg-123')).resolves.toBeUndefined();
      warn.mockRestore();
    });
  });

  describe('updateAssistantMessage: data_agent.answer_completed audit (DA4.18)', () => {
    const metadata = {
      routing: { tier: 'analytical' },
      llmCallCount: 4,
      durationMs: 2500,
      plan: { intent: 'Total revenue of ACME Corp in 2024' },
      turnSummary: { question: 'Total revenue of ACME Corp in 2024', sql: ['SELECT SUM(amount) FROM orders'] },
    };

    it('writes one audit event with ids, mode, outcome, tier, LLM calls and duration only', async () => {
      mockPrisma.dataChatMessage.update.mockResolvedValue({
        id: 'msg-1',
        chatId: mockChatId,
        status: 'complete',
        chat: { ownerId: mockUserId, ontologyId: mockOntologyId, benchmarkId: null },
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);

      const result = await service.updateAssistantMessage('msg-1', 'The answer', metadata, 'complete');

      expect(result).not.toHaveProperty('chat');
      expect(mockPrisma.auditEvent.create).toHaveBeenCalledTimes(1);
      const data = (mockPrisma.auditEvent.create.mock.calls[0][0] as any).data;
      expect(data).toMatchObject({
        actorUserId: mockUserId,
        action: 'data_agent.answer_completed',
        targetType: 'data_chat_message',
        targetId: 'msg-1',
      });
      expect(data.meta).toEqual({
        chatId: mockChatId,
        messageId: 'msg-1',
        ontologyId: mockOntologyId,
        mode: 'standard',
        outcome: 'answer',
        tier: 'analytical',
        llmCalls: 4,
        durationMs: 2500,
      });
      expect(JSON.stringify(data.meta)).not.toMatch(/ACME|revenue|SELECT|The answer/);
    });

    it('holds no date of the period or of the data (#855)', async () => {
      mockPrisma.dataChatMessage.update.mockResolvedValue({
        id: 'msg-1',
        chatId: mockChatId,
        chat: { ownerId: mockUserId, ontologyId: mockOntologyId, benchmarkId: null },
      } as any);
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      const periodCoverage = {
        overlap: 'none',
        filters: [{ dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: { min: '2023-01-02', max: '2026-05-31' }, overlap: 'none' }],
      };
      await service.updateAssistantMessage('msg-1', 'There is no data for 2026-07-01 to 2026-09-30.', { ...metadata, periodCoverage }, 'complete');
      const { data } = mockPrisma.auditEvent.create.mock.calls[0][0] as any;
      expect(data.meta.outcome).toBe('answer');
      expect(JSON.stringify(data)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    });

    it('records clarification and error outcomes', async () => {
      mockPrisma.auditEvent.create.mockResolvedValue({} as any);
      mockPrisma.dataChatMessage.update.mockResolvedValue({
        id: 'msg-1',
        chatId: mockChatId,
        chat: { ownerId: mockUserId, ontologyId: mockOntologyId, benchmarkId: null },
      } as any);
      await service.updateAssistantMessage('msg-1', 'Which year?', {}, 'clarification_needed');
      await service.updateAssistantMessage('msg-1', '', { error: 'boom' }, 'failed');
      const outcomes = mockPrisma.auditEvent.create.mock.calls.map((c: any) => c[0].data.meta.outcome);
      expect(outcomes).toEqual(['clarification', 'error']);
    });

    it('does not audit benchmark trial chats', async () => {
      mockPrisma.dataChatMessage.update.mockResolvedValue({
        id: 'msg-1',
        chatId: mockChatId,
        chat: { ownerId: mockUserId, ontologyId: mockOntologyId, benchmarkId: 'bench-1' },
      } as any);
      await service.updateAssistantMessage('msg-1', 'x', metadata, 'complete');
      expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('never fails the answer when the audit write fails', async () => {
      mockPrisma.dataChatMessage.update.mockResolvedValue({
        id: 'msg-1',
        chatId: mockChatId,
        chat: { ownerId: mockUserId, ontologyId: mockOntologyId, benchmarkId: null },
      } as any);
      mockPrisma.auditEvent.create.mockRejectedValue(new Error('db down'));
      await expect(service.updateAssistantMessage('msg-1', 'x', metadata, 'complete')).resolves.toMatchObject({ id: 'msg-1' });
    });
  });

  describe('getChatMessages', () => {
    it('should return messages in order, the question before its answer on equal timestamps', async () => {
      const messages = [
        { ...mockMessage, id: 'msg-1', createdAt: new Date('2024-01-01') },
        { ...mockMessage, id: 'msg-2', createdAt: new Date('2024-01-02') },
      ];

      mockPrisma.dataChatMessage.findMany.mockResolvedValue(messages as any);

      const result = await service.getChatMessages(mockChatId);

      expect(result).toEqual(messages);
      expect(mockPrisma.dataChatMessage.findMany).toHaveBeenCalledWith({
        where: { chatId: mockChatId },
        orderBy: [{ createdAt: 'asc' }, { role: 'desc' }],
      });
    });
  });

  describe('public links (ACC.8, #1382)', () => {
    const contributor = { id: mockUserId, roles: ['contributor'] };
    const off = () => accessSettings.mockResolvedValue({ publicChatLinks: { enabled: false }, contributorsCreateConnections: false });
    const share = (values: object = {}) =>
      mockPrisma.dataChatShare.findFirst.mockResolvedValue({
        id: 's', chatId: mockChatId, isActive: true, expiresAt: null, createdAt: new Date(), chat: ownedChat(), ...values,
      } as any);

    it('refuses to make one in order: own chat, switch, access; an existing link is not handed out either', async () => {
      share();
      mockPrisma.dataChat.findFirst.mockResolvedValue(null);
      off();
      access.levelFor = () => null;
      await expect(service.createShare(mockChatId, contributor)).rejects.toMatchObject({ status: 404 });
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      await expect(service.createShare(mockChatId, contributor)).rejects.toMatchObject({ status: 403, response: { code: 'PUBLIC_LINKS_DISABLED' } });
      accessSettings.mockResolvedValue({ publicChatLinks: { enabled: true } });
      await expect(service.createShare(mockChatId, contributor)).rejects.toMatchObject({ status: 403, response: { code: 'ONTOLOGY_ACCESS_REMOVED' } });
      expect(mockPrisma.dataChatShare.create).not.toHaveBeenCalled();
      access.levelFor = () => 'use';
      await expect(service.createShare(mockChatId, contributor)).resolves.toMatchObject({ id: 's' });
    });

    it('reads and revokes an own link while they are off and the ontology is gone', async () => {
      share();
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      off();
      access.levelFor = () => null;
      await expect(service.getShareStatus(mockChatId, mockUserId)).resolves.toMatchObject({ id: 's' });
      await expect(service.revokeShare(mockChatId, mockUserId)).resolves.toBeUndefined();
    });

    it.each<[string, () => void]>([
      ['revoked', () => share({ isActive: false })],
      ['expired', () => share({ expiresAt: new Date(Date.now() - 1000) })],
      ['switched off', () => (share(), off())],
      ['of a disabled account', () => share({ chat: ownedChat({ isActive: false }) })],
      ['of a person without the ontology', () => (share(), (access.levelFor = () => null))],
    ])('a link that is %s is 410 with the one message, and counts no view', async (_why, arrange) => {
      arrange();
      const refused = await service.getSharedChat('token').catch((error) => error);
      expect([refused.getStatus?.(), refused.message]).toEqual([410, 'This shared conversation is no longer available']);
      expect(mockPrisma.dataChatShare.update).not.toHaveBeenCalled();
      expect(mockPrisma.dataChat.findUnique).not.toHaveBeenCalled();
    });

    it('an unknown token stays 404, and settings that cannot be read open nothing', async () => {
      mockPrisma.dataChatShare.findFirst.mockResolvedValue(null);
      off();
      await expect(service.getSharedChat('token')).rejects.toMatchObject({ status: 404, message: 'Share not found' });
      share();
      accessSettings.mockRejectedValue(new Error('down'));
      await expect(service.getSharedChat('token')).rejects.toThrow('down');
      expect(mockPrisma.dataChatShare.update).not.toHaveBeenCalled();
    });
  });

  describe('getSharedChat', () => {
    it('loads the shared messages with the question before its answer on equal timestamps', async () => {
      mockPrisma.dataChatShare.findFirst.mockResolvedValue({
        id: 'share-1',
        chatId: mockChatId,
        isActive: true,
        expiresAt: null,
        createdAt: new Date('2024-01-01'),
        chat: ownedChat(),
      } as any);
      mockPrisma.dataChatShare.update.mockResolvedValue({} as any);
      mockPrisma.dataChat.findUnique.mockResolvedValue({
        name: 'Shared chat',
        messages: [],
        ontology: { name: 'Test Ontology' },
      } as any);

      await service.getSharedChat('token');

      expect(mockPrisma.dataChat.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            messages: expect.objectContaining({
              orderBy: [{ createdAt: 'asc' }, { role: 'desc' }],
            }),
          }),
        }),
      );
    });

    it('shows the joined result of several connections, not the rows read to join it (#649)', async () => {
      mockPrisma.dataChatShare.findFirst.mockResolvedValue({ id: 's', chatId: mockChatId, isActive: true, expiresAt: null, createdAt: new Date(), chat: ownedChat() } as any);
      mockPrisma.dataChatShare.update.mockResolvedValue({} as any);
      const rows = (value: string) => ({ sqlResult: { columns: ['c'], rows: [[value]] } });
      const metadata = {
        stepResults: [
          { stepId: 2, partOf: 1, ...rows('customer row') },
          { stepId: 3, partOf: 1, ...rows('order row') },
          { stepId: 1, ...rows('total') },
        ],
      };
      mockPrisma.dataChat.findUnique.mockResolvedValue({
        name: 'c',
        ontology: null,
        messages: [{ role: 'assistant', content: 'a', status: 'complete', createdAt: new Date(), metadata, llmTraces: [] }],
      } as any);
      const { messages } = await service.getSharedChat('token');
      expect((messages[0].metadata as any).stepResults.map((r: any) => r.stepId)).toEqual([1]);
      expect(JSON.stringify(messages)).not.toMatch(/customer row|order row/);
    });

    it('shows no period coverage of the steps or the answer (#855)', async () => {
      const periodCoverage = { overlap: 'none', filters: [{ covered: { min: '2023-01-02', max: '2026-05-31' } }] };
      mockPrisma.dataChatShare.findFirst.mockResolvedValue({ id: 's', chatId: mockChatId, isActive: true, expiresAt: null, createdAt: new Date(), chat: ownedChat() } as any);
      mockPrisma.dataChatShare.update.mockResolvedValue({} as any);
      const metadata = { periodCoverage, stepResults: [{ stepId: 1, periodCoverage }] };
      mockPrisma.dataChat.findUnique.mockResolvedValue({
        name: 'c',
        ontology: null,
        messages: [{ role: 'assistant', content: 'a', status: 'complete', createdAt: new Date(), metadata, llmTraces: [] }],
      } as any);
      const { messages } = await service.getSharedChat('token');
      expect((messages[0].metadata as any).stepResults).toHaveLength(1);
      expect(JSON.stringify(messages)).not.toContain('2026-05-31');
    });
  });

  describe('persistTraces', () => {
    it('persists traces using prisma.llmTrace.createMany', async () => {
      const messageId = 'msg-456';
      const traces = [
        {
          phase: 'planner',
          callIndex: 0,
          stepId: 1,
          purpose: 'Generate plan',
          provider: 'openai',
          model: 'gpt-4',
          temperature: 0.7,
          reasoningEffort: 'high',
          structuredOutput: true,
          promptMessages: [
            { role: 'system', content: 'System prompt' },
            { role: 'human', content: 'User question' },
          ],
          responseContent: 'Plan response',
          toolCalls: [{ name: 'get_sample_data', args: { table: 'users' } }],
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          startedAt: 1000,
          completedAt: 2000,
          durationMs: 1000,
          timeToFirstTokenMs: 250,
        },
        {
          phase: 'navigator',
          callIndex: 1,
          stepId: undefined,
          purpose: 'Find datasets',
          provider: 'openai',
          model: 'gpt-4',
          temperature: undefined,
          structuredOutput: false,
          promptMessages: [{ role: 'human', content: 'Find datasets' }],
          responseContent: 'Navigator response',
          toolCalls: undefined,
          promptTokens: 80,
          completionTokens: 40,
          totalTokens: 120,
          startedAt: 3000,
          completedAt: 4000,
          durationMs: 1000,
          error: undefined,
        },
      ];

      mockPrisma.llmTrace.createMany.mockResolvedValue({ count: 2 } as any);

      await service.persistTraces(messageId, traces as any);

      expect(mockPrisma.llmTrace.createMany).toHaveBeenCalledWith({
        data: [
          {
            messageId,
            phase: 'planner',
            callIndex: 0,
            stepId: 1,
            purpose: 'Generate plan',
            provider: 'openai',
            model: 'gpt-4',
            temperature: 0.7,
            reasoningEffort: 'high',
            structuredOutput: true,
            promptMessages: [
              { role: 'system', content: 'System prompt' },
              { role: 'human', content: 'User question' },
            ],
            responseContent: 'Plan response',
            toolCalls: [{ name: 'get_sample_data', args: { table: 'users' } }],
            promptTokens: 100,
            completionTokens: 50,
            totalTokens: 150,
            startedAt: new Date(1000),
            completedAt: new Date(2000),
            durationMs: 1000,
            timeToFirstTokenMs: 250,
            error: null,
            reasoningSummary: null,
          },
          {
            messageId,
            phase: 'navigator',
            callIndex: 1,
            stepId: null,
            purpose: 'Find datasets',
            provider: 'openai',
            model: 'gpt-4',
            temperature: null,
            reasoningEffort: null,
            structuredOutput: false,
            promptMessages: [{ role: 'human', content: 'Find datasets' }],
            responseContent: 'Navigator response',
            toolCalls: undefined,
            promptTokens: 80,
            completionTokens: 40,
            totalTokens: 120,
            startedAt: new Date(3000),
            completedAt: new Date(4000),
            durationMs: 1000,
            timeToFirstTokenMs: null,
            error: null,
            reasoningSummary: null,
          },
        ],
      });
    });

    it('stores the reasoning summary and notes a streaming fallback and retries in the purpose (DA5.1)', async () => {
      mockPrisma.llmTrace.createMany.mockResolvedValue({ count: 1 } as any);
      await service.persistTraces('msg-da51', [
        {
          phase: 'router',
          callIndex: 0,
          purpose: 'route',
          provider: 'openai',
          model: 'gpt-5',
          structuredOutput: true,
          promptMessages: [],
          responseContent: '{}',
          promptTokens: 1,
          completionTokens: 1,
          totalTokens: 2,
          startedAt: 1000,
          completedAt: 2000,
          durationMs: 1000,
          reasoningSummary: 'summary text',
          streamFallback: 'not_streamed',
          attempts: 2,
          tokensEstimated: true,
        } as any,
      ]);
      const row = (mockPrisma.llmTrace.createMany as jest.Mock).mock.calls.at(-1)[0].data[0];
      expect(row.reasoningSummary).toBe('summary text');
      expect(row.purpose).toBe('route [stream_fallback=not_streamed attempts=2 tokens=estimated]');
    });

    it('does nothing when traces array is empty', async () => {
      const messageId = 'msg-789';

      await service.persistTraces(messageId, []);

      expect(mockPrisma.llmTrace.createMany).not.toHaveBeenCalled();
    });
  });

  describe('getMessageTraces', () => {
    const mockMessageId = 'msg-999';

    it('returns traces ordered by callIndex', async () => {
      const mockTraces = [
        {
          id: 'trace-1',
          messageId: mockMessageId,
          phase: 'planner',
          callIndex: 0,
          stepId: null,
          purpose: 'Plan',
          provider: 'openai',
          model: 'gpt-4',
          temperature: null,
          structuredOutput: false,
          promptMessages: [],
          responseContent: 'Response 1',
          toolCalls: null,
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          startedAt: new Date(),
          completedAt: new Date(),
          durationMs: 1000,
          error: null,
          createdAt: new Date(),
        },
        {
          id: 'trace-2',
          messageId: mockMessageId,
          phase: 'navigator',
          callIndex: 1,
          stepId: null,
          purpose: 'Navigate',
          provider: 'openai',
          model: 'gpt-4',
          temperature: null,
          structuredOutput: false,
          promptMessages: [],
          responseContent: 'Response 2',
          toolCalls: null,
          promptTokens: 80,
          completionTokens: 40,
          totalTokens: 120,
          startedAt: new Date(),
          completedAt: new Date(),
          durationMs: 800,
          error: null,
          createdAt: new Date(),
        },
      ];

      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChatMessage.findFirst.mockResolvedValue({
        ...mockMessage,
        id: mockMessageId,
      } as any);
      mockPrisma.llmTrace.findMany.mockResolvedValue(mockTraces as any);

      const result = await service.getMessageTraces(
        mockMessageId,
        mockChatId,
        mockUserId,
      );

      expect(result).toEqual(mockTraces);
      expect(mockPrisma.llmTrace.findMany).toHaveBeenCalledWith({
        where: { messageId: mockMessageId },
        orderBy: { callIndex: 'asc' },
      });
    });

    it('throws NotFoundException when chat not found', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(null);

      await expect(
        service.getMessageTraces(mockMessageId, 'nonexistent-chat', mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getMessageTraces(mockMessageId, 'nonexistent-chat', mockUserId),
      ).rejects.toThrow('Chat not found');

      expect(mockPrisma.llmTrace.findMany).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when message not found', async () => {
      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChatMessage.findFirst.mockResolvedValue(null);

      await expect(
        service.getMessageTraces(mockMessageId, mockChatId, mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getMessageTraces(mockMessageId, mockChatId, mockUserId),
      ).rejects.toThrow('Message not found');

      expect(mockPrisma.llmTrace.findMany).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when message belongs to different chat', async () => {
      const differentChatId = 'other-chat-id';

      mockPrisma.dataChat.findFirst.mockResolvedValue(mockChat as any);
      mockPrisma.dataChatMessage.findFirst.mockResolvedValue(null); // Wrong chatId means null

      await expect(
        service.getMessageTraces(mockMessageId, differentChatId, mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getMessageTraces(mockMessageId, differentChatId, mockUserId),
      ).rejects.toThrow('Message not found');

      expect(mockPrisma.llmTrace.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('shareEvidence (DA4.4): the evidence of a shared message', () => {
  it('keeps the evidence without ids, timings or who verified a query', () => {
    const shared = shareEvidence({
      concepts: [{ name: 'Customer', definition: 'A buyer', rulesApplied: [] }],
      datasets: ['orders'],
      metrics: [{ name: 'net_revenue', expression: 'SUM(x)', fingerprint: 'f', usage: 'verbatim' }],
      queries: [{ queryId: 'step-1', sql: 'SELECT 1', engine: 'warehouse', rowCount: 1, truncated: false, executedAt: '2026-12-21T00:00:00.000Z' }],
      verifiedQuery: { id: 'vq-1', question: 'Q?', verifiedBy: 'Ana', verifiedAt: '2026-11-02T00:00:00.000Z' },
      checks: [],
      caveats: ['c'],
      source: 'parsed_sql',
    });
    expect(shared!.queries).toEqual([{ sql: 'SELECT 1', engine: 'warehouse', rowCount: 1, truncated: false }]);
    expect(shared!.verifiedQuery).toEqual({ question: 'Q?', verifiedAt: '2026-11-02T00:00:00.000Z' });
    expect(JSON.stringify(shared)).not.toMatch(/vq-1|step-1|Ana|executedAt|queryId/);
    expect(shared!.datasets).toEqual(['orders']);
    expect(shared!.concepts).toHaveLength(1);
    expect(shareEvidence(undefined)).toBeNull();
    expect(shareEvidence([])).toBeNull();
  });
});

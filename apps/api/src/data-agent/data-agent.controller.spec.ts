import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { DataAgentController } from './data-agent.controller';
import { DataAgentService } from './data-agent.service';
import { StarterQuestionsService } from '../ontologies/suggestions/starter-questions.service';
import { OntologyNotAvailableException } from './ontology-availability';

const USER = { id: 'user-123', roles: ['viewer'] } as unknown as RequestUser;

describe('DataAgentController', () => {
  let controller: DataAgentController;
  let service: DataAgentService;

  const mockUserId = 'user-123';
  const mockChatId = 'chat-123';
  const mockMessageId = 'msg-123';

  const mockService = {
    getMessageTraces: jest.fn(),
    assertOntologyAvailableForAgent: jest.fn(),
    createMessagePair: jest.fn(),
    getFeatures: jest.fn(),
  };
  const mockStarter = { getStarterQuestions: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DataAgentController],
      providers: [
        {
          provide: DataAgentService,
          useValue: mockService,
        },
        { provide: StarterQuestionsService, useValue: mockStarter },
      ],
    }).compile();

    controller = module.get<DataAgentController>(DataAgentController);
    service = module.get<DataAgentService>(DataAgentService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Deep research mode (DA4.15)', () => {
    it('sends the mode, and the model only when the question names one (#1393)', async () => {
      await controller.sendMessage(mockChatId, { content: 'Q', mode: 'standard' } as any, USER);
      expect(mockService.createMessagePair).toHaveBeenLastCalledWith(mockChatId, 'Q', USER, { mode: 'standard' });
      await controller.sendMessage(mockChatId, { content: 'Q', mode: 'standard', modelId: 'model-1' } as any, USER);
      expect(mockService.createMessagePair).toHaveBeenLastCalledWith(mockChatId, 'Q', USER, { mode: 'standard', modelId: 'model-1' });
    });

    it('passes deep_research to the service', async () => {
      await controller.sendMessage(mockChatId, { content: 'Q', mode: 'deep_research' } as any, USER);
      expect(mockService.createMessagePair).toHaveBeenCalledWith(mockChatId, 'Q', USER, { mode: 'deep_research' });
    });

    it('returns the features of the Data Agent', async () => {
      const features = { webSearch: { enabled: false }, suggestions: { enabled: true }, diagnostics: { enabled: true } };
      mockService.getFeatures.mockResolvedValue(features);
      await expect(controller.getFeatures(USER)).resolves.toEqual(features);
      expect(mockService.getFeatures).toHaveBeenCalledWith(USER);
    });
  });

  describe('getStarterQuestions (DA4.22)', () => {
    const ontologyId = '11111111-1111-4111-8111-111111111111';

    it('checks availability, then returns the questions', async () => {
      mockService.assertOntologyAvailableForAgent.mockResolvedValue({ id: ontologyId });
      const questions = [{ text: 'Gross revenue by product name', source: 'template' }];
      mockStarter.getStarterQuestions.mockResolvedValue(questions);

      await expect(controller.getStarterQuestions(ontologyId, USER)).resolves.toEqual({ ontologyId, questions });
      expect(mockService.assertOntologyAvailableForAgent).toHaveBeenCalledWith(USER, ontologyId);
      expect(mockStarter.getStarterQuestions).toHaveBeenCalledWith(ontologyId);
    });

    it('answers 409 ONTOLOGY_NOT_AVAILABLE for a switched-off ontology and builds nothing', async () => {
      mockService.assertOntologyAvailableForAgent.mockRejectedValue(new OntologyNotAvailableException());

      await expect(controller.getStarterQuestions(ontologyId, USER)).rejects.toBeInstanceOf(OntologyNotAvailableException);
      expect(mockStarter.getStarterQuestions).not.toHaveBeenCalled();
    });
  });

  describe('getMessageTraces', () => {
    it('returns traces for valid message', async () => {
      const mockTraces = [
        {
          id: 'trace-1',
          messageId: mockMessageId,
          phase: 'planner',
          callIndex: 0,
          stepId: null,
          purpose: 'Generate plan',
          provider: 'openai',
          model: 'gpt-4',
          temperature: null,
          structuredOutput: false,
          promptMessages: [
            { role: 'system', content: 'System prompt' },
          ],
          responseContent: 'Plan response',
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
      ];

      mockService.getMessageTraces.mockResolvedValue(mockTraces);

      const result = await controller.getMessageTraces(
        mockChatId,
        mockMessageId,
        mockUserId,
      );

      expect(result).toEqual({ data: mockTraces });
      expect(service.getMessageTraces).toHaveBeenCalledWith(
        mockMessageId,
        mockChatId,
        mockUserId,
      );
    });

    it('returns 404 for non-existent chat', async () => {
      mockService.getMessageTraces.mockRejectedValue(
        new NotFoundException('Chat not found'),
      );

      await expect(
        controller.getMessageTraces('nonexistent-chat', mockMessageId, mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        controller.getMessageTraces('nonexistent-chat', mockMessageId, mockUserId),
      ).rejects.toThrow('Chat not found');
    });

    it('returns 404 for non-existent message', async () => {
      mockService.getMessageTraces.mockRejectedValue(
        new NotFoundException('Message not found'),
      );

      await expect(
        controller.getMessageTraces(mockChatId, 'nonexistent-msg', mockUserId),
      ).rejects.toThrow(NotFoundException);
      await expect(
        controller.getMessageTraces(mockChatId, 'nonexistent-msg', mockUserId),
      ).rejects.toThrow('Message not found');
    });
  });
});

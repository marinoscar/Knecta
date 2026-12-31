import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { ChatOpenAI } from '@langchain/openai';
import { CheckedResponses } from './openai-responses-client';
import { ChatAnthropic } from '@langchain/anthropic';

jest.mock('@langchain/openai');
jest.mock('@langchain/anthropic');

describe('LlmService', () => {
  let service: LlmService;
  let mockConfigService: jest.Mocked<ConfigService>;
  let mockLlmProviderService: jest.Mocked<LlmProviderService>;

  beforeEach(async () => {
    // Reset mocks
    jest.clearAllMocks();

    // Create mock ConfigService
    mockConfigService = {
      get: jest.fn(),
    } as any;

    // Create mock LlmProviderService that returns nothing from DB
    // so tests exercise the env-var fallback path (backward compatibility)
    mockLlmProviderService = {
      getDecryptedConfig: jest.fn().mockResolvedValue(null),
      getModelFacts: jest.fn().mockResolvedValue([]),
      getEnabledProviders: jest.fn().mockResolvedValue([]),
      getDefaultProviderType: jest.fn().mockResolvedValue(null),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LlmService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: LlmProviderService, useValue: mockLlmProviderService },
      ],
    }).compile();

    service = module.get<LlmService>(LlmService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getChatModel', () => {
    describe('backward compatibility', () => {
      it('should create LLM with default provider and temperature 0 when called with no args', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.defaultProvider') return 'openai';
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          return undefined;
        });

        await service.getChatModel();

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-openai-key',
          modelName: 'gpt-4o',
          maxRetries: 3,
          temperature: 0,
          zdrEnabled: true,
          useResponsesApi: true,
          responses: expect.any(CheckedResponses),
        });
      });
    });

    describe('provider selection', () => {
      it('should create ChatAnthropic when provider is anthropic', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-sonnet-4-5-20250929';
          return undefined;
        });

        await service.getChatModel('anthropic');

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-sonnet-4-5-20250929',
          maxRetries: 3,
          temperature: 0,
        });
      });

      it('should create ChatOpenAI when provider is openai', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          return undefined;
        });

        await service.getChatModel('openai');

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-openai-key',
          modelName: 'gpt-4o',
          maxRetries: 3,
          temperature: 0,
          zdrEnabled: true,
          useResponsesApi: true,
          responses: expect.any(CheckedResponses),
        });
      });

      it('should create ChatOpenAI for azure provider', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'gpt-4o';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure');

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-azure-key',
          maxRetries: 3,
          configuration: {
            organization: null,
            project: null,
            baseURL: 'https://test.openai.azure.com/openai/deployments/gpt-4o',
            defaultQuery: { 'api-version': '2024-02-01' },
            defaultHeaders: { 'api-key': 'test-azure-key' },
          },
          temperature: 0,
          zdrEnabled: true,
          // #1554: the client of a call with a built-in tool (`llm.service.web-search.spec.ts`)
          responses: expect.any(CheckedResponses),
        });
      });

      it('should create it for the v1 address of azure when switched on (#1563)', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'gpt-4o';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure', undefined, { responsesApi: true });

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-azure-key',
          maxRetries: 3,
          configuration: {
            organization: null,
            project: null,
            baseURL: 'https://test.openai.azure.com/openai/v1',
            defaultHeaders: { 'api-key': 'test-azure-key' },
          },
          modelName: 'gpt-4o',
          temperature: 0,
          zdrEnabled: true,
          useResponsesApi: true,
          responses: expect.any(CheckedResponses),
        });
      });
    });

    describe('temperature override', () => {
      it('should pass temperature 0.5 when specified in config', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          return undefined;
        });

        await service.getChatModel('openai', { temperature: 0.5 });

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-openai-key',
          modelName: 'gpt-4o',
          maxRetries: 3,
          temperature: 0.5,
          zdrEnabled: true,
          useResponsesApi: true,
          responses: expect.any(CheckedResponses),
        });
      });

      it('should pass temperature 1.0 for anthropic', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-sonnet-4-5-20250929';
          return undefined;
        });

        await service.getChatModel('anthropic', { temperature: 1.0 });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-sonnet-4-5-20250929',
          maxRetries: 3,
          temperature: 1.0,
        });
      });
    });

    describe('model override', () => {
      it('should use override model instead of env config for openai', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          return undefined;
        });

        await service.getChatModel('openai', { model: 'gpt-4o-mini' });

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-openai-key',
          modelName: 'gpt-4o-mini',
          maxRetries: 3,
          temperature: 0,
          zdrEnabled: true,
          useResponsesApi: true,
          responses: expect.any(CheckedResponses),
        });
      });

      it('should use override model for anthropic', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-sonnet-4-5-20250929';
          return undefined;
        });

        await service.getChatModel('anthropic', { model: 'claude-opus-4-6' });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-opus-4-6',
          maxRetries: 3,
          temperature: 0,
        });
      });

      it('should use override deployment for azure', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'gpt-4o';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure', { model: 'gpt-4o-mini' });

        expect(ChatOpenAI).toHaveBeenCalledWith({
          apiKey: 'test-azure-key',
          maxRetries: 3,
          configuration: {
            organization: null,
            project: null,
            baseURL: 'https://test.openai.azure.com/openai/deployments/gpt-4o-mini',
            defaultQuery: { 'api-version': '2024-02-01' },
            defaultHeaders: { 'api-key': 'test-azure-key' },
          },
          temperature: 0,
          zdrEnabled: true,
          // #1554: the client of a call with a built-in tool (`llm.service.web-search.spec.ts`)
          responses: expect.any(CheckedResponses),
        });
      });
    });

    describe('reasoning for OpenAI', () => {
      it('should pass reasoning: { effort } when reasoningLevel is high', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'o1';
          return undefined;
        });

        await service.getChatModel('openai', { reasoningLevel: 'high' });

        expect(ChatOpenAI).toHaveBeenCalledWith(
          expect.objectContaining({
          apiKey: 'test-openai-key',
          modelName: 'o1',
          maxRetries: 3,
          reasoning: { effort: 'high' },
          }),
        );
      });

      it('should pass reasoning: { effort } medium for openai', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'o1';
          return undefined;
        });

        await service.getChatModel('openai', { reasoningLevel: 'medium' });

        expect(ChatOpenAI).toHaveBeenCalledWith(
          expect.objectContaining({
          apiKey: 'test-openai-key',
          modelName: 'o1',
          maxRetries: 3,
          reasoning: { effort: 'medium' },
          }),
        );
      });

      it('should pass reasoning: { effort } low for openai', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'o1';
          return undefined;
        });

        await service.getChatModel('openai', { reasoningLevel: 'low' });

        expect(ChatOpenAI).toHaveBeenCalledWith(
          expect.objectContaining({
          apiKey: 'test-openai-key',
          modelName: 'o1',
          maxRetries: 3,
          reasoning: { effort: 'low' },
          }),
        );
      });

      it('should omit temperature and include reasoning when reasoningLevel is set', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'o1';
          return undefined;
        });

        await service.getChatModel('openai', { reasoningLevel: 'high' });

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).not.toHaveProperty('temperature');
        expect(callArgs).toHaveProperty('reasoning', { effort: 'high' });
      });

      it('should not include modelKwargs in the constructor call (regression)', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'o1';
          return undefined;
        });

        await service.getChatModel('openai', { reasoningLevel: 'high' });

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).not.toHaveProperty('modelKwargs');
      });
    });

    describe('reasoning for Anthropic (adaptive)', () => {
      it('should pass thinking config with type adaptive', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-opus-4-6';
          return undefined;
        });

        await service.getChatModel('anthropic', { reasoningLevel: 'adaptive' });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-opus-4-6',
          maxRetries: 3,
          thinking: { type: 'adaptive' },
        });
      });
    });

    describe('reasoning for Anthropic (budget)', () => {
      it('should pass thinking with budget_tokens when reasoningLevel is numeric', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-opus-4-6';
          return undefined;
        });

        await service.getChatModel('anthropic', { reasoningLevel: '10000' });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-opus-4-6',
          maxRetries: 3,
          thinking: { type: 'enabled', budget_tokens: 10000 },
        });
      });

      it('should ignore budget less than 1024', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-opus-4-6';
          return undefined;
        });

        await service.getChatModel('anthropic', { reasoningLevel: '500' });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-opus-4-6',
          maxRetries: 3,
          temperature: 0,
        });
      });

      it('should handle budget at minimum threshold', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
          if (key === 'llm.anthropic.model') return 'claude-opus-4-6';
          return undefined;
        });

        await service.getChatModel('anthropic', { reasoningLevel: '1024' });

        expect(ChatAnthropic).toHaveBeenCalledWith({
          anthropicApiKey: 'test-anthropic-key',
          clientOptions: { authToken: null },
          modelName: 'claude-opus-4-6',
          maxRetries: 3,
          thinking: { type: 'enabled', budget_tokens: 1024 },
        });
      });
    });

    describe('reasoning for Azure', () => {
      it('should pass reasoning: { effort } when reasoningLevel is high for azure', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'o1';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure', { reasoningLevel: 'high' });

        expect(ChatOpenAI).toHaveBeenCalledWith(
          expect.objectContaining({
          apiKey: 'test-azure-key',
          maxRetries: 3,
          configuration: {
            organization: null,
            project: null,
            baseURL: 'https://test.openai.azure.com/openai/deployments/o1',
            defaultQuery: { 'api-version': '2024-02-01' },
            defaultHeaders: { 'api-key': 'test-azure-key' },
          },
          reasoning: { effort: 'high' },
          }),
        );
      });

      it('should omit temperature and include reasoning when reasoningLevel is set for azure', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'o1';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure', { reasoningLevel: 'medium' });

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).not.toHaveProperty('temperature');
        expect(callArgs).toHaveProperty('reasoning', { effort: 'medium' });
      });

      it('should not include modelKwargs in the azure constructor call (regression)', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-azure-key';
          if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
          if (key === 'llm.azure.deployment') return 'o1';
          if (key === 'llm.azure.apiVersion') return '2024-02-01';
          return undefined;
        });

        await service.getChatModel('azure', { reasoningLevel: 'high' });

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).not.toHaveProperty('modelKwargs');
      });
    });

    describe('maxRetries', () => {
      it('should pass default maxRetries of 3 when not configured', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          // llm.maxRetries returns undefined → defaults to 3
          return undefined;
        });

        await service.getChatModel('openai');

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).toHaveProperty('maxRetries', 3);
      });

      it('should pass custom maxRetries when configured', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          if (key === 'llm.maxRetries') return 5;
          return undefined;
        });

        await service.getChatModel('openai');

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).toHaveProperty('maxRetries', 5);
      });

      it('should pass maxRetries: 0 to disable retries when configured as 0', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return 'test-openai-key';
          if (key === 'llm.openai.model') return 'gpt-4o';
          if (key === 'llm.maxRetries') return 0;
          return undefined;
        });

        await service.getChatModel('openai');

        const callArgs = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0];
        expect(callArgs).toHaveProperty('maxRetries', 0);
      });
    });

    describe('missing API key throws', () => {
      it('should throw BadRequestException when openai API key is missing', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.openai.apiKey') return undefined;
          return undefined;
        });

        await expect(service.getChatModel('openai')).rejects.toThrow(BadRequestException);
        await expect(service.getChatModel('openai')).rejects.toThrow(
          'OpenAI API key not configured',
        );
      });

      it('should throw BadRequestException when anthropic API key is missing', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.anthropic.apiKey') return undefined;
          return undefined;
        });

        await expect(service.getChatModel('anthropic')).rejects.toThrow(
          BadRequestException,
        );
        await expect(service.getChatModel('anthropic')).rejects.toThrow(
          'Anthropic API key not configured',
        );
      });

      it('should throw BadRequestException when azure is not fully configured', async () => {
        mockConfigService.get.mockImplementation((key: string) => {
          if (key === 'llm.azure.apiKey') return 'test-key';
          if (key === 'llm.azure.endpoint') return undefined; // Missing endpoint
          if (key === 'llm.azure.deployment') return 'gpt-4o';
          return undefined;
        });

        await expect(service.getChatModel('azure')).rejects.toThrow(BadRequestException);
        await expect(service.getChatModel('azure')).rejects.toThrow(
          'Azure OpenAI not fully configured',
        );
      });

      it('should throw BadRequestException for unsupported provider', async () => {
        await expect(service.getChatModel('unsupported' as any)).rejects.toThrow(
          BadRequestException,
        );
        await expect(service.getChatModel('unsupported' as any)).rejects.toThrow(
          'Unsupported LLM provider: unsupported',
        );
      });
    });
  });

  describe('getEnabledProviders', () => {
    it('should return all configured providers from env when DB is empty', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'llm.defaultProvider') return 'openai';
        if (key === 'llm.openai.apiKey') return 'test-openai-key';
        if (key === 'llm.openai.model') return 'gpt-4o';
        if (key === 'llm.anthropic.apiKey') return 'test-anthropic-key';
        if (key === 'llm.anthropic.model') return 'claude-sonnet-4-5-20250929';
        if (key === 'llm.azure.apiKey') return 'test-azure-key';
        if (key === 'llm.azure.endpoint') return 'https://test.openai.azure.com';
        if (key === 'llm.azure.deployment') return 'gpt-4o';
        return undefined;
      });

      const providers = await service.getEnabledProviders();

      expect(providers).toHaveLength(3);
      expect(providers).toContainEqual({
        name: 'openai',
        enabled: true,
        model: 'gpt-4o',
        isDefault: true,
      });
      expect(providers).toContainEqual({
        name: 'anthropic',
        enabled: true,
        model: 'claude-sonnet-4-5-20250929',
        isDefault: false,
      });
      expect(providers).toContainEqual({
        name: 'azure',
        enabled: true,
        model: 'gpt-4o',
        isDefault: false,
      });
    });
  });

  describe('getDefaultProvider', () => {
    it('should return configured default provider from env when DB has none', async () => {
      mockConfigService.get.mockReturnValue('anthropic');

      const defaultProvider = await service.getDefaultProvider();

      expect(defaultProvider).toBe('anthropic');
    });

    it('should return openai when no default configured', async () => {
      mockConfigService.get.mockReturnValue(undefined);

      const defaultProvider = await service.getDefaultProvider();

      expect(defaultProvider).toBe('openai');
    });
  });

  describe('client options of the Data Agent (DA5.1)', () => {
    const openai = (key: string) => (key === 'llm.openai.apiKey' ? 'k' : key === 'llm.openai.model' ? 'o1' : undefined);
    const anthropic = (key: string) =>
      key === 'llm.anthropic.apiKey' ? 'k' : key === 'llm.anthropic.model' ? 'claude-opus-4-6' : undefined;

    it('OpenAI: the time limit, client retries off and reasoning.summary auto with an effort', async () => {
      mockConfigService.get.mockImplementation(openai as any);
      await service.getChatModel('openai', { reasoningLevel: 'high' }, { maxRetries: 0, timeoutMs: 120000, reasoningSummary: true });
      expect(ChatOpenAI).toHaveBeenCalledWith(
        expect.objectContaining({ maxRetries: 0, timeout: 120000, reasoning: { effort: 'high', summary: 'auto' } }),
      );
    });

    it('OpenAI: no summary without the switch, and none without an effort', async () => {
      mockConfigService.get.mockImplementation(openai as any);
      await service.getChatModel('openai', { reasoningLevel: 'high' }, { maxRetries: 0, timeoutMs: 60000 });
      expect((ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0]).toHaveProperty('reasoning', { effort: 'high' });
    });

    it('Anthropic: the time limit on the client, and summarized thinking only where thinking is on', async () => {
      mockConfigService.get.mockImplementation(anthropic as any);
      await service.getChatModel('anthropic', { reasoningLevel: 'adaptive' }, { maxRetries: 0, timeoutMs: 90000, reasoningSummary: true });
      expect(ChatAnthropic).toHaveBeenCalledWith({
        anthropicApiKey: 'k',
        modelName: 'claude-opus-4-6',
        maxRetries: 0,
        clientOptions: { authToken: null, timeout: 90000 },
        thinking: { type: 'adaptive', display: 'summarized' },
      });
      (ChatAnthropic as unknown as jest.Mock).mockClear();
      await service.getChatModel('anthropic', undefined, { maxRetries: 0, reasoningSummary: true });
      expect((ChatAnthropic as unknown as jest.Mock).mock.calls[0][0]).not.toHaveProperty('thinking');
    });

    it('without client options the clients are built as before', async () => {
      mockConfigService.get.mockImplementation(openai as any);
      await service.getChatModel('openai', { reasoningLevel: 'high' });
      const args = (ChatOpenAI as jest.MockedClass<typeof ChatOpenAI>).mock.calls[0][0] as any;
      expect(args.maxRetries).toBe(3);
      expect(args).not.toHaveProperty('timeout');
      expect(args.reasoning).toEqual({ effort: 'high' });
    });
  });

  describe('output-token limit (DA6.1, #845)', () => {
    const env: Record<string, string> = {
      'llm.openai.apiKey': 'k', 'llm.openai.model': 'gpt-5.2',
      'llm.anthropic.apiKey': 'k', 'llm.anthropic.model': 'claude-sonnet-4-6',
      'llm.azure.apiKey': 'k', 'llm.azure.endpoint': 'https://x', 'llm.azure.deployment': 'prod',
    };
    const db: Record<string, any> = {
      openai: { apiKey: 'k', model: 'gpt-5.2' },
      anthropic: { apiKey: 'k', model: 'claude-sonnet-4-6' },
      azure_openai: { apiKey: 'k', endpoint: 'https://x', deployment: 'prod' },
      snowflake_cortex: { account: 'a', pat: 'p' },
      databricks: { host: 'h', token: 't', endpoint: 'e' },
    };
    const built = (provider: string) =>
      ((provider === 'anthropic' ? ChatAnthropic : ChatOpenAI) as unknown as jest.Mock).mock.calls.at(-1)![0];

    it.each([
      ...Object.keys(db).map((p) => ['database', p]),
      ...['openai', 'anthropic', 'azure'].map((p) => ['environment', p]),
    ])('%s settings, %s: the client gets the limit, and none for 0', async (source, provider) => {
      if (source === 'database') mockLlmProviderService.getDecryptedConfig.mockImplementation(async (t: string) => db[t]);
      else mockConfigService.get.mockImplementation((k: string) => env[k]);
      await service.getChatModel(provider, undefined, { maxOutputTokens: 16000 });
      expect(built(provider).maxTokens).toBe(16000);
      await service.getChatModel(provider, undefined, { maxOutputTokens: 0 });
      expect(built(provider)).not.toHaveProperty('maxTokens');
    });

    it.each(['database', 'environment'])('Anthropic with a thinking budget keeps the limit above it (%s)', async (source) => {
      if (source === 'database') mockLlmProviderService.getDecryptedConfig.mockResolvedValue(db.anthropic);
      else mockConfigService.get.mockImplementation((k: string) => env[k]);
      await service.getChatModel('anthropic', { reasoningLevel: '20000' }, { maxOutputTokens: 16000 });
      expect(built('anthropic')).toMatchObject({ maxTokens: 24000, thinking: { type: 'enabled', budget_tokens: 20000 } });
    });
  });
});

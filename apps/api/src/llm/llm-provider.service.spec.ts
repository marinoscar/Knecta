import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { LlmProviderService } from './llm-provider.service';
import { ProviderNotAvailableException } from './provider-ref';
import { PrismaService } from '../prisma/prisma.service';
import { REQUEST_BUDGET_MS } from '../common/request-budget';
import { PROVIDER_TEST_TIMEOUT_MS } from './provider-test';

// ---------------------------------------------------------------------------
// Mock the encryption utilities so tests don't need a real ENCRYPTION_KEY and
// don't touch real crypto (fast, deterministic).
// ---------------------------------------------------------------------------
jest.mock('../common/utils/encryption.util', () => ({
  encrypt: jest.fn((_plaintext: string, _key: Buffer) => 'encrypted-config'),
  decrypt: jest.fn(
    (encrypted: string, _key: Buffer) =>
      // Return whatever was "stored" — in the mock we just store a JSON string
      encrypted === 'encrypted-config'
        ? JSON.stringify({ apiKey: 'sk-test', model: 'gpt-4o' })
        : JSON.stringify(JSON.parse(encrypted)),
  ),
  getEncryptionKey: jest.fn(() => randomBytes(32)),
}));

import { encrypt, decrypt } from '../common/utils/encryption.util';

// ---------------------------------------------------------------------------
// Helper: build a minimal prisma llmProvider record
// ---------------------------------------------------------------------------
function makeRecord(overrides: Partial<any> = {}): any {
  return {
    id: randomUUID(),
    type: 'openai',
    name: 'OpenAI',
    enabled: true,
    isDefault: false,
    encryptedConfig: 'encrypted-config',
    createdByUserId: randomUUID(),
    updatedByUserId: randomUUID(),
    lastTestedAt: null,
    lastTestResult: null,
    lastTestMessage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** What Prisma throws for `llm_providers_name_lower_key`. */
const nameTaken = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });

describe('LlmProviderService', () => {
  let service: LlmProviderService;
  let prisma: jest.Mocked<any>;

  // We capture the tx callback and re-run it with the prisma mock as the tx arg
  const transactionImpl = async (arg: any) => {
    if (typeof arg === 'function') {
      return arg(prisma);
    }
    if (Array.isArray(arg)) {
      return Promise.all(arg);
    }
    return arg;
  };

  beforeEach(async () => {
    prisma = {
      llmProvider: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
      },
      llmModel: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        create: jest.fn(),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      systemSettings: { findUnique: jest.fn().mockResolvedValue(null) },
      auditEvent: { create: jest.fn() },
      accessGrant: { create: jest.fn() },
      $executeRaw: jest.fn(),
      $transaction: jest.fn(transactionImpl),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LlmProviderService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get<LlmProviderService>(LlmProviderService);

    jest.clearAllMocks();
    // Read by the choice of the default after a write
    prisma.llmProvider.findMany.mockResolvedValue([]);
    // Re-apply default mock behaviour for encrypt/decrypt after clearAllMocks
    (encrypt as jest.Mock).mockReturnValue('encrypted-config');
    (decrypt as jest.Mock).mockImplementation((enc: string) => {
      if (enc === 'encrypted-config') {
        return JSON.stringify({ apiKey: 'sk-test', model: 'gpt-4o' });
      }
      return enc;
    });
  });

  // =========================================================================
  // list()
  // =========================================================================

  describe('list()', () => {
    it('returns all providers with masked sensitive fields', async () => {
      const record = makeRecord({ type: 'openai', name: 'OpenAI' });
      prisma.llmProvider.findMany.mockResolvedValue([record]);

      const results = await service.list();

      expect(results).toHaveLength(1);
      expect(results[0].config).toHaveProperty('apiKey', '********');
      expect(results[0].config).toHaveProperty('model', 'gpt-4o');
      expect(results[0]).toHaveProperty('id', record.id);
      expect(results[0]).toHaveProperty('type', 'openai');
      expect(results[0]).toHaveProperty('name', 'OpenAI');
      expect(prisma.llmProvider.findMany).toHaveBeenCalledWith({
        orderBy: { createdAt: 'asc' },
      });
    });

    it('returns an empty array when no providers exist', async () => {
      prisma.llmProvider.findMany.mockResolvedValue([]);

      const results = await service.list();

      expect(results).toEqual([]);
    });

    it('masks the PAT field for snowflake_cortex providers', async () => {
      (decrypt as jest.Mock).mockReturnValue(
        JSON.stringify({ account: 'xy12345', pat: 'my-secret-pat' }),
      );
      const record = makeRecord({ type: 'snowflake_cortex' });
      prisma.llmProvider.findMany.mockResolvedValue([record]);

      const results = await service.list();

      expect(results[0].config).toHaveProperty('pat', '********');
      expect(results[0].config).toHaveProperty('account', 'xy12345');
    });
  });

  // =========================================================================
  // getById()
  // =========================================================================

  describe('getById()', () => {
    it('returns a provider with masked config when found', async () => {
      const record = makeRecord({ type: 'openai' });
      prisma.llmProvider.findUnique.mockResolvedValue(record);

      const result = await service.getById(record.id);

      expect(result.id).toBe(record.id);
      expect(result.config).toHaveProperty('apiKey', '********');
      expect(result.config).toHaveProperty('model', 'gpt-4o');
      expect(prisma.llmProvider.findUnique).toHaveBeenCalledWith({
        where: { id: record.id },
      });
    });

    it('throws NotFoundException when provider not found', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(null);

      await expect(service.getById('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // =========================================================================
  // create()
  // =========================================================================

  describe('create()', () => {
    const userId = randomUUID();

    it('creates a provider and encrypts the config', async () => {
      const record = makeRecord({ type: 'openai', name: 'My OpenAI', isDefault: false });
      prisma.llmProvider.create.mockResolvedValue(record);

      const result = await service.create(
        {
          type: 'openai',
          name: 'My OpenAI',
          enabled: true,
          isDefault: false,
          config: { apiKey: 'sk-test', model: 'gpt-4o' },
        },
        userId,
      );

      expect(encrypt).toHaveBeenCalledWith(
        JSON.stringify({ apiKey: 'sk-test', model: 'gpt-4o' }),
        expect.any(Buffer),
      );
      expect(prisma.llmProvider.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'openai',
            name: 'My OpenAI',
            isDefault: false,
            encryptedConfig: 'encrypted-config',
            createdByUserId: userId,
            updatedByUserId: userId,
          }),
        }),
      );
      expect(result.config).toHaveProperty('apiKey', '********');
    });

    it('stores a second provider of a type (#1387)', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(makeRecord());
      prisma.llmProvider.create.mockResolvedValue(makeRecord({ name: 'Second' }));

      const result = await service.create(
        { type: 'openai', name: 'Second', enabled: true, isDefault: false, config: { apiKey: 'sk-x' } },
        userId,
      );

      expect(result.name).toBe('Second');
    });

    it('refuses a taken name with PROVIDER_NAME_TAKEN, as the unique index decides (#1387)', async () => {
      prisma.llmProvider.create.mockRejectedValue(nameTaken());

      const write = service.create(
        { type: 'openai', name: 'openai', enabled: true, isDefault: false, config: { apiKey: 'sk-x' } },
        userId,
      );

      await expect(write).rejects.toThrow(ConflictException);
      await expect(write).rejects.toMatchObject({ response: { code: 'PROVIDER_NAME_TAKEN' } });
      expect(prisma.llmModel.createMany).not.toHaveBeenCalled();
    });

    it('makes the model of the provider in the same transaction (#1387)', async () => {
      const record = makeRecord({ enabled: false });
      prisma.llmProvider.create.mockResolvedValue(record);

      await service.create(
        { type: 'openai', name: 'OpenAI', enabled: false, isDefault: false, config: { apiKey: 'sk-x', model: 'gpt-4o-mini' } },
        userId,
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.llmModel.createMany.mock.calls[0][0].data).toEqual([
        expect.objectContaining({ providerId: record.id, model: 'gpt-4o-mini', name: 'OpenAI gpt-4o-mini', enabled: false, createdByUserId: userId }),
      ]);
      expect(prisma.accessGrant.create).not.toHaveBeenCalled();
    });

    it('registers `firstModel` in place of the model of the config, on when no model is the default (#1390)', async () => {
      const record = makeRecord();
      prisma.llmProvider.create.mockResolvedValue(record);
      prisma.llmModel.create.mockResolvedValue({ id: 'm1', providerId: record.id });
      const body = { type: 'openai' as const, name: 'OpenAI', enabled: true, isDefault: false, config: { apiKey: 'sk-x', model: 'model-a' } };
      const firstModel = { model: 'model-b', name: 'Model B' };

      await service.create({ ...body, firstModel }, userId);
      expect(prisma.llmModel.create.mock.calls[0][0].data).toMatchObject({ providerId: record.id, ...firstModel, description: null, enabled: true });
      expect(prisma.llmModel.createMany).not.toHaveBeenCalled();

      prisma.llmModel.findFirst.mockResolvedValueOnce({ id: 'default' });
      await service.create({ ...body, firstModel }, userId);
      expect(prisma.llmModel.create.mock.calls[1][0].data.enabled).toBe(false);
    });

    it('registers no model when nothing names one (#1390)', async () => {
      prisma.llmProvider.create.mockResolvedValue(makeRecord());
      await service.create({ type: 'openai', name: 'OpenAI', enabled: true, isDefault: false, config: { apiKey: 'sk-x' } }, userId);
      expect(prisma.llmModel.create).not.toHaveBeenCalled();
      expect(prisma.llmModel.createMany).not.toHaveBeenCalled();
    });

    it('is not the default while another model is: nothing of it was tested (#1390)', async () => {
      prisma.llmModel.findFirst.mockResolvedValueOnce({ id: 'default' });
      await expect(
        service.create({ type: 'openai', name: 'OpenAI', enabled: true, isDefault: true, config: { apiKey: 'sk-x' } }, userId),
      ).rejects.toMatchObject({ response: { code: 'MODEL_NOT_TESTED' } });
      expect(prisma.llmProvider.create).not.toHaveBeenCalled();
    });

    it('throws BadRequestException for invalid config (missing required field)', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(null);

      await expect(
        service.create(
          {
            type: 'openai',
            name: 'Bad Config',
            enabled: true,
            isDefault: false,
            config: { model: 'gpt-4o' }, // missing apiKey
          },
          userId,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException for unknown provider type', async () => {
      await expect(
        service.create(
          {
            type: 'unknown_type' as any,
            name: 'Unknown',
            enabled: true,
            isDefault: false,
            config: {},
          },
          userId,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('clears other defaults and uses a transaction when isDefault is true', async () => {
      const record = makeRecord({ type: 'openai', isDefault: true });
      prisma.llmProvider.findFirst.mockResolvedValue(null);
      prisma.llmProvider.updateMany.mockResolvedValue({ count: 1 });
      prisma.llmProvider.create.mockResolvedValue(record);

      await service.create(
        {
          type: 'openai',
          name: 'Default Provider',
          enabled: true,
          isDefault: true,
          config: { apiKey: 'sk-default' },
        },
        userId,
      );

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.llmProvider.updateMany).toHaveBeenCalledWith({
        where: { isDefault: true },
        data: { isDefault: false },
      });
      expect(prisma.llmProvider.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isDefault: true }),
        }),
      );
    });

    it('validates azure_openai config schema correctly', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(null);

      // Missing required 'deployment' field
      await expect(
        service.create(
          {
            type: 'azure_openai',
            name: 'Azure',
            enabled: true,
            isDefault: false,
            config: { apiKey: 'key', endpoint: 'https://example.openai.azure.com' },
          },
          userId,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // =========================================================================
  // update()
  // =========================================================================

  describe('update()', () => {
    const userId = randomUUID();

    it('updates the provider without re-encrypting when config is not provided', async () => {
      const existing = makeRecord({ type: 'openai', name: 'Old Name' });
      const updated = { ...existing, name: 'New Name' };
      prisma.llmProvider.findUnique.mockResolvedValue(existing);
      prisma.llmProvider.update.mockResolvedValue(updated);

      const result = await service.update(
        existing.id,
        { name: 'New Name' },
        userId,
      );

      expect(result.name).toBe('New Name');
      expect(encrypt).not.toHaveBeenCalled();
      expect(prisma.llmProvider.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: existing.id },
          data: expect.objectContaining({ name: 'New Name', updatedByUserId: userId }),
        }),
      );
    });

    it('re-encrypts when config is provided', async () => {
      const existing = makeRecord({ type: 'openai' });
      const updated = { ...existing, encryptedConfig: 'encrypted-config' };
      prisma.llmProvider.findUnique.mockResolvedValue(existing);
      prisma.llmProvider.update.mockResolvedValue(updated);

      await service.update(
        existing.id,
        { config: { apiKey: 'sk-new', model: 'gpt-4o-mini' } },
        userId,
      );

      expect(encrypt).toHaveBeenCalledWith(
        JSON.stringify({ apiKey: 'sk-new', model: 'gpt-4o-mini' }),
        expect.any(Buffer),
      );
    });

    it('throws BadRequestException when new config is invalid', async () => {
      const existing = makeRecord({ type: 'openai' });
      prisma.llmProvider.findUnique.mockResolvedValue(existing);

      await expect(
        service.update(
          existing.id,
          { config: { model: 5 } },
          userId,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when provider does not exist', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(null);

      await expect(
        service.update('non-existent', { name: 'X' }, userId),
      ).rejects.toThrow(NotFoundException);
    });

    it('clears other defaults in a transaction when isDefault is set to true', async () => {
      const existing = makeRecord({ type: 'openai', isDefault: false });
      const updated = { ...existing, isDefault: true };
      prisma.llmProvider.findUnique.mockResolvedValue(existing);
      prisma.llmProvider.updateMany.mockResolvedValue({ count: 1 });
      prisma.llmProvider.update.mockResolvedValue(updated);

      await service.update(existing.id, { isDefault: true }, userId);

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.llmProvider.updateMany).toHaveBeenCalledWith({
        where: { isDefault: true, id: { not: existing.id } },
        data: { isDefault: false },
      });
    });

    it('refuses a taken name with PROVIDER_NAME_TAKEN (#1387)', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(makeRecord());
      prisma.llmProvider.update.mockRejectedValue(nameTaken());

      await expect(service.update('p1', { name: 'Taken' }, userId)).rejects.toMatchObject({
        response: { code: 'PROVIDER_NAME_TAKEN' },
      });
    });

    describe('the model of the provider (#1387)', () => {
      const mirror = { id: 'm1', model: 'gpt-4o', name: 'OpenAI gpt-4o' };
      const edit = (dto: any, after: any = {}, models = [mirror]) => {
        const existing = makeRecord({ id: 'p1' });
        prisma.llmProvider.findUnique.mockResolvedValue(existing);
        prisma.llmProvider.update.mockResolvedValue({ ...existing, ...after });
        prisma.llmModel.findMany.mockResolvedValue(models);
        return service.update('p1', dto, userId);
      };

      it('follows a new model name, and the generated display name with it', async () => {
        await edit({ config: { apiKey: 'sk', model: 'gpt-5.2' } });
        expect(prisma.llmModel.update).toHaveBeenCalledWith({
          where: { id: 'm1' },
          data: { model: 'gpt-5.2', name: 'OpenAI gpt-5.2', updatedByUserId: userId },
        });
      });

      it('keeps a display name that a person wrote', async () => {
        await edit({ config: { apiKey: 'sk', model: 'gpt-5.2' } }, {}, [{ ...mirror, name: 'Fast' }]);
        expect(prisma.llmModel.update.mock.calls[0][0].data).toEqual({ model: 'gpt-5.2', updatedByUserId: userId });
      });

      it('keeps its own switch when the provider is switched (#1390)', async () => {
        await edit({ enabled: false }, { enabled: false });
        await edit({ enabled: true });
        expect(prisma.llmModel.update).not.toHaveBeenCalled();
      });

      it('keeps its name when the new config names no model (#1390)', async () => {
        await edit({ config: { apiKey: 'sk-new' } });
        expect(prisma.llmModel.update).not.toHaveBeenCalled();
      });

      it.each([{ enabled: false }, { isDefault: false }])('keeps the provider of the default model on and the default: %p (#1390)', async (dto) => {
        prisma.llmModel.findFirst.mockResolvedValueOnce({ providerId: 'p1' });
        await expect(edit(dto)).rejects.toMatchObject({ response: { code: 'MODEL_IS_DEFAULT' } });
        expect(prisma.llmProvider.update).not.toHaveBeenCalled();
      });

      it('gives the default to no provider without a tested model (#1390)', async () => {
        prisma.llmModel.findFirst.mockResolvedValueOnce({ providerId: 'other' });
        await expect(edit({ isDefault: true })).rejects.toMatchObject({ response: { code: 'MODEL_NOT_TESTED' } });
      });

      it.each([
        ['nothing of it changes', { config: { apiKey: 'sk-new', model: 'gpt-4o' } }, [mirror]],
        ['an administrator deleted it', { config: { apiKey: 'sk', model: 'gpt-5.2' } }, [{ ...mirror, model: 'gpt-6' }]],
      ])('is left alone when %s', async (_when, dto, models) => {
        await edit(dto, {}, models);
        expect(prisma.llmModel.update).not.toHaveBeenCalled();
        expect(prisma.llmModel.createMany).not.toHaveBeenCalled();
      });

      it('is made when the upgrade could not read the old config', async () => {
        prisma.llmProvider.findUnique.mockResolvedValue(makeRecord({ id: 'p1', modelsUpgradePending: true }));
        prisma.llmProvider.update.mockResolvedValue(makeRecord({ id: 'p1' }));
        await service.update('p1', { config: { apiKey: 'sk', model: 'gpt-5.2' } }, userId);
        expect(prisma.llmModel.createMany.mock.calls[0][0].data[0]).toMatchObject({ providerId: 'p1', model: 'gpt-5.2' });
        expect(prisma.llmProvider.update).toHaveBeenLastCalledWith({ where: { id: 'p1' }, data: { modelsUpgradePending: false } });
        // Everyone could choose the provider, so everyone keeps its model (#1392)
        const { id } = prisma.llmModel.createMany.mock.calls[0][0].data[0];
        expect(prisma.accessGrant.create).toHaveBeenCalledWith({ data: { llmModelId: id, subject: 'everyone', level: 'use', createdByUserId: userId } });
      });

      it('becomes the default model with its provider, and the answer says so', async () => {
        const createdAt = new Date();
        prisma.llmProvider.findMany.mockResolvedValue([{ id: 'p1', type: 'openai', enabled: true, isDefault: true, createdAt }]);
        prisma.llmModel.findMany.mockResolvedValue([{ id: 'm1', providerId: 'p1', isDefault: false }]);
        const existing = makeRecord({ id: 'p1' });
        prisma.llmProvider.findUnique.mockResolvedValue(existing);
        prisma.llmProvider.update.mockResolvedValue({ ...existing, isDefault: true });

        expect((await service.update('p1', { isDefault: true }, userId)).isDefault).toBe(true);
        expect(prisma.llmModel.updateMany).toHaveBeenCalledWith({
          where: { isDefault: true, id: { not: 'm1' } },
          data: { isDefault: false },
        });
        expect(prisma.llmModel.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { isDefault: true } });
      });
    });
  });

  // =========================================================================
  // delete()
  // =========================================================================

  describe('delete()', () => {
    const userId = randomUUID();

    it('deletes the provider successfully', async () => {
      const record = makeRecord();
      prisma.llmProvider.findUnique.mockResolvedValue(record);
      prisma.llmProvider.delete.mockResolvedValue(record);

      await service.delete(record.id, userId);

      expect(prisma.llmProvider.delete).toHaveBeenCalledWith({
        where: { id: record.id },
      });
    });

    it('throws NotFoundException when provider does not exist', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(null);

      await expect(service.delete('missing', userId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('refuses the provider of the default model (#1390)', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(makeRecord());
      prisma.llmModel.findMany.mockResolvedValue([{ id: 'm1', providerId: 'p1', isDefault: true }]);
      await expect(service.delete('p1', randomUUID())).rejects.toMatchObject({ response: { code: 'MODEL_IS_DEFAULT' } });
      expect(prisma.llmProvider.delete).not.toHaveBeenCalled();
    });

    it('invalidates the cache after deletion', async () => {
      const record = makeRecord({ type: 'openai', enabled: true });
      // Warm the cache
      prisma.llmProvider.findFirst.mockResolvedValue(record);
      await service.getDecryptedConfig('openai'); // populates configCache

      // Now delete
      prisma.llmProvider.findUnique.mockResolvedValue(record);
      prisma.llmProvider.delete.mockResolvedValue(record);
      await service.delete(record.id, userId);

      // After deletion the cache should be gone — next call must query DB again
      prisma.llmProvider.findFirst.mockResolvedValue(null);
      const config = await service.getDecryptedConfig('openai');
      expect(config).toBeNull();
      // DB was queried again (not served from cache)
      expect(prisma.llmProvider.findFirst).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // getDecryptedConfig()
  // =========================================================================

  describe('getDecryptedConfig()', () => {
    it('returns decrypted config for an enabled provider', async () => {
      const record = makeRecord({ type: 'openai', enabled: true });
      prisma.llmProvider.findFirst.mockResolvedValue(record);

      const config = await service.getDecryptedConfig('openai');

      expect(config).toHaveProperty('apiKey', 'sk-test');
      expect(config).toHaveProperty('model', 'gpt-4o');
    });

    it('returns null when no enabled provider of that type exists', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(null);

      const config = await service.getDecryptedConfig('openai');

      expect(config).toBeNull();
    });

    it('resolves type aliases (azure → azure_openai)', async () => {
      (decrypt as jest.Mock).mockReturnValue(
        JSON.stringify({ apiKey: 'az-key', endpoint: 'https://x.azure.com', deployment: 'gpt-4o' }),
      );
      const record = makeRecord({ type: 'azure_openai', enabled: true });
      prisma.llmProvider.findFirst.mockResolvedValue(record);

      const config = await service.getDecryptedConfig('azure');

      expect(prisma.llmProvider.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { type: 'azure_openai', enabled: true } }),
      );
      expect(config).toHaveProperty('apiKey', 'az-key');
    });

    it('returns cached config without hitting the database again within TTL', async () => {
      const record = makeRecord({ type: 'openai', enabled: true });
      prisma.llmProvider.findFirst.mockResolvedValue(record);

      await service.getDecryptedConfig('openai'); // fills cache
      await service.getDecryptedConfig('openai'); // should use cache

      expect(prisma.llmProvider.findFirst).toHaveBeenCalledTimes(1);
    });

    it('takes the default provider of a type, else the oldest (#1387)', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(makeRecord());
      await service.getDecryptedConfig('openai');
      expect(prisma.llmProvider.findFirst.mock.calls[0][0].orderBy).toEqual([
        { isDefault: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ]);
    });

    it('takes a provider by its id, and keeps two of one type apart in the cache (#1387)', async () => {
      const [first, second] = [makeRecord({ encryptedConfig: '{"apiKey":"one"}' }), makeRecord({ encryptedConfig: '{"apiKey":"two"}' })];
      prisma.llmProvider.findFirst.mockImplementation(async ({ where }: any) => (where.id === second.id ? second : first));

      expect(await service.getDecryptedConfig('openai')).toEqual({ apiKey: 'one' });
      expect(await service.getDecryptedConfig(second.id)).toEqual({ apiKey: 'two' });
      expect(await service.getDecryptedConfig('openai')).toEqual({ apiKey: 'one' });
      expect(await service.getDecryptedConfig(first.id.toUpperCase())).toEqual({ apiKey: 'one' });
      expect(prisma.llmProvider.findFirst).toHaveBeenCalledTimes(2);
      expect(prisma.llmProvider.findFirst).toHaveBeenLastCalledWith({ where: { id: second.id, enabled: true } });
    });

    it('refuses the id of a disabled or missing provider: no null, which would mean the environment (#1387)', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(null);
      const lookup = service.getDecryptedConfig(randomUUID());
      await expect(lookup).rejects.toBeInstanceOf(ProviderNotAvailableException);
      await expect(lookup).rejects.toMatchObject({ response: { code: 'PROVIDER_NOT_AVAILABLE' } });
    });
  });

  // =========================================================================
  // getEnabledProviders()
  // =========================================================================

  describe('getModelFacts()', () => {
    it('reads the models once, and again when a provider or model changed (#1455)', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(makeRecord());
      const stating = (contextWindow: number) => [{ model: 'gpt-4o', steps: null, contextWindow, prices: null }];
      prisma.llmModel.findMany.mockResolvedValue(stating(16_384));
      const all = await Promise.all([service.getModelFacts('openai'), service.getModelFacts('openai')]);
      await service.getModelFacts('openai');
      expect(all[0]).toEqual([{ provider: 'openai', model: 'gpt-4o', contextWindow: 16_384, prices: null }]);
      // The first two resolved the provider at the same time, each for itself
      const reads = prisma.llmModel.findMany.mock.calls.length;
      expect(reads).toBeLessThanOrEqual(2);

      prisma.llmModel.findMany.mockResolvedValue(stating(200_000));
      await service.getModelFacts('openai');
      expect(prisma.llmModel.findMany).toHaveBeenCalledTimes(reads);
      service.invalidateCache();
      expect(await service.getModelFacts('openai')).toMatchObject([{ contextWindow: 200_000 }]);
    });

    it('does not keep a read that failed', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(makeRecord());
      prisma.llmModel.findMany.mockRejectedValueOnce(new Error('connection lost'));
      await expect(service.getModelFacts('openai')).rejects.toThrow('connection lost');
      await expect(service.getModelFacts('openai')).resolves.toEqual([]);
    });
  });

  describe('getEnabledProviders()', () => {
    it('returns enabled providers with model from config', async () => {
      const record = makeRecord({ type: 'openai', name: 'OpenAI', enabled: true, isDefault: true });
      prisma.llmProvider.findMany.mockResolvedValue([record]);

      const providers = await service.getEnabledProviders();

      expect(providers).toHaveLength(1);
      expect(providers[0]).toMatchObject({
        id: record.id,
        type: 'openai',
        name: 'OpenAI',
        enabled: true,
        isDefault: true,
        model: 'gpt-4o',
      });
    });

    it('falls back to DEFAULT_MODELS when config has no model', async () => {
      (decrypt as jest.Mock).mockReturnValue(JSON.stringify({ apiKey: 'sk-test' }));
      const record = makeRecord({ type: 'anthropic', enabled: true });
      prisma.llmProvider.findMany.mockResolvedValue([record]);

      const providers = await service.getEnabledProviders();

      expect(providers[0].model).toBe('claude-sonnet-4-5-20250929');
    });

    it('serves subsequent calls from the provider list cache', async () => {
      prisma.llmProvider.findMany.mockResolvedValue([makeRecord({ enabled: true })]);

      await service.getEnabledProviders();
      await service.getEnabledProviders();

      expect(prisma.llmProvider.findMany).toHaveBeenCalledTimes(1);
    });

    it('returns empty array when no enabled providers', async () => {
      prisma.llmProvider.findMany.mockResolvedValue([]);

      const providers = await service.getEnabledProviders();

      expect(providers).toEqual([]);
    });
  });

  // =========================================================================
  // getDefaultProviderType()
  // =========================================================================

  describe('getDefaultProviderType()', () => {
    it('returns the type of the default enabled provider', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue({ type: 'anthropic' });

      const type = await service.getDefaultProviderType();

      expect(type).toBe('anthropic');
      expect(prisma.llmProvider.findFirst).toHaveBeenCalledWith({
        where: { isDefault: true, enabled: true },
        select: { type: true },
      });
    });

    it('returns null when no default provider is configured', async () => {
      prisma.llmProvider.findFirst.mockResolvedValue(null);

      const type = await service.getDefaultProviderType();

      expect(type).toBeNull();
    });
  });

  // =========================================================================
  // maskConfig() — tested via list() / getById()
  // =========================================================================

  describe('maskConfig()', () => {
    it('replaces apiKey with ******** for openai', async () => {
      const record = makeRecord({ type: 'openai' });
      prisma.llmProvider.findUnique.mockResolvedValue(record);

      const result = await service.getById(record.id);

      expect(result.config.apiKey).toBe('********');
    });

    it('replaces apiKey with ******** for anthropic', async () => {
      (decrypt as jest.Mock).mockReturnValue(
        JSON.stringify({ apiKey: 'claude-key', model: 'claude-sonnet-4-5-20250929' }),
      );
      const record = makeRecord({ type: 'anthropic' });
      prisma.llmProvider.findUnique.mockResolvedValue(record);

      const result = await service.getById(record.id);

      expect(result.config.apiKey).toBe('********');
    });

    it('replaces pat with ******** for snowflake_cortex', async () => {
      (decrypt as jest.Mock).mockReturnValue(
        JSON.stringify({ account: 'xy12345', pat: 'my-secret-pat' }),
      );
      const record = makeRecord({ type: 'snowflake_cortex' });
      prisma.llmProvider.findUnique.mockResolvedValue(record);

      const result = await service.getById(record.id);

      expect(result.config.pat).toBe('********');
      expect(result.config.account).toBe('xy12345');
    });

    it('does not mask non-sensitive fields', async () => {
      const record = makeRecord({ type: 'openai' });
      prisma.llmProvider.findUnique.mockResolvedValue(record);

      const result = await service.getById(record.id);

      expect(result.config.model).toBe('gpt-4o');
    });
  });

  // =========================================================================
  // Cache invalidation
  // =========================================================================

  describe('cache invalidation', () => {
    it('create() invalidates the provider list cache', async () => {
      const record1 = makeRecord({ type: 'anthropic', enabled: true, name: 'Before' });
      const record2 = makeRecord({ type: 'anthropic', enabled: true, name: 'After' });

      // The choice of the default after a write reads all providers, not this list
      const listReads = () => prisma.llmProvider.findMany.mock.calls.filter(([args]: any) => args.where?.enabled);

      // First call populates the provider list cache
      prisma.llmProvider.findMany.mockResolvedValue([record1]);
      await service.getEnabledProviders();
      expect(listReads()).toHaveLength(1);

      // Create a new provider — cache should be invalidated
      prisma.llmProvider.findFirst.mockResolvedValue(null);
      prisma.llmProvider.create.mockResolvedValue(record2);
      await service.create(
        {
          type: 'openai', // different type so no conflict
          name: 'New',
          enabled: true,
          isDefault: false,
          config: { apiKey: 'sk-new' },
        },
        randomUUID(),
      );

      // Second call to getEnabledProviders should hit DB again
      prisma.llmProvider.findMany.mockResolvedValue([record1, record2]);
      await service.getEnabledProviders();
      expect(listReads()).toHaveLength(2);
    });

    it('update() invalidates the config cache', async () => {
      const record = makeRecord({ type: 'openai', enabled: true });
      prisma.llmProvider.findFirst.mockResolvedValue(record);

      await service.getDecryptedConfig('openai'); // warms cache
      expect(prisma.llmProvider.findFirst).toHaveBeenCalledTimes(1);

      // Update the provider
      prisma.llmProvider.findUnique.mockResolvedValue(record);
      prisma.llmProvider.update.mockResolvedValue({ ...record, name: 'Updated' });
      await service.update(record.id, { name: 'Updated' }, randomUUID());

      // Next getDecryptedConfig must query DB again
      prisma.llmProvider.findFirst.mockResolvedValue(record);
      await service.getDecryptedConfig('openai');
      expect(prisma.llmProvider.findFirst).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // testProvider()
  // =========================================================================

  describe('testProvider()', () => {
    const TOOLS_REFUSED =
      "400 On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. To disable reasoning in Chat, set 'reasoning_effort' to 'none'. For reasoning across tool turns, check whether /v1/responses supports your model and settings.";
    const toolsRefused = () => Object.assign(new Error(TOOLS_REFUSED), { status: 400 });

    const answers = (reply: unknown) => jest.fn().mockResolvedValue(reply);
    const fails = (error: Error) => jest.fn().mockRejectedValue(error);
    const toolCall = { tool_calls: [{ name: 'echo', args: { text: 'hello' } }] };
    const withTools = (invoke: jest.Mock) => ({ bindTools: jest.fn(() => ({ invoke })) }) as any;

    /** Models whose three checks pass, with some replaced. */
    function models(over: Record<string, () => Promise<any>> = {}) {
      return {
        connection: jest.fn(async () => ({ invoke: answers({ content: 'hello' }) }) as any),
        structuredOutput: jest.fn(
          async () => ({ withStructuredOutput: () => ({ invoke: answers({ raw: {}, parsed: { ok: true } }) }) }) as any,
        ),
        toolCalling: jest.fn(async () => ({ model: withTools(answers(toolCall)), withoutReasoning: null })),
        ...over,
      };
    }

    beforeEach(() => {
      prisma.llmProvider.findUnique.mockResolvedValue(makeRecord({ id: 'p1' }));
    });

    const stored = () => prisma.llmProvider.update.mock.calls[0][0].data;

    it('runs the three checks on the decrypted config and stores them', async () => {
      const build = jest.fn(() => models());

      const result = await service.testProvider('p1', build);

      expect(build).toHaveBeenCalledWith('openai', { apiKey: 'sk-test', model: 'gpt-4o' });
      expect(result).toEqual({
        success: true,
        message: 'Connection successful',
        checks: {
          connection: { status: 'passed' },
          structuredOutput: { status: 'passed' },
          toolCalling: { status: 'passed' },
        },
      });
      expect(prisma.llmProvider.update).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual({
        lastTestedAt: expect.any(Date),
        lastTestResult: true,
        lastTestMessage: 'Connection successful',
        lastTestChecks: result.checks,
      });
    });

    it('skips the other two checks when the connection fails', async () => {
      const m = models({ connection: async () => ({ invoke: fails(new Error('401 Unauthorized')) }) });

      const result = await service.testProvider('p1', () => m);

      expect(result).toEqual({
        success: false,
        message: '401 Unauthorized',
        checks: {
          connection: { status: 'failed', message: '401 Unauthorized' },
          structuredOutput: { status: 'skipped', message: 'Not run: the connection failed.' },
          toolCalling: { status: 'skipped', message: 'Not run: the connection failed.' },
        },
      });
      expect(m.structuredOutput).not.toHaveBeenCalled();
      expect(m.toolCalling).not.toHaveBeenCalled();
      expect(stored()).toMatchObject({ lastTestResult: false, lastTestMessage: '401 Unauthorized', lastTestChecks: result.checks });
    });

    it('reports refused tools with the provider message; the connection still succeeds', async () => {
      const without = withTools(fails(toolsRefused()));
      const result = await service.testProvider('p1', () =>
        models({ toolCalling: async () => ({ model: withTools(fails(toolsRefused())), withoutReasoning: without }) }),
      );

      expect(result.success).toBe(true);
      expect(result.checks.structuredOutput.status).toBe('passed');
      expect(result.checks.toolCalling).toEqual({ status: 'failed', message: TOOLS_REFUSED });
      expect(stored()).toMatchObject({ lastTestResult: true, lastTestMessage: 'Connection successful' });
    });

    it('passes tool calling without reasoning, and says so', async () => {
      const result = await service.testProvider('p1', () =>
        models({ toolCalling: async () => ({ model: withTools(fails(toolsRefused())), withoutReasoning: withTools(answers(toolCall)) }) }),
      );

      expect(result.checks.toolCalling).toEqual({
        status: 'passed',
        message: 'Passed without reasoning: the model does not accept tools together with reasoning.',
      });
    });

    it('does not try without reasoning after another error', async () => {
      const invoke = answers(toolCall);
      const result = await service.testProvider('p1', () =>
        models({ toolCalling: async () => ({ model: withTools(fails(new Error('500 server error'))), withoutReasoning: withTools(invoke) }) }),
      );

      expect(result.checks.toolCalling).toEqual({ status: 'failed', message: '500 server error' });
      expect(invoke).not.toHaveBeenCalled();
    });

    it.each([
      ['the model answers in text', withTools(answers({ content: 'hello', tool_calls: [] })), /did not call the tool/],
      ['another tool is called', withTools(answers({ tool_calls: [{ name: 'other' }] })), /did not call the tool/],
      ['the reply is cut', withTools(answers({ response_metadata: { finish_reason: 'length' } })), /cut at 2000 output tokens/],
      ['the client has no tools', {}, /does not support function tools/],
    ])('fails tool calling when %s', async (_name, model, message) => {
      const result = await service.testProvider('p1', () => models({ toolCalling: async () => ({ model, withoutReasoning: null }) }));

      expect(result.checks.toolCalling).toEqual({ status: 'failed', message: expect.stringMatching(message) });
    });

    it('fails only the structured check when the reply has no such structure', async () => {
      const result = await service.testProvider('p1', () =>
        models({ structuredOutput: async () => ({ withStructuredOutput: () => ({ invoke: answers({ raw: {}, parsed: null }) }) }) }),
      );

      expect(result.checks).toEqual({
        connection: { status: 'passed' },
        structuredOutput: { status: 'failed', message: 'The model did not reply in the requested structure.' },
        toolCalling: { status: 'passed' },
      });
    });

    it('ends a check after 30 seconds, also when the client ignores the signal', async () => {
      jest.useFakeTimers();
      try {
        const invoke = jest.fn((_input: string, _options: { signal: AbortSignal }) => new Promise(() => undefined));
        const test = service.testProvider('p1', () => models({ connection: async () => ({ invoke }) }));
        await jest.advanceTimersByTimeAsync(29_999);
        expect(prisma.llmProvider.update).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);

        expect((await test).message).toBe('No reply within 30 seconds.');
        expect(invoke.mock.calls[0][1].signal.aborted).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['the last check is cut short', 25_000, 10_000, 'Not finished: the whole test may take 45 seconds, and no reply came in the 10 seconds left.'],
      ['the last check has no time left', 20_000, null, 'Not run: the whole test may take 45 seconds.'],
    ])('ends within the budget of the request, and says so when %s: skipped, neither passed nor failed (#828)', async (_when, connectionMs, structuredMs, message) => {
      expect(PROVIDER_TEST_TIMEOUT_MS).toBeLessThan(REQUEST_BUDGET_MS);
      const after = (ms: number | null, reply: unknown) => () => new Promise((resolve) => ms !== null && setTimeout(() => resolve(reply), ms));
      const never = jest.fn((_input: string, _options: { signal: AbortSignal }) => new Promise(() => undefined));
      jest.useFakeTimers();
      try {
        const test = service.testProvider('p1', () =>
          models({
            connection: async () => ({ invoke: after(connectionMs, { content: 'hello' }) }),
            structuredOutput: async () => ({ withStructuredOutput: () => ({ invoke: after(structuredMs, { raw: {}, parsed: { ok: true } }) }) }),
            toolCalling: async () => ({ model: { bindTools: () => ({ invoke: never }) }, withoutReasoning: null }),
          }),
        );
        await jest.advanceTimersByTimeAsync(PROVIDER_TEST_TIMEOUT_MS - 1);
        expect(prisma.llmProvider.update).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);

        const result = await test;
        expect(result.checks.connection).toEqual({ status: 'passed' });
        expect(result.checks.toolCalling).toEqual({ status: 'skipped', message });
        if (structuredMs === null) {
          expect(result.checks.structuredOutput).toEqual({
            status: 'skipped',
            message: 'Not finished: the whole test may take 45 seconds, and no reply came in the 25 seconds left.',
          });
          expect(never).not.toHaveBeenCalled();
        } else {
          expect(result.checks.structuredOutput).toEqual({ status: 'passed' });
          expect(never.mock.calls[0][1].signal.aborted).toBe(true);
        }
        expect(stored().lastTestChecks).toEqual(result.checks);
      } finally {
        jest.useRealTimers();
      }
    });

    it('neither returns nor stores a credential, and cuts the message at 500 characters', async () => {
      const key = 'sk-proj/secret+key==';
      (decrypt as jest.Mock).mockReturnValue(JSON.stringify({ apiKey: ` ${key}\n`, model: 'gpt-4o' }));
      const text = `Bearer ${key} and ${encodeURIComponent(key)} and sk-ab***wxyz `;

      const result = await service.testProvider('p1', () =>
        models({
          // A key across the cut must not survive in part
          connection: async () => ({ invoke: fails(new Error(text + 'x'.repeat(450) + key)) }),
        }),
      );

      expect(result.message).toHaveLength(500);
      expect(result.message).toContain('Bearer [hidden] and [hidden] and [hidden] x');
      for (const place of [JSON.stringify(result), JSON.stringify(stored())]) {
        expect(place).not.toMatch(/sk-|secret/);
      }
    });

    it('throws NotFoundException when provider does not exist', async () => {
      prisma.llmProvider.findUnique.mockResolvedValue(null);

      await expect(service.testProvider('missing', () => models())).rejects.toThrow(NotFoundException);
    });
  });

  it('getById() returns the checks of the last test, null for a provider never tested', async () => {
    const checks = { connection: { status: 'passed' } };
    prisma.llmProvider.findUnique.mockResolvedValueOnce(makeRecord({ lastTestChecks: checks }));
    expect((await service.getById('p1')).lastTestChecks).toEqual(checks);
    prisma.llmProvider.findUnique.mockResolvedValueOnce(makeRecord());
    expect((await service.getById('p1')).lastTestChecks).toBeNull();
  });
});

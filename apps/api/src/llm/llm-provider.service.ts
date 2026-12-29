import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { validate } from 'nestjs-zod';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { commitWithinBudget } from '../common/request-budget';
import { encrypt, decrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { CreateLlmProviderDto, CONFIG_SCHEMAS } from './dto/create-llm-provider.dto';
import { UpdateLlmProviderDto } from './dto/update-llm-provider.dto';
import type { TestLlmProviderDto } from './dto/test-llm-provider.dto';
import { configWithModel } from './provider-model-name';
import { maskSecrets, withStoredSecrets } from './provider-secrets';
import { DEFAULT_MODELS, ProviderType, TYPE_ALIASES } from './types/provider-config.types';
import { environmentFacts } from './environment-providers';
import { createProviderModel, followProviderEdit, lockProviders, settleDefault } from './provider-models';
import type { ModelSteps } from './phase-request';
import { isProviderId, ProviderNotAvailableException, type ProviderRef } from './provider-ref';
import { credentialRedactor, ProviderTestModels, ProviderTestResult, runProviderChecks } from './provider-test';

/** Refuses a config that does not fit its provider type, naming the fields as in the request (`config.apiKey`). */
function validateConfig(config: unknown, schema: z.ZodType): Record<string, unknown> {
  return (validate({ config }, z.object({ config: schema })) as { config: Record<string, unknown> }).config;
}

/**
 * The config to store or to test: secrets the request masks or leaves out are
 * the stored ones, and the whole fits its type.
 */
function readSentConfig(type: string, sent: Record<string, unknown>, stored: Record<string, unknown> | null): Record<string, unknown> {
  const schema = CONFIG_SCHEMAS[type];
  if (!schema) throw new BadRequestException(`Unknown provider type: ${type}`);
  const config = withStoredSecrets(type as ProviderType, sent, stored);
  const valid = validateConfig(config, schema);
  // The older types are stored as sent; the newer one as its schema reads it (address, no unknown field)
  return type === 'openai_compatible' ? valid : config;
}

/** The enabled provider a reference names. */
export interface ResolvedProvider {
  id: string;
  type: string;
  /** Shown to people */
  name: string;
  config: any;
}

/** A model that is on, of a provider that is on (#1388). */
export interface RegisteredModel {
  modelId: string;
  providerId: string;
  providerType: string;
  /** Shown to people, as `name` */
  providerName: string;
  /** The exact name at the provider: the deployment for Azure OpenAI */
  model: string;
  name: string;
  steps: ModelSteps | null;
}

const USABLE_MODEL = { enabled: true, provider: { enabled: true } } satisfies Prisma.LlmModelWhereInput;
const MODEL_SELECT = {
  id: true,
  model: true,
  name: true,
  steps: true,
  provider: { select: { id: true, type: true, name: true } },
} satisfies Prisma.LlmModelSelect;

function registeredModel(row: Prisma.LlmModelGetPayload<{ select: typeof MODEL_SELECT }>): RegisteredModel {
  return {
    modelId: row.id,
    providerId: row.provider.id,
    providerType: row.provider.type,
    providerName: row.provider.name,
    model: row.model,
    name: row.name,
    steps: row.steps as ModelSteps | null,
  };
}

/**
 * Turns the refusal of the unique index on the name (without case,
 * `llm_providers_name_lower_key`) into a 409. It is the only unique value of
 * the table besides the id, and the index also decides between two writes at once.
 */
async function refuseTakenName<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    throw new ConflictException({
      code: 'PROVIDER_NAME_TAKEN',
      message: 'Another LLM provider has this name. Choose another name.',
    });
  }
}

@Injectable()
export class LlmProviderService {
  private readonly logger = new Logger(LlmProviderService.name);
  private encryptionKey: Buffer;

  // Simple TTL cache for enabled providers with their decrypted config, by id
  private providerCache: Map<string, { provider: ResolvedProvider; expiry: number }> = new Map();
  /** Which provider a type stands for; the provider itself is cached once, by its id. */
  private idByType: Map<string, { id: string; expiry: number }> = new Map();
  private readonly CACHE_TTL_MS = 60_000; // 60 seconds
  private modelCache: Map<string, { model: RegisteredModel; expiry: number }> = new Map();
  private providerListCache: { data: any[]; expiry: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    this.encryptionKey = getEncryptionKey();
  }

  /**
   * List all LLM providers with masked sensitive fields.
   */
  async list() {
    const records = await this.prisma.llmProvider.findMany({
      orderBy: { createdAt: 'asc' },
    });

    return records.map((record) => {
      const config = this.decryptConfig(record.encryptedConfig);
      return this.mapProvider(record, this.maskConfig(record.type as ProviderType, config));
    });
  }

  /**
   * Get a single provider by ID with masked config.
   */
  async getById(id: string) {
    const record = await this.prisma.llmProvider.findUnique({ where: { id } });

    if (!record) {
      throw new NotFoundException(`LLM provider with ID ${id} not found`);
    }

    const config = this.decryptConfig(record.encryptedConfig);
    return this.mapProvider(record, this.maskConfig(record.type as ProviderType, config));
  }

  /**
   * Create a new LLM provider record.
   */
  async create(dto: CreateLlmProviderDto, userId: string) {
    // Validate config against the type-specific schema
    const sentConfig = readSentConfig(dto.type, dto.config, null);
    const encryptedConfig = encrypt(JSON.stringify(sentConfig), this.encryptionKey);

    const record = await this.prisma.$transaction(async (tx) => {
      await lockProviders(tx);
      if (dto.isDefault) {
        await tx.llmProvider.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }
      const created = await refuseTakenName(
        tx.llmProvider.create({
          data: {
            type: dto.type,
            name: dto.name,
            enabled: dto.enabled,
            isDefault: dto.isDefault,
            encryptedConfig,
            createdByUserId: userId,
            updatedByUserId: userId,
          },
        }),
      );
      await createProviderModel(tx, created, sentConfig, userId);
      return this.withSettledDefault(tx, created);
    });

    this.invalidateCache();
    this.logger.log(
      `LLM provider "${record.name}" (type: ${record.type}) created by user ${userId}`,
    );

    const config = this.decryptConfig(record.encryptedConfig);
    return this.mapProvider(record, this.maskConfig(record.type as ProviderType, config));
  }

  /**
   * Update an existing LLM provider.
   */
  async update(id: string, dto: UpdateLlmProviderDto, userId: string) {
    const record = await this.prisma.$transaction(async (tx) => {
      await lockProviders(tx);
      const existing = await tx.llmProvider.findUnique({ where: { id } });
      if (!existing) {
        throw new NotFoundException(`LLM provider with ID ${id} not found`);
      }

      // If new config provided, validate it against the existing provider's type
      const before = this.readConfig(existing.encryptedConfig);
      const sentConfig = dto.config === undefined ? undefined : readSentConfig(existing.type, dto.config, before);
      const encryptedConfig = sentConfig && encrypt(JSON.stringify(sentConfig), this.encryptionKey);

      if (dto.isDefault === true) {
        await tx.llmProvider.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await refuseTakenName(
        tx.llmProvider.update({
          where: { id },
          data: {
            updatedByUserId: userId,
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
            ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
            ...(encryptedConfig !== undefined ? { encryptedConfig } : {}),
          },
        }),
      );

      const after = sentConfig ?? before;
      if (existing.modelsUpgradePending) {
        // The start-up step could not read its config: a saved one gives it its model
        if (after && (await createProviderModel(tx, updated, after, userId))) {
          await tx.llmProvider.update({ where: { id }, data: { modelsUpgradePending: false } });
        }
      } else {
        await followProviderEdit(
          tx,
          {
            id,
            type: existing.type,
            before: { enabled: existing.enabled, config: before },
            after: { enabled: updated.enabled, config: after },
          },
          userId,
        );
      }
      return this.withSettledDefault(tx, updated);
    });

    this.invalidateCache();
    this.logger.log(
      `LLM provider "${record.name}" (id: ${record.id}) updated by user ${userId}`,
    );

    const config = this.decryptConfig(record.encryptedConfig);
    return this.mapProvider(record, this.maskConfig(record.type as ProviderType, config));
  }

  /**
   * Delete an LLM provider.
   */
  async delete(id: string, userId: string) {
    const existing = await this.prisma.$transaction(async (tx) => {
      await lockProviders(tx);
      const record = await tx.llmProvider.findUnique({ where: { id } });
      if (!record) {
        throw new NotFoundException(`LLM provider with ID ${id} not found`);
      }
      await tx.llmProvider.delete({ where: { id } });
      await settleDefault(tx, environmentFacts(this.configService));
      return record;
    });

    this.invalidateCache();
    this.logger.log(
      `LLM provider "${existing.name}" (id: ${id}) deleted by user ${userId}`,
    );
  }

  /**
   * Test a provider with the models built from its decrypted config (#849,
   * `provider-test.ts`) and store the result on the record. No message holds
   * a credential of the provider.
   */
  async testProvider(
    id: string,
    buildModels: (type: ProviderType, config: Record<string, unknown>) => ProviderTestModels,
  ): Promise<ProviderTestResult> {
    const existing = await this.prisma.llmProvider.findUnique({ where: { id } });

    if (!existing) {
      throw new NotFoundException(`LLM provider with ID ${id} not found`);
    }

    const type = existing.type as ProviderType;
    const config = await this.withOwnServerModel(existing, this.decryptConfig(existing.encryptedConfig));
    const result = await runProviderChecks(buildModels(type, config), credentialRedactor(type, config));

    await commitWithinBudget(() =>
      this.prisma.llmProvider.update({
        where: { id },
        data: {
          lastTestedAt: new Date(),
          lastTestResult: result.success,
          lastTestMessage: result.message,
          lastTestChecks: result.checks as unknown as Prisma.InputJsonValue,
        },
      }),
    );
    const { connection, structuredOutput, toolCalling } = result.checks;
    this.logger.log(
      `LLM provider ${id} tested: connection=${connection.status} structuredOutput=${structuredOutput.status} toolCalling=${toolCalling.status}`,
    );

    return result;
  }

  /**
   * Tests settings that are not saved (#1389). Nothing is stored. The stored
   * provider that is being edited gives the secrets the request does not hold,
   * to its own address only.
   */
  async testSettings(
    dto: TestLlmProviderDto,
    buildModels: (type: ProviderType, config: Record<string, unknown>) => ProviderTestModels,
  ): Promise<ProviderTestResult> {
    const stored = dto.providerId ? await this.prisma.llmProvider.findUnique({ where: { id: dto.providerId } }) : null;
    if (dto.providerId && !stored) throw new NotFoundException(`LLM provider with ID ${dto.providerId} not found`);
    if (stored && stored.type !== dto.type) throw new BadRequestException('The provider with this id has another type.');

    const sent = dto.model ? configWithModel(dto.type, dto.config, dto.model) : dto.config;
    const config = readSentConfig(dto.type, sent, stored && this.readConfig(stored.encryptedConfig));
    const tested = dto.model ? configWithModel(dto.type, config, dto.model) : config;
    const result = await runProviderChecks(buildModels(dto.type, tested), credentialRedactor(dto.type, tested));
    const { connection, structuredOutput, toolCalling } = result.checks;
    this.logger.log(
      `LLM provider settings (type: ${dto.type}) tested: connection=${connection.status} structuredOutput=${structuredOutput.status} toolCalling=${toolCalling.status}`,
    );
    return result;
  }

  /**
   * The one place that turns a reference into a provider.
   *
   * - A type (or its alias, `azure` is `azure_openai`): the default provider
   *   when it is of that type, else the oldest enabled one. Null when there is
   *   none: the caller falls back to the environment variables.
   * - An id: that provider. `ProviderNotAvailableException` when it is
   *   disabled or missing, never another one.
   */
  async resolveProvider(ref: ProviderRef): Promise<ResolvedProvider | null> {
    const now = Date.now();
    const byId = isProviderId(ref);
    const key = byId ? ref.toLowerCase() : (TYPE_ALIASES[ref] ?? ref);

    const known = byId ? { id: key, expiry: Infinity } : this.idByType.get(key);
    const cached = known && known.expiry > now ? this.providerCache.get(known.id) : undefined;
    if (cached && cached.expiry > now) return cached.provider;

    const record = byId
      ? await this.prisma.llmProvider.findFirst({ where: { id: key, enabled: true } })
      : await this.prisma.llmProvider.findFirst({
          where: { type: key, enabled: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
        });
    if (!record) {
      if (byId) throw new ProviderNotAvailableException();
      return null;
    }

    const config = await this.withOwnServerModel(record, this.decryptConfig(record.encryptedConfig));
    const provider = { id: record.id, type: record.type, name: record.name, config };
    const expiry = now + this.CACHE_TTL_MS;
    this.providerCache.set(record.id, { provider, expiry });
    if (!byId) this.idByType.set(key, { id: record.id, expiry });
    return provider;
  }

  /** The decrypted config of the provider a reference names, as `resolveProvider`. */
  async getDecryptedConfig(ref: ProviderRef): Promise<any | null> {
    return (await this.resolveProvider(ref))?.config ?? null;
  }

  /** A model by its id; null when it or its provider is off or gone. Cached. */
  async getModel(id: string): Promise<RegisteredModel | null> {
    const cached = this.modelCache.get(id);
    if (cached && cached.expiry > Date.now()) return cached.model;
    const row = await this.prisma.llmModel.findFirst({ where: { id, ...USABLE_MODEL }, select: MODEL_SELECT });
    if (!row) return null;
    const model = registeredModel(row);
    this.modelCache.set(id, { model, expiry: Date.now() + this.CACHE_TTL_MS });
    return model;
  }

  /** The default model, or null. Read each time, as the default provider is. */
  async getDefaultModel(): Promise<RegisteredModel | null> {
    const row = await this.prisma.llmModel.findFirst({ where: { isDefault: true, ...USABLE_MODEL }, select: MODEL_SELECT });
    return row && registeredModel(row);
  }

  /** The default model of the provider a reference names, else its first one that is on; null when there is neither. */
  async getProviderModel(ref: ProviderRef): Promise<RegisteredModel | null> {
    const provider = await this.resolveProvider(ref);
    if (!provider) return null;
    const row = await this.prisma.llmModel.findFirst({
      where: { providerId: provider.id, ...USABLE_MODEL },
      orderBy: [{ isDefault: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: MODEL_SELECT,
    });
    return row && registeredModel(row);
  }

  /**
   * Get all enabled providers for the public /llm/providers endpoint.
   * Returns the LLMProviderInfo shape used by the existing endpoint.
   */
  async getEnabledProviders() {
    const now = Date.now();

    if (this.providerListCache && this.providerListCache.expiry > now) {
      return this.providerListCache.data;
    }

    const records = await this.prisma.llmProvider.findMany({
      where: { enabled: true },
      orderBy: { createdAt: 'asc' },
    });

    const configs = await Promise.all(records.map((record) => this.withOwnServerModel(record, this.decryptConfig(record.encryptedConfig))));
    const data = records.map((record, i) => {
      const model =
        (configs[i] as any).model ||
        DEFAULT_MODELS[record.type as ProviderType] ||
        record.type;

      return {
        id: record.id,
        type: record.type,
        name: record.name,
        enabled: record.enabled,
        isDefault: record.isDefault,
        model,
      };
    });

    this.providerListCache = { data, expiry: now + this.CACHE_TTL_MS };

    return data;
  }

  /**
   * The last test of each enabled provider, by provider id. Read apart from
   * `getEnabledProviders`: its messages are for those who manage providers,
   * and its cache would show a test up to a minute late.
   */
  async getLastTests() {
    const records = await this.prisma.llmProvider.findMany({
      where: { enabled: true },
      select: { id: true, lastTestedAt: true, lastTestResult: true, lastTestMessage: true, lastTestChecks: true },
    });
    return new Map(
      records.map(({ id, lastTestedAt, lastTestResult, lastTestMessage, lastTestChecks }) => [
        id,
        { lastTestedAt, lastTestResult, lastTestMessage, lastTestChecks: lastTestChecks ?? null },
      ]),
    );
  }

  /**
   * Get the type of the default enabled provider.
   * Returns null if no default is set.
   */
  async getDefaultProviderType(): Promise<string | null> {
    const record = await this.prisma.llmProvider.findFirst({
      where: { isDefault: true, enabled: true },
      select: { type: true },
    });

    return record?.type ?? null;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * The config of an `openai_compatible` provider names no model: it gets the
   * default model of the provider, else its first enabled one, as `model`.
   * Never stored or returned.
   */
  private async withOwnServerModel(record: { id: string; type: string }, config: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (record.type !== 'openai_compatible') return config;
    const [first] = await this.prisma.llmModel.findMany({
      where: { providerId: record.id, enabled: true },
      orderBy: [{ isDefault: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 1,
      select: { model: true },
    });
    return first ? { ...config, model: first.model } : config;
  }

  /**
   * Decrypt an encrypted config string to a plain object.
   */
  private decryptConfig(encryptedConfig: string): Record<string, unknown> {
    return this.readConfig(encryptedConfig) ?? {};
  }

  /** The config, or null when it cannot be read (another encryption key). */
  readConfig(encryptedConfig: string): Record<string, unknown> | null {
    try {
      return JSON.parse(decrypt(encryptedConfig, this.encryptionKey));
    } catch (err) {
      this.logger.error('Failed to decrypt LLM provider config', err);
      return null;
    }
  }

  /**
   * Return a copy of the config with sensitive fields replaced by '********'.
   */
  private maskConfig(
    type: ProviderType,
    config: Record<string, unknown>,
  ): Record<string, unknown> {
    return maskSecrets(type, config);
  }

  /** Settles the default after a write and returns the written row as it is then. */
  private async withSettledDefault<T extends { id: string; isDefault: boolean }>(tx: Prisma.TransactionClient, record: T): Promise<T> {
    const defaultId = await settleDefault(tx, environmentFacts(this.configService));
    return defaultId ? { ...record, isDefault: record.id === defaultId } : record;
  }

  /**
   * Invalidate the in-memory caches.
   */
  invalidateCache(): void {
    this.providerCache.clear();
    this.idByType.clear();
    this.modelCache.clear();
    this.providerListCache = null;
  }

  /**
   * Map a Prisma record and masked config to the API response shape.
   */
  private mapProvider(record: any, maskedConfig: Record<string, unknown>) {
    const model =
      (maskedConfig as any).model ||
      DEFAULT_MODELS[record.type as ProviderType] ||
      record.type;

    return {
      id: record.id,
      type: record.type,
      name: record.name,
      enabled: record.enabled,
      isDefault: record.isDefault,
      config: maskedConfig,
      model,
      lastTestedAt: record.lastTestedAt,
      lastTestResult: record.lastTestResult,
      lastTestMessage: record.lastTestMessage,
      lastTestChecks: record.lastTestChecks ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}

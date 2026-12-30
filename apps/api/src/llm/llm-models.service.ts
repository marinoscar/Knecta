import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type LlmModel, type LlmProvider } from '@prisma/client';
import { startAiUsage } from '../ai-usage/ai-usage-context';
import { commitWithinBudget, transactionLimits } from '../common/request-budget';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { RateLimiter } from '../oauth/rate-limiter';
import { PrismaService } from '../prisma/prisma.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import type { CreateLlmModelDto, TestLlmModelDto, UpdateLlmModelDto } from './dto/llm-model.dto';
import { LlmProviderService } from './llm-provider.service';
import { LlmService } from './llm.service';
import { modelExists, modelIsDefault, modelNotTested, modelUsedBySteps, stepModelUnknown, tooManyTests } from './model-errors';
import { allChecksPassed, canonical, withoutEmptySteps, type TestSubject } from './model-test-proof';
import { registeredAnswerConfig, type ModelSteps } from './phase-request';
import { dataAgentConfigOf } from './model-upgrade.planner';
import { auditModel, lockProviders, makeDefault, MODEL_ORDER, outcomesOf } from './provider-models';
import {
  credentialRedactor,
  PROVIDER_CHECK_MAX_OUTPUT_TOKENS,
  PROVIDER_CHECK_TIMEOUT_MS,
  runProviderChecks,
  type ProviderTestChecks,
  type ProviderTestResult,
} from './provider-test';
import type { ModelPrices } from './registered-model-facts';
import type { ProviderType } from './types/provider-config.types';

type Tx = Prisma.TransactionClient;

const TX_LIMITS = { maxWait: 5_000, timeout: 10_000 };
const TESTS_PER_MINUTE = 10;

/** A test that ran, or the passed one a `testToken` stands for, with what it was run on. */
interface TestOutcome {
  result: Pick<ProviderTestResult, 'message' | 'checks'>;
  passed: boolean;
  testedFor: string;
  /** False for a token: that test was counted and audited when it ran. */
  ran: boolean;
}

/**
 * The registered models of the providers (#1390): add, change, test, switch,
 * delete, and the one default. Every write takes the lock of `provider-models.ts`
 * and decides on what it reads under it. A test runs before that, and counts
 * only when what is stored then is what was tested.
 */
@Injectable()
export class LlmModelsService {
  private readonly logger = new Logger(LlmModelsService.name);
  private readonly testLimiter = new RateLimiter('llm.model-test', TESTS_PER_MINUTE, 60_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: LlmProviderService,
    private readonly llm: LlmService,
    private readonly settings: SystemSettingsService,
  ) {}

  /** Every provider, as `GET :id` answers it, with its models. */
  async providersWithModels() {
    const [providers, configs, models] = await Promise.all([
      this.providers.list(),
      this.prisma.llmProvider.findMany({ select: { id: true, encryptedConfig: true } }),
      this.prisma.llmModel.findMany({ orderBy: MODEL_ORDER }),
    ]);
    const configOf = new Map(configs.map((row) => [row.id, this.providers.readConfig(row.encryptedConfig)]));
    return providers.map((provider) => ({
      ...provider,
      models: models.filter((m) => m.providerId === provider.id).map((m) => this.view(m, configOf.get(provider.id) ?? null)),
    }));
  }

  async list(providerId: string) {
    const { config } = await this.provider(this.prisma, providerId);
    const models = await this.prisma.llmModel.findMany({ where: { providerId }, orderBy: MODEL_ORDER });
    return models.map((model) => this.view(model, config));
  }

  /** What a person may choose. Until access per person exists, only those who manage providers get more than the default. */
  async available(managesProviders: boolean) {
    const models = await this.prisma.llmModel.findMany({
      where: { enabled: true, provider: { enabled: true }, ...(managesProviders ? {} : { isDefault: true }) },
      orderBy: [{ provider: { createdAt: 'asc' } }, { providerId: 'asc' }, ...MODEL_ORDER],
      select: { id: true, name: true, description: true, isDefault: true, provider: { select: { id: true, name: true } } },
    });
    return models.map(({ id, name, description, provider, isDefault }) => ({
      id,
      name,
      description,
      provider: { id: provider.id, name: provider.name },
      isDefault,
    }));
  }

  async create(providerId: string, dto: CreateLlmModelDto, userId: string) {
    const steps = withoutEmptySteps(dto.steps);
    const { provider, config } = await this.provider(this.prisma, providerId);
    // Before a test that costs tokens; decided again under the lock
    await this.refuseNew(this.prisma, provider, dto.model, steps);
    const test = await this.testFor(provider, config, dto.model, steps, dto, userId);

    const { model, config: current } = await this.write(async (tx) => {
      const now = await this.provider(tx, providerId);
      await this.refuseNew(tx, now.provider, dto.model, steps);
      const isTested = !!test?.passed && this.hashOf(now, dto.model, steps) === test.testedFor;
      const defaultModel = await tx.llmModel.findFirst({ where: { isDefault: true }, select: { id: true } });
      const becomesDefault = isTested && now.provider.enabled && !defaultModel;
      const last = await tx.llmModel.aggregate({ where: { providerId }, _max: { position: true } });
      const created = await tx.llmModel.create({
        data: {
          providerId,
          model: dto.model,
          name: dto.name,
          description: dto.description || null,
          enabled: becomesDefault,
          steps: json(steps),
          contextWindow: dto.contextWindow ?? null,
          prices: json(dto.prices ?? null),
          position: (last._max.position ?? -1) + 1,
          ...(test ? resultColumns(test) : {}),
          createdByUserId: userId,
          updatedByUserId: userId,
        },
      });
      await auditModel(tx, userId, 'created', created, { enabled: becomesDefault });
      if (test?.ran) await auditModel(tx, userId, 'tested', created, outcomesOf(test.result.checks));
      if (becomesDefault) await makeDefault(tx, created, userId);
      return { model: { ...created, isDefault: becomesDefault }, config: now.config };
    });
    return this.view(model, current);
  }

  async update(providerId: string, modelId: string, dto: UpdateLlmModelDto, userId: string) {
    const before = await this.provider(this.prisma, providerId);
    const existing = await this.model(this.prisma, providerId, modelId);
    await this.refuseSteps(this.prisma, before.provider, existing.model, dto.steps, existing.steps);
    const test = await this.testFor(before.provider, before.config, existing.model, stepsAfter(existing, dto), dto, userId);

    const { model, config: current } = await this.write(async (tx) => {
      const now = await this.provider(tx, providerId);
      const stored = await this.model(tx, providerId, modelId);
      const steps = stepsAfter(stored, dto);
      await this.refuseSteps(tx, now.provider, stored.model, dto.steps, stored.steps);

      const hash = this.hashOf(now, stored.model, steps);
      const isTested = test ? test.passed && test.testedFor === hash : allChecksPassed(stored.lastTestChecks) && stored.testedFor === hash;
      const switchedOn = dto.enabled === true && !stored.enabled;
      const switchedOff = dto.enabled === false && stored.enabled;
      if (switchedOn && !isTested) throw modelNotTested(undefined, test?.ran ? test.result.checks : undefined);
      if (switchedOff && stored.isDefault) throw modelIsDefault();

      const fields = changedFields(stored, dto, steps);
      if (fields.length === 0 && !switchedOn && !switchedOff && !test) return { model: stored, config: now.config };

      const updated = await tx.llmModel.update({
        where: { id: modelId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description || null } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
          ...(dto.steps !== undefined ? { steps: json(steps) } : {}),
          ...(dto.contextWindow !== undefined ? { contextWindow: dto.contextWindow } : {}),
          ...(dto.prices !== undefined ? { prices: json(dto.prices) } : {}),
          ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
          ...(test ? resultColumns(test) : {}),
          updatedByUserId: userId,
        },
      });
      if (fields.length > 0) await auditModel(tx, userId, 'updated', updated, { fields });
      if (test?.ran) await auditModel(tx, userId, 'tested', updated, outcomesOf(test.result.checks));
      if (switchedOn) await auditModel(tx, userId, 'enabled', updated);
      if (switchedOff) await auditModel(tx, userId, 'disabled', updated);
      const becomesDefault =
        switchedOn && now.provider.enabled && !(await tx.llmModel.findFirst({ where: { isDefault: true }, select: { id: true } }));
      if (becomesDefault) await makeDefault(tx, updated, userId);
      return { model: { ...updated, isDefault: updated.isDefault || becomesDefault }, config: now.config };
    });
    return this.view(model, current);
  }

  async remove(providerId: string, modelId: string, userId: string): Promise<void> {
    await this.write(async (tx) => {
      const stored = await this.model(tx, providerId, modelId);
      if (stored.isDefault) throw modelIsDefault();
      const others = await tx.llmModel.findMany({
        where: { providerId, id: { not: modelId } },
        orderBy: MODEL_ORDER,
        select: { id: true, name: true, steps: true },
      });
      const users = others.filter((other) => namesIn(other.steps).has(stored.model));
      if (users.length > 0) throw modelUsedBySteps(users.map(({ id, name }) => ({ id, name })));
      await tx.llmModel.delete({ where: { id: modelId } });
      await auditModel(tx, userId, 'deleted', stored);
    });
  }

  async setDefault(modelId: string, userId: string) {
    const { model, config } = await this.write(async (tx) => {
      const stored = await tx.llmModel.findUnique({ where: { id: modelId } });
      if (!stored) throw new NotFoundException('Model not found');
      const now = await this.provider(tx, stored.providerId);
      // An upgraded default nobody tested stays the default
      if (!stored.isDefault) {
        if (!stored.enabled) throw modelNotTested('The model is off. Only a model that is on and passed its test can be the default.');
        if (!now.provider.enabled) throw modelNotTested('The provider of this model is off. Switch it on first.');
        if (!this.isTested(stored, now.config)) throw modelNotTested();
        await makeDefault(tx, stored, userId);
      }
      return { model: { ...stored, isDefault: true }, config: now.config };
    });
    return this.view(model, config);
  }

  /** Tests a stored model as it is and stores the result. */
  async test(providerId: string, modelId: string, userId: string): Promise<ProviderTestResult> {
    const { provider, config } = await this.provider(this.prisma, providerId);
    const stored = await this.model(this.prisma, providerId, modelId);
    const steps = withoutEmptySteps(stored.steps as ModelSteps | null);
    const test = await this.runModelTest(provider, config, stored.model, steps, userId);
    await this.write(async (tx) => {
      await this.model(tx, providerId, modelId);
      const updated = await tx.llmModel.update({ where: { id: modelId }, data: resultColumns(test) });
      await auditModel(tx, userId, 'tested', updated, outcomesOf(test.result.checks));
    });
    return test.result;
  }

  /** Tests a name and steps that are not saved. Stores nothing; a pass comes with a proof to save it with. */
  async testUnsaved(providerId: string, dto: TestLlmModelDto, userId: string): Promise<ProviderTestResult & { testToken?: string }> {
    const { provider, config } = await this.provider(this.prisma, providerId);
    const steps = withoutEmptySteps(dto.steps);
    // Of the registered model with this name, when one is being edited: a name from the upgrade may stay in its steps
    const saved = await this.prisma.llmModel.findFirst({ where: { providerId, model: dto.model }, select: { steps: true } });
    await this.refuseSteps(this.prisma, provider, dto.model, steps, saved?.steps ?? null);
    const test = await this.runModelTest(provider, config, dto.model, steps, userId);
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'llm_model.tested',
        targetType: 'llm_provider',
        targetId: providerId,
        meta: { saved: false, ...outcomesOf(test.result.checks) },
      },
    });
    const subject = config && { providerId, config, model: dto.model, steps };
    return { ...test.result, ...(test.passed && subject ? { testToken: this.providers.testProof.issueToken(subject) } : {}) };
  }

  // ---------------------------------------------------------------------------

  /** One write of models: under the lock, within the budget of the request, and followed by empty caches. */
  private async write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const result = await commitWithinBudget(() =>
      this.prisma.$transaction(async (tx) => {
        await lockProviders(tx);
        return work(tx);
      }, transactionLimits(TX_LIMITS)),
    );
    this.providers.invalidateCache();
    return result;
  }

  private async provider(db: Tx, id: string): Promise<{ provider: LlmProvider; config: Record<string, unknown> | null }> {
    const provider = await db.llmProvider.findUnique({ where: { id } });
    if (!provider) throw new NotFoundException(`LLM provider with ID ${id} not found`);
    return { provider, config: this.providers.readConfig(provider.encryptedConfig) };
  }

  private async model(db: Tx, providerId: string, id: string): Promise<LlmModel> {
    const model = await db.llmModel.findFirst({ where: { id, providerId } });
    if (!model) throw new NotFoundException('Model not found');
    return model;
  }

  private async refuseNew(db: Tx, provider: LlmProvider, model: string, steps: ModelSteps | null): Promise<void> {
    if (await db.llmModel.findFirst({ where: { providerId: provider.id, model }, select: { id: true } })) throw modelExists();
    await this.refuseSteps(db, provider, model, steps, null);
  }

  /** A step names a registered model of the same provider. A name that is stored on the row already, from the upgrade, may stay. */
  private async refuseSteps(
    db: Tx,
    provider: LlmProvider,
    model: string,
    steps: ModelSteps | null | undefined,
    stored: Prisma.JsonValue,
  ): Promise<void> {
    refuseLookupModel(provider, steps);
    const kept = namesIn(stored);
    const named = Object.entries(steps ?? {}).flatMap(([step, entry]) =>
      entry?.model && entry.model !== model && !kept.has(entry.model) ? [{ step, model: entry.model }] : [],
    );
    if (named.length === 0) return;
    const registered = await db.llmModel.findMany({
      where: { providerId: provider.id, model: { in: named.map((entry) => entry.model) } },
      select: { model: true },
    });
    const unknown = named.filter((entry) => !registered.some((row) => row.model === entry.model));
    if (unknown.length > 0) throw stepModelUnknown(unknown);
  }

  /** The test a request brings: the passed one of its token, else one that runs now when it asks for it. */
  private async testFor(
    provider: LlmProvider,
    config: Record<string, unknown> | null,
    model: string,
    steps: ModelSteps | null,
    asked: { testToken?: string; test?: boolean },
    userId: string,
  ): Promise<TestOutcome | null> {
    const subject = config && { providerId: provider.id, config, model, steps };
    if (asked.testToken && subject && this.providers.testProof.verifyToken(asked.testToken, subject)) {
      const passed = { status: 'passed' } as const;
      return {
        result: { message: 'Connection successful', checks: { connection: passed, structuredOutput: passed, toolCalling: passed } },
        passed: true,
        testedFor: this.providers.testProof.hashOf(subject),
        ran: false,
      };
    }
    return asked.test ? this.runModelTest(provider, config, model, steps, userId) : null;
  }

  /** Counts one model test of the user; 429 `RATE_LIMITED` over the limit. */
  private async assertMayTest(userId: string): Promise<void> {
    const limit = await this.testLimiter.hit(userId);
    if (!limit.allowed) throw tooManyTests(limit.retryAfterSeconds);
  }

  /** The three checks with this model and these steps, whatever the provider's config names. */
  private async runModelTest(
    { id, type }: LlmProvider,
    stored: Record<string, unknown> | null,
    model: string,
    steps: ModelSteps | null,
    userId: string,
  ): Promise<TestOutcome & { result: ProviderTestResult }> {
    if (!stored) throw new BadRequestException('The configuration of this provider cannot be read. Save it again, then test.');
    await this.assertMayTest(userId);

    const settings = await this.settings.getSettings();
    const client = {
      timeoutMs: PROVIDER_CHECK_TIMEOUT_MS,
      maxOutputTokens: PROVIDER_CHECK_MAX_OUTPUT_TOKENS,
      reasoningSummary: resolveDataAgentSettings(settings.dataAgent).activity.reasoningSummary.enabled,
    };
    // The configuration an answer on this model runs with, so the test sends its requests
    const typeConfig = dataAgentConfigOf(settings.agentConfigs?.dataAgent, type as ProviderType);
    const answer = registeredAnswerConfig(type, model, steps, typeConfig);
    const named = { model: answer.model, deployment: answer.deployment };
    const result = await startAiUsage({ userId, feature: 'provider_test', sourceType: 'llm_provider', sourceId: id }, () =>
      runProviderChecks(
        this.llm.getProviderTestModels(type, stored, answer, client, named),
        credentialRedactor(type as ProviderType, stored),
      ),
    );
    this.logger.log(`Model of LLM provider ${id} tested: ${Object.entries(outcomesOf(result.checks)).map((entry) => entry.join('=')).join(' ')}`);
    return {
      result,
      passed: allChecksPassed(result.checks),
      testedFor: this.providers.testProof.hashOf({ providerId: id, config: stored, model, steps }),
      ran: true,
    };
  }

  private hashOf(now: { provider: LlmProvider; config: Record<string, unknown> | null }, model: string, steps: ModelSteps | null): string | null {
    return now.config && this.providers.testProof.hashOf({ providerId: now.provider.id, config: now.config, model, steps });
  }

  private isTested(model: LlmModel, config: Record<string, unknown> | null): boolean {
    return !!config && this.providers.testProof.holds(model, subjectOf(model, config));
  }

  private view(model: LlmModel, config: Record<string, unknown> | null) {
    return {
      id: model.id,
      providerId: model.providerId,
      model: model.model,
      name: model.name,
      description: model.description,
      enabled: model.enabled,
      isDefault: model.isDefault,
      steps: withoutEmptySteps(model.steps as ModelSteps | null),
      position: model.position,
      contextWindow: model.contextWindow ?? null,
      prices: (model.prices ?? null) as ModelPrices | null,
      lastTestedAt: model.lastTestedAt,
      lastTestResult: model.lastTestResult,
      lastTestMessage: model.lastTestMessage,
      lastTestChecks: (model.lastTestChecks ?? null) as ProviderTestChecks | null,
      needsTest: !this.isTested(model, config),
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    };
  }
}

const json = (value: object | null) => (value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue));

const stepsAfter = (stored: LlmModel, dto: UpdateLlmModelDto): ModelSteps | null =>
  withoutEmptySteps(dto.steps === undefined ? (stored.steps as ModelSteps | null) : dto.steps);

const subjectOf = (model: LlmModel, config: Record<string, unknown>): TestSubject => ({
  providerId: model.providerId,
  config,
  model: model.model,
  steps: model.steps as ModelSteps | null,
});

/** The names of models that step settings hold. */
const namesIn = (steps: Prisma.JsonValue): Set<string> =>
  new Set(Object.values((steps ?? {}) as ModelSteps).flatMap((step) => (step?.model ? [step.model] : [])));

const resultColumns = ({ result, passed, testedFor }: TestOutcome) => ({
  lastTestedAt: new Date(),
  lastTestResult: passed,
  lastTestMessage: messageOf(result, passed),
  lastTestChecks: result.checks as unknown as Prisma.InputJsonValue,
  testedFor: passed ? testedFor : null,
});

/** The connection alone may work: the stored message then says which other check did not pass. */
function messageOf({ message, checks }: TestOutcome['result'], passed: boolean): string {
  if (passed || checks.connection.status !== 'passed') return message;
  const failed = checks.structuredOutput.status !== 'passed' ? checks.structuredOutput : checks.toolCalling;
  return failed.message ?? 'A check did not pass.';
}

/** The fields of a request that differ from what is stored, by name. */
function changedFields(stored: LlmModel, dto: UpdateLlmModelDto, steps: ModelSteps | null): string[] {
  const differs: Array<[string, boolean]> = [
    ['name', dto.name !== undefined && dto.name !== stored.name],
    ['description', dto.description !== undefined && (dto.description || null) !== stored.description],
    ['position', dto.position !== undefined && dto.position !== stored.position],
    ['steps', canonical(steps) !== canonical(withoutEmptySteps(stored.steps as ModelSteps | null))],
    ['contextWindow', dto.contextWindow !== undefined && dto.contextWindow !== stored.contextWindow],
    ['prices', dto.prices !== undefined && canonical(dto.prices) !== canonical(stored.prices)],
  ];
  return differs.filter(([, changed]) => changed).map(([field]) => field);
}

/** `lookupModel` names the model behind an Azure OpenAI deployment; no other type has one. */
function refuseLookupModel({ type }: LlmProvider, steps: ModelSteps | null | undefined): void {
  if (type !== 'azure_openai' && Object.values(steps ?? {}).some((step) => step?.lookupModel)) {
    throw new BadRequestException('`lookupModel` of a step is for Azure OpenAI only.');
  }
}

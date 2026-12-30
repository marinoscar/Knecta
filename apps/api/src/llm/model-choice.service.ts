import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataChat, Prisma } from '@prisma/client';
import type { PersonActor } from '../access/access-actor';
import { PrismaService } from '../prisma/prisma.service';
import { environmentFacts, environmentProviders } from './environment-providers';
import { ModelAccessService, type UsableModel } from './model-access.service';
import { isProviderId, type ProviderRef } from './provider-ref';
import { TYPE_ALIASES } from './types/provider-config.types';

/** A model the choice would have taken is no longer there for this person. Display names, `from` as it was then. */
export interface ModelNotice {
  code: 'model_unavailable';
  from: string;
  to: string;
}

/** The model one question runs on. */
export interface ModelChoice {
  /** Null when no registered model answers: the environment variables, or a provider that waits for its upgrade. */
  model: { id: string; name: string } | null;
  /** With `model` null: the provider that answers, or null for the default one. */
  ref: ProviderRef | null;
  notice?: ModelNotice;
  /** What `notice` is about, for `noteDefault`; never stored or returned. */
  lost?: LostModel;
}

/** What a choice skipped. */
export interface LostModel {
  /** Null when it is gone. */
  id: string | null;
  name: string;
  /** The `defaultProvider` of the person that stood for it. */
  defaultProvider?: string;
}

/** `data_chat_messages.model_choice`. */
export interface StoredModelChoice {
  id: string | null;
  name: string | null;
  notice?: ModelNotice;
}

/** What the choice reads of a chat. */
export type ChatModelState = Pick<DataChat, 'id' | 'llmModelId' | 'lastModelName' | 'llmProvider'>;

/** What `ask_question` was given as `model`. The names are those the person may use. */
export type NamedModel = { id: string } | { problem: 'ambiguous' | 'unknown'; names: string[] };

/** The question names a model this person cannot use. The same for an unknown id, so nobody learns that a model exists. */
export class ModelNotAvailableException extends ForbiddenException {
  constructor() {
    super({ code: 'MODEL_NOT_AVAILABLE', message: 'This model is not available to you. Choose another one.' });
  }
}

/** One step of the order: a model, a provider without a registered model, or the name of what is gone. */
type Candidate = { model: UsableModel } | { ref: ProviderRef; name: string } | { lost: LostModel };

/** For something that is gone and whose name was never stored. */
const EARLIER_MODEL = 'The earlier model';

/**
 * Which model a question runs on (#1393). The only place that decides it, for
 * the web, a personal access token and MCP alike:
 * 1. the model the question names, else refused;
 * 2. the last model of the chat;
 * 3. the person's default;
 * 4. the platform's default.
 * In 2 to 4 one the person can no longer use is skipped, with a notice.
 *
 * Everything is read from the database at every call (`ModelAccessService`),
 * so a change made on another server counts at once. A provider stored before
 * models could be chosen (`data_chats.llm_provider`, `defaultProvider`) is
 * read as the first model of that provider here, at every question: a server of
 * the version before can still write one, and its models may not exist yet.
 * The loss of a person's default is reported by one question (`noteDefault`).
 * Benchmarks name their own model and are not decided here.
 */
@Injectable()
export class ModelChoiceService {
  private readonly logger = new Logger(ModelChoiceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ModelAccessService,
    private readonly config: ConfigService,
  ) {}

  async decide(person: PersonActor, { modelId, chat }: { modelId?: string; chat?: ChatModelState } = {}): Promise<ModelChoice> {
    const usable = await this.access.usableModels(person);
    if (modelId) {
      const model = usable.find(({ id }) => id === modelId.toLowerCase());
      if (!model) throw new ModelNotAvailableException();
      return choiceOf(model);
    }

    let lost: LostModel | undefined;
    for (const step of [async () => chat && this.ofChat(chat, usable), () => this.ofPerson(person.id, usable)]) {
      const found = await step();
      if (!found) continue;
      if (!('lost' in found)) return withNotice(found, lost);
      lost ??= found.lost;
    }
    const byDefault = usable.find(({ isDefault }) => isDefault);
    return withNotice(byDefault ? { model: byDefault } : { ref: null, name: this.environmentModelName() }, lost);
  }

  /**
   * The choice of an answer that is about to start: the stored one, when the
   * person can still use it. Else decided again without the chat, whose last
   * model it is, with a notice.
   */
  async confirm(person: PersonActor, chat: ChatModelState, stored: StoredModelChoice | null): Promise<ModelChoice> {
    // Nothing registered then, or a question a server of the version before took
    if (!stored?.id) {
      const now = await this.decide(person, { chat });
      // The chat forgot the lost model when the question was stored; the notice did not
      return stored?.notice && !now.notice ? { ...now, notice: { ...stored.notice, to: now.model?.name ?? stored.notice.to } } : now;
    }
    const { id, notice } = stored;
    const name = stored.name ?? EARLIER_MODEL;
    if (await this.access.mayUseModel(person, id)) return { model: { id, name }, ref: null, ...(notice ? { notice } : {}) };
    const next = await this.decide(person);
    const to = next.model?.name ?? next.notice?.to ?? this.environmentModelName();
    return { ...next, notice: { code: 'model_unavailable', from: name, to }, lost: { id, name } };
  }

  /**
   * After a question was stored with `choice`. A person's default whose loss it
   * reported keeps its id and gives up its name: that means "reported", and
   * later questions skip it silently. The name comes back with the first
   * question that runs on the model again, so the next loss is reported too.
   * Never fails the question: at worst the notice shows twice, as it can with
   * two questions at once.
   */
  async noteDefault(userId: string, { model, lost }: ModelChoice): Promise<void> {
    try {
      if (model) {
        await this.prisma.userSettings.updateMany({
          where: { userId, defaultModelId: model.id, defaultModelName: null },
          data: { defaultModelName: model.name },
        });
      }
      if (lost?.defaultProvider) await this.replaceDefaultProvider(userId, lost.defaultProvider, lost.id);
      else if (lost) {
        // Deleted: the name is all there is, and then nothing is left
        const deleted = { defaultModelId: null, defaultModelName: lost.name };
        await this.prisma.userSettings.updateMany({
          where: { userId, OR: [...(lost.id ? [{ defaultModelId: lost.id }] : []), deleted] },
          data: { defaultModelName: null },
        });
      }
    } catch (error) {
      this.logger.warn(`The default model of user ${userId} could not be updated (${error instanceof Error ? error.name : 'Error'})`);
    }
  }

  /**
   * A lost `defaultProvider` becomes the id of the model it stood for, as a
   * loss that is reported. A server of the version before then sees a person
   * without a default. `version` keeps a change of the settings made since:
   * every write of them raises it, this one does not.
   */
  private async replaceDefaultProvider(userId: string, ref: string, modelId: string | null): Promise<void> {
    const row = await this.prisma.userSettings.findUnique({ where: { userId }, select: { value: true, version: true } });
    if (!row || legacyDefault(row.value) !== ref) return;
    const { defaultProvider: _reported, ...value } = row.value as Prisma.JsonObject;
    await this.prisma.userSettings.updateMany({
      where: { userId, version: row.version },
      data: { value: value as Prisma.InputJsonObject, defaultModelId: modelId, defaultModelName: null },
    });
  }

  /** The person's default as the settings show it: the stored id, or the model an earlier `defaultProvider` stands for. */
  async defaultModelIdOf(person: PersonActor, settings: { value: unknown; defaultModelId: string | null }): Promise<string | null> {
    const ref = legacyDefault(settings.value);
    if (!ref) return settings.defaultModelId ?? null;
    const found = await this.ofProvider(ref, await this.access.usableModels(person));
    return 'model' in found ? found.model.id : null;
  }

  /** The model a person may use, for storing it as their default; null when they may not. */
  async usableModel(person: PersonActor, id: string): Promise<{ id: string; name: string } | null> {
    return (await this.access.usableModels(person)).find((model) => model.id === id.toLowerCase()) ?? null;
  }

  /** A model by its id, its display name, or `name (provider)`. Two that match are never decided by a guess. */
  async named(person: PersonActor, text: string): Promise<NamedModel> {
    const usable = await this.access.usableModels(person);
    const wanted = text.trim();
    const byId = usable.find(({ id }) => id === wanted.toLowerCase());
    if (byId) return { id: byId.id };
    const same = (a: string, b: string) => a === b;
    const sameLetters = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    for (const equal of [same, sameLetters]) {
      const found = usable.filter((model) => equal(model.name, wanted) || equal(withProvider(model), wanted));
      if (found.length === 1) return { id: found[0].id };
      if (found.length > 1) return { problem: 'ambiguous', names: found.map((model) => labelAmong(model, found, withProvider(model))) };
    }
    return { problem: 'unknown', names: usable.map((model) => labelAmong(model, usable, model.name)) };
  }

  /** The last model of the chat; undefined when it has none. */
  private async ofChat(chat: ChatModelState, usable: UsableModel[]): Promise<Candidate | undefined> {
    const last = usable.find(({ id }) => id === chat.llmModelId);
    if (last) return { model: last };
    if (chat.llmModelId || chat.lastModelName) return { lost: { id: chat.llmModelId, name: chat.lastModelName ?? EARLIER_MODEL } };
    return chat.llmProvider ? this.ofProvider(chat.llmProvider, usable, chat.id) : undefined;
  }

  private async ofPerson(userId: string, usable: UsableModel[]): Promise<Candidate | undefined> {
    const settings = await this.prisma.userSettings.findUnique({
      where: { userId },
      select: { value: true, defaultModelId: true, defaultModelName: true },
    });
    if (!settings) return undefined;
    const ref = legacyDefault(settings.value);
    if (ref) {
      const found = await this.ofProvider(ref, usable);
      return 'lost' in found ? { lost: { ...found.lost, defaultProvider: ref } } : found;
    }
    const model = usable.find(({ id }) => id === settings.defaultModelId);
    if (model) return { model };
    // An id without a name: a question reported this loss already (`noteDefault`)
    return settings.defaultModelName ? { lost: { id: settings.defaultModelId, name: settings.defaultModelName } } : undefined;
  }

  /**
   * A provider stored before #1393, by id or by type: its oldest model the
   * person can use, which is the one the upgrade made from it. Without any
   * model the provider answers itself, as before, when it still waits for the
   * upgrade or no model is registered as the default.
   */
  private async ofProvider(ref: ProviderRef, usable: UsableModel[], chatId?: string): Promise<Candidate> {
    const named: Prisma.LlmProviderWhereInput = isProviderId(ref) ? { id: ref.toLowerCase() } : { type: TYPE_ALIASES[ref] ?? ref };
    const providers = await this.prisma.llmProvider.findMany({
      where: named,
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        name: true,
        enabled: true,
        modelsUpgradePending: true,
        models: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, enabled: true } },
      },
    });
    const on = providers.filter(({ enabled }) => enabled);
    const models = on.flatMap((provider) => provider.models.filter(({ enabled }) => enabled));
    const model = models.flatMap(({ id }) => usable.find((m) => m.id === id) ?? [])[0];
    if (model) return { model };

    const nothingRegistered = !usable.some(({ isDefault }) => isDefault);
    // An id never falls back to the environment (`ProviderNotAvailableException`)
    const answersItself = on.length > 0 ? nothingRegistered || on[0].modelsUpgradePending : nothingRegistered && this.inEnvironment(ref);
    if (models.length === 0 && answersItself) return { ref, name: on[0]?.name ?? this.environmentModelName(ref) };
    const name = (chatId && (await this.lastAnswerModelName(chatId))) || providers[0]?.name || EARLIER_MODEL;
    const all = providers.flatMap((provider) => provider.models);
    return { lost: { id: (all.find(({ enabled }) => enabled) ?? all[0])?.id ?? null, name } };
  }

  /** The name the last answer of a chat recorded (#1388). */
  private async lastAnswerModelName(chatId: string): Promise<string | null> {
    const last = await this.prisma.dataChatMessage.findFirst({
      where: { chatId, role: 'assistant' },
      orderBy: { createdAt: 'desc' },
      select: { metadata: true },
    });
    const name = (last?.metadata as { answerModel?: { name?: unknown } } | null)?.answerModel?.name;
    return typeof name === 'string' && name ? name : null;
  }

  /** Whether the environment has a key for this type. An id never means the environment. */
  private inEnvironment(ref: ProviderRef): boolean {
    return !isProviderId(ref) && environmentFacts(this.config).usableTypes.includes(TYPE_ALIASES[ref] ?? ref);
  }

  private environmentModelName(ref?: ProviderRef): string {
    const type = ref ? (TYPE_ALIASES[ref] ?? ref) : environmentFacts(this.config).fallbackType;
    const provider = environmentProviders(this.config).find(({ name }) => (TYPE_ALIASES[name] ?? name) === type);
    return provider?.model ?? 'The default model';
  }
}

const choiceOf = ({ id, name }: UsableModel): ModelChoice => ({ model: { id, name }, ref: null });

function withNotice(found: { model: UsableModel } | { ref: ProviderRef | null; name: string }, lost: LostModel | undefined): ModelChoice {
  const choice: ModelChoice = 'model' in found ? choiceOf(found.model) : { model: null, ref: found.ref };
  if (lost === undefined) return choice;
  return { ...choice, notice: { code: 'model_unavailable', from: lost.name, to: 'model' in found ? found.model.name : found.name }, lost };
}

/** `defaultProvider` of the stored settings. Newer than the model beside it: choosing a model takes it out. */
function legacyDefault(value: unknown): string | null {
  const ref = (value as { defaultProvider?: unknown } | null)?.defaultProvider;
  return typeof ref === 'string' && ref ? ref : null;
}

const withProvider = ({ name, provider }: UsableModel): string => `${name} (${provider.name})`;

/** The name, with as much beside it as it takes to tell the model from the others. */
function labelAmong(model: UsableModel, others: UsableModel[], label: string): string {
  const shared = (text: (m: UsableModel) => string) =>
    others.filter((other) => text(other).toLowerCase() === text(model).toLowerCase()).length > 1;
  if (shared(withProvider)) return `${withProvider(model)} [${model.id}]`;
  return shared(({ name }) => name) ? withProvider(model) : label;
}

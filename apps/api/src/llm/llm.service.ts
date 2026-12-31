import { Injectable, BadRequestException, HttpException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { AiUsageCallbackHandler } from '../ai-usage/ai-usage-callback';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { LlmProviderService, type RegisteredModel } from './llm-provider.service';
import {
  TYPE_ALIASES,
  DEFAULT_MODELS,
  PROVIDER_DISPLAY_NAMES,
  ProviderType,
  DatabricksProviderConfig,
} from './types/provider-config.types';
import {
  azureResponsesFields,
  createOpenAiChatModel,
  MaxCompletionTokensCompletions,
  type ToolCallingMode,
} from './openai-chat-factory';
import { AZURE_V1_ADVICE, azureV1Fields, isAzureV1Unanswered } from './azure-v1';
import { anthropicLimitFields, outputTokenLimit } from './output-limit';
import { credentialsOf, rememberCredentials } from './credential-redaction';
import type { ProviderTestModels } from './provider-test';
import { environmentProviders } from './environment-providers';
import {
  configuredModelName,
  deploymentLookupName,
  DATA_AGENT_PHASE_RULES,
  phaseDeployment,
  phaseModelOverride,
  resolvePhaseRequest,
  SEMANTIC_MODEL_PHASE_RULES,
  type PhaseRules,
} from './phase-request';
import { createOwnServerChatModel } from './own-server/chat-model';
import { STRUCTURED_OUTPUT_WAYS, type OpenAICompatibleProviderConfig } from './own-server/config';
import { listServerModels } from './own-server/request';
import type { ModelNotice } from './model-choice.service';
import type { PinnedModel, PinnedProvider } from './pinned-model';
import { isProviderId, type ProviderRef } from './provider-ref';
import type { PriceOverride } from './pricing';
import type { LlmSettings } from '../common/schemas/settings.schema';
import { statedWindowOf, type RegisteredModelFacts } from './registered-model-facts';
import {
  ModelStepConfig,
  DATA_AGENT_PHASES,
  DataAgentModelPhase,
  SEMANTIC_MODEL_PHASES,
  SemanticModelPhase,
} from '../common/types/agent-phases';

export interface LLMProviderInfo {
  id?: string;
  name: string;
  type?: string;
  enabled: boolean;
  model: string;
  isDefault: boolean;
}

export interface LlmModelConfig {
  temperature?: number;
  model?: string;
  /** Azure OpenAI only: the name for lookups and records, when a step has one (`ModelStepConfig.lookupModel`). */
  lookupModel?: string;
  /**
   * Azure OpenAI only: the deployment of a registered model (#1388). The one
   * field that changes the address: `model` names a model to look up, as
   * semantic model generation uses it, and never a deployment. Set by
   * `registeredAnswerConfig` only.
   */
  deployment?: string;
  reasoningLevel?: string;
  /**
   * Set by the phase resolver when `reasoningLevel` came from the code
   * defaults rather than an admin setting. A model the capability table does
   * not know then gets no effort (an explicit admin value is still sent).
   */
  effortIsDefault?: boolean;
  /** The settings of the provider when the benchmark of this run started (#1395): used in place of those it has now. */
  pinned?: PinnedProvider;
  /**
   * Per-phase overrides (Data Agent DA2.9, semantic model SMQ.3). Read by the
   * phase methods only; each agent's settings schema limits the phase names.
   */
  phases?: Partial<Record<string, PhaseModelConfig>>;
}

/** One phase of a configuration as a run reads it. */
export interface PhaseModelConfig extends ModelStepConfig {
  /** See `LlmModelConfig.deployment`. */
  deployment?: string;
}

/**
 * What one Data Agent answer runs on (#1388), passed as one value from the
 * question to the model calls. `id` tells the two kinds apart: a registered
 * model has one; the environment's provider and a benchmark arm that names
 * provider and model itself have none. Made in
 * `data-agent/agent/answer-model.ts` only.
 */
export interface AnswerModel {
  /** `llm_models.id`, or null. */
  id: string | null;
  /** Shown to people. */
  name: string;
  /** `type` goes into traces, usage and diagnostics; `name` is shown to people. */
  provider: { type: string; name: string };
  /** What the methods of this service take as provider: the id of a registered model's provider. */
  ref: ProviderRef | undefined;
  /** Model name and settings per phase, for the same methods. */
  config: LlmModelConfig | undefined;
  /** A benchmark arm on a registered model (#1395): the price overrides of the whole run, as when it started. */
  priceOverrides?: readonly PriceOverride[];
  /** It took the place of a model the person can no longer use (#1393). */
  notice?: ModelNotice;
}

/**
 * Request options of the provider clients built for one caller (DA5.1).
 * Absent: the client is built as before (`llm.maxRetries`, no time limit, no
 * output limit, no reasoning summary).
 */
export interface ChatClientOptions {
  /** Retries of the provider client; the Data Agent sets 0 and retries in its tracer (visible retries). */
  maxRetries?: number;
  /** Request time limit in ms (`dataAgent.llm.callTimeoutSeconds`); 0 or absent = none. */
  timeoutMs?: number;
  /**
   * Most output tokens of one call, reasoning tokens included
   * (`dataAgent.llm.maxOutputTokens`, `semanticModel.llm.maxOutputTokens`;
   * DA6.1); 0 or absent = none. `getChatModel` lowers it to what the model
   * allows (`outputTokenLimit`), a quarter of a stated window included.
   */
  maxOutputTokens?: number;
  /**
   * `dataAgent.activity.reasoningSummary.enabled`: ask for the provider's
   * reasoning summary where the model offers one (OpenAI reasoning models:
   * `reasoning.summary: "auto"`, which uses the Responses API; Anthropic with
   * thinking on: `thinking.display: "summarized"`). Azure OpenAI, Snowflake
   * Cortex and Databricks: not requested.
   */
  reasoningSummary?: boolean;
  /**
   * #848: the client is for function tools. OpenAI and Azure OpenAI only
   * (`openai-chat-factory.ts`); the other providers are built as without it.
   * Set by `getToolCallingModel`.
   */
  toolCalling?: ToolCallingMode;
  /**
   * Whether OpenAI (#1562) or Azure OpenAI (#1563) is called through the
   * Responses API; the other providers do not read it. Absent: `getChatModel`
   * reads the system setting, `getChatModelFromConfig` takes the default (on
   * for OpenAI, off for Azure OpenAI). Set by code that builds several clients,
   * so that one reading holds for all.
   */
  responsesApi?: boolean;
}

/** The clients of a phase that binds function tools (#848). */
export interface ToolCallingModel {
  model: BaseChatModel;
  /**
   * The same phase without a reasoning effort, tried once when the provider
   * refuses the first call's shape (`isToolCallShapeError`). Null when `model`
   * sends no effort: there is nothing to leave out.
   */
  withoutReasoning: BaseChatModel | null;
}

/** What a phase's model actually sends; recorded on each LLM trace. */
export interface PhaseModelInfo {
  model: string;
  /** Effort sent (OpenAI), thinking setting (Anthropic), or null for none. */
  reasoningEffort: string | null;
  /** Temperature sent, or undefined when it is left out. */
  temperature?: number;
}

/** Key for the provider-level model (calls without their own phase entry). */
export type PhaseModelKey = DataAgentModelPhase | 'default';

export interface PhaseModels {
  models: Record<PhaseModelKey, BaseChatModel>;
  info: Record<PhaseModelKey, PhaseModelInfo>;
}

/** Key for a semantic model generation phase, or the provider-level model (SMQ.3). */
export type SemanticModelPhaseKey = SemanticModelPhase | 'default';

export interface SemanticModelPhaseModels {
  models: Record<SemanticModelPhaseKey, BaseChatModel>;
  info: Record<SemanticModelPhaseKey, PhaseModelInfo>;
}

/**
 * The installed clients read what a caller leaves out from environment
 * variables: the key, the address (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`),
 * the organisation and project of an OpenAI account, and a second Anthropic
 * credential (`ANTHROPIC_AUTH_TOKEN`). A provider is called with its own
 * settings only, so each one is stated (#879): null sends none.
 */
const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const NO_OPENAI_ACCOUNT = { organization: null, project: null };

/**
 * Whether `OPENAI_BASE_URL` sends the environment's provider to a server that
 * is not OpenAI's: a gateway need not have the Responses API (#1562). An
 * address that cannot be read counts as one.
 */
function usesOpenAiGateway(): boolean {
  const address = process.env.OPENAI_BASE_URL?.trim();
  if (!address) return false;
  try {
    const { hostname } = new URL(address);
    return hostname !== 'openai.com' && !hostname.endsWith('.openai.com');
  } catch {
    return true;
  }
}

/** The switch of the API a provider type is called through (`llm` block of the system settings). */
const OPENAI_API_SWITCHES: Partial<Record<string, keyof LlmSettings>> = {
  openai: 'openaiResponsesApi',
  azure_openai: 'azureOpenaiResponsesApi',
};

/** A missing, empty or blank credential. The clients take an empty string as set. */
function isBlank(credential: unknown): boolean {
  return typeof credential !== 'string' || credential.trim() === '';
}

/** Another model than that of the provider's config: `deployment` for Azure OpenAI, else `model`. */
type NamedModel = Pick<LlmModelConfig, 'model' | 'deployment'>;

@Injectable()
export class LlmService {
  constructor(
    private readonly configService: ConfigService,
    private readonly llmProviderService: LlmProviderService,
    /** Absent only in a service built by hand: its models then record no usage. */
    @Optional() private readonly usageRecorder?: AiUsageRecorder,
    /** Absent only in a service built by hand: the settings it reads then have their defaults. */
    @Optional() private readonly systemSettings?: SystemSettingsService,
  ) {}

  async getEnabledProviders(): Promise<LLMProviderInfo[]> {
    // Try DB first
    const dbProviders = await this.llmProviderService.getEnabledProviders();
    if (dbProviders.length > 0) {
      return dbProviders;
    }
    // Fall back to env vars
    return environmentProviders(this.configService);
  }

  async getChatModel(
    provider?: ProviderRef,
    config?: LlmModelConfig,
    clientOptions?: ChatClientOptions,
  ): Promise<BaseChatModel> {
    const { ref, type } = await this.resolveTarget(provider);
    const client = await this.withOpenAiApi(type, clientOptions);
    const maxRetries = client?.maxRetries ?? this.getMaxRetries();

    // Try DB provider first. An id that names no usable provider ends here with an error
    const dbConfig = await this.providerConfig(ref, config);
    if (dbConfig) {
      return this.createModelFromDbConfig(type, dbConfig, config, maxRetries, client, await this.factsForLimit(ref, config, client));
    }

    // Fall back to env vars — map 'azure_openai' back to 'azure' for the legacy env path
    const envProvider = type === 'azure_openai' ? 'azure' : type;
    return this.createModelFromEnv(envProvider, config, maxRetries, client);
  }

  /**
   * Whether a run without a registered model finds something to answer with:
   * its client is made as the run makes it, and no request is sent. The
   * environment counts only with its key.
   */
  async canAnswer(provider?: ProviderRef): Promise<boolean> {
    try {
      await this.getChatModel(provider);
      return true;
    } catch (error) {
      if (error instanceof HttpException) return false;
      throw error;
    }
  }

  /**
   * `client` with the API OpenAI (#1562) or Azure OpenAI (#1563) is called
   * through, each by its own switch, read from PostgreSQL each time and never
   * kept: a switch holds on every server for the next client. A run keeps the
   * clients it started with.
   */
  private async withOpenAiApi(type: string, client: ChatClientOptions | undefined): Promise<ChatClientOptions | undefined> {
    const key = OPENAI_API_SWITCHES[TYPE_ALIASES[type] ?? type];
    if (!key || client?.responsesApi !== undefined || !this.systemSettings) return client;
    const settings = await this.systemSettings.getLlmSettings();
    return { ...client, responsesApi: settings[key].enabled };
  }

  /** `llm.maxRetries` (`LLM_MAX_RETRIES`, default 3): retries of a model request. */
  getMaxRetries(): number {
    const value = this.configService.get<number>('llm.maxRetries');
    return typeof value === 'number' && value >= 0 ? value : 3;
  }

  /**
   * Create a model from a raw (already decrypted) config object.
   * Used by the test endpoint which already holds the decrypted config. Its
   * output limit is its own: no stated window lowers it. The settings for
   * the API of OpenAI and Azure OpenAI are not read here (`ChatClientOptions.responsesApi`).
   */
  getChatModelFromConfig(type: string, config: any, client?: ChatClientOptions, named?: NamedModel): BaseChatModel {
    const maxRetries = this.configService.get<number>('llm.maxRetries') ?? 3;
    return this.createModelFromDbConfig(type, config, named, maxRetries, client);
  }

  /**
   * The models of the provider test (#849): the provider's own model, and the
   * Data Agent's `router` and `research_scope` models as `agentConfig`
   * (`agentConfigs.dataAgent[type]`) sets them. For a registered model (#1390)
   * `agentConfig` is that of an answer on it (`registeredAnswerConfig`), and
   * `named` its name, which the connection then uses. Built from the given config, so
   * a disabled provider is tested itself, never the environment's fallback.
   */
  getProviderTestModels(
    type: string,
    config: any,
    agentConfig: LlmModelConfig | undefined,
    client: ChatClientOptions,
    named?: NamedModel,
  ): ProviderTestModels {
    const tested = new LlmService(
      this.configService,
      { getDecryptedConfig: async () => config, getModelFacts: async () => [] } as unknown as LlmProviderService,
      this.usageRecorder,
      this.systemSettings,
    );
    // Its config names no model: a registered one gives its name, else there is only the server to reach
    const own = type === 'openai_compatible' ? { ...(config as OpenAICompatibleProviderConfig & { model?: string }), ...(named?.model ? { model: named.model } : {}) } : null;
    let azureV1 = false;
    return {
      ...((TYPE_ALIASES[type] ?? type) === 'azure_openai'
        ? { advice: { connection: (error: unknown) => (azureV1 && isAzureV1Unanswered(error) ? AZURE_V1_ADVICE : undefined) } }
        : {}),
      ...(own ? this.ownServerTest(own, agentConfig, client) : {}),
      connection: async () => {
        const options = await this.withOpenAiApi(type, { ...client, reasoningSummary: false });
        azureV1 = options?.responsesApi ?? false;
        return this.getChatModelFromConfig(type, config, options, named);
      },
      structuredOutput: async () => {
        const { config: resolved } = await tested.resolvePhaseConfig(type, agentConfig, 'router');
        return tested.getChatModel(type, resolved, client);
      },
      toolCalling: () => tested.getToolCallingModel(type, agentConfig, 'research_scope', client),
    };
  }

  /** What the provider test does more for `openai_compatible` (#1389). */
  private ownServerTest(
    config: OpenAICompatibleProviderConfig & { model?: string },
    agentConfig: LlmModelConfig | undefined,
    client: ChatClientOptions,
  ): Partial<ProviderTestModels> {
    const configured = config.structuredOutput ?? 'json_schema';
    return {
      otherStructuredOutput: STRUCTURED_OUTPUT_WAYS.filter((way) => way !== configured).map((way) => ({
        way,
        model: () => this.getProviderTestModels('openai_compatible', { ...config, structuredOutput: way }, agentConfig, client).structuredOutput(),
      })),
      advice: {
        structuredOutput: 'No other way to ask for a structured reply works either. The Data Agent needs one: choose another model, or look at the settings of the model server.',
        toolCalling: 'The Data Agent needs function tools: choose a model that can call them, or turn tool calling on in the model server.',
      },
      ...(config.model
        ? {}
        : {
            reachability: async (signal: AbortSignal) => {
              const { length } = await listServerModels(config, signal);
              return length === 0 ? 'The server answers, but it offers no models.' : `The server answers and offers ${length} ${length === 1 ? 'model' : 'models'}.`;
            },
          }),
    };
  }

  async getDefaultProvider(): Promise<string> {
    // Try DB first
    const dbDefault =
      await this.llmProviderService.getDefaultProviderType();
    if (dbDefault) return dbDefault;
    // Fall back to env var
    return (
      this.configService.get<string>('llm.defaultProvider') || 'openai'
    );
  }

  /** A registered model that is on, of a provider that is on, or null. Kept 60 seconds, until a provider or model changes. */
  resolveModel(modelId: string): Promise<RegisteredModel | null> {
    return this.llmProviderService.getModel(modelId);
  }

  /** The default model, or null when the environment variables answer. */
  resolveDefaultModel(): Promise<RegisteredModel | null> {
    return this.llmProviderService.getDefaultModel();
  }

  /**
   * The model a provider stands for: its default one, else its first one that
   * is on. Null when no provider of the database is meant, or it has none.
   */
  async resolveProviderModel(provider: ProviderRef): Promise<RegisteredModel | null> {
    return this.llmProviderService.getProviderModel(provider);
  }

  /**
   * Stated context windows and prices of the models of a provider (#1389), the
   * default one without a reference. Kept with the provider for a minute.
   */
  async modelFacts(provider?: ProviderRef): Promise<RegisteredModelFacts[]> {
    return this.llmProviderService.getModelFacts((await this.resolveTarget(provider)).ref);
  }

  /** A model as it is now, for a benchmark to run on (#1395): see `LlmProviderService.readModelToPin`. */
  readModelToPin(modelId: string): Promise<PinnedModel | 'provider_off' | null> {
    return this.llmProviderService.readModelToPin(modelId);
  }

  /** `modelFacts` for the provider of the registered model that gave an answer. */
  modelFactsOfAnswer(modelId: string): Promise<RegisteredModelFacts[]> {
    return this.llmProviderService.getModelFactsOfModel(modelId);
  }

  /** The name people see for a provider: its own, or that of its type for the environment's. */
  async getProviderName(provider?: ProviderRef): Promise<string> {
    const { ref, type } = await this.resolveTarget(provider);
    return (await this.llmProviderService.resolveProvider(ref))?.name ?? PROVIDER_DISPLAY_NAMES[type as ProviderType] ?? type;
  }

  /**
   * Resolve the effective model name for a provider using the same 3-level
   * fallback chain as getChatModel / createModelFromDbConfig:
   *   1. runtimeConfig?.model  (system settings agentConfigs override)
   *   2. DB provider config field (model / deployment / endpoint)
   *   3. DEFAULT_MODELS[type]  (hardcoded per-provider default)
   *   4. Empty string (no config at all)
   *
   * This is used by the DataAgentTracer to display the actual model name in
   * the insights panel rather than the empty string that providerConfig?.model
   * returns when no system-settings override is configured.
   */
  async resolveModelName(
    provider?: ProviderRef,
    runtimeConfig?: LlmModelConfig,
  ): Promise<string> {
    // 1. Runtime override wins immediately — no DB lookup needed
    if (runtimeConfig?.model) return runtimeConfig.model;

    // 2. Resolve the provider (id, or type with its alias, or the default)
    const { ref, type } = await this.resolveTarget(provider);

    // 3. Try DB config
    const dbConfig = await this.providerConfig(ref, runtimeConfig);
    if (dbConfig && type === 'azure_openai' && runtimeConfig?.deployment) return deploymentLookupName(dbConfig, runtimeConfig.deployment);
    if (dbConfig) return configuredModelName(type as ProviderType, dbConfig);

    // 4. No DB config — fall back to DEFAULT_MODELS if we know the type,
    //    otherwise return empty string (env-var path, model unknown statically)
    const envModelKey: Record<string, string> = {
      openai: 'llm.openai.model',
      anthropic: 'llm.anthropic.model',
      azure_openai: 'llm.azure.deployment',
    };
    const envKey = envModelKey[type];
    const envModel = envKey ? this.configService.get<string>(envKey) : undefined;
    if (envModel) return envModel;
    return DEFAULT_MODELS[type as ProviderType] || '';
  }

  /**
   * Resolve the effective config for one Data Agent phase (DA2.9):
   * the phase's own entry, then the provider-level values, then the code
   * defaults in PHASE_EFFORT_DEFAULTS. Also returns what the request will
   * carry, for traces.
   */
  async resolvePhaseConfig(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    phase: PhaseModelKey,
  ): Promise<{ config: LlmModelConfig; info: PhaseModelInfo }> {
    return this.resolveAgentPhaseConfig(provider, config, phase, DATA_AGENT_PHASE_RULES);
  }

  /**
   * The same resolution for one semantic model generation phase (SMQ.3):
   * the phase's entry under `agentConfigs.semanticModel[provider].phases`,
   * then the provider-level values. No code default effort: a phase without
   * one sends the provider-level reasoning level, or none.
   *
   * `temperatureBoost` (SMS.2 creative suggestions) raises the resolved
   * temperature (0 when none is set) by that much, capped at 1. Whether the
   * request carries a temperature at all is still decided per model, so a
   * model that accepts none gets none.
   */
  async resolveSemanticModelPhaseConfig(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    phase: SemanticModelPhaseKey,
    opts: { temperatureBoost?: number } = {},
  ): Promise<{ config: LlmModelConfig; info: PhaseModelInfo }> {
    return this.resolveAgentPhaseConfig(provider, config, phase, SEMANTIC_MODEL_PHASE_RULES, opts.temperatureBoost);
  }

  private async resolveAgentPhaseConfig(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    phase: string,
    rules: PhaseRules,
    temperatureBoost?: number,
  ): Promise<{ config: LlmModelConfig; info: PhaseModelInfo }> {
    const providerType = await this.resolveProviderType(provider);
    const modelName = await this.resolveModelName(provider, { model: phaseModelOverride(config, phase), deployment: phaseDeployment(config, phase), pinned: config?.pinned });
    const resolved = resolvePhaseRequest(providerType, modelName, config, phase, rules, temperatureBoost);
    if (providerType !== 'openai_compatible' || !resolved.config.reasoningLevel) return resolved;
    // Whether an effort is sent is a setting of the provider
    const { ref } = await this.resolveTarget(provider);
    const { sendsReasoningEffort } = ((await this.providerConfig(ref, config)) ?? {}) as Partial<OpenAICompatibleProviderConfig>;
    const { reasoningLevel, ...withoutEffort } = resolved.config;
    return sendsReasoningEffort
      ? { ...resolved, info: { ...resolved.info, reasoningEffort: reasoningLevel } }
      : { ...resolved, config: withoutEffort };
  }

  /** A chat model configured for one Data Agent phase (DA2.9). */
  async getChatModelForPhase(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    phase: PhaseModelKey,
  ): Promise<BaseChatModel> {
    const { config: resolved } = await this.resolvePhaseConfig(provider, config, phase);
    return this.getChatModel(provider, resolved);
  }

  /**
   * The model of one Data Agent phase for binding function tools (#848). With
   * a reasoning effort, OpenAI and Azure OpenAI (at the deployment address: where
   * the API version has it) use the Responses API: Chat Completions refuses
   * tools with an effort on newer models. Call it with `invoke`: a streamed reply does not carry the
   * reasoning the next turn sends back. Structured calls keep the model of
   * `getPhaseModels`.
   */
  async getToolCallingModel(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    phase: PhaseModelKey,
    clientOptions?: ChatClientOptions,
  ): Promise<ToolCallingModel> {
    const { config: resolved, info } = await this.resolvePhaseConfig(provider, config, phase);
    const providerType = await this.resolveProviderType(provider);
    const client = await this.withOpenAiApi(providerType, clientOptions);
    const sendsEffort =
      (providerType === 'openai' || providerType === 'azure_openai') && info.reasoningEffort !== null;
    return {
      model: await this.getChatModel(provider, resolved, { ...client, toolCalling: 'reasoning' }),
      withoutReasoning: sendsEffort
        ? await this.getChatModel(provider, resolved, { ...client, toolCalling: 'no_reasoning' })
        : null,
    };
  }

  /**
   * One model per Data Agent phase plus the provider-level `default` model.
   * Phases that resolve to the same settings share one model instance.
   */
  async getPhaseModels(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    /** DA5.1: time limit, client retries and reasoning summaries of the Data Agent's clients. Absent: as before. */
    client?: ChatClientOptions,
  ): Promise<PhaseModels> {
    const keys: PhaseModelKey[] = ['default', ...DATA_AGENT_PHASES];
    return this.buildPhaseModels(provider, config, keys, DATA_AGENT_PHASE_RULES, client);
  }

  /**
   * One model per semantic model generation phase plus the provider-level
   * `default` model (SMQ.3). Phases that resolve to the same settings share
   * one model instance.
   */
  async getSemanticModelPhaseModels(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    /** DA6.1: the output-token limit of `semanticModel.llm`. Absent: none. */
    client?: ChatClientOptions,
  ): Promise<SemanticModelPhaseModels> {
    const keys: SemanticModelPhaseKey[] = ['default', ...SEMANTIC_MODEL_PHASES];
    return this.buildPhaseModels(provider, config, keys, SEMANTIC_MODEL_PHASE_RULES, client);
  }

  private async buildPhaseModels<K extends string>(
    provider: ProviderRef | undefined,
    config: LlmModelConfig | undefined,
    keys: K[],
    rules: PhaseRules,
    clientOptions?: ChatClientOptions,
  ): Promise<{ models: Record<K, BaseChatModel>; info: Record<K, PhaseModelInfo> }> {
    const models = {} as Record<K, BaseChatModel>;
    const info = {} as Record<K, PhaseModelInfo>;
    const cache = new Map<string, BaseChatModel>();
    // One reading for all phases
    const client = await this.withOpenAiApi(await this.resolveProviderType(provider), clientOptions);

    for (const key of keys) {
      const resolved = await this.resolveAgentPhaseConfig(provider, config, key, rules);
      const cacheKey = JSON.stringify(resolved.config);
      let model = cache.get(cacheKey);
      if (!model) {
        model = client ? await this.getChatModel(provider, resolved.config, client) : await this.getChatModel(provider, resolved.config);
        cache.set(cacheKey, model);
      }
      models[key] = model;
      info[key] = resolved.info;
    }
    return { models, info };
  }

  /** The type of the provider a reference names, or of the default provider without one. */
  async resolveProviderType(provider?: ProviderRef): Promise<string> {
    return (await this.resolveTarget(provider)).type;
  }

  /** What to ask `LlmProviderService` for, and its type. Throws for an id that names no enabled provider. */
  private async resolveTarget(provider?: ProviderRef): Promise<{ ref: ProviderRef; type: string }> {
    if (isProviderId(provider)) {
      return { ref: provider, type: (await this.llmProviderService.resolveProvider(provider))!.type };
    }
    const name = provider || (await this.getDefaultProvider()) || 'openai';
    const type = TYPE_ALIASES[name] || name;
    return { ref: type, type };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** The provider's config, with the settings a benchmark pinned where the run has some. */
  private providerConfig(ref: ProviderRef, config?: LlmModelConfig): Promise<any | null> {
    return config?.pinned ? this.llmProviderService.getPinnedConfig(ref, config.pinned) : this.llmProviderService.getDecryptedConfig(ref);
  }

  /** What is stated about the models of the provider, for the output limit: that of the pinned model, else that of now. */
  private async factsForLimit(ref: ProviderRef, config?: LlmModelConfig, client?: ChatClientOptions): Promise<readonly RegisteredModelFacts[]> {
    if (!client?.maxOutputTokens) return [];
    return config?.pinned ? config.pinned.facts : this.llmProviderService.getModelFacts(ref);
  }

  /**
   * Every chat model Knecta builds goes through here: each of its calls writes
   * one usage row (#989, `src/ai-usage`), in the name of whoever makes it.
   */
  private recordingUsage(provider: ProviderType, model: string, chatModel: BaseChatModel): BaseChatModel {
    if (!this.usageRecorder) return chatModel;
    return new AiUsageCallbackHandler(provider, model, this.usageRecorder).attachTo(chatModel);
  }

  private createModelFromDbConfig(
    type: string,
    dbConfig: any,
    runtimeConfig: LlmModelConfig | undefined,
    maxRetries: number,
    client?: ChatClientOptions,
    /** What is stated about the models of this provider */
    facts: readonly RegisteredModelFacts[] = [],
  ): BaseChatModel {
    const resolvedType = (TYPE_ALIASES[type] || type) as ProviderType;
    rememberCredentials(...credentialsOf(resolvedType, dbConfig));
    // #1455: the output limit of the model this client calls, by its own window
    const limitOf = (model: string) =>
      outputTokenLimit({ provider: resolvedType, model, statedWindow: statedWindowOf(resolvedType, model, facts) }, client?.maxOutputTokens);
    // DA5.1: the request time limit, passed to each provider client
    const timeout = client?.timeoutMs && client.timeoutMs > 0 ? client.timeoutMs : undefined;

    switch (resolvedType) {
      case 'openai': {
        const { apiKey, model: defaultModel } = dbConfig;
        if (isBlank(apiKey))
          throw new BadRequestException('OpenAI API key not configured');
        const model =
          runtimeConfig?.model || defaultModel || DEFAULT_MODELS.openai;
        return this.recordingUsage('openai', model, createOpenAiChatModel({
          fields: { apiKey, modelName: model, maxRetries, configuration: { baseURL: OPENAI_BASE_URL, ...NO_OPENAI_ACCOUNT }, ...(timeout ? { timeout } : {}), ...maxTokensField(limitOf(model)) },
          capabilityModel: model,
          reasoningLevel: runtimeConfig?.reasoningLevel,
          temperature: runtimeConfig?.temperature,
          effortIsDefault: runtimeConfig?.effortIsDefault,
          reasoningSummary: client?.reasoningSummary === true,
          toolCalling: client?.toolCalling,
          responsesApi: client?.responsesApi ?? true,
        }).model);
      }

      case 'anthropic': {
        const { apiKey, model: defaultModel } = dbConfig;
        if (isBlank(apiKey))
          throw new BadRequestException('Anthropic API key not configured');
        const model =
          runtimeConfig?.model ||
          defaultModel ||
          DEFAULT_MODELS.anthropic;
        const temperature = runtimeConfig?.temperature ?? 0;

        let thinkingEnabled = false;
        if (runtimeConfig?.reasoningLevel) {
          if (runtimeConfig.reasoningLevel === 'adaptive') {
            thinkingEnabled = true;
          } else {
            const budget = parseInt(runtimeConfig.reasoningLevel, 10);
            if (!isNaN(budget) && budget >= 1024) thinkingEnabled = true;
          }
        }

        const opts: any = {
          anthropicApiKey: apiKey,
          modelName: model,
          maxRetries,
          clientOptions: { baseURL: ANTHROPIC_BASE_URL, authToken: null, ...(timeout ? { timeout } : {}) },
        };
        // Only set temperature if thinking is NOT enabled
        if (!thinkingEnabled) opts.temperature = temperature;
        if (thinkingEnabled) {
          if (runtimeConfig?.reasoningLevel === 'adaptive') {
            opts.thinking = { type: 'adaptive', ...summarizedThinking(client) };
          } else {
            opts.thinking = {
              type: 'enabled',
              budget_tokens: parseInt(
                runtimeConfig?.reasoningLevel ?? '',
                10,
              ),
              ...summarizedThinking(client),
            };
          }
        }
        const limit = anthropicLimitFields(limitOf(model), opts.thinking, timeout);
        Object.assign(opts, limit, { clientOptions: { ...opts.clientOptions, ...limit.clientOptions } });
        return this.recordingUsage('anthropic', model, new ChatAnthropic(opts));
      }

      case 'azure_openai': {
        const {
          apiKey,
          endpoint,
          apiVersion,
        } = dbConfig;
        // #1388: another deployment only when a registered model names it, never from `model`
        const deployment = runtimeConfig?.deployment || dbConfig.deployment;
        if (isBlank(apiKey) || !endpoint || !deployment) {
          throw new BadRequestException(
            'Azure OpenAI not fully configured',
          );
        }
        const model = runtimeConfig?.lookupModel || runtimeConfig?.model || deploymentLookupName(dbConfig, deployment);
        return this.createAzureModel({ apiKey, endpoint, deployment, apiVersion, model, maxTokens: limitOf(model), timeout, maxRetries }, runtimeConfig, client);
      }

      case 'snowflake_cortex': {
        const { account: rawAccount, pat, model: defaultModel } = dbConfig;
        if (!rawAccount || isBlank(pat)) {
          throw new BadRequestException(
            'Snowflake Cortex not fully configured',
          );
        }
        // Normalize: strip protocol/domain if full URL pasted, trim whitespace
        const account = rawAccount
          .replace(/^https?:\/\//, '')
          .replace(/\.snowflakecomputing\.com.*$/, '')
          .trim();
        const model =
          runtimeConfig?.model ||
          defaultModel ||
          DEFAULT_MODELS.snowflake_cortex;
        const temperature = runtimeConfig?.temperature ?? 0;

        const fields = {
          apiKey: pat,
          modelName: model,
          maxRetries,
          ...(timeout ? { timeout } : {}),
          ...maxTokensField(limitOf(model)),
          temperature,
          configuration: {
            ...NO_OPENAI_ACCOUNT,
            baseURL: `https://${account}.snowflakecomputing.com/api/v2/cortex/v1`,
            defaultHeaders: {
              'X-Snowflake-Authorization-Token-Type':
                'PROGRAMMATIC_ACCESS_TOKEN',
            },
          },
        };
        // Cortex refuses `max_tokens`: the limit goes as `max_completion_tokens`
        return this.recordingUsage(
          'snowflake_cortex',
          model,
          new ChatOpenAI('maxTokens' in fields ? { ...fields, completions: new MaxCompletionTokensCompletions(fields) } : fields),
        );
      }

      case 'databricks': {
        const { host, token, endpoint } = dbConfig as DatabricksProviderConfig;
        if (!host || isBlank(token) || !endpoint) {
          throw new BadRequestException(
            'Databricks not fully configured',
          );
        }
        // A per-phase or agent-level model names another serving endpoint
        const model = runtimeConfig?.model || endpoint;
        const temperature = runtimeConfig?.temperature ?? 0;

        return this.recordingUsage('databricks', model, new ChatOpenAI({
          apiKey: token,
          modelName: model,
          maxRetries,
          ...(timeout ? { timeout } : {}),
          ...maxTokensField(limitOf(model)),
          temperature,
          configuration: {
            ...NO_OPENAI_ACCOUNT,
            baseURL: `https://${host}/serving-endpoints`,
          },
        }));
      }

      case 'openai_compatible': {
        const config = dbConfig as OpenAICompatibleProviderConfig & { model?: string };
        if (isBlank(config.baseUrl)) throw new BadRequestException('The address of the model server is not configured');
        const model = runtimeConfig?.model || config.model;
        if (!model) throw new BadRequestException('The model server has no model yet. Add one in Administration, under LLM providers.');
        const { baseUrl, apiKey, headers } = config;
        return this.recordingUsage('openai_compatible', model, createOwnServerChatModel({
          server: { baseUrl, apiKey, headers },
          model,
          structuredOutput: config.structuredOutput ?? 'json_schema',
          sendsReasoningEffort: config.sendsReasoningEffort === true,
          maxTokensField: config.maxTokensField ?? 'max_tokens',
          temperature: runtimeConfig?.temperature ?? 0,
          reasoningLevel: runtimeConfig?.reasoningLevel,
          maxTokens: limitOf(model),
          timeout,
          maxRetries,
        }));
      }

      default:
        throw new BadRequestException(
          `Unsupported LLM provider: ${resolvedType}`,
        );
    }
  }

  /**
   * An Azure OpenAI client, saved or of the environment. By default calls
   * go to the deployment address with the API version. With
   * `llm.azureOpenaiResponsesApi.enabled` on (#1563) every call goes to the v1
   * Responses address, whatever API version is saved.
   */
  private createAzureModel(
    azure: {
      apiKey: string;
      endpoint: string;
      deployment: string;
      apiVersion?: string;
      /** Name for lookups and records */
      model: string;
      maxTokens: number | undefined;
      timeout: number | undefined;
      maxRetries: number;
    },
    config: LlmModelConfig | undefined,
    client: ChatClientOptions | undefined,
  ): BaseChatModel {
    const { apiKey, endpoint, deployment, model, timeout, maxRetries } = azure;
    const apiVersion = azure.apiVersion || '2024-02-01';
    const fields = {
      apiKey,
      maxRetries,
      ...(timeout ? { timeout } : {}),
      ...maxTokensField(azure.maxTokens),
      configuration: {
        ...NO_OPENAI_ACCOUNT,
        baseURL: `${endpoint}/openai/deployments/${deployment}`,
        defaultQuery: { 'api-version': apiVersion },
        defaultHeaders: { 'api-key': apiKey },
      },
    };
    const v1Fields = azureV1Fields(fields, { endpoint, deployment });
    const settings = {
      capabilityModel: model,
      reasoningLevel: config?.reasoningLevel,
      temperature: config?.temperature,
      effortIsDefault: config?.effortIsDefault,
    };
    if (client?.responsesApi ?? false) {
      return this.recordingUsage('azure_openai', model, createOpenAiChatModel({
        fields: { ...fields, ...v1Fields },
        azureV1: true,
        toolCalling: client?.toolCalling,
        ...settings,
      }).model);
    }

    const responsesFields = azureResponsesFields(fields, { endpoint, deployment, apiVersion });
    return this.recordingUsage('azure_openai', model, createOpenAiChatModel({
      fields,
      // #848: without the Responses API a tool call starts on Chat Completions, as before
      ...(client?.toolCalling === 'no_reasoning' || responsesFields ? { toolCalling: client?.toolCalling, responsesFields } : {}),
      builtInToolFields: v1Fields,
      ...settings,
    }).model);
  }

  /**
   * Legacy path: create a model from environment variables.
   */
  private createModelFromEnv(
    provider: string,
    config: LlmModelConfig | undefined,
    maxRetries: number,
    client?: ChatClientOptions,
  ): BaseChatModel {
    rememberCredentials(...['openai', 'anthropic', 'azure'].map((name) => this.configService.get(`llm.${name}.apiKey`)));
    // Nobody states a window for a model of the environment
    const limitOf = (model: string) => outputTokenLimit({ provider, model, statedWindow: null }, client?.maxOutputTokens);
    // DA5.1: the request time limit, passed to each provider client
    const timeout = client?.timeoutMs && client.timeoutMs > 0 ? client.timeoutMs : undefined;
    switch (provider) {
      case 'openai': {
        const apiKey = this.configService.get<string>('llm.openai.apiKey');
        if (isBlank(apiKey))
          throw new BadRequestException('OpenAI API key not configured');
        const model =
          config?.model ||
          this.configService.get<string>('llm.openai.model') ||
          'gpt-4o';
        return this.recordingUsage('openai', model, createOpenAiChatModel({
          fields: { apiKey, modelName: model, maxRetries, ...(timeout ? { timeout } : {}), ...maxTokensField(limitOf(model)) },
          capabilityModel: model,
          reasoningLevel: config?.reasoningLevel,
          temperature: config?.temperature,
          effortIsDefault: config?.effortIsDefault,
          reasoningSummary: client?.reasoningSummary === true,
          toolCalling: client?.toolCalling,
          responsesApi: (client?.responsesApi ?? true) && !usesOpenAiGateway(),
        }).model);
      }

      case 'anthropic': {
        const apiKey = this.configService.get<string>(
          'llm.anthropic.apiKey',
        );
        if (isBlank(apiKey))
          throw new BadRequestException('Anthropic API key not configured');
        const model =
          config?.model ||
          this.configService.get<string>('llm.anthropic.model') ||
          'claude-sonnet-4-5-20250929';
        const temperature = config?.temperature ?? 0;

        let thinkingEnabled = false;
        if (config?.reasoningLevel) {
          if (config.reasoningLevel === 'adaptive') {
            thinkingEnabled = true;
          } else {
            const budget = parseInt(config.reasoningLevel, 10);
            if (!isNaN(budget) && budget >= 1024) thinkingEnabled = true;
          }
        }

        const opts: any = {
          anthropicApiKey: apiKey,
          modelName: model,
          maxRetries,
          clientOptions: { authToken: null, ...(timeout ? { timeout } : {}) },
        };
        if (!thinkingEnabled) opts.temperature = temperature;
        if (thinkingEnabled) {
          if (config?.reasoningLevel === 'adaptive') {
            opts.thinking = { type: 'adaptive', ...summarizedThinking(client) };
          } else {
            opts.thinking = {
              type: 'enabled',
              budget_tokens: parseInt(config?.reasoningLevel ?? '', 10),
              ...summarizedThinking(client),
            };
          }
        }
        const limit = anthropicLimitFields(limitOf(model), opts.thinking, timeout);
        Object.assign(opts, limit, { clientOptions: { ...opts.clientOptions, ...limit.clientOptions } });
        return this.recordingUsage('anthropic', model, new ChatAnthropic(opts));
      }

      case 'azure': {
        const apiKey = this.configService.get<string>('llm.azure.apiKey');
        const endpoint = this.configService.get<string>(
          'llm.azure.endpoint',
        );
        const deployment =
          config?.model ||
          this.configService.get<string>('llm.azure.deployment');
        const apiVersion = this.configService.get<string>('llm.azure.apiVersion');

        if (!apiKey || isBlank(apiKey) || !endpoint || !deployment) {
          throw new BadRequestException('Azure OpenAI not fully configured');
        }

        return this.createAzureModel(
          { apiKey, endpoint, deployment, apiVersion, model: deployment, maxTokens: limitOf(deployment), timeout, maxRetries },
          config,
          client,
        );
      }

      default:
        throw new BadRequestException(
          `Unsupported LLM provider: ${provider}`,
        );
    }
  }
}

/**
 * `thinking.display: "summarized"` when reasoning summaries are asked for
 * (DA5.1). Anthropic's thinking documentation: thinking blocks hold no text
 * unless `display` is `"summarized"`; the summary costs nothing extra.
 * Structured-output phases keep thinking off (forced tool calls), so they
 * never get one.
 */
function summarizedThinking(client?: ChatClientOptions): { display?: 'summarized' } {
  return client?.reasoningSummary ? { display: 'summarized' } : {};
}

/** An output-token limit as the `maxTokens` field of the OpenAI clients (DA6.1); nothing without a limit. */
function maxTokensField(maxTokens: number | undefined): { maxTokens?: number } {
  return maxTokens === undefined ? {} : { maxTokens };
}

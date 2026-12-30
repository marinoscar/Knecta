import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { AiUsageCallbackHandler } from '../ai-usage/ai-usage-callback';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { LlmProviderService } from './llm-provider.service';
import {
  TYPE_ALIASES,
  DEFAULT_MODELS,
  ProviderType,
  DatabricksProviderConfig,
} from './types/provider-config.types';
import {
  azureResponsesFields,
  createOpenAiChatModel,
  MaxCompletionTokensCompletions,
  type ToolCallingMode,
} from './openai-chat-factory';
import { anthropicLimitFields, outputTokenLimit } from './output-limit';
import { credentialsOf, rememberCredentials } from './credential-redaction';
import type { ProviderTestModels } from './provider-test';
import {
  getOpenAiCapability,
  lowestEffort,
  resolveOpenAiRequest,
} from './model-capabilities';
import {
  PHASE_EFFORT_DEFAULTS,
  DEFAULT_PROVIDER_EFFORT,
  STRUCTURED_OUTPUT_PHASES,
  SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS,
  SEMANTIC_MODEL_STRUCTURED_OUTPUT_PHASES,
  SemanticModelPhaseEffortDefault,
} from './phase-defaults';
import {
  AgentPhaseConfig,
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
  reasoningLevel?: string;
  /**
   * Set by the phase resolver when `reasoningLevel` came from the code
   * defaults rather than an admin setting. A model the capability table does
   * not know then gets no effort (an explicit admin value is still sent).
   */
  effortIsDefault?: boolean;
  /**
   * Per-phase overrides (Data Agent DA2.9, semantic model SMQ.3). Read by the
   * phase methods only; each agent's settings schema limits the phase names.
   */
  phases?: Partial<Record<string, AgentPhaseConfig>>;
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
   * DA6.1); 0 or absent = none. Lowered to a known model maximum.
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

/** How one agent's phases default their effort and which use structured output. */
interface PhaseRules {
  effortDefaults: Readonly<Record<string, SemanticModelPhaseEffortDefault>>;
  structuredOutputPhases: ReadonlySet<string>;
}

const DATA_AGENT_PHASE_RULES: PhaseRules = {
  effortDefaults: PHASE_EFFORT_DEFAULTS,
  structuredOutputPhases: STRUCTURED_OUTPUT_PHASES,
};

const SEMANTIC_MODEL_PHASE_RULES: PhaseRules = {
  effortDefaults: SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS,
  structuredOutputPhases: SEMANTIC_MODEL_STRUCTURED_OUTPUT_PHASES,
};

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

/** A missing, empty or blank credential. The clients take an empty string as set. */
function isBlank(credential: unknown): boolean {
  return typeof credential !== 'string' || credential.trim() === '';
}

@Injectable()
export class LlmService {
  constructor(
    private readonly configService: ConfigService,
    private readonly llmProviderService: LlmProviderService,
    /** Absent only in a service built by hand: its models then record no usage. */
    @Optional() private readonly usageRecorder?: AiUsageRecorder,
  ) {}

  async getEnabledProviders(): Promise<LLMProviderInfo[]> {
    // Try DB first
    const dbProviders = await this.llmProviderService.getEnabledProviders();
    if (dbProviders.length > 0) {
      return dbProviders;
    }
    // Fall back to env vars
    return this.getEnabledProvidersFromEnv();
  }

  async getChatModel(
    provider?: string,
    config?: LlmModelConfig,
    client?: ChatClientOptions,
  ): Promise<BaseChatModel> {
    // Resolve type alias (e.g., 'azure' → 'azure_openai')
    const resolvedType = TYPE_ALIASES[provider ?? ''] || provider;
    const targetProvider =
      resolvedType || (await this.getDefaultProvider()) || 'openai';
    const maxRetries = client?.maxRetries ?? this.getMaxRetries();

    // Try DB provider first
    const dbConfig =
      await this.llmProviderService.getDecryptedConfig(targetProvider);
    if (dbConfig) {
      return this.createModelFromDbConfig(targetProvider, dbConfig, config, maxRetries, client);
    }

    // Fall back to env vars — map 'azure_openai' back to 'azure' for the legacy env path
    const envProvider =
      targetProvider === 'azure_openai' ? 'azure' : targetProvider;
    return this.createModelFromEnv(envProvider, config, maxRetries, client);
  }

  /** `llm.maxRetries` (`LLM_MAX_RETRIES`, default 3): retries of a model request. */
  getMaxRetries(): number {
    const value = this.configService.get<number>('llm.maxRetries');
    return typeof value === 'number' && value >= 0 ? value : 3;
  }

  /**
   * Create a model from a raw (already decrypted) config object.
   * Used by the test endpoint which already holds the decrypted config.
   */
  getChatModelFromConfig(type: string, config: any, client?: ChatClientOptions): BaseChatModel {
    const maxRetries = this.configService.get<number>('llm.maxRetries') ?? 3;
    return this.createModelFromDbConfig(type, config, undefined, maxRetries, client);
  }

  /**
   * The models of the provider test (#849): the provider's own model, and the
   * Data Agent's `router` and `research_scope` models as `agentConfig`
   * (`agentConfigs.dataAgent[type]`) sets them. Built from the given config, so
   * a disabled provider is tested itself, never the environment's fallback.
   */
  getProviderTestModels(
    type: string,
    config: any,
    agentConfig: LlmModelConfig | undefined,
    client: ChatClientOptions,
  ): ProviderTestModels {
    const tested = new LlmService(
      this.configService,
      { getDecryptedConfig: async () => config } as unknown as LlmProviderService,
      this.usageRecorder,
    );
    return {
      connection: async () => this.getChatModelFromConfig(type, config, { ...client, reasoningSummary: false }),
      structuredOutput: async () => {
        const { config: resolved } = await tested.resolvePhaseConfig(type, agentConfig, 'router');
        return tested.getChatModel(type, resolved, client);
      },
      toolCalling: () => tested.getToolCallingModel(type, agentConfig, 'research_scope', client),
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
    provider?: string,
    runtimeConfig?: LlmModelConfig,
  ): Promise<string> {
    // 1. Runtime override wins immediately — no DB lookup needed
    if (runtimeConfig?.model) return runtimeConfig.model;

    // 2. Resolve provider type (alias + default)
    const resolvedType = TYPE_ALIASES[provider ?? ''] || provider;
    const targetProvider =
      resolvedType || (await this.getDefaultProvider()) || 'openai';

    // 3. Try DB config
    const dbConfig =
      await this.llmProviderService.getDecryptedConfig(targetProvider);

    if (dbConfig) {
      const resolvedProviderType = (TYPE_ALIASES[targetProvider] ||
        targetProvider) as ProviderType;

      switch (resolvedProviderType) {
        case 'databricks':
          // Databricks uses the endpoint name as the model identifier
          return (dbConfig as any).endpoint || DEFAULT_MODELS.databricks || '';

        case 'azure_openai': {
          // Azure uses deployment when no explicit model override exists
          const azureConfig = dbConfig as any;
          return (
            azureConfig.model ||
            azureConfig.deployment ||
            DEFAULT_MODELS.azure_openai ||
            ''
          );
        }

        default:
          // openai, anthropic, snowflake_cortex all use a 'model' field
          return (
            (dbConfig as any).model ||
            DEFAULT_MODELS[resolvedProviderType] ||
            ''
          );
      }
    }

    // 4. No DB config — fall back to DEFAULT_MODELS if we know the type,
    //    otherwise return empty string (env-var path, model unknown statically)
    const envModelKey: Record<string, string> = {
      openai: 'llm.openai.model',
      anthropic: 'llm.anthropic.model',
      azure: 'llm.azure.deployment',
      azure_openai: 'llm.azure.deployment',
    };
    const envKey = envModelKey[targetProvider as string];
    const envModel = envKey ? this.configService.get<string>(envKey) : undefined;
    if (envModel) return envModel;
    const resolvedProviderType = (TYPE_ALIASES[targetProvider] ||
      targetProvider) as ProviderType;
    return DEFAULT_MODELS[resolvedProviderType] || '';
  }


  /**
   * Resolve the effective config for one Data Agent phase (DA2.9):
   * the phase's own entry, then the provider-level values, then the code
   * defaults in PHASE_EFFORT_DEFAULTS. Also returns what the request will
   * carry, for traces.
   */
  async resolvePhaseConfig(
    provider: string | undefined,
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
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    phase: SemanticModelPhaseKey,
    opts: { temperatureBoost?: number } = {},
  ): Promise<{ config: LlmModelConfig; info: PhaseModelInfo }> {
    return this.resolveAgentPhaseConfig(provider, config, phase, SEMANTIC_MODEL_PHASE_RULES, opts.temperatureBoost);
  }

  private async resolveAgentPhaseConfig(
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    phase: string,
    rules: PhaseRules,
    temperatureBoost?: number,
  ): Promise<{ config: LlmModelConfig; info: PhaseModelInfo }> {
    const providerType = await this.resolveProviderType(provider);
    const entry = phase === 'default' ? undefined : config?.phases?.[phase];

    const model = entry?.model || config?.model;
    const configured = entry?.temperature ?? config?.temperature;
    const temperature =
      temperatureBoost && temperatureBoost > 0
        ? Math.min(1, Math.round(((configured ?? 0) + temperatureBoost) * 100) / 100)
        : configured;
    const modelName = await this.resolveModelName(provider, { model });
    const openAiLike = providerType === 'openai' || providerType === 'azure_openai';

    let reasoningLevel: string | undefined;
    let effortIsDefault = false;
    if (entry?.reasoningLevel) {
      reasoningLevel = entry.reasoningLevel;
    } else if (phase === 'default') {
      reasoningLevel = config?.reasoningLevel;
      effortIsDefault = !reasoningLevel;
    } else {
      switch (rules.effortDefaults[phase]) {
        case 'inherit':
          reasoningLevel = config?.reasoningLevel;
          effortIsDefault = !reasoningLevel;
          break;
        case 'provider':
          if (config?.reasoningLevel) {
            reasoningLevel = config.reasoningLevel;
          } else {
            reasoningLevel = openAiLike ? DEFAULT_PROVIDER_EFFORT : undefined;
            effortIsDefault = true;
          }
          break;
        case 'lowest':
          reasoningLevel = openAiLike ? lowestEffort(getOpenAiCapability(modelName)) : undefined;
          effortIsDefault = true;
          break;
        case 'low':
          reasoningLevel = openAiLike ? 'low' : undefined;
          effortIsDefault = true;
          break;
      }
    }

    // Anthropic: forced tool calls (structured output) conflict with thinking.
    if (
      providerType === 'anthropic' &&
      phase !== 'default' &&
      rules.structuredOutputPhases.has(phase)
    ) {
      reasoningLevel = undefined;
    }

    const resolved: LlmModelConfig = {
      ...(model ? { model } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(effortIsDefault ? { effortIsDefault } : {}),
    };

    return { config: resolved, info: this.describeRequest(providerType, modelName, resolved) };
  }

  /** A chat model configured for one Data Agent phase (DA2.9). */
  async getChatModelForPhase(
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    phase: PhaseModelKey,
  ): Promise<BaseChatModel> {
    const { config: resolved } = await this.resolvePhaseConfig(provider, config, phase);
    return this.getChatModel(provider, resolved);
  }

  /**
   * The model of one Data Agent phase for binding function tools (#848). With
   * a reasoning effort, OpenAI and Azure OpenAI (where the API version has it)
   * use the Responses API: Chat Completions refuses tools with an effort on
   * newer models. Call it with `invoke`: a streamed reply does not carry the
   * reasoning the next turn sends back. Structured calls keep the model of
   * `getPhaseModels`.
   */
  async getToolCallingModel(
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    phase: PhaseModelKey,
    client?: ChatClientOptions,
  ): Promise<ToolCallingModel> {
    const { config: resolved, info } = await this.resolvePhaseConfig(provider, config, phase);
    const providerType = await this.resolveProviderType(provider);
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
    provider: string | undefined,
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
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    /** DA6.1: the output-token limit of `semanticModel.llm`. Absent: none. */
    client?: ChatClientOptions,
  ): Promise<SemanticModelPhaseModels> {
    const keys: SemanticModelPhaseKey[] = ['default', ...SEMANTIC_MODEL_PHASES];
    return this.buildPhaseModels(provider, config, keys, SEMANTIC_MODEL_PHASE_RULES, client);
  }

  private async buildPhaseModels<K extends string>(
    provider: string | undefined,
    config: LlmModelConfig | undefined,
    keys: K[],
    rules: PhaseRules,
    client?: ChatClientOptions,
  ): Promise<{ models: Record<K, BaseChatModel>; info: Record<K, PhaseModelInfo> }> {
    const models = {} as Record<K, BaseChatModel>;
    const info = {} as Record<K, PhaseModelInfo>;
    const cache = new Map<string, BaseChatModel>();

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

  private async resolveProviderType(provider?: string): Promise<string> {
    const resolvedType = TYPE_ALIASES[provider ?? ''] || provider;
    const target = resolvedType || (await this.getDefaultProvider()) || 'openai';
    return TYPE_ALIASES[target] || target;
  }

  /** What a request built from `config` carries (mirrors createModelFromDbConfig). */
  private describeRequest(
    providerType: string,
    modelName: string,
    config: LlmModelConfig,
  ): PhaseModelInfo {
    if (providerType === 'openai' || providerType === 'azure_openai') {
      const req = resolveOpenAiRequest(
        modelName,
        config.reasoningLevel,
        config.temperature,
        config.effortIsDefault,
      );
      return { model: modelName, reasoningEffort: req.effort ?? null, temperature: req.temperature };
    }
    if (providerType === 'anthropic') {
      const level = config.reasoningLevel;
      const budget = parseInt(level ?? '', 10);
      const thinking = level === 'adaptive' || (!isNaN(budget) && budget >= 1024);
      return {
        model: modelName,
        reasoningEffort: thinking ? (level as string) : null,
        temperature: thinking ? undefined : (config.temperature ?? 0),
      };
    }
    // Snowflake Cortex, Databricks: no effort control is sent.
    return { model: modelName, reasoningEffort: null, temperature: config.temperature ?? 0 };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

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
  ): BaseChatModel {
    const resolvedType = (TYPE_ALIASES[type] || type) as ProviderType;
    rememberCredentials(...credentialsOf(resolvedType, dbConfig));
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
          fields: { apiKey, modelName: model, maxRetries, configuration: { baseURL: OPENAI_BASE_URL, ...NO_OPENAI_ACCOUNT }, ...(timeout ? { timeout } : {}), ...maxTokensField(model, client) },
          capabilityModel: model,
          reasoningLevel: runtimeConfig?.reasoningLevel,
          temperature: runtimeConfig?.temperature,
          effortIsDefault: runtimeConfig?.effortIsDefault,
          reasoningSummary: client?.reasoningSummary === true,
          toolCalling: client?.toolCalling,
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
        const limit = anthropicLimitFields(model, client?.maxOutputTokens, opts.thinking, timeout);
        Object.assign(opts, limit, { clientOptions: { ...opts.clientOptions, ...limit.clientOptions } });
        return this.recordingUsage('anthropic', model, new ChatAnthropic(opts));
      }

      case 'azure_openai': {
        const {
          apiKey,
          endpoint,
          deployment,
          apiVersion,
          model: defaultModel,
        } = dbConfig;
        if (isBlank(apiKey) || !endpoint || !deployment) {
          throw new BadRequestException(
            'Azure OpenAI not fully configured',
          );
        }
        const model = runtimeConfig?.model || defaultModel || deployment;
        const version = apiVersion || '2024-02-01';

        const fields = {
          apiKey,
          maxRetries,
          ...(timeout ? { timeout } : {}),
          ...maxTokensField(model, client),
          configuration: {
            ...NO_OPENAI_ACCOUNT,
            baseURL: `${endpoint}/openai/deployments/${deployment}`,
            defaultQuery: { 'api-version': version },
            defaultHeaders: { 'api-key': apiKey },
          },
        };
        const responsesFields = azureResponsesFields(fields, { endpoint, deployment, apiVersion: version });

        return this.recordingUsage('azure_openai', model, createOpenAiChatModel({
          fields,
          // #848: without the Responses API a tool call starts on Chat Completions, as before
          ...(client?.toolCalling === 'no_reasoning' || responsesFields ? { toolCalling: client?.toolCalling, responsesFields } : {}),
          capabilityModel: model,
          reasoningLevel: runtimeConfig?.reasoningLevel,
          temperature: runtimeConfig?.temperature,
          effortIsDefault: runtimeConfig?.effortIsDefault,
        }).model);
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
          ...maxTokensField(model, client),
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
          ...maxTokensField(model, client),
          temperature,
          configuration: {
            ...NO_OPENAI_ACCOUNT,
            baseURL: `https://${host}/serving-endpoints`,
          },
        }));
      }

      default:
        throw new BadRequestException(
          `Unsupported LLM provider: ${resolvedType}`,
        );
    }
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
          fields: { apiKey, modelName: model, maxRetries, ...(timeout ? { timeout } : {}), ...maxTokensField(model, client) },
          capabilityModel: model,
          reasoningLevel: config?.reasoningLevel,
          temperature: config?.temperature,
          effortIsDefault: config?.effortIsDefault,
          reasoningSummary: client?.reasoningSummary === true,
          toolCalling: client?.toolCalling,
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
        const limit = anthropicLimitFields(model, client?.maxOutputTokens, opts.thinking, timeout);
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
        const apiVersion =
          this.configService.get<string>('llm.azure.apiVersion') ||
          '2024-02-01';

        if (isBlank(apiKey) || !endpoint || !deployment) {
          throw new BadRequestException('Azure OpenAI not fully configured');
        }

        const fields = {
          apiKey,
          maxRetries,
          ...(timeout ? { timeout } : {}),
          ...maxTokensField(deployment, client),
          configuration: {
            ...NO_OPENAI_ACCOUNT,
            baseURL: `${endpoint}/openai/deployments/${deployment}`,
            defaultQuery: { 'api-version': apiVersion },
            defaultHeaders: { 'api-key': apiKey },
          },
        };
        const responsesFields = azureResponsesFields(fields, { endpoint, deployment, apiVersion });

        return this.recordingUsage('azure_openai', deployment, createOpenAiChatModel({
          fields,
          // #848: without the Responses API a tool call starts on Chat Completions, as before
          ...(client?.toolCalling === 'no_reasoning' || responsesFields ? { toolCalling: client?.toolCalling, responsesFields } : {}),
          capabilityModel: deployment,
          reasoningLevel: config?.reasoningLevel,
          temperature: config?.temperature,
          effortIsDefault: config?.effortIsDefault,
        }).model);
      }

      default:
        throw new BadRequestException(
          `Unsupported LLM provider: ${provider}`,
        );
    }
  }

  /**
   * Legacy path: scan environment variables for enabled providers.
   */
  private getEnabledProvidersFromEnv(): LLMProviderInfo[] {
    const providers: LLMProviderInfo[] = [];
    const defaultProvider = this.configService.get<string>(
      'llm.defaultProvider',
    );

    const openaiKey = this.configService.get<string>('llm.openai.apiKey');
    if (openaiKey) {
      providers.push({
        name: 'openai',
        enabled: true,
        model:
          this.configService.get<string>('llm.openai.model') || 'gpt-4o',
        isDefault: defaultProvider === 'openai',
      });
    }

    const anthropicKey = this.configService.get<string>(
      'llm.anthropic.apiKey',
    );
    if (anthropicKey) {
      providers.push({
        name: 'anthropic',
        enabled: true,
        model:
          this.configService.get<string>('llm.anthropic.model') ||
          'claude-sonnet-4-5-20250929',
        isDefault: defaultProvider === 'anthropic',
      });
    }

    const azureKey = this.configService.get<string>('llm.azure.apiKey');
    const azureEndpoint = this.configService.get<string>(
      'llm.azure.endpoint',
    );
    const azureDeployment = this.configService.get<string>(
      'llm.azure.deployment',
    );
    if (azureKey && azureEndpoint && azureDeployment) {
      providers.push({
        name: 'azure',
        enabled: true,
        model: azureDeployment,
        isDefault: defaultProvider === 'azure',
      });
    }

    return providers;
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

/** The output-token limit as the `maxTokens` field of the OpenAI clients (DA6.1); nothing without a limit. */
function maxTokensField(model: string | undefined, client?: ChatClientOptions): { maxTokens?: number } {
  const maxTokens = outputTokenLimit(model, client?.maxOutputTokens);
  return maxTokens === undefined ? {} : { maxTokens };
}

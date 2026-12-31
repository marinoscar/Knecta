/**
 * What the request of one agent phase carries: the pure part of
 * `LlmService.resolvePhaseConfig`. The upgrade that gives each provider its
 * model (`model-upgrade.planner.ts`, #1387) uses the same rules, so there is
 * one copy of them.
 */
import { getAnthropicCapability, resolveAnthropicRequest, takesLowEffortForQuickSteps } from './anthropic-capabilities';
import type { DataAgentModelPhase, ModelStepConfig } from '../common/types/agent-phases';
import type { LlmModelConfig, PhaseModelConfig, PhaseModelInfo } from './llm.service';
import { getOpenAiCapability, lowestEffort, resolveOpenAiRequest } from './model-capabilities';
import {
  DEFAULT_PROVIDER_EFFORT,
  PHASE_EFFORT_DEFAULTS,
  SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS,
  SEMANTIC_MODEL_STRUCTURED_OUTPUT_PHASES,
  STRUCTURED_OUTPUT_PHASES,
  type SemanticModelPhaseEffortDefault,
} from './phase-defaults';
import { DEFAULT_MODELS, type ProviderType } from './types/provider-config.types';

/** How one agent's phases default their effort and which use structured output. */
export interface PhaseRules {
  effortDefaults: Readonly<Record<string, SemanticModelPhaseEffortDefault>>;
  structuredOutputPhases: ReadonlySet<string>;
}

export const DATA_AGENT_PHASE_RULES: PhaseRules = {
  effortDefaults: PHASE_EFFORT_DEFAULTS,
  structuredOutputPhases: STRUCTURED_OUTPUT_PHASES,
};

export const SEMANTIC_MODEL_PHASE_RULES: PhaseRules = {
  effortDefaults: SEMANTIC_MODEL_PHASE_EFFORT_DEFAULTS,
  structuredOutputPhases: SEMANTIC_MODEL_STRUCTURED_OUTPUT_PHASES,
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The model name a provider's config stands for in lookups and records, or an
 * empty string. For Azure OpenAI this is `model` when it is set, although the
 * address always holds the deployment (`registeredModelName`).
 */
export function configuredModelName(type: ProviderType, config: Record<string, unknown>): string {
  switch (type) {
    case 'databricks':
      // Databricks uses the endpoint name as the model identifier
      return text(config.endpoint) || DEFAULT_MODELS.databricks;
    case 'azure_openai':
      return text(config.model) || text(config.deployment) || DEFAULT_MODELS.azure_openai;
    default:
      // openai, anthropic, snowflake_cortex all use a 'model' field
      return text(config.model) || DEFAULT_MODELS[type] || '';
  }
}

/** `llm_models.model` of the model a provider's config names: the exact name at the provider, so the deployment for Azure OpenAI. */
export function registeredModelName(type: ProviderType, config: Record<string, unknown>): string {
  return type === 'azure_openai' ? text(config.deployment) : configuredModelName(type, config);
}

/**
 * The name an Azure OpenAI deployment is looked up and recorded by: the
 * `model` of the provider's config describes the deployment of that config
 * only. Any other deployment goes by its own name.
 */
export function deploymentLookupName(config: Record<string, unknown>, deployment: string): string {
  return deployment === text(config.deployment) ? text(config.model) || deployment : deployment;
}

/** The model an agent configuration names for a phase, if any. */
export function phaseModelOverride(config: LlmModelConfig | undefined, phase: string): string | undefined {
  return (phase === 'default' ? undefined : config?.phases?.[phase]?.model) || config?.model;
}

/** The Azure OpenAI deployment a registered model's configuration names for a phase, if any. */
export function phaseDeployment(config: LlmModelConfig | undefined, phase: string): string | undefined {
  return (phase === 'default' ? undefined : config?.phases?.[phase]?.deployment) || config?.deployment;
}

/** Settings per step of a model (`llm_models.steps`). */
export type ModelSteps = Partial<Record<DataAgentModelPhase, ModelStepConfig>>;

/**
 * The configuration a registered model runs with. The model name comes from
 * its own step or is left out (the registered model), as does `lookupModel`;
 * effort and temperature
 * come from the step, then from `agentConfigs.dataAgent.<type>` (phase, then
 * provider level).
 */
export function registeredModelConfig(steps: ModelSteps | null | undefined, typeConfig: LlmModelConfig | undefined): LlmModelConfig {
  const phases: Record<string, ModelStepConfig> = {};
  for (const phase of new Set([...Object.keys(steps ?? {}), ...Object.keys(typeConfig?.phases ?? {})])) {
    const step = steps?.[phase as DataAgentModelPhase];
    const configured = typeConfig?.phases?.[phase];
    const reasoningLevel = step?.reasoningLevel || configured?.reasoningLevel;
    const temperature = step?.temperature ?? configured?.temperature;
    phases[phase] = {
      ...(step?.model ? { model: step.model } : {}),
      ...(step?.lookupModel ? { lookupModel: step.lookupModel } : {}),
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
    };
  }
  return {
    ...(typeConfig?.reasoningLevel ? { reasoningLevel: typeConfig.reasoningLevel } : {}),
    ...(typeConfig?.temperature !== undefined ? { temperature: typeConfig.temperature } : {}),
    phases,
  };
}

/**
 * The whole configuration of an answer on a registered model (#1388): its name
 * and `registeredModelConfig`. The provider-level `model` of the Agent
 * configuration takes no part. An Azure OpenAI name is a deployment and goes
 * into `deployment`, the only field that changes the address.
 */
export function registeredAnswerConfig(
  type: string,
  model: string,
  steps: ModelSteps | null | undefined,
  typeConfig: LlmModelConfig | undefined,
): LlmModelConfig {
  const config = registeredModelConfig(steps, typeConfig);
  if (type !== 'azure_openai') return { ...config, model };
  const phases: Record<string, PhaseModelConfig> = {};
  for (const [phase, entry] of Object.entries(config.phases ?? {})) {
    const { model: deployment, ...rest } = entry ?? {};
    phases[phase] = { ...rest, ...(deployment ? { deployment } : {}) };
  }
  return { ...config, deployment: model, phases };
}

/**
 * Resolves one phase: its own entry, then the provider-level values, then the
 * code defaults. `defaultModelName` is the model used when the configuration
 * names none. `info.model` is the name for lookups and records: for a step of
 * an Azure OpenAI model with a `lookupModel`, that one. `deployment` passes
 * through: `defaultModelName` is then the name that deployment is looked up by.
 */
export function resolvePhaseRequest(
  providerType: string,
  defaultModelName: string,
  config: LlmModelConfig | undefined,
  phase: string,
  rules: PhaseRules,
  temperatureBoost?: number,
): { config: LlmModelConfig; info: PhaseModelInfo } {
  const entry = phase === 'default' ? undefined : config?.phases?.[phase];
  const model = phaseModelOverride(config, phase);
  const lookupModel = providerType === 'azure_openai' ? entry?.lookupModel : undefined;
  const deployment = providerType === 'azure_openai' ? phaseDeployment(config, phase) : undefined;
  const modelName = lookupModel || model || defaultModelName;
  const configured = entry?.temperature ?? config?.temperature;
  const temperature =
    temperatureBoost && temperatureBoost > 0
      ? Math.min(1, Math.round(((configured ?? 0) + temperatureBoost) * 100) / 100)
      : configured;
  const openAiLike = providerType === 'openai' || providerType === 'azure_openai';
  const claude = providerType === 'anthropic' ? getAnthropicCapability(modelName) : null;
  // A Claude model whose thinking cannot be switched off thinks little on quick steps
  const quickClaudeEffort = claude && takesLowEffortForQuickSteps(claude) ? 'low' : undefined;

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
        reasoningLevel = openAiLike ? lowestEffort(getOpenAiCapability(modelName)) : quickClaudeEffort;
        effortIsDefault = true;
        break;
      case 'low':
        reasoningLevel = openAiLike ? 'low' : quickClaudeEffort;
        effortIsDefault = true;
        break;
    }
  }

  // Claude models without structured outputs answer through a forced tool call, which refuses thinking
  if (claude && !claude.structuredOutputs && phase !== 'default' && rules.structuredOutputPhases.has(phase)) {
    reasoningLevel = undefined;
  }

  const resolved: LlmModelConfig = {
    ...(model ? { model } : {}),
    ...(deployment ? { deployment } : {}),
    ...(lookupModel ? { lookupModel } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(reasoningLevel ? { reasoningLevel } : {}),
    ...(effortIsDefault ? { effortIsDefault } : {}),
    ...(config?.pinned ? { pinned: config.pinned } : {}),
  };
  return { config: resolved, info: describeRequest(providerType, modelName, resolved) };
}

/** What a request built from `config` carries (mirrors `LlmService.createModelFromDbConfig`). */
function describeRequest(providerType: string, modelName: string, config: LlmModelConfig): PhaseModelInfo {
  if (providerType === 'openai' || providerType === 'azure_openai') {
    const req = resolveOpenAiRequest(modelName, config.reasoningLevel, config.temperature, config.effortIsDefault);
    return { model: modelName, reasoningEffort: req.effort ?? null, temperature: req.temperature };
  }
  if (providerType === 'anthropic') {
    const { thinking, effort, temperature } = resolveAnthropicRequest(modelName, config.reasoningLevel, config.temperature);
    const sent = thinking?.type === 'enabled' ? String(thinking.budget_tokens) : thinking?.type === 'adaptive' ? 'adaptive' : null;
    return { model: modelName, reasoningEffort: effort ?? sent, temperature };
  }
  // Snowflake Cortex, Databricks: no effort control is sent.
  return { model: modelName, reasoningEffort: null, temperature: config.temperature ?? 0 };
}

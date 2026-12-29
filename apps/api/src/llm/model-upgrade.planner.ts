/**
 * The model a provider gets when it has none: at the upgrade that brought
 * `llm_models` (#1387) and when a provider is created. Pure functions; what
 * writes is `provider-models.ts` and `model-upgrade.service.ts`.
 *
 * A provider was one model before, so the plan keeps every request of the
 * Data Agent as it was: the same model, effort and temperature in each phase.
 */
import { DATA_AGENT_PHASES, type DataAgentModelPhase, type ModelStepConfig } from '../common/types/agent-phases';
import type { EnvironmentFacts } from './environment-providers';
import type { LlmModelConfig } from './llm.service';
import {
  configuredModelName,
  DATA_AGENT_PHASE_RULES,
  registeredModelConfig,
  registeredModelName,
  resolvePhaseRequest,
  type ModelSteps,
} from './phase-request';
import { PROVIDER_DISPLAY_NAMES, type ProviderType } from './types/provider-config.types';

export const MODEL_NAME_MAX = 80;

export interface PlannedModel {
  /** The exact name at the provider */
  model: string;
  /** Shown to people */
  name: string;
  /** Only what differs from what applies without it; empty for a provider without Agent configuration */
  steps: ModelSteps;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * `agentConfigs.dataAgent` of a type, under the type's own name only: the entry
 * a chat without a provider runs with. A leftover `azure` entry is not read for
 * an `azure_openai` provider.
 */
export function dataAgentConfigOf(dataAgentConfigs: unknown, type: ProviderType): LlmModelConfig | undefined {
  if (!isObject(dataAgentConfigs)) return undefined;
  const entry = dataAgentConfigs[type];
  return isObject(entry) ? (entry as LlmModelConfig) : undefined;
}

export function modelDisplayName(type: ProviderType, model: string): string {
  return `${PROVIDER_DISPLAY_NAMES[type] ?? type} ${model}`.slice(0, MODEL_NAME_MAX).trimEnd();
}

/** The model of a provider, or null when its config names none (never a guess). */
export function planProviderModel(
  type: ProviderType,
  config: Record<string, unknown>,
  dataAgentConfigs: unknown,
): PlannedModel | null {
  const model = registeredModelName(type, config);
  if (!model) return null;

  const typeConfig = dataAgentConfigOf(dataAgentConfigs, type);
  const lookupName = configuredModelName(type, config);
  const steps: ModelSteps = {};
  if (typeConfig) {
    for (const phase of DATA_AGENT_PHASES) {
      const step = planStep(type, lookupName, typeConfig, phase);
      if (Object.keys(step).length > 0) steps[phase] = step;
    }
  }
  return { model, name: modelDisplayName(type, model), steps };
}

/**
 * The smallest step that keeps the request of a phase. It holds with the
 * stored Agent configuration below it, as it runs, and without: a step does
 * not depend on settings that are taken away later.
 */
function planStep(
  type: ProviderType,
  lookupName: string,
  typeConfig: LlmModelConfig,
  phase: DataAgentModelPhase,
): ModelStepConfig {
  const resolve = (config: LlmModelConfig | undefined) =>
    resolvePhaseRequest(type, lookupName, config, phase, DATA_AGENT_PHASE_RULES);
  const today = resolve(typeConfig);
  // An Azure OpenAI setting never changed the deployment that was called, only the name it was looked up by
  const model: ModelStepConfig =
    today.info.model === lookupName ? {} : type === 'azure_openai' ? { lookupModel: today.info.model } : { model: today.info.model };
  const effort: ModelStepConfig = today.config.reasoningLevel ? { reasoningLevel: today.config.reasoningLevel } : {};
  const temperature: ModelStepConfig = today.config.temperature !== undefined ? { temperature: today.config.temperature } : {};

  const keeps = (step: ModelStepConfig) =>
    [typeConfig, undefined].every((below) => {
      const { info } = resolve(registeredModelConfig({ [phase]: step }, below));
      return info.reasoningEffort === today.info.reasoningEffort && info.temperature === today.info.temperature;
    });
  const complete = { ...model, ...effort, ...temperature };
  return [model, { ...model, ...effort }, { ...model, ...temperature }].find(keeps) ?? complete;
}

/** What the choice of the default reads of a provider. */
export interface DefaultCandidate {
  id: string;
  type: string;
  enabled: boolean;
  isDefault: boolean;
  createdAt: Date;
}

/**
 * The provider that holds the default model, or null when the environment
 * variables answer (or nothing does): the default provider when it is enabled;
 * else the one a request without a provider reaches; else, when the
 * environment cannot answer, the oldest enabled one.
 */
export function chooseDefaultProvider<T extends DefaultCandidate>(providers: readonly T[], environment: EnvironmentFacts): T | null {
  const enabled = providers
    .filter((provider) => provider.enabled)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const reached =
    enabled.find((provider) => provider.isDefault) ?? enabled.find((provider) => provider.type === environment.fallbackType);
  if (reached) return reached;
  return environment.usableTypes.includes(environment.fallbackType) ? null : (enabled[0] ?? null);
}

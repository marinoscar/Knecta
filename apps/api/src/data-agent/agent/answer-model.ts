/**
 * Which model an answer runs on (#1388). The one place that makes an
 * `AnswerModel`: a registered model, or what a caller names itself.
 */
import type { RegisteredModel } from '../../llm/llm-provider.service';
import type { AnswerModel, LlmModelConfig, LlmService } from '../../llm/llm.service';
import { dataAgentConfigOf } from '../../llm/model-upgrade.planner';
import { registeredAnswerConfig } from '../../llm/phase-request';
import { isProviderId, type ProviderRef } from '../../llm/provider-ref';
import type { ProviderType } from '../../llm/types/provider-config.types';
import { resolveDataAgentProviderConfig } from './provider-config';
import type { AnswerModelRecord } from './types';

type Models = Pick<
  LlmService,
  'resolveDefaultModel' | 'resolveProviderModel' | 'resolveProviderType' | 'resolveModelName' | 'getDefaultProvider' | 'getProviderName'
>;

/**
 * The model of a question that names none: a model of the chat's provider when
 * it names one, else the default model. Without a registered model (the
 * environment variables answer) the provider runs as it always did, with
 * `agentConfigs.dataAgent` as a whole.
 */
export async function resolveAnswerModel(
  llm: Models,
  provider: ProviderRef | null | undefined,
  dataAgentConfigs: unknown,
): Promise<AnswerModel> {
  const model = provider ? await llm.resolveProviderModel(provider) : await llm.resolveDefaultModel();
  if (model) return registeredAnswerModel(model, dataAgentConfigs);
  const config = await resolveDataAgentProviderConfig(dataAgentConfigs, provider, {
    getDefaultProviderType: () => llm.getDefaultProvider(),
    resolveProviderType: (ref) => llm.resolveProviderType(ref),
  });
  return namedAnswerModel(llm, provider || undefined, config);
}

/** A registered model with its settings per step; `dataAgentConfigs` gives effort and temperature where a step has none. */
export function registeredAnswerModel(model: RegisteredModel, dataAgentConfigs: unknown): AnswerModel {
  const typeConfig = dataAgentConfigOf(dataAgentConfigs, model.providerType as ProviderType);
  return {
    id: model.modelId,
    name: model.name,
    provider: { type: model.providerType, name: model.providerName },
    ref: model.providerId,
    config: registeredAnswerConfig(model.providerType, model.model, model.steps, typeConfig),
  };
}

/**
 * A provider and a configuration as a caller names them: a benchmark arm, or
 * the environment's provider. Reads no registered model, so nothing of one
 * (its settings per step) can reach the run.
 */
export async function namedAnswerModel(
  llm: Models,
  provider: ProviderRef | undefined,
  config: LlmModelConfig | undefined,
): Promise<AnswerModel> {
  const type = isProviderId(provider) ? await llm.resolveProviderType(provider) : provider || (await llm.getDefaultProvider());
  const providerName = await llm.getProviderName(provider);
  return {
    id: null,
    name: (await llm.resolveModelName(provider, config)) || providerName,
    provider: { type, name: providerName },
    ref: provider,
    config,
  };
}

/** `metadata.answerModel` of a message. */
export const answerModelRecord = ({ id, name, provider }: AnswerModel): AnswerModelRecord => ({ id, name, provider: provider.name });

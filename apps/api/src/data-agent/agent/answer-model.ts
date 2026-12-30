/**
 * Which model an answer runs on (#1388). The one place that makes an
 * `AnswerModel`: a registered model, or what a caller names itself.
 */
import type { RegisteredModel } from '../../llm/llm-provider.service';
import type { AnswerModel, LlmModelConfig, LlmService } from '../../llm/llm.service';
import { dataAgentConfigOf } from '../../llm/model-upgrade.planner';
import { registeredAnswerConfig, type ModelSteps } from '../../llm/phase-request';
import type { PinnedModel } from '../../llm/pinned-model';
import type { PriceOverride } from '../../llm/pricing';
import type { ModelChoice } from '../../llm/model-choice.service';
import { isProviderId, ProviderNotAvailableException, type ProviderRef } from '../../llm/provider-ref';
import type { ProviderType } from '../../llm/types/provider-config.types';
import { resolveDataAgentProviderConfig } from './provider-config';
import type { AnswerModelRecord, DataAgentMessageMetadata } from './types';

type Models = Pick<
  LlmService,
  'resolveModel' | 'resolveDefaultModel' | 'resolveProviderModel' | 'resolveProviderType' | 'resolveModelName' | 'getDefaultProvider' | 'getProviderName'
>;

/**
 * The model `ModelChoiceService` decided for a question (#1393), with its
 * settings. Never another one in its place: refused when it went off since.
 */
export async function resolveAnswerModel(llm: Models, choice: ModelChoice, dataAgentConfigs: unknown): Promise<AnswerModel> {
  const model = await modelOfChoice(llm, choice, dataAgentConfigs);
  return choice.notice ? { ...model, notice: { ...choice.notice, to: model.name } } : model;
}

async function modelOfChoice(llm: Models, { model, ref }: ModelChoice, dataAgentConfigs: unknown): Promise<AnswerModel> {
  if (!model) return resolveProviderAnswerModel(llm, ref, dataAgentConfigs);
  const registered = await llm.resolveModel(model.id);
  if (!registered) throw new ProviderNotAvailableException('This model is switched off or was deleted. Choose another one.');
  return registeredAnswerModel(registered, dataAgentConfigs);
}

/**
 * The model of a question without a registered one: of the provider named,
 * else the default. Without a registered model (the
 * environment variables answer) the provider runs as it always did, with
 * `agentConfigs.dataAgent` as a whole.
 */
async function resolveProviderAnswerModel(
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

/**
 * A benchmark arm on a registered model (#1395): the model and the settings of
 * its provider as the benchmark kept them. `phases` are the arm's own settings
 * per step, over those of the model.
 */
export function pinnedAnswerModel(
  id: string,
  pinned: PinnedModel,
  dataAgentConfigs: unknown,
  phases: LlmModelConfig['phases'],
  priceOverrides: readonly PriceOverride[],
): AnswerModel {
  const steps: ModelSteps = { ...pinned.steps };
  for (const [phase, own] of Object.entries(phases ?? {})) {
    const { lookupModel, ...step } = steps[phase as keyof ModelSteps] ?? {};
    // A `lookupModel` belongs to the step's own deployment
    steps[phase as keyof ModelSteps] = { ...step, ...(lookupModel && !own?.model ? { lookupModel } : {}), ...own };
  }
  const { provider, model, name, addressHash, settings, facts } = pinned;
  const answer = registeredAnswerModel(
    { modelId: id, providerId: provider.id, providerType: provider.type, providerName: provider.name, model, name, steps },
    dataAgentConfigs,
  );
  return { ...answer, config: { ...answer.config, pinned: { addressHash, settings, facts } }, priceOverrides };
}

/** `metadata.answerModel` of a message. */
export const answerModelRecord = ({ id, name, provider }: AnswerModel): AnswerModelRecord => ({ id, name, provider: provider.name });

/** What a message says of its model: which one answered, and whether it took the place of another. */
export const answerModelMetadata = (model: AnswerModel): Pick<DataAgentMessageMetadata, 'answerModel' | 'modelNotice'> => ({
  answerModel: answerModelRecord(model),
  ...(model.notice ? { modelNotice: model.notice } : {}),
});

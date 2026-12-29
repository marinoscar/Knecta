/**
 * Keeps `llm_models` in step with the providers (#1387). The routes of today
 * know a provider and the one model of its config, not its models, so a write
 * of a provider is followed here in the same transaction.
 */
import { Prisma } from '@prisma/client';
import type { EnvironmentFacts } from './environment-providers';
import { chooseDefaultProvider, modelDisplayName, planProviderModel, type PlannedModel } from './model-upgrade.planner';
import { registeredModelName } from './phase-request';
import type { ProviderType } from './types/provider-config.types';

type Tx = Prisma.TransactionClient;

/** What a model takes over from its provider. */
export interface ProviderOfModel {
  id: string;
  type: string;
  enabled: boolean;
  lastTestedAt?: Date | null;
  lastTestResult?: boolean | null;
  lastTestMessage?: string | null;
  lastTestChecks?: unknown;
}

/**
 * One writer of providers and models at a time, until the transaction ends;
 * readers go on. The default is a fact about all rows, the ones being added
 * included, so locking the rows that exist is not enough. Call it first.
 */
export async function lockProviders(tx: Tx): Promise<void> {
  await tx.$executeRaw`LOCK TABLE llm_providers IN SHARE ROW EXCLUSIVE MODE`;
}

/** Gives a provider the model of its config. Null when the config names none. */
export async function createProviderModel(
  tx: Tx,
  provider: ProviderOfModel,
  config: Record<string, unknown>,
  userId: string | null,
): Promise<PlannedModel | null> {
  const settings = await tx.systemSettings.findUnique({ where: { key: 'global' }, select: { value: true } });
  const dataAgentConfigs = (settings?.value as { agentConfigs?: { dataAgent?: unknown } } | null)?.agentConfigs?.dataAgent;
  const plan = planProviderModel(provider.type as ProviderType, config, dataAgentConfigs);
  if (!plan) return null;
  await tx.llmModel.createMany({
    data: [
      {
        providerId: provider.id,
        model: plan.model,
        name: plan.name,
        enabled: provider.enabled,
        ...(Object.keys(plan.steps).length > 0 ? { steps: plan.steps as Prisma.InputJsonValue } : {}),
        lastTestedAt: provider.lastTestedAt ?? null,
        lastTestResult: provider.lastTestResult ?? null,
        lastTestMessage: provider.lastTestMessage ?? null,
        ...(provider.lastTestChecks ? { lastTestChecks: provider.lastTestChecks as Prisma.InputJsonValue } : {}),
        createdByUserId: userId,
        updatedByUserId: userId,
      },
    ],
    skipDuplicates: true,
  });
  return plan;
}

/** A provider before and after an edit; a config is null when it cannot be read. */
export interface ProviderEdit {
  id: string;
  type: string;
  before: { enabled: boolean; config: Record<string, unknown> | null };
  after: { enabled: boolean; config: Record<string, unknown> | null };
}

/**
 * Carries an edit of a provider over to the model that mirrors its config: the
 * name at the provider, the name people see when it was the generated one, and
 * on or off. A model an administrator deleted does not come back.
 */
export async function followProviderEdit(tx: Tx, edit: ProviderEdit, userId: string): Promise<void> {
  const type = edit.type as ProviderType;
  // Its config names no model, so none of its models follows it
  if (type === 'openai_compatible') return;
  const oldName = edit.before.config ? registeredModelName(type, edit.before.config) : null;
  const newName = edit.after.config ? registeredModelName(type, edit.after.config) : null;
  if (oldName === newName && edit.before.enabled === edit.after.enabled) return;

  const models = await tx.llmModel.findMany({ where: { providerId: edit.id }, select: { id: true, model: true, name: true } });
  const mirror = oldName ? models.find((model) => model.model === oldName) : models.length === 1 ? models[0] : undefined;
  if (!mirror) return;

  const renamed = !!newName && newName !== mirror.model && !models.some((model) => model.model === newName);
  const generatedName = mirror.name === modelDisplayName(type, mirror.model);
  await tx.llmModel.update({
    where: { id: mirror.id },
    data: {
      ...(renamed ? { model: newName, ...(generatedName ? { name: modelDisplayName(type, newName) } : {}) } : {}),
      ...(edit.before.enabled !== edit.after.enabled ? { enabled: edit.after.enabled } : {}),
      // The default model is always an enabled one; `settleDefault` chooses the next
      ...(edit.after.enabled ? {} : { isDefault: false }),
      updatedByUserId: userId,
    },
  });
}

/**
 * Makes the default provider and the default model agree after a write: the
 * provider of the default model is the one with `isDefault`. Returns the id of
 * that provider, or null when no provider holds the default.
 */
export async function settleDefault(tx: Tx, environment: EnvironmentFacts): Promise<string | null> {
  const providers = await tx.llmProvider.findMany({
    select: { id: true, type: true, enabled: true, isDefault: true, createdAt: true },
  });
  const chosen = chooseDefaultProvider(providers, environment);

  const models = chosen
    ? await tx.llmModel.findMany({
        where: { providerId: chosen.id, enabled: true },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, isDefault: true },
      })
    : [];
  const model = models.find((candidate) => candidate.isDefault) ?? models[0];
  await tx.llmModel.updateMany({
    where: { isDefault: true, ...(model ? { id: { not: model.id } } : {}) },
    data: { isDefault: false },
  });
  if (model && !model.isDefault) await tx.llmModel.update({ where: { id: model.id }, data: { isDefault: true } });

  if (!chosen) return null;
  if (providers.some((provider) => provider.isDefault && provider.id !== chosen.id)) {
    await tx.llmProvider.updateMany({ where: { isDefault: true, id: { not: chosen.id } }, data: { isDefault: false } });
  }
  if (!chosen.isDefault) await tx.llmProvider.update({ where: { id: chosen.id }, data: { isDefault: true } });
  return chosen.id;
}

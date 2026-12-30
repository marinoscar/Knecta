/**
 * Keeps `llm_models` in step with the providers (#1387), and the one default
 * model (#1390). Every write of a provider or a model takes `lockProviders`
 * first and goes through here for the default, in its own transaction.
 */
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { shareUpgradedModel } from '../access/sharing/upgraded-model';
import type { EnvironmentFacts } from './environment-providers';
import { chooseDefaultProvider, modelDisplayName, planProviderModel, type PlannedModel } from './model-upgrade.planner';
import { registeredModelName } from './phase-request';
import type { ProviderTestChecks } from './provider-test';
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

/** Audits a change of a model with ids, field names and outcomes only: never a name at the provider, a price, an address or a key. */
export async function auditModel(
  tx: Tx,
  userId: string | null,
  action: 'created' | 'updated' | 'enabled' | 'disabled' | 'deleted' | 'default_changed' | 'tested',
  model: { id: string; providerId: string },
  meta: Record<string, Prisma.InputJsonValue | null> = {},
): Promise<void> {
  // The start-up step of the upgrade acts for nobody
  if (!userId) return;
  await tx.auditEvent.create({
    data: { actorUserId: userId, action: `llm_model.${action}`, targetType: 'llm_model', targetId: model.id, meta: { providerId: model.providerId, ...meta } },
  });
}

/** The outcomes of a test for the audit log and the server log. */
export const outcomesOf = ({ connection, structuredOutput, toolCalling }: ProviderTestChecks) => ({
  connection: connection.status,
  structuredOutput: structuredOutput.status,
  toolCalling: toolCalling.status,
});

/**
 * The name a config states itself. Null when it leaves the model to the
 * type's default: an administrator then adds the models by hand.
 */
export function namedModel(type: string, config: Record<string, unknown>): string | null {
  const field = type === 'azure_openai' ? config.deployment : type === 'databricks' ? config.endpoint : config.model;
  return typeof field === 'string' && field.trim() !== '' ? field : null;
}

/** What a config gave a provider. `id` is null when the provider had that model already. */
export interface CreatedModel extends PlannedModel {
  id: string | null;
}

/** Gives a provider the model of its config, for administrators until it is shared. Null when the config names none. */
export async function createProviderModel(
  tx: Tx,
  provider: ProviderOfModel,
  config: Record<string, unknown>,
  userId: string | null,
): Promise<CreatedModel | null> {
  const settings = await tx.systemSettings.findUnique({ where: { key: 'global' }, select: { value: true } });
  const dataAgentConfigs = (settings?.value as { agentConfigs?: { dataAgent?: unknown } } | null)?.agentConfigs?.dataAgent;
  const plan = planProviderModel(provider.type as ProviderType, config, dataAgentConfigs);
  if (!plan) return null;
  const id = randomUUID();
  const { count } = await tx.llmModel.createMany({
    data: [
      {
        id,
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
  if (count === 0) return { ...plan, id: null };
  await auditModel(tx, userId, 'created', { id, providerId: provider.id }, { enabled: provider.enabled });
  return { ...plan, id };
}

/**
 * Finishes the upgrade of a provider from before `llm_models` (#1387), once:
 * its model, shared with everyone, who could choose every provider before
 * (#1392), and the marker. A model that is there already was made by a person:
 * it is not shared. False when the config names no model.
 */
export async function upgradeProvider(tx: Tx, provider: ProviderOfModel, config: Record<string, unknown>, userId: string | null): Promise<boolean> {
  const model = await createProviderModel(tx, provider, config, userId);
  if (!model) return false;
  if (model.id) await shareUpgradedModel(tx, model.id, userId);
  await tx.llmProvider.update({ where: { id: provider.id }, data: { modelsUpgradePending: false } });
  return true;
}

/** A provider before and after an edit; a config is null when it cannot be read. */
export interface ProviderEdit {
  id: string;
  type: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/**
 * Carries an edit of a provider over to the model that mirrors its config: the
 * name at the provider, and the name people see when it was the generated one.
 * A model an administrator deleted does not come back. On or off is not
 * carried over (#1390): a model of a provider that is off cannot be used, and
 * switching the provider on switches no model on that nobody tested.
 */
export async function followProviderEdit(tx: Tx, edit: ProviderEdit, userId: string): Promise<void> {
  const type = edit.type as ProviderType;
  const oldName = edit.before ? registeredModelName(type, edit.before) : null;
  // A config that no longer names a model says nothing about the registered one
  const newName = edit.after ? namedModel(type, edit.after) : null;
  if (!newName || oldName === newName) return;

  const models = await tx.llmModel.findMany({ where: { providerId: edit.id }, select: { id: true, model: true, name: true } });
  const mirror = oldName ? models.find((model) => model.model === oldName) : models.length === 1 ? models[0] : undefined;
  if (!mirror || models.some((model) => model.model === newName)) return;

  const generatedName = mirror.name === modelDisplayName(type, mirror.model);
  await tx.llmModel.update({
    where: { id: mirror.id },
    data: { model: newName, ...(generatedName ? { name: modelDisplayName(type, newName) } : {}), updatedByUserId: userId },
  });
  await auditModel(tx, userId, 'updated', { id: mirror.id, providerId: edit.id }, { fields: generatedName ? ['model', 'name'] : ['model'] });
}

/** The order of the models of a provider. */
export const MODEL_ORDER = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.LlmModelOrderByWithRelationInput[];

/**
 * Makes a model the default one, and its provider the default provider. The
 * caller made sure that both are enabled.
 */
export async function makeDefault(tx: Tx, model: { id: string; providerId: string }, userId: string | null): Promise<void> {
  const previous = await tx.llmModel.findFirst({ where: { isDefault: true }, select: { id: true } });
  if (previous?.id !== model.id) {
    // Taken away first: the index allows one default at any moment
    await tx.llmModel.updateMany({ where: { isDefault: true, id: { not: model.id } }, data: { isDefault: false } });
    await tx.llmModel.update({ where: { id: model.id }, data: { isDefault: true } });
    await auditModel(tx, userId, 'default_changed', model, { previousModelId: previous?.id ?? null });
  }
  await tx.llmProvider.updateMany({ where: { isDefault: true, id: { not: model.providerId } }, data: { isDefault: false } });
  await tx.llmProvider.updateMany({ where: { isDefault: false, id: model.providerId }, data: { isDefault: true } });
}

/**
 * Makes the default provider and the default model agree after a write of a
 * provider. Returns the id of the default provider, or null when none is.
 *
 * While a provider that is on has a model that is on, one of those is the
 * default. The one exception is a deployment whose environment variables
 * answer (`chooseDefaultProvider`): a write of a provider does not end that.
 */
export async function settleDefault(tx: Tx, environment: EnvironmentFacts, userId: string | null = null): Promise<string | null> {
  const providers = await tx.llmProvider.findMany({
    select: { id: true, type: true, enabled: true, isDefault: true, createdAt: true, modelsUpgradePending: true },
  });
  const models = await tx.llmModel.findMany({
    where: { enabled: true, provider: { enabled: true } },
    orderBy: MODEL_ORDER,
    select: { id: true, providerId: true, isDefault: true },
  });
  // One that still waits for its model keeps its place: the start-up step takes the providers one by one
  const usable = providers.filter((p) => p.modelsUpgradePending || models.some((model) => model.providerId === p.id));
  const chosen = chooseDefaultProvider(usable, environment) ?? (usable.length > 0 ? null : chooseDefaultProvider(providers, environment));
  if (!chosen) return null;

  const own = models.filter((model) => model.providerId === chosen.id);
  const model = own.find((candidate) => candidate.isDefault) ?? own[0];
  if (model) {
    await makeDefault(tx, model, userId);
  } else {
    await tx.llmModel.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    await tx.llmProvider.updateMany({ where: { isDefault: true, id: { not: chosen.id } }, data: { isDefault: false } });
    await tx.llmProvider.updateMany({ where: { isDefault: false, id: chosen.id }, data: { isDefault: true } });
  }
  return chosen.id;
}

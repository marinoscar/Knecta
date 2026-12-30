// The registered models the new benchmark form offers (MDL.9, #1395;
// docs/specs/BENCHMARKS.md §11.2). An administrator of the providers gets every
// model, those that are off too; anyone else only the models they can use now.
import type { LLMProviderInfo } from '../../../types';
import type { BenchmarkArmSummary } from '../../../types/benchmarks';
import { api, getAdminLlmProviders } from '../../../services/api';
import { ApiError } from '../../../services/http';

export interface ModelOption {
  id: string;
  /** The display name. */
  name: string;
  providerId: string;
  providerName: string;
  isDefault: boolean;
  /** Nobody can choose it in the Data Agent; a benchmark can still run on it. */
  off: boolean;
  /** Why no benchmark can run on it now; null when one can. */
  unavailable: string | null;
}

export interface ModelCatalogue {
  models: ModelOption[];
  /** Every registered model is listed: one that is not there is gone. */
  complete: boolean;
  /** No list could be read. */
  failed: boolean;
}

export const NO_MODELS: ModelCatalogue = { models: [], complete: false, failed: false };

/** `GET /api/llm/models`: the models that are on, of providers that are on, that the person can use. */
interface UsableModel {
  id: string;
  name: string;
  provider: { id: string; name: string };
  isDefault: boolean;
}

/** `canManage`: the person has `llm_providers:write`, which the administrator's list needs. Never rejects. */
export async function loadModels(canManage: boolean): Promise<ModelCatalogue> {
  if (canManage) {
    try {
      const { providers } = await getAdminLlmProviders();
      const models = providers.flatMap((p) =>
        p.models.map((m) => ({
          id: m.id,
          name: m.name,
          providerId: p.id,
          providerName: p.name,
          isDefault: m.isDefault,
          off: !m.enabled,
          unavailable: p.enabled ? null : `${p.name} is off. Turn the provider on to use its models.`,
        })),
      );
      return { models, complete: true, failed: false };
    } catch {
      // The list of usable models below still serves.
    }
  }
  try {
    const { models } = await api.get<{ models: UsableModel[] }>('/llm/models');
    return {
      models: models.map((m) => ({ id: m.id, name: m.name, providerId: m.provider.id, providerName: m.provider.name, isDefault: m.isDefault, off: false, unavailable: null })),
      complete: false,
      failed: false,
    };
  } catch {
    return { models: [], complete: false, failed: true };
  }
}

/** The models by provider, in the order the API gives them. */
export function modelsByProvider(models: readonly ModelOption[]): Array<{ id: string; name: string; models: ModelOption[] }> {
  const groups = new Map<string, { id: string; name: string; models: ModelOption[] }>();
  for (const m of models) {
    const group = groups.get(m.providerId) ?? { id: m.providerId, name: m.providerName, models: [] };
    group.models.push(m);
    groups.set(m.providerId, group);
  }
  return [...groups.values()];
}

/** Environment providers have no id: this one stands for `provider` in the form. */
const ENVIRONMENT = 'environment:';

/** The enabled providers, each with an id and a type (the environment's have only a name). */
export function withProviderIds(providers: readonly LLMProviderInfo[]): LLMProviderInfo[] {
  return providers.filter((p) => p.enabled !== false).map((p) => ({ ...p, id: p.id ?? `${ENVIRONMENT}${p.name}`, type: p.type ?? p.name }));
}

/** How an arm names its provider: by id, or by name for one of the environment. */
export function providerRef(providerId: string): { provider: string } | { providerId: string } {
  return providerId.startsWith(ENVIRONMENT) ? { provider: providerId.slice(ENVIRONMENT.length) } : { providerId };
}

/** An arm of the form, as an error can name it. */
type NamedArm = Pick<BenchmarkArmSummary, 'modelId'> & { modelName?: string };

/**
 * A plain sentence for a refusal about a registered model, which the API names
 * by id; null for any other error.
 */
export function modelRefusalText(err: unknown, arms: readonly NamedArm[], models: readonly ModelOption[]): string | null {
  if (!(err instanceof ApiError)) return null;
  const stated = (err.details as { modelId?: unknown } | undefined)?.modelId;
  const arm = arms.find((a) => !!a.modelId && (a.modelId === stated || err.message.includes(a.modelId)));
  const name = models.find((m) => m.id === arm?.modelId)?.name ?? arm?.modelName;
  if (err.code === 'MODEL_NOT_FOUND') return `${name ? `The model ${name}` : 'A model of an arm'} is no longer registered. Choose another model for that arm.`;
  if (err.code === 'PROVIDER_NOT_CONFIGURED' && arm) {
    return `${name ? `The provider of ${name}` : 'The provider of a model'} is off, or its settings cannot be read. Check the provider, or choose another model.`;
  }
  return null;
}

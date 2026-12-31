// Which model a question starts with (#1394), and the shape the question box shows. Pure functions
// and one browser key: the server decides whenever the person made no choice here.
import type { AvailableModel } from '../../types';

/** The model last chosen in a question box of this browser. */
export const LAST_MODEL_STORAGE_KEY = 'knecta.ask.modelId';

export function readLastModelId(): string | null {
  try {
    return window.localStorage.getItem(LAST_MODEL_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeLastModelId(id: string): void {
  try {
    window.localStorage.setItem(LAST_MODEL_STORAGE_KEY, id);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this visit only.
  }
}

/** The first of these ids that is still among the models. */
export function firstUsable(models: readonly AvailableModel[], ids: ReadonlyArray<string | null | undefined>): AvailableModel | null {
  for (const id of ids) {
    const model = id ? models.find((m) => m.id === id) : undefined;
    if (model) return model;
  }
  return null;
}

export const platformDefault = (models: readonly AvailableModel[]): AvailableModel | null => models.find((m) => m.isDefault) ?? models[0] ?? null;

/**
 * Whether the next question can search the web. The model is the first usable one of `ids`, else the
 * default one, as the server picks it; with neither, `defaultWebSearch` speaks. Only a stated "no"
 * counts: while the list is loading, or cannot be read, nothing is claimed.
 */
export function webSearchSupported(
  models: readonly AvailableModel[],
  ids: ReadonlyArray<string | null | undefined>,
  defaultWebSearch: boolean | undefined,
): boolean {
  const model = firstUsable(models, ids) ?? models.find((m) => m.isDefault);
  return (model ? model.webSearch : defaultWebSearch) !== false;
}

/**
 * The model of a new chat: the choice made in the box, the person's own default, the one last used in
 * this browser, the platform's default. `send` says whether the server has to be told: it knows the
 * two defaults itself, and with one model there is nothing to choose.
 */
export function modelOfNewChat(
  models: readonly AvailableModel[],
  { chosenId, ownDefaultId, lastUsedId }: { chosenId?: string | null; ownDefaultId?: string | null; lastUsedId?: string | null },
): { model: AvailableModel | null; send: boolean } {
  if (models.length < 2) return { model: models[0] ?? null, send: false };
  const chosen = firstUsable(models, [chosenId]);
  if (chosen) return { model: chosen, send: true };
  const own = firstUsable(models, [ownDefaultId]);
  if (own) return { model: own, send: false };
  const last = firstUsable(models, [lastUsedId]);
  if (last) return { model: last, send: true };
  return { model: platformDefault(models), send: false };
}

export interface ModelGroup {
  id: string;
  name: string;
  models: AvailableModel[];
}

/** The models under their providers, both in the order the API gives. */
export function groupByProvider(models: readonly AvailableModel[]): ModelGroup[] {
  const groups = new Map<string, ModelGroup>();
  for (const model of models) {
    const { id, name } = model.provider;
    if (!groups.has(id)) groups.set(id, { id, name, models: [] });
    groups.get(id)!.models.push(model);
  }
  return [...groups.values()];
}

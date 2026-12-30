/**
 * The semantic model of an ontology, as the API names it (ACC.6, #1380;
 * docs/specs/ACCESS-CONTROL.md, "Ontologies"). A person can have an ontology
 * without its semantic model: they are told that there is one, and neither its
 * id nor its name. Every answer that names one goes through here.
 */
import type { AccessActor } from '../access/access-actor';
import type { AccessService } from '../access/access.service';

/** A semantic model the reader has no access to. */
export interface HiddenSemanticModel {
  hidden: true;
}

type NamesModel = { semanticModel: { id: string } | null; semanticModelId?: string | null };

/** An answer as its reader may see it. A hidden model takes `semanticModelId` with it: absent, never null, which says that there is none. */
export type AsSeen<T extends NamesModel> = Omit<T, 'semanticModel' | 'semanticModelId'> & {
  semanticModel: T['semanticModel'] | HiddenSemanticModel;
  semanticModelId?: string | null;
};

/** The items of one answer, with the models the reader may use. One query for all; none when no item names a model. */
export async function withVisibleModels<T extends NamesModel>(access: Pick<AccessService, 'levelsOf'>, reader: AccessActor, items: readonly T[]): Promise<AsSeen<T>[]> {
  const ids = [...new Set(items.flatMap(({ semanticModel }) => (semanticModel ? [semanticModel.id.toLowerCase()] : [])))];
  const visible = ids.length > 0 ? await access.levelsOf(reader, 'semantic_model', ids) : new Map<string, unknown>();
  return items.map((item) => {
    if (!item.semanticModel || visible.has(item.semanticModel.id.toLowerCase())) return item;
    const { semanticModelId: _id, semanticModel: _model, ...rest } = item;
    return { ...rest, semanticModel: { hidden: true } };
  });
}

export async function withVisibleModel<T extends NamesModel>(access: Pick<AccessService, 'levelsOf'>, reader: AccessActor, item: T): Promise<AsSeen<T>> {
  return (await withVisibleModels(access, reader, [item]))[0];
}

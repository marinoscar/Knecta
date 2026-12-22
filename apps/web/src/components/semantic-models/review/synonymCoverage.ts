/**
 * SMS.4 (#463): which fields of a semantic model have no synonyms, counted
 * from the Ossie document the page already holds. Pure.
 *
 * Why the document: it is loaded with the model, refreshed after every write,
 * and holds exactly the fields the bulk route targets by default (a rejected
 * field is removed from the document; an out-of-model one is not in it). The
 * run report's `describe.fieldsWithoutSynonyms` goes stale after the first
 * edit, and the element list cannot filter on synonyms.
 */

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function hasSynonyms(field: unknown): boolean {
  if (!isObj(field) || !isObj(field.ai_context)) return false;
  const list = field.ai_context.synonyms;
  return Array.isArray(list) && list.some((s) => typeof s === 'string' && s.trim() !== '');
}

export interface SynonymCoverage {
  /** Fields with no synonym. */
  fields: number;
  /** Datasets with at least one such field. */
  datasets: number;
  /** Per dataset name: its fields with no synonym. */
  byDataset: Map<string, number>;
}

export function synonymCoverage(doc: unknown): SynonymCoverage {
  const byDataset = new Map<string, number>();
  let fields = 0;
  const def = isObj(doc) && Array.isArray(doc.semantic_model) ? doc.semantic_model[0] : null;
  const datasets = isObj(def) && Array.isArray(def.datasets) ? def.datasets : [];
  for (const ds of datasets) {
    if (!isObj(ds) || typeof ds.name !== 'string' || !Array.isArray(ds.fields)) continue;
    const missing = ds.fields.filter((f) => isObj(f) && typeof f.name === 'string' && !hasSynonyms(f)).length;
    if (missing > 0) {
      byDataset.set(ds.name, missing);
      fields += missing;
    }
  }
  return { fields, datasets: byDataset.size, byDataset };
}

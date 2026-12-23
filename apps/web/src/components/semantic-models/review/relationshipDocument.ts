/**
 * A relationship inside the Ossie document of a semantic model (SMQ.13): find
 * it by its element key, the relationship name. Pure.
 */

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The relationship's own Ossie object, or null when it is not in the document (a rejected proposal). */
export function findRelationship(doc: unknown, key: string): Obj | null {
  const def = isObj(doc) && Array.isArray(doc.semantic_model) ? doc.semantic_model[0] : null;
  const list = isObj(def) && Array.isArray(def.relationships) ? def.relationships : [];
  const r = list.find((x: unknown) => isObj(x) && x.name === key);
  return isObj(r) ? r : null;
}

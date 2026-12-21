/**
 * A relationship inside the Ossie document of a semantic model (SMQ.13): find
 * it by its element key (the relationship name), list the fields of its two
 * datasets, and write an edit of its columns and cardinality into a copy.
 * Pure. The API validates and stores the edited document
 * (`PATCH /semantic-models/:id` with `If-Match`); a changed join reads
 * `not_checked` there until its proof runs again.
 */

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type Cardinality = 'many_to_one' | 'one_to_one';

export interface RelationshipEdit {
  /** Column pairs: `from` of the first dataset, `to` of the second. */
  pairs: { from: string; to: string }[];
  cardinality: Cardinality;
}

function definition(doc: unknown): Obj | null {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model)) return null;
  const def = doc.semantic_model[0];
  return isObj(def) ? def : null;
}

/** The relationship's own Ossie object, or null when it is not in the document (a rejected proposal). */
export function findRelationship(doc: unknown, key: string): Obj | null {
  const def = definition(doc);
  const list = def && Array.isArray(def.relationships) ? def.relationships : [];
  const r = list.find((x: unknown) => isObj(x) && x.name === key);
  return isObj(r) ? r : null;
}

/** The field names of a dataset of the document. */
export function datasetFields(doc: unknown, dataset: string): string[] {
  const def = definition(doc);
  const ds = def && Array.isArray(def.datasets) ? def.datasets.find((d: unknown) => isObj(d) && d.name === dataset) : null;
  return isObj(ds) && Array.isArray(ds.fields) ? ds.fields.filter((f: unknown) => isObj(f) && typeof f.name === 'string').map((f: Obj) => f.name as string) : [];
}

/** The Knecta extension values of an element (`custom_extensions`, vendor COMMON, `{ knecta: {...} }`). */
function knectaEntry(el: Obj): { index: number; values: Obj } {
  const list: unknown[] = Array.isArray(el.custom_extensions) ? el.custom_extensions : [];
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    if (!isObj(e) || typeof e.data !== 'string') continue;
    try {
      const parsed = JSON.parse(e.data);
      if (isObj(parsed) && isObj(parsed.knecta)) return { index: i, values: parsed.knecta };
    } catch {
      // not Knecta's
    }
  }
  return { index: -1, values: {} };
}

/** The form's starting values. */
export function relationshipEditValues(rel: Obj | null): RelationshipEdit {
  const from: unknown[] = Array.isArray(rel?.from_columns) ? rel!.from_columns : [];
  const to: unknown[] = Array.isArray(rel?.to_columns) ? rel!.to_columns : [];
  const pairs = from.map((f, i) => ({ from: typeof f === 'string' ? f : '', to: typeof to[i] === 'string' ? (to[i] as string) : '' }));
  const c = rel ? knectaEntry(rel).values.cardinality : undefined;
  return { pairs: pairs.length > 0 ? pairs : [{ from: '', to: '' }], cardinality: c === 'one_to_one' ? 'one_to_one' : 'many_to_one' };
}

/** The edit changes the join (a column pair or the cardinality). */
export function joinChanged(before: RelationshipEdit, after: RelationshipEdit): boolean {
  if (before.cardinality !== after.cardinality || before.pairs.length !== after.pairs.length) return true;
  return before.pairs.some((p, i) => p.from !== after.pairs[i].from || p.to !== after.pairs[i].to);
}

/**
 * A copy of the document with the relationship's columns and cardinality
 * changed. The cardinality and `check_status: not_checked` go in the Knecta
 * extension (Ossie 0.1.1 has no cardinality). Throws when the relationship
 * is not in the document.
 */
export function applyRelationshipEdit(doc: unknown, key: string, edit: RelationshipEdit): Obj {
  const copy = JSON.parse(JSON.stringify(doc)) as Obj;
  const rel = findRelationship(copy, key);
  if (!rel) throw new Error(`Relationship ${key} is not in the model`);
  if (!joinChanged(relationshipEditValues(rel), edit)) return copy;
  rel.from_columns = edit.pairs.map((p) => p.from);
  rel.to_columns = edit.pairs.map((p) => p.to);
  const { index, values } = knectaEntry(rel);
  const entry = { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { ...values, cardinality: edit.cardinality, check_status: 'not_checked' } }) };
  const list: unknown[] = Array.isArray(rel.custom_extensions) ? [...rel.custom_extensions] : [];
  if (index >= 0) list[index] = entry;
  else list.push(entry);
  rel.custom_extensions = list;
  return copy;
}

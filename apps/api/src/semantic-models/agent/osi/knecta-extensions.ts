/**
 * Knecta-only values in an Ossie 0.1.1 document (SMQ.4, #312).
 *
 * Ossie gives vendor data one home: `custom_extensions`, a list of
 * `{ vendor_name, data }` where `data` is a JSON string. `ai_context` is read
 * by AI consumers as instructions, so Knecta's own values (column type,
 * primary key flag, sample values, join column types, discovery source,
 * confidence, overlap ratio, and the dataset label the 0.1.1 dataset has no
 * key for) live in one extension per element:
 *
 *   custom_extensions:
 *     - vendor_name: COMMON
 *       data: '{"knecta":{"data_type":"integer","is_primary_key":true}}'
 *
 * `vendor_name` is `COMMON` because the 0.1.1 schema allows only its enum
 * (COMMON, SNOWFLAKE, SALESFORCE, DBT, DATABRICKS, GOODDATA); a `knecta`
 * vendor name would fail the schema. The `knecta` key inside `data` marks the
 * entry as Knecta's.
 *
 * Models stored before SMQ.4 keep these values inside `ai_context` (and the
 * dataset `label` at the top of the dataset). Every reader goes through
 * `knectaValue` / `withKnectaInline`, which accept both places, extension
 * first.
 */

export const KNECTA_EXTENSION_VENDOR = 'COMMON';
export const KNECTA_EXTENSION_KEY = 'knecta';

/** Knecta keys written inside a field's `ai_context` before SMQ.4. */
export const KNECTA_FIELD_KEYS = ['data_type', 'is_primary_key', 'sample_data'] as const;
/** Knecta keys written inside a relationship's `ai_context` before SMQ.4. */
export const KNECTA_RELATIONSHIP_KEYS = ['column_types', 'source', 'confidence', 'overlap_ratio'] as const;
/** Knecta keys written at the top of a dataset (not allowed by the 0.1.1 schema). */
export const KNECTA_DATASET_KEYS = ['label'] as const;

type Obj = Record<string, unknown>;

function isObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseKnectaData(entry: unknown): Obj | null {
  if (!isObject(entry) || typeof entry.data !== 'string') return null;
  const vendor = typeof entry.vendor_name === 'string' ? entry.vendor_name.toUpperCase() : '';
  if (vendor !== KNECTA_EXTENSION_VENDOR && vendor !== 'KNECTA') return null;
  try {
    const parsed = JSON.parse(entry.data);
    return isObject(parsed) && isObject(parsed[KNECTA_EXTENSION_KEY]) ? (parsed[KNECTA_EXTENSION_KEY] as Obj) : null;
  } catch {
    return null;
  }
}

function knectaEntryIndex(element: Obj): number {
  const list = element.custom_extensions;
  if (!Array.isArray(list)) return -1;
  return list.findIndex((e) => parseKnectaData(e) !== null);
}

/** The Knecta extension values of an element (empty object when none). */
export function readKnectaExtension(element: unknown): Obj {
  if (!isObject(element)) return {};
  const i = knectaEntryIndex(element);
  if (i < 0) return {};
  return { ...(parseKnectaData((element.custom_extensions as unknown[])[i]) as Obj) };
}

/**
 * One Knecta value of an element: the extension first, then the pre-SMQ.4
 * place (`ai_context.<key>`, or the element's own key for a dataset `label`).
 */
export function knectaValue(element: unknown, key: string): unknown {
  if (!isObject(element)) return undefined;
  const ext = readKnectaExtension(element);
  if (ext[key] !== undefined) return ext[key];
  if (isObject(element.ai_context) && element.ai_context[key] !== undefined) return element.ai_context[key];
  if ((KNECTA_DATASET_KEYS as readonly string[]).includes(key) && element[key] !== undefined) return element[key];
  return undefined;
}

/** A dataset's display label, wherever it is stored. */
export function datasetLabel(dataset: unknown): string | undefined {
  const v = knectaValue(dataset, 'label');
  return typeof v === 'string' ? v : undefined;
}

/**
 * Merge `values` into the Knecta extension of one element (created when
 * missing). Mutates the element. Used by `check_metrics` (SMQ.8) to record a
 * field's `default_aggregation`.
 */
export function setKnectaValues(element: Obj, values: Obj): void {
  writeKnectaExtension(element, values);
}

function writeKnectaExtension(element: Obj, values: Obj): void {
  const list: unknown[] = Array.isArray(element.custom_extensions) ? [...element.custom_extensions] : [];
  const i = list.findIndex((e) => parseKnectaData(e) !== null);
  const merged = { ...(i >= 0 ? (parseKnectaData(list[i]) as Obj) : {}), ...values };
  const entry = { vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: merged }) };
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  element.custom_extensions = list;
}

/** Move the given `ai_context` keys of one element into its Knecta extension. Returns the keys moved. */
function moveAiContextKeys(element: Obj, keys: readonly string[]): string[] {
  if (!isObject(element.ai_context)) return [];
  const ctx = element.ai_context;
  const moved: Obj = {};
  for (const k of keys) {
    if (k in ctx) {
      if (ctx[k] !== undefined) moved[k] = ctx[k];
      delete ctx[k];
    }
  }
  const names = Object.keys(moved);
  if (names.length > 0) writeKnectaExtension(element, moved);
  return names;
}

export interface KnectaMoveSummary {
  /** Elements whose Knecta values were moved to the extension. */
  elements: number;
  /** Values moved in total. */
  values: number;
}

/**
 * Move every Knecta-only value of an Ossie document into the Knecta extension
 * of its element. Mutates the document. Values already in the extension stay;
 * a moved value replaces an extension value of the same key.
 */
export function moveKnectaDataToExtensions(document: unknown): KnectaMoveSummary {
  const summary: KnectaMoveSummary = { elements: 0, values: 0 };
  if (!isObject(document) || !Array.isArray(document.semantic_model)) return summary;
  const count = (n: number) => {
    if (n > 0) {
      summary.elements += 1;
      summary.values += n;
    }
  };
  for (const def of document.semantic_model) {
    if (!isObject(def)) continue;
    for (const ds of Array.isArray(def.datasets) ? def.datasets : []) {
      if (!isObject(ds)) continue;
      const top: Obj = {};
      for (const k of KNECTA_DATASET_KEYS) {
        if (k in ds) {
          if (ds[k] !== undefined) top[k] = ds[k];
          delete ds[k];
        }
      }
      if (Object.keys(top).length > 0) writeKnectaExtension(ds, top);
      count(Object.keys(top).length);
      for (const field of Array.isArray(ds.fields) ? ds.fields : []) {
        if (isObject(field)) count(moveAiContextKeys(field, KNECTA_FIELD_KEYS).length);
      }
    }
    for (const rel of Array.isArray(def.relationships) ? def.relationships : []) {
      if (isObject(rel)) count(moveAiContextKeys(rel, KNECTA_RELATIONSHIP_KEYS).length);
    }
  }
  return summary;
}

/**
 * A copy of one element (dataset with its fields, field or relationship) in the
 * pre-SMQ.4 shape: Knecta values back inside `ai_context` (dataset `label` at
 * the top) and the Knecta extension removed. The ontology graph builder stores
 * this shape, so every reader of the graph (grounding, the Data Agent guards,
 * the value index, MCP) and every prompt see what they saw before SMQ.4.
 * An element without a Knecta extension is returned unchanged (same object).
 */
export function withKnectaInline<T>(element: T, kind: 'dataset' | 'field' | 'relationship'): T {
  if (!isObject(element)) return element;
  let out: Obj = element;
  if (kind === 'dataset' && Array.isArray(element.fields)) {
    const fields = element.fields.map((f) => withKnectaInline(f, 'field'));
    if (fields.some((f, i) => f !== (element.fields as unknown[])[i])) out = { ...out, fields };
  }
  const i = knectaEntryIndex(element);
  if (i < 0) return out as T;
  const ext = parseKnectaData((element.custom_extensions as unknown[])[i]) as Obj;
  const rest = (element.custom_extensions as unknown[]).filter((_, j) => j !== i);
  const copy: Obj = { ...out };
  if (rest.length > 0) copy.custom_extensions = rest;
  else delete copy.custom_extensions;

  const ctxValues: Obj = { ...ext };
  if (kind === 'dataset') {
    for (const k of KNECTA_DATASET_KEYS) {
      if (ctxValues[k] !== undefined && copy[k] === undefined) {
        // Keep the pre-SMQ.4 key order: label right after source.
        const ordered: Obj = {};
        for (const [key, v] of Object.entries(copy)) {
          ordered[key] = v;
          if (key === 'source') ordered[k] = ctxValues[k];
        }
        if (!(k in ordered)) ordered[k] = ctxValues[k];
        for (const key of Object.keys(copy)) delete copy[key];
        Object.assign(copy, ordered);
      }
      delete ctxValues[k];
    }
  }
  if (Object.keys(ctxValues).length > 0) {
    const ctx = copy.ai_context;
    const base: Obj = isObject(ctx)
      ? { ...ctx }
      : typeof ctx === 'string'
        ? { [kind === 'relationship' ? 'notes' : 'instructions']: ctx }
        : {};
    copy.ai_context = { ...base, ...ctxValues };
  }
  return copy as T;
}

/**
 * The whole document in the pre-SMQ.4 shape, for comparisons: every dataset
 * and relationship through `withKnectaInline`, and the root `version` left
 * out. A model stored before SMQ.4 comes back equal to itself, so its hash
 * (`hashSemanticModel`) does not change when the backfill or a save moves its
 * Knecta values: an ontology built from it is not reported out of date, and a
 * benchmark suite's gold copy stays "factory". Never stored.
 */
export function inlineKnectaDocument(document: unknown): unknown {
  if (!isObject(document) || !Array.isArray(document.semantic_model)) return document;
  const { version: _version, ...rest } = document;
  return {
    ...rest,
    semantic_model: document.semantic_model.map((def) => {
      if (!isObject(def)) return def;
      const out: Obj = { ...def };
      if (Array.isArray(def.datasets)) out.datasets = def.datasets.map((d) => withKnectaInline(d, 'dataset'));
      if (Array.isArray(def.relationships)) out.relationships = def.relationships.map((r) => withKnectaInline(r, 'relationship'));
      return out;
    }),
  };
}

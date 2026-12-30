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

/**
 * Display-only Knecta keys (SMQ.19, #482): the business domains of a model
 * (`domains` on `semantic_model[0]`) and the domain of a dataset (`domain`,
 * `domain_reason`). They group datasets on screen and say nothing about the
 * data, so they are left out of the inline shape (`withKnectaInline`,
 * `inlineKnectaDocument`). That keeps them out of:
 * - `hashSemanticModel`: moving a dataset to another domain does not make an
 *   ontology "out of date";
 * - the element content compare: a domain change does not mark a dataset
 *   element as edited by a person;
 * - `ai_context`, the Neo4j dataset nodes and every Data Agent prompt.
 * Read and write them with `domains/domain-document.ts` only.
 *
 * `cross_source` on a relationship (#645) says that its datasets are in two
 * connections. The datasets say so already, so it is information only.
 */
export const KNECTA_DISPLAY_ONLY_KEYS = {
  model: ['domains'],
  dataset: ['domain', 'domain_reason'],
  relationship: ['cross_source'],
} as const;

type DisplayOnlyKind = keyof typeof KNECTA_DISPLAY_ONLY_KEYS;

/**
 * Knecta keys that only say how a value is shown (NF.4, #1488): the number
 * format of a field or a metric. They are left out of the inline shape, so
 * they never change the model hash, the ontology graph, a prompt or what a
 * regeneration compares. Unlike the display-only keys, a change of one is an
 * edit of the element: `keepPresentation` keeps them, in an extension of their
 * own. Read a format with `number-format-value.ts`.
 */
export const KNECTA_PRESENTATION_KEYS = {
  field: ['number_format'],
  metric: ['number_format'],
} as const;

type PresentationKind = keyof typeof KNECTA_PRESENTATION_KEYS;

/**
 * Knecta keys that say which table an element is (#639): `source_key`, the
 * source of the model a table dataset belongs to; and, for a query dataset
 * (#668), `source_kind` (`"query"`) and `source_keys`, the sources its query
 * reads. They are part of the model hash and of an element's content, since
 * another source is other data, but they are never merged into `ai_context`,
 * so no prompt reads them from there. The query itself is the `source` text,
 * never a value here. Read and write them with `sources/dataset-source.ts`
 * only.
 */
export const KNECTA_IDENTITY_KEYS = ['source_key', 'source_kind', 'source_keys'] as const;

export interface KnectaInlineOptions {
  /**
   * Keep the identity keys, in a Knecta extension that holds none of the
   * inlined values. For a hash, a content compare and a document that is
   * stored again; without it they are left out.
   */
  keepIdentity?: boolean;
  /**
   * Keep the display-only keys, in a Knecta extension that holds nothing
   * else. For a document that is edited and stored again (the base of a
   * regeneration), so the domains survive the round trip. Never for a hash,
   * a content compare or a prompt.
   */
  keepDisplayOnly?: boolean;
  /**
   * Keep the presentation keys (`KNECTA_PRESENTATION_KEYS`), in a Knecta
   * extension of their own. For edit detection, change history and a document
   * that is stored again; implied by `keepDisplayOnly`.
   */
  keepPresentation?: boolean;
}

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

/**
 * Merge `values` into the Knecta extension. A key whose value is `undefined`
 * is removed; an extension left without a key is removed too (and
 * `custom_extensions` with it when it was the only entry).
 */
function writeKnectaExtension(element: Obj, values: Obj): void {
  const list: unknown[] = Array.isArray(element.custom_extensions) ? [...element.custom_extensions] : [];
  const i = list.findIndex((e) => parseKnectaData(e) !== null);
  const merged: Obj = { ...(i >= 0 ? (parseKnectaData(list[i]) as Obj) : {}), ...values };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  if (Object.keys(merged).length === 0) {
    if (i >= 0) list.splice(i, 1);
    if (list.length > 0) element.custom_extensions = list;
    else delete element.custom_extensions;
    return;
  }
  const entry = { vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: merged }) };
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  element.custom_extensions = list;
}

/** The display-only Knecta values of a dataset or of the model object (empty when none). */
export function readKnectaDisplayOnly(element: unknown, kind: 'model' | 'dataset'): Obj {
  const ext = readKnectaExtension(element);
  const out: Obj = {};
  for (const k of KNECTA_DISPLAY_ONLY_KEYS[kind]) if (ext[k] !== undefined) out[k] = ext[k];
  return out;
}

/**
 * Give `to` exactly the display-only values of `from` (mutates `to`; a value
 * `from` lacks is removed from `to`). Used when a dataset is replaced by
 * another version of itself: its domain is not part of the version, so the
 * one it had stays.
 */
export function copyKnectaDisplayOnly(from: unknown, to: Obj, kind: 'model' | 'dataset'): void {
  const theirs = readKnectaDisplayOnly(from, kind);
  const values: Obj = {};
  for (const k of KNECTA_DISPLAY_ONLY_KEYS[kind]) values[k] = theirs[k];
  if (knectaEntryIndex(to) < 0 && Object.keys(theirs).length === 0) return;
  writeKnectaExtension(to, values);
}

/**
 * Take the given values out of the Knecta extension of one element: a copy of
 * the element without them, and the values. `attachKnectaValues` on that copy
 * gives back the element as it was: an extension that holds nothing else is
 * removed only when attaching makes it again in the same place, else it stays
 * with an empty `knecta` object. The element itself when it has none of them.
 */
export function detachKnectaValues(element: Obj, keys: readonly string[]): { element: Obj; values: Obj } {
  const i = knectaEntryIndex(element);
  const all = Object.entries(i < 0 ? {} : (parseKnectaData((element.custom_extensions as unknown[])[i]) as Obj));
  const taken = all.filter(([k]) => keys.includes(k));
  if (taken.length === 0) return { element, values: {} };
  const values = Object.fromEntries(taken);
  const rest = Object.fromEntries(all.filter(([k]) => !keys.includes(k)));
  const list = [...(element.custom_extensions as unknown[])];
  const entry = list[i] as Obj;
  const data = JSON.parse(entry.data as string) as Obj;
  const madeAgain =
    all.length === taken.length &&
    i === list.length - 1 &&
    entry.vendor_name === KNECTA_EXTENSION_VENDOR &&
    Object.keys(entry).length === 2 &&
    Object.keys(data).length === 1;
  if (madeAgain) list.pop();
  else list[i] = { ...entry, data: JSON.stringify({ ...data, [KNECTA_EXTENSION_KEY]: rest }) };
  const { custom_extensions: _list, ...others } = element;
  return { element: list.length > 0 ? { ...others, custom_extensions: list } : others, values };
}

/** A copy of an element with values put into its Knecta extension; the rest of the extension stays as it is. */
export function attachKnectaValues(element: Obj, values: Obj): Obj {
  if (Object.keys(values).length === 0) return element;
  const list: unknown[] = Array.isArray(element.custom_extensions) ? [...element.custom_extensions] : [];
  const i = knectaEntryIndex(element);
  if (i < 0) {
    list.push({ vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: values }) });
  } else {
    const entry = list[i] as Obj;
    const merged = { ...(parseKnectaData(entry) as Obj), ...values };
    list[i] = { ...entry, data: JSON.stringify({ ...(JSON.parse(entry.data as string) as Obj), [KNECTA_EXTENSION_KEY]: merged }) };
  }
  return { ...element, custom_extensions: list };
}

/**
 * A copy of a field or metric without its presentation values (NF.4): the
 * element as it was before it got them, so an extension that held nothing
 * else goes, and `custom_extensions` with it when it was the only entry. The
 * element itself when it has none.
 */
export function withoutPresentationValues<T>(element: T, kind: PresentationKind): T {
  if (!isObject(element)) return element;
  const i = knectaEntryIndex(element);
  if (i < 0) return element;
  const keys = KNECTA_PRESENTATION_KEYS[kind] as readonly string[];
  const values = parseKnectaData((element.custom_extensions as unknown[])[i]) as Obj;
  if (!keys.some((k) => k in values)) return element;
  const rest = Object.fromEntries(Object.entries(values).filter(([k]) => !keys.includes(k)));
  const list = [...(element.custom_extensions as unknown[])];
  const entry = list[i] as Obj;
  const data = JSON.parse(entry.data as string) as Obj;
  if (Object.keys(rest).length === 0 && Object.keys(data).length === 1) list.splice(i, 1);
  else list[i] = { ...entry, data: JSON.stringify({ ...data, [KNECTA_EXTENSION_KEY]: rest }) };
  const copy: Obj = { ...element };
  if (list.length > 0) copy.custom_extensions = list;
  else delete copy.custom_extensions;
  return copy as T;
}

/**
 * Give `to` the presentation values `from` has (a copy, or `to` itself when
 * there is nothing to carry). A value `from` lacks is left as `to` has it: a
 * regenerated version keeps the format the element has, and brings one only
 * to an element without.
 */
export function carryPresentationValues<T>(from: unknown, to: T, kind: PresentationKind): T {
  if (!isObject(to)) return to;
  const theirs = readKnectaExtension(from);
  const values: Obj = {};
  for (const k of KNECTA_PRESENTATION_KEYS[kind]) if (theirs[k] !== undefined) values[k] = theirs[k];
  return attachKnectaValues(to, values) as T;
}

/** Split extension values into the display-only ones, those that identify the element and the rest. */
function splitExtension(ext: Obj, kind: DisplayOnlyKind): { display: Obj; identity: Obj; rest: Obj } {
  const out = { display: {} as Obj, identity: {} as Obj, rest: {} as Obj };
  const display = KNECTA_DISPLAY_ONLY_KEYS[kind] as readonly string[];
  const identity = (kind === 'dataset' ? KNECTA_IDENTITY_KEYS : []) as readonly string[];
  for (const [k, v] of Object.entries(ext)) {
    out[display.includes(k) ? 'display' : identity.includes(k) ? 'identity' : 'rest'][k] = v;
  }
  return out;
}

/** A copy of the model object without its display-only Knecta values (same object when it has none). */
function withoutModelDisplayOnly(def: Obj): Obj {
  const i = knectaEntryIndex(def);
  if (i < 0) return def;
  const { display, rest } = splitExtension(parseKnectaData((def.custom_extensions as unknown[])[i]) as Obj, 'model');
  if (Object.keys(display).length === 0) return def;
  const list = [...(def.custom_extensions as unknown[])];
  if (Object.keys(rest).length > 0) {
    list[i] = { vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: rest }) };
  } else {
    list.splice(i, 1);
  }
  const copy: Obj = { ...def };
  if (list.length > 0) copy.custom_extensions = list;
  else delete copy.custom_extensions;
  return copy;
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
 * The display-only values of a dataset or relationship (`KNECTA_DISPLAY_ONLY_KEYS`) are left out,
 * unless `keepDisplayOnly` asks to keep them in an extension of their own; its
 * identity values (`KNECTA_IDENTITY_KEYS`) likewise with `keepIdentity`.
 */
export function withKnectaInline<T>(
  element: T,
  kind: 'dataset' | 'field' | 'relationship' | 'metric',
  options: KnectaInlineOptions = {},
): T {
  if (!isObject(element)) return element;
  const keepPresentation = options.keepPresentation === true || options.keepDisplayOnly === true;
  // A metric stays whole; only its presentation values are left out
  if (kind === 'metric') return keepPresentation ? element : withoutPresentationValues(element, 'metric');
  let out: Obj = element;
  if (kind === 'dataset') {
    for (const [key, childKind] of [['fields', 'field'], ['metrics', 'metric']] as const) {
      const children = element[key];
      if (!Array.isArray(children)) continue;
      const inline = children.map((c) => withKnectaInline(c, childKind, { keepPresentation }));
      if (inline.some((c, i) => c !== children[i])) out = { ...out, [key]: inline };
    }
  }
  const i = knectaEntryIndex(element);
  if (i < 0) return out as T;
  const all = parseKnectaData((element.custom_extensions as unknown[])[i]) as Obj;
  const split = kind === 'field' ? { display: {}, identity: {}, rest: all } : splitExtension(all, kind);
  const presentationKeys = (kind === 'field' ? KNECTA_PRESENTATION_KEYS.field : []) as readonly string[];
  const presentation = Object.fromEntries(Object.entries(split.rest).filter(([k]) => presentationKeys.includes(k)));
  const ext = Object.fromEntries(Object.entries(split.rest).filter(([k]) => !presentationKeys.includes(k)));
  const rest = (element.custom_extensions as unknown[]).filter((_, j) => j !== i);
  const kept: Obj = {
    ...(options.keepIdentity ? split.identity : {}),
    ...(options.keepDisplayOnly ? split.display : {}),
    ...(keepPresentation ? presentation : {}),
  };
  if (Object.keys(kept).length > 0) {
    rest.push({ vendor_name: KNECTA_EXTENSION_VENDOR, data: JSON.stringify({ [KNECTA_EXTENSION_KEY]: kept }) });
  }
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
 *
 * The display-only values (domains, SMQ.19) and the presentation values
 * (number formats, NF.4) are left out, so they never change the hash.
 * `keepDisplayOnly` keeps both, for the one caller that
 * stores the result again after a merge (a regeneration). The source key of a
 * dataset (#639) always stays: another source is another table.
 */
export function inlineKnectaDocument(document: unknown, options: KnectaInlineOptions = {}): unknown {
  if (!isObject(document) || !Array.isArray(document.semantic_model)) return document;
  const { version: _version, ...rest } = document;
  return {
    ...rest,
    semantic_model: document.semantic_model.map((def) => {
      if (!isObject(def)) return def;
      const out: Obj = { ...(options.keepDisplayOnly ? def : withoutModelDisplayOnly(def)) };
      if (Array.isArray(def.datasets)) out.datasets = def.datasets.map((d) => withKnectaInline(d, 'dataset', { ...options, keepIdentity: true }));
      if (Array.isArray(def.relationships)) out.relationships = def.relationships.map((r) => withKnectaInline(r, 'relationship', { keepDisplayOnly: options.keepDisplayOnly }));
      if (Array.isArray(def.metrics)) out.metrics = def.metrics.map((m) => withKnectaInline(m, 'metric', options));
      return out;
    }),
  };
}

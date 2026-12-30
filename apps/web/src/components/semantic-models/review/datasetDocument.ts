/**
 * Datasets and fields inside the Ossie document of a semantic model (SMQ.12):
 * find one by its element key, read the values the editor shows, and write a
 * form edit or a YAML fragment into a copy. Pure. The API validates and
 * stores the edited document (`PATCH /semantic-models/:id` with `If-Match`).
 *
 * Keys: `dataset` and `dataset.field`. Knecta's own values (column type,
 * primary key flag, sample data, dataset label) live in one
 * `custom_extensions` entry since SMQ.4 (`{ vendor_name: COMMON, data:
 * '{"knecta":{...}}' }`); older documents keep them inside `ai_context` (and
 * the dataset `label` at the top). Readers accept both places.
 */

import { storedNumberFormat, type StoredNumberFormat } from '../authoring/numberFormatValue';
import { sourceNames } from '../sourceNames';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

// ------------------------------------------------------------------ Knecta values

const KNECTA_VENDOR = 'COMMON';
const KNECTA_KEY = 'knecta';

function knectaData(entry: unknown): Obj | null {
  if (!isObj(entry) || typeof entry.data !== 'string') return null;
  const vendor = typeof entry.vendor_name === 'string' ? entry.vendor_name.toUpperCase() : '';
  if (vendor !== KNECTA_VENDOR && vendor !== 'KNECTA') return null;
  try {
    const parsed = JSON.parse(entry.data);
    return isObj(parsed) && isObj(parsed[KNECTA_KEY]) ? parsed[KNECTA_KEY] : null;
  } catch {
    return null;
  }
}

/** One Knecta value of an element: the extension first, then `ai_context.<key>`, then the element's own key. */
export function knectaValue(element: unknown, key: string): unknown {
  if (!isObj(element)) return undefined;
  for (const entry of Array.isArray(element.custom_extensions) ? element.custom_extensions : []) {
    const data = knectaData(entry);
    if (data && data[key] !== undefined) return data[key];
  }
  if (isObj(element.ai_context) && element.ai_context[key] !== undefined) return element.ai_context[key];
  if (key === 'label' && element.label !== undefined) return element.label;
  return undefined;
}

/** Set (or remove, with undefined) one Knecta value in the element's extension entry. Mutates `element`. */
export function setKnectaValue(element: Obj, key: string, value: unknown): void {
  const list: unknown[] = Array.isArray(element.custom_extensions) ? element.custom_extensions : [];
  const index = list.findIndex((e) => knectaData(e) !== null);
  const data: Obj = index >= 0 ? { ...knectaData(list[index]) } : {};
  if (value === undefined) delete data[key];
  else data[key] = value;
  // The pre-SMQ.4 place no longer holds it
  if (isObj(element.ai_context)) delete element.ai_context[key];
  const entry = { vendor_name: KNECTA_VENDOR, data: JSON.stringify({ [KNECTA_KEY]: data }) };
  if (index >= 0) {
    if (Object.keys(data).length === 0) list.splice(index, 1);
    else list[index] = { ...(list[index] as Obj), ...entry };
  } else if (Object.keys(data).length > 0) {
    list.push(entry);
  }
  if (list.length > 0) element.custom_extensions = list;
  else delete element.custom_extensions;
}

// ------------------------------------------------------------------ finding

function definition(doc: unknown): Obj | null {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model)) return null;
  const def = doc.semantic_model[0];
  return isObj(def) ? def : null;
}

interface Located {
  datasetIndex: number;
  fieldIndex: number;
}

function locate(doc: unknown, key: string, kind: 'dataset' | 'field'): Located | null {
  const def = definition(doc);
  if (!def || !Array.isArray(def.datasets)) return null;
  const datasetName = kind === 'dataset' ? key : key.slice(0, key.indexOf('.'));
  const fieldName = kind === 'dataset' ? '' : key.slice(key.indexOf('.') + 1);
  if (kind === 'field' && key.indexOf('.') < 0) return null;
  const datasetIndex = def.datasets.findIndex((d: unknown) => isObj(d) && d.name === datasetName);
  if (datasetIndex < 0) return null;
  if (kind === 'dataset') return { datasetIndex, fieldIndex: -1 };
  const fields = def.datasets[datasetIndex].fields;
  const fieldIndex = Array.isArray(fields) ? fields.findIndex((f: unknown) => isObj(f) && f.name === fieldName) : -1;
  return fieldIndex < 0 ? null : { datasetIndex, fieldIndex };
}

/** Every dataset of the document. */
export function datasetsOf(doc: unknown): Obj[] {
  const list = definition(doc)?.datasets;
  return Array.isArray(list) ? list.filter(isObj) : [];
}

/** The dataset's Ossie object, or null when it is not in the document. */
export function findDataset(doc: unknown, key: string): Obj | null {
  const at = locate(doc, key, 'dataset');
  return at ? definition(doc)!.datasets[at.datasetIndex] : null;
}

/** The field's Ossie object (`dataset.field`), or null when it is not in the document (a rejected proposal). */
export function findField(doc: unknown, key: string): Obj | null {
  const at = locate(doc, key, 'field');
  return at ? definition(doc)!.datasets[at.datasetIndex].fields[at.fieldIndex] : null;
}

/** JSON Pointer of a field in the document (`/semantic_model/0/datasets/2/fields/5`), or null. */
export function fieldPointer(doc: unknown, key: string): string | null {
  const at = locate(doc, key, 'field');
  return at ? `/semantic_model/0/datasets/${at.datasetIndex}/fields/${at.fieldIndex}` : null;
}

// ------------------------------------------------------------------ reading

function aiContext(element: Obj | null): Obj {
  if (!element) return {};
  if (isObj(element.ai_context)) return element.ai_context;
  return typeof element.ai_context === 'string' && element.ai_context.trim() ? { instructions: element.ai_context } : {};
}

/** The first expression of a field (ANSI_SQL first). */
export function fieldExpression(field: Obj | null): string {
  const dialects = isObj(field?.expression) && Array.isArray(field!.expression.dialects) ? field!.expression.dialects : [];
  const d = dialects.find((x: unknown) => isObj(x) && x.dialect === 'ANSI_SQL') ?? dialects[0];
  return isObj(d) && typeof d.expression === 'string' ? d.expression : '';
}

const PLAIN_COLUMN = /^(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))$/;

/**
 * The column of the table a field reads (unquoted), or null for a computed
 * field (OD.16). The rule of the API (`elements/source-columns.ts`): a plain
 * or quoted name is a column, anything else computes something.
 */
export function fieldSourceColumn(field: Obj | null): string | null {
  if (!field || typeof field.name !== 'string') return null;
  const expression = fieldExpression(field).trim();
  if (expression === '' || expression === field.name) return field.name;
  const m = PLAIN_COLUMN.exec(expression);
  if (!m) return null;
  return m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? m[3] ?? m[4]);
}

/** The schema and table of a dataset's source (`db.schema.table`), in the stored letter case, or null. */
export function sourceTable(dataset: Obj | null): { schema: string; table: string } | null {
  const source = text(dataset?.source).trim();
  const names = sourceNames(source);
  // A source stored before names were quoted can have a dot in one of them
  const parts = names && names.length <= 3 ? names : source.replace(/["`[\]]/g, '').split('.');
  const [schema, table] = parts.slice(-2);
  return parts.length >= 2 && schema && table ? { schema, table } : null;
}

export interface DatasetView {
  name: string;
  label: string;
  description: string;
  source: string;
  primaryKey: string[];
  uniqueKeys: string[][];
  synonyms: string[];
  instructions: string;
  /** The business domain (Knecta `domain`, SMQ.19); empty for none. Read here, changed in the Domains tab. */
  domain: string;
}

export function datasetView(dataset: Obj | null, fallbackName: string): DatasetView {
  const ctx = aiContext(dataset);
  return {
    name: typeof dataset?.name === 'string' ? dataset.name : fallbackName,
    label: text(knectaValue(dataset, 'label')),
    description: text(dataset?.description),
    source: text(dataset?.source),
    primaryKey: strings(dataset?.primary_key),
    uniqueKeys: Array.isArray(dataset?.unique_keys) ? dataset!.unique_keys.map(strings).filter((k: string[]) => k.length > 0) : [],
    synonyms: strings(ctx.synonyms),
    instructions: text(ctx.instructions),
    domain: text(knectaValue(dataset, 'domain')).trim(),
  };
}

export interface FieldValues {
  label: string;
  description: string;
  /** Knecta `data_type`: from the catalog when the model was generated. */
  dataType: string;
  isTime: boolean;
  expression: string;
  synonyms: string[];
  instructions: string;
  /** `ai_context.examples`, one per line in the form. */
  examples: string[];
  /** The Knecta extension value `number_format`; null is "Automatic". */
  numberFormat: StoredNumberFormat | null;
}

export function fieldValues(field: Obj | null): FieldValues {
  const ctx = aiContext(field);
  return {
    label: text(field?.label),
    description: text(field?.description),
    dataType: text(knectaValue(field, 'data_type')),
    isTime: isObj(field?.dimension) && field!.dimension.is_time === true,
    expression: fieldExpression(field),
    synonyms: strings(ctx.synonyms),
    instructions: text(ctx.instructions),
    examples: strings(ctx.examples),
    numberFormat: storedNumberFormat(knectaValue(field, 'number_format')),
  };
}

/** Sample values the model document stores for a field (Knecta `sample_data`); never fetched from the profile. */
export function fieldSampleData(field: Obj | null): string[] {
  const v = knectaValue(field, 'sample_data');
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

/** Whether the field is the dataset's primary key (or part of it). */
export function isKeyField(dataset: Obj | null, fieldName: string, field?: Obj | null): boolean {
  return strings(dataset?.primary_key).includes(fieldName) || knectaValue(field, 'is_primary_key') === true;
}

// ------------------------------------------------------------------ writing

const clean = (list: string[]) => {
  const seen = new Set<string>();
  return list.map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
};

/** Write synonyms, instructions and examples into `ai_context`, keeping its other keys. Mutates `element`. */
function writeContext(element: Obj, edit: { synonyms?: string[]; instructions?: string; examples?: string[] }): void {
  const ctx: Obj = { ...aiContext(element) };
  if (edit.synonyms !== undefined) {
    const s = clean(edit.synonyms);
    if (s.length > 0) ctx.synonyms = s;
    else delete ctx.synonyms;
  }
  if (edit.instructions !== undefined) {
    if (edit.instructions.trim()) ctx.instructions = edit.instructions.trim();
    else delete ctx.instructions;
  }
  if (edit.examples !== undefined) {
    const e = edit.examples.map((x) => x.trim()).filter(Boolean);
    if (e.length > 0) ctx.examples = e;
    else delete ctx.examples;
  }
  if (Object.keys(ctx).length > 0) element.ai_context = ctx;
  else delete element.ai_context;
}

function setText(element: Obj, key: string, value: string): void {
  if (value.trim()) element[key] = value.trim();
  else delete element[key];
}

const copyOf = (doc: unknown): Obj => JSON.parse(JSON.stringify(doc)) as Obj;

/**
 * A copy of the document with the field changed. The name stays (it is the
 * column); the datatype is written only when the catalog gave none.
 */
export function applyFieldEdit(doc: unknown, key: string, edit: FieldValues): Obj {
  const copy = copyOf(doc);
  const at = locate(copy, key, 'field');
  if (!at) throw new Error(`Field ${key} is not in the model`);
  const field = definition(copy)!.datasets[at.datasetIndex].fields[at.fieldIndex] as Obj;
  setText(field, 'label', edit.label);
  setText(field, 'description', edit.description);
  if (!text(knectaValue(field, 'data_type')) && edit.dataType.trim()) setKnectaValue(field, 'data_type', edit.dataType.trim());

  // Only a changed format is written, so an unchanged one is sent as it is stored
  if (JSON.stringify(edit.numberFormat) !== JSON.stringify(storedNumberFormat(knectaValue(field, 'number_format')))) {
    setKnectaValue(field, 'number_format', edit.numberFormat ?? undefined);
  }

  const dimension: Obj = isObj(field.dimension) ? { ...field.dimension } : {};
  if (edit.isTime) dimension.is_time = true;
  else delete dimension.is_time;
  if (Object.keys(dimension).length > 0) field.dimension = dimension;
  else delete field.dimension;

  const dialects = isObj(field.expression) && Array.isArray(field.expression.dialects) ? field.expression.dialects : [];
  const d = dialects.findIndex((x: unknown) => isObj(x) && x.dialect === 'ANSI_SQL');
  if (dialects.length === 0) field.expression = { dialects: [{ dialect: 'ANSI_SQL', expression: edit.expression.trim() }] };
  else dialects[d >= 0 ? d : 0] = { ...dialects[d >= 0 ? d : 0], expression: edit.expression.trim() };

  writeContext(field, { synonyms: edit.synonyms, instructions: edit.instructions, examples: edit.examples });
  return copy;
}

/** A copy of the document with the field replaced by `fragment` (the YAML tab). */
export function replaceField(doc: unknown, key: string, fragment: Obj): Obj {
  const copy = copyOf(doc);
  const at = locate(copy, key, 'field');
  if (!at) throw new Error(`Field ${key} is not in the model`);
  definition(copy)!.datasets[at.datasetIndex].fields[at.fieldIndex] = fragment;
  return copy;
}

/** The instructions and examples of the model itself, as its card shows them (#1223). */
export interface ModelContextValues {
  instructions: string;
  examples: string[];
}

export function modelContextValues(doc: unknown): ModelContextValues {
  const ctx = aiContext(definition(doc));
  return { instructions: text(ctx.instructions), examples: strings(ctx.examples).filter((e) => e.trim() !== '') };
}

/**
 * A copy of the document with the model's own `ai_context` changed. Only the
 * parts given are written: a part left out stays as stored, whatever it holds.
 */
export function applyModelContextEdit(doc: unknown, edit: Partial<ModelContextValues>): Obj {
  const copy = copyOf(doc);
  const def = definition(copy);
  if (!def) throw new Error('The document has no semantic model');
  writeContext(def, edit);
  return copy;
}

/** Whether two field value sets differ (the form's dirty flag). */
export function fieldValuesDiffer(a: FieldValues, b: FieldValues): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

// ------------------------------------------------------------------ evidence

/**
 * How a unique key is known: a declared constraint, a check over the whole
 * table, or the sampled rows (all rows of a small table; in older evidence
 * possibly only some of them).
 */
export type UniqueKeyBasis = 'declared' | 'full' | 'sample';

const UNIQUE_KEY_BASES: readonly unknown[] = ['declared', 'full', 'sample'] satisfies UniqueKeyBasis[];

export interface UniqueKeyEvidence {
  columns: string[];
  basis: UniqueKeyBasis;
}

/** Unique keys the generation run recorded with their basis (dataset element evidence, SMQ.12). */
export function uniqueKeyEvidence(evidence: Record<string, unknown> | null | undefined): UniqueKeyEvidence[] {
  const list = evidence && Array.isArray(evidence.uniqueKeys) ? evidence.uniqueKeys : [];
  return list
    .filter((k): k is Obj => isObj(k) && Array.isArray(k.columns) && UNIQUE_KEY_BASES.includes(k.basis))
    .map((k) => ({ columns: strings(k.columns), basis: k.basis }));
}

const sameColumns = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => c.toLowerCase() === b[i].toLowerCase());

/** How a unique key of the dataset is known to be unique, or null when nothing says so. */
export function uniqueKeyBasis(evidence: Record<string, unknown> | null | undefined, columns: string[]): UniqueKeyBasis | null {
  return uniqueKeyEvidence(evidence).find((k) => sameColumns(k.columns, columns))?.basis ?? null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One line of the "Evidence from the data" box. */
export interface EvidenceLine {
  label: string;
  value: string;
}

/**
 * The counts the generation run stored for a field, in words: distinct
 * values, empty share, unique on the sample, date format. Never a value.
 */
export function fieldEvidenceLines(evidence: Record<string, unknown> | null | undefined): EvidenceLine[] {
  if (!evidence) return [];
  const out: EvidenceLine[] = [];
  const sampled = num(evidence.sampledRows);
  const distinct = num(evidence.distinctCount);
  const emptyShare = num(evidence.emptyShare);
  if (evidence.allEmpty === true) out.push({ label: 'Empty', value: 'in every profiled row' });
  if (distinct !== null) out.push({ label: 'Distinct values', value: distinct.toLocaleString('en-US') });
  if (emptyShare !== null && evidence.allEmpty !== true) {
    const pct = emptyShare * 100;
    out.push({ label: 'Empty', value: `${pct > 0 && pct < 1 ? '<1' : Math.round(pct)}%` });
  }
  if (evidence.isUnique === true) out.push({ label: 'Unique', value: 'in every profiled row' });
  if (typeof evidence.dateFormat === 'string' && evidence.dateFormat) out.push({ label: 'Date format', value: evidence.dateFormat });
  if (sampled !== null && out.length > 0) out.push({ label: 'Rows profiled', value: sampled.toLocaleString('en-US') });
  if (evidence.profileStatus === 'inconclusive') out.push({ label: 'Profile', value: 'inconclusive for this column' });
  return out;
}

// ------------------------------------------------------------------ domains (SMQ.19)

/** The domain of a dataset of the document; empty for none or an unknown dataset. */
export function datasetDomain(doc: unknown, key: string): string {
  return text(knectaValue(findDataset(doc, key), 'domain')).trim();
}

/** How many domains the document lists, and how many are still suggestions. Read from the Knecta extension of the model. */
export function modelDomainCounts(doc: unknown): { total: number; suggested: number } {
  const list = knectaValue(definition(doc), 'domains');
  const names = new Set<string>();
  let suggested = 0;
  for (const d of Array.isArray(list) ? list : []) {
    if (!isObj(d) || typeof d.name !== 'string' || d.name.trim() === '') continue;
    const name = d.name.trim().toLowerCase();
    if (names.has(name)) continue;
    names.add(name);
    // As the API reads it: a domain without a known status is a suggestion
    if (d.status !== 'accepted' && d.status !== 'edited') suggested += 1;
  }
  return { total: names.size, suggested };
}

/** The address of the Domains tab of a model, on one domain when given. */
export function domainsTabPath(modelId: string, domain?: string): string {
  return `/semantic-models/${modelId}/domains${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`;
}

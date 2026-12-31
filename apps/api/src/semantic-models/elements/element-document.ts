/**
 * SMQ.5: the elements of an Ossie semantic model document (datasets, fields,
 * relationships, metrics), their keys, and the document edits a review makes
 * (remove an element and keep its fragment, put a fragment back, find what
 * references an element). Pure functions: no database, no logging.
 *
 * Keys (docs/research/semantic-model-quality.md, section 5.4):
 *   dataset       `orders`
 *   field         `orders.order_date`
 *   relationship  the relationship name
 *   metric        `metric_name`, or `orders::metric_name` for a metric declared
 *                 on a dataset (`datasets[].metrics`)
 */

import { sourceColumnOf } from './source-columns';
import { statedSourceKey } from '../sources/dataset-source';
import { copyKnectaDisplayOnly, datasetLabel, knectaValue, withKnectaInline, carryPresentationValues } from '../agent/osi/knecta-extensions';
import { readNumberFormat } from '../agent/osi/number-format-value';

export const ELEMENT_KINDS = ['dataset', 'field', 'relationship', 'metric'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

/** One element found in a document. */
export interface DocElement {
  kind: ElementKind;
  key: string;
  name: string;
  /** Dataset the element belongs to (field, dataset metric) or is (dataset). */
  dataset?: string;
  /** The element's own Ossie object. A dataset's fragment includes its fields. */
  fragment: Record<string, unknown>;
  /**
   * Identity that survives a rename: the physical source and expression or
   * columns, never the name. Used to pair a removed key with an added one.
   */
  signature: string;
  /**
   * Content of the element itself, for edit detection. A dataset's content
   * leaves out its fields and metrics (they are elements of their own).
   */
  content: string;
}

/** The Ossie fragment of a rejected element and where it stood. */
export interface ElementProposal {
  kind: ElementKind;
  key: string;
  /** Dataset name of a field or dataset metric. */
  dataset?: string;
  /** Index in its array when it was removed; restoring puts it back there. */
  index: number;
  fragment: Record<string, unknown>;
}

export class ElementDocumentError extends Error {
  constructor(
    readonly reason: 'not_found' | 'parent_missing' | 'exists' | 'invalid_document',
    message: string,
    readonly keys: string[] = [],
  ) {
    super(message);
  }
}

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Stable JSON: keys sorted, so key order never reads as an edit. The `data` of
 * an Ossie extension is JSON in a string: it is compared by content too.
 */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObj(value)) {
    if (typeof value.vendor_name === 'string' && typeof value.data === 'string') {
      try {
        const { data, ...entry } = value;
        return stableJson({ ...entry, json: JSON.parse(data) });
      } catch {
        /* not JSON: compared as text below */
      }
    }
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function definitionOf(doc: unknown): Obj | null {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model)) return null;
  const def = doc.semantic_model[0];
  return isObj(def) ? def : null;
}

/** The expression the review screen shows: the ANSI_SQL dialect, else the first one. */
export function firstExpression(expr: unknown): string {
  if (!isObj(expr) || !Array.isArray(expr.dialects)) return '';
  const ansi = expr.dialects.find((d: Obj) => isObj(d) && d.dialect === 'ANSI_SQL') ?? expr.dialects[0];
  return isObj(ansi) && typeof ansi.expression === 'string' ? ansi.expression : '';
}

const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const cols = (c: unknown) => (Array.isArray(c) ? c.map(norm).join(',') : '');

export function metricKey(name: string, dataset?: string): string {
  return dataset ? `${dataset}::${name}` : name;
}

export function elementId(kind: ElementKind, key: string): string {
  return `${kind}:${key}`;
}

/**
 * What edit detection compares of one element: Knecta values in one shape
 * (inline), so a document normalized by SMQ.4 (values in custom_extensions)
 * does not read as an edit of the same document stored before it. A dataset's
 * content leaves out its fields and metrics (they are elements of their own).
 * A number format (NF.4) is kept: changing it edits the element.
 */
export function elementContent(kind: ElementKind, fragment: Record<string, unknown>): Record<string, unknown> {
  if (kind === 'dataset') {
    const { fields: _f, metrics: _m, ...own } = withKnectaInline(fragment, 'dataset', { keepIdentity: true });
    return own;
  }
  return kind === 'metric' ? fragment : withKnectaInline(fragment, kind, { keepPresentation: true });
}

/** Every element of a document, in document order. Unnamed entries are skipped. */
export function extractElements(doc: unknown): DocElement[] {
  const def = definitionOf(doc);
  if (!def) return [];
  const out: DocElement[] = [];
  const sourceOf = new Map<string, string>();
  const datasets: Obj[] = Array.isArray(def.datasets) ? def.datasets.filter(isObj) : [];

  for (const ds of datasets) {
    if (typeof ds.name !== 'string' || ds.name === '') continue;
    // The same `source` text in another source of the model is another table (#639)
    const source = [norm(ds.source) || `name:${ds.name}`, statedSourceKey(ds)].filter(Boolean).join('\u0000');
    if (!sourceOf.has(ds.name)) sourceOf.set(ds.name, source);
    const content = stableJson(elementContent('dataset', ds));
    out.push({ kind: 'dataset', key: ds.name, name: ds.name, dataset: ds.name, fragment: ds, signature: source, content });
    for (const f of Array.isArray(ds.fields) ? ds.fields.filter(isObj) : []) {
      if (typeof f.name !== 'string' || f.name === '') continue;
      out.push({
        kind: 'field',
        key: `${ds.name}.${f.name}`,
        name: f.name,
        dataset: ds.name,
        fragment: f,
        signature: `${source}|${norm(firstExpression(f.expression)) || `name:${f.name}`}`,
        content: stableJson(elementContent('field', f)),
      });
    }
    for (const m of Array.isArray(ds.metrics) ? ds.metrics.filter(isObj) : []) {
      if (typeof m.name !== 'string' || m.name === '') continue;
      out.push({
        kind: 'metric',
        key: metricKey(m.name, ds.name),
        name: m.name,
        dataset: ds.name,
        fragment: m,
        signature: `${source}::${norm(firstExpression(m.expression))}`,
        content: stableJson(m),
      });
    }
  }
  for (const r of Array.isArray(def.relationships) ? def.relationships.filter(isObj) : []) {
    if (typeof r.name !== 'string' || r.name === '') continue;
    const from = sourceOf.get(r.from) ?? `name:${r.from}`;
    const to = sourceOf.get(r.to) ?? `name:${r.to}`;
    out.push({
      kind: 'relationship',
      key: r.name,
      name: r.name,
      fragment: r,
      signature: `${from}|${cols(r.from_columns)}|${to}|${cols(r.to_columns)}`,
      content: stableJson(elementContent('relationship', r)),
    });
  }
  for (const m of Array.isArray(def.metrics) ? def.metrics.filter(isObj) : []) {
    if (typeof m.name !== 'string' || m.name === '') continue;
    out.push({
      kind: 'metric',
      key: m.name,
      name: m.name,
      fragment: m,
      signature: `model::${norm(firstExpression(m.expression))}`,
      content: stableJson(m),
    });
  }
  return out;
}

/** Locate an element: the array that holds it and its index. */
function locate(def: Obj, kind: ElementKind, key: string): { list: Obj[]; index: number; dataset?: string } | null {
  const datasets: Obj[] = Array.isArray(def.datasets) ? def.datasets : [];
  if (kind === 'dataset') {
    const index = datasets.findIndex((d) => isObj(d) && d.name === key);
    return index >= 0 ? { list: datasets, index, dataset: key } : null;
  }
  if (kind === 'relationship') {
    const list: Obj[] = Array.isArray(def.relationships) ? def.relationships : [];
    const index = list.findIndex((r) => isObj(r) && r.name === key);
    return index >= 0 ? { list, index } : null;
  }
  if (kind === 'metric' && !key.includes('::')) {
    const list: Obj[] = Array.isArray(def.metrics) ? def.metrics : [];
    const index = list.findIndex((m) => isObj(m) && m.name === key);
    return index >= 0 ? { list, index } : null;
  }
  const { dataset, name } = splitChildKey(kind, key);
  const ds = datasets.find((d) => isObj(d) && d.name === dataset);
  if (!ds) return null;
  const list: Obj[] = kind === 'field' ? (Array.isArray(ds.fields) ? ds.fields : []) : Array.isArray(ds.metrics) ? ds.metrics : [];
  const index = list.findIndex((x) => isObj(x) && x.name === name);
  return index >= 0 ? { list, index, dataset } : null;
}

/** The JSON Pointer of an element in the document (#620); null when it is not there. */
export function elementPointer(doc: unknown, kind: ElementKind, key: string): string | null {
  const def = definitionOf(doc);
  const at = def && locateByKey(def, kind, key);
  if (!at) return null;
  if (kind === 'dataset') return `/semantic_model/0/datasets/${at.index}`;
  const list = { field: 'fields', relationship: 'relationships', metric: 'metrics' }[kind];
  if (at.dataset === undefined) return `/semantic_model/0/${list}/${at.index}`;
  const dataset = def.datasets.findIndex((d: unknown) => isObj(d) && d.name === at.dataset);
  return `/semantic_model/0/datasets/${dataset}/${list}/${at.index}`;
}

/** `orders.order_date` → orders / order_date; `orders::revenue` → orders / revenue. */
export function splitChildKey(kind: ElementKind, key: string): { dataset: string; name: string } {
  if (kind === 'metric') {
    const i = key.indexOf('::');
    return i >= 0 ? { dataset: key.slice(0, i), name: key.slice(i + 2) } : { dataset: '', name: key };
  }
  // A field key split on its first dot; locateByKey tries every dot against
  // the document for dataset names that hold one.
  const i = key.indexOf('.');
  return { dataset: key.slice(0, i), name: key.slice(i + 1) };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

/** Remove an element from a copy of the document; return the copy and the proposal. */
export function removeElement(doc: unknown, kind: ElementKind, key: string): { document: Obj; proposal: ElementProposal } {
  const copy = clone(doc) as Obj;
  const def = definitionOf(copy);
  if (!def) throw new ElementDocumentError('invalid_document', 'The semantic model has no document');
  const at = locateByKey(def, kind, key);
  if (!at) throw new ElementDocumentError('not_found', `Element ${kind} "${key}" is not in the document`, [key]);
  const [fragment] = at.list.splice(at.index, 1);
  return {
    document: copy,
    proposal: { kind, key, ...(at.dataset && kind !== 'dataset' ? { dataset: at.dataset } : {}), index: at.index, fragment },
  };
}

/** Put a proposal back into a copy of the document, at its old index when it still fits. */
export function insertElement(doc: unknown, proposal: ElementProposal): Obj {
  const copy = clone(doc) as Obj;
  const def = definitionOf(copy);
  if (!def) throw new ElementDocumentError('invalid_document', 'The semantic model has no document');
  const { kind, key } = proposal;
  if (locateByKey(def, kind, key)) {
    throw new ElementDocumentError('exists', `Element ${kind} "${key}" is already in the document`, [key]);
  }
  let list: Obj[];
  if (kind === 'dataset') list = def.datasets ??= [];
  else if (kind === 'relationship') list = def.relationships ??= [];
  else if (kind === 'metric' && !proposal.dataset && !key.includes('::')) list = def.metrics ??= [];
  else {
    const dataset = proposal.dataset ?? splitChildKey(kind, key).dataset;
    const ds = (Array.isArray(def.datasets) ? def.datasets : []).find((d: Obj) => isObj(d) && d.name === dataset);
    if (!ds) {
      throw new ElementDocumentError('parent_missing', `Dataset "${dataset}" is not in the document`, [dataset]);
    }
    list = kind === 'field' ? (ds.fields ??= []) : (ds.metrics ??= []);
  }
  if (kind === 'relationship') {
    const missing = relationshipEndsMissing(def, proposal.fragment);
    if (missing.length > 0) {
      throw new ElementDocumentError('parent_missing', `Relationship "${key}" names elements that are not in the document`, missing);
    }
  }
  list.splice(Math.min(Math.max(proposal.index, 0), list.length), 0, clone(proposal.fragment));
  return copy;
}

/** Keys of datasets and fields a relationship fragment needs that the document lacks. */
function relationshipEndsMissing(def: Obj, rel: Obj): string[] {
  const missing: string[] = [];
  const datasets: Obj[] = Array.isArray(def.datasets) ? def.datasets : [];
  for (const [side, columns] of [
    [rel.from, rel.from_columns],
    [rel.to, rel.to_columns],
  ] as const) {
    const ds = datasets.find((d) => isObj(d) && d.name === side);
    if (!ds) {
      if (typeof side === 'string') missing.push(side);
      continue;
    }
    const names = new Set((Array.isArray(ds.fields) ? ds.fields : []).map((f: Obj) => norm(f?.name)));
    for (const c of Array.isArray(columns) ? columns : []) {
      if (!names.has(norm(c))) missing.push(`${side}.${c}`);
    }
  }
  return [...new Set(missing)];
}

/**
 * Field and dataset keys are split on the first dot, but a dataset name can
 * itself hold a dot. Resolve by trying every split point against the document.
 */
function locateByKey(def: Obj, kind: ElementKind, key: string) {
  if (kind !== 'field') return locate(def, kind, key);
  const datasets: Obj[] = Array.isArray(def.datasets) ? def.datasets : [];
  for (let i = key.indexOf('.'); i >= 0; i = key.indexOf('.', i + 1)) {
    const dataset = key.slice(0, i);
    const name = key.slice(i + 1);
    const ds = datasets.find((d) => isObj(d) && d.name === dataset);
    if (!ds) continue;
    const list: Obj[] = Array.isArray(ds.fields) ? ds.fields : [];
    const index = list.findIndex((f) => isObj(f) && f.name === name);
    if (index >= 0) return { list, index, dataset };
  }
  return null;
}

/** One element by its key, without reading the rest of the document. */
export function elementAt(doc: unknown, kind: ElementKind, key: string): { name: string; dataset?: string; fragment: Obj } | null {
  const def = definitionOf(doc);
  const at = def ? locateByKey(def, kind, key) : null;
  if (!at) return null;
  const fragment = at.list[at.index];
  return { name: String(fragment.name), dataset: kind === 'dataset' ? String(fragment.name) : at.dataset, fragment };
}

/** The metrics of a definition, in the order `extractElements` lists them. */
export function metricElements(datasets: unknown, metrics: unknown): { key: string; dataset?: string; fragment: Obj }[] {
  const named = (list: unknown): Obj[] => (Array.isArray(list) ? list.filter((e) => isObj(e) && typeof e.name === 'string' && e.name !== '') : []);
  return [
    ...named(datasets).flatMap((d) => named(d.metrics).map((m) => ({ key: metricKey(m.name, d.name), dataset: String(d.name), fragment: m }))),
    ...named(metrics).map((m) => ({ key: String(m.name), dataset: undefined, fragment: m })),
  ];
}

/** Remove SQL identifier quotes so `"orders"."amount"` reads as orders.amount. */
function unquote(sql: string): string {
  return sql.replace(/["`[\]]/g, '').toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(expression: string, token: string): boolean {
  return new RegExp(`(^|[^a-z0-9_])${escapeRe(token.toLowerCase())}($|[^a-z0-9_])`).test(unquote(expression));
}

function allExpressions(m: Obj): string[] {
  const d = isObj(m.expression) && Array.isArray(m.expression.dialects) ? m.expression.dialects : [];
  return d.filter((x: Obj) => isObj(x) && typeof x.expression === 'string').map((x: Obj) => x.expression);
}

/**
 * Keys of the elements that would dangle if `key` left the document: the
 * relationships that join on it, the dataset whose primary or unique key
 * names a field, and the metrics whose expression names it. A field's own
 * dataset is not a reference (it is the parent).
 */
export function referencesTo(doc: unknown, kind: ElementKind, key: string): string[] {
  const def = definitionOf(doc);
  if (!def) return [];
  const refs: string[] = [];
  const relationships: Obj[] = Array.isArray(def.relationships) ? def.relationships.filter(isObj) : [];
  const modelMetrics: Obj[] = Array.isArray(def.metrics) ? def.metrics.filter(isObj) : [];
  const datasets: Obj[] = Array.isArray(def.datasets) ? def.datasets.filter(isObj) : [];

  if (kind === 'dataset') {
    for (const r of relationships) if (r.from === key || r.to === key) refs.push(r.name);
    for (const m of modelMetrics) {
      if (allExpressions(m).some((e) => new RegExp(`(^|[^a-z0-9_])${escapeRe(key.toLowerCase())}\\.`).test(unquote(e)))) {
        refs.push(m.name);
      }
    }
  } else if (kind === 'field') {
    const at = locateByKey(def, 'field', key);
    if (!at) return [];
    const dataset = at.dataset!;
    const name = String(at.list[at.index].name);
    const ds = datasets.find((d) => d.name === dataset)!;
    const inKey = (list: unknown) => Array.isArray(list) && list.some((c) => norm(c) === norm(name));
    if (inKey(ds.primary_key) || (Array.isArray(ds.unique_keys) && ds.unique_keys.some(inKey))) refs.push(dataset);
    for (const r of relationships) {
      if ((r.from === dataset && inKey(r.from_columns)) || (r.to === dataset && inKey(r.to_columns))) refs.push(r.name);
    }
    // A formula names the source column, which differs from the field name once the field is remapped (#584)
    const names = [...new Set([name, sourceColumnOf(at.list[at.index]) ?? name])];
    for (const m of modelMetrics) {
      if (allExpressions(m).some((e) => names.some((n) => mentions(e, `${dataset}.${n}`)))) refs.push(m.name);
    }
    for (const m of Array.isArray(ds.metrics) ? ds.metrics.filter(isObj) : []) {
      if (allExpressions(m).some((e) => names.some((n) => mentions(e, n) || mentions(e, `${dataset}.${n}`)))) {
        refs.push(metricKey(m.name, dataset));
      }
    }
  }
  return [...new Set(refs.filter((r) => typeof r === 'string'))];
}

/** Child element keys of a dataset in the document (its fields and dataset metrics). */
export function childKeys(doc: unknown, dataset: string): { kind: ElementKind; key: string }[] {
  return extractElements(doc)
    .filter((e) => e.kind !== 'dataset' && e.kind !== 'relationship' && e.dataset === dataset)
    .map((e) => ({ kind: e.kind, key: e.key }));
}

/** At most this many synonyms go into a list row. */
const MAX_SUMMARY_SYNONYMS = 20;

/**
 * The business question a metric answers (SMQ.8 stores it as the first entry
 * of `ai_context.examples`) and its synonyms (`ai_context.synonyms`). Both
 * absent when `ai_context` is a plain string or has neither.
 */
export function metricContext(fragment: Obj | null | undefined): { question?: string; synonyms: string[] } {
  const ctx = isObj(fragment) && isObj(fragment.ai_context) ? fragment.ai_context : null;
  if (!ctx) return { synonyms: [] };
  const examples = Array.isArray(ctx.examples) ? ctx.examples : [];
  const question = examples.find((e: unknown) => typeof e === 'string' && e.trim() !== '') as string | undefined;
  const synonyms = Array.isArray(ctx.synonyms)
    ? ctx.synonyms.filter((s: unknown): s is string => typeof s === 'string' && s.trim() !== '').slice(0, MAX_SUMMARY_SYNONYMS)
    : [];
  return { ...(question ? { question: question.trim() } : {}), synonyms };
}

/** The note for AI of a relationship: a string `ai_context`, or its `instructions` (or pre-SMQ.4 `notes`). */
export function relationshipNote(ctx: unknown): string | undefined {
  if (typeof ctx === 'string') return ctx.trim() || undefined;
  if (!isObj(ctx)) return undefined;
  for (const k of ['instructions', 'notes']) if (typeof ctx[k] === 'string' && ctx[k].trim()) return ctx[k].trim();
  return undefined;
}

/** The display name of a metric (#620): a Knecta value, since the 0.1.1 metric has no key for it. */
export function metricLabel(fragment: Obj): string | undefined {
  const label = knectaValue(fragment, 'label');
  return typeof label === 'string' && label.trim() !== '' ? label : undefined;
}

/** Short summary of an element for a list row: never the whole fragment. */
export function summarizeFragment(kind: ElementKind, fragment: Obj | null | undefined): Record<string, unknown> {
  if (!fragment) return {};
  const description = typeof fragment.description === 'string' ? fragment.description.split(/\r?\n/)[0] : undefined;
  // Knecta values are read wherever they are stored (custom_extensions since SMQ.4)
  const label = kind === 'dataset' ? datasetLabel(fragment) : kind === 'metric' ? metricLabel(fragment) : typeof fragment.label === 'string' ? fragment.label : undefined;
  if (kind === 'relationship') {
    return {
      from: fragment.from,
      to: fragment.to,
      fromColumns: Array.isArray(fragment.from_columns) ? fragment.from_columns : [],
      toColumns: Array.isArray(fragment.to_columns) ? fragment.to_columns : [],
      ...(description ? { description } : {}),
      // SMQ.13: cardinality from the proof (Knecta extension) and the note for AI (`ai_context`)
      ...(typeof knectaValue(fragment, 'cardinality') === 'string' ? { cardinality: knectaValue(fragment, 'cardinality') } : {}),
      ...(relationshipNote(fragment.ai_context) ? { note: relationshipNote(fragment.ai_context) } : {}),
    };
  }
  if (kind === 'dataset') {
    return {
      source: fragment.source,
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      fieldCount: Array.isArray(fragment.fields) ? fragment.fields.length : 0,
      primaryKey: Array.isArray(fragment.primary_key) ? fragment.primary_key : [],
    };
  }
  const context = kind === 'metric' ? metricContext(fragment) : null;
  const numberFormat = readNumberFormat(fragment);
  return {
    ...(numberFormat ? { numberFormat } : {}),
    expression: firstExpression(fragment.expression),
    ...(label ? { label } : {}),
    ...(description ? { description } : {}),
    // SMQ.11: the metrics review lists the question a metric answers and shows its synonyms
    ...(context?.question ? { question: context.question } : {}),
    ...(context ? { synonyms: context.synonyms } : {}),
    ...(kind === 'field' && typeof knectaValue(fragment, 'data_type') === 'string'
      ? { dataType: knectaValue(fragment, 'data_type') }
      : {}),
    ...(kind === 'field' && isObj(fragment.dimension) ? { isTime: fragment.dimension.is_time === true } : {}),
  };
}

/**
 * SMQ.16: put a regenerated version of an element in place of the current one,
 * in a copy of the document. A dataset takes the version's own properties and
 * keeps its fields and metrics (they are elements of their own); any other
 * element is replaced whole. The element keeps its key, and a field or metric
 * the number format it has (NF.4): the version's is taken only when it has none.
 */
export function replaceElementFragment(doc: unknown, kind: ElementKind, key: string, fragment: Record<string, unknown>): Obj {
  const copy = clone(doc) as Obj;
  const def = definitionOf(copy);
  if (!def) throw new ElementDocumentError('invalid_document', 'The semantic model has no document');
  const at = locateByKey(def, kind, key);
  if (!at) throw new ElementDocumentError('not_found', `Element ${kind} "${key}" is not in the document`, [key]);
  const current = at.list[at.index];
  const next = clone(fragment) as Obj;
  if (kind === 'dataset') {
    const { fields: _f, metrics: _m, ...own } = next;
    at.list[at.index] = {
      ...own,
      name: current.name,
      ...(current.fields !== undefined ? { fields: current.fields } : {}),
      ...(current.metrics !== undefined ? { metrics: current.metrics } : {}),
    };
    // SMQ.19: the domain is not part of a dataset's version; the one it has stays
    copyKnectaDisplayOnly(current, at.list[at.index], 'dataset');
  } else {
    const replaced = { ...next, name: current.name };
    at.list[at.index] = kind === 'relationship' ? replaced : carryPresentationValues(current, replaced, kind);
  }
  return copy;
}

/**
 * #620: replace an element by a person's fragment, in a copy of the document.
 * Unlike `replaceElementFragment` (a regenerated version), the name and a
 * dataset's fields come from the fragment. The element keeps its place; a
 * dataset keeps its domain (display-only, written by its own route). What
 * names the element elsewhere is not touched: `element-replace.ts` does that.
 */
export function replaceElement(doc: unknown, kind: ElementKind, key: string, fragment: Record<string, unknown>): Obj {
  return replaceElementInPlace(clone(doc) as Obj, kind, key, fragment);
}

/** `replaceElement` on a document the caller owns: no copy of the whole model. */
export function replaceElementInPlace(copy: Obj, kind: ElementKind, key: string, fragment: Record<string, unknown>): Obj {
  const def = definitionOf(copy);
  if (!def) throw new ElementDocumentError('invalid_document', 'The semantic model has no document');
  const at = locateByKey(def, kind, key);
  if (!at) throw new ElementDocumentError('not_found', `Element ${kind} "${key}" is not in the document`, [key]);
  const current = at.list[at.index];
  const next = clone(fragment) as Obj;
  if (kind === 'dataset') {
    if (current.metrics !== undefined && next.metrics === undefined) next.metrics = current.metrics;
    copyKnectaDisplayOnly(current, next, 'dataset');
  }
  at.list[at.index] = next;
  return copy;
}

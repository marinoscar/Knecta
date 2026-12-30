/**
 * What of a semantic model is structure and what is text (ACC.5, #1379;
 * docs/specs/ACCESS-CONTROL.md, "Semantic models"). A person who may edit a
 * model and not use a connection it reads may change its texts, and nothing
 * else about the datasets on that connection. Pure.
 *
 * `TEXT_KEYS` is the whole list of texts. Every other key counts as structure,
 * an unknown one too, so a new key is safe until somebody lists it here. Two
 * changes are no change of the structure although a structural key differs:
 *
 * - a new name of an element, with the references to it rewritten as the edit
 *   of an element rewrites them (`planElementReplace`), as long as every
 *   element reads what it read before;
 * - another spelling of the same column in the expression of a field.
 *
 * Accepting and rejecting an element is not judged here: it moves an element
 * between the model and what the model keeps of it (`model-connections.ts`).
 */
import { metricColumnSpans } from '../agent/metrics/metric-expression';
import { prepareOssieDocument } from '../agent/osi/ossie-document';
import { KNECTA_EXTENSION_KEY, detachKnectaValues } from '../agent/osi/knecta-extensions';
import {
  definitionOf,
  elementId,
  metricKey,
  replaceElementInPlace,
  splitChildKey,
  stableJson,
  type ElementKind,
  type ElementProposal,
} from '../elements/element-document';
import { planElementReplace, renameInFragment, type ReferenceRename } from '../elements/element-replace';
import { mentions } from '../elements/field-remap';
import { plainColumn } from '../elements/source-columns';
import { parseDatasetSource } from '../sources/dataset-source';
import { formulaEngineOfDataset, withSourceKeys, type RunSource } from '../sources/run-sources';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const objects = (v: unknown): Obj[] => list(v).filter(isObj);

interface TextKeys {
  /** Keys of the object itself. */
  own: readonly string[];
  /** Keys of its Knecta extension. */
  knecta: readonly string[];
}

/** The texts of `ai_context`; a text in its place is one instruction. Other keys were values of Knecta once (`column_types`) and are read as such. */
export const AI_CONTEXT_TEXT_KEYS = ['instructions', 'synonyms', 'examples'] as const;

/** What a person without the connection may change, by kind. `ai_context` is a text as far as `AI_CONTEXT_TEXT_KEYS` go. */
export const TEXT_KEYS: Readonly<Record<'model' | ElementKind, TextKeys>> = {
  // `domains`: the business domains, a grouping for the screen
  model: { own: ['name', 'description'], knecta: ['domains'] },
  dataset: { own: ['description', 'label'], knecta: ['label', 'domain', 'domain_reason'] },
  // `number_format` (NF.4): how a value is shown, not what it is
  field: { own: ['label', 'description'], knecta: ['number_format'] },
  relationship: { own: ['description'], knecta: [] },
  metric: { own: ['description'], knecta: ['label', 'number_format'] },
};

/** One side of a write: the document, and what the model keeps of its rejected elements. */
export interface ModelSide {
  document: unknown;
  rejected: readonly ElementProposal[];
  /** The sources of the model on this side, when the write adds one: every dataset names its source from then on. */
  sources?: readonly RunSource[];
}

export interface StructureChange {
  kind: 'model' | ElementKind;
  /** The key after the write, or before it for an element that left. */
  key: string;
  change: 'added' | 'removed' | 'changed' | 'renamed';
  /** The datasets it is about, by their names before and after; null when that cannot be told: every dataset. */
  datasets: string[] | null;
}

// ─── The structure of one element ────────────────────────────────────────────

/** An object without its texts, and without its name. */
function withoutTexts(kind: 'model' | ElementKind, value: Obj): Obj {
  const { own, knecta } = TEXT_KEYS[kind];
  const out: Obj = detachKnectaValues(structuredClone(value), knecta).element;
  delete out.name;
  for (const key of own) delete out[key];
  if (typeof out.ai_context === 'string') delete out.ai_context;
  if (isObj(out.ai_context)) for (const key of AI_CONTEXT_TEXT_KEYS) delete out.ai_context[key];
  // Nothing left in them: as good as absent
  if (out.ai_context === null || (isObj(out.ai_context) && Object.keys(out.ai_context).length === 0)) delete out.ai_context;
  if (Array.isArray(out.custom_extensions)) {
    out.custom_extensions = out.custom_extensions.filter((entry: unknown) => !isEmptyExtension(entry));
    if (out.custom_extensions.length === 0) delete out.custom_extensions;
  }
  return out;
}

/** A Knecta extension that held texts only. */
const isEmptyExtension = (entry: unknown) =>
  isObj(entry) && Object.keys(entry).every((key) => key === 'vendor_name' || key === 'data') && entry.data === JSON.stringify({ [KNECTA_EXTENSION_KEY]: {} });

/** The expression of a field, a column by its name however it is written. */
function readsOf(field: Obj): unknown {
  const { expression } = field;
  const dialects = list(expression?.dialects);
  if (dialects.length === 0) return { ...(isObj(expression) ? expression : { given: expression }), dialects: [{ dialect: 'ANSI_SQL', column: field.name }] };
  return {
    ...expression,
    dialects: dialects.map((entry) => {
      if (!isObj(entry) || typeof entry.expression !== 'string') return entry;
      const { expression: text, ...rest } = entry;
      const column = plainColumn(text, String(field.name));
      return column === null ? entry : { ...rest, column };
    }),
  };
}

/** The structure of an element as text to compare: a dataset without its fields and metrics, which are elements. */
function structureOf(kind: ElementKind, fragment: Obj): string {
  const out = withoutTexts(kind, fragment);
  if (kind === 'field') out.expression = readsOf(fragment);
  if (kind === 'dataset') {
    if (Array.isArray(out.fields)) delete out.fields;
    if (Array.isArray(out.metrics)) delete out.metrics;
  }
  return stableJson(out);
}

// ─── The elements of a document ──────────────────────────────────────────────

interface Element {
  kind: ElementKind;
  key: string;
  name: string;
  /** Of a field, and of a metric declared on a dataset. */
  dataset?: string;
  fragment: Obj;
}

interface Read {
  elements: Map<string, Element>;
  /** The model without its elements and texts, with every entry that is no element. */
  rest: string;
}

function read(document: unknown): Read {
  const elements = new Map<string, Element>();
  if (!isObj(document)) return { elements, rest: stableJson(document ?? null) };
  // Entries without a name, and a second one under the same key: no element, so as they are
  const others: unknown[] = [];
  const take = (kind: ElementKind, entries: unknown, keyOf: (name: string) => string, dataset?: string) => {
    for (const entry of list(entries)) {
      const name = isObj(entry) && typeof entry.name === 'string' ? entry.name : '';
      const key = keyOf(name);
      if (name === '' || elements.has(elementId(kind, key))) others.push([kind, dataset ?? null, entry]);
      else elements.set(elementId(kind, key), { kind, key, name, dataset, fragment: entry as Obj });
    }
  };
  const def = definitionOf(document);
  let root: Obj = document;
  if (def) {
    take('dataset', def.datasets, (name) => name);
    for (const dataset of [...elements.values()]) {
      take('field', dataset.fragment.fields, (name) => `${dataset.name}.${name}`, dataset.name);
      take('metric', dataset.fragment.metrics, (name) => metricKey(name, dataset.name), dataset.name);
    }
    take('relationship', def.relationships, (name) => name);
    take('metric', def.metrics, (name) => name);
    const own = withoutTexts('model', def);
    for (const key of ['datasets', 'relationships', 'metrics']) if (Array.isArray(own[key])) delete own[key];
    root = { ...document, semantic_model: [own, ...document.semantic_model.slice(1)] };
  }
  return { elements, rest: stableJson([root, others.map(stableJson).sort()]) };
}

const ofKind = (from: Read, kind: ElementKind): Element[] => [...from.elements.values()].filter((e) => e.kind === kind);

/** The elements that left and those that came, paired when `signature` is the same; each once. */
function renamesOf(kind: ElementKind, before: Read, after: Read, signature: (e: Element) => string): { from: Element; to: Element }[] {
  const left = new Map<string, Element[]>();
  for (const e of ofKind(before, kind)) {
    if (after.elements.has(elementId(kind, e.key))) continue;
    const at = signature(e);
    left.set(at, [...(left.get(at) ?? []), e]);
  }
  if (left.size === 0) return [];
  return ofKind(after, kind).flatMap((to) => {
    if (before.elements.has(elementId(kind, to.key))) return [];
    const from = left.get(signature(to))?.shift();
    return from ? [{ from, to }] : [];
  });
}

// ─── What names a dataset or a field ─────────────────────────────────────────

/** Whether a formula reads something of `name`, quoted or not (`orders.amount`). */
function qualifies(fragment: Obj, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\w$])["\`\\[]?${escaped}["\`\\]]?\\s*\\.`, 'i');
  return objects(fragment.expression?.dialects).some((d) => typeof d.expression === 'string' && pattern.test(d.expression));
}

const endsOn = (relationship: Obj, dataset: string): unknown[][] =>
  (['from', 'to'] as const).filter((end) => lc(relationship[end]) === lc(dataset)).map((end) => list(relationship[`${end}_columns`]));

/**
 * Whether a formula names the column `name`, of `dataset` or without saying of
 * which. Only the name of one of `others` before it says that it is another
 * column. A formula that cannot be read counts when its text has the name.
 * `scalar`: the expression of a field; the reader takes it inside an aggregate.
 */
function namesColumn(formula: unknown, name: string, dataset: string, others: readonly string[], scalar = false): boolean {
  if (typeof formula !== 'string') return true;
  try {
    return metricColumnSpans(scalar ? `MAX(${formula})` : formula).some(({ parts }) => {
      if (lc(parts[parts.length - 1]) !== lc(name)) return false;
      return parts.length !== 2 || lc(parts[0]) === lc(dataset) || !others.some((other) => lc(other) === lc(parts[0]));
    });
  } catch {
    // `mentions` reads quotes as spaces, so it cannot find a name that has one
    return /["`[\]]/.test(name) || mentions(formula, name.trim());
  }
}

/** A rejected element, and the fields and metrics that a rejected dataset has in it. */
const keptElements = (r: ElementProposal): Pick<Element, 'kind' | 'key' | 'dataset' | 'fragment'>[] => {
  const inside = (kind: 'field' | 'metric', entries: unknown) => objects(entries).map((fragment) => ({ kind, key: `${r.key}.${fragment.name}`, dataset: r.key, fragment }));
  const fragment = r.fragment as Obj;
  return [{ ...r, fragment }, ...(r.kind === 'dataset' ? [...inside('field', fragment.fields), ...inside('metric', fragment.metrics)] : [])];
};

/**
 * Something of the model already uses the new name for something else: a
 * formula, a relationship or an element the model keeps. Under that name it
 * would read this element from now on, so the name is not only a name.
 */
function alreadyUsed(before: Read, rejected: readonly ElementProposal[], from: Element, name: string): boolean {
  if (lc(from.name) === lc(name)) return false;
  const { kind } = from;
  const dataset = from.dataset ?? from.name;
  const all = [...before.elements.values(), ...rejected.flatMap(keptElements)];
  if (kind === 'dataset') {
    return (
      all.some((e) => (e.kind === 'metric' && qualifies(e.fragment, name)) || (e.kind === 'relationship' && endsOn(e.fragment, name).length > 0)) ||
      rejected.some((r) => (r.kind === 'field' || r.kind === 'metric') && lc(datasetOf(r)) === lc(name))
    );
  }
  if (kind !== 'field') return false;
  const named = (columns: unknown[]) => columns.some((c) => lc(c) === lc(name));
  const { primary_key, unique_keys } = before.elements.get(elementId('dataset', dataset))?.fragment ?? {};
  if (named(list(primary_key)) || list(unique_keys).some((key) => named(list(key)))) return true;
  const others = ofKind(before, 'dataset').map((d) => d.name);
  return all.some((e) => {
    if (e.kind === 'relationship') return endsOn(e.fragment, dataset).some(named);
    const formulas = objects(e.fragment.expression?.dialects).map((d) => d.expression);
    if (e.kind === 'metric') return formulas.some((formula) => namesColumn(formula, name, dataset, others));
    if (e.kind !== 'field' || lc(datasetOf(e)) !== lc(dataset)) return false;
    return formulas.some((formula) => plainColumn(formula, String(e.fragment.name)) === null && namesColumn(formula, name, dataset, others, true));
  });
}

const datasetOf = ({ kind, key, dataset }: { kind: ElementKind; key: string; dataset?: string }): string | undefined =>
  dataset ?? (kind === 'dataset' ? key : kind === 'relationship' ? undefined : splitChildKey(kind, key).dataset || undefined);

/** The datasets an element is about; null when that cannot be told. */
function datasetsOf(element: Pick<Element, 'kind' | 'key' | 'dataset' | 'fragment'>, names: readonly string[]): string[] | null {
  const { kind, fragment } = element;
  if (kind === 'relationship') return [fragment.from, fragment.to].every((end) => names.includes(end)) ? [fragment.from, fragment.to] : null;
  const own = datasetOf(element);
  if (kind !== 'metric') return own === undefined ? null : [own];
  const read = datasetsRead(fragment, own, names);
  return read && [...new Set(own === undefined ? read : [own, ...read])];
}

/** The datasets a formula reads, `own` for a column without a name before it; null when one cannot be told, and for a formula that names none. */
function datasetsRead(metric: Obj, own: string | undefined, names: readonly string[]): string[] | null {
  const found: (string | undefined)[] = [];
  for (const { expression } of objects(metric.expression?.dialects)) {
    if (typeof expression !== 'string' || /\bselect\b/i.test(expression)) return null;
    try {
      for (const { parts } of metricColumnSpans(expression)) {
        const named = parts.length === 2 ? names.filter((name) => lc(name) === lc(parts[0])) : [];
        found.push(...(parts.length === 1 ? [own] : named.length > 0 ? named : [undefined]));
      }
    } catch {
      return null;
    }
  }
  if (found.length === 0) return own === undefined ? null : [own];
  return found.includes(undefined) ? null : (found as string[]);
}

// ─── The comparison ──────────────────────────────────────────────────────────

/**
 * What a write changes of the structure; nothing when it changes texts and
 * names only. The two sides are read in the shape a model is stored in today.
 */
export function structureChanges(before: ModelSide, after: ModelSide, sources: readonly RunSource[]): StructureChange[] {
  // Every dataset names its source: a key that says what was so without it is no change
  const shapeOf = (side: ModelSide) => inShape(withSourceKeys(side.document, side.sources ?? sources));
  const [start, end] = [before, after].map((side) => read(shapeOf(side)));
  const changes: StructureChange[] = [];
  const names = [...new Set([...ofKind(start, 'dataset'), ...ofKind(end, 'dataset')].map((d) => d.name))];
  const about = (...elements: Pick<Element, 'kind' | 'key' | 'dataset' | 'fragment'>[]): string[] | null => {
    const found = elements.map((e) => datasetsOf(e, names));
    return found.includes(null) ? null : [...new Set(found.flatMap((f) => f ?? []))];
  };

  // A copy of the old document that gets the new names, and every reference to them
  const old = shapeOf(before);
  let expected = read(old);
  const references: ReferenceRename[] = [];
  const rename = (kind: ElementKind, signature: (e: Element) => string) => {
    const found = renamesOf(kind, expected, end, signature);
    if (found.length === 0) return;
    for (const { from: { key }, to } of found) {
      // As the renames before it left it
      const from = expected.elements.get(elementId(kind, key))!;
      const fragment: Obj = { ...from.fragment, name: to.name, ...(kind === 'field' && { expression: to.fragment.expression }) };
      if (to.fragment.expression === undefined && kind === 'field') delete fragment.expression;
      if (kind === 'dataset' || kind === 'field') {
        const dataset = kind === 'dataset' ? from.fragment : expected.elements.get(elementId('dataset', from.dataset!))?.fragment;
        const engine = formulaEngineOfDataset(dataset, sources);
        const { rename: reference } = planElementReplace(old, kind, from.key, fragment, engine, 'in_place');
        if (reference) references.push(reference);
        // The fields of a renamed dataset are read under its new name; the model says what the old one was
        const was = kind === 'field' ? (references.find((x) => x.dataset.from !== x.dataset.to && x.dataset.to === from.dataset)?.dataset.from ?? from.dataset) : undefined;
        if (alreadyUsed(start, before.rejected, { ...from, dataset: was }, to.name)) changes.push({ kind, key: to.key, change: 'renamed', datasets: null });
      } else {
        replaceElementInPlace(old as Obj, kind, from.key, fragment);
      }
      expected = read(old);
    }
  };
  if (isObj(old) && definitionOf(old)) {
    // Its keys name fields, which can have new names too: they are compared below
    rename('dataset', (e) => structureOf('dataset', { ...e.fragment, primary_key: undefined, unique_keys: undefined }));
    rename('field', (e) => `${e.dataset}\u0000${structureOf('field', e.fragment)}`);
    rename('relationship', (e) => structureOf('relationship', e.fragment));
    rename('metric', (e) => `${e.dataset ?? ''}\u0000${structureOf('metric', e.fragment)}`);
  }

  if (expected.rest !== end.rest) changes.push({ kind: 'model', key: 'model', change: 'changed', datasets: null });
  for (const [id, element] of end.elements) {
    const was = expected.elements.get(id);
    if (!was) changes.push({ kind: element.kind, key: element.key, change: 'added', datasets: about(element) });
    else if (structureOf(was.kind, was.fragment) !== structureOf(element.kind, element.fragment)) {
      changes.push({ kind: element.kind, key: element.key, change: 'changed', datasets: about(was, element) });
    }
  }
  for (const [id, element] of expected.elements) {
    if (!end.elements.has(id)) changes.push({ kind: element.kind, key: element.key, change: 'removed', datasets: about(element) });
  }

  // What the model keeps of a rejected element can be accepted later, so nothing new gets in there either
  if (after.rejected.length > 0) {
    const kept = new Set(before.rejected.flatMap((r) => [keptAs(r, before.sources ?? sources), keptAs(r, before.sources ?? sources, references)]));
    for (const r of after.rejected) {
      if (!kept.has(keptAs(r, after.sources ?? sources))) changes.push({ kind: r.kind, key: r.key, change: 'changed', datasets: null });
    }
  }
  return changes;
}

/** A rejected element as text to compare, with the new names of the datasets and fields it is about. */
function keptAs({ kind, key, dataset, fragment }: ElementProposal, sources: readonly RunSource[], references: readonly ReferenceRename[] = []): string {
  const own = structuredClone(fragment) as Obj;
  const normal = definitionOf(inShape(withSourceKeys({ semantic_model: [kind === 'field' ? { datasets: [{ name: 'd', fields: [own] }] } : { [LIST_OF[kind]]: [own] }] }, kind === 'dataset' ? sources : [])))!;
  const kept: Obj = kind === 'field' ? normal.datasets[0].fields[0] : normal[LIST_OF[kind]][0];
  if (kind === 'relationship') for (const names of references) renameInFragment('relationship', kept, names);
  let parent = kind === 'dataset' ? undefined : datasetOf({ kind, key, dataset });
  for (const names of references) if (parent === names.dataset.from) parent = names.dataset.to;
  const children = kind === 'dataset' ? [...objects(kept.fields).map((f) => [f.name, structureOf('field', f)]), ...objects(kept.metrics).map((m) => [m.name, structureOf('metric', m)])] : [];
  return stableJson([kind, parent ?? null, structureOf(kind, kept), children]);
}

/** A copy in the shape a model is stored in today: older ones have values of Knecta elsewhere. */
const inShape = (document: unknown): unknown => prepareOssieDocument(document ?? null).document;

const LIST_OF: Record<ElementKind, string> = { dataset: 'datasets', field: 'fields', relationship: 'relationships', metric: 'metrics' };

/** The sources that a check of one element reads: those of its datasets, all when one of them does not tell. */
export function sourcesOfElement(document: unknown, element: Pick<Element, 'kind' | 'key' | 'dataset' | 'fragment'>, sources: readonly RunSource[]): string[] {
  const names = objects(definitionOf(document)?.datasets).map((d) => d.name as string);
  return sourcesOfChange({ kind: element.kind, key: element.key, change: 'changed', datasets: datasetsOf(element, names) }, [{ document, rejected: [] }], sources);
}

/** The sources a change is about, among `sources`: those of its datasets before and after, all when one of them does not tell. */
export function sourcesOfChange(change: StructureChange, sides: readonly ModelSide[], sources: readonly RunSource[]): string[] {
  const all = sources.map((s) => s.key);
  if (change.datasets === null || change.datasets.length === 0) return all;
  const found = sides.flatMap((side) => objects(definitionOf(side.document)?.datasets).filter((d) => change.datasets!.includes(d.name)));
  if (found.length === 0) return all;
  const keys = found.map((dataset) => sourceKeysOf(dataset, sources));
  return keys.includes(null) ? all : [...new Set(keys.flatMap((k) => k ?? []))];
}

/** The sources a dataset reads; null when that cannot be told. */
export function sourceKeysOf(dataset: unknown, sources: readonly RunSource[]): string[] | null {
  // A model with one source has every dataset in it, also one whose text names no table
  if (sources.length === 1) return [sources[0].key];
  const parsed = parseDatasetSource(dataset, sources);
  const known = (key: string) => sources.some((s) => s.key === key);
  if (parsed.kind === 'query') return parsed.sourceKeys.length > 0 && parsed.sourceKeys.every(known) ? parsed.sourceKeys : null;
  return parsed.kind === 'table' && parsed.sourceKey !== null ? [parsed.sourceKey] : null;
}

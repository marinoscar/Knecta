/**
 * #620: replace one element of a semantic model and follow its references.
 * Pure: no database, no logging, and the given document is never changed,
 * unless the caller asks for `in_place` (see `ReplaceMode`).
 *
 * What names a dataset or a field, and what happens to it:
 * - relationships name both, and a dataset's keys name its fields: rewritten;
 * - a metric's formula names the dataset and the source *column*
 *   (`source-columns.ts`), so a field that only gets a new name leaves it
 *   alone. It is rewritten in every dialect when the reference can be told,
 *   with the readers of `field-remap.ts`, else listed with `needsEdit`;
 * - business concept mappings and verified queries are neither changed nor
 *   listed (design record, section 5.2).
 */
import { sameSourceText } from '../sources/dataset-source';
import { metricColumnSpans } from '../agent/metrics/metric-expression';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import {
  ElementKind,
  definitionOf,
  elementAt,
  extractElements,
  metricElements,
  metricKey,
  replaceElement,
  replaceElementInPlace,
  stableJson,
} from './element-document';
import { ColumnRewrite, Reading, columnSql, mentions, referencedDataset, rewriteFormula } from './field-remap';
import { sourceColumnOf } from './source-columns';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

export interface ReplaceDependent {
  kind: ElementKind;
  key: string;
  /** `rewritten`: its check stays. `check_reset`: back to `not_checked`, rewritten or not. `none`: left as it is. */
  change: 'rewritten' | 'check_reset' | 'none';
  /** The formula may name what changed and was left as it is; a person has to look at it. */
  needsEdit: boolean;
}

/** New names of one dataset and of its fields (old name, lower case, to new name). */
export interface ReferenceRename {
  dataset: { from: string; to: string };
  fields: ReadonlyMap<string, string>;
}

export interface ElementReplacePlan {
  document: Obj;
  /** The element's key after the change; null when the fragment has no name. */
  newKey: string | null;
  /** Every element whose key changes: the element, and what a renamed dataset holds. */
  renames: { kind: ElementKind; from: string; to: string }[];
  /** For fragments kept outside the document (`renameInFragment`); null when no dataset or field has a new name. */
  rename: ReferenceRename | null;
  dependents: ReplaceDependent[];
  /** Stored fields of the dataset that the fragment lacks. */
  removedFields: string[];
}

interface ColumnChange {
  field: Obj;
  /** What a formula names today. */
  from: string;
  /** The column it should name; null when that cannot be told, so a reference is listed and not rewritten. */
  to: string | null;
  /** The field reads something else now, so a check that used it no longer applies. */
  readsAnother: boolean;
}

/**
 * What a plan may do with the given document. A caller that plans many
 * replaces on one large model must not copy it each time (#1279).
 * - `copy`: the default; the given document is not changed.
 * - `in_place`: the document is the caller's own, and is changed and returned.
 * - `dependents`: only the dependents are wanted; nothing is changed, and
 *   `document` of the plan is the given one, without the replace.
 */
export type ReplaceMode = 'copy' | 'in_place' | 'dependents';

/** Stands for "another column" where only the fact that a formula names the old one matters. */
const UNKNOWN_COLUMN = 'knecta_unknown_column';

export function planElementReplace(
  document: unknown,
  kind: ElementKind,
  key: string,
  fragment: Obj,
  databaseType: string | null = null,
  mode: ReplaceMode = 'copy',
): ElementReplacePlan {
  let next: Obj;
  let element: { name: string; dataset?: string; fragment: Obj } | null | undefined;
  // The datasets as they were: what formulas are read against
  let oldDatasets: Obj[] = [];
  if (mode === 'copy') {
    next = replaceElement(document, kind, key, fragment);
    element = extractElements(document).find((e) => e.kind === kind && e.key === key) as typeof element;
    oldDatasets = objects(definitionOf(document)?.datasets);
  } else {
    element = elementAt(document, kind, key);
    oldDatasets = objects(definitionOf(document)?.datasets);
    if (mode === 'in_place') {
      // The one dataset whose list of fields is about to change keeps a copy of the old list
      if (kind === 'field') {
        oldDatasets = oldDatasets.map((d) => (d.name === element?.dataset ? { ...d, fields: [...objects(d.fields)] } : d));
      }
      next = replaceElementInPlace(document as Obj, kind, key, fragment);
    } else next = document as Obj;
  }
  const name = typeof fragment.name === 'string' && fragment.name !== '' ? fragment.name : null;
  const plan: ElementReplacePlan = { document: next, newKey: null, renames: [], rename: null, dependents: [], removedFields: [] };
  if (!element) return plan;
  if (name !== null) {
    plan.newKey =
      kind === 'field' ? `${element.dataset}.${name}` : kind === 'metric' ? metricKey(name, element.dataset) : name;
    if (plan.newKey !== key) plan.renames.push({ kind, from: key, to: plan.newKey });
  }
  if (kind !== 'dataset' && kind !== 'field') return plan;

  const oldDataset = oldDatasets.find((d) => d.name === element.dataset)!;
  const datasetName = { from: String(oldDataset.name), to: kind === 'dataset' && name !== null ? name : String(oldDataset.name) };
  const pairs: [Obj, Obj][] = [];
  if (kind === 'field') {
    pairs.push([element.fragment, fragment]);
  } else {
    const newFields = new Map(objects(fragment.fields).map((f) => [f.name, f]));
    for (const f of objects(oldDataset.fields)) {
      const now = newFields.get(f.name);
      if (now) pairs.push([f, now]);
      else if (typeof f.name === 'string') plan.removedFields.push(f.name);
    }
    if (datasetName.from !== datasetName.to) {
      for (const f of objects(oldDataset.fields)) {
        if (typeof f.name === 'string') plan.renames.push({ kind: 'field', from: `${datasetName.from}.${f.name}`, to: `${datasetName.to}.${f.name}` });
      }
      for (const m of objects(oldDataset.metrics)) {
        if (typeof m.name === 'string') plan.renames.push({ kind: 'metric', from: metricKey(m.name, datasetName.from), to: metricKey(m.name, datasetName.to) });
      }
    }
  }
  const rename: ReferenceRename = {
    dataset: datasetName,
    fields: new Map(kind === 'field' && name !== null && name !== element.name ? [[lc(element.name), name]] : []),
  };
  if (datasetName.from !== datasetName.to || rename.fields.size > 0) plan.rename = rename;

  const sourceChanged = kind === 'dataset' && !sameSourceText(oldDataset, fragment);
  const changes = columnChanges(pairs);
  const moved = new Set(changes.filter((c) => c.readsAnother).map((c) => lc(c.field.name)));

  if (kind === 'field' && plan.rename) {
    let own = objects(definitionOf(next)?.datasets).find((d) => d.name === datasetName.from);
    if (mode === 'dependents' && own) own = { ...own };
    if (own && renameInFragment('dataset', own, rename)) {
      plan.dependents.push({ kind: 'dataset', key: datasetName.from, change: 'rewritten', needsEdit: false });
    }
  }
  for (const stored of objects(definitionOf(next)?.relationships)) {
    // Only a relationship with an end on the dataset can be reset or rewritten
    if (typeof stored.name !== 'string' || (stored.from !== datasetName.from && stored.to !== datasetName.from)) continue;
    const r: Obj = mode === 'dependents' && plan.rename !== null ? (JSON.parse(JSON.stringify(stored)) as Obj) : stored;
    const joins = (end: unknown, columns: unknown) =>
      end === datasetName.from && (sourceChanged || (Array.isArray(columns) && columns.some((c) => moved.has(lc(c)))));
    const reset = joins(r.from, r.from_columns) || joins(r.to, r.to_columns);
    const rewritten = plan.rename !== null && renameInFragment('relationship', r, rename);
    if (reset || rewritten) plan.dependents.push({ kind: 'relationship', key: r.name, change: reset ? 'check_reset' : 'rewritten', needsEdit: false });
  }
  const def = definitionOf(next);
  let datasets: unknown = def?.datasets;
  // Without the replace, the metrics of the replaced dataset are those of the fragment
  if (mode === 'dependents' && kind === 'dataset') {
    datasets = objects(datasets).map((d) => (d === oldDataset ? { name: datasetName.to, metrics: fragment.metrics ?? d.metrics } : d));
  }
  const metrics = metricElements(datasets, def?.metrics);
  const follow = { oldDatasets, oldDataset, datasetName, sourceChanged, changes, databaseType };
  plan.dependents.push(...followInMetrics(metrics, follow, mode !== 'dependents'));
  return plan;
}

/**
 * Rename a dataset or its fields in what one fragment says about them: the
 * ends, columns and stored column types of a relationship, or the keys of the
 * dataset itself. Mutates the fragment; true when it changed.
 */
export function renameInFragment(kind: 'relationship' | 'dataset', fragment: Obj, rename: ReferenceRename): boolean {
  const before = stableJson(fragment);
  const column = (c: unknown) => rename.fields.get(lc(c)) ?? c;
  if (kind === 'dataset') {
    if (Array.isArray(fragment.primary_key)) fragment.primary_key = fragment.primary_key.map(column);
    if (Array.isArray(fragment.unique_keys)) fragment.unique_keys = fragment.unique_keys.map((k: unknown) => (Array.isArray(k) ? k.map(column) : k));
    return stableJson(fragment) !== before;
  }
  const { from, to } = rename.dataset;
  const types = isObj(knectaValue(fragment, 'column_types')) ? (JSON.parse(JSON.stringify(knectaValue(fragment, 'column_types'))) as Obj) : null;
  let typesChanged = false;
  for (const [end, columns] of [['from', 'from_columns'], ['to', 'to_columns']] as const) {
    if (fragment[end] !== from) continue;
    fragment[end] = to;
    if (Array.isArray(fragment[columns])) fragment[columns] = fragment[columns].map(column);
    if (rename.fields.size === 0 || !isObj(types?.[columns])) continue;
    types![columns] = Object.fromEntries(Object.entries(types![columns]).map(([c, v]) => [column(c), v]));
    typesChanged = true;
  }
  if (types && typesChanged) {
    if (isObj(fragment.ai_context)) delete fragment.ai_context.column_types;
    setKnectaValues(fragment, { column_types: types });
  }
  return stableJson(fragment) !== before;
}

/** What each stored field reads before and after, for the fields whose name or expression changed. */
function columnChanges(pairs: readonly [Obj, Obj][]): ColumnChange[] {
  const out: ColumnChange[] = [];
  for (const [field, now] of pairs) {
    const from = sourceColumnOf(field);
    const to = sourceColumnOf(now);
    const readsAnother = from === null || to === null ? stableJson(field.expression) !== stableJson(now.expression) : lc(from) !== lc(to);
    // A renamed field on the same column: formulas name the column, unless they name the field by mistake
    const renamed = field.name !== now.name && lc(from) !== lc(field.name);
    if (!readsAnother && !renamed) continue;
    out.push({ field, from: from ?? String(field.name), to: from === null ? null : to, readsAnother });
  }
  // Two fields that trade columns: following one would undo the other
  const left = new Set(out.map((c) => lc(c.from)));
  return out.map((c) => (c.readsAnother && c.to !== null && left.has(lc(c.to)) ? { ...c, to: null } : c));
}

interface MetricFollow {
  oldDatasets: Obj[];
  oldDataset: Obj;
  datasetName: { from: string; to: string };
  sourceChanged: boolean;
  changes: ColumnChange[];
  databaseType: string | null;
}

function followInMetrics(metrics: ReturnType<typeof metricElements>, f: MetricFollow, write: boolean): ReplaceDependent[] {
  const out: ReplaceDependent[] = [];
  if (f.datasetName.from === f.datasetName.to && !f.sourceChanged && f.changes.length === 0) return out;
  for (const m of metrics) {
    // A dataset metric's own dataset, as it was: the readers compare with the old datasets
    const own = m.dataset === undefined ? null : (f.oldDatasets.find((d) => d.name === (m.dataset === f.datasetName.to ? f.datasetName.from : m.dataset)) ?? null);
    const entries = objects((m.fragment as Obj).expression?.dialects).filter((d) => typeof d.expression === 'string');
    const results = entries.map((d) => followFormula(d.expression, own, d.dialect, f));
    const reset = results.some((r) => r.stale);
    // All dialects or none: a half-changed metric would mean two things
    if (results.some((r) => r.text === null)) {
      out.push({ kind: 'metric', key: m.key, change: reset ? 'check_reset' : 'none', needsEdit: true });
      continue;
    }
    const rewritten = results.some((r, i) => r.text !== entries[i].expression);
    if (write) entries.forEach((d, i) => (d.expression = results[i].text));
    // An edited formula has to be checked again, also when it means the same
    if (rewritten || reset) out.push({ kind: 'metric', key: m.key, change: 'check_reset', needsEdit: false });
  }
  return out;
}

/** The formula after the change (null when a reference is unsure), and whether its last check no longer applies. */
function followFormula(text: string, own: Obj | null, dialect: unknown, f: MetricFollow): { text: string | null; stale: boolean } {
  let out: string | null = text;
  let stale = false;
  if (f.sourceChanged) {
    const reading = readSource(text, own, f);
    stale = reading !== 'other';
    if (reading === 'unsure') out = null;
  }
  for (const change of f.changes) {
    const ctx: ColumnRewrite = {
      datasets: f.oldDatasets,
      dataset: f.oldDataset,
      field: change.field,
      from: change.from,
      to: change.to ?? UNKNOWN_COLUMN,
      // Without a look at the warehouse, a name that is not the field's column may be a column of its own
      live: { has: () => true },
      databaseType: f.databaseType,
    };
    const base: string = out ?? text;
    const changed = rewriteFormula(base, own, dialect, ctx);
    if (changed === base) continue;
    if (change.readsAnother) stale = true;
    out = changed === null || change.to === null || out === null ? null : changed;
  }
  if (out !== null && f.datasetName.from !== f.datasetName.to) out = renameQualifier(out, own, dialect, f);
  return { text: out, stale };
}

/** Whether the formula reads the dataset; `unsure` also when it names the old table, which is gone from the model. */
function readSource(text: string, own: Obj | null, f: MetricFollow): Reading {
  let spans: ReturnType<typeof metricColumnSpans>;
  try {
    spans = metricColumnSpans(text);
  } catch {
    return own === f.oldDataset || mentions(text, f.datasetName.from) ? 'unsure' : 'other';
  }
  let result: Reading = 'other';
  for (const { parts } of spans) {
    const reading = referencedDataset(parts, own, { datasets: f.oldDatasets, dataset: f.oldDataset });
    if (reading === 'other' || (parts.length === 1 && reading === 'unsure')) continue;
    const byName = parts.length === 1 || (parts.length === 2 && lc(parts[0]) === lc(f.datasetName.from));
    if (reading === 'unsure' || !byName) return 'unsure';
    result = 'ours';
  }
  return result;
}

const QUALIFIER = /("(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)(\s*\.\s*)$/;

/** The formula with the dataset's new name where it named the old one; null when that cannot be told. */
function renameQualifier(text: string, own: Obj | null, dialect: unknown, f: MetricFollow): string | null {
  let spans: ReturnType<typeof metricColumnSpans>;
  try {
    spans = metricColumnSpans(text);
  } catch {
    return mentions(text, f.datasetName.from) ? null : text;
  }
  let out = text;
  // From the end, so the earlier positions stay right
  for (const span of [...spans].reverse()) {
    if (span.parts.length !== 2) continue;
    const qualifier = lc(span.parts[0]);
    const reading = referencedDataset(span.parts, own, { datasets: f.oldDatasets, dataset: f.oldDataset });
    if (qualifier === lc(f.datasetName.from) && reading === 'ours') {
      const at = QUALIFIER.exec(out.slice(0, span.start));
      if (!at) return null;
      out = out.slice(0, at.index) + columnSql(f.datasetName.to, f.databaseType, dialect) + at[2] + out.slice(span.start);
    } else if (qualifier === lc(f.datasetName.to) && reading !== 'ours') {
      // It meant another dataset by its table, and would read as this one after the rename
      return null;
    }
  }
  if (out === text) return text;
  try {
    metricColumnSpans(out);
    return out;
  } catch {
    // The new name cannot be written in a formula Knecta can read back
    return null;
  }
}

/** Whether two relationship fragments join the same: ends, columns and cardinality. */
export function sameJoin(a: Obj, b: Obj): boolean {
  const join = (r: Obj) =>
    stableJson([r.from, r.to, strings(r.from_columns) ? r.from_columns.map(lc) : null, strings(r.to_columns) ? r.to_columns.map(lc) : null, knectaValue(r, 'cardinality') ?? null]);
  return join(a) === join(b);
}

/**
 * #670: what names a field whose column left the result of a dataset's new
 * query. Nothing is rewritten: a relationship that joins on the field and a
 * metric whose formula names its column have to be edited first, and a key of
 * the dataset that holds it is the dataset's own to change.
 */
export function droppedFieldDependents(document: unknown, datasetName: string, fields: readonly string[]): ReplaceDependent[] {
  const def = definitionOf(document);
  const dataset = objects(def?.datasets).find((d) => d.name === datasetName);
  const names = new Set(fields.map(lc));
  const columns = objects(dataset?.fields)
    .filter((f) => names.has(lc(f.name)))
    .map((f) => sourceColumnOf(f) ?? String(f.name));
  const out: ReplaceDependent[] = [];
  for (const r of objects(def?.relationships)) {
    if (typeof r.name !== 'string') continue;
    const joins = (end: unknown, cols: unknown) => end === datasetName && Array.isArray(cols) && cols.some((c) => names.has(lc(c)));
    if (joins(r.from, r.from_columns) || joins(r.to, r.to_columns)) out.push({ kind: 'relationship', key: r.name, change: 'none', needsEdit: true });
  }
  for (const m of extractElements(document).filter((e) => e.kind === 'metric')) {
    const texts = objects((m.fragment as Obj).expression?.dialects).map((d) => d.expression);
    // A formula names a column of this dataset with the dataset in front; only a metric of the dataset itself may leave it out
    const own = m.dataset === datasetName;
    const named = (t: unknown, c: string) => (own && mentions(t, c)) || qualified(t, datasetName, c);
    if (texts.some((t) => columns.some((c) => named(t, c)))) out.push({ kind: 'metric', key: m.key, change: 'none', needsEdit: true });
  }
  return out;
}

/** Whether a formula holds `dataset.column`, quoted or not, in any letter case. */
function qualified(text: unknown, dataset: string, column: string): boolean {
  if (typeof text !== 'string') return false;
  const part = (name: string) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return `(?:"${escaped}"|\`${escaped}\`|\\[${escaped}\\]|${escaped})`;
  };
  return new RegExp(`(?<![\\w$])${part(dataset)}\\s*\\.\\s*${part(column)}(?![\\w$])`, 'i').test(text);
}

/**
 * SMA.4 (#622): what the three kinds of draft share: the document a draft is
 * made against (with the editor's unsaved dataset in it), names that are
 * free, texts written to their stored place, and the choice of datasets that
 * fit in a prompt. Pure: no database, no logging.
 */
import { databaseOfSource, sameSourceText, statedSourceKey } from '../sources/dataset-source';
import { withSourceKeys, type RunSource } from '../sources/run-sources';
import { estimateTokens } from '../agent/verify/verify-findings';
import { sanitizeSynonyms } from '../agent/describe/describe-output';
import { definitionOf } from '../elements/element-document';
import { datasetsOf, findDataset, synonymsOf } from '../suggestions/suggestion-input';
import type { Fragment } from './draft-types';

export const isObj = (v: unknown): v is Fragment => typeof v === 'object' && v !== null && !Array.isArray(v);
export const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const norm = (v: unknown): string => text(v).toLowerCase();

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

/** A copy of the document that holds the unsaved dataset, in place of a stored one of the same name. */
export function withUnsavedDataset(doc: unknown, dataset: Fragment | null | undefined): unknown {
  if (!dataset) return doc;
  const copy = clone(doc);
  const def = definitionOf(copy);
  if (!def) return doc;
  const list: unknown[] = Array.isArray(def.datasets) ? def.datasets : [];
  const at = list.findIndex((d) => isObj(d) && norm(d.name) === norm(dataset.name));
  if (at >= 0) list[at] = clone(dataset);
  else list.push(clone(dataset));
  def.datasets = list;
  return copy;
}

/**
 * The model as a draft sees it when the dataset in the editor names a source
 * the model does not have (#647): with that source, as far as the fragment
 * tells, so that no prompt shows the dataset as one of another connection. Its
 * engine is not known and not named. The same model otherwise.
 */
export function withStatedSource<M extends { model: unknown; sources: readonly RunSource[] }>(
  model: M,
  dataset: Fragment | null | undefined,
  stored?: Fragment | null,
): M {
  const key = statedSourceKey(dataset);
  if (key === null || key === statedSourceKey(stored) || model.sources.some((s) => s.key === key)) return model;
  const source: RunSource = { key, connectionId: '', databaseName: databaseOfSource(dataset!.source), dbType: null };
  return { ...model, model: withSourceKeys(model.model, model.sources), sources: [...model.sources, source] };
}

/** The dataset a person or the model named, letter case ignored when no name is exact. */
export function resolveDataset(doc: unknown, name: unknown): Fragment | undefined {
  return findDataset(doc, text(name)) ?? datasetsOf(doc).find((d) => norm(d.name) === norm(name));
}

/**
 * The stored evidence of a dataset holds for a fragment only while both read
 * the same table: an unsaved dataset, or one pointed at another source, has none.
 */
export function readsStoredSource(doc: unknown, fragment: Fragment, storedName: string): boolean {
  const stored = findDataset(doc, storedName);
  return !!stored && sameSourceText(stored, fragment);
}

/** `name`, or `name_2`, `name_3`, ... when it is taken (letter case ignored). */
export function freeName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  let out = name;
  for (let i = 2; used.has(out.toLowerCase()); i += 1) out = `${name}_${i}`;
  return out;
}

/** Synonyms the element has, then the drafted ones; deduplicated and capped. */
export function mergeSynonyms(element: Fragment, drafted: string[], rawName: string): string[] {
  return sanitizeSynonyms([...synonymsOf(element), ...drafted], rawName);
}

/**
 * Merge values into `ai_context` (mutates). A plain-text `ai_context` is an
 * instruction, so it becomes `instructions` and nothing of it is lost.
 */
export function setAiContext(element: Fragment, values: Fragment): void {
  const own = element.ai_context;
  const base = isObj(own) ? { ...own } : text(own) ? { instructions: text(own) } : {};
  const merged: Fragment = { ...base, ...values };
  if (Object.keys(merged).length > 0) element.ai_context = merged;
}

/** A relationship's description is `ai_context.instructions`; it replaces plain text and the older `notes`. Mutates. */
export function setRelationshipDescription(relationship: Fragment, description: string): void {
  const { notes: _notes, ...rest } = isObj(relationship.ai_context) ? relationship.ai_context : {};
  relationship.ai_context = { ...rest, instructions: description };
}

/**
 * The datasets whose text fits the token budget: the required ones always,
 * then the others in rank order (highest score first, document order within a
 * score). Nothing is left out silently: the caller lists `omitted`.
 */
export function fitDatasets<T extends { name: string }>(
  datasets: T[],
  render: (dataset: T) => string,
  required: ReadonlySet<string>,
  score: (dataset: T) => number,
  budget: number,
): { included: T[]; omitted: T[] } {
  const ranked = datasets
    .map((dataset, i) => ({ dataset, i, must: required.has(dataset.name), score: score(dataset) }))
    .sort((a, b) => Number(b.must) - Number(a.must) || b.score - a.score || a.i - b.i);
  const kept = new Set<T>();
  let used = 0;
  for (const { dataset, must } of ranked) {
    const cost = estimateTokens(render(dataset));
    if (!must && used + cost > budget) continue;
    used += cost;
    kept.add(dataset);
  }
  return { included: datasets.filter((d) => kept.has(d)), omitted: datasets.filter((d) => !kept.has(d)) };
}

import { extractElements } from '../../semantic-models/elements/element-document';
import { sourceColumnOf } from '../../semantic-models/elements/source-columns';
import { datasetsOf, fieldsOf } from '../../semantic-models/suggestions/suggestion-input';
import type { ElementKind } from './usage-codes';

/** The kinds the semantic model holds; concepts are in the business ontology. */
export type ModelElementKind = Exclude<ElementKind, 'concept'>;

export interface ModelElements {
  /** As usage records write them. */
  names: string[];
  /** Fields no record can name, so not in `names`: whether an answer used them is not known. */
  untracked: number;
}

/** The elements of one kind in a model document; null when it holds no dataset. Pure. */
export function modelElements(model: unknown, kind: ModelElementKind): ModelElements | null {
  const datasets = datasetsOf(model);
  if (datasets.length === 0) return null;
  if (kind === 'dataset') return tracked(datasets.map((d) => d.name));
  if (kind !== 'field') return tracked(extractElements(model).flatMap((e) => (e.kind === kind ? [e.name] : [])));
  const all = new Set(datasets.flatMap((d) => fieldsOf(d).map((f) => `${d.name}.${f.name}`)));
  const { names } = tracked([...fieldsByColumn(datasets).values()]);
  return { names, untracked: all.size - names.length };
}

const tracked = (names: string[]): ModelElements => ({ names: [...new Set(names)], untracked: 0 });

/**
 * `dataset.column` (lower case) to `dataset.field`. An answer is recorded by
 * the columns it read, so a calculated field, and a second field on the same
 * column, is in no record.
 */
export function fieldsByColumn(datasets: ReturnType<typeof datasetsOf>): Map<string, string> {
  const columns = new Map<string, string>();
  for (const dataset of datasets) {
    for (const field of fieldsOf(dataset)) {
      const column = sourceColumnOf(field);
      if (column === null) continue;
      const name = `${dataset.name}.${field.name}`;
      const key = `${dataset.name}.${column}`.toLowerCase();
      // Of several fields on one column, the one named like it, else the first
      if (!columns.has(key) || name.toLowerCase() === key) columns.set(key, name);
    }
  }
  return columns;
}

import { extractElements } from '../../semantic-models/elements/element-document';
import { datasetsOf, fieldsOf } from '../../semantic-models/suggestions/suggestion-input';
import type { ElementKind } from './usage-codes';

/** The kinds the semantic model holds; concepts are in the business ontology. */
export type ModelElementKind = Exclude<ElementKind, 'concept'>;

/** The names of one kind in a model document, as usage records write them; null when it holds no dataset. Pure. */
export function modelElementNames(model: unknown, kind: ModelElementKind): string[] | null {
  const datasets = datasetsOf(model);
  if (datasets.length === 0) return null;
  if (kind === 'dataset') return unique(datasets.map((d) => d.name));
  if (kind === 'field') return unique(datasets.flatMap((d) => fieldsOf(d).map((f) => `${d.name}.${f.name}`)));
  return unique(extractElements(model).flatMap((e) => (e.kind === kind ? [e.name] : [])));
}

const unique = (names: string[]): string[] => [...new Set(names)];

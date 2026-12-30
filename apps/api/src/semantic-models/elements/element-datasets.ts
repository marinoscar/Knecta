import { extractElements, firstExpression } from './element-document';

type Obj = Record<string, any>;

/** Of these datasets, those a formula names (`orders.amount`). */
export const datasetsNamedIn = (expression: string, names: readonly string[]): string[] =>
  names.filter((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`, 'i').test(expression));

/**
 * The datasets that elements of a document are about: a dataset or field its
 * own, a relationship both sides, a metric the one it is declared on and those
 * its formula names. An element that is not in the document has none.
 */
export function datasetsOfElements(document: unknown, wanted: readonly { kind: string; key: string }[]): Obj[] {
  const elements = extractElements(document);
  const datasets = elements.filter((e) => e.kind === 'dataset');
  const names = datasets.map((d) => d.name);
  const keys = new Set(wanted.map(({ kind, key }) => `${kind}:${key}`));
  const about = new Set<unknown>();
  for (const { kind, key, dataset, fragment } of elements) {
    if (!keys.has(`${kind}:${key}`)) continue;
    if (dataset) about.add(dataset);
    if (kind === 'relationship') about.add(fragment.from).add(fragment.to);
    if (kind === 'metric') for (const name of datasetsNamedIn(firstExpression(fragment.expression), names)) about.add(name);
  }
  return datasets.filter((d) => about.has(d.name)).map((d) => d.fragment);
}

/**
 * The row of a stored field: the dataset editor has only the dataset's
 * fragment, and a field is written by its id (#623). Null when the model has
 * no such field any more, so the loaded dataset is an old one.
 */
import { listElements, type ModelElement } from '../../../../services/semanticModelElements';

const PAGE_SIZE = 100;

export async function findStoredField(modelId: string, dataset: string, name: string): Promise<ModelElement | null> {
  const key = `${dataset}.${name}`;
  // The search also matches longer names, so a short name in a wide dataset can be on a later page
  for (let page = 1; ; page += 1) {
    const found = await listElements(modelId, { kind: 'field', dataset, q: name, page, pageSize: PAGE_SIZE });
    const row = found.items.find((e) => e.key === key);
    if (row) return row.inModel ? row : null;
    if (found.items.length === 0 || page * PAGE_SIZE >= found.total) return null;
  }
}

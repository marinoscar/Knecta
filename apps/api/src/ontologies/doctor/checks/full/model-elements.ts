/** The elements of the stored model that a full examination tests (OD.10, #578). Pure. */
import { extractElements, type DocElement } from '../../../../semantic-models/elements/element-document';
import type { ModelElementRow } from '../model-checks';

/** A row of `semantic_model_elements`, with the origin the proof reads. */
export interface ExaminedElementRow extends ModelElementRow {
  origin: string;
}

export interface ExaminedElement {
  element: DocElement;
  /** Origin of its row; `generated` for a model whose rows were never created. */
  origin: string;
}

/** The elements of one kind that are in the model, not rejected and not known to fail, in document order. */
export function elementsToExamine(
  model: unknown,
  rows: readonly ExaminedElementRow[],
  kind: 'relationship' | 'metric',
  known: ReadonlySet<string>,
): ExaminedElement[] {
  const byKey = new Map(rows.filter((r) => r.kind === kind).map((r) => [r.key, r]));
  return extractElements(model).flatMap((element) => {
    if (element.kind !== kind || known.has(element.key)) return [];
    const row = byKey.get(element.key);
    if (row && (!row.inModel || row.reviewStatus === 'rejected')) return [];
    return [{ element, origin: row?.origin ?? 'generated' }];
  });
}

// Where the data gaps and their items are on the ontology page.
import type { DataGapKind } from '../../../types/dataGaps';

/** `?section=` of the tab. */
export const DATA_GAPS_SECTION = 'gaps';

export const dataGapsPath = (ontologyId: string): string => `/ontologies/${ontologyId}?section=${DATA_GAPS_SECTION}`;

/** The URL state that opens an item in the concept drawer: the concept, at the tab that lists the item. */
export function gapDrawerParams(concept: string, kind: DataGapKind | undefined): Record<string, string> {
  const tab = kind === 'attribute' ? 'attributes' : kind === 'relationship' ? 'relationships' : null;
  return { concept, ...(tab && { tab }) };
}

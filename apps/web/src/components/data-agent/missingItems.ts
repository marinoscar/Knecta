// What an answer lacked data for, from its metadata only (#1235).
import type { DataChatMessage } from '../../types';
import type { DataGapItem, PartialGap } from '../../types/dataGaps';

export type MissingItem = Omit<DataGapItem, 'kind'> & Partial<Pick<PartialGap, 'kind' | 'leftOut' | 'notShown'>>;

export interface MissingItems {
  /** Nothing was answered, or an answer that leaves these items out. */
  answer: 'refused' | 'partial';
  items: MissingItem[];
}

/**
 * The items of a refusal (`cannotAnswer.concepts`) or of a partial answer
 * (`partialGaps`); null when there is nothing to list.
 *
 * `cannotAnswer.concepts` was stored long before this card. Those refusals name
 * their concepts in the text and must look as they always did, so the card needs
 * a mark that only newer answers have: `dataGaps` (the answer was looked at for
 * gaps) or `businessOnly` (an ontology without data). `dataGaps` alone never
 * makes a card: an answer that has them and no refusal did not change.
 */
export function missingItemsOf(metadata: DataChatMessage['metadata']): MissingItems | null {
  const concepts = metadata?.cannotAnswer?.concepts ?? [];
  const gaps = metadata?.dataGaps ?? [];
  if (concepts.length > 0) {
    if (!metadata?.businessOnly && gaps.length === 0) return null;
    return { answer: 'refused', items: concepts.map((c) => ({ ...c, kind: gaps.find((g) => g.name === c.name)?.kind })) };
  }
  const partial = metadata?.partialGaps ?? [];
  return partial.length > 0 ? { answer: 'partial', items: partial } : null;
}

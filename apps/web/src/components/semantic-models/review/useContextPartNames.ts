/** The names of the context parts that provenance entries point to (#1348). An entry holds only the id of its part. */
import { useEffect, useState } from 'react';
import type { ProvenanceEntry } from '../../../services/semanticModelElements';
import { getGenerationContext } from '../../../services/semanticModelSuggestions';
import { partNames, type PartNames } from './provenanceText';

/** Undefined while they are read; null when they could not be, or none is wanted. */
export function useContextPartNames(modelId: string | null, entries: readonly ProvenanceEntry[]): PartNames | undefined {
  const wanted = modelId !== null && entries.some((e) => e.partId !== undefined);
  const [read, setRead] = useState<{ modelId: string; names: PartNames } | null>(null);

  useEffect(() => {
    if (!wanted || !modelId) return;
    let live = true;
    getGenerationContext(modelId)
      .then(({ parts }) => live && setRead({ modelId, names: partNames(parts ?? []) }))
      // The entries then say "a document" without its name
      .catch(() => live && setRead({ modelId, names: null }));
    return () => {
      live = false;
    };
  }, [modelId, wanted]);

  if (!wanted) return null;
  return read?.modelId === modelId ? read.names : undefined;
}

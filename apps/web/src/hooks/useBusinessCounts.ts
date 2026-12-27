// How many concepts and links between them an ontology holds, for the header of
// one that started from the business (#1229). Null until known, and when it
// could not be read: the header then leaves the counts out.
import { useEffect, useState } from 'react';

import { getBusinessSummary } from '../services/businessOntology';

export interface BusinessCounts {
  concepts: number;
  relationships: number;
}

export function useBusinessCounts(ontologyId: string | undefined, active: boolean, reloadKey: string | number): BusinessCounts | null {
  const [counts, setCounts] = useState<BusinessCounts | null>(null);
  useEffect(() => {
    if (!active || !ontologyId) {
      setCounts(null);
      return undefined;
    }
    let current = true;
    getBusinessSummary(ontologyId).then(
      (s) => current && setCounts({ concepts: s.concepts, relationships: s.links }),
      () => current && setCounts(null),
    );
    return () => {
      current = false;
    };
  }, [ontologyId, active, reloadKey]);
  return counts;
}

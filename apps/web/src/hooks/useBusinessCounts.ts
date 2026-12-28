// How many concepts and links between them an ontology holds, for the header of
// one that started from the business (#1229), and how many concepts have no
// data to offer "Connect data" beside the data gaps (#1237). Null until known,
// and when it could not be read: the page then leaves out what needs them.
import { useEffect, useState } from 'react';

import { UNASSIGNED_DOMAIN, getBusinessSummary } from '../services/businessOntology';

export interface BusinessCounts {
  concepts: number;
  relationships: number;
  /** Domains, with or without concepts (#1292). */
  domains: number;
  /** Concepts with no mapping (`status.none`): what the matching screen lists. */
  withoutData: number;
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
      (s) => current && setCounts({ concepts: s.concepts, relationships: s.links, domains: (s.domains ?? []).filter((d) => d.name !== UNASSIGNED_DOMAIN).length, withoutData: s.status.none }),
      () => current && setCounts(null),
    );
    return () => {
      current = false;
    };
  }, [ontologyId, active, reloadKey]);
  return counts;
}

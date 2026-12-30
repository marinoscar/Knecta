// How many concepts and links between them an ontology holds, for the header of
// one that started from the business (#1229), how many have data, for the header
// of one with a semantic model (#1508), and how many have none, to offer
// "Connect data" beside the data gaps (#1237). Null until known,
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
  /** Entity concepts that are not calculated: those that can have data (#1508). */
  total: number;
  /** Of `total`, those whose derived status is mapped or partial. */
  withData: number;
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
      (s) =>
        current &&
        setCounts({
          concepts: s.concepts,
          relationships: s.links,
          domains: (s.domains ?? []).filter((d) => d.name !== UNASSIGNED_DOMAIN).length,
          withoutData: s.status.none,
          total: s.status.none + s.status.partial + s.status.conflicting + s.status.mapped,
          withData: s.status.mapped + s.status.partial,
        }),
      () => current && setCounts(null),
    );
    return () => {
      current = false;
    };
  }, [ontologyId, active, reloadKey]);
  return counts;
}
